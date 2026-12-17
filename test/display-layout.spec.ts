import { describe, expect, it } from 'vitest'
import type { ConsoleDisplay } from '../shared/console-displays'
import { initialMainWindowLayout, isDisplayAssignment, resolveDisplayAssignment, simulateDisplayBounds, singleDisplayId } from '../electron/main/display-layout'

const monitor = (id: number, x: number, y: number, width: number, height: number, scaleFactor = 1): ConsoleDisplay =>
  ({ id, label: String(id), bounds: { x, y, width, height }, scaleFactor })
const displays = [
  monitor(7, 0, 0, 1536, 864, 1.25),
  monitor(4, -1920, 0, 1920, 1080),
  monitor(9, -240, 1080, 480, 1080),
]

describe('主窗口启动布局', () => {
  it.each([[1920, 1080], [1280, 720]])('Linux 单屏安装版按主屏 %d×%d 全屏启动', (width, height) => {
    const primary = { x: -width, y: 30, width, height }
    expect(initialMainWindowLayout(primary, {
      platform: 'linux', isPackaged: true, isThreeScreenBuild: false,
    })).toEqual({ ...primary, fullscreen: true })
  })

  it.each([
    { platform: 'linux', isPackaged: false, isThreeScreenBuild: false },
    { platform: 'linux', isPackaged: true, isThreeScreenBuild: true },
    { platform: 'win32', isPackaged: true, isThreeScreenBuild: false },
    { platform: 'darwin', isPackaged: true, isThreeScreenBuild: false },
  ] as const)('开发态、三屏版和其他平台保留原始窗口尺寸 %o', build => {
    expect(initialMainWindowLayout(displays[0].bounds, build)).toEqual({
      width: 1440, height: 900, minWidth: 1440, minHeight: 900,
    })
  })
})

describe('三屏工作台的窗口分配', () => {
  it('按宽高比认窄屏，桌面坐标区分两个大屏，兼容负坐标和不同缩放', () => {
    expect(resolveDisplayAssignment(displays, null)).toEqual({ left: 4, right: 7, lower: 9 })
  })

  it('优先用户指定的角色，缺少指定显示器时回退，重新接入后恢复', () => {
    const assigned = { left: 7, right: 4, lower: 9 }
    expect(resolveDisplayAssignment(displays, assigned)).toEqual(assigned)
    expect(resolveDisplayAssignment([...displays.slice(0, 2), monitor(20, 0, 1080, 480, 1080)], assigned)).toBeNull()
    expect(resolveDisplayAssignment([...displays].reverse(), assigned)).toEqual(assigned)
    expect(resolveDisplayAssignment(displays.slice(1), null)).toBeNull()
  })

  it('拒绝重复的屏幕、缺少角色和非数值的旧配置', () => {
    expect(isDisplayAssignment({ left: 0, right: 1, lower: 1 })).toBe(false)
    expect(isDisplayAssignment({ left: 0, right: 1 })).toBe(false)
    expect(isDisplayAssignment({ left: 0, right: 1, lower: '2' })).toBe(false)
    expect(isDisplayAssignment({ left: 0, right: 1, lower: 2 })).toBe(true)
  })

  it('回退时优先可用大屏，即使首选屏是窄屏或已经拔掉', () => {
    expect(singleDisplayId(displays, [9, 7])).toBe(7)
    expect(singleDisplayId(displays.slice(1), [7, 9])).toBe(4)
    expect(singleDisplayId(displays.slice(2), [7])).toBe(9)
  })

  it('开发机只接一屏时两个大窗都铺满，窄窗贴边占整屏高度', () => {
    const screen = monitor(1, -1600, 30, 1600, 900)
    expect(simulateDisplayBounds([screen], null)).toEqual({
      left: screen.bounds, right: screen.bounds,
      lower: { ...screen.bounds, width: 400 },
    })
  })

  it('开发机接两块大屏时按桌面位置分屏，窄窗共用左屏，保持全高和四分之一宽', () => {
    const left = monitor(4, 0, 0, 1536, 864, 1.25)
    const right = monitor(8, 1536, 0, 1920, 1080)
    expect(simulateDisplayBounds([right, left], null)).toEqual({
      left: left.bounds, right: right.bounds,
      lower: { ...left.bounds, width: 384 },
    })
  })

  it('已有下方窄屏时使用其实际位置，缺少一块大屏也能预览三窗', () => {
    const [right, left, lower] = displays
    for (const connected of [[lower, left], [left, lower]]) {
      expect(simulateDisplayBounds(connected, null)).toEqual({
        left: left.bounds, right: left.bounds, lower: lower.bounds,
      })
    }
    expect(simulateDisplayBounds(displays, null)).toEqual({
      left: left.bounds, right: right.bounds, lower: lower.bounds,
    })
  })

  it('三块常规开发显示器可指定角色，参数窗在分配的屏上按整屏高度换算宽度', () => {
    const lower = monitor(12, -20, 1080, 1280, 720, 1.5)
    expect(simulateDisplayBounds([displays[0], displays[1], lower], { left: 7, right: 4, lower: 12 })).toEqual({
      left: displays[0].bounds, right: displays[1].bounds, lower: { ...lower.bounds, width: 320 },
    })
  })
})
