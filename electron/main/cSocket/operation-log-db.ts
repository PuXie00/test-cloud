/**
 * 读当前工程的日志库（logs.db，C++ 写入，表结构见 docs/cpp-operation-log-api.md）。只读，只用 SELECT。
 * 只依赖 prepare().all() / get()：Electron 里用 better-sqlite3，单测用 node:sqlite。
 */
import {
  VISIBLE_LOG_CATEGORIES,
  alarmSnapshotWindow,
  opGroupOf,
  type LogAlarmReview,
  type LogCategory,
  type LogFilterOptions,
  type LogLevel,
  type LogQueryPage,
  type LogQueryParams,
  type LogRecord,
  type LogResult,
  type LogSnapshotPoint,
  type LogSnapshotSeries,
  type VisibleLogCategory,
} from '../../../shared/csocket/operation-log'

/** 日志库文件名，放在工程目录下 */
export const LOG_DB_FILE = 'logs.db'

export type SqlValue = string | number | null

export type SqlStatement = {
  all(...params: SqlValue[]): unknown[]
  get(...params: SqlValue[]): unknown
}

export type SqlDatabase = { prepare(sql: string): SqlStatement }

type LogRow = {
  id: number
  ts: number
  category: LogCategory
  level: LogLevel
  message: string
  user_name: string | null
  op_group: string | null
  result_ok: LogResult | null
}

type SampleRow = {
  ts: number
  device_id: number
  position: number | null
  speed: number | null
  torque: number | null
  temperature: number | null
}

/** addr、op_type 只存库，界面不显示，不读 */
const LOG_COLUMNS = 'id, ts, category, level, message, user_name, op_group, result_ok'

const placeholders = (count: number) => Array.from({ length: count }, () => '?').join(', ')

/** 界面类别对应的条件；其余 optCall（设备操作的下发指令）只存库，永远不查 */
const CATEGORY_SQL: Record<VisibleLogCategory, string> = {
  optRet: "category = 'optRet'",
  config: "(category = 'optCall' AND lower(op_group) = 'config')",
  alarm: "category = 'alarm'",
  system: "category = 'system'",
}

const categoryIn = (categories: readonly VisibleLogCategory[]) =>
  categories.length > 0 ? `(${categories.map((c) => CATEGORY_SQL[c]).join(' OR ')})` : '0'

const VISIBLE = categoryIn(VISIBLE_LOG_CATEGORIES)

export const rowToRecord = (row: LogRow): LogRecord => {
  const opGroup = opGroupOf(row.op_group)
  return {
    id: String(row.id),
    timestamp: row.ts,
    category: row.category,
    level: row.level,
    message: row.message,
    ...(row.user_name ? { user: row.user_name } : {}),
    ...(opGroup ? { opGroup } : {}),
    ...(row.result_ok != null ? { result: row.result_ok } : {}),
  }
}

/**
 * 各维度之间为“且”；users 只约束操作回码和配置指令，报警和系统记录不受影响。
 */
export const buildLogWhere = (params: LogQueryParams): { sql: string; args: SqlValue[] } => {
  const clauses: string[] = []
  const args: SqlValue[] = []
  const inList = (column: string, values: readonly SqlValue[]) => {
    if (values.length === 0) return '0'
    args.push(...values)
    return `${column} IN (${placeholders(values.length)})`
  }

  if (params.startTime != null) {
    clauses.push('ts >= ?')
    args.push(params.startTime)
  }
  if (params.endTime != null) {
    clauses.push('ts <= ?')
    args.push(params.endTime)
  }
  const wanted = params.categories?.length ? params.categories : VISIBLE_LOG_CATEGORIES
  clauses.push(categoryIn(VISIBLE_LOG_CATEGORIES.filter((c) => wanted.includes(c))))
  if (params.logLevels?.length) clauses.push(inList('level', params.logLevels))
  if (params.users?.length) {
    clauses.push(`(category NOT IN ('optRet', 'optCall') OR ${inList('user_name', params.users)})`)
  }
  return { sql: `WHERE ${clauses.join(' AND ')}`, args }
}

