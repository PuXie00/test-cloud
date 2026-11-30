import type Database from 'better-sqlite3'
import type {
  AssetAlarm, AssetDailyStat, AssetDetail, AssetDevice, AssetListFilter, AssetProject, AssetRemark,
} from '../../../shared/asset/types'
import { isHoistId } from '../../../shared/asset/commands'

const managedDevices = `
  SELECT d.device_uuid AS deviceId, d.added_at AS addedAt, d.added_by AS addedBy,
         (SELECT p.project_name FROM asset_device_project p
          WHERE p.device_uuid = d.device_uuid
          ORDER BY p.last_seen_at DESC, p.project_name LIMIT 1) AS lastProject
  FROM asset_device d WHERE d.managed = 1 AND d.device_uuid BETWEEN 1 AND 65535`

export function listAssets(db: Database.Database, filter: AssetListFilter = {}): AssetDevice[] {
  const keyword = filter.keyword?.trim()
  const match = keyword ? `
    AND (instr(CAST(d.device_uuid AS TEXT), ?) > 0
         OR EXISTS (SELECT 1 FROM asset_device_project p WHERE p.device_uuid = d.device_uuid
                    AND instr(lower(p.project_name), lower(?)) > 0))` : ''
  return db.prepare(`${managedDevices}${match} ORDER BY d.device_uuid`)
    .all(...(keyword ? [keyword, keyword] : [])) as AssetDevice[]
}

export function listAssetCandidates(db: Database.Database): number[] {
  const rows = db.prepare<[], { deviceId: number }>(`
    WITH seen AS (
      SELECT device_uuid FROM asset_device WHERE managed = 0
      UNION SELECT device_uuid FROM asset_device_project
      UNION SELECT device_uuid FROM asset_daily_stat
      UNION SELECT device_uuid FROM asset_alarm
    )
    SELECT device_uuid AS deviceId FROM seen
    WHERE typeof(device_uuid) = 'integer' AND device_uuid BETWEEN 1 AND 65535
      AND NOT EXISTS (
        SELECT 1 FROM asset_device d WHERE d.device_uuid = seen.device_uuid AND d.managed = 1
      )
    ORDER BY device_uuid`).all()
  return rows.map((row) => row.deviceId)
}

/** 调用方用一个只读事务，登记状态和四组明细来自同一次快照。 */
export function readAssetDetail(db: Database.Database, deviceId: number): AssetDetail | null {
  if (!isHoistId(deviceId)) return null
  const device = db.prepare(`${managedDevices} AND d.device_uuid = ?`).get(deviceId) as AssetDevice | undefined
  if (!device) return null

  const dailyStats = db.prepare(`
    SELECT day, run_ms AS runMs, action_count AS actionCount, distance_km AS distanceKm,
           weight_avg AS weightAvg, weight_max AS weightMax, load_avg AS loadAvg,
           load_max AS loadMax, updated_at AS updatedAt
    FROM asset_daily_stat WHERE device_uuid = ? ORDER BY day DESC`).all(deviceId) as AssetDailyStat[]
  const projects = db.prepare(`
    SELECT project_name AS projectName, motor_id AS motorId, first_seen_at AS firstSeenAt,
           last_seen_at AS lastSeenAt
    FROM asset_device_project WHERE device_uuid = ? ORDER BY last_seen_at DESC, project_name`)
    .all(deviceId) as AssetProject[]
  const alarms = db.prepare(`
    SELECT id, alarm_code AS alarmCode, message, project_name AS projectName,
           triggered_at AS triggeredAt, recovered_at AS recoveredAt
    FROM asset_alarm WHERE device_uuid = ? ORDER BY triggered_at DESC, id DESC`).all(deviceId) as AssetAlarm[]
  const remarks = db.prepare(`
    SELECT id, alarm_id AS alarmId, content,
           created_at AS createdAt, created_by AS createdBy, updated_at AS updatedAt, updated_by AS updatedBy
    FROM asset_remark WHERE device_uuid = ? ORDER BY created_at DESC, id DESC`).all(deviceId) as AssetRemark[]
  return { device, dailyStats, projects, alarms, remarks }
}
