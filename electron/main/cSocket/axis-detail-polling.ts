import { isCppAckOk } from '../../../shared/csocket/ack'
import { AXIS_DETAIL_POLL_INTERVAL_MS, AXIS_DIAGNOSTIC_FIELDS, type AxisDetailFrame } from '../../../shared/csocket/axis-detail'
import { parseAxisItem, type AxisInfo } from '../../../shared/csocket/axis-info'
import type { CppAckResult, CppEnvelope } from '../../../shared/csocket/types'

type Listener = (frame: AxisDetailFrame) => void

type Subscription = {
  selected: Set<number>
  diagnostics: Map<number, { since: number }>
  deliver: Listener
}

type PollRequest = {
  id: number
  startedAt: number
  recipients: Map<number, { since: number }>
}

const nonAxisInfoEvents = new Set(['plc', 'model', 'tcpconn', 'act', 'scan', 'log', 'clocksync'])
const diagnosticKeys = new Set<string>(['deviceId', ...AXIS_DIAGNOSTIC_FIELDS])

const diagnosticItem = (raw: unknown): AxisInfo | null => {
  if (!raw || typeof raw !== 'object' || !('deviceId' in raw) || !Number.isInteger(raw.deviceId)) return null
  const fields = raw as Record<string, unknown>
  const result: AxisInfo = { deviceId: raw.deviceId as number }
  let hasMeasurement = false
  for (const key of AXIS_DIAGNOSTIC_FIELDS) {
    const value = fields[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = value
      hasMeasurement = true
    }
  }
  return hasMeasurement ? result : null
}

/** 新诊断包可沿用 Info|axis，地址缺省时须有电机专属诊断字段才能分流。 */
export const isAxisDiagnosticPush = (msg: CppEnvelope): boolean => {
  const cmd = msg.OptCmd.toLowerCase()
  if (!cmd.startsWith('info|') || nonAxisInfoEvents.has(cmd.slice(5))) return false
  if (msg.addr) return Number(msg.addr) === 0x31
  const rows = msg.result?.data
  // 基础包允许扩展字段；只凭某一轴或某一字段，不能把整批基础读数当成诊断。
  return Array.isArray(rows) && rows.length > 0 && rows.every(raw => {
    if (!raw || typeof raw !== 'object' || !('deviceId' in raw) || !Number.isInteger(raw.deviceId)) return false
    const fields = raw as Record<string, unknown>
    if (!AXIS_DIAGNOSTIC_FIELDS.some(key => typeof fields[key] === 'number' && Number.isFinite(fields[key]))) return false
    return Object.keys(fields).every(key => diagnosticKeys.has(key))
  })
}

export class AxisDetailPolling {
  private readonly subscribers = new Map<number, Subscription>()
  private queue: number[] = []
  private timer?: ReturnType<typeof setTimeout>
  private inFlight?: PollRequest
  private pendingAck?: { request: PollRequest; frame: AxisDetailFrame }
  private connected = false

  constructor(private readonly read: (id: number) => Promise<CppAckResult>) {}

  setSelection(owner: number, ids: number[], diagnosticIds: number[], deliver: Listener): void {
    const selected = new Set(ids.filter(id => Number.isInteger(id) && id > 0 && id <= 0xffff))
    const previous = this.subscribers.get(owner)
    if (selected.size) {
      const diagnostics: Subscription['diagnostics'] = new Map()
      for (const id of diagnosticIds) {
        if (selected.has(id)) diagnostics.set(id, previous?.diagnostics.get(id) ?? { since: Date.now() })
      }
      this.subscribers.set(owner, { selected, diagnostics, deliver })
    } else {
      this.subscribers.delete(owner)
    }
    const active = new Set<number>()
    for (const { diagnostics } of this.subscribers.values()) {
      for (const id of diagnostics.keys()) active.add(id)
    }
    // 保留已有轮转位置，加入/移除一台电机不会让队首长期占用链路。
    this.queue = this.queue.filter(id => active.delete(id)).concat([...active])
    if (this.inFlight && !this.queue.includes(this.inFlight.id)) this.inFlight = undefined
    if (this.pendingAck && !this.queue.includes(this.pendingAck.request.id)) this.pendingAck = undefined
    this.schedule()
  }

  setConnected(connected: boolean): void {
    if (this.connected === connected) return
    this.connected = connected
    if (connected) {
      for (const { diagnostics } of this.subscribers.values()) {
        for (const entry of diagnostics.values()) entry.since = Date.now()
      }
    } else {
      this.invalidate()
    }
    this.schedule()
  }

  resetProject(): void {
    this.invalidate()
    this.subscribers.clear()
    this.queue = []
    this.schedule()
  }

