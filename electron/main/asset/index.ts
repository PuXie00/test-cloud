import { ipcMain } from 'electron'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3'
import {
  ASSET_CHANNELS, type AssetAlarmFilter, type AssetDateFilter, type AssetListFilter, type AssetPageRequest,
} from '../../../shared/asset/types'
import { getProjectsRoot } from '../project/paths'
import {
  listAssetCandidates, listAssets, readAssetAlarms, readAssetDailyStats, readAssetDetail, readAssetProjects, readAssetRemarks,
} from './queries'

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
  const empty = { rows: [], total: 0, page: 1 }
  ipcMain.handle(ASSET_CHANNELS.list, (_event, filter?: AssetListFilter) =>
    readAssets((db) => listAssets(db, filter), empty))
  ipcMain.handle(ASSET_CHANNELS.candidates, (_event, filter?: AssetPageRequest) =>
    readAssets((db) => listAssetCandidates(db, filter), empty))
  ipcMain.handle(ASSET_CHANNELS.detail, (_event, deviceId: number) =>
    readAssets((db) => readAssetDetail(db, deviceId), null))
  ipcMain.handle(ASSET_CHANNELS.dailyStats, (_event, id: number, filter?: AssetDateFilter) =>
    readAssets((db) => readAssetDailyStats(db, id, filter), { ...empty, totals: { runMs: 0, actions: 0, distance: 0 } }))
  ipcMain.handle(ASSET_CHANNELS.projects, (_event, id: number, filter?: AssetPageRequest) =>
    readAssets((db) => readAssetProjects(db, id, filter), empty))
  ipcMain.handle(ASSET_CHANNELS.alarms, (_event, id: number, filter?: AssetAlarmFilter) =>
    readAssets((db) => readAssetAlarms(db, id, filter), empty))
  ipcMain.handle(ASSET_CHANNELS.remarks, (_event, id: number, filter?: AssetPageRequest) =>
    readAssets((db) => readAssetRemarks(db, id, filter), empty))
}
