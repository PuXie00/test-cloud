import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ProjectRecoveryAPI, RecoveryCapture, RecoveryState } from '../../../shared/project/recovery'
import { inFileQueue, publishFile, syncDirectory, writeAtomic } from './durable-files'
import { exportDirectory } from './pack'
import { getHistoryDir, getProjectDir, getProjectJsonPath, getProjectsRoot, pathExists, PROJECT_JSON, validateProjectName } from './paths'
import { AssetConflict, captureAssets, missing, recoveryDir, restoreAssets } from './recovery-assets'
import { discardAutos, diskVersion, latestAuto, pointIds, readStored, savePoint, validateCapture, type StoredPoint } from './recovery-store'
import { ensureProjectScaffold, readProjectDocument, writeProjectDocument } from './service'
import { fail, ok, type HistoryEntry, type ProjectDocumentLike, type ProjectResult } from './types'

export const PORTABLE_DRAFTS = 'editor-drafts.json'
const journalFile = (name: string) => path.join(recoveryDir(name), 'restoring.json')
export const hasAutoRecovery = async (name: string) => (await pointIds(name, 'auto')).length > 0
export const hasRecoveryHistory = async (name: string) => (await pointIds(name)).length > 0

export const manualHistory = async (name: string): Promise<HistoryEntry[]> => {
  const entries: HistoryEntry[] = []
  for (const id of await pointIds(name, 'manual')) {
    try {
      const { point } = await readStored(name, id, false)
      entries.push({ id, label: point.label || '手动备份', createdAt: point.createdAt, kind: 'manual', draftCount: point.draftCount })
    } catch (err) {
      console.warn('[project] 无法读取备份：', id, err)
    }
  }
  return entries
}

const preserveDrafts = async (name: string, capture: RecoveryCapture): Promise<void> => {
  const pending = capture.drafts.length
    ? await savePoint(name, 'auto', { ...capture, baseRevision: capture.document.meta.modifiedAt })
    : null
  await discardAutos(name, pending?.point.id)
}

/** When a document cannot become a usable snapshot, retain exactly its bytes and original resources. */
const preserveSavedVersion = async (name: string): Promise<void> => {
  const disk = await diskVersion(name)
  if (disk.doc) {
    await savePoint(name, 'manual', undefined, '恢复前备份')
    return
  }
  const assets = await captureAssets(name)
  if (!assets.length && disk.hash === null) return
  const originals = path.join(getHistoryDir(name), 'Originals')
  const suffix = new Date().toISOString().replace(/:/g, '-') + '-' + randomUUID()
  const temporary = path.join(originals, '.tmp-' + suffix)
  await fs.mkdir(temporary, { recursive: true })
  try {
    if (disk.hash !== null) await publishFile(path.join(temporary, PROJECT_JSON), target => fs.copyFile(getProjectJsonPath(name), target))
    await restoreAssets(name, temporary, assets)
    await fs.rename(temporary, path.join(originals, suffix))
    await syncDirectory(originals)
    await syncDirectory(getHistoryDir(name))
  } finally {
    await fs.rm(temporary, { force: true, recursive: true })
  }
}

/** Replay data publication first, then preserve editable drafts. Autosave rotation can remove the source point in the second phase. */
const finishRestore = async (name: string): Promise<RecoveryState | null> => {
  let journal: string
  try { journal = await fs.readFile(journalFile(name), 'utf8') } catch (err) {
    if (missing(err)) return null
    throw err
  }
  let state: RecoveryState
  if (journal.startsWith('{')) {
    const committed = JSON.parse(journal)
    if (committed.phase !== 'drafts' || !committed.point?.id) throw new Error('工程恢复记录损坏')
    state = { point: committed.point, capture: validateCapture(committed.capture) }
  } else {
    const stored = await readStored(name, journal)
    await restoreAssets(name, getProjectDir(name), stored.assets)
    await writeProjectDocument(name, stored.capture.document)
    const document = await readProjectDocument(name)
    state = { point: stored.point, capture: { ...stored.capture, document, baseRevision: document.meta.modifiedAt } }
    await writeAtomic(journalFile(name), JSON.stringify({ phase: 'drafts', ...state }))
  }
  await preserveDrafts(name, state.capture)
  await fs.unlink(journalFile(name))
  await syncDirectory(recoveryDir(name))
  return state
}

const restoreInPlace = async (name: string, id: string): Promise<RecoveryState> => {
  await writeAtomic(journalFile(name), id)
  const state = await finishRestore(name)
  if (!state) throw new Error('恢复记录缺失')
  return state
}

export const completePendingRestore = async (name: string): Promise<void> => {
  if (await pathExists(journalFile(name))) await inFileQueue(recoveryDir(name), () => finishRestore(name))
}

