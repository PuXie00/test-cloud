import type { AxisInfo } from './axis-info'

/** 最多每 100ms 查询一台轴，共用一个在途请求。 */
export const AXIS_DETAIL_POLL_INTERVAL_MS = 100
export const AXIS_DETAIL_ACK_TIMEOUT_MS = 800
export const AXIS_DETAIL_QUERY = 'Information|readAxisDiagnosticsPolling'

export const AXIS_DIAGNOSTIC_FIELDS = [
  'ioInputState', 'ioOutputState', 'motorPhaseCurrent', 'driveStatusWord',
  'positionFollowingError', 'dcBusVoltage', 'controlBusVoltage', 'ethercatNetworkLinkState', 'commandSpeed',
] as const

export type AxisDetailFrame = {
  source: 'base' | 'diagnostic'
  receivedAt: number
  /** 空数组表示该来源的实时状态已失效。 */
  data: AxisInfo[]
}
