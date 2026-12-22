import { emitProjectFileEvent } from './file-events'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  PROJECT_FORMAT_VERSION,
  readFormatVersion,
  toStoredSchemaVersion,
} from '../../../shared/project/project-format'
import { assertProjectDocumentStructure, readStoredProjectDocument } from '../../../src/app/project/project-document-assert'
import { createEmptyDocument } from './empty-document'
import { inFileQueue, publishFile, syncDirectory, writeAtomic } from './durable-files'
import { completePendingRestore, hasAutoRecovery, hasRecoveryHistory } from './recovery'
import { recoveryDir } from './recovery-assets'
import {
  MODELS_DIR,
  COVER_CANDIDATES,
  dirSizeBytes,
  ensureProjectsRoot,
  findCoverPath,
  getHistoryDir,
  getHistoryIndexPath,
  getProjectDir,
  getProjectJsonPath,
  getProjectsRoot,
  pathExists,
  validateProjectName,
} from './paths'
import type {
  CreateProjectParams,
  DeleteProjectParams,
  OpenProjectParams,
  ProjectCompat,
  ProjectDocumentLike,
  ProjectResult,
  ProjectSummary,
  RenameProjectParams,
  SaveAsProjectParams,
  SaveProjectParams,
} from './types'
import { fail, ok } from './types'

let currentProjectName: string | null = null
let currentProjectId: string | undefined

/** 当前打开的工程（名称、meta.id）；主备热备用它判断两边是不是同一个工程 */
export type CurrentProjectInfo = { name: string; id: string }

const currentProjectListeners = new Set<(info: CurrentProjectInfo | null) => void>()

export const onCurrentProjectChange = (
  listener: (info: CurrentProjectInfo | null) => void,
): (() => void) => {
  currentProjectListeners.add(listener)
  return () => {
    currentProjectListeners.delete(listener)
  }
}

const notifyCurrentProject = (info: CurrentProjectInfo | null): void => {
  currentProjectId = info?.id
  for (const listener of currentProjectListeners) {
    try {
      listener(info)
    } catch (err) {
      console.error('[project] current project listener failed', err)
    }
  }
}

const countArray = (value: unknown): number => (Array.isArray(value) ? value.length : 0)

export const getCurrentProjectName = (): string | null => currentProjectName
export const getCurrentProjectId = (): string | undefined => currentProjectId

export type ProjectDocumentProblem = 'SCHEMA_TOO_NEW' | 'INVALID_DOCUMENT'

export type ParsedProjectDocument =
  | { ok: true; document: ProjectDocumentLike; formatVersion: number }
  | {
      ok: false
      code: ProjectDocumentProblem
      formatVersion: number | null
      message: string
      /** JSON 能解析时的原始内容，列表里取名称、时间显示用 */
      raw?: unknown
    }

const documentStructureError = (err: unknown) =>
  `工程配置结构无效：${err instanceof Error ? err.message : String(err)}`

/** 读取并校验当前格式的 project.json 或历史快照。 */
export const parseProjectDocument = (text: string): ParsedProjectDocument => {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      formatVersion: null,
      message: `不是有效的 JSON（${err instanceof Error ? err.message : String(err)}）`,
    }
  }
  const formatVersion = isRecord(raw) ? readFormatVersion(raw.schemaVersion) : null
  if (formatVersion !== PROJECT_FORMAT_VERSION) {
    const tooNew = formatVersion !== null && formatVersion > PROJECT_FORMAT_VERSION
    const message = formatVersion === null
      ? '工程格式版本无效'
      : tooNew
        ? `由更高版本的软件保存（工程格式 v${formatVersion}，本软件支持 v${PROJECT_FORMAT_VERSION}）`
        : `工程格式 v${formatVersion} 与本软件支持的 v${PROJECT_FORMAT_VERSION} 不符`
    return { ok: false, code: tooNew ? 'SCHEMA_TOO_NEW' : 'INVALID_DOCUMENT', formatVersion, message, raw }
  }
  try {
    return { ok: true, document: readStoredProjectDocument(raw), formatVersion }
  } catch (err) {
    return { ok: false, code: 'INVALID_DOCUMENT', formatVersion, message: documentStructureError(err), raw }
  }
}

/** 带错误码的读取失败，IPC 层原样转给界面 */
export class ProjectDocumentError extends Error {
  constructor(
    readonly code: ProjectDocumentProblem,
    message: string,
  ) {
    super(message)
  }
}

export const describeProjectProblem = (
  name: string,
  problem: { code: ProjectDocumentProblem; message: string },
): string =>
  problem.code === 'SCHEMA_TOO_NEW'
    ? `工程「${name}」${problem.message}`
    : `工程「${name}」无法读取：${problem.message}`

