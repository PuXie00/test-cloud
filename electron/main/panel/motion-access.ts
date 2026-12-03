import type { PanelStatus } from '../../../shared/panel/types'
import type { LicenseState } from '../../../shared/csocket/license'
import { classifyHaCommand } from '../../../shared/ha/command-class'

const hardwareMotionCommands = new Set([
  'Opera|enable', 'Opera|couple', 'Opera|jog', 'Opera|moveAbs', 'Opera|moveTarget', 'Opera|setPosition',
  'Opera|torqueTest', 'Opera|brakeTest', 'Opera|actionPrepare', 'Opera|actionSyncPrepare',
  'Opera|actionSyncCall', 'Opera|actionSyncRelease', 'Opera|syncMovePrepare', 'Opera|syncMovebegin',
  'Opera|syncAdjustSpeed', 'Opera|ruleStart', 'Config2|actionDataSave',
])

const allZero = (items: unknown[], key: string): boolean =>
  items.length > 0 && items.every(item => item && typeof item === 'object' && Reflect.get(item, key) === 0)

/** 在实际写 C++ 前核对。取消准备和 GO 共用报文名，以本次请求头区分。 */
export function motionAccessError(
  board: PanelStatus['state'], license: LicenseState, command: string, params: unknown[], header: unknown[] = [], stopped = false,
): string | null {
  if (board === 'disabled' || !hardwareMotionCommands.has(command)) return null
  if (classifyHaCommand(command, params) === 'stop') return null
  if (command === 'Opera|enable' && allZero(params, 'enableFlag')) return null
  if (command === 'Opera|couple' && allZero(params, 'coupleFlag')) return null
  if ((command === 'Opera|actionSyncRelease' || command === 'Opera|syncMovebegin') && allZero(header, 'startFlag')) return null
  if (board !== 'online') return '按键板未通过校验或已离线'
  if (stopped) return '实体总停止尚未确认'
  if (!license.passed || license.info?.status !== 'valid') return '软件授权未通过校验'
  return null
}
