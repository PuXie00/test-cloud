/** 设备在哪台主控上：[模型或电机 id, 主控 id]。设备 id 在工程里互不重复，模型和电机放在一起 */
export type DeviceOwner = readonly [deviceId: number, plcId: number];

export const isDeviceOwners = (value: unknown): value is DeviceOwner[] =>
  Array.isArray(value) && value.length <= 65535 && value.every((row) =>
    Array.isArray(row) && row.length === 2 && row.every((id) => Number.isInteger(id) && id > 0));
