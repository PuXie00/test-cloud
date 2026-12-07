/** 旧工程缺少驱动器限位开关时，沿用设备默认值 1（开启）。 */
export const normalizeMotorLimitEnable = (value: unknown): 0 | 1 =>
  value === 0 || value === "0" || value === false ? 0 : 1;
