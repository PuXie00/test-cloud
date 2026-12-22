import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  CreateProjectParams,
  DeleteProjectParams,
  ExportProjectParams,
  HistoryBackupParams,
  HistoryDiffParams,
  HistoryListParams,
  HistoryRestoreParams,
  ImportProjectParams,
  OpenProjectParams,
  RenameProjectParams,
  SaveAsProjectParams,
  SaveProjectParams,
} from '../../shared/project/types'
import type { ProjectRecoveryAPI } from '../../shared/project/recovery'
import { CONFIG_CHANNELS } from '../../shared/config'
import { ASSET_CHANNELS, type AssetReadAPI } from '../../shared/asset/types'
import {
  UPDATE_CHANNELS,
  type UpdateDownloadProgress,
  type UpdateImportProgress,
} from '../../shared/update/types'
import type { ConfigResult, DeviceConfigCatalog } from '../../shared/config'
import { createCsocketApi } from './csocket-api'
import { createKinematicsApi } from './kinematics-api'
import { createAiBridgeApi } from './ai-bridge-api'
import { createAuthApi } from './auth-api'
import { createHaApi } from './ha-api'
import { createPanelApi } from './panel-api'
import { RECORDING_CHANNELS, type RecordingAPI } from '../../shared/recording'
import { DISPLAY_CHANNELS, type ConsoleDisplaysAPI, type DisplayState } from '../../shared/console-displays'
import type { KeyboardAnchor, SystemKeyboardMode } from '../../shared/system-keyboard'
import './loading'

contextBridge.exposeInMainWorld('consoleDisplays', {
  getState: () => ipcRenderer.invoke(DISPLAY_CHANNELS.state),
  setAssignment: assignment => ipcRenderer.invoke(DISPLAY_CHANNELS.assignment, assignment),
  restore: () => ipcRenderer.invoke(DISPLAY_CHANNELS.restore),
  useSingle: () => ipcRenderer.invoke(DISPLAY_CHANNELS.single),
  identify: () => ipcRenderer.invoke(DISPLAY_CHANNELS.identify),
  onChange: listener => {
    const subscription = (_event: IpcRendererEvent, state: DisplayState) => listener(state)
    ipcRenderer.on(DISPLAY_CHANNELS.changed, subscription)
    return () => ipcRenderer.removeListener(DISPLAY_CHANNELS.changed, subscription)
  },
} satisfies ConsoleDisplaysAPI)

contextBridge.exposeInMainWorld('configAPI', {
  getCatalog: () =>
    ipcRenderer.invoke(CONFIG_CHANNELS.getCatalog) as Promise<ConfigResult<DeviceConfigCatalog>>,
})

contextBridge.exposeInMainWorld('assetAPI', {
  list: (filter) => ipcRenderer.invoke(ASSET_CHANNELS.list, filter),
  candidates: (filter) => ipcRenderer.invoke(ASSET_CHANNELS.candidates, filter),
  detail: (deviceId) => ipcRenderer.invoke(ASSET_CHANNELS.detail, deviceId),
  dailyStats: (deviceId, filter) => ipcRenderer.invoke(ASSET_CHANNELS.dailyStats, deviceId, filter),
  projects: (deviceId, filter) => ipcRenderer.invoke(ASSET_CHANNELS.projects, deviceId, filter),
  alarms: (deviceId, filter) => ipcRenderer.invoke(ASSET_CHANNELS.alarms, deviceId, filter),
  remarks: (deviceId, filter) => ipcRenderer.invoke(ASSET_CHANNELS.remarks, deviceId, filter),
} satisfies AssetReadAPI)

contextBridge.exposeInMainWorld('projectAPI', {
  list: () => ipcRenderer.invoke('project:list'),
  create: (params: CreateProjectParams) => ipcRenderer.invoke('project:create', params),
  open: (params: OpenProjectParams) => ipcRenderer.invoke('project:open', params),
  save: (params: SaveProjectParams) => ipcRenderer.invoke('project:save', params),
  saveAs: (params: SaveAsProjectParams) => ipcRenderer.invoke('project:save-as', params),
  rename: (params: RenameProjectParams) => ipcRenderer.invoke('project:rename', params),
  delete: (params: DeleteProjectParams) => ipcRenderer.invoke('project:delete', params),
  close: () => ipcRenderer.invoke('project:close'),
  listHistory: (params?: HistoryListParams) =>
    ipcRenderer.invoke('project:history:list', params),
  backupHistory: (params: HistoryBackupParams) =>
    ipcRenderer.invoke('project:history:backup', params),
  restoreHistory: (params: HistoryRestoreParams) =>
    ipcRenderer.invoke('project:history:restore', params),
  diffHistory: (params: HistoryDiffParams) =>
    ipcRenderer.invoke('project:history:diff', params),
  export: (params?: ExportProjectParams) => ipcRenderer.invoke('project:export', params),
  import: (params?: ImportProjectParams) => ipcRenderer.invoke('project:import', params),
  recovery: {
    write: (params) => ipcRenderer.invoke('project:recovery:write', params),
    latest: (params) => ipcRenderer.invoke('project:recovery:latest', params),
    discard: (params) => ipcRenderer.invoke('project:recovery:discard', params),
    backup: (params) => ipcRenderer.invoke('project:recovery:backup', params),
    read: (params) => ipcRenderer.invoke('project:recovery:read', params),
    resume: (params) => ipcRenderer.invoke('project:recovery:resume', params),
    restore: (params) => ipcRenderer.invoke('project:recovery:restore', params),
    export: (params) => ipcRenderer.invoke('project:recovery:export', params),
  } satisfies ProjectRecoveryAPI,
  models: {
    list: () => ipcRenderer.invoke('project:models:list'),
    import: (params?: { sourcePath?: string }) =>
      ipcRenderer.invoke('project:models:import', params),
    delete: (params: { modelId: string }) =>
      ipcRenderer.invoke('project:models:delete', params),
    read: (params: { modelId: string; includeAssets?: boolean }) =>
      ipcRenderer.invoke('project:models:read', params),
  },
})

