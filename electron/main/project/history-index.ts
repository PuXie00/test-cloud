import fs from 'node:fs/promises'
import { getHistoryDir, getHistoryIndexPath, getHistorySnapshotPath, pathExists } from './paths'
import type { HistoryEntry } from './types'
import { inFileQueue, writeAtomic } from './durable-files'

/** History/index.json 中的工程快照索引。 */

export const readHistoryIndex = async (projectName: string): Promise<HistoryEntry[]> => {
  const indexPath = getHistoryIndexPath(projectName)
  if (!(await pathExists(indexPath))) return []
  const raw = await fs.readFile(indexPath, 'utf8')
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  return parsed.filter((item): item is HistoryEntry => {
    if (!item || typeof item !== 'object') return false
    const e = item as Record<string, unknown>
    return typeof e.id === 'string' && typeof e.label === 'string' && typeof e.createdAt === 'string'
  })
}

export const writeHistoryIndex = async (projectName: string, entries: HistoryEntry[]): Promise<void> => {
  await writeAtomic(getHistoryIndexPath(projectName), JSON.stringify(entries, null, 2))
}

/** 原样写入快照，并把条目加到索引最前面。 */
export const appendHistoryEntry = async (
  projectName: string,
  entry: HistoryEntry,
  snapshotText: string,
): Promise<void> => {
  await inFileQueue(getHistoryIndexPath(projectName), async () => {
    await fs.mkdir(getHistoryDir(projectName), { recursive: true })
    await writeAtomic(getHistorySnapshotPath(projectName, entry.id), snapshotText)
    const index = await readHistoryIndex(projectName)
    index.unshift(entry)
    await writeHistoryIndex(projectName, index)
  })
}
