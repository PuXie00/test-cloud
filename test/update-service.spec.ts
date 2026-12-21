import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InstallPreparationError } from '../electron/main/update/installers'
import { normalizeUpdateUrl, type FetchLike } from '../electron/main/update/online'
import { UpdatePackageStore } from '../electron/main/update/package-store'
import { UpdateService, type UpdateServiceDeps } from '../electron/main/update/service'
import {
  UPDATE_PRODUCT,
  THREE_SCREEN_UPDATE_PRODUCT,
  type UpdateDownloadProgress,
  type UpdateImportProgress,
} from '../shared/update/types'
// @ts-expect-error 发版脚本是 .mjs，没有类型
import * as tool from '../scripts/update-package.mjs'

const BASE = 'https://updates.example.com/yzapp/'
const pendingName = 'pending-install.json'
const WIN_X64 = { platform: 'win32', arch: 'x64', target: 'win-pc', product: UPDATE_PRODUCT } as const

describe('UpdateService', () => {
  let tmp: string
  let keys: { publicKeyPem: string; privateKeyPem: string }
  let store: UpdatePackageStore
  let calls: string[]
  let progress: (UpdateDownloadProgress | null)[]
  let importProgress: (UpdateImportProgress | null)[]
  let served: Map<string, () => Response>
  let moving: string | null

  const packed = async (version: string) =>
    (await tool.packUpdate({
      target: 'win-pc',
      installer: path.join(tmp, 'yzapp_setup.exe'),
      privateKeyPem: keys.privateKeyPem,
      version,
      notes: `v${version}`,
      releasedAt: '2026-11-20T08:00:00.000Z',
      outDir: path.join(tmp, 'out', version),
    })) as { packagePath: string; latestPath: string }

  /** 服务器上放 version 的 latest-win32-x64.json 和升级包 */
  const serve = async (version: string) => {
    const { packagePath, latestPath } = await packed(version)
    const latest = await fs.readFile(latestPath)
    const pkg = await fs.readFile(packagePath)
    served.set('latest-win32-x64.json', () => new Response(latest))
    served.set(path.basename(packagePath), () => new Response(pkg))
  }

  const fetchImpl: FetchLike = async (url, init) => {
    const name = new URL(url).pathname.split('/').pop() ?? ''
    calls.push(`fetch ${name}`)
    const respond = served.get(name)
    if (!respond) return new Response('missing', { status: 404 })
    if (init?.signal?.aborted) throw new Error('aborted')
    return respond()
  }

  const pendingFile = () => path.join(tmp, 'Updates', pendingName)
  const readPending = async () => JSON.parse(await fs.readFile(pendingFile(), 'utf8')) as Record<string, string>

  const createService = (patch: Partial<UpdateServiceDeps> = {}) =>
    new UpdateService({
      currentVersion: '1.1.0',
      target: WIN_X64,
      installUnsupportedReason: () => null,
      store,
      onlineUrl: BASE,
      downloadsDir: path.join(tmp, 'Updates', 'downloads'),
      fetch: fetchImpl,
      motionBlock: () => moving,
      beginSoftwareUpdate: () => true,
      cancelSoftwareUpdate: () => {},
      launchInstaller: async (target) => {
        calls.push(`launch ${target.version} ${path.relative(tmp, target.installerPath)} in ${path.relative(tmp, target.packageDir)}`)
      },
      pendingInstallFile: pendingFile(),
      stopRuntimes: () => calls.push('stop runtimes'),
      quit: () => calls.push('quit'),
      onProgress: (p) => progress.push(p),
      onImportProgress: (p) => importProgress.push(p),
      ...patch,
    })

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-update-svc-'))
    keys = tool.generateSigningKeys()
    await fs.writeFile(path.join(tmp, 'yzapp_setup.exe'), Buffer.alloc(200_000, 3))
    store = new UpdatePackageStore(path.join(tmp, 'Updates'), keys.publicKeyPem, WIN_X64)
    importProgress = []
    calls = []
    progress = []
    served = new Map()
    moving = null
  })

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  describe('install', () => {
    it('launches the installer first, then stops the runtimes and quits', async () => {
      const service = createService()
      expect((await service.importPackage((await packed('1.2.0')).packagePath)).ok).toBe(true)

      expect(await service.install('1.2.0')).toEqual({ ok: true, data: null })
      const packageDir = path.join('Updates', 'packages', '1.2.0')
      expect(calls).toEqual([
        `launch 1.2.0 ${path.join(packageDir, 'yzapp_setup.exe')} in ${packageDir}`,
        'stop runtimes',
        'quit',
      ])
      // 下次启动按这一笔判断装没装成
      expect(await readPending()).toMatchObject({ fromVersion: '1.1.0', toVersion: '1.2.0' })
      expect(await service.install('1.2.0')).toMatchObject({ ok: false, code: 'BUSY' })
    })

    it('rolls back to an older stored version the same way', async () => {
      const service = createService()
      await service.importPackage((await packed('1.0.0')).packagePath)
      const status = await service.status()
      expect(status.ok && status.data.packages).toMatchObject([{ version: '1.0.0', relation: 'older' }])
      expect((await service.install('1.0.0')).ok).toBe(true)
      expect(calls.at(-1)).toBe('quit')
    })

    it.each(['linux-single', 'linux-three'] as const)('prepares a same-edition rollback for %s and keeps running after failure', async target => {
      const product = target === 'linux-single' ? UPDATE_PRODUCT : THREE_SCREEN_UPDATE_PRODUCT
      const local = { platform: 'linux', arch: 'x64', target, product }
      const installer = path.join(tmp, 'console.tar.gz')
      await fs.writeFile(installer, 'fixture')
      const { packagePath } = await tool.packUpdate({
        target, installer, privateKeyPem: keys.privateKeyPem, version: '1.0.0', outDir: tmp,
      })
      const service = createService({
        target: local,
        store: new UpdatePackageStore(path.join(tmp, 'Updates'), keys.publicKeyPem, local),
        launchInstaller: async ({ archiveSize }) => {
          expect(archiveSize).toBe(7)
          const status = await service.status()
          expect(status.ok && status.data.installingVersion).toBe('1.0.0')
          throw new InstallPreparationError('目标版本程序不完整')
        },
        cancelSoftwareUpdate: () => calls.push('unlock'),
      })
      expect((await service.importPackage(packagePath)).ok).toBe(true)
      expect(await service.install('1.0.0')).toMatchObject({ ok: false, code: 'LAUNCH_FAILED', message: '目标版本程序不完整' })
      expect(calls).toEqual(['unlock'])
      const status = await service.status()
      expect(status.ok && status.data.installingVersion).toBeNull()
      expect(status.ok && status.data.packages).toMatchObject([{ relation: 'older' }])
      await expect(fs.access(pendingFile())).rejects.toThrow()
    })

    it('blocks firmware maintenance and parallel updates before launch and frees the guard after failure', async () => {
      let firmware = true
      let locked = false
      const service = createService({
        beginSoftwareUpdate: () => {
          if (firmware || locked) return false
          locked = true
          return true
        },
        cancelSoftwareUpdate: () => { locked = false },
        launchInstaller: async () => {
          expect(locked).toBe(true)
          throw new Error('denied')
        },
      })
      const { packagePath } = await packed('1.2.0')
      await service.importPackage(packagePath)
      expect(await service.install('1.2.0')).toMatchObject({ ok: false, code: 'BUSY', message: expect.stringContaining('按键板') })
      expect(locked).toBe(false)
      firmware = false
      const installing = service.install('1.2.0')
      expect(await service.install('1.2.0')).toMatchObject({ ok: false, code: 'BUSY' })
      expect(await service.importPackage(packagePath)).toMatchObject({ ok: false, code: 'BUSY' })
      expect(await service.downloadLatest()).toMatchObject({ ok: false, code: 'BUSY' })
      expect(await installing).toMatchObject({ ok: false, code: 'LAUNCH_FAILED' })
      expect(locked).toBe(false)
      expect(calls).toEqual([])
    })

    it('checks motion again just before the installer starts', async () => {
      let checks = 0
      const service = createService({ motionBlock: () => ++checks === 1 ? null : '轴运动中' })
      await service.importPackage((await packed('1.2.0')).packagePath)
      expect(await service.install('1.2.0')).toMatchObject({ ok: false, code: 'AXIS_MOVING' })
      await expect(fs.access(pendingFile())).rejects.toThrow()
      expect(calls).toEqual([])
    })

    it('does nothing while axes are moving', async () => {
      moving = '2 个轴运动中，全部停止后再升级'
      const service = createService()
      await service.importPackage((await packed('1.2.0')).packagePath)
      expect(await service.install('1.2.0')).toEqual({ ok: false, code: 'AXIS_MOVING', message: moving })
      expect(calls).toEqual([])
    })

    it('refuses unsupported builds, the current version and unknown versions', async () => {
      expect(
        await createService({ installUnsupportedReason: () => '程序目录不可写' }).install('1.2.0'),
      ).toEqual({ ok: false, code: 'UNSUPPORTED', message: '程序目录不可写' })
      expect(await createService().install('1.1.0')).toMatchObject({ ok: false, code: 'SAME_VERSION' })
      expect(await createService().install('9.9.9')).toMatchObject({ ok: false, code: 'NOT_FOUND' })
      expect(calls).toEqual([])
    })

    it('does not touch the runtimes when the installer cannot start, and can retry', async () => {
      let attempts = 0
      const service = createService({
        launchInstaller: async () => {
          attempts += 1
          if (attempts === 1) throw new Error('EACCES')
        },
      })
      await service.importPackage((await packed('1.2.0')).packagePath)

      expect(await service.install('1.2.0')).toMatchObject({ ok: false, code: 'LAUNCH_FAILED' })
      expect(calls).toEqual([])
      // 没启动起来就不留记录，不然下次启动会误报「没装成」
      await expect(fs.access(pendingFile())).rejects.toThrow()
      expect((await service.install('1.2.0')).ok).toBe(true)
      expect(calls).toEqual(['stop runtimes', 'quit'])
    })
  })

  describe('online', () => {
    it('checks the three-screen index and rejects a misplaced single-screen release', async () => {
      const installer = path.join(tmp, 'single.tar.gz')
      await fs.writeFile(installer, 'example')
      const { latest } = await tool.packUpdate({
        target: 'linux-single', installer, privateKeyPem: keys.privateKeyPem, version: '1.2.0', outDir: tmp,
      })
      const tripleIndex = 'latest-linux-x64-three-screen.json'
      served.set(tripleIndex, () => Response.json(latest))
      const service = createService({
        target: { platform: 'linux', arch: 'x64', product: THREE_SCREEN_UPDATE_PRODUCT, target: 'linux-three' },
      })
      expect(await service.check()).toMatchObject({ ok: false, code: 'BAD_LATEST' })
      expect(calls).toEqual([`fetch ${tripleIndex}`])
    })
    it.each(['target', 'product'])('rejects an index missing %s without downloading the package', async (field) => {
      const { latestPath } = await packed('1.2.0')
      const latest = JSON.parse(await fs.readFile(latestPath, 'utf8'))
      delete latest[field]
      served.set('latest-win32-x64.json', () => Response.json(latest))
      expect(await createService().downloadLatest()).toMatchObject({
        ok: false,
        code: 'BAD_LATEST',
        message: expect.stringContaining(field === 'product' ? '缺少产品标识' : '发行版本与产品或平台不符'),
      })
      expect(calls).toEqual(['fetch latest-win32-x64.json'])
    })

    it('rejects conflicting targets in the index and rejects version swaps before storing a package', async () => {
      const service = createService()
      const { packagePath, latestPath } = await packed('1.2.0')
      const latest = JSON.parse(await fs.readFile(latestPath, 'utf8'))
      served.set('latest-win32-x64.json', () => Response.json({ ...latest, target: 'linux-single' }))
      expect(await service.check()).toMatchObject({ ok: false, code: 'BAD_LATEST' })
      const pkg = await fs.readFile(packagePath)
      served.set(path.basename(packagePath), () => new Response(pkg))
      served.set('latest-win32-x64.json', () => Response.json({ ...latest, version: '1.3.0' }))
      expect(await service.downloadLatest()).toMatchObject({ ok: false, code: 'WRONG_VERSION' })
      expect(await store.list()).toEqual([])
    })

    it('normalizes the server address', () => {
      expect(normalizeUpdateUrl(' https://a.example.com/yz ')).toBe('https://a.example.com/yz/')
      expect(normalizeUpdateUrl('ftp://a.example.com/')).toBeNull()
      expect(normalizeUpdateUrl('')).toBeNull()
      expect(normalizeUpdateUrl(undefined)).toBeNull()
    })

    it('reports when there is no server', async () => {
      expect(await createService({ onlineUrl: null }).check()).toMatchObject({ ok: false, code: 'NO_SERVER' })
    })

    it('checks, downloads with progress and stores the new version', async () => {
      await serve('1.2.0')
      const service = createService()

      expect(await service.check()).toMatchObject({
        ok: true,
        data: { latest: { version: '1.2.0' }, relation: 'newer', stored: false },
      })
      const downloaded = await service.downloadLatest()

      expect(downloaded).toMatchObject({ ok: true, data: { version: '1.2.0', relation: 'newer' } })
      expect(progress[0]).toMatchObject({ version: '1.2.0', received: 0 })
      expect(progress.at(-2)).toMatchObject({ version: '1.2.0' })
      expect(progress.at(-1)).toBeNull()
      expect(await service.check()).toMatchObject({ ok: true, data: { stored: true } })
      // 下载的文件导入后删掉
      expect(await fs.readdir(path.join(tmp, 'Updates', 'downloads'))).toEqual([])
      // 已经有了就不再下载
      calls = []
      expect((await service.downloadLatest()).ok).toBe(true)
      expect(calls.filter((c) => c.endsWith('.yzupd'))).toEqual([])
    })

    it('does not download versions that are not newer', async () => {
      await serve('1.1.0')
      expect(await createService().downloadLatest()).toMatchObject({ ok: false, code: 'NOT_NEWER' })
    })

    it('throws away a download that does not match latest.json', async () => {
      await serve('1.2.0')
      served.set('yzapp-win-pc_1.2.0_x64.yzupd', () => new Response(Buffer.alloc(10)))
      expect(await createService().downloadLatest()).toMatchObject({ ok: false, code: 'BAD_DOWNLOAD' })
      expect(await fs.readdir(path.join(tmp, 'Updates', 'downloads'))).toEqual([])
    })

    it('can cancel a download', async () => {
      await serve('1.2.0')
      let abortSignal: AbortSignal | undefined
      const service = createService({
        fetch: async (url, init) => {
          if (url.includes('latest-')) return fetchImpl(url, init)
          abortSignal = init?.signal
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(1000))
                abortSignal?.addEventListener('abort', () => controller.error(new Error('aborted')))
              },
            }),
          )
        },
        onProgress: (p) => {
          progress.push(p)
          if (p && p.received > 0) service.cancelDownload()
        },
      })

      expect(await service.downloadLatest()).toMatchObject({ ok: false, code: 'CANCELLED' })
      expect(progress.at(-1)).toBeNull()
      const status = await service.status()
      expect(status.ok && status.data.download).toBeNull()
    })

    it('reports a broken latest.json', async () => {
      served.set('latest-win32-x64.json', () => new Response('{"version":"x"}'))
      expect(await createService().check()).toMatchObject({ ok: false, code: 'BAD_LATEST' })
    })
  })

  it('status says whether packages can be used', async () => {
    const noKey = new UpdatePackageStore(path.join(tmp, 'U2'), '', WIN_X64)
    const status = await createService({ store: noKey, onlineUrl: null }).status()
    expect(status).toEqual({
      ok: true,
      data: {
        currentVersion: '1.1.0',
        target: WIN_X64,
        installSupported: true,
        installUnsupportedReason: null,
        installingVersion: null,
        signingKeyConfigured: false,
        onlineUrl: null,
        packages: [],
        download: null,
        importing: null,
      },
    })
  })

  describe('scanDirectory', () => {
    it('only recommends the newest signed match without importing or relying on file names', async () => {
      const folder = path.join(tmp, 'usb')
      await fs.mkdir(folder)
      for (const version of ['1.10.0', '1.9.0', '1.1.0', '0.9.0']) {
        await fs.copyFile((await packed(version)).packagePath, path.join(folder, `renamed-${version}.yzupd`))
      }
      await fs.writeFile(path.join(folder, 'broken.yzupd'), 'broken')
      const linux = path.join(tmp, 'console.tar.gz')
      await fs.writeFile(linux, 'example')
      for (const target of ['linux-single', 'linux-three']) {
        await tool.packUpdate({ target, installer: linux, privateKeyPem: keys.privateKeyPem, version: '3.0.0', outDir: folder })
      }
      const pc = path.join(tmp, 'yzapp_setup.exe')
      await tool.packUpdate({ target: 'win-pc', installer: pc, privateKeyPem: tool.generateSigningKeys().privateKeyPem, version: '4.0.0', outDir: folder })
      const service = createService()
      const best = await service.scanDirectory(folder)
      expect(best).toMatchObject({ ok: true, data: { version: '1.10.0', fileName: 'renamed-1.10.0.yzupd', notes: 'v1.10.0' } })
      expect(importProgress).toEqual([])
      expect(await store.list()).toEqual([])
      if (!best.ok) throw new Error(best.message)
      await fs.copyFile(path.join(folder, 'renamed-1.9.0.yzupd'), best.data.filePath)
      expect(await service.importPackage(best.data.filePath, best.data.version)).toMatchObject({ ok: false, code: 'WRONG_VERSION' })
      expect(await store.list()).toEqual([])
      expect(await service.importPackage(best.data.filePath)).toMatchObject({ ok: true, data: { version: '1.9.0' } })
    })

    it('ignores old and current versions and reports a missing directory', async () => {
      const { packagePath } = await packed('1.1.0')
      const service = createService()
      expect(await service.scanDirectory(path.dirname(packagePath))).toMatchObject({ ok: false, code: 'NO_MATCH' })
      expect(await service.scanDirectory(path.join(tmp, 'missing'))).toMatchObject({ ok: false, code: 'READ_FAILED' })
    })
  })

  describe('import', () => {
    it('pushes every step of the import and clears it at the end', async () => {
      const service = createService()
      const { packagePath } = await packed('1.2.0')

      expect(await service.importPackage(packagePath)).toMatchObject({ ok: true, data: { version: '1.2.0' } })

      const fileName = path.basename(packagePath)
      const steps = importProgress.filter((p) => p !== null).map((p) => p!.stage)
      expect([...new Set(steps)]).toEqual(['read', 'extract', 'verify'])
      expect(importProgress.every((p) => p === null || p.fileName === fileName)).toBe(true)
      expect(importProgress.at(-1)).toBeNull()
      const status = await service.status()
      expect(status.ok && status.data.importing).toBeNull()
    })

    it('shows the import in status while it runs and refuses a second one or an install meanwhile', async () => {
      let service!: UpdateService
      const seen: unknown[] = []
      service = createService({
        onImportProgress: (p) => {
          if (p?.stage === 'extract' && seen.length === 0) {
            seen.push('extract')
            void service.status().then((s) => seen.push(s.ok && s.data.importing?.stage))
            void service.importPackage('/nope.yzupd').then((r) => seen.push(!r.ok && r.code))
            void service.install('1.0.0').then((r) => seen.push(!r.ok && r.code))
          }
        },
      })
      const { packagePath } = await packed('1.2.0')
      await service.importPackage(packagePath)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seen).toEqual(expect.arrayContaining(['extract', 'BUSY']))
      expect(seen.filter((x) => x === 'BUSY')).toHaveLength(2)
    })

    it('reports when the server has no build for this platform', async () => {
      const target = { platform: 'linux', arch: 'arm64', target: 'linux-single' as const, product: UPDATE_PRODUCT }
      expect(await createService({ target }).check()).toMatchObject({
        ok: false,
        code: 'NO_RELEASE',
      })
    })
  })
})
