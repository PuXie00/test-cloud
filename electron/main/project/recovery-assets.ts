import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { publishFile } from './durable-files'
import { COVER_CANDIDATES, getHistoryDir, getProjectDir, MODELS_DIR } from './paths'

export type SavedAsset = { file: string; hash: string }
export const recoveryDir = (name: string): string => path.join(getHistoryDir(name), 'Recovery')
export const blobDir = (name: string): string => path.join(recoveryDir(name), 'blobs')
const blobPath = (name: string, hash: string): string => path.join(blobDir(name), hash)

export const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException)?.code === 'ENOENT'

const validAssetPath = (relative: string): boolean => {
  if (COVER_CANDIDATES.some(name => name === relative)) return true
  const [root, ...parts] = relative.split('/')
  return root === MODELS_DIR && parts.length > 0 && parts.every(part =>
    part.length > 0 && part !== '.' && part !== '..' && !/[<>:"\\|?*\x00-\x1f]/.test(part) &&
    !/[. ]$/.test(part) && !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(part))
}

export const validAssetList = (assets: unknown): assets is SavedAsset[] =>
  Array.isArray(assets) && assets.every(asset => asset && typeof asset.file === 'string' &&
    validAssetPath(asset.file) && typeof asset.hash === 'string' && /^[a-f0-9]{64}$/.test(asset.hash)) &&
  new Set(assets.map(asset => asset.file.toLowerCase())).size === assets.length

const collect = async (root: string, relative: string, result: string[]): Promise<void> => {
  const file = path.join(root, relative)
  const stat = await fs.lstat(file)
  if (stat.isSymbolicLink()) throw new Error('工程资源包含链接：' + relative)
  if (stat.isDirectory()) {
    for (const entry of await fs.readdir(file)) await collect(root, relative + '/' + entry, result)
  } else if (stat.isFile() && validAssetPath(relative)) result.push(relative)
  else throw new Error('工程资源路径无效：' + relative)
}

const listAssets = async (root: string): Promise<string[]> => {
  const result: string[] = []
  for (const name of [MODELS_DIR, ...COVER_CANDIDATES]) {
    try { await fs.lstat(path.join(root, name)) } catch (err) {
      if (missing(err)) continue
      throw err
    }
    await collect(root, name, result)
  }
  return result.sort()
}

const hashes = new Map<string, { stamp: string; hash: string }>()
const fingerprint = async (file: string): Promise<string> => {
  const stat = await fs.lstat(file, { bigint: true })
  if (!stat.isFile()) throw new Error('无效的资源文件：' + path.basename(file))
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/')
}
const fileHash = async (file: string): Promise<string> => {
  const stamp = await fingerprint(file)
  const cached = hashes.get(file)
  if (cached?.stamp === stamp) return cached.hash
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (stamp !== await fingerprint(file)) throw new Error('资源正在更新，请重试')
  const digest = hash.digest('hex')
  if (hashes.size >= 8192) hashes.clear()
  hashes.set(file, { stamp, hash: digest })
  return digest
}

export const captureAssets = async (name: string): Promise<SavedAsset[]> => {
  const root = getProjectDir(name)
  const assets: SavedAsset[] = []
  for (const file of await listAssets(root)) {
    const source = path.join(root, file)
    const hash = await fileHash(source)
    const blob = blobPath(name, hash)
    let existing: string | null
    try { existing = await fileHash(blob) } catch (err) {
      if (!missing(err)) throw err
      existing = null
    }
    if (existing !== hash) {
      await publishFile(blob, async temporary => {
        await fs.copyFile(source, temporary)
        if (hash !== await fileHash(temporary)) throw new Error('资源正在更新，请重试')
      })
    }
    assets.push({ file, hash })
  }
  if (!validAssetList(assets)) throw new Error('模型资源路径无效或文件名重复')
  return assets
}

export const verifyAssets = async (name: string, assets: SavedAsset[]): Promise<void> => {
  for (const { file, hash } of assets) {
    if (await fileHash(blobPath(name, hash)) !== hash) throw new Error('存档资源损坏：' + file)
  }
}

export class AssetConflict extends Error {}

/** Install the point's exact file set after the source data has been preserved. */
export const restoreAssets = async (name: string, root: string, assets: SavedAsset[]): Promise<void> => {
  const current = await listAssets(root)
  const fileKey = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file
  const remaining = new Map(current.map(file => [fileKey(file), file]))
  const changes: SavedAsset[] = []
  for (const asset of assets) {
    const existing = remaining.get(fileKey(asset.file))
    if (existing !== undefined) {
      remaining.delete(fileKey(asset.file))
      if (asset.hash === await fileHash(path.join(root, existing))) continue
    }
    changes.push(asset)
  }
  for (const asset of changes) {
    await publishFile(path.join(root, asset.file), temporary => fs.copyFile(blobPath(name, asset.hash), temporary))
  }
  for (const file of remaining.values()) await fs.unlink(path.join(root, file))
}
