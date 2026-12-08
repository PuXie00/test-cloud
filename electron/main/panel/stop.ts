import { randomUUID } from 'node:crypto'
import { isCppAckOk } from '../../../shared/csocket/ack'
import type { CppAckResult } from '../../../shared/csocket/types'
import type { PanelInput, PanelStopScope } from '../../../shared/panel/types'
import { getCsocketApiService } from '../cSocket'
import { getCurrentProjectName, readProjectDocument, type CurrentProjectInfo } from '../project/service'

type StopRequest = NonNullable<PanelInput['stopRequest']>
type PendingStop = {
  request: StopRequest
  scope: PanelStopScope
  direct: boolean
  result?: Promise<boolean>
  failed?: boolean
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
  private pending?: PendingStop
  private renderer = 0
  private generation = 0

  constructor(private readonly onFenceChange: () => void) {}

  get fence() { return { blocked: !!this.pending, generation: this.generation } }
  get knownTargets(): readonly number[] | undefined { return this.targetsKnown ? this.targets : undefined }
  get pendingStop(): StopRequest | undefined {
    const pending = this.pending
    // 无目标时原窗口仍需按正常总停流程发令。仅实际发送过且原窗口已销毁时才移交消费。
    if (!pending?.result || (!pending.direct && pending.consumer === this.renderer)) return
    return pending.request
  }

  resetRenderer(): void {
    this.diagnostic = false
    this.renderer++
  }

  changeProject(project: CurrentProjectInfo | null): void {
    this.renderer++
    const scope = { project: project?.name ?? '', generation: this.scope.generation + 1 }
    this.scope = scope
    this.targets = []
    this.supplied = false
    this.targetsKnown = false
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
    const request = { id: randomUUID(), project: scope.project }
    const pending: PendingStop = { scope, request, direct: !!this.targets.length }
    this.pending = pending
    this.generation++
    this.onFenceChange()
    if (!this.targets.length) return // 可信窗口仍可按活动名册发送 AllStop，收到真实结果后再解除屏障。
    const items = this.targets.map(deviceId => ({ deviceId }))
    pending.result = this.send(items).then(ok => {
      if (!ok) pending.failed = true
      return ok
    })
    return request
  }

  private async send(items: { deviceId: number }[]): Promise<boolean> {
    try {
      return isCppAckOk(await getCsocketApiService().allStopPlc(items))
    } catch {
      return false
    }
  }

  async result(id: string): Promise<boolean> {
    const pending = this.pending
    const renderer = this.renderer
    if (!pending || pending.request.id !== id || !pending.result || pending.consumer === renderer) return false
    pending.consumer = renderer
    return this.complete(pending, renderer, await pending.result)
  }

  private complete(pending: PendingStop, renderer: number, success: boolean): boolean {
    if (!success || this.pending !== pending || this.renderer !== renderer) return false
    this.pending = undefined
    this.onFenceChange()
    return true
  }

  async observeFallback(items: unknown, send: () => Promise<CppAckResult>): Promise<CppAckResult> {
    const pending = this.pending
    const renderer = this.renderer
    const valid = Array.isArray(items) && !!plcIds(items.map(item => item?.deviceId))?.length
    // 实体总停未得到确认时，屏幕总停成功同样解除屏障，不必等面板重按。
    const fallback = !!pending && (!pending.result || !!pending.failed) && pending.scope === this.scope &&
      pending.request.project === getCurrentProjectName() && valid
    const ack = send()
    if (fallback) {
      pending.consumer = renderer
      pending.result = ack.then(isCppAckOk, () => false)
      this.complete(pending, renderer, await pending.result)
    }
    return ack
  }
}
