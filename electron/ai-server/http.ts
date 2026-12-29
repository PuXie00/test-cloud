import http from 'node:http'
import { AI_WRITE_MAX_BODY_BYTES } from '../../shared/ai-bridge/protocol'
import type {
  AiStatusKind,
  AiTemplateMutation,
  AiWriteErrorCode,
  AiWriteRequest,
  AiWriteResult,
} from '../../shared/ai-bridge/types'
import type { AiBridgeStore, AiResource } from './store'
import {
  CONFIG_SECTIONS,
  STATUS_KINDS,
  buildConfigBody,
  buildStatusBody,
  buildViewBody,
  type ConfigQuery,
  type ConfigSection,
  type StatusQuery,
} from './views'

/** 超过这么多条就整体清空；同一 version 的不同过滤条件才会并存 */
const CACHE_LIMIT = 64

const startedAt = Date.now()

const fnv1a = (text: string): string => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

const parseList = (raw: string | null): string[] | null => {
  if (raw === null) return null
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
}

const parseIdSet = (raw: string | null): Set<number> | undefined => {
  const parts = parseList(raw)
  if (!parts) return undefined
  return new Set(parts.map(Number).filter((id) => Number.isFinite(id)))
}

export const parseConfigQuery = (params: URLSearchParams): ConfigQuery => {
  const sections = parseList(params.get('sections'))
  return {
    sections: sections
      ? CONFIG_SECTIONS.filter((section): section is ConfigSection => sections.includes(section))
      : null,
    full: params.get('full') === '1' || params.get('full') === 'true',
  }
}

export const parseStatusQuery = (params: URLSearchParams): StatusQuery => {
  const kinds = parseList(params.get('kinds'))
  const ids: StatusQuery['ids'] = {}
  for (const kind of STATUS_KINDS) {
    const set = parseIdSet(params.get(kind))
    if (set) ids[kind] = set
  }
  return {
    kinds: kinds ? STATUS_KINDS.filter((kind): kind is AiStatusKind => kinds.includes(kind)) : null,
    ids,
  }
}

const configQueryKey = (query: ConfigQuery): string =>
  query.full ? 'full' : (query.sections ?? CONFIG_SECTIONS).join(',')

const statusQueryKey = (query: StatusQuery): string => {
  const parts = [(query.kinds ?? STATUS_KINDS).join(',')]
  for (const kind of STATUS_KINDS) {
    const set = query.ids[kind]
    if (set) parts.push(`${kind}=${[...set].sort((a, b) => a - b).join(',')}`)
  }
  return parts.join('&')
}

const matchesEtag = (header: string | undefined, etag: string): boolean => {
  if (!header) return false
  return header.split(',').some((part) => {
    const value = part.trim()
    return value === '*' || value === etag || value === `W/${etag}`
  })
}

const splitHost = (header: string): { name: string; port: string } | null => {
  if (header.startsWith('[')) {
    const end = header.indexOf(']')
    if (end < 0) return null
    const name = header.slice(1, end)
    const rest = header.slice(end + 1)
    if (rest === '') return { name, port: '' }
    if (!rest.startsWith(':')) return null
    return { name, port: rest.slice(1) }
  }
  const colon = header.lastIndexOf(':')
  if (colon < 0) return { name: header, port: '' }
  return { name: header.slice(0, colon), port: header.slice(colon + 1) }
}

const isPrivateIPv4 = (name: string): boolean => {
  const parts = name.split('.')
  if (parts.length !== 4) return false
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN))
  if (octets.some((octet) => !Number.isInteger(octet) || octet > 255)) return false
  const [a, b] = octets
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  return false
}

/** 回环或局域网私有地址，且端口必须是服务实际端口。公网域名仍拒绝，避免 DNS 重绑定。 */
export const isAllowedAiHost = (hostHeader: string, port: number): boolean => {
  const parsed = splitHost(hostHeader.trim().toLowerCase())
  if (!parsed || parsed.port !== String(port)) return false
  if (parsed.name === '127.0.0.1' || parsed.name === 'localhost' || parsed.name === '::1') return true
  return isPrivateIPv4(parsed.name)
}

/** 浏览器跨站请求一定带 Origin；没带的是普通 HTTP 客户端 */
const isAllowedOrigin = (origin: string | undefined, port: number): boolean => {
  if (origin === undefined) return true
  try {
    return isAllowedAiHost(new URL(origin).host, port)
  } catch {
    return false
  }
}

/** 必须声明 JSON：网页表单 / text/plain 这类不需预检的跨站 POST 进不来 */
const isJsonContentType = (header: string | undefined): boolean =>
  header?.split(';')[0].trim().toLowerCase() === 'application/json'

