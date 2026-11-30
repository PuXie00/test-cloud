import { ipcMain } from 'electron'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { ASSET_CHANNELS, type AssetListFilter } from '../../../shared/asset/types'
import { getProjectsRoot } from '../project/paths'
import { listAssetCandidates, listAssets, readAssetDetail } from './queries'

async function readAssets<T>(read: (db: Database.Database) => T, empty: T): Promise<T> {
  const file = path.join(getProjectsRoot(), 'assets.db')
  let db: Database.Database | undefined
  try {
    await stat(file)
    const { default: SQLite } = await import('better-sqlite3')
    db = new SQLite(file, { readonly: true, fileMustExist: true, timeout: 2000 })
    return db.transaction(read)(db)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty
    throw new Error(`读取设备资产失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    db?.close()
  }
}

export function registerAssetHandlers() {
  ipcMain.handle(ASSET_CHANNELS.list, (_event, filter?: AssetListFilter) =>
    readAssets((db) => listAssets(db, filter), []))
  ipcMain.handle(ASSET_CHANNELS.candidates, () => readAssets(listAssetCandidates, []))
  ipcMain.handle(ASSET_CHANNELS.detail, (_event, deviceId: number) =>
    readAssets((db) => readAssetDetail(db, deviceId), null))
}