  private invalidate(): void {
    this.inFlight = undefined
    this.pendingAck = undefined
    this.clearSource('base')
    this.clearSource('diagnostic')
  }

  clearSource(source: AxisDetailFrame['source']): void {
    const frame = { source, receivedAt: Date.now(), data: [] }
    for (const { deliver, diagnostics } of this.subscribers.values()) {
      if (source === 'base' || diagnostics.size) deliver(frame)
    }
  }

  ingestDiagnosticPush(msg: CppEnvelope): void {
    if (!this.connected || !this.queue.length || !isCppAckOk(msg.result) || !Array.isArray(msg.result.data)) return
    const receivedAt = Date.now()
    // 和本机 C++ 的 envelope 一样，毫秒时间戳可用于剔除本次选择前发出的包。
    const sentAt = msg.timestamp >= 1e12 ? msg.timestamp : receivedAt
    if (!msg.result.data.length) {
      for (const { diagnostics, deliver } of this.subscribers.values()) {
        if (diagnostics.size && [...diagnostics.values()].every(entry => entry.since <= sentAt)) {
          deliver({ source: 'diagnostic', receivedAt, data: [] })
        }
      }
      if (this.pendingAck && sentAt >= this.pendingAck.request.startedAt) this.pendingAck = undefined
      if (this.inFlight && sentAt >= this.inFlight.startedAt) {
        this.inFlight = undefined
        this.schedule()
      }
      return
    }
    const samples = msg.result.data.map(diagnosticItem).filter((item): item is AxisInfo => item !== null)
    for (const { diagnostics, deliver } of this.subscribers.values()) {
      const data = samples.filter(({ deviceId }) => {
        const active = diagnostics.get(deviceId)
        return active && sentAt >= active.since
      })
      if (!data.length) continue
      deliver({ source: 'diagnostic', receivedAt, data })
    }
    const answers = (request: PollRequest) =>
      sentAt >= request.startedAt && samples.some(item => item.deviceId === request.id)
    if (this.pendingAck && answers(this.pendingAck.request)) this.pendingAck = undefined
    if (this.inFlight && answers(this.inFlight)) {
      this.inFlight = undefined
      this.schedule()
    }
  }

  ingestBase(result: CppAckResult | undefined): void {
    if (!this.subscribers.size || !this.connected || !isCppAckOk(result) || !Array.isArray(result.data)) return
    if (!result.data.length) {
      this.clearSource('base')
      return
    }
    const receivedAt = Date.now()
    for (const { selected, deliver } of this.subscribers.values()) {
      const data = result.data.flatMap(raw => {
        if (!raw || typeof raw !== 'object' || !('deviceId' in raw) || !selected.has(raw.deviceId as number)) return []
        const item = parseAxisItem(raw)
        return item ? [item] : []
      })
      if (data.length) deliver({ source: 'base', receivedAt, data })
    }
  }

  private schedule(): void {
    if (!this.connected || !this.queue.length) {
      clearTimeout(this.timer)
      this.timer = undefined
    } else if (!this.inFlight && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.flushAck()
        void this.poll()
      }, AXIS_DETAIL_POLL_INTERVAL_MS)
      this.timer.unref?.()
    }
  }

  private flushAck(): void {
    const fallback = this.pendingAck
    if (!fallback) return
    this.pendingAck = undefined
    for (const [owner, token] of fallback.request.recipients) {
      const sub = this.subscribers.get(owner)
      if (sub?.diagnostics.get(fallback.request.id) === token) sub.deliver(fallback.frame)
    }
  }

  private async poll(): Promise<void> {
    const id = this.queue.shift()
    if (id === undefined) return
    this.queue.push(id)
    const request: PollRequest = { id, startedAt: Date.now(), recipients: new Map() }
    for (const [owner, sub] of this.subscribers) {
      const token = sub.diagnostics.get(id)
      if (token) request.recipients.set(owner, token)
    }
    this.inFlight = request
    try {
      const result = await this.read(id)
      if (this.inFlight !== request || !isCppAckOk(result) || !Array.isArray(result.data)) return
      const data = result.data.flatMap(raw => {
        const item = diagnosticItem(raw)
        return item?.deviceId === id ? [item] : []
      })
      if (!data.length) return
      // C++ 可以先回 ACK，再独立上报同次读取。留到下一轮开始前发布回退值，
      // 保留实际到包时间；连续两次独立上报即使读数一样也都要送给曲线。
      this.pendingAck = { request, frame: { source: 'diagnostic', receivedAt: Date.now(), data } }
    } catch {
      // 单轴超时或断连只留下采样缺口，下一台仍按轮次读取。
    } finally {
      if (this.inFlight === request) {
        this.inFlight = undefined
        this.schedule()
      }
    }
  }
}
