import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UpdatePackageStore } from '../electron/main/update/package-store'
import { resignManifest } from './update-test-utils'
import { compareVersions, isValidVersion } from '../shared/update/version'
import { latestFileName, parseUpdateLatest, targetLabel, THREE_SCREEN_UPDATE_PRODUCT, UPDATE_PRODUCT } from '../shared/update/types'
// @ts-expect-error 发版脚本是 .mjs，没有类型
import * as tool from '../scripts/update-package.mjs'

const WIN_X64 = { platform: 'win32', arch: 'x64', target: 'win-pc', product: UPDATE_PRODUCT } as const

type Keys = { publicKeyPem: string; privateKeyPem: string }

async function repackFixture(directory: string, archiveFile: string) {
  const { ZipArchive } = await import('archiver')
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(archiveFile)
    const archive = new ZipArchive()
    output.on('close', resolve)
    output.on('error', reject)
    archive.on('error', reject)
    archive.pipe(output)
    for (const name of ['manifest.json', 'manifest.sig', 'yzapp_setup.exe']) {
      archive.file(path.join(directory, name), { name })
    }
    void archive.finalize()
  })
}

it('maps each edition to its update channel and a device label', () => {
  for (const [platform, product, target, label, index] of [
    ['win32', UPDATE_PRODUCT, 'win-pc', '电脑版', 'latest-win32-x64.json'],
    ['linux', UPDATE_PRODUCT, 'linux-single', '单屏控台版', 'latest-linux-x64.json'],
    ['linux', THREE_SCREEN_UPDATE_PRODUCT, 'linux-three', '三屏控台版', 'latest-linux-x64-three-screen.json'],
  ] as const) {
    const value = { platform, product, target, arch: 'x64' }
    expect(targetLabel(value)).toBe(`${label} x64`)
    expect(latestFileName(value)).toBe(index)
  }
  expect(latestFileName({ ...WIN_X64, product: THREE_SCREEN_UPDATE_PRODUCT })).toBeUndefined()
})

describe('compareVersions', () => {
  it('orders versions like semver', () => {
    const sorted = ['1.10.0', '1.2.0', '1.2.0-beta.2', '1.2.0-beta.10', '1.2.0-alpha', '0.9.9', '2.0.0', '1.2.1']
    sorted.sort(compareVersions)
    expect(sorted).toEqual([
      '0.9.9',
      '1.2.0-alpha',
      '1.2.0-beta.2',
      '1.2.0-beta.10',
      '1.2.0',
      '1.2.1',
      '1.10.0',
      '2.0.0',
    ])
    expect(compareVersions('1.2.0+build.5', '1.2.0')).toBe(0)
  })

  it('validates the format', () => {
    expect(isValidVersion('1.0.0')).toBe(true)
    expect(isValidVersion('1.0')).toBe(false)
    expect(isValidVersion('../1.0.0')).toBe(false)
    expect(() => compareVersions('x', '1.0.0')).toThrow()
  })
})

