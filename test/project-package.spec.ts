import { describe, expect, it } from 'vitest'
import production from '../electron-builder.json'
import staging from '../electron-builder.dev.json'

describe.each([['正式', production], ['预发布', staging]] as const)('%s安装包的工程目录', (_, config) => {
  it('保留运行时文件，排除本地工程与旧演出快照', () => {
    expect(config.extraFiles.map((entry) => entry.from)).not.toContain('Project')
    const runtime = config.extraFiles.find((entry) => entry.from === 'Runtime')
    expect(runtime?.filter).toEqual(expect.arrayContaining(['**/*', '!config/project.json', '!**/Project/**']))
  })
})
