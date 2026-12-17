import { describe, expect, it, vi } from 'vitest'
import { configureGraphics } from '../electron/main/graphics'

const createApp = () => ({
  disableHardwareAcceleration: vi.fn(),
  commandLine: { appendSwitch: vi.fn() },
})

describe('控台图形加速', () => {
  it('Linux 有显卡时保留硬件加速，仅关闭 GPU 合成并设置堆上限', () => {
    const app = createApp()
    configureGraphics(app, 'linux', '5.15.0', true)
    expect(app.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(app.commandLine.appendSwitch.mock.calls).toEqual([
      ['disable-gpu-compositing'],
      ['js-flags', '--max-old-space-size=4096'],
    ])
  })

  it('Linux 没有显卡时使用 SwiftShader 绘制 WebGL', () => {
    const app = createApp()
    configureGraphics(app, 'linux', '5.15.0', false)
    expect(app.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(app.commandLine.appendSwitch.mock.calls).toEqual([
      ['disable-gpu-compositing'],
      ['js-flags', '--max-old-space-size=4096'],
      ['use-gl', 'angle'],
      ['use-angle', 'swiftshader'],
      ['enable-unsafe-swiftshader'],
    ])
  })

  it('Windows 7 保留原有的禁用硬件加速策略', () => {
    const app = createApp()
    configureGraphics(app, 'win32', '6.1.7601')
    expect(app.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(app.commandLine.appendSwitch).not.toHaveBeenCalled()
  })

  it.each(['win32', 'darwin'] as const)('%s 新系统沿用默认图形设置', (platform) => {
    const app = createApp()
    configureGraphics(app, platform, '10.0.22631')
    expect(app.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(app.commandLine.appendSwitch).not.toHaveBeenCalled()
  })
})