const TEMPLATE_PATH = '/api/current-project/action-templates'
const TEMPLATE_ROUTES = new Map<string, AiWriteRequest['kind']>([
  [TEMPLATE_PATH, 'create-templates'],
  [`${TEMPLATE_PATH}/query`, 'query-templates'],
  [`${TEMPLATE_PATH}/update`, 'update-templates'],
  [`${TEMPLATE_PATH}/delete`, 'delete-templates'],
])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isTemplateId = (id: unknown): id is number =>
  typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= 65535

/** 路径决定操作，只取该操作用到的字段。模板内容及整批冲突由渲染进程按实时工程校验。 */
const templateRequest = (
  kind: AiWriteRequest['kind'],
  body: unknown,
  base: { projectId?: string; revision?: number },
): AiWriteRequest | string => {
  if (!isRecord(body)) return '请求体必须是 JSON 对象'
  const { ids, templates } = body
  let mutation: AiTemplateMutation
  if (kind === 'query-templates' || kind === 'delete-templates') {
    if (!Array.isArray(ids) || !ids.length || !ids.every(isTemplateId)) {
      return 'ids 必须是非空数组，动作模板编号须为 1 至 65535 的整数'
    }
    if (kind === 'query-templates') return { kind, ids }
    mutation = { kind, ids }
  } else {
    if (!Array.isArray(templates) || !templates.length || !templates.every(isRecord)) {
      return 'templates 必须是非空对象数组'
    }
    if (kind === 'create-templates' && templates.some(item => 'id' in item)) return '新建动作模板不能指定 id'
    if (kind === 'update-templates' && !templates.every(item => isTemplateId(item.id))) {
      return '更新时每个动作模板的 id 须为 1 至 65535 的整数'
    }
    mutation = { kind, templates }
  }
  const { revision = base.revision, projectId = base.projectId } = body
  if (revision !== undefined && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)) {
    return 'revision 必须是非负安全整数'
  }
  if (projectId !== undefined && (typeof projectId !== 'string' || !projectId.trim())) {
    return 'projectId 必须是非空字符串'
  }
  if (projectId !== undefined) mutation.projectId = projectId
  if (revision !== undefined) mutation.revision = revision
  return mutation
}

const WRITE_ERROR_STATUS: Record<AiWriteErrorCode, number> = {
  NO_PROJECT: 409,
  SHOW_MODE: 409,
  FORBIDDEN: 403,
  BUSY: 409,
  INVALID_SEQUENCE: 400,
  TEMPLATE_NOT_FOUND: 404,
  TEMPLATE_IN_USE: 409,
  VERSION_CONFLICT: 409,
  VALIDATION_FAILED: 422,
  RENDERER_UNAVAILABLE: 503,
  TIMEOUT: 504,
}

type BodyResult = { ok: true; text: string } | { ok: false; status: number; code: string; message: string }

