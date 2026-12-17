import { existsSync } from 'node:fs'
import { release } from 'node:os'

type GraphicsApp = {
  disableHardwareAcceleration(): void
  commandLine: Pick<Electron.CommandLine, 'appendSwitch'>
}

/** 在 app ready 前设置。关闭 GPU 合成仍可绘制 3D，关闭整个硬件加速会一并禁用 WebGL。 */
export function configureGraphics(
  app: GraphicsApp,
  platform = process.platform,
  osRelease = release(),
  hasDri = platform === 'linux' && existsSync('/dev/dri'),
) {
  if (platform === 'win32' && /^6\.1(?:\.|$)/.test(osRelease)) app.disableHardwareAcceleration()
  if (platform !== 'linux') return

  // 保留长时间运行时的合成内存规避措施，让 Electron 正常选择显卡。
  app.commandLine.appendSwitch('disable-gpu-compositing')
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096')
  if (!hasDri) {
    app.commandLine.appendSwitch('use-gl', 'angle')
    app.commandLine.appendSwitch('use-angle', 'swiftshader')
    app.commandLine.appendSwitch('enable-unsafe-swiftshader')
  }
}