describe('update package', () => {
  let tmp: string
  let keys: Keys
  let installer: string
  let store: UpdatePackageStore

  const pack = (version: string, overrides: Record<string, unknown> = {}) =>
    tool.packUpdate({
      target: 'win-pc',
      installer,
      privateKeyPem: keys.privateKeyPem,
      version,
      notes: `v${version} 更新说明\n第二行`,
      releasedAt: '2026-11-20T08:00:00.000Z',
      outDir: path.join(tmp, 'out', version),
      ...overrides,
    }) as Promise<{ packagePath: string; latestPath: string }>

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-update-'))
    keys = tool.generateSigningKeys()
    installer = path.join(tmp, 'yzapp_setup.exe')
    await fs.writeFile(installer, Buffer.alloc(300_000, 7))
    store = new UpdatePackageStore(path.join(tmp, 'Updates'), keys.publicKeyPem, WIN_X64)
  })

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  it('imports a signed package and keeps only the three files', async () => {
    const { packagePath, latestPath } = await pack('1.2.0')
    expect(path.basename(packagePath)).toBe('yzapp-win-pc_1.2.0_x64.yzupd')
    expect(path.basename(latestPath)).toBe('latest-win32-x64.json')

    const progress: string[] = []
    const imported = await store.importPackage(packagePath, (stage, received, total) =>
      progress.push(`${stage} ${received}/${total}`),
    )

    expect(imported).toMatchObject({ ok: true, data: { version: '1.2.0', notes: 'v1.2.0 更新说明\n第二行' } })
    expect((await fs.readdir(path.join(store.packagesDir, '1.2.0'))).sort()).toEqual([
      'manifest.json',
      'manifest.sig',
      'yzapp_setup.exe',
    ])
    expect((await store.list()).map((m) => m.version)).toEqual(['1.2.0'])
    const verified = await store.verifyStored('1.2.0')
    expect(verified.ok && (await fs.readFile(verified.data.installerPath)).length).toBe(300_000)
    // 临时目录用完就删
    expect(await fs.readdir(path.join(tmp, 'Updates', 'staging'))).toEqual([])
    // latest.json 能被软件读懂
    expect(parseUpdateLatest(JSON.parse(await fs.readFile(latestPath, 'utf8')))).toMatchObject({
      platform: 'win32',
      target: 'win-pc',
      arch: 'x64',
      version: '1.2.0',
    })
    // 按读取 → 解压 → 校验的顺序报，读取、校验报到满
    const stages = [...new Set(progress.map((line) => line.split(' ')[0]))]
    expect(stages).toEqual(['read', 'extract', 'verify'])
    const packageSize = (await fs.stat(packagePath)).size
    expect(progress).toContain(`read ${packageSize}/${packageSize}`)
    expect(progress.at(-1)).toBe('verify 300000/300000')
  })

  it('uses the explicit release target and architecture even if an installer is renamed', async () => {
    const consoleArchive = path.join(tmp, '控台.tar.gz')
    await fs.writeFile(consoleArchive, Buffer.alloc(1000, 1))
    const linux = await pack('1.2.0', { target: 'linux-single', installer: consoleArchive, arch: 'arm64' })
    expect(path.basename(linux.packagePath)).toBe('yzapp-linux-single_1.2.0_arm64.yzupd')
    expect(path.basename(linux.latestPath)).toBe('latest-linux-arm64.json')
    await expect(pack('1.2.0', { installer: consoleArchive })).rejects.toThrow()
  })

  it('rejects packages for another platform or CPU architecture', async () => {
    const consoleArchive = path.join(tmp, 'yzapp_1.2.0.tar.gz')
    await fs.writeFile(consoleArchive, Buffer.alloc(1000, 1))
    const linux = await pack('1.2.0', { target: 'linux-single', installer: consoleArchive, arch: 'arm64' })
    expect(path.basename(linux.packagePath)).toBe('yzapp-linux-single_1.2.0_arm64.yzupd')
    const result = await store.importPackage(linux.packagePath)
    expect(result).toMatchObject({ ok: false, code: 'WRONG_PLATFORM' })
    expect(!result.ok && result.message).toContain('单屏控台版 arm64')
    expect(!result.ok && result.message).toContain('电脑版 x64')
    expect(!result.ok && result.message).not.toMatch(/linux|windows|win32/i)

    const arm = await pack('1.2.0', { arch: 'arm64' })
    expect(await store.importPackage(arm.packagePath)).toMatchObject({ ok: false, code: 'WRONG_PLATFORM' })

    const linuxStore = new UpdatePackageStore(path.join(tmp, 'U3'), keys.publicKeyPem, {
      platform: 'linux',
      arch: 'arm64',
      product: UPDATE_PRODUCT,
      target: 'linux-single',
    })
    expect((await linuxStore.importPackage(linux.packagePath)).ok).toBe(true)
  })

  it('refuses installers it does not know and reports unreadable files', async () => {
    for (const name of ['yzapp.zip', 'yzapp-1.2.0.x86_64.rpm', 'yzapp-1.2.0.AppImage']) {
      const file = path.join(tmp, name)
      await fs.writeFile(file, 'x')
      await expect(pack('1.2.0', { installer: file })).rejects.toThrow('认不出安装程序')
    }
    expect(await store.importPackage(path.join(tmp, 'missing.yzupd'))).toMatchObject({
      ok: false,
      code: 'READ_FAILED',
    })
  })

  it('rejects packages signed with another key', async () => {
    const other = tool.generateSigningKeys()
    const { packagePath } = await pack('1.2.0', { privateKeyPem: other.privateKeyPem })
    expect(await store.importPackage(packagePath)).toMatchObject({ ok: false, code: 'BAD_SIGNATURE' })
    expect(await store.list()).toEqual([])
  })

  it.each(['target', 'product'])('rejects packages missing %s even with a valid signature', async (field) => {
    const { packagePath } = await pack('1.2.0')
    const directory = path.join(tmp, 'unpacked')
    const { default: extractZip } = await import('extract-zip')
    await extractZip(packagePath, { dir: directory })
    await resignManifest(directory, keys.privateKeyPem, { [field]: undefined })
    const invalid = path.join(tmp, 'incomplete.yzupd')
    await repackFixture(directory, invalid)
    expect(await store.importPackage(invalid)).toMatchObject({
      ok: false,
      code: 'BAD_PACKAGE',
      message: expect.stringContaining(field === 'product' ? '缺少产品标识' : '发行版本与产品或平台不符'),
    })
    expect(await store.scanDirectory(tmp, '1.1.0')).toMatchObject({ ok: false, code: 'NO_MATCH' })
    expect(await store.list()).toEqual([])
  })

  it('rejects signed conflicting fields on revalidation', async () => {
    const { packagePath } = await pack('1.2.0')
    expect((await store.importPackage(packagePath)).ok).toBe(true)
    const directory = path.join(store.packagesDir, '1.2.0')
    await resignManifest(directory, keys.privateKeyPem, { target: 'linux-single' })
    expect(await store.list()).toEqual([])
    await resignManifest(directory, keys.privateKeyPem, { target: 'win-pc', product: THREE_SCREEN_UPDATE_PRODUCT })
    expect(await store.list()).toEqual([])
    await resignManifest(directory, keys.privateKeyPem, { product: 'other-app' })
    expect(await store.list()).toEqual([])
  })

  it('keeps single- and three-screen updates separate, including same-version packages', async () => {
    const archive = path.join(tmp, 'setup.tar.gz')
    await fs.copyFile(installer, archive)
    const single = await pack('1.2.0', { target: 'linux-single', installer: archive })
    const triple = await pack('1.2.0', { target: 'linux-three', installer: archive })
    const target = { platform: 'linux', arch: 'x64', product: THREE_SCREEN_UPDATE_PRODUCT, target: 'linux-three' as const }
    const tripleStore = new UpdatePackageStore(path.join(tmp, 'three-screen'), keys.publicKeyPem, target)
    const singleStore = new UpdatePackageStore(path.join(tmp, 'single-screen'), keys.publicKeyPem, {
      platform: 'linux', arch: 'x64', product: UPDATE_PRODUCT, target: 'linux-single',
    })
    expect(path.basename(triple.latestPath)).toBe(latestFileName(target))
    expect(triple.latestPath).not.toBe(single.latestPath)
    expect(triple.packagePath).not.toBe(single.packagePath)
    expect(await tripleStore.importPackage(single.packagePath)).toMatchObject({ ok: false, code: 'WRONG_PRODUCT' })
    const mismatch = await singleStore.importPackage(triple.packagePath)
    expect(mismatch).toMatchObject({ ok: false, code: 'WRONG_PRODUCT' })
    expect(!mismatch.ok && mismatch.message).toMatch(/三屏控台版.*单屏控台版/)
    expect(await tripleStore.importPackage(triple.packagePath)).toMatchObject({ ok: true, data: { product: target.product } })
    const directory = path.join(tripleStore.packagesDir, '1.2.0')
    expect(await tripleStore.verifyStored('1.2.0')).toMatchObject({ ok: true, data: { manifest: { target: 'linux-three' } } })
    await resignManifest(directory, keys.privateKeyPem, { target: undefined })
    expect(await tripleStore.verifyStored('1.2.0')).toMatchObject({ ok: false })
    await resignManifest(directory, keys.privateKeyPem, { target: 'linux-single' })
    expect(await tripleStore.verifyStored('1.2.0')).toMatchObject({ ok: false })
  })

  it('rejects a signed system package in place of the portable archive', async () => {
    const archive = path.join(tmp, 'setup.tar.gz')
    await fs.copyFile(installer, archive)
    const single = await pack('1.2.0', { target: 'linux-single', installer: archive })
    const singleStore = new UpdatePackageStore(path.join(tmp, 'single'), keys.publicKeyPem, {
      platform: 'linux', arch: 'x64', product: UPDATE_PRODUCT, target: 'linux-single',
    })
    expect((await singleStore.importPackage(single.packagePath)).ok).toBe(true)
    const directory = path.join(singleStore.packagesDir, '1.2.0')
    const { installer: payload } = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'))
    await fs.rename(path.join(directory, payload.file), path.join(directory, 'setup.deb'))
    await resignManifest(directory, keys.privateKeyPem, { installer: { ...payload, file: 'setup.deb' } })
    expect(await singleStore.list()).toEqual([])
    expect(await singleStore.verifyStored('1.2.0')).toMatchObject({ ok: false })
  })

  it('rejects files that are not packages', async () => {
    const junk = path.join(tmp, 'junk.yzupd')
    await fs.writeFile(junk, 'not a zip')
    expect(await store.importPackage(junk)).toMatchObject({ ok: false, code: 'BAD_PACKAGE' })
  })

  it('catches an installer swapped inside the package', async () => {
    const { packagePath } = await pack('1.2.0')
    const unpacked = path.join(tmp, 'unpacked')
    const { default: extractZip } = await import('extract-zip')
    await extractZip(packagePath, { dir: unpacked })
    await fs.writeFile(path.join(unpacked, 'yzapp_setup.exe'), Buffer.alloc(300_000, 9))
    const forged = path.join(tmp, 'forged.yzupd')
    await repackFixture(unpacked, forged)
    expect(await store.importPackage(forged)).toMatchObject({ ok: false, code: 'BAD_INSTALLER' })
    expect(await store.list()).toEqual([])
  })

  it('checks the installer again before installing', async () => {
    const { packagePath } = await pack('1.2.0')
    expect((await store.importPackage(packagePath)).ok).toBe(true)
    const stored = path.join(store.packagesDir, '1.2.0', 'yzapp_setup.exe')
    const bytes = await fs.readFile(stored)
    bytes[100] ^= 0xff
    await fs.writeFile(stored, bytes)

    expect(await store.verifyStored('1.2.0')).toMatchObject({ ok: false, code: 'BAD_INSTALLER' })
  })

  it('refuses everything without a public key', async () => {
    const { packagePath } = await pack('1.2.0')
    const noKey = new UpdatePackageStore(path.join(tmp, 'Updates2'), '', WIN_X64)
    expect(noKey.signingKeyConfigured).toBe(false)
    expect(await noKey.importPackage(packagePath)).toMatchObject({ ok: false, code: 'NO_SIGNING_KEY' })
  })

  it('replaces the same version and prunes old packages but keeps the current one', async () => {
    for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) {
      expect((await store.importPackage((await pack(version)).packagePath)).ok).toBe(true)
    }
    expect((await store.importPackage((await pack('1.2.0')).packagePath)).ok).toBe(true)

    await store.prune('1.0.0', 2)

    expect((await store.list()).map((m) => m.version)).toEqual(['1.3.0', '1.2.0', '1.0.0'])
  })

  it('keygen writes the public key into the source constant', () => {
    const empty = "export const UPDATE_SIGNING_PUBLIC_KEY = ''\n"
    expect(tool.readPublicKeyConstant(empty)).toBe('')
    const written = tool.writePublicKeyConstant(empty, keys.publicKeyPem)
    expect(tool.readPublicKeyConstant(written)).toBe(keys.publicKeyPem.trim())
    expect(tool.publicKeyOf(keys.privateKeyPem)).toBe(keys.publicKeyPem)
    // 再换一次也能找到
    const again = tool.writePublicKeyConstant(written, 'X')
    expect(tool.readPublicKeyConstant(again)).toBe('X')
  })
})
