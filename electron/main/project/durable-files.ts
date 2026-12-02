import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

export const syncDirectory = async (dir: string): Promise<void> => {
  // Windows does not allow opening a directory for fsync.
  if (process.platform === 'win32') return
  const handle = await fs.open(dir, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

/** Flush copied resources as well as their directory entries before replacing an existing project. */
export const syncTree = async (dir: string): Promise<void> => {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await syncTree(full)
    else if (entry.isFile()) {
      const handle = await fs.open(full, process.platform === 'win32' ? 'r+' : 'r')
      try { await handle.sync() } finally { await handle.close() }
    } else throw new Error('工程包包含不支持的资源：' + entry.name)
  }
  await syncDirectory(dir)
}

/** Publish only after the complete new file is durable. Keep the old file on error. */
export const publishFile = async (
  target: string, prepare: (temporary: string) => Promise<void>,
): Promise<void> => {
  const dir = path.dirname(target)
  const created = await fs.mkdir(dir, { recursive: true })
  if (created && process.platform !== 'win32') {
    let cursor = dir
    while (cursor !== created) {
      cursor = path.dirname(cursor)
      await syncDirectory(cursor)
    }
    await syncDirectory(path.dirname(created))
  }
  const temporary = path.join(dir, '.tmp-' + randomUUID())
  try {
    await prepare(temporary)
    const handle = await fs.open(temporary, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    await fs.rename(temporary, target)
    await syncDirectory(dir)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

export const writeAtomic = (target: string, data: string | Buffer): Promise<void> =>
  publishFile(target, temporary => fs.writeFile(temporary, data))

const pending = new Map<string, Promise<void>>()

export const inFileQueue = async <T>(key: string, operation: () => Promise<T>): Promise<T> => {
  const normalized = process.platform === 'win32' ? key.toLowerCase() : key
  const previous = pending.get(normalized) ?? Promise.resolve()
  const result = previous.then(operation)
  const settled = result.then(() => {}, () => {})
  pending.set(normalized, settled)
  try { return await result } finally {
    if (pending.get(normalized) === settled) pending.delete(normalized)
  }
}
