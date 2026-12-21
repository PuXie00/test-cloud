import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  parseUpdateManifest,
  targetLabel,
  targetMismatchMessage,
  UPDATE_PACKAGE_EXT,
  UPDATE_MANIFEST_FILE,
  UPDATE_SIGNATURE_FILE,
  type UpdateImportProgress,
  type UpdateManifest,
  type UpdateResult,
  type UpdateTarget,
  type UpdateScanCandidate,
} from '../../../shared/update/types'
import { compareVersions } from '../../../shared/update/version'
import { readUpdateArchive } from './archive'

/**
 * 本机的升级包：<升级目录>/packages/<版本>/ 下放 manifest.json、manifest.sig、安装程序。
 * 导入时完整校验一次（签名、平台和架构、安装程序大小和 sha512），安装 / 回退前再校验一次，防止放在盘上被改或损坏。
 */

export type VerifiedPackage = {
  manifest: UpdateManifest
  installerPath: string
}

/** 导入进度：每一步开始时报一次，读文件、校验时按字节报 */
export type ImportProgressListener = (
  stage: UpdateImportProgress['stage'],
  received: number,
  total: number,
) => void

const ok = <T>(data: T): UpdateResult<T> => ({ ok: true, data })
const fail = <T>(code: string, message: string): UpdateResult<T> => ({ ok: false, code, message })

export const verifyManifestSignature = (
  manifestBytes: Buffer,
  signatureText: string,
  publicKeyPem: string,
): boolean => {
  try {
    const key = createPublicKey(publicKeyPem)
    if (key.asymmetricKeyType !== 'ed25519') return false
    return verify(null, manifestBytes, key, Buffer.from(signatureText.trim(), 'base64'))
  } catch {
    return false
  }
}

export const sha512File = (file: string, onBytes?: (done: number) => void): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    let done = 0
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => {
        hash.update(chunk)
        done += chunk.length
        onBytes?.(done)
      })
      .on('end', () => resolve(hash.digest('base64')))
  })

/** 先把选中的文件整个拷进本机临时目录：U 盘、网络盘上的大文件主要慢在读，这一步能报字节进度 */
const copyWithProgress = async (from: string, to: string, onBytes: (done: number) => void): Promise<void> => {
  let done = 0
  await pipeline(
    createReadStream(from),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        done += chunk.length
        onBytes(done)
        callback(null, chunk)
      },
    }),
    createWriteStream(to),
  )
}

export class UpdatePackageStore {
  readonly packagesDir: string
  private readonly stagingDir: string

  constructor(
    root: string,
    private readonly publicKeyPem: string,
    /** 本机的平台和架构，只收同一种的升级包 */
    private readonly target: UpdateTarget,
  ) {
    this.packagesDir = path.join(root, 'packages')
    this.stagingDir = path.join(root, 'staging')
  }

  get signingKeyConfigured(): boolean {
    return this.publicKeyPem.trim().length > 0
  }

  private missingKey<T>(): UpdateResult<T> {
    return fail('NO_SIGNING_KEY', '软件里没有配置升级签名公钥，不能使用升级包')
  }

  private verifyManifest = (bytes: Buffer, signature: string): UpdateResult<UpdateManifest> => {
    if (!verifyManifestSignature(bytes, signature, this.publicKeyPem)) {
      return fail('BAD_SIGNATURE', '升级包签名不对，请使用官方发布的完整升级包')
    }
    let manifest: UpdateManifest | string
    try {
      manifest = parseUpdateManifest(JSON.parse(bytes.toString('utf8')))
    } catch {
      return fail('BAD_PACKAGE', '升级包清单格式错误')
    }
    if (typeof manifest === 'string') return fail('BAD_PACKAGE', `升级包内容不对：${manifest}`)
    if (manifest.platform !== this.target.platform || manifest.arch !== this.target.arch) {
      return fail('WRONG_PLATFORM', targetMismatchMessage(manifest, this.target))
    }
    if (manifest.product !== this.target.product || manifest.target !== this.target.target) {
      return fail('WRONG_PRODUCT', targetMismatchMessage(manifest, this.target))
    }
    return ok(manifest)
  }

