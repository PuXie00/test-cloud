/** Project/assets.db 中的 device_uuid 对应电机轮询的 HoistId。 */
export type AssetDevice = {
  deviceId: number
  addedAt: number
  addedBy: string | null
  lastProject: string | null
}

export type AssetDailyStat = {
  day: string
  runMs: number
  actionCount: number
  distanceKm: number
  weightAvg: number | null
  weightMax: number | null
  loadAvg: number | null
  loadMax: number | null
  updatedAt: number
}

export type AssetProject = {
  projectName: string
  motorId: number | null
  firstSeenAt: number
  lastSeenAt: number
}

export type AssetAlarm = {
  id: number
  alarmCode: number
  message: string | null
  projectName: string
  triggeredAt: number
  recoveredAt: number | null
}

export type AssetRemark = {
  id: number
  alarmId: number | null
  alarm: Pick<AssetAlarm, 'id' | 'alarmCode' | 'triggeredAt'> | null
  content: string
  createdAt: number
  createdBy: string | null
  updatedAt: number
  updatedBy: string | null
}

export const ASSET_PAGE_SIZE = 50
export type AssetPageRequest = { page?: number }
export type AssetPage<T> = { rows: T[]; total: number; page: number }
export type AssetListFilter = AssetPageRequest & { keyword?: string; focusDeviceId?: number }
export type AssetDateFilter = AssetPageRequest & { from?: string; to?: string }
export type AssetAlarmFilter = AssetPageRequest & { state?: 'active' | 'recovered' }
export type AssetDailyPage = AssetPage<AssetDailyStat> & {
  totals: { runMs: number; actions: number; distance: number }
}

export type AssetReadAPI = {
  list(filter?: AssetListFilter): Promise<AssetPage<AssetDevice>>
  candidates(filter?: AssetPageRequest): Promise<AssetPage<number>>
  detail(deviceId: number): Promise<AssetDevice | null>
  dailyStats(deviceId: number, filter?: AssetDateFilter): Promise<AssetDailyPage>
  projects(deviceId: number, filter?: AssetPageRequest): Promise<AssetPage<AssetProject>>
  alarms(deviceId: number, filter?: AssetAlarmFilter): Promise<AssetPage<AssetAlarm>>
  remarks(deviceId: number, filter?: AssetPageRequest): Promise<AssetPage<AssetRemark>>
}

export const ASSET_CHANNELS = {
  list: 'asset:list',
  candidates: 'asset:candidates',
  detail: 'asset:detail',
  dailyStats: 'asset:daily-stats',
  projects: 'asset:projects',
  alarms: 'asset:alarms',
  remarks: 'asset:remarks',
} as const
