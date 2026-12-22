import { describe, expect, it } from 'vitest'
import { Packager } from 'electron-builder'
// @ts-expect-error Node 发版脚本没有类型声明
import { installerConfig } from '../scripts/build-console.mjs'

describe.each(['production', 'staging'])('%s 安装包的工程目录', mode => {
  it.each(['win-pc', 'linux-single', 'linux-three'])('%s 合并基础配置后运行程序只复制一次，不带本地工程和授权', async target => {
    const packager = new Packager({ config: installerConfig(mode, target, 'x64', 'assets') })
    await packager.validateConfig()
    const { extraFiles, win, linux } = packager.config
    const shared = extraFiles as { from: string; to: string; filter?: string[] }[]
    expect(shared.map(entry => entry.from)).not.toContain('Project')
    const runtimes = shared.filter(entry => entry.to === 'Runtime')
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].from).toBe('assets/Runtime')
    expect(runtimes[0].filter).toEqual(expect.arrayContaining([
      '**/*', '!config/project.json', '!**/Project/**', '!AuthConfig.ini', '!AuthConfig.init',
    ]))
    const exe = target === 'win-pc' ? 'YXZ.exe' : 'YXZ'
    const platform = target === 'win-pc' ? win : linux
    expect(platform?.extraFiles).toEqual([{ from: 'assets/' + exe, to: exe }])
    if (target !== 'win-pc') {
      expect(linux?.target).toEqual(['dir'])
      expect(packager.config.deb).toBeUndefined()
      const resources = linux?.extraResources as { to: string }[]
      expect(new Set(resources.map(item => item.to)).size).toBe(resources.length)
      expect(resources.map(item => item.to).sort()).toEqual([
        'linux/portable-update.cjs', 'linux/release-target', 'linux/signing-key.ts',
      ])
    }
  })
})
