export type PanelSensitivity = { p: number; r: number; y: number }

/** 旋钮的换算，按 100% 灵敏度给出，实际乘以本机设置的百分比。 */
export type PanelEncoderStandard = {
  defaultPercent: number
  jogStepPercent: number // 按住使能时每个计数调节的原始幅度，百分点
  fullOutputPercent: number // 原始幅度拧到这里就输出满幅，再拧保持满幅
  previewPerCount: number // 未按使能慢转时每个计数让影子转过的角度，°
  previewSlowCps: number // 转速不超过这里时影子按最小步长微调，计数/秒
  previewMaxGain: number // 转速到 fullScaleCps 时影子步长的倍率，再快也不增加
  fullScaleCps: number // 松开时转速显示的满幅，计数/秒
}

/**
 * 三根虚轴各自的灵敏度标准：P 摇杆 → 虚轴 1，R 旋钮 → 虚轴 2，Y 旋钮 → 虚轴 3。
 * 默认值用于没有本机设置和「恢复默认」。
 */
export const PANEL_AXIS_SENSITIVITY: {
  readonly p: { readonly defaultPercent: number }
  readonly r: Readonly<PanelEncoderStandard>
  readonly y: Readonly<PanelEncoderStandard>
} = {
  // 只调死区外的响应曲线，各档推到底都能达到本次点动速度上限。
  p: { defaultPercent: 65 },
  r: {
    defaultPercent: 50, jogStepPercent: 5, fullOutputPercent: 50,
    previewPerCount: 0.1, previewSlowCps: 30, previewMaxGain: 20, fullScaleCps: 200,
  },
  y: {
    defaultPercent: 50, jogStepPercent: 5, fullOutputPercent: 50,
    previewPerCount: 0.1, previewSlowCps: 30, previewMaxGain: 20, fullScaleCps: 200,
  },
}

export const PANEL_SENSITIVITY_MIN = 10
export const PANEL_SENSITIVITY_MAX = 100
export const PANEL_SENSITIVITY_STEP = 5
export const DEFAULT_PANEL_SENSITIVITY: PanelSensitivity = {
  p: PANEL_AXIS_SENSITIVITY.p.defaultPercent,
  r: PANEL_AXIS_SENSITIVITY.r.defaultPercent,
  y: PANEL_AXIS_SENSITIVITY.y.defaultPercent,
}

export function parsePanelSensitivity(value: unknown): PanelSensitivity | null {
  if (!value || typeof value !== 'object') return null
  const { p, r, y } = value as PanelSensitivity
  const valid = [p, r, y].every(n => Number.isInteger(n) && n >= PANEL_SENSITIVITY_MIN &&
    n <= PANEL_SENSITIVITY_MAX && n % PANEL_SENSITIVITY_STEP === 0)
  return valid ? { p, r, y } : null
}

// 本机文件没有版本号的是版本 1，那时三根轴默认都是 50%。
const PANEL_SENSITIVITY_FILE_VERSION = 2
const LEGACY_DEFAULT_PERCENT = 50

/** 写入本机文件的内容。带版本号后，存下的任何值都按有意设置对待。 */
export function toSavedPanelSensitivity(value: PanelSensitivity) {
  return { version: PANEL_SENSITIVITY_FILE_VERSION, ...value }
}

/**
 * 读取本机文件。旧版本只调一根轴也会把三根一起写入，仍是旧默认 50% 的轴多半没调过，
 * 按现在的默认值读出；其它值原样保留。
 */
export function parseSavedPanelSensitivity(value: unknown): PanelSensitivity | null {
  const parsed = parsePanelSensitivity(value)
  if (!parsed || (value as { version?: unknown }).version !== undefined) return parsed
  const migrate = (axis: keyof PanelSensitivity) =>
    parsed[axis] === LEGACY_DEFAULT_PERCENT ? DEFAULT_PANEL_SENSITIVITY[axis] : parsed[axis]
  return { p: migrate('p'), r: migrate('r'), y: migrate('y') }
}
