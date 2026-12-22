import { createHash, verify } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error 发版脚本是 .mjs，没有类型
import { generateSigningKeys, packBuiltUpdate, packUpdate } from '../scripts/update-package.mjs'

const version = '1.2.0'
const binary = Buffer.from('test installer')
const sha512 = (data: Buffer) => createHash('sha512').update(data).digest('base64')
const keys = generateSigningKeys()
type ReleaseCase = [target: string, platform: string, product: string, arch: string, suffix: string, index: string]
const cases: ReleaseCase[] = [
  ['win-pc', 'win32', 'yzapp', 'x64', 'x64.exe', 'latest-win32-x64.json'],
  ['linux-single', 'linux', 'yzapp', 'x64', 'x64.tar.gz', 'latest-linux-x64.json'],
  ['linux-three', 'linux', 'yzapp-three-screen', 'x64', 'x64.tar.gz', 'latest-linux-x64-three-screen.json'],
  ['linux-three', 'linux', 'yzapp-three-screen', 'arm64', 'arm64.tar.gz', 'latest-linux-arm64-three-screen.json'],
]

describe('按正式安装包的构建记录签发更新', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-sign-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  const fixture = async ([target, platform, product, arch, suffix]: ReleaseCase = cases[1]) => {
    const file = `yzapp-${target}_${version}_${suffix}`
    const installer = path.join(dir, file)
    const recordPath = path.join(dir, 'build-info.json')
    const record = {
      format: 1, mode: 'production', target, platform, product, arch, version,
      installer: { file, size: binary.length, sha512: sha512(binary) },
    }
    await fs.writeFile(installer, binary)
    await fs.writeFile(recordPath, JSON.stringify(record))
    return {
      record, recordPath,
      options: { installer, target, version, privateKeyPem: keys.privateKeyPem, notes: '更新内容' },
    }
  }

  it.each(cases)('%s %s %s %s 清单、签名和更新索引均指向同一发行版本', async (...params) => {
    const { record, options } = await fixture(params)
    const { target, platform, product, arch } = record
    const { packagePath, latestPath } = await packBuiltUpdate(options)
    expect(packagePath).toBe(path.join(dir, `yzapp-${target}_${version}_${arch}.yzupd`))
    expect(latestPath).toBe(path.join(dir, params[5]))
    const latest = JSON.parse(await fs.readFile(latestPath, 'utf8'))
    const packageBytes = await fs.readFile(packagePath)
    const expected = { target, platform, product, arch, version, notes: options.notes }
    expect(latest).toMatchObject({
      ...expected, file: path.basename(packagePath), size: packageBytes.length, sha512: sha512(packageBytes),
    })
    const { default: extractZip } = await import('extract-zip')
    const unpacked = path.join(dir, 'unpacked')
    await extractZip(packagePath, { dir: unpacked })
    const bytes = await fs.readFile(path.join(unpacked, 'manifest.json'))
    const signature = await fs.readFile(path.join(unpacked, 'manifest.sig'), 'utf8')
    expect(verify(null, bytes, keys.publicKeyPem, Buffer.from(signature, 'base64'))).toBe(true)
    expect(JSON.parse(bytes.toString())).toMatchObject({ ...expected, format: 1, installer: record.installer })
    expect(await fs.readFile(path.join(unpacked, record.installer.file))).toEqual(binary)
  })

  it.each([
    { mode: 'staging' }, { format: 2 }, { target: 'linux-three' }, { product: 'yzapp-three-screen' },
    { platform: 'win32' }, { version: '1.2.1' }, { arch: 'arm64' }, { arch: undefined },
    { installer: { file: '../other.tar.gz' } },
  ])('拒绝错误的构建记录 %j', async changes => {
    const { record, recordPath, options } = await fixture()
    await fs.writeFile(recordPath, JSON.stringify({ ...record, ...changes }))
    await expect(packBuiltUpdate(options)).rejects.toThrow()
    expect((await fs.readdir(dir)).sort()).toEqual(['build-info.json', record.installer.file])
  })

  it('不猜发行版本，不允许改名替换或只复制安装包', async () => {
    const { recordPath, options } = await fixture()
    await expect(packBuiltUpdate({ ...options, target: undefined })).rejects.toThrow('--target')
    await expect(packBuiltUpdate({ ...options, target: 'linux-three' })).rejects.toThrow('不匹配')
    const renamed = path.join(dir, 'renamed.tar.gz')
    await fs.copyFile(options.installer, renamed)
    await expect(packBuiltUpdate({ ...options, installer: renamed })).rejects.toThrow('文件名')
    await fs.rm(recordPath)
    await expect(packBuiltUpdate(options)).rejects.toThrow('build-info.json')
  })

  it.each(['linux-single', 'linux-three'])('%s 只允许签发完整的 .tar.gz 文件名，拒绝系统安装包', async target => {
    for (const file of ['yzapp.deb', 'yzapp.exe', 'yzapp.gz', 'yzapp.tar']) {
      const installer = path.join(dir, file)
      await fs.writeFile(installer, binary)
      await expect(packUpdate({ target, installer, privateKeyPem: keys.privateKeyPem, version, outDir: dir }))
        .rejects.toThrow('认不出安装程序')
    }
  })

  it('签发前校验安装包长度和摘要，即使大小没变也拒绝被替换的包', async () => {
    const { options } = await fixture()
    await fs.writeFile(options.installer, binary.subarray(1))
    await expect(packBuiltUpdate(options)).rejects.toThrow('构建记录不一致')
    await fs.writeFile(options.installer, Buffer.alloc(binary.length, 1))
    await expect(packBuiltUpdate(options)).rejects.toThrow('构建记录不一致')
  })
})