const toCount = (value: number | undefined, fallback: number) =>
  value != null && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback

/** 多维筛选 + 分页；offset / limit 按 order 的方向计算，limit 缺省不限 */
export const queryLogs = (db: SqlDatabase, params: LogQueryParams): LogQueryPage => {
  const where = buildLogWhere(params)
  const order = params.order === 'desc' ? 'DESC' : 'ASC'
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM log ${where.sql}`).get(...where.args) as { n: number }
  const rows = db
    .prepare(`SELECT ${LOG_COLUMNS} FROM log ${where.sql} ORDER BY ts ${order}, id ${order} LIMIT ? OFFSET ?`)
    .all(...where.args, toCount(params.limit, -1), toCount(params.offset, 0)) as LogRow[]
  return { total: n, records: rows.map(rowToRecord) }
}

/** 筛选项：操作回码和配置指令里出现过的操作人，以及可见记录的时间范围 */
export const readFilterOptions = (db: SqlDatabase): LogFilterOptions => {
  const users = (
    db
      .prepare(
        `SELECT DISTINCT user_name FROM log
         WHERE ${categoryIn(['optRet', 'config'])} AND user_name IS NOT NULL AND user_name <> ''
         ORDER BY user_name`,
      )
      .all() as { user_name: string }[]
  ).map((row) => row.user_name)
  const range = db
    .prepare(`SELECT MIN(ts) AS start_ts, MAX(ts) AS end_ts FROM log WHERE ${VISIBLE}`)
    .get() as { start_ts: number | null; end_ts: number | null } | undefined
  return {
    users,
    timeRange: range?.start_ts != null && range.end_ts != null ? { start: range.start_ts, end: range.end_ts } : null,
  }
}

const toPoint = (row: SampleRow): LogSnapshotPoint => ({
  t: row.ts,
  ...(row.position != null ? { position: row.position } : {}),
  ...(row.speed != null ? { speed: row.speed } : {}),
  ...(row.torque != null ? { torque: row.torque } : {}),
  ...(row.temperature != null ? { temperature: row.temperature } : {}),
})

/** 采样行须按 device_id、ts 排序 */
export const groupSamples = (rows: readonly SampleRow[]): LogSnapshotSeries[] => {
  const series: LogSnapshotSeries[] = []
  for (const row of rows) {
    const last = series.at(-1)
    if (last?.deviceId === row.device_id) last.points.push(toPoint(row))
    else series.push({ deviceId: row.device_id, points: [toPoint(row)] })
  }
  return series
}

/** 报警回看：报警前 10s ~ 后 5s 的记录和快照采样；报警不存在返回 null */
export const reviewAlarm = (db: SqlDatabase, alarmId: string): LogAlarmReview | null => {
  const id = Number(alarmId)
  if (!Number.isSafeInteger(id)) return null
  const row = db
    .prepare(`SELECT ${LOG_COLUMNS} FROM log WHERE id = ? AND category = 'alarm'`)
    .get(id) as LogRow | undefined
  if (!row) return null
  const alarm = rowToRecord(row)
  const { start, end } = alarmSnapshotWindow(alarm.timestamp)
  const records = (
    db
      .prepare(
        `SELECT ${LOG_COLUMNS} FROM log
         WHERE ts BETWEEN ? AND ? AND ${VISIBLE} AND level <> 'debug' ORDER BY ts, id`,
      )
      .all(start, end) as LogRow[]
  ).map(rowToRecord)
  const samples = db
    .prepare(
      `SELECT ts, device_id, position, speed, torque, temperature FROM axis_alarm_snapshot
       WHERE ts BETWEEN ? AND ? ORDER BY device_id, ts`,
    )
    .all(start, end) as SampleRow[]
  return { alarm, records, snapshot: groupSamples(samples) }
}
