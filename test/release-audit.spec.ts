import { chmod, link, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
// @ts-expect-error Node 发版脚本没有类型声明
import { checkPackagedFiles, checkRuntime, createPortableArchive, inspectInstaller, writePortableMetadata } from '../scripts/release-audit.mjs'
// @ts-expect-error Node 发版脚本没有类型声明
import { installerConfig } from '../scripts/build-console.mjs'
import { installerFileName } from '../shared/release-targets.mjs'

let temp: string
let root: string
const version = '1.1.0-rc.1'
const helper = (name: string) => path.join(root, 'resources', 'linux', name)
beforeEach(async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'yz-release-'))
  root = path.join(temp, 'linux-unpacked')
  await mkdir(root)
  await mkdir(path.join(root, 'Runtime'))
  await mkdir(path.join(root, 'resources', 'linux'), { recursive: true })
  await writeFile(path.join(root, 'resources', 'app.asar'), 'app')
})
afterEach(async () => rm(temp, { recursive: true, force: true }))

async function populate(win: boolean, arch = 'x64') {
  const header = Buffer.alloc(128)
  if (win) {
    header.write('MZ')
    header.writeUInt32LE(64, 60)
    header.write('PE', 64)
    header.writeUInt16LE(0x8664, 68)
  } else {
    header.writeUInt32BE(0x7f454c46)
    header[4] = 2
    header[5] = 1
    header.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
    await writeFile(path.join(root, 'yzapp'), header, { mode: 0o755 })
  }
  for (const name of ['Runtime/YzRuntime', 'YXZ']) {
    await writeFile(path.join(root, name + (win ? '.exe' : '')), header, { mode: 0o755 })
  }
}

async function addHelpers(target: string) {
  for (const name of ['portable-update.cjs', 'signing-key.ts']) await writeFile(helper(name), 'mock')
  await writeFile(helper('release-target'), target)
}

it('电脑版检查运行程序的真实文件头、授权配置和工程快照', async () => {
  await populate(true)
  const verify = () => checkPackagedFiles(root, 'win-pc', 'x64')
  await verify()
  await writeFile(path.join(root, 'Runtime', 'AuthConfig.ini'), 'mock')
  await expect(verify()).rejects.toThrow('AuthConfig.ini')
  await rm(path.join(root, 'Runtime', 'AuthConfig.ini'))
  await mkdir(path.join(root, 'Runtime', 'config'))
  await writeFile(path.join(root, 'Runtime', 'config', 'project.json'), '{}')
  await expect(verify()).rejects.toThrow('project.json')
  await writeFile(path.join(root, 'YXZ.exe'), Buffer.alloc(80))
  await expect(verify()).rejects.toThrow('x64')
})

it('两个控台包都要带升级工具，只允许对应机型的标识与正确架构', async () => {
  await populate(false)
  const verify = (target: string) => checkPackagedFiles(root, target, 'x64', version)
  await expect(checkRuntime(root, 'linux-single', 'arm64')).rejects.toThrow('arm64')
  await expect(verify('linux-single')).rejects.toThrow('portable-update.cjs')
  await addHelpers('linux-single')
  await writePortableMetadata(root, version)
  await verify('linux-single')
  await expect(verify('linux-three')).rejects.toThrow('升级标识')
  await writeFile(helper('release-target'), 'linux-three')
  await verify('linux-three')
  await writeFile(path.join(root, 'Runtime', 'YzRuntime.exe'), 'mixed')
  await expect(verify('linux-three')).rejects.toThrow('平台不匹配')
})

it.each([['linux-single', 'x64'], ['linux-three', 'arm64']] as const)(
  '%s %s 可直接拷贝程序目录，签发归档解压后文件清单和版本一致',
  async (target, arch) => {
    await populate(false, arch)
    await addHelpers(target)
    const yxz = path.join(root, 'YXZ')
    const runtime = path.join(root, 'Runtime/YzRuntime')
    const original = path.join(temp, 'source-YXZ')
    if (process.platform === 'linux') {
      // 模拟从 Windows 复制的源文件，以及打包工具用硬链接复用源文件的情况。
      await chmod(yxz, 0o644)
      await chmod(runtime, 0o744)
      await link(yxz, original)
      await checkRuntime(root, target, arch)
      expect((await stat(yxz)).mode & 0o777).toBe(0o644)
    }
    await mkdir(path.join(root, 'Runtime/config'))
    await writeFile(path.join(root, 'Runtime/config/auth.json'), '{}')
    const config = installerConfig('production', target, arch)
    await config.afterPack({ appOutDir: root, packager: { appInfo: { version } } })
    if (process.platform === 'linux') {
      expect((await stat(yxz)).mode & 0o777).toBe(0o755)
      expect((await stat(runtime)).mode & 0o777).toBe(0o755)
      expect((await stat(original)).mode & 0o777).toBe(0o644)
    }
    expect((await readFile(helper('release-version'), 'utf8')).trim()).toBe(version)
    const list = JSON.parse(await readFile(helper('release-files.json'), 'utf8'))
    expect(list).toEqual([
      'Runtime/YzRuntime', 'Runtime/config/auth.json', 'YXZ', 'resources/app.asar', 'resources/linux/portable-update.cjs',
      'resources/linux/release-files.json', 'resources/linux/release-target', 'resources/linux/release-version',
      'resources/linux/signing-key.ts', 'yzapp',
    ].sort())

    const file = path.join(temp, installerFileName(target, version, arch))
    await createPortableArchive(root, file)
    const record = await inspectInstaller(file, target, arch, version)
    expect(record.file).toBe(path.basename(file))
    expect(record.size).toBe((await readFile(file)).length)
    await expect(inspectInstaller(file, target, arch, '2.0.0')).rejects.toThrow('版本号')
    if (process.platform === 'linux') {
      await chmod(yxz, 0o644)
      await createPortableArchive(root, file)
      await expect(inspectInstaller(file, target, arch, version)).rejects.toThrow('缺少执行权限')
    }
    await writeFile(file, (await readFile(file)).subarray(0, 40))
    await expect(inspectInstaller(file, target, arch, version)).rejects.toThrow()
  },
)

it('禁止带上现场授权文件，程序清单也必须与目录严格一致', async () => {
  await populate(false)
  await addHelpers('linux-single')
  await writePortableMetadata(root, version)
  const verify = () => checkPackagedFiles(root, 'linux-single', 'x64', version)
  await writeFile(helper('AuthConfig.ini'), 'secret')
  await expect(verify()).rejects.toThrow('AuthConfig.ini')
  await rm(helper('AuthConfig.ini'))
  await writeFile(helper('release-files.json'), '[]')
  await expect(verify()).rejects.toThrow('清单')
})

it.skipIf(process.platform === 'win32')('保留相对符号链接，拒绝指向目录外的链接和丢失执行位的主程序', async () => {
  await populate(false)
  await addHelpers('linux-single')
  await symlink('../YXZ', path.join(root, 'Runtime', 'link'))
  await writePortableMetadata(root, version)
  const list = JSON.parse(await readFile(helper('release-files.json'), 'utf8'))
  expect(list).toContain('Runtime/link')
  const verify = () => checkPackagedFiles(root, 'linux-single', 'x64', version)
  await verify()
  await symlink('..', path.join(root, 'escape'))
  await expect(verify()).rejects.toThrow('符号链接')
  await rm(path.join(root, 'escape'))
  await chmod(path.join(root, 'yzapp'), 0o644)
  await expect(verify()).rejects.toThrow('执行权限')
})
