export type PanelSensitivity = { p: number; r: number; y: number }

export const PANEL_SENSITIVITY_MIN = 10
export const PANEL_SENSITIVITY_MAX = 100
export const PANEL_SENSITIVITY_STEP = 5
export const DEFAULT_PANEL_SENSITIVITY: PanelSensitivity = { p: 50, r: 50, y: 50 }

export function parsePanelSensitivity(value: unknown): PanelSensitivity | null {
  if (!value || typeof value !== 'object') return null
  const { p, r, y } = value as PanelSensitivity
  const valid = [p, r, y].every(n => Number.isInteger(n) && n >= PANEL_SENSITIVITY_MIN &&
    n <= PANEL_SENSITIVITY_MAX && n % PANEL_SENSITIVITY_STEP === 0)
  return valid ? { p, r, y } : null
}
