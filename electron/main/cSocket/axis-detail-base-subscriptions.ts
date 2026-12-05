import { isCppAckOk } from '../../../shared/csocket/ack'
import type { AxisDetailFrame } from '../../../shared/csocket/axis-detail'
import { parseAxisItem } from '../../../shared/csocket/axis-info'
import type { CppAckResult } from '../../../shared/csocket/types'

type Listener = (frame: AxisDetailFrame) => void

/** 详情需要数值不变的样本，因此在全场基础快照去重之前按窗口选择分发。 */
export class AxisDetailBaseSubscriptions {
  private readonly subscribers = new Map<number, { ids: Set<number>; deliver: Listener }>()
  private connected = false

  setSelection(owner: number, ids: Set<number>, deliver: Listener): void {
    if (ids.size) this.subscribers.set(owner, { ids, deliver })
    else this.subscribers.delete(owner)
  }

  setConnected(connected: boolean): void {
    if (this.connected && !connected) this.clearSamples()
    this.connected = connected
  }

  resetProject(): void {
    this.clearSamples()
    this.subscribers.clear()
  }

  clearSamples(): void {
    const frame: AxisDetailFrame = { source: 'base', receivedAt: Date.now(), data: [] }
    for (const { deliver } of this.subscribers.values()) deliver(frame)
  }

  ingest(result: CppAckResult | undefined): void {
    if (!this.connected || !this.subscribers.size || !isCppAckOk(result) || !Array.isArray(result.data)) return
    if (!result.data.length) {
      this.clearSamples()
      return
    }
    const receivedAt = Date.now()
    for (const { ids, deliver } of this.subscribers.values()) {
      const data = result.data.flatMap(raw => {
        if (!raw || typeof raw !== 'object' || !('deviceId' in raw) || !ids.has(raw.deviceId as number)) return []
        const item = parseAxisItem(raw)
        return item ? [item] : []
      })
      if (data.length) deliver({ source: 'base', receivedAt, data })
    }
  }
}
