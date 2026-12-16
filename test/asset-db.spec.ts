import Database from 'better-sqlite3'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ASSET_CHANNELS, type AssetReadAPI } from '../shared/asset/types'
import { registerAssetHandlers } from '../electron/main/asset'

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle } }))

describe('全局资产数据库只读接口', () => {
  let root: string
  let file: string
  let writer: Database.Database | undefined
  let api: AssetReadAPI

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-assets-'))
    file = path.join(root, 'assets.db')
    vi.stubEnv('YZ_PROJECT_ROOT', root)
    handle.mockClear()
    registerAssetHandlers()
    const handlers = new Map(handle.mock.calls.map(([channel, callback]) => [channel, callback]))
    api = {
      list: (filter) => handlers.get(ASSET_CHANNELS.list)(null, filter),
      candidates: (filter) => handlers.get(ASSET_CHANNELS.candidates)(null, filter),
      detail: (id) => handlers.get(ASSET_CHANNELS.detail)(null, id),
      dailyStats: (id, filter) => handlers.get(ASSET_CHANNELS.dailyStats)(null, id, filter),
      projects: (id, filter) => handlers.get(ASSET_CHANNELS.projects)(null, id, filter),
      alarms: (id, filter) => handlers.get(ASSET_CHANNELS.alarms)(null, id, filter),
      remarks: (id, filter) => handlers.get(ASSET_CHANNELS.remarks)(null, id, filter),
    }
  })

  afterEach(async () => {
    writer?.close()
    writer = undefined
    vi.unstubAllEnvs()
    await fs.rm(root, { recursive: true, force: true })
  })

  function createDb() {
    writer = new Database(file)
    writer.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE asset_device (device_uuid INTEGER PRIMARY KEY, managed, added_at, added_by);
      CREATE TABLE asset_device_project (device_uuid, project_name, motor_id, first_seen_at, last_seen_at);
      CREATE TABLE asset_daily_stat (device_uuid, day, run_ms, action_count, distance_km,
        weight_avg, weight_max, load_avg, load_max, updated_at);
      CREATE TABLE asset_alarm (id INTEGER PRIMARY KEY, device_uuid, alarm_code, message,
        project_name, triggered_at, recovered_at);
      CREATE TABLE asset_remark (id INTEGER PRIMARY KEY, device_uuid, alarm_id,
        content, created_at, created_by, updated_at, updated_by);
      INSERT INTO asset_device VALUES (65535,1,20,'操作员'),(17,1,22,NULL),(18,0,22,NULL),(0,1,22,NULL),(65553,1,22,NULL);
      INSERT INTO asset_device_project VALUES (65535,'剧场 10%_A',17,100,200),(65535,'巡演',1,300,400);
      INSERT INTO asset_daily_stat VALUES (65535,'2026-10-01',1200,2,0.3,10,20,30,50,200);
      INSERT INTO asset_alarm VALUES (35,65535,4,'过载','巡演',300,330);
      INSERT INTO asset_remark VALUES (1,65535,35,'已更换',332,'甲',333,'乙');
    `)
    return writer
  }

  const empty = { rows: [], total: 0, page: 1 }
  const emptyStats = { ...empty, totals: { runMs: 0, actions: 0, distance: 0 } }

  it('C++ 尚未建库时列表为空，查询不会创建文件', async () => {
    expect(await api.list()).toEqual(empty)
    expect(await api.candidates()).toEqual(empty)
    expect(await api.detail(17)).toBeNull()
    expect(await api.dailyStats(17)).toEqual(emptyStats)
    expect(await api.projects(17)).toEqual(empty)
    expect(await api.alarms(17)).toEqual(empty)
    expect(await api.remarks(17)).toEqual(empty)
    expect(await fs.readdir(root)).toEqual([])
  })

  it('可按设备编号或曾参与的工程筛选，移出的设备和仿真编号不会出现', async () => {
    createDb()
    expect((await api.list()).rows.map((device) => device.deviceId)).toEqual([17, 65535])
    expect((await api.list({ keyword: '%_a' })).rows).toEqual([
      { deviceId: 65535, addedBy: '操作员', addedAt: 20, lastProject: '巡演' },
    ])
    expect((await api.list({ keyword: ' 17 ' })).rows.map((device) => device.deviceId)).toEqual([17])
    expect(await api.list({ keyword: "_' OR 1=1 --" })).toEqual(empty)
    expect(await api.detail(65553)).toBeNull()
  })

  it('按 HoistId 读取四组明细，移出后隐藏，重新加入可查历史', async () => {
    const db = createDb()
    expect(await api.detail(65535)).toEqual({ deviceId: 65535, addedBy: '操作员', addedAt: 20, lastProject: '巡演' })
    expect((await api.dailyStats(65535)).rows).toEqual([{
      day: '2026-10-01', runMs: 1200, actionCount: 2, distanceKm: 0.3,
      weightAvg: 10, weightMax: 20, loadAvg: 30, loadMax: 50, updatedAt: 200,
    }])
    expect((await api.projects(65535)).rows.map((p) => p.projectName)).toEqual(['巡演', '剧场 10%_A'])
    expect((await api.alarms(65535)).rows).toEqual([{
      id: 35, alarmCode: 4, message: '过载', projectName: '巡演', triggeredAt: 300, recoveredAt: 330,
    }])
    expect((await api.remarks(65535)).rows).toEqual([{
      id: 1, alarmId: 35, content: '已更换', createdAt: 332, createdBy: '甲', updatedAt: 333, updatedBy: '乙',
      alarm: { id: 35, alarmCode: 4, triggeredAt: 300 },
    }])
    expect(await api.dailyStats(17)).toEqual(emptyStats)
    db.exec('UPDATE asset_device SET managed = 0 WHERE device_uuid = 65535')
    expect(await api.detail(65535)).toBeNull()
    expect(await api.dailyStats(65535)).toEqual(emptyStats)
    expect(await api.projects(65535)).toEqual(empty)
    expect(await api.alarms(65535)).toEqual(empty)
    expect(await api.remarks(65535)).toEqual(empty)
    db.exec('UPDATE asset_device SET managed = 1 WHERE device_uuid = 65535')
    expect((await api.remarks(65535)).rows[0].content).toBe('已更换')
  })

  it('从采集记录和移出登记中提取候选编号，纳管后立即从候选移除', async () => {
    const db = createDb()
    db.exec(`
      INSERT INTO asset_device_project (device_uuid) VALUES (31),(18),(0),(65536);
      INSERT INTO asset_daily_stat (device_uuid) VALUES (25),(31),(-1),(10.5);
      INSERT INTO asset_alarm (device_uuid) VALUES (23),(25),(NULL);
    `)
    expect((await api.candidates()).rows).toEqual([18, 23, 25, 31])
    expect(await api.detail(31)).toBeNull()
    db.exec('INSERT INTO asset_device VALUES (31, 1, 50, NULL)')
    expect((await api.candidates()).rows).toEqual([18, 23, 25])
  })

  it('第 51 台已登记设备和候选设备进入第二页，定位加入的设备会使用正确页码', async () => {
    const db = createDb()
    db.exec(`
      WITH RECURSIVE n(x) AS (VALUES(101) UNION ALL SELECT x+1 FROM n WHERE x<149)
      INSERT INTO asset_device SELECT x, 1, x, NULL FROM n;
      WITH RECURSIVE n(x) AS (VALUES(301) UNION ALL SELECT x+1 FROM n WHERE x<350)
      INSERT INTO asset_daily_stat (device_uuid) SELECT x FROM n;
    `)
    expect((await api.list()).rows).toHaveLength(50)
    expect(await api.list({ focusDeviceId: 65535 })).toMatchObject({ total: 51, page: 2, rows: [{ deviceId: 65535 }] })
    expect(await api.list({ page: 20 })).toMatchObject({ total: 51, page: 2, rows: [{ deviceId: 65535 }] })
    expect(await api.list({ keyword: '巡演', page: 2 })).toMatchObject({ total: 1, page: 1, rows: [{ deviceId: 65535 }] })
    expect((await api.candidates()).rows).toHaveLength(50)
    expect(await api.candidates({ page: 2 })).toEqual({ total: 51, page: 2, rows: [350] })
    db.exec('UPDATE asset_device SET managed=0 WHERE device_uuid=65535')
    expect(await api.list({ page: 2 })).toMatchObject({ total: 50, page: 1 })
  })

  it('60 天日期范围的两页显示相同的整段运行汇总，收窄日期后仅汇总所选范围', async () => {
    const db = createDb()
    db.exec(`
      WITH RECURSIVE n(x) AS (VALUES(0) UNION ALL SELECT x+1 FROM n WHERE x<70)
      INSERT INTO asset_daily_stat (device_uuid,day,run_ms,action_count,distance_km)
      SELECT 17,date('2026-01-01', '+' || x || ' days'), 2000, 3, 0.25 FROM n;
    `)
    const filter = { from: '2026-01-02', to: '2026-03-02' }
    const first = await api.dailyStats(17, filter)
    const second = await api.dailyStats(17, { ...filter, page: 2 })
    expect(first).toMatchObject({ total: 60, page: 1, totals: { runMs: 120000, actions: 180, distance: 15 } })
    expect(first.rows).toHaveLength(50)
    expect(first.rows[0].day).toBe(filter.to)
    expect(second).toMatchObject({ total: 60, page: 2, totals: first.totals })
    expect(second.rows).toHaveLength(10)
    expect(second.rows.at(-1)?.day).toBe(filter.from)
    expect(new Set([...first.rows, ...second.rows].map((row) => row.day)).size).toBe(60)
    expect(await api.dailyStats(17, { from: '2026-01-07', to: '2026-01-09', page: 2 })).toMatchObject({
      total: 3, page: 1, totals: { runMs: 6000, actions: 9, distance: 0.75 },
    })
    expect(await api.dailyStats(17, { to: '2025-12-31' })).toEqual(emptyStats)
  })

  it('工程、报警和备注保持稳定顺序，分页前筛选报警，跨页报警仍可关联到备注', async () => {
    const db = createDb()
    db.exec(`
      WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<55)
      INSERT INTO asset_device_project SELECT 17, printf('工程%02d', x), x, 0, 1 FROM n;
      WITH RECURSIVE n(x) AS (VALUES(101) UNION ALL SELECT x+1 FROM n WHERE x<155)
      INSERT INTO asset_alarm SELECT x, 17, x + 5, '描述', '', 1, CASE WHEN x < 105 THEN 2 END FROM n;
      WITH RECURSIVE n(x) AS (VALUES(101) UNION ALL SELECT x+1 FROM n WHERE x<155)
      INSERT INTO asset_remark SELECT x, 17, 101, '说明', 1, NULL, 1, NULL FROM n;
    `)
    const projects = await api.projects(17, { page: 2 })
    expect(projects.rows.map((p) => p.projectName)).toEqual(['工程51', '工程52', '工程53', '工程54', '工程55'])
    const active = await api.alarms(17, { state: 'active', page: 2 })
    expect(active.total).toBe(51)
    expect(active.rows.map((row) => row.id)).toEqual([105])
    expect((await api.alarms(17, { state: 'recovered', page: 2 })).rows.map((row) => row.id)).toEqual([104, 103, 102, 101])
    expect((await api.remarks(17)).rows[0].alarm).toEqual({ id: 101, alarmCode: 106, triggeredAt: 1 })
    const remarks = await api.remarks(17, { page: 2 })
    expect(remarks.total).toBe(55)
    expect(remarks.rows.map((row) => row.id)).toEqual([105, 104, 103, 102, 101])
    db.exec('UPDATE asset_remark SET alarm_id=35 WHERE device_uuid=17')
    expect((await api.remarks(17)).rows[0].alarm).toBeNull()
  })
})