contextBridge.exposeInMainWorld('recordingAPI', {
  saveVideo: (bytes) => ipcRenderer.invoke(RECORDING_CHANNELS.saveVideo, bytes),
  revealVideo: (filePath) => ipcRenderer.invoke(RECORDING_CHANNELS.revealVideo, filePath),
} satisfies RecordingAPI)

contextBridge.exposeInMainWorld('toolAPI', {
  ...(process.platform === 'linux' && {
    setSystemKeyboard: (mode: SystemKeyboardMode, anchor?: KeyboardAnchor) =>
      ipcRenderer.send('tool:system-keyboard', mode, anchor),
  }),
  confirm: (params: unknown) => ipcRenderer.invoke('tool:confirm', params) as Promise<boolean>,
  setCloseGuard: (guarded: boolean) => ipcRenderer.send('tool:close-guard', guarded),
  onCloseRequest: (listener: () => void) => {
    const subscription = () => {
      ipcRenderer.send('tool:close-ack')
      listener()
    }
    ipcRenderer.on('tool:close-request', subscription)
    return () => {
      ipcRenderer.removeListener('tool:close-request', subscription)
    }
  },
  confirmClose: () => ipcRenderer.send('tool:close-confirm'),
})

contextBridge.exposeInMainWorld('updateAPI', {
  status: () => ipcRenderer.invoke(UPDATE_CHANNELS.status),
  pickPackage: () => ipcRenderer.invoke(UPDATE_CHANNELS.pickPackage),
  scanDirectory: () => ipcRenderer.invoke(UPDATE_CHANNELS.scanDirectory),
  importPackage: (params: { filePath: string; expectedVersion?: string }) =>
    ipcRenderer.invoke(UPDATE_CHANNELS.importPackage, params),
  onImportProgress: (listener: (progress: UpdateImportProgress | null) => void) => {
    const subscription = (_event: IpcRendererEvent, progress: UpdateImportProgress | null) =>
      listener(progress)
    ipcRenderer.on(UPDATE_CHANNELS.importProgress, subscription)
    return () => {
      ipcRenderer.removeListener(UPDATE_CHANNELS.importProgress, subscription)
    }
  },
  check: () => ipcRenderer.invoke(UPDATE_CHANNELS.check),
  download: () => ipcRenderer.invoke(UPDATE_CHANNELS.download),
  cancelDownload: () => ipcRenderer.invoke(UPDATE_CHANNELS.cancelDownload),
  install: (params: { version: string }) => ipcRenderer.invoke(UPDATE_CHANNELS.install, params),
  onProgress: (listener: (progress: UpdateDownloadProgress | null) => void) => {
    const subscription = (_event: IpcRendererEvent, progress: UpdateDownloadProgress | null) =>
      listener(progress)
    ipcRenderer.on(UPDATE_CHANNELS.progress, subscription)
    return () => {
      ipcRenderer.removeListener(UPDATE_CHANNELS.progress, subscription)
    }
  },
})

contextBridge.exposeInMainWorld('csocketApi', createCsocketApi())
contextBridge.exposeInMainWorld('kinematicsApi', createKinematicsApi())
contextBridge.exposeInMainWorld('aiBridgeApi', createAiBridgeApi())
contextBridge.exposeInMainWorld('authAPI', createAuthApi())
contextBridge.exposeInMainWorld('haAPI', createHaApi())
contextBridge.exposeInMainWorld('panelApi', createPanelApi())

// 兼容尚未迁移到域 API 的通道（如更新）；新域请用 xxxAPI 门面
contextBridge.exposeInMainWorld('ipcRenderer', {
  invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  send: (channel: string, ...args: unknown[]) => {
    ipcRenderer.send(channel, ...args)
  },
  on: (channel: string, listener: (event: IpcRendererEvent, ...args: unknown[]) => void) => {
    const subscription = (event: IpcRendererEvent, ...args: unknown[]) => {
      listener(event, ...args)
    }
    ipcRenderer.on(channel, subscription)
    return () => {
      ipcRenderer.removeListener(channel, subscription)
    }
  },
  off: (channel: string, ...args: unknown[]) => {
    const listener = args[0] as ((...a: unknown[]) => void) | undefined
    if (listener) {
      ipcRenderer.removeListener(channel, listener as never)
    } else {
      ipcRenderer.removeAllListeners(channel)
    }
  },
})
