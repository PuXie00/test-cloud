import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  StoredUpdatePackage,
  UpdateCheckResult,
  UpdateDownloadProgress,
  UpdateImportProgress,
  UpdateManifest,
  UpdateRelation,
  UpdateResult,
  UpdateScanCandidate,
  UpdateStatus,
  UpdateTarget,
} from '../../../shared/update/types'
import { compareVersions, isValidVersion } from '../../../shared/update/version'
import { clearPendingInstall, writePendingInstall } from './install-record'
import { InstallPreparationError } from './installers'
import { downloadFile, fetchLatest, type FetchLike } from './online'
import type { ImportProgressListener, UpdatePackageStore } from './package-store'

/** 本机最多留几个升级包（不算当前版本的） */
export const KEEP_PACKAGES = 5

/** 进度最多这么久推一次 */
const PROGRESS_INTERVAL_MS = 250

export type UpdateServiceDeps = {
  currentVersion: string
  /** 本机的平台和架构 */
  target: UpdateTarget
  /** 这个平台、这种安装方式不能在软件里装的原因（开发态都不行），能装为 null */
  installUnsupportedReason: () => string | null
  store: UpdatePackageStore
  /** 在线更新地址，null 表示没配 */
  onlineUrl: string | null
  /** 下载中的文件放这里 */
  downloadsDir: string
  fetch: FetchLike
  /** 有轴在动时返回提示，能装时返回 null（主进程 Info|axis 缓存） */
  motionBlock: () => string | null
  /** 与按键板固件维护互斥，并阻止安装开始后再触发运动。 */
  beginSoftwareUpdate: () => boolean
  cancelSoftwareUpdate: () => void
  /** 启动安装（分离进程，软件退出后它还在），见 installers.ts */
  launchInstaller: (pkg: InstallLaunch) => Promise<void>
  /** 启动安装前记一笔，下次启动看装没装成（install-record.ts） */
  pendingInstallFile: string
  /** 停掉 C++ 运行时和运动学程序，不然安装目录里的文件被占着换不掉 */
  stopRuntimes: () => void
  /** 放开关闭拦截并退出软件 */
  quit: () => void
  /** 下载进度，null 表示下载结束 */
  onProgress: (progress: UpdateDownloadProgress | null) => void
  /** 导入进度，null 表示导入结束 */
  onImportProgress: (progress: UpdateImportProgress | null) => void
}

/** 要装的版本，已经重新校验过 */
export type InstallLaunch = {
  version: string
  installerPath: string
  archiveSize: number
  /** 存好的升级包目录（manifest.json、manifest.sig、安装程序） */
  packageDir: string
}

const ok = <T>(data: T): UpdateResult<T> => ({ ok: true, data })
const fail = <T>(code: string, message: string): UpdateResult<T> => ({ ok: false, code, message })

export class UpdateService {
  private download: { progress: UpdateDownloadProgress; controller: AbortController } | null = null
  private importing: UpdateImportProgress | null = null
  private installingVersion: string | null = null
  private busy = false
  private quitting = false

  constructor(private readonly deps: UpdateServiceDeps) {}

  /** 在第一次异步读盘或联网前锁定操作，避免多个窗口同时修改或安装同一包。 */
  private async exclusive<T>(run: () => Promise<UpdateResult<T>>): Promise<UpdateResult<T>> {
    if (this.busy) return fail('BUSY', '正在处理软件更新，请稍候')
    this.busy = true
    try {
      return await run()
    } finally {
      if (!this.quitting) this.busy = false
    }
  }

  private relationOf(version: string): UpdateRelation {
    const diff = compareVersions(version, this.deps.currentVersion)
    return diff > 0 ? 'newer' : diff < 0 ? 'older' : 'current'
  }

  private toStored(manifest: UpdateManifest): StoredUpdatePackage {
    return {
      version: manifest.version,
      releasedAt: manifest.releasedAt,
      notes: manifest.notes,
      sizeBytes: manifest.installer.size,
      relation: this.relationOf(manifest.version),
    }
  }

  async status(): Promise<UpdateResult<UpdateStatus>> {
    const manifests = await this.deps.store.list()
    const unsupported = this.deps.installUnsupportedReason()
    return ok({
      currentVersion: this.deps.currentVersion,
      target: this.deps.target,
      installSupported: unsupported === null,
      installUnsupportedReason: unsupported,
      installingVersion: this.installingVersion,
      signingKeyConfigured: this.deps.store.signingKeyConfigured,
      onlineUrl: this.deps.onlineUrl,
      packages: manifests.map((m) => this.toStored(m)),
      download: this.download?.progress ?? null,
      importing: this.importing,
    })
  }

  scanDirectory(directory: string): Promise<UpdateResult<UpdateScanCandidate>> {
    return this.exclusive(() => this.deps.store.scanDirectory(directory, this.deps.currentVersion))
  }

  importPackage(file: string, expectedVersion?: string): Promise<UpdateResult<StoredUpdatePackage>> {
    return this.exclusive(() => this.importAndPrune(file, expectedVersion))
  }

  /** 手动选择、目录推荐和在线下载都走同一套完整校验。 */
  private async importAndPrune(file: string, expectedVersion?: string): Promise<UpdateResult<StoredUpdatePackage>> {
    const fileName = path.basename(file)
    let lastStage: UpdateImportProgress['stage'] | null = null
    let lastPush = 0
    const report: ImportProgressListener = (stage, received, total) => {
      this.importing = { fileName, stage, received, total }
      const now = Date.now()
      // 换步骤、做完一步时马上推；同一步里最多 PROGRESS_INTERVAL_MS 推一次
      if (stage !== lastStage || received === total || now - lastPush >= PROGRESS_INTERVAL_MS) {
        lastStage = stage
        lastPush = now
        this.deps.onImportProgress(this.importing)
      }
    }
    try {
      const imported = await this.deps.store.importPackage(file, report, expectedVersion)
      if (!imported.ok) return imported
      await this.deps.store.prune(this.deps.currentVersion, KEEP_PACKAGES)
      return ok(this.toStored(imported.data))
    } finally {
      this.importing = null
      this.deps.onImportProgress(null)
    }
  }