  /** 只检查操作员选定目录中的普通文件，不跟随目录链接或扫描整块磁盘。 */
  async scanDirectory(directory: string, currentVersion: string): Promise<UpdateResult<UpdateScanCandidate>> {
    if (!this.signingKeyConfigured) return this.missingKey()
    let best: UpdateScanCandidate | undefined
    try {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(UPDATE_PACKAGE_EXT)) continue
        const filePath = path.join(directory, entry.name)
        const checked = await readUpdateArchive(filePath, this.verifyManifest)
        if (!checked.ok) continue
        const { version, notes, releasedAt } = checked.data
        if (compareVersions(version, best?.version ?? currentVersion) <= 0) continue
        const stat = await fs.stat(filePath).catch(() => undefined)
        if (stat) best = { filePath, fileName: entry.name, sizeBytes: stat.size, version, notes, releasedAt }
      }
    } catch {
      return fail('READ_FAILED', '无法读取所选文件夹，请检查设备连接和读取权限')
    }
    return best ? ok(best) : fail('NO_MATCH', `所选文件夹中没有适用于${targetLabel(this.target)}的有效新版升级包`)
  }

  /** 读 manifest 并验签名；full 时再验安装程序大小和 sha512 */
  private async verifyDir(
    dir: string,
    full: boolean,
    onVerifyBytes?: (done: number, total: number) => void,
  ): Promise<UpdateResult<VerifiedPackage>> {
    let checked: UpdateResult<UpdateManifest>
    try {
      checked = this.verifyManifest(
        await fs.readFile(path.join(dir, UPDATE_MANIFEST_FILE)),
        await fs.readFile(path.join(dir, UPDATE_SIGNATURE_FILE), 'utf8'),
      )
    } catch {
      return fail('BAD_PACKAGE', '升级包缺少清单或签名')
    }
    if (!checked.ok) return checked
    const manifest = checked.data
    const installerPath = path.join(dir, manifest.installer.file)
    if (full) {
      let size: number
      try {
        size = (await fs.stat(installerPath)).size
      } catch {
        return fail('BAD_PACKAGE', '升级包里缺少安装程序')
      }
      const total = manifest.installer.size
      onVerifyBytes?.(0, total)
      if (
        size !== total ||
        (await sha512File(installerPath, (done) => onVerifyBytes?.(done, total))) !== manifest.installer.sha512
      ) {
        return fail('BAD_INSTALLER', '安装程序校验不对：文件不完整或被改过')
      }
    }
    return ok({ manifest, installerPath })
  }

  /**
   * 导入 .yzupd：读进临时目录、解压、完整校验，通过后放进 packages/<版本>/（同版本的替换掉）。
   * 大文件要好几秒，每一步都通过 onProgress 报出去，界面才不会像卡住了。
   */
  async importPackage(
    file: string,
    onProgress: ImportProgressListener = () => undefined,
    expectedVersion?: string,
  ): Promise<UpdateResult<UpdateManifest>> {
    if (!this.signingKeyConfigured) return this.missingKey()
    let total: number
    try {
      total = (await fs.stat(file)).size
    } catch {
      return fail('READ_FAILED', '读取升级包失败，请检查设备连接和读取权限')
    }
    const staging = path.join(this.stagingDir, randomUUID())
    try {
      await fs.mkdir(staging, { recursive: true })
      const localCopy = path.join(staging, 'package.zip')
      onProgress('read', 0, total)
      try {
        await copyWithProgress(path.resolve(file), localCopy, (done) => onProgress('read', done, total))
      } catch {
        return fail('READ_FAILED', '读取升级包失败，请检查设备连接和读取权限')
      }
      onProgress('extract', 0, 0)
      const files = path.join(staging, 'files')
      const extracted = await readUpdateArchive(localCopy, this.verifyManifest, files)
      if (!extracted.ok) return extracted
      if (expectedVersion !== undefined && extracted.data.version !== expectedVersion) {
        return fail('WRONG_VERSION', '实际升级包版本与选择的版本不同，请重新检查')
      }
      await fs.rm(localCopy, { force: true })
      const verified = await this.verifyDir(files, true, (done, size) => onProgress('verify', done, size))
      if (!verified.ok) return verified
      const { manifest } = verified.data
      const dest = path.join(this.packagesDir, manifest.version)
      await fs.rm(dest, { recursive: true, force: true })
      await fs.mkdir(this.packagesDir, { recursive: true })
      await fs.rename(files, dest)
      return ok(manifest)
    } catch {
      return fail('STORE_FAILED', '无法保存升级包，请检查磁盘空间和写入权限')
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** 本机所有验得过签名的升级包，新的在前（不验安装程序，列表要快） */
  async list(): Promise<UpdateManifest[]> {
    if (!this.signingKeyConfigured) return []
    let names: string[]
    try {
      names = await fs.readdir(this.packagesDir)
    } catch {
      return []
    }
    const manifests: UpdateManifest[] = []
    for (const name of names) {
      const verified = await this.verifyDir(path.join(this.packagesDir, name), false)
      if (verified.ok && verified.data.manifest.version === name) manifests.push(verified.data.manifest)
    }
    return manifests.sort((a, b) => compareVersions(b.version, a.version))
  }

  /** 安装前完整校验本机的某个版本 */
  async verifyStored(version: string): Promise<UpdateResult<VerifiedPackage>> {
    if (!this.signingKeyConfigured) return this.missingKey()
    const dir = path.join(this.packagesDir, version)
    if (!(await this.list()).some((m) => m.version === version)) {
      return fail('NOT_FOUND', `本机没有 v${version} 的升级包`)
    }
    return this.verifyDir(dir, true)
  }

  /** 最多留 keep 个升级包（新的优先），当前版本的那个一直留着，回退到别的版本后还能再升回来 */
  async prune(currentVersion: string, keep: number): Promise<void> {
    const manifests = await this.list()
    let kept = 0
    for (const manifest of manifests) {
      if (manifest.version === currentVersion) continue
      kept += 1
      if (kept > keep) {
        await fs.rm(path.join(this.packagesDir, manifest.version), { recursive: true, force: true })
      }
    }
  }
}