/** 读取当前格式的工程，读取失败时抛 ProjectDocumentError */
export const readProjectDocument = async (name: string): Promise<ProjectDocumentLike> => {
  const parsed = parseProjectDocument(await fs.readFile(getProjectJsonPath(name), 'utf8'))
  if (!parsed.ok) {
    throw new ProjectDocumentError(parsed.code, describeProjectProblem(name, parsed))
  }
  return parsed.document
}

export const writeProjectDocument = async (
  name: string,
  document: ProjectDocumentLike,
  publishedName = name,
): Promise<void> => {
  const toWrite: ProjectDocumentLike = {
    ...document,
    snapshots: [],
    meta: {
      ...document.meta,
      name: publishedName,
      modifiedAt: new Date().toISOString(),
    },
  }
  const jsonPath = getProjectJsonPath(name)
  await inFileQueue(jsonPath, () => writeAtomic(jsonPath, JSON.stringify(toWrite, null, 2)))
}

type ProjectInspection = {
  compat: ProjectCompat
  formatVersion: number | null
  message?: string
  /** 能打开时是当前格式的文档；打不开时是能解析出来的原始内容 */
  content: Record<string, unknown> | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})

const stringOr = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value ? value : fallback

/** 列工程用：看 project.json 能不能被本软件打开，不抛错 */
const inspectProject = async (name: string): Promise<ProjectInspection> => {
  let text: string
  try {
    text = await fs.readFile(getProjectJsonPath(name), 'utf8')
  } catch (err) {
    return {
      compat: 'invalid',
      formatVersion: null,
      message: `此工程无法读取：读不到 project.json（${err instanceof Error ? err.message : String(err)}）`,
      content: null,
    }
  }
  const parsed = parseProjectDocument(text)
  if (parsed.ok) {
    return {
      compat: 'ok',
      formatVersion: parsed.formatVersion,
      content: parsed.document as unknown as Record<string, unknown>,
    }
  }
  return {
    compat: parsed.code === 'SCHEMA_TOO_NEW' ? 'too-new' : 'invalid',
    formatVersion: parsed.formatVersion,
    message:
      parsed.code === 'SCHEMA_TOO_NEW'
        ? `此工程${parsed.message}`
        : `此工程无法读取：${parsed.message}`,
    content: isRecord(parsed.raw) ? parsed.raw : null,
  }
}

const fileModifiedIso = async (file: string): Promise<string> => {
  try {
    return (await fs.stat(file)).mtime.toISOString()
  } catch {
    return new Date(0).toISOString()
  }
}

