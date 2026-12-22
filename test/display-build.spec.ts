import { afterEach, describe, expect, it, vi } from 'vitest'
import { RELEASE_TARGETS, installerFileName, latestIndexName } from '../shared/release-targets.mjs'
// @ts-expect-error The packaging entry point is a Node ES module.
import { installerConfig, selectTarget } from '../scripts/build-console.mjs'

describe('发行版本打包', () => {
  it('电脑只出电脑版，控台须明确指定机型', () => {
    expect(selectTarget(undefined, 'win32')).toBe('win-pc')
    expect(() => selectTarget(undefined, 'linux')).toThrow('--target')
    expect(() => selectTarget('linux-three', 'win32')).toThrow('linux')
    expect(() => selectTarget('win-pc', 'linux')).toThrow('win32')
    expect(() => selectTarget('win-three', 'win32')).toThrow('--target')
    expect(() => installerFileName('win-pc', '1.0.0', 'arm64')).toThrow('arm64')
    expect(installerFileName('linux-three', '1.0.0', 'arm64')).toBe('yzapp-linux-three_1.0.0_arm64.tar.gz')
    expect(installerConfig('production', 'linux-three', 'arm64').linux.defaultArch).toBe('arm64')
  })

  it.each([
    ['win-pc', 'win', 'x64.exe', 'latest-win32-x64.json'],
    ['linux-single', 'linux', 'x64.tar.gz', 'latest-linux-x64.json'],
    ['linux-three', 'linux', 'x64.tar.gz', 'latest-linux-x64-three-screen.json'],
  ] as const)('%s 构建、签发文件名一致，索引对应发行版本', (target, platform, suffix, index) => {
    const config = installerConfig('production', target, 'x64', 'build-resources/example')
    expect(config.directories.output).toBe('release/${version}/' + target)
    expect(config[platform].artifactName).toBe('yzapp-' + target + '_${version}_' + suffix)
    expect(config[platform].extraFiles[0].from).toMatch(/^build-resources\/example\/YXZ/)
    expect(config.extraFiles).toContainEqual(expect.objectContaining({ from: 'build-resources/example/Runtime' }))
    expect(installerConfig('staging', target, 'x64').directories.output).toBe('release/staging/${version}/' + target)
    expect(latestIndexName(target, 'x64')).toBe(index)
    expect(RELEASE_TARGETS[target].hardware).toBe(platform === 'linux')
  })
})

describe('启动时的屏幕检测', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it.each([['true', 'linux-single'], ['false', 'win-pc']])('单屏开发预览按实体按键开关 %s 显示机型', async (value, expected) => {
    vi.stubEnv('IS_HARDWARE', value)
    vi.stubGlobal('__THREE_SCREEN_BUILD__', false)
    expect((await import('../electron/main/display-build')).releaseTarget).toBe(expected)
  })

  it.each([
    ['win-pc', false, false],
    ['linux-single', false, true],
    ['linux-three', true, true],
  ] as const)('发行包 %s 不允许现场变量覆盖按键、机型和缺屏检测', async (target, three, hardware) => {
    vi.stubGlobal('__RELEASE_TARGET__', target)
    vi.stubGlobal('__YZ_ENV__', { IS_HARDWARE: String(!hardware) })
    vi.stubGlobal('__THREE_SCREEN_BUILD__', !three)
    vi.stubGlobal('__IGNORE_THREE_SCREEN_DETECTION__', true)
    vi.stubEnv('IS_HARDWARE', String(!hardware))
    vi.stubEnv('IGNORE_THREE_SCREEN_DETECTION', 'true')
    vi.stubEnv('YZ_PANEL_CONSOLE_ID', 'desk-1')
    await import('../electron/main/app-env')
    expect(process.env.IS_HARDWARE).toBe(String(hardware))
    expect(process.env.YZ_PANEL_CONSOLE_ID).toBe('desk-1')
    const config = await import('../electron/main/display-build')
    expect(config.releaseTarget).toBe(target)
    expect(config.isThreeScreenBuild).toBe(three)
    expect(config.ignoreThreeScreenDetection).toBe(false)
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