const readBody = (req: http.IncomingMessage, limit: number): Promise<BodyResult> =>
  new Promise((resolve) => {
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      resolve({ ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: `body exceeds ${limit} bytes` })
      req.resume()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    req.on('data', (chunk: Buffer) => {
      if (done) return
      size += chunk.length
      if (size > limit) {
        done = true
        resolve({ ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: `body exceeds ${limit} bytes` })
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve({ ok: true, text: Buffer.concat(chunks).toString('utf8') })
    })
    req.on('error', (err) => {
      if (done) return
      done = true
      resolve({ ok: false, status: 400, code: 'BAD_REQUEST', message: err.message })
    })
  })

export type AiWriteGateway = { request: (request: AiWriteRequest) => Promise<AiWriteResult> }

const NO_GATEWAY: AiWriteGateway = {
  request: async () => ({ ok: false, code: 'RENDERER_UNAVAILABLE', message: 'write gateway not attached' }),
}

/**
 * GET 和 HEAD 读取子进程内存快照，同一 version + 过滤条件只序列化一次。
 * 动作模板的查询与修改都交给渲染进程处理，使用当前打开的工程。
 * Host 必须是回环或局域网私有地址加实际端口。
 */
export const createAiHttpServer = (
  store: AiBridgeStore,
  gateway: AiWriteGateway = NO_GATEWAY,
): http.Server => {
  const cache = new Map<string, Buffer>()
  // 配置快照有防抖。同一快照下，上一批确认提交后才推进默认修订号，显式传入的修订号始终优先。
  const committed = new WeakMap<NonNullable<AiBridgeStore['config']>, number>()
  let listenPort: number | null = null

  const cached = (resource: AiResource, queryKey: string, build: () => unknown) => {
    const etag = `"${resource[0]}${store.version(resource)}-${fnv1a(queryKey)}"`
    let body = cache.get(etag)
    if (!body) {
      if (cache.size >= CACHE_LIMIT) cache.clear()
      body = Buffer.from(JSON.stringify(build()), 'utf8')
      cache.set(etag, body)
    }
    return { etag, body }
  }

  const send = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    body: Buffer,
    extra: http.OutgoingHttpHeaders = {},
  ): void => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      ...extra,
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  const fail = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    code: string,
    message: string,
    extra?: http.OutgoingHttpHeaders,
  ): void => {
    send(req, res, status, Buffer.from(JSON.stringify({ ok: false, code, message }), 'utf8'), extra)
  }

  const json = (req: http.IncomingMessage, res: http.ServerResponse, status: number, value: unknown): void =>
    send(req, res, status, Buffer.from(JSON.stringify(value), 'utf8'))

  const handleTemplates = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    port: number,
    kind: AiWriteRequest['kind'],
  ): Promise<void> => {
    if (!isAllowedOrigin(req.headers.origin, port)) {
      fail(req, res, 403, 'FORBIDDEN_ORIGIN', 'browser pages from other sites may not write')
      return
    }
    if (req.method !== 'POST') {
      fail(req, res, 405, 'METHOD_NOT_ALLOWED', 'use POST', { Allow: 'POST' })
      return
    }
    if (!isJsonContentType(req.headers['content-type'])) {
      fail(req, res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json')
      return
    }
    // 读取请求体期间可能切换工程，默认版本以接到请求时的快照为准。
    const config = store.config
    const base = config ? { projectId: config.document.meta.id, revision: committed.get(config) ?? config.revision } : {}
    const body = await readBody(req, AI_WRITE_MAX_BODY_BYTES)
    if (!body.ok) {
      fail(req, res, body.status, body.code, body.message, { Connection: 'close' })
      return
    }
    let payload: unknown
    try {
      payload = JSON.parse(body.text)
    } catch (err) {
      fail(req, res, 400, 'INVALID_JSON', err instanceof Error ? err.message : 'invalid JSON')
      return
    }
    const request = templateRequest(kind, payload, base)
    if (typeof request === 'string') {
      fail(req, res, 400, 'INVALID_SEQUENCE', request)
      return
    }
    if (kind !== 'query-templates' && store.console?.mode === 'show') {
      fail(req, res, 409, 'SHOW_MODE', '演出模式下不能修改动作序列，请先切回排练模式')
      return
    }
    const result = await gateway.request(request)
    if (config && request.kind !== 'query-templates' && request.projectId === config.document.meta.id &&
        result.ok && result.kind !== 'query-templates' && result.committedRevision !== undefined) {
      committed.set(config, result.committedRevision)
    }
    if (!result.ok) {
      json(req, res, WRITE_ERROR_STATUS[result.code] ?? 500, result)
    } else if (result.kind === 'query-templates') {
      json(req, res, 200, result.templates)
    } else if (result.kind === 'create-templates') {
      json(req, res, 201, result.ids)
    } else {
      res.writeHead(204)
      res.end()
    }
  }

  const server = http.createServer((req, res) => {
    if (listenPort === null) {
      const address = server.address()
      if (address && typeof address === 'object') listenPort = address.port
    }
    const host = req.headers.host
    if (listenPort === null || !host || !isAllowedAiHost(host, listenPort)) {
      fail(req, res, 403, 'FORBIDDEN_HOST', 'Host must be loopback or a private LAN address with this port')
      return
    }
    // 精确匹配原始路径，避免 URL 把 /update/.. 等异常路径归一化为新建接口。
    const kind = TEMPLATE_ROUTES.get(req.url?.split('?', 1)[0] ?? '')
    if (kind) {
      void handleTemplates(req, res, listenPort, kind)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fail(req, res, 405, 'METHOD_NOT_ALLOWED', 'use GET or HEAD', {
        Allow: 'GET, HEAD',
      })
      return
    }

    const url = new URL(req.url ?? '/', 'http://localhost')
    let result: { etag: string; body: Buffer }
    switch (url.pathname) {
      case '/api/health':
        send(
          req,
          res,
          200,
          Buffer.from(
            JSON.stringify({
              ok: true,
              pid: process.pid,
              uptimeMs: Date.now() - startedAt,
              rendererConnected: store.rendererConnected,
              versions: {
                view: store.version('view'),
                config: store.version('config'),
                status: store.version('status'),
              },
            }),
            'utf8',
          ),
        )
        return
      case '/api/view':
        console.log('view');
        result = cached('view', '', () => buildViewBody(store))
        break
      case '/api/config': {
        console.log('config');
        
        const query = parseConfigQuery(url.searchParams)
        result = cached('config', configQueryKey(query), () => buildConfigBody(store, query))
        break
      }
      case '/api/status': {
        console.log('status');
        const query = parseStatusQuery(url.searchParams)
        result = cached('status', statusQueryKey(query), () => buildStatusBody(store, query))
        break
      }
      default:
        fail(req, res, 404, 'NOT_FOUND', `unknown path ${url.pathname}`)
        return
    }

    if (matchesEtag(req.headers['if-none-match'], result.etag)) {
      res.writeHead(304, { ETag: result.etag, 'Cache-Control': 'no-cache' })
      res.end()
      return
    }
    send(req, res, 200, result.body, { ETag: result.etag })
  })

  return server
}