const run = async <T>(name: string, operation: (completed: RecoveryState | null) => Promise<T>): Promise<ProjectResult<T>> => {
  try {
    if (typeof name !== 'string' || name.trim() !== name || validateProjectName(name)) return fail('INVALID_NAME', '工程名无效')
    return await inFileQueue(recoveryDir(name), async () => {
      // 排队期间工程可能已改名，写入会重新建出只有存档的旧目录
      if (!(await pathExists(getProjectDir(name)))) return fail('NOT_FOUND', '找不到该工程')
      return ok(await operation(await finishRestore(name)))
    })
  } catch (err) {
    return fail(err instanceof AssetConflict ? 'RECOVERY_CONFLICT' : 'RECOVERY_FAILED',
      err instanceof Error ? err.message : String(err))
  }
}

export const readPortableDrafts = async (dir: string, document: ProjectDocumentLike): Promise<RecoveryCapture | null> => {
  let text: string
  try { text = await fs.readFile(path.join(dir, PORTABLE_DRAFTS), 'utf8') } catch (err) {
    if (missing(err)) return null
    throw err
  }
  const sidecar = JSON.parse(text)
  if (sidecar.version !== 1 || sidecar.projectId !== document.meta.id) throw new Error('工程包的草稿版本或所属工程不匹配')
  return validateCapture({ document, drafts: sidecar.drafts })
}

export const acceptImportedDrafts = async (name: string, source: RecoveryCapture): Promise<void> => {
  const document = await readProjectDocument(name)
  await preserveDrafts(name, { ...source, document })
  await fs.rm(path.join(getProjectDir(name), PORTABLE_DRAFTS), { force: true })
}

const createRecoveryCopy = async (source: string, stored: StoredPoint): Promise<{ name: string; state: RecoveryState }> => {
  const base = source.slice(0, 102) + '-恢复副本'
  let name = base
  for (let i = 2; await pathExists(getProjectDir(name)); i++) name = base + '-' + i
  const staging = '.restore-' + randomUUID()
  const stageDir = getProjectDir(staging)
  await fs.mkdir(stageDir)
  try {
    await restoreAssets(source, stageDir, stored.assets)
    const now = new Date().toISOString()
    const document = {
      ...stored.capture.document, snapshots: [],
      meta: { ...stored.capture.document.meta, name, id: randomUUID(), createdAt: now, modifiedAt: now },
    }
    const capture = { ...stored.capture, document, baseRevision: now }
    await writeAtomic(getProjectJsonPath(staging), JSON.stringify(document, null, 2))
    await ensureProjectScaffold(staging)
    await preserveDrafts(staging, capture)
    await fs.rename(stageDir, getProjectDir(name))
    await syncDirectory(getProjectsRoot())
    return { name, state: { point: stored.point, capture } }
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true })
  }
}

export const recovery: ProjectRecoveryAPI = {
  write: ({ name, capture }) => run(name, async () => (await savePoint(name, 'auto', capture)).point),
  latest: ({ name }) => run(name, () => latestAuto(name)),
  discard: ({ name }) => run(name, async () => { await discardAutos(name); return null }),
  backup: ({ name, label, capture }) => run(name, async () => (await savePoint(name, 'manual', capture, label)).point),
  read: ({ name, id }) => run(name, async () => {
    const { point, capture } = await readStored(name, id)
    return { point, capture }
  }),
  resume: ({ name, id }) => run(name, async completed => {
    if (completed?.point.id === id) return completed
    const stored = await readStored(name, id)
    if (stored.point.kind !== 'auto') throw new Error('请选择自动存档')
    await preserveSavedVersion(name)
    return restoreInPlace(name, id)
  }),
  restore: ({ name, id, asCopy, capture }) => run(name, async completed => {
    if (!asCopy && completed?.point.id === id) return { name, state: completed }
    const stored = await readStored(name, id)
    if (asCopy) return createRecoveryCopy(name, stored)
    if (stored.point.kind !== 'manual') throw new AssetConflict('自动存档可继续编辑或恢复为副本')
    const disk = await diskVersion(name)
    if (!disk.doc || disk.doc.meta.id !== stored.capture.document.meta.id) throw new AssetConflict('原工程无法覆盖，可恢复为副本')
    await savePoint(name, 'manual', capture, '恢复前备份')
    return { name, state: await restoreInPlace(name, id) }
  }),
  export: async ({ name, id }) => {
    const staging = path.join(os.tmpdir(), 'yz-recovery-export-' + randomUUID())
    try {
      await fs.mkdir(staging)
      const prepared = await run(name, async () => {
        const stored = await readStored(name, id)
        await restoreAssets(name, staging, stored.assets)
        await writeAtomic(path.join(staging, PROJECT_JSON), JSON.stringify(stored.capture.document, null, 2))
        if (stored.capture.drafts.length) {
          await writeAtomic(path.join(staging, PORTABLE_DRAFTS), JSON.stringify({
            version: 1, projectId: stored.capture.document.meta.id, drafts: stored.capture.drafts,
          }))
        }
        return stored.point.createdAt.slice(0, 19).replace(/:/g, '-')
      })
      if (!prepared.ok) return prepared
      return await exportDirectory(staging, name + '-' + prepared.data)
    } catch (err) { return fail('EXPORT_FAILED', err instanceof Error ? err.message : String(err)) }
    finally { await fs.rm(staging, { recursive: true, force: true }) }
  },
}
