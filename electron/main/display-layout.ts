import type { ConsoleDisplay, DisplayAssignment, DisplayRect, DisplayRole } from '../../shared/console-displays'

export type DisplayBounds = Record<DisplayRole, DisplayRect>

export function shouldFullscreenSingleScreen(platform: NodeJS.Platform, isPackaged: boolean) {
  return platform === 'linux' && isPackaged
}

export function initialMainWindowLayout(
  primary: DisplayRect,
  build: { platform: NodeJS.Platform; isPackaged: boolean; isThreeScreenBuild: boolean },
) {
  if (!build.isThreeScreenBuild && shouldFullscreenSingleScreen(build.platform, build.isPackaged)) {
    return { ...primary, fullscreen: true }
  }
  return { width: 1440, height: 900, minWidth: 1440, minHeight: 900 }
}

export function isDisplayAssignment(value: unknown): value is DisplayAssignment {
  if (!value || typeof value !== 'object') return false
  const map = value as Partial<DisplayAssignment>
  const ids = [map.left, map.right, map.lower]
  return ids.every(Number.isSafeInteger) && new Set(ids).size === ids.length
}

export function resolveDisplayAssignment(
  displays: ConsoleDisplay[],
  saved: DisplayAssignment | null,
): DisplayAssignment | null {
  if (displays.length < 3) return null
  if (saved) {
    const connected = new Set(displays.map(display => display.id))
    return Object.values(saved).every(id => connected.has(id)) ? saved : null
  }

  // 缩放比例会影响系统的逻辑宽度。用宽高比认窄屏，同等形状时优先下方。
  const ratio = (display: ConsoleDisplay) => display.bounds.width / display.bounds.height
  const [lower, ...others] = [...displays].sort((a, b) =>
    ratio(a) - ratio(b) || b.bounds.y - a.bounds.y || a.id - b.id)
  const area = (display: ConsoleDisplay) => display.bounds.width * display.bounds.height * display.scaleFactor ** 2
  const large = others.sort((a, b) => area(b) - area(a) || a.id - b.id).slice(0, 2)
  const [left, right] = large.sort((a, b) => a.bounds.x - b.bounds.x || a.id - b.id)
  return { left: left.id, right: right.id, lower: lower.id }
}

/** 单屏需要容纳原工作台。优先保留大屏上的操作位，即使系统把窄屏标为主屏。 */
export function singleDisplayId(displays: ConsoleDisplay[], preferred: number[]): number {
  const widest = Math.max(...displays.map(({ bounds }) => bounds.width))
  const candidates = displays.filter(({ bounds }) => bounds.width >= widest * 0.75)
  const preferredId = preferred.find(id => candidates.some(display => display.id === id))
  return preferredId ?? candidates.sort((a, b) => b.bounds.width - a.bounds.width)[0].id
}

export function boundsForAssignment(displays: ConsoleDisplay[], assignment: DisplayAssignment): DisplayBounds {
  const byId = new Map(displays.map(display => [display.id, display.bounds]))
  return { left: byId.get(assignment.left)!, right: byId.get(assignment.right)!, lower: byId.get(assignment.lower)! }
}

/** 免检测时仍使用显示器原尺寸。少一块屏就让窗口共用显示器。 */
export function simulateDisplayBounds(displays: ConsoleDisplay[], assignment: DisplayAssignment | null): DisplayBounds {
  const available = assignment ?? resolveDisplayAssignment(displays, null)
  let hosts: DisplayBounds
  if (available) {
    hosts = boundsForAssignment(displays, available)
  } else {
    const [first, second = first] = [...displays].sort((a, b) =>
      a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y || a.id - b.id)
    const a = first.bounds, b = second.bounds
    const ratioA = a.width / a.height, ratioB = b.width / b.height
    if (ratioA <= ratioB / 2) hosts = { left: b, right: b, lower: a }
    else if (ratioB <= ratioA / 2) hosts = { left: a, right: a, lower: b }
    else hosts = { left: a, right: b, lower: a }
  }
  const { left, lower } = hosts
  // 依照所在显示器的逻辑高度换算宽度，兼容各屏不同的 DPI。
  const width = Math.max(1, Math.min(lower.width, Math.round(lower.height * left.width / left.height / 4)))
  return { ...hosts, lower: { ...lower, width } }
}
