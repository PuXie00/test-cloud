import type Database from 'better-sqlite3'
import { isHoistId } from '../../../shared/asset/commands'
import {
  ASSET_PAGE_SIZE, type AssetAlarm, type AssetAlarmFilter, type AssetDailyPage,
  type AssetDailyStat, type AssetDateFilter, type AssetDevice, type AssetListFilter,
  type AssetPage, type AssetPageRequest, type AssetProject, type AssetRemark,
} from '../../../shared/asset/types'

type Params = (number | string | null)[]

/** 调用方在同一个只读事务内统计总数并读取当前页。 */
function readPage<T>(
  db: Database.Database, query: string, params: Params, orderBy: string,
  requested = 1, knownTotal?: number,
): AssetPage<T> {
  const total = knownTotal ?? db.prepare<Params, { total: number }>(
    `SELECT COUNT(*) AS total FROM (${query})`).get(...params)!.total
  const last = Math.max(1, Math.ceil(total / ASSET_PAGE_SIZE))
  const page = Number.isSafeInteger(requested) ? Math.min(last, Math.max(1, requested)) : 1
  const rows = total === 0 ? [] : db.prepare<Params, T>(`
    ${query} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...params, ASSET_PAGE_SIZE, (page - 1) * ASSET_PAGE_SIZE)
  return { rows, total, page }
}

const managedDevices = 'FROM asset_device d WHERE d.managed = 1 AND d.device_uuid BETWEEN 1 AND 65535'
const deviceColumns = `
  SELECT d.device_uuid AS deviceId, d.added_at AS addedAt, d.added_by AS addedBy,
         (SELECT p.project_name FROM asset_device_project p WHERE p.device_uuid = d.device_uuid
          ORDER BY p.last_seen_at DESC, p.project_name LIMIT 1) AS lastProject`

export function listAssets(db: Database.Database, filter: AssetListFilter = {}): AssetPage<AssetDevice> {
  const keyword = filter.keyword?.trim()
  const match = keyword ? `
    AND (instr(CAST(d.device_uuid AS TEXT), ?) > 0
         OR EXISTS (SELECT 1 FROM asset_device_project p WHERE p.device_uuid = d.device_uuid
                    AND instr(lower(p.project_name), lower(?)) > 0))` : ''
  const source = managedDevices + match
  const query = `${deviceColumns} ${source}`
  const params = keyword ? [keyword, keyword] : []
  const focus = filter.focusDeviceId
  if (isHoistId(focus)) {
    const { total, preceding, found } = db.prepare<Params, { total: number; preceding: number; found: number }>(`
      SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE d.device_uuid < ?) AS preceding,
             COUNT(*) FILTER (WHERE d.device_uuid = ?) AS found ${source}`).get(focus, focus, ...params)!
    const page = found ? Math.floor(preceding / ASSET_PAGE_SIZE) + 1 : filter.page
    return readPage(db, query, params, 'd.device_uuid', page, total)
  }
  return readPage(db, query, params, 'd.device_uuid', filter.page)
}

export function listAssetCandidates(db: Database.Database, filter: AssetPageRequest = {}): AssetPage<number> {
  const query = `
    WITH seen AS (
      SELECT device_uuid FROM asset_device WHERE managed = 0
      UNION SELECT device_uuid FROM asset_device_project
      UNION SELECT device_uuid FROM asset_daily_stat
      UNION SELECT device_uuid FROM asset_alarm
    )
    SELECT device_uuid FROM seen
    WHERE typeof(device_uuid) = 'integer' AND device_uuid BETWEEN 1 AND 65535
      AND NOT EXISTS (
        SELECT 1 FROM asset_device d WHERE d.device_uuid = seen.device_uuid AND d.managed = 1
      )`
  const page = readPage<{ device_uuid: number }>(db, query, [], 'device_uuid', filter.page)
  return { ...page, rows: page.rows.map((row) => row.device_uuid) }
}

export function readAssetDetail(db: Database.Database, deviceId: number): AssetDevice | null {
  if (!isHoistId(deviceId)) return null
  return db.prepare<[number], AssetDevice>(`${deviceColumns} ${managedDevices} AND d.device_uuid = ?`)
    .get(deviceId) ?? null
}

// 所有历史页均独立检查登记状态，避免翻页时泄露已经移出设备的记录。
const deviceHistory = `WHERE h.device_uuid = (SELECT d.device_uuid ${managedDevices} AND d.device_uuid = ?)`
const deviceParam = (deviceId: number) => isHoistId(deviceId) ? deviceId : null

export function readAssetDailyStats(db: Database.Database, deviceId: number, filter: AssetDateFilter = {}): AssetDailyPage {
  let source = `FROM asset_daily_stat h ${deviceHistory}`
  const params: Params = [deviceParam(deviceId)]
  if (filter.from) {
    source += ' AND h.day >= ?'
    params.push(filter.from)
  }
  if (filter.to) {
    source += ' AND h.day <= ?'
    params.push(filter.to)
  }
  const { total, ...totals } = db.prepare<Params, AssetDailyPage['totals'] & { total: number }>(`
    SELECT COUNT(*) AS total, COALESCE(SUM(run_ms), 0) AS runMs, COALESCE(SUM(action_count), 0) AS actions,
           COALESCE(SUM(distance_km), 0) AS distance ${source}`).get(...params)!
  const query = `
    SELECT day, run_ms AS runMs, action_count AS actionCount, distance_km AS distanceKm,
           weight_avg AS weightAvg, weight_max AS weightMax, load_avg AS loadAvg,
           load_max AS loadMax, updated_at AS updatedAt ${source}`
  return { ...readPage<AssetDailyStat>(db, query, params, 'day DESC', filter.page, total), totals }
}

export function readAssetProjects(db: Database.Database, deviceId: number, filter: AssetPageRequest = {}): AssetPage<AssetProject> {
  const query = `
    SELECT project_name AS projectName, motor_id AS motorId, first_seen_at AS firstSeenAt,
           last_seen_at AS lastSeenAt FROM asset_device_project h ${deviceHistory}`
  return readPage(db, query, [deviceParam(deviceId)], 'last_seen_at DESC, project_name', filter.page)
}

export function readAssetAlarms(db: Database.Database, deviceId: number, filter: AssetAlarmFilter = {}): AssetPage<AssetAlarm> {
  let query = `
    SELECT id, alarm_code AS alarmCode, message, project_name AS projectName,
           triggered_at AS triggeredAt, recovered_at AS recoveredAt FROM asset_alarm h ${deviceHistory}`
  if (filter.state === 'active') query += ' AND recovered_at IS NULL'
  if (filter.state === 'recovered') query += ' AND recovered_at IS NOT NULL'
  return readPage(db, query, [deviceParam(deviceId)], 'triggered_at DESC, id DESC', filter.page)
}

export function readAssetRemarks(db: Database.Database, deviceId: number, filter: AssetPageRequest = {}): AssetPage<AssetRemark> {
  const query = `
    SELECT h.id, h.alarm_id AS alarmId, h.content, h.created_at AS createdAt, h.created_by AS createdBy,
           h.updated_at AS updatedAt, h.updated_by AS updatedBy, a.alarm_code AS alarmCode, a.triggered_at AS triggeredAt
    FROM asset_remark h LEFT JOIN asset_alarm a ON a.id = h.alarm_id AND a.device_uuid = h.device_uuid
    ${deviceHistory}`
  type Row = Omit<AssetRemark, 'alarm'> & { alarmCode: number | null; triggeredAt: number | null }
  const page = readPage<Row>(db, query, [deviceParam(deviceId)], 'h.created_at DESC, h.id DESC', filter.page)
  return {
    ...page,
    rows: page.rows.map(({ alarmCode, triggeredAt, ...remark }) => ({
      ...remark,
      alarm: remark.alarmId !== null && alarmCode !== null && triggeredAt !== null
        ? { id: remark.alarmId, alarmCode, triggeredAt } : null,
    })),
  }
}