const readCoverDataUrl = async (coverPath: string | null): Promise<string | null> => {
  if (!coverPath) return null
  try {
    const buf = await fs.readFile(coverPath)
    const ext = path.extname(coverPath).toLowerCase()
    const mime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/png'
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

/** 打不开的工程（版本过高、读不了）也出摘要，名称、时间尽量从原始内容里取 */
export const buildSummary = async (name: string): Promise<ProjectSummary> => {
  const projectDir = getProjectDir(name)
  const inspection = await inspectProject(name)
  const content = recordOf(inspection.content)
  const meta = recordOf(content.meta)
  const setup = recordOf(content.setup)
  const fileTime = await fileModifiedIso(getProjectJsonPath(name))
  const coverPath = await findCoverPath(projectDir)
  return {
    name,
    id: stringOr(meta.id, `folder:${name}`),
    hasRecovery: await hasAutoRecovery(name),
    author: stringOr(meta.author, ''),
    createdAt: stringOr(meta.createdAt, fileTime),
    modifiedAt: stringOr(meta.modifiedAt, fileTime),
    status: typeof meta.status === 'string' ? meta.status : undefined,
    schemaVersion:
      inspection.formatVersion === null
        ? String(content.schemaVersion ?? '')
        : toStoredSchemaVersion(inspection.formatVersion),
    formatVersion: inspection.formatVersion,
    compat: inspection.compat,
    compatMessage: inspection.message,
    sizeBytes: await dirSizeBytes(projectDir).catch(() => 0),
    hasCover: coverPath !== null,
    coverPath,
    coverDataUrl: await readCoverDataUrl(coverPath),
    projectPath: projectDir,
    deviceCount: countArray(setup.plcs) + countArray(setup.motors),
    controlledObjectCount: countArray(setup.controlledObjects),
  }
}

const ensureHistoryScaffold = async (name: string): Promise<void> => {
  const historyDir = getHistoryDir(name)
  await fs.mkdir(historyDir, { recursive: true })
  const indexPath = getHistoryIndexPath(name)
  await inFileQueue(indexPath, async () => {
    if (!(await pathExists(indexPath))) await writeAtomic(indexPath, '[]')
  })
}

export const listProjects = async (): Promise<ProjectResult<ProjectSummary[]>> => {
  try {
    const root = await ensureProjectsRoot()
    const entries = await fs.readdir(root, { withFileTypes: true })
    const summaries: ProjectSummary[] = []
    for (const entry of entries) {
      // .开头的是 C++ 等用的临时目录，不是工程
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const jsonPath = getProjectJsonPath(entry.name)
      if (!(await pathExists(jsonPath)) && !(await hasRecoveryHistory(entry.name))) continue
      try {
        // 版本过高、读不了的工程也列出来（带 compat），不再悄悄跳过
        summaries.push(await buildSummary(entry.name))
      } catch (err) {
        console.error(`[project] 列工程失败: ${entry.name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    summaries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    return ok(summaries)
  } catch (err) {
    return fail('LIST_FAILED', err instanceof Error ? err.message : String(err))
  }
}

export const createProject = async (
  params: CreateProjectParams,
): Promise<ProjectResult<ProjectSummary>> => {
  try {
    const nameError = validateProjectName(params.name)
    if (nameError) return fail('INVALID_NAME', nameError)

    const name = params.name.trim()
    await ensureProjectsRoot()
    const projectDir = getProjectDir(name)
    if (await pathExists(projectDir)) {
      return fail('ALREADY_EXISTS', `工程已存在: ${name}`)
    }

    await fs.mkdir(projectDir, { recursive: true })
    await fs.mkdir(path.join(projectDir, MODELS_DIR), { recursive: true })
    await ensureHistoryScaffold(name)

    const document = createEmptyDocument({
      id: randomUUID(),
      name,
      author: params.author?.trim() || 'unknown',
    })
    await writeProjectDocument(name, document)
    currentProjectName = name
    notifyCurrentProject({ name, id: document.meta.id })
    return ok(await buildSummary(name))
  } catch (err) {
    return fail('CREATE_FAILED', err instanceof Error ? err.message : String(err))
  }
}

export const openProject = async (
  params: OpenProjectParams,
): Promise<ProjectResult<{ summary: ProjectSummary; document: ProjectDocumentLike }>> => {
  try {
    const nameError = validateProjectName(params.name)
    if (nameError) return fail('INVALID_NAME', nameError)

    const name = params.name.trim()
    await completePendingRestore(name)
    if (!(await pathExists(getProjectJsonPath(name)))) {
      return fail('NOT_FOUND', `工程不存在: ${name}`)
    }

    const document = await readProjectDocument(name)
    await ensureHistoryScaffold(name)
    currentProjectName = name
    notifyCurrentProject({ name, id: document.meta.id })
    return ok({ summary: await buildSummary(name), document })
  } catch (err) {
    if (err instanceof ProjectDocumentError) return fail(err.code, err.message)
    return fail('OPEN_FAILED', err instanceof Error ? err.message : String(err))
  }
}

export const saveProject = async (
  params: SaveProjectParams,
): Promise<ProjectResult<ProjectSummary>> => {
  try {
    if (!currentProjectName) {
      return fail('NO_CURRENT', '当前没有打开的工程')
    }
    try {
      assertProjectDocumentStructure(params.document)
    } catch (err) {
      return fail('INVALID_DOCUMENT', documentStructureError(err))
    }

    const name = currentProjectName
    await completePendingRestore(name)
    return await inFileQueue(recoveryDir(name), async () => {
      const root = getProjectDir(name)
      let cover: string | null = null
      const base64 = params.coverPngBase64?.trim()
      if (base64) {
        cover = 'cover.png'
        await writeAtomic(path.join(root, cover), Buffer.from(base64.replace(/^data:image\/png;base64,/i, ''), 'base64'))
      } else if (params.coverPath) {
        const source = params.coverPath
        const ext = path.extname(source).toLowerCase() || '.png'
        if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return fail('INVALID_COVER', `不支持的封面格式: ${ext}`)
        cover = 'cover' + (ext === '.jpeg' ? '.jpg' : ext)
        await publishFile(path.join(root, cover), temporary => fs.copyFile(source, temporary))
      }
      if (cover) {
        for (const candidate of COVER_CANDIDATES) {
          if (candidate !== cover) {
            await fs.rm(path.join(root, candidate), { force: true })
          }
        }
      }
      await writeProjectDocument(name, params.document)
      emitProjectFileEvent({ kind: 'saved', projectName: name, coverWritten: cover !== null })
      return ok(await buildSummary(name))
    })
  } catch (err) {
    return fail('SAVE_FAILED', err instanceof Error ? err.message : String(err))
  }
}

export const saveProjectAs = async (
  params: SaveAsProjectParams,
): Promise<ProjectResult<ProjectSummary>> => {
  try {
    if (!currentProjectName) {
      return fail('NO_CURRENT', '当前没有打开的工程')
    }

    const nameError = validateProjectName(params.newName)
    if (nameError) return fail('INVALID_NAME', nameError)

    const newName = params.newName.trim()
    if (newName === currentProjectName) {
      return fail('SAME_NAME', '另存为名称与当前工程相同')
    }

    const destDir = getProjectDir(newName)
    if (await pathExists(destDir)) {
      return fail('ALREADY_EXISTS', `工程已存在: ${newName}`)
    }

    // 先确认源工程可读，再复制到目标目录。
    const document = await readProjectDocument(currentProjectName)
    const srcDir = getProjectDir(currentProjectName)
    const excluded = recoveryDir(currentProjectName)
    await fs.cp(srcDir, destDir, { recursive: true, filter: source => source !== excluded })

    document.meta.id = randomUUID()
    document.meta.name = newName
    document.meta.createdAt = new Date().toISOString()
    await writeProjectDocument(newName, document)

    currentProjectName = newName
    notifyCurrentProject({ name: newName, id: document.meta.id })
    return ok(await buildSummary(newName))
  } catch (err) {
    return fail('SAVE_AS_FAILED', err instanceof Error ? err.message : String(err))
  }
}

/** 只改大小写时，不区分大小写的文件系统上新旧路径是同一个目录 */
const isSameDirectory = async (a: string, b: string): Promise<boolean> => {
  const [left, right] = await Promise.all([a, b].map((dir) => fs.stat(dir, { bigint: true })))
  return left.dev === right.dev && left.ino === right.ino
}

/** 目录名就是工程名：目录连同模型、日志、历史和存档一起改名，工程 id 和修改时间不变 */
export const renameProject = async (
  params: RenameProjectParams,
): Promise<ProjectResult<ProjectSummary>> => {
  try {
    const nameError = validateProjectName(params.name) ?? validateProjectName(params.newName)
    if (nameError) return fail('INVALID_NAME', nameError)

    const name = params.name.trim()
    const newName = params.newName.trim()
    if (!(await pathExists(getProjectJsonPath(name)))) return fail('NOT_FOUND', `工程不存在: ${name}`)
    if (newName === name) return ok(await buildSummary(name))

    await completePendingRestore(name)
    return await inFileQueue(recoveryDir(name), async () => {
      const document = await readProjectDocument(name)
      const from = getProjectDir(name)
      const to = getProjectDir(newName)
      if ((await pathExists(to)) && !(await isSameDirectory(from, to))) {
        return fail('ALREADY_EXISTS', `工程已存在: ${newName}`)
      }
      await fs.rename(from, to)
      try {
        const jsonPath = getProjectJsonPath(newName)
        const renamed = { ...document, meta: { ...document.meta, name: newName } }
        await inFileQueue(jsonPath, () => writeAtomic(jsonPath, JSON.stringify(renamed, null, 2)))
      } catch (err) {
        await fs.rename(to, from)
        throw err
      }
      await syncDirectory(getProjectsRoot())
      if (currentProjectName === name) {
        currentProjectName = newName
        notifyCurrentProject({ name: newName, id: document.meta.id })
      }
      return ok(await buildSummary(newName))
    })
  } catch (err) {
    if (err instanceof ProjectDocumentError) return fail(err.code, err.message)
    // Windows 上有程序开着工程目录里的文件时不能改名
    if (['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException)?.code ?? '')) {
      return fail('IN_USE', '工程文件正在使用或没有写入权限，无法改名')
    }
    return fail('RENAME_FAILED', err instanceof Error ? err.message : String(err))
  }
}

export const deleteProject = async (
  params: DeleteProjectParams,
): Promise<ProjectResult<null>> => {
  try {
    const nameError = validateProjectName(params.name)
    if (nameError) return fail('INVALID_NAME', nameError)

    const name = params.name.trim()
    const projectDir = getProjectDir(name)
    if (!(await pathExists(projectDir))) {
      return fail('NOT_FOUND', `工程不存在: ${name}`)
    }

    // 防止路径逃逸：必须在 Project 根下
    const root = path.resolve(getProjectsRoot())
    const resolved = path.resolve(projectDir)
    if (!resolved.startsWith(root + path.sep) && resolved !== root) {
      return fail('INVALID_PATH', '非法工程路径')
    }

    if (currentProjectName === name) {
      currentProjectName = null
      notifyCurrentProject(null)
    }

    await fs.rm(projectDir, { recursive: true, force: true })
    return ok(null)
  } catch (err) {
    return fail('DELETE_FAILED', err instanceof Error ? err.message : String(err))
  }
}

export const closeProject = async (): Promise<ProjectResult<null>> => {
  currentProjectName = null
  notifyCurrentProject(null)
  return ok(null)
}

/** 供 history/pack 使用：确保工程目录具备标准子目录 */
export const ensureProjectScaffold = async (name: string): Promise<void> => {
  await fs.mkdir(path.join(getProjectDir(name), MODELS_DIR), { recursive: true })
  await ensureHistoryScaffold(name)
}
