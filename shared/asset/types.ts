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
  content: string
  createdAt: number
  createdBy: string | null
  updatedAt: number
  updatedBy: string | null
}

export type AssetDetail = {
  device: AssetDevice
  dailyStats: AssetDailyStat[]
  projects: AssetProject[]
  alarms: AssetAlarm[]
  remarks: AssetRemark[]
}

export type AssetListFilter = { keyword?: string }

export type AssetReadAPI = {
  list(filter?: AssetListFilter): Promise<AssetDevice[]>
  candidates(): Promise<number[]>
  detail(deviceId: number): Promise<AssetDetail | null>
}

export const ASSET_CHANNELS = {
  list: 'asset:list',
  candidates: 'asset:candidates',
  detail: 'asset:detail',
} as const
