import type { AxisInfo } from './axis-info'

/** 详情一次读取选中的多台电机；两轮请求之间的间隔。 */
export const AXIS_DETAIL_POLL_INTERVAL_MS = 100
export const AXIS_DETAIL_ACK_TIMEOUT_MS = 800
export const AXIS_DETAIL_QUERY = 'Info|readAxisDiagnosticsPolling'
export const AXIS_DETAIL_ADDRESS = '0x0031'

export const AXIS_DIAGNOSTIC_FIELDS = [
  'ioInputState', 'ioOutputState', 'motorPhaseCurrent', 'driveStatusWord',
  'positionFollowingError', 'dcBusVoltage', 'controlBusVoltage', 'ethercatNetworkLinkState', 'commandSpeed',
] as const

export const selectedAxisIds = (ids: readonly number[]): Set<number> =>
  new Set(ids.filter(id => Number.isInteger(id) && id > 0 && id <= 0xffff))

/** PLC 一次 ACK 可能只返回部分轴、部分字段。只转发该次请求的有效诊断值。 */
export function readAxisDiagnosticRows(rows: unknown, selected: ReadonlySet<number>): AxisInfo[] {
  if (!Array.isArray(rows)) return []
  const result: AxisInfo[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object' || !selected.has(raw.deviceId)) continue
    const row: AxisInfo = { deviceId: raw.deviceId }
    for (const field of AXIS_DIAGNOSTIC_FIELDS) {
      const value: unknown = raw[field]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      if ((field === 'ioInputState' || field === 'ioOutputState')
        && (!Number.isInteger(value) || value < 0 || value > 0xffffffff)) continue
      if ((field === 'driveStatusWord' || field === 'ethercatNetworkLinkState')
        && (!Number.isInteger(value) || value < 0 || value > 0xffff)) continue
      row[field] = value
    }
    if (Object.keys(row).length > 1) result.push(row)
  }
  return result
}

export type AxisDetailFrame = {
  source: 'base' | 'diagnostic'
  receivedAt: number
  /** 空数组表示该来源的实时状态已失效。 */
  data: AxisInfo[]
}
