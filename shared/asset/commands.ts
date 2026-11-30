export type AssetWriteCommand =
  | { type: 'deviceAdd' | 'deviceEdit'; deviceId: number }
  | ({ type: 'remarkAdd'; deviceId: number } & AssetRemarkFields)
  | ({ type: 'remarkEdit'; remarkId: number } & AssetRemarkFields)
  | { type: 'remarkDelete'; remarkId: number }

type AssetRemarkFields = { content: string; alarmId?: number | null }

const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** 直接使用轮询的 HoistId；资产登记范围按接口约定为 1～65535。 */
export const isHoistId = (value: unknown): value is number =>
  isPositiveInt(value) && value <= 65535

/** IPC 入参校验，同时把界面操作转换为 C++ 的单项 params。 */
export const assetWriteRequest = (command: AssetWriteCommand) => {
  if (!command || typeof command !== 'object') throw new Error('资产操作无效')
  switch (command.type) {
    case 'deviceAdd':
    case 'deviceEdit': {
      if (!isHoistId(command.deviceId)) throw new Error('设备 ID 无效')
      const params = command.type === 'deviceEdit'
        ? [{ deviceId: command.deviceId, managed: 0 }]
        : [{ deviceId: command.deviceId }]
      return { OptCmd: `Asset|${command.type}`, params }
    }
    case 'remarkAdd':
    case 'remarkEdit': {
      const target = command.type === 'remarkAdd' ? { deviceId: command.deviceId } : { remarkId: command.remarkId }
      if (command.type === 'remarkAdd' ? !isHoistId(command.deviceId) : !isPositiveInt(command.remarkId)) {
        throw new Error('设备或备注 ID 无效')
      }
      const content = typeof command.content === 'string' ? command.content.trim() : ''
      if (!content || Array.from(content).length > 2000) throw new Error('请输入 1 至 2000 字的备注')
      const { alarmId } = command
      if (alarmId != null && !isPositiveInt(alarmId)) throw new Error('报警 ID 无效')
      return {
        OptCmd: `Asset|${command.type}`,
        params: [{ ...target, content, ...(alarmId === undefined ? {} : { alarmId }) }],
      }
    }
    case 'remarkDelete':
      if (!isPositiveInt(command.remarkId)) throw new Error('备注 ID 无效')
      return { OptCmd: 'Asset|remarkDelete', params: [{ remarkId: command.remarkId }] }
    default:
      throw new Error('未知资产操作')
  }
}
