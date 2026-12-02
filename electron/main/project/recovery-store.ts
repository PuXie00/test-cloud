import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { RecoveryCapture, RecoveryPoint, RecoveryState } from '../../../shared/project/recovery'
import { writeAtomic } from './durable-files'
import { getProjectJsonPath } from './paths'
import { blobDir, captureAssets, missing, recoveryDir, validAssetList, verifyAssets, type SavedAsset } from './recovery-assets'
import { parseProjectDocument } from './service'

export type StoredPoint = RecoveryState & { assets: SavedAsset[] }
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')
const idPattern = /^(auto|manual)-\d{13}-[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/
const pointFile = (name: string, id: string): string => {
  if (!idPattern.test(id)) throw new Error('存档编号无效')
  return path.join(recoveryDir(name), id + '.json')
}
const entriesOf = async (dir: string): Promise<string[]> => {
  try { return await fs.readdir(dir) } catch (err) { if (missing(err)) return []; throw err }
}
export const pointIds = async (name: string, kind?: RecoveryPoint['kind']): Promise<string[]> =>
  (await entriesOf(recoveryDir(name))).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5))
    .filter(id => idPattern.test(id) && (!kind || id.startsWith(kind + '-'))).sort().reverse()

export const validateCapture = (capture: RecoveryCapture): RecoveryCapture => {
  const parsed = parseProjectDocument(JSON.stringify(capture?.document) ?? '')
  if (!parsed.ok) throw new Error(parsed.message)
  if (!Array.isArray(capture.drafts) || !capture.drafts.every(entry => entry &&
    Number.isSafeInteger(entry.sequenceId) && entry.draft && typeof entry.draft === 'object' &&
    Object.hasOwn(entry, 'base')) || new Set(capture.drafts.map(entry => entry.sequenceId)).size !== capture.drafts.length) {
    throw new Error('动作草稿数据无效')
  }
  return { ...capture, document: parsed.document }
}
export const diskVersion = async (name: string) => {
  let text: string
  try { text = await fs.readFile(getProjectJsonPath(name), 'utf8') } catch (err) {
    if (missing(err)) return { hash: null, doc: null }
    throw err
  }
  const parsed = parseProjectDocument(text)
  return { hash: sha(text), doc: parsed.ok ? parsed.document : null }
}

export const readStored = async (name: string, id: string, verify = true): Promise<StoredPoint> => {
  const envelope = JSON.parse(await fs.readFile(pointFile(name, id), 'utf8'))
  const state = envelope.state as StoredPoint
  if (envelope.version !== 1 || sha(JSON.stringify(state)) !== envelope.checksum || state?.point?.id !== id ||
    !validAssetList(state.assets) || !id.startsWith(state.point.kind + '-')) throw new Error('存档校验失败')
  const capture = validateCapture(state.capture)
  if (verify) await verifyAssets(name, state.assets)
  return { ...state, capture }
}
let lastPointTime = 0
export const savePoint = async (
  name: string, kind: RecoveryPoint['kind'], input?: RecoveryCapture, label?: string,
): Promise<StoredPoint> => {
  const disk = await diskVersion(name)
  if (!input && !disk.doc) throw new Error('工程文件无法读取')
  const capture = validateCapture(input ?? { document: disk.doc!, drafts: [] })
  if (disk.doc && capture.document.meta.id !== disk.doc.meta.id) throw new Error('存档属于另一个工程')
  const assets = await captureAssets(name)
  const requested = capture.baseRevision
  const baseRevision = requested && requested !== disk.doc?.meta.modifiedAt ? requested : disk.hash
  const stamp = lastPointTime = Math.max(Date.now(), lastPointTime + 1)
  const time = new Date(stamp)
  const point: RecoveryPoint = {
    id: kind + '-' + stamp + '-' + randomUUID(), kind, createdAt: time.toISOString(),
    label: label?.trim() || (kind === 'manual' ? '备份 ' + time.toLocaleTimeString('zh-CN', { hour12: false }) : undefined),
    draftCount: capture.drafts.length, baseRevision,
  }
  const state = { point, capture, assets }
  await writeAtomic(pointFile(name, point.id), JSON.stringify({ version: 1, checksum: sha(JSON.stringify(state)), state }))
  if (kind === 'auto') {
    const currentHashes = new Set(assets.map(asset => asset.hash))
    let reclaim = false
    let good = 0
    for (const id of await pointIds(name, 'auto')) {
      if (id === point.id) good++
      else if (good >= 2) {
        try {
          const expired = await readStored(name, id, false)
          if (expired.assets.some(asset => !currentHashes.has(asset.hash))) reclaim = true
        } catch { reclaim = true }
        await fs.unlink(pointFile(name, id))
      } else {
        try { await readStored(name, id); good++ } catch { /* retain damaged recent point until two intact versions exist */ }
      }
    }
    if (reclaim) await collectUnusedBlobs(name)
  }
  return state
}

const collectUnusedBlobs = async (name: string): Promise<void> => {
  const keep = new Set<string>()
  for (const id of await pointIds(name)) {
    let state: StoredPoint
    try { state = await readStored(name, id, false) } catch { return }
    for (const asset of state.assets) keep.add(asset.hash)
  }
  for (const hash of await entriesOf(blobDir(name))) {
    if (/^[a-f0-9]{64}$/.test(hash) && !keep.has(hash)) await fs.unlink(path.join(blobDir(name), hash))
  }
}

export const discardAutos = async (name: string, keep?: string): Promise<void> => {
  for (const id of await pointIds(name, 'auto')) {
    if (id !== keep) await fs.unlink(pointFile(name, id))
  }
  await collectUnusedBlobs(name)
}

export const latestAuto = async (name: string): Promise<RecoveryState | null> => {
  let failure: unknown
  for (const id of await pointIds(name, 'auto')) {
    try {
      const stored = await readStored(name, id)
      if (!stored.capture.drafts.length) {
        // Only suppress an obsolete autosave when the saved document actually contains its edits.
        const disk = await diskVersion(name)
        if (disk.doc && disk.hash !== stored.point.baseRevision && disk.doc.meta.id === stored.capture.document.meta.id &&
          disk.doc.meta.modifiedAt >= stored.point.createdAt) {
          const withoutTimestamp = (doc: typeof stored.capture.document) => ({ ...doc, meta: { ...doc.meta, modifiedAt: '' } })
          if (isDeepStrictEqual(withoutTimestamp(disk.doc), withoutTimestamp(stored.capture.document))) return null
        }
      }
      return { point: stored.point, capture: stored.capture }
    } catch (err) { failure ??= err }
  }
  if (failure) throw failure
  return null
}
