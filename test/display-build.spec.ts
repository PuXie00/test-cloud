import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error The packaging entry point is a Node ES module.
import { installerConfig, selectScreen } from '../scripts/build-console.mjs'

describe('屏型打包', () => {
  it('用 false 选择三屏，缺省和 true 选择单屏，命令行优先', () => {
    expect(selectScreen(undefined, {})).toBe('single')
    expect(selectScreen(undefined, { IS_THREE_SCREEN: 'true' })).toBe('single')
    expect(selectScreen(undefined, { IS_THREE_SCREEN: 'false' })).toBe('three')
    expect(selectScreen('single', { IS_THREE_SCREEN: 'false' })).toBe('single')
    expect(selectScreen('three', { IS_THREE_SCREEN: 'true' })).toBe('three')
  })

  it.each(['production', 'staging'])('%s 分开写安装包，Linux 三屏包含对应更新标识', async (mode) => {
    const single = await installerConfig(mode, 'single')
    const three = await installerConfig(mode, 'three')
    expect(three.extends).toBe(mode === 'staging' ? 'electron-builder.dev.json' : 'electron-builder.json')
    expect(three.win.extraFiles).toBeUndefined() // YXZ.exe comes from the base config once.
    expect(single.directories.output).toMatch(/\/single-screen$/)
    expect(three.directories.output).toMatch(/\/three-screen$/)
    expect(single.win.artifactName).toContain('single-screen')
    expect(single.linux.artifactName).toContain('single-screen')
    expect(three.win.artifactName).toContain('three-screen')
    expect(three.linux.artifactName).toContain('three-screen')
    expect(three.linux.extraResources).toContainEqual({ from: 'build/linux/three-screen-product', to: 'linux/three-screen-product' })
    expect(single.linux.extraResources).not.toEqual(three.linux.extraResources)
  })
})

describe('启动时的屏幕检测', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it.each([
    [true, 'false', false],
    [false, 'true', true],
    [true, undefined, true],
    [false, undefined, false],
    [true, 'other', true],
  ] as const)('构建默认 %s、现场覆盖 %s，得到 %s', async (buildDefault, override, expected) => {
    vi.stubGlobal('__THREE_SCREEN_BUILD__', true)
    vi.stubGlobal('__IGNORE_THREE_SCREEN_DETECTION__', buildDefault)
    vi.stubEnv('IGNORE_THREE_SCREEN_DETECTION', override)
    vi.stubEnv('IS_THREE_SCREEN', 'true')
    const config = await import('../electron/main/display-build')
    expect(config.ignoreThreeScreenDetection).toBe(expected)
    expect(config.isThreeScreenBuild).toBe(true)
  })
})
