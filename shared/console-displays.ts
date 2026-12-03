export const DISPLAY_VIEW_NAMES = {
  right: 'console-display-right',
  lower: 'console-display-lower',
} as const

export const DISPLAY_CHANNELS = {
  state: 'console-displays:state',
  changed: 'console-displays:changed',
  assignment: 'console-displays:assignment',
  restore: 'console-displays:restore',
  single: 'console-displays:single',
  identify: 'console-displays:identify',
} as const

export type DisplayRole = 'left' | 'right' | 'lower'
export type DisplayAssignment = Record<DisplayRole, number>
export type DisplayRect = { x: number; y: number; width: number; height: number }
export type ConsoleDisplay = { id: number; label: string; bounds: DisplayRect; scaleFactor: number }

export type DisplayState = {
  mode: 'single' | 'triple'
  edition: 'single' | 'triple'
  simulated: boolean
  reason: 'missing-displays' | 'view-closed' | 'manual-single' | null
  displays: ConsoleDisplay[]
  assignment: DisplayAssignment | null
}

export type ConsoleDisplaysAPI = {
  getState(): Promise<DisplayState>
  onChange(listener: (state: DisplayState) => void): () => void
  setAssignment(assignment: DisplayAssignment | null): Promise<DisplayState>
  restore(): Promise<DisplayState>
  useSingle(): Promise<DisplayState>
  identify(): Promise<void>
}
