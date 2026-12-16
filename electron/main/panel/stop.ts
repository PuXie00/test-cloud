import { randomUUID } from 'node:crypto'
import { isCppAckOk } from '../../../shared/csocket/ack'
import type { CppAckResult } from '../../../shared/csocket/types'
import type { PanelInput, PanelStopScope } from '../../../shared/panel/types'
import { getCsocketApiService } from '../cSocket'
import { getCurrentProjectName, readProjectDocument, type CurrentProjectInfo } from '../project/service'

type StopRequest = NonNullable<PanelInput['stopRequest']>
type PendingStop = {
  request: StopRequest
  result: Promise<boolean>
  consumer?: number
}

function plcIds(values: unknown): number[] | null {
  if (!Array.isArray(values) || values.length > 65535 ||
      !values.every(id => Number.isInteger(id) && id >= 1 && id <= 65535)) return null
  return [...new Set<number>(values)]
}

/** 控制台窗口不可用时，仍用当前工程的主控清单下发总停。保留结果供渲染端清理任务。 */
export class PanelStop {
  scope: PanelStopScope = { project: '', generation: 0 }
  diagnostic = false
  private targets: number[] = []
  private supplied = false
  private targetsKnown = false
  private latest?: PendingStop
  private readonly receipts = new Map<string, PendingStop>()
  private inFlight = 0
  private renderer = 0
  private generation = 0

  constructor(private readonly onFenceChange: () => void) {}

  get fence() { return { blocked: this.inFlight > 0, generation: this.generation } }
  get knownTargets(): readonly number[] | undefined { return this.targetsKnown ? this.targets : undefined }
  get pendingStop(): StopRequest | undefined {
    return this.latest?.consumer === this.renderer ? undefined : this.latest?.request
  }

  resetRenderer(): void {
    this.diagnostic = false
    this.renderer++
    this.receipts.clear()
    if (this.latest) this.receipts.set(this.latest.request.id, this.latest)
  }

  changeProject(project: CurrentProjectInfo | null): void {
    this.renderer++
    const scope = { project: project?.name ?? '', generation: this.scope.generation + 1 }
    this.scope = scope
    this.receipts.clear()
    this.latest = undefined
    this.inFlight = 0
    this.generation++
    this.targets = []
    this.supplied = false
    this.targetsKnown = false
    this.onFenceChange()
    if (!project) return
    void readProjectDocument(project.name).then(doc => {
      if (scope !== this.scope || this.supplied || doc.meta.id !== project.id || !Array.isArray(doc.setup.plcs)) return
      const ids = plcIds(doc.setup.plcs.map(plc => plc?.id))
      if (ids) {
        this.targets = ids
        this.targetsKnown = true
      }
    }).catch(() => { /* 工程无法读取时等待运行中的控制台提供清单。 */ })
  }

  setTargets(scope: PanelStopScope | undefined, values: unknown): void {
    if (!scope || !scope.project || scope.project !== this.scope.project || scope.generation !== this.scope.generation ||
        scope.project !== getCurrentProjectName()) return
    const targets = plcIds(values)
    if (!targets) return
    this.targets = targets
    this.targetsKnown = true
    this.supplied = true
  }

  request(): PanelInput['stopRequest'] {
    const scope = this.scope
    if (this.diagnostic || !scope.project || scope.project !== getCurrentProjectName()) return
    this.latest = undefined
    if (!this.targets.length) {
      // 让窗口按自己的工程主控清单发令。没有实际在途请求也要作废较早的准备。
      this.generation++
      this.onFenceChange()
      return
    }
    const request = { id: randomUUID(), project: scope.project }
    const items = this.targets.map(deviceId => ({ deviceId }))
    const result = this.send(() => getCsocketApiService().allStopPlc(items)).then(isCppAckOk, () => false)
    this.latest = { request, result }
    // 窗口可能连续收到几个按下边沿，按各自的请求号交接，离线期间只保留有限历史。
    if (this.receipts.size >= 64) {
      const oldest = this.receipts.keys().next().value
      if (oldest) this.receipts.delete(oldest)
    }
    this.receipts.set(request.id, this.latest)
    return request
  }

  private async send(dispatch: () => Promise<CppAckResult>): Promise<CppAckResult> {
    const scope = this.scope
    this.generation++
    this.inFlight++
    this.onFenceChange()
    try {
      return await dispatch()
    } finally {
      if (this.scope === scope) {
        this.inFlight--
        this.onFenceChange()
      }
    }
  }

  async result(id: string): Promise<boolean> {
    const pending = this.receipts.get(id)
    const renderer = this.renderer
    if (!pending || pending.consumer === renderer) return false
    pending.consumer = renderer
    const success = await pending.result
    if (this.renderer !== renderer) return false
    this.receipts.delete(id)
    if (this.latest === pending) {
      this.latest = undefined
      this.onFenceChange()
    }
    return success
  }

  fromScreen(items: unknown, dispatch: () => Promise<CppAckResult>): Promise<CppAckResult> {
    if (!this.scope.project || this.scope.project !== getCurrentProjectName() ||
        !Array.isArray(items) || !plcIds(items.map(item => item?.deviceId))?.length) return dispatch()
    this.latest = undefined
    return this.send(dispatch)
  }
}
