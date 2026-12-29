import type { PlcMasterStatus } from '../csocket/plc-master-status'
import type { ModelInfo } from '../csocket/model-info'
import type { AxisInfo } from '../csocket/axis-info'
import type { CsocketConnectionState } from '../csocket/types'
import type { ProjectDocumentLike } from '../project/types'

// ── 渲染进程 → 子进程（经 preload 持有的 MessagePort 直连，不经 main） ──

export type AiPage = 'login' | 'project-center' | 'console' | 'rule-editor' | 'other'

export type AiProjectRef = {
  id: string
  name: string
  /** 磁盘目录名 */
  folderName: string
  /** 内存文档相对磁盘有未保存修改 */
  dirty: boolean
}

export type AiPageView = {
  page: AiPage
  /** HashRouter 路径，如 /console */
  path: string
  /** 规则编辑页的规则 id */
  ruleId: string | null
  project: AiProjectRef | null
}

export type AiNamedRef = { id: number; name: string }

export type AiTreeFocus = {
  kind: 'controlled-object' | 'master' | 'motor'
  id: number
  name: string
}

export type AiConsoleView = {
  mode: 'show' | 'rehearsal'
  nav: 'control' | 'devices' | 'sequences'
  /** 当前导航下右侧面板的 Tab；面板隐藏时为 null */
  tab: string | null
  selection: {
    /** 选中的受控物体（C++ model） */
    objects: AiNamedRef[]
    primaryObjectId: number | null
    motors: AiNamedRef[]
    /** 工程结构树聚焦项 */
    treeFocus: AiTreeFocus | null
    /** 动作页时间轴编辑器选中的序列 */
    sequence: AiNamedRef | null
  }
}

/** 显示名索引（电机/PLC 显示名不入库，由渲染进程派生）；JSON 键为实体 id */
export type AiEntityNames = {
  plcs: Record<string, string>
  motors: Record<string, string>
  objects: Record<string, string>
  sequences: Record<string, string>
}

export type AiConfigPayload = {
  revision: number
  dirty: boolean
  document: ProjectDocumentLike
  names: AiEntityNames
}

export type AiRendererMessage =
  | { type: 'page'; data: AiPageView }
  | { type: 'console'; data: AiConsoleView | null }
  | { type: 'config'; data: AiConfigPayload | null }

// ── 子进程 ⇄ 渲染进程：AI 写入请求（同一 MessagePort，按 requestId 应答） ──

/** 一次请求对应一次整批操作，模板沿用 motion.actionSequences[] 的结构。 */
export type AiTemplateMutation = (
  | { kind: 'create-templates' | 'update-templates'; templates: unknown[] }
  | { kind: 'delete-templates'; ids: number[] }
) & { revision?: number; projectId?: string }

export type AiWriteRequest =
  | { kind: 'query-templates'; ids: number[] }
  | AiTemplateMutation

/** 同 validateActionSequence 的 SequenceIssue */
export type AiSequenceIssue = {
  severity: 'error' | 'warning'
  code: string
  message: string
  blockId?: string
  objectId?: number
  segmentKey?: string
  segmentKeys?: readonly string[]
  atMs?: number
  suggestedDurationMs?: number
}

export type AiWriteErrorCode =
  /** 没有打开的工程 */
  | 'NO_PROJECT'
  /** 演出模式下界面也不能编辑动作序列 */
  | 'SHOW_MODE'
  /** 当前登录用户没有「编辑动作序列」权限（或没人登录） */
  | 'FORBIDDEN'
  /** 界面有进行中的编辑或正在恢复版本 */
  | 'BUSY'
  /** 结构与工程动作序列不一致 */
  | 'INVALID_SEQUENCE'
  | 'TEMPLATE_NOT_FOUND'
  | 'TEMPLATE_IN_USE'
  | 'VERSION_CONFLICT'
  /** 结构对，但校验不通过（重名、引用不存在的物体、超限等） */
  | 'VALIDATION_FAILED'
  | 'RENDERER_UNAVAILABLE'
  | 'TIMEOUT'

export type AiWriteResult =
  | { ok: true; kind: 'query-templates'; templates: unknown[] }
  /** 提交版本只在进程间传递，让连续写请求无需等待配置缓存刷新。 */
  | { ok: true; kind: 'create-templates'; ids: number[]; committedRevision?: number }
  | { ok: true; kind: 'update-templates' | 'delete-templates'; committedRevision?: number }
  | { ok: false; code: AiWriteErrorCode; message: string; issues?: AiSequenceIssue[] }

export type AiWriteRequestMessage = { type: 'request'; requestId: number; request: AiWriteRequest }

export type AiWriteResponseMessage = { type: 'response'; requestId: number; result: AiWriteResult }

// ── main → 子进程：设备状态（合并后的增量） ──

export type AiActionLive = {
  actionId: number
  /** 2 回轨迹中，4 运行中 */
  state: number
  loopCount: number
  /** 0 为无限循环 */
  loopCountSet: number
  /** 轨迹运行的当前帧 */
  runTime: number
}

export type AiStatusKind = 'plcs' | 'objects' | 'motors' | 'actions'

export type AiConnectionState = CsocketConnectionState['state']

export type AiStatusDelta = {
  /** 先清空全部再应用（子进程重启后的全量同步） */
  reset?: boolean
  connection?: AiConnectionState
  clear?: AiStatusKind[]
  upsert?: {
    /** PLC 每次都是全量快照，替换 */
    plcs?: PlcMasterStatus[]
    objects?: ModelInfo[]
    motors?: AxisInfo[]
    actions?: AiActionLive[]
  }
  remove?: { actions?: number[] }
}

export type AiMainMessage =
  /** 随消息附带 ports[0]：渲染进程直连口 */
  | { type: 'renderer-port' }
  | { type: 'status'; delta: AiStatusDelta }

export type AiChildMessage =
  | { type: 'listening'; host: string; port: number }
  | { type: 'listen-error'; code: string; message: string }
