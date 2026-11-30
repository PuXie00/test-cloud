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
      candidates: () => handlers.get(ASSET_CHANNELS.candidates)(null),
      detail: (id) => handlers.get(ASSET_CHANNELS.detail)(null, id),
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

  it('C++ 尚未建库时列表为空，查询不会创建文件', async () => {
    expect(await api.list()).toEqual([])
    expect(await api.candidates()).toEqual([])
    expect(await api.detail(17)).toBeNull()
    expect(await fs.readdir(root)).toEqual([])
  })

  it('可按设备编号或曾参与的工程筛选，移出的设备和仿真编号不会出现', async () => {
    createDb()
    expect((await api.list()).map((device) => device.deviceId)).toEqual([17, 65535])
    expect(await api.list({ keyword: '%_a' })).toEqual([
      { deviceId: 65535, addedBy: '操作员', addedAt: 20, lastProject: '巡演' },
    ])
    expect((await api.list({ keyword: ' 17 ' })).map((device) => device.deviceId)).toEqual([17])
    expect(await api.list({ keyword: "_' OR 1=1 --" })).toEqual([])
    expect(await api.detail(65553)).toBeNull()
  })

  it('按 HoistId 读取四组明细，移出后隐藏，重新加入可查历史', async () => {
    const db = createDb()
    const detail = await api.detail(65535)
    expect(detail?.dailyStats).toEqual([{
      day: '2026-10-01', runMs: 1200, actionCount: 2, distanceKm: 0.3,
      weightAvg: 10, weightMax: 20, loadAvg: 30, loadMax: 50, updatedAt: 200,
    }])
    expect(detail?.projects.map((p) => p.projectName)).toEqual(['巡演', '剧场 10%_A'])
    expect(detail?.alarms).toEqual([{
      id: 35, alarmCode: 4, message: '过载', projectName: '巡演', triggeredAt: 300, recoveredAt: 330,
    }])
    expect(detail?.remarks).toEqual([{
      id: 1, alarmId: 35, content: '已更换', createdAt: 332, createdBy: '甲', updatedAt: 333, updatedBy: '乙',
    }])
    expect((await api.detail(17))?.dailyStats).toEqual([])
    db.exec('UPDATE asset_device SET managed = 0 WHERE device_uuid = 65535')
    expect(await api.detail(65535)).toBeNull()
    db.exec('UPDATE asset_device SET managed = 1 WHERE device_uuid = 65535')
    expect((await api.detail(65535))?.remarks[0].content).toBe('已更换')
  })

  it('从采集记录和移出登记中提取候选编号，纳管后立即从候选移除', async () => {
    const db = createDb()
    db.exec(`
      INSERT INTO asset_device_project (device_uuid) VALUES (31),(18),(0),(65536);
      INSERT INTO asset_daily_stat (device_uuid) VALUES (25),(31),(-1),(10.5);
      INSERT INTO asset_alarm (device_uuid) VALUES (23),(25),(NULL);
    `)
    expect(await api.candidates()).toEqual([18, 23, 25, 31])
    expect(await api.detail(31)).toBeNull()
    db.exec('INSERT INTO asset_device VALUES (31, 1, 50, NULL)')
    expect(await api.candidates()).toEqual([18, 23, 25])
  })
})