  async check(): Promise<UpdateResult<UpdateCheckResult>> {
    if (!this.deps.onlineUrl) return fail('NO_SERVER', '没有配置更新服务器（YZ_UPDATE_URL）')
    const latest = await fetchLatest(this.deps.onlineUrl, this.deps.fetch, this.deps.target)
    if (!latest.ok) return latest
    const stored = (await this.deps.store.list()).some((m) => m.version === latest.data.version)
    return ok({ latest: latest.data, relation: this.relationOf(latest.data.version), stored })
  }

  /** 下载服务器上的最新版本并导入；本机已经有就直接返回 */
  downloadLatest(): Promise<UpdateResult<StoredUpdatePackage>> {
    return this.exclusive(() => this.downloadAndImport())
  }

  private async downloadAndImport(): Promise<UpdateResult<StoredUpdatePackage>> {
    const baseUrl = this.deps.onlineUrl
    if (!baseUrl) return fail('NO_SERVER', '没有配置更新服务器（YZ_UPDATE_URL）')
    if (!this.deps.store.signingKeyConfigured) {
      return fail('NO_SIGNING_KEY', '软件里没有配置升级签名公钥，不能使用升级包')
    }
    const checked = await this.check()
    if (!checked.ok) return checked
    const { latest, relation } = checked.data
    if (relation !== 'newer') return fail('NOT_NEWER', `服务器上的 v${latest.version} 不比当前版本新`)
    if (checked.data.stored) {
      const existing = (await this.deps.store.list()).find((m) => m.version === latest.version)
      if (existing) return ok(this.toStored(existing))
    }

    const controller = new AbortController()
    this.download = {
      progress: { version: latest.version, received: 0, total: latest.size },
      controller,
    }
    this.deps.onProgress(this.download.progress)
    const dest = path.join(this.deps.downloadsDir, latest.file)
    let lastPush = 0
    try {
      await fs.mkdir(this.deps.downloadsDir, { recursive: true })
      const downloaded = await downloadFile({
        url: new URL(latest.file, baseUrl).href,
        dest,
        size: latest.size,
        sha512: latest.sha512,
        fetchImpl: this.deps.fetch,
        signal: controller.signal,
        onProgress: (received) => {
          if (!this.download) return
          this.download.progress = { ...this.download.progress, received }
          const now = Date.now()
          if (now - lastPush >= PROGRESS_INTERVAL_MS || received === latest.size) {
            lastPush = now
            this.deps.onProgress(this.download.progress)
          }
        },
      })
      if (!downloaded.ok) return downloaded
      return await this.importAndPrune(dest, latest.version)
    } finally {
      await fs.rm(dest, { force: true }).catch(() => undefined)
      this.download = null
      this.deps.onProgress(null)
    }
  }

  cancelDownload(): void {
    this.download?.controller.abort()
  }

  /**
   * 安装本机的某个版本（比当前新是升级，比当前旧是回退）。成功后软件退出，安装程序装完再打开。
   * 有轴在动时不装：要停掉 C++，设备会断开主机。
   */
  install(version: string): Promise<UpdateResult<null>> {
    return this.exclusive(async () => {
      this.installingVersion = version
      try {
        return await this.installStored(version)
      } finally {
        if (!this.quitting) this.installingVersion = null
      }
    })
  }

  private async installStored(version: string): Promise<UpdateResult<null>> {
    const reason = this.deps.installUnsupportedReason()
    if (reason !== null) return fail('UNSUPPORTED', reason)
    if (!isValidVersion(version)) return fail('BAD_REQUEST', '安装版本号格式错误')
    if (this.relationOf(version) === 'current') return fail('SAME_VERSION', `已经是 v${version}`)
    const verified = await this.deps.store.verifyStored(version)
    if (!verified.ok) return verified
    const blocked = this.deps.motionBlock()
    if (blocked) return fail('AXIS_MOVING', blocked)
    if (!this.deps.beginSoftwareUpdate()) return fail('BUSY', '按键板正在维护，完成后再更新软件')

    const { installerPath, manifest } = verified.data
    try {
      await writePendingInstall(this.deps.pendingInstallFile, {
        fromVersion: this.deps.currentVersion,
        toVersion: version,
        startedAt: new Date().toISOString(),
      })
      const moving = this.deps.motionBlock()
      if (moving) return fail('AXIS_MOVING', moving)
      await this.deps.launchInstaller({
        version,
        installerPath,
        packageDir: path.dirname(installerPath),
        archiveSize: manifest.installer.size,
      })
      this.quitting = true
    } catch (err) {
      if (err instanceof InstallPreparationError) return fail(err.code, err.message)
      console.error('[update] 启动安装失败', err)
      return fail('LAUNCH_FAILED', '安装程序没能启动，请检查安装权限和磁盘空间')
    } finally {
      if (!this.quitting) {
        this.deps.cancelSoftwareUpdate()
        await clearPendingInstall(this.deps.pendingInstallFile).catch(() => undefined)
      }
    }
    this.deps.stopRuntimes()
    this.deps.quit()
    return ok(null)
  }
}
