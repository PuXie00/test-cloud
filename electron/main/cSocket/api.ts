import type { ActionDataSaveItem } from '../../../shared/csocket/action-data-save'
import { assetWriteRequest, type AssetWriteCommand } from '../../../shared/asset/commands'
import {
  toActionSyncPrepareHead,
  toActionSyncPrepareParams,
  toReadyPrepareItem,
  type ActionGoItem,
} from '../../../shared/csocket/action-sync-prepare'
import { toSyncMovePrepareItems, type SyncMovePrepareSource } from '../../../shared/csocket/sync-move-start-plan'
import type { MoveDirection } from '../../../shared/csocket/move-direction'
import type {
  CsocketConfigureContext,
  CsocketConnectionState,
  CsocketMessageEvent,
  CsocketParseErrorEvent,
  CsocketResult,
  CppAckResult,
  CsocketSendOpts,
  CppEnvelope,
} from '../../../shared/csocket/types'
import { isCppAckOk } from '../../../shared/csocket/ack'
import { isSignalRuleSet, readSignalTrigger, readTimecode } from '../../../shared/external-signals'
import {
  PlcMasterStatusStore,
  shouldClearPlcMasterStatus,
  type PlcMasterStatus,
} from '../../../shared/csocket/plc-master-status'
import { AxisInfoStore, axisMotionDownloadBlock, type AxisInfo } from '../../../shared/csocket/axis-info'
import { ModelInfoStore, type ModelInfo } from '../../../shared/csocket/model-info'
import type { DeviceOwner } from '../../../shared/csocket/device-owners'
import { AXIS_DETAIL_ACK_TIMEOUT_MS, AXIS_DETAIL_ADDRESS, AXIS_DETAIL_QUERY, readAxisDiagnosticRows, selectedAxisIds, type AxisDetailFrame } from '../../../shared/csocket/axis-detail'
import { AxisDetailBaseSubscriptions } from './axis-detail-base-subscriptions'
import {
  isLicenseNoReply,
  LICENSE_TIMEOUTS,
  LicenseStore,
  type LicenseAck,
  type LicenseActivateItem,
} from '../../../shared/csocket/license'
import type { CppSocketClient } from './client'
import { motionAccessError, rendererStopGeneration } from '../panel/motion-access'
import type { PanelStatus } from '../../../shared/panel/types'
import { app, BrowserWindow, ipcMain } from 'electron'
import { CSOCKET_CHANNELS } from '../../../shared/csocket/channels'
import {
  LOG_RESULT,
  normalizeLogPush,
  type LogAlarmReviewParams,
  type LogQueryParams,
  type LogRecord,
  type LogWriteParams,
} from '../../../shared/csocket/operation-log'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type BetterSqlite3 from 'better-sqlite3'
import { getProjectDir } from '../project/paths'
import { getCurrentProjectId, getCurrentProjectName } from '../project/service'
import {
  LOG_DB_FILE,
  queryLogs,
  readFilterOptions,
  reviewAlarm,
  type SqlDatabase,
} from './operation-log-db'
import { mockLogWrite } from './operation-log-mock'
import { toCppRelativeProjectPath } from './project-path'
import type { HaForwardEnvelope } from '../../../shared/ha/protocol'

type SendData = CppAckResult

/** 主备热备接进指令收发（electron/main/ha）；没开热备时不拦、不同步 */
export type CsocketHaHooks = {
  /** 发出前：拦下，或者带「不写 PLC」标志；params 用来认出点动松开（方向为 0 的点动） */
  gate: (optCmd: string, params: unknown[]) => { block: string } | { noPlc: boolean }
  /** 本机的指令发出（sent）、执行成功（acked）；带标志的不会调 */
  sent: (envelope: HaForwardEnvelope, stage: 'sent' | 'acked') => void
  /** C++ 推来的 HA|info、HA|haRecv */
  push: (optCmd: string, result: CppAckResult | undefined) => void
  /** 本机 C++ 的连接状态 */
  connection: (state: CsocketConnectionState['state']) => void
  /** Info|act：另一台的动作不交给本机界面；全被滤掉返回 null */
  filterActionReport?: (result: CppAckResult | undefined) => CppAckResult | undefined | null
}

/** 只读打开当前工程的日志库查一次；库文件还不存在（C++ 还没写过日志）时返回 missing */
const readLogDb = async (read: (db: SqlDatabase) => SendData, missing: SendData): Promise<SendData> => {
  const projectName = getCurrentProjectName()
  if (!projectName) return { success: false, message: '没有打开工程' }
  const file = path.join(getProjectDir(projectName), LOG_DB_FILE)
  if (!existsSync(file)) return missing
  let db: BetterSqlite3.Database | undefined
  try {
    const { default: Database } = await import('better-sqlite3')
    db = new Database(file, { readonly: true, fileMustExist: true, timeout: 2000 })
    return read(db as unknown as SqlDatabase)
  } catch (err) {
    return { success: false, message: `读取日志失败：${err instanceof Error ? err.message : String(err)}` }
  } finally {
    db?.close()
  }
}

const toNullResult = (r: CsocketResult<void>): CsocketResult<null> =>
  r.ok ? { ok: true, data: null } : r

const ackFailed = (r: SendData): SendData => ({
  success: false,
  code: String(r.code ?? 'ACK_FAILED'),
  message: r.message ?? 'C++ ACK reported failure',
  data: r.data,
})

/** actionDataSave 存好了：应答成功，且 PLC 没报错误（data[0].errorCount 为 0 或没有） */
const actionDataSaved = (r: SendData): boolean => {
  if (!isCppAckOk(r)) return false
  const first: unknown = Array.isArray(r.data) ? r.data[0] : undefined
  const errorCount =
    typeof first === 'object' && first !== null ? (first as { errorCount?: unknown }).errorCount : undefined
  return !(typeof errorCount === 'number' && errorCount > 0)
}

// const toCppRelativeProjectPath = (projectPath: string): string => {
//   const normalized = projectPath.trim().replace(/\//g, '\\').replace(/\\+$/, '')
//   const match = normalized.match(/(?:^|\\)Project\\([^\\]+)$/i)
//   if (match?.[1]) return `..\\Project\\${match[1]}`
//   const name = normalized.split('\\').filter(Boolean).pop() ?? ''
//   return `..\\Project\\${name}`
// }

type ModelParamCount = {
  modelType: number
  modelRunDirection: number
  pulleyDistance: number
  safetyRadius?: number
  initialTiltDirection?: number
  hangingPointCount: number
  hangingPointArray: number[][]
  axisIdList: number[]
  hMaxStroke: number
  hMinStroke: number
  hDefaultVelocity: number
  hDefaultAcceleration: number
  hDefaultDeceleration: number
  hMaxAcceleration: number
  hMaxDeceleration: number
  hAbnormalDeceleration: number
  pMaxStroke?: number
  pMinStroke?: number
  pDefaultVelocity?: number
  pDefaultAcceleration?: number
  pDefaultDeceleration?: number
  pMaxAcceleration?: number
  pMaxDeceleration?: number
  pAbnormalDeceleration?: number
  pDefaultMaxVelocity?: number
  yMaxStroke?: number
  yMinStroke?: number
  yDefaultVelocity?: number
  yDefaultAcceleration?: number
  yDefaultDeceleration?: number
  yMaxAcceleration?: number
  yMaxDeceleration?: number
  yAbnormalDeceleration?: number
  yDefaultMaxVelocity?: number
  // 多级升降：中间分段点数量、位置列表（mm，严格递增，不含行程端点）、过分段点速度保留比例（%）
  nSections?: number
  adjustDistanceList?: number[]
  decelerationRatio?: number
}

const broadcast = (channel: string, payload: unknown) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    const contents = win.webContents
    if (contents.isDestroyed() || contents.isCrashed()) continue
    contents.send(channel, payload)
  }
}

const EMPTY_POLLING_ACK: CppAckResult = { success: true, data: [] }

/** 设备状态旁路订阅（本地 AI 服务用）；只在数据变化时调用 */
export type CsocketStatusSink = {
  connection: (state: CsocketConnectionState['state']) => void
  plcs: (snapshot: PlcMasterStatus[]) => void
  models: (items: ModelInfo[]) => void
  axes: (items: AxisInfo[]) => void
  actions: (result: unknown) => void
  clear: (kind: 'objects' | 'motors') => void
}

export class CsocketApiService {
  private ctx: CsocketConfigureContext = {}
  private wired = false
  private readonly plcMasterStatus = new PlcMasterStatusStore()
  /** 模型、电机 id → 所在主控，由界面按当前工程给 */
  private owners: ReadonlyMap<number, number> = new Map()
  private readonly broadcast: (channel: string, payload: unknown) => void = broadcast
  private statusSink: CsocketStatusSink | null = null
  private readonly axisDetailBase = new AxisDetailBaseSubscriptions()
  private readonly modelInfo = new ModelInfoStore(() => {
    this.broadcast(CSOCKET_CHANNELS.readModelInfoPolling, EMPTY_POLLING_ACK)
    this.statusSink?.clear('objects')
  })
  private readonly axisInfo = new AxisInfoStore(() => {
    this.axisDetailBase.clearSamples()
    this.broadcast(CSOCKET_CHANNELS.readAxisInfoPolling, EMPTY_POLLING_ACK)
    this.statusSink?.clear('motors')
  })
  // 软件授权：未打包时允许跳过；连接断开不清（放行只进不退）
  private readonly license = new LicenseStore(!app.isPackaged)
  private licenseChecking: Promise<LicenseAck> | null = null
  private licenseVerifying: Promise<LicenseAck> | null = null
  private licenseBackgroundVerified = false
  private haHooks: CsocketHaHooks | null = null
  private panelStatus: () => PanelStatus['state'] = () =>
    process.env.IS_HARDWARE === 'true' ? 'offline' : 'disabled'
  private motionFence = () => ({ blocked: false, generation: 0 })
  private stopGeneration = () => 0
  private interruptPanelJog?: (ids?: number[]) => void


  constructor(
    private readonly client: CppSocketClient,
  ) {}

  private broadcastMasterStatus(data: PlcMasterStatus[]): void {
    console.log('broadcastMasterStatus', JSON.stringify(data));
    this.broadcast(CSOCKET_CHANNELS.readMasterStatusPolling, {
      success: true,
      data,
    })
    this.statusSink?.plcs(data)
  }

  private clearPlcMasterStatus(): void {
    this.plcMasterStatus.clear()
    this.broadcastMasterStatus([])
  }

  private clearAxisModelInfo(): void {
    this.modelInfo.clear()
    this.axisInfo.clear()
    this.statusSink?.clear('objects')
    this.statusSink?.clear('motors')
  }

  /** 设备在断开的主控上。不知道归属的不算 */
  private readonly isOnDisconnectedPlc = (deviceId: number): boolean => {
    const plcId = this.owners.get(deviceId)
    return plcId !== undefined && this.plcMasterStatus.isDisconnected(plcId)
  }

  /** 其它主控还在上报，全场的超时不会触发，断开的那台要单独作废 */
  private forgetDisconnected(): void {
    this.modelInfo.forget(this.isOnDisconnectedPlc)
    this.axisInfo.forget(this.isOnDisconnectedPlc)
  }

  /** 去掉断开的主控的读数：C++ 可能还带着断开前的旧值。整帧都是它的就没有可用的，返回 null */
  private fromConnected(msg: CppAckResult | undefined): CppAckResult | undefined | null {
    if (!isCppAckOk(msg) || !Array.isArray(msg.data) || !msg.data.length) return msg
    const data = msg.data.filter((item: unknown) =>
      !this.isOnDisconnectedPlc((item as { deviceId?: number } | null)?.deviceId ?? 0))
    if (data.length === msg.data.length) return msg
    return data.length ? { ...msg, data } : null
  }

  setDeviceOwners(owners: readonly DeviceOwner[]): void {
    this.owners = new Map(owners)
    this.forgetDisconnected()
  }

  setHaHooks(hooks: CsocketHaHooks | null): void {
    this.haHooks = hooks
  }

  setPanelStatusSource(getState: () => PanelStatus['state'], getFence?: () => { blocked: boolean; generation: number },
    getStopGeneration?: () => number, interruptPanelJog?: (ids?: number[]) => void): void {
    this.panelStatus = getState
    if (getFence) this.motionFence = getFence
    if (getStopGeneration) this.stopGeneration = getStopGeneration
    this.interruptPanelJog = interruptPanelJog
  }

  setStatusSink(sink: CsocketStatusSink): void {
    this.statusSink = sink
    sink.connection(this.client.getStatus().state)
    sink.plcs(this.plcMasterStatus.snapshot())
  }

  getMasterStatusSnapshot(): CppAckResult {
    return { success: true, data: this.plcMasterStatus.snapshot() }
  }

  /** Info|model 只在数值变化时广播；界面挂载时用它补齐当前值 */
  getModelInfoSnapshot(): CppAckResult {
    return { success: true, data: this.modelInfo.snapshot() }
  }

  /** Info|axis 只在数值变化时广播；界面挂载时用它补齐当前值 */
  getAxisInfoSnapshot(): CppAckResult {
    return { success: true, data: this.axisInfo.snapshot() }
  }

  setAxisDetailSelection(owner: number, ids: number[], deliver: (frame: AxisDetailFrame) => void): void {
    this.axisDetailBase.setSelection(owner, selectedAxisIds(ids), deliver)
  }

  /** 授权状态只在变化时广播；渲染进程挂载 / 刷新后用它补齐 */
  getLicenseSnapshot(): LicenseAck {
    return { success: true, data: [this.license.snapshot()] }
  }

  /** 订阅 client 下行并按语义通道广播（只调用一次） */
  wireClientEvents(): void {
    if (this.wired) return
    this.wired = true
    let connected = this.getSignalConnected()
    this.axisDetailBase.setConnected(connected)

    this.client.onMessage((payload) => {
	//console.log('payload', JSON.stringify(payload));
      if (!payload || typeof payload !== 'object') return
      if (
        'type' in payload &&
        (payload as CsocketParseErrorEvent).type === 'parseError'
      ) {
        return
      }
     
      const envelope = payload as CppEnvelope
      const msg = envelope.result
      const optCmd = envelope.OptCmd
      if (!optCmd) return
      if (optCmd === 'Info|timecode') {
        this.broadcast(CSOCKET_CHANNELS.timecode, readTimecode(msg))
        return
      }
      if (optCmd === 'Info|signalTrigger') {
        const trigger = readSignalTrigger(envelope)
        if (trigger) this.broadcast(CSOCKET_CHANNELS.signalTrigger, trigger)
        return
      }
      if (optCmd === 'HA|info' || optCmd === 'HA|recv' || optCmd === 'HA|haRecv') {
        this.haHooks?.push(optCmd, msg)
        return
      }
      if (optCmd === 'Info|plc') {
        // console.log('Info|plc', JSON.stringify(msg));
        const next = this.plcMasterStatus.ingestPlc(msg)
        if (next) {
          this.forgetDisconnected()
          this.broadcastMasterStatus(next)
        }
      }
      if (optCmd === 'INfO|tcpConn') {
        console.log('INFO|tcpConn', JSON.stringify(msg));
        const next = this.plcMasterStatus.ingestTcpConn(msg)
        if (next) {
          this.forgetDisconnected()
          this.broadcastMasterStatus(next)
        }
      }
      if (optCmd === 'Info|model') {
        // console.log('Info|model', JSON.stringify(msg));
        const frame = this.fromConnected(msg)
        if (frame === null) return
        const models = this.modelInfo.ingest(frame)
        if (models) {
          // console.log('Info|model ingest>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>');
          this.broadcast(CSOCKET_CHANNELS.readModelInfoPolling, frame)
          this.statusSink?.models(models)
        }
      }
      if (optCmd === 'Info|axis') {
        if (Number(envelope.addr) === Number(AXIS_DETAIL_ADDRESS)) return
          // console.log('Info|axis', JSON.stringify(msg));
        const frame = this.fromConnected(msg)
        if (frame === null) return
        this.axisDetailBase.ingest(frame)
        const axes = this.axisInfo.ingest(frame)
        if (axes) {
          this.broadcast(CSOCKET_CHANNELS.readAxisInfoPolling, frame)
          this.statusSink?.axes(axes)
        }
      }

      
      if (optCmd === 'CONFIG|Pro|verify') {
        this.broadcast(CSOCKET_CHANNELS.verifyProject, msg as CppAckResult<{
          deviceId: number, // plc id
          version: number, // plc version
          proVerify: number, // 工程验证结果 0： 成功 1： 失败
        }>)
        console.log('CONFIG|Pro|verify', JSON.stringify(msg));
      }
      if (optCmd === 'Info|clockSync') {
        this.broadcast(CSOCKET_CHANNELS.clockSync, msg as CppAckResult<{
          timestamp: number,
        }>)
      }
      if (optCmd === 'Info|act') {
        // 主备热备：另一台准备、启动的动作不当成本机的（C++ 推不推都不影响）
        // console.log('Info|act', JSON.stringify(msg));
        let report: CppAckResult | undefined | null = msg
        try {
          report = this.haHooks?.filterActionReport ? this.haHooks.filterActionReport(msg) : msg
        } catch (err) {
          console.error('hot standby action filter error', err)
        }
        if (report === null) return
        this.broadcast(CSOCKET_CHANNELS.readActionRun, report as CppAckResult<{
          actionId: number, // 动作ID
          state: number, // 1 准备，2 运行到轨迹帧（回轨迹中），4 运行中
          loopCount: number, // 当前第几次循环
          loopCountSet: number, // 设定循环次数
          runTime: number, // 轨迹运行的当前帧
        }>)
        this.statusSink?.actions(report)
      }
      // C++ 新写入的日志（操作 / 报警 / 系统）。推送是表列名，先转成 LogRecord
      if (optCmd === 'Info|log' && msg) {
        const records = normalizeLogPush(msg.data)
        if (records.length > 0) {
          this.broadcast(CSOCKET_CHANNELS.logPush, { ...msg, data: records })
        }
      }
      // 授权回复超时后才到（不再配对），补进状态（比如激活其实成功了）
      if (optCmd.startsWith('Auth|')) {
        this.ingestLicense(msg)
      }
    })

    this.client.onStatus((status) => {
      const next = status.state === 'connected'
      if (connected !== next) {
        connected = next
        if (!connected) this.broadcast(CSOCKET_CHANNELS.timecode, null)
        this.broadcast(CSOCKET_CHANNELS.signalConnection, connected)
      }
      if (!connected) this.interruptPanelJog?.()
      this.axisDetailBase.setConnected(connected)
      this.statusSink?.connection(status.state)
      this.haHooks?.connection(status.state)
      if (shouldClearPlcMasterStatus(status.state)) {
        this.clearPlcMasterStatus()
        this.clearAxisModelInfo()
      }
    })
  }

  configure(next: CsocketConfigureContext): CsocketResult<null> {
    this.ctx = { ...this.ctx, ...next }
    return { ok: true, data: null }
  }
  // 连接websocket
  connect(url: string): Promise<CsocketResult<null>> {
    return this.client.connect(url).then(toNullResult)
  }
  // 断开websocket
  disconnect(): Promise<CsocketResult<null>> {
    return this.client.disconnect().then(toNullResult)
  }

  // 获取websocket状态
  getStatus(): CsocketConnectionState {
    return this.client.getStatus()
  }

  getSignalConnected(): boolean {
    return this.client.getStatus().state === 'connected'
  }

  /** 判定条件和按键板输入只交本机运行时，不参与热备指令转发。 */
  async setSignalRules(set: unknown): Promise<CppAckResult<{ ruleSetId: string }>> {
    if (!isSignalRuleSet(set)) {
      return { success: false, code: 'INVALID_RULE_SET', message: '外部信号规则无效' }
    }
    const sent = await this.client.send({
      OptCmd: 'Signal|setRules', addr: '', params: [set], projectId: getCurrentProjectId() ?? this.ctx.projectId,
    }, { waitAck: true })
    if (!sent.ok) return { success: false, code: sent.code, message: sent.message }
    const { success, code, message, data } = sent.data
    if (!success) return { success, code, message }
    const item = data?.[0]
    if (data?.length !== 1 || !item || typeof item !== 'object' || !('ruleSetId' in item) || item.ruleSetId !== set.ruleSetId) {
      return { success: false, code: 'INVALID_RULE_ACK', message: '控制服务未确认当前规则批次' }
    }
    return { success, code, message, data: [{ ruleSetId: set.ruleSetId }] }
  }

  /** 硬件服务专用，不暴露渲染端 IPC。每帧直接写同一条连接，断线不排队补发。 */
  sendPanelDmx(packet: Uint8Array | null): void {
    if (!this.getSignalConnected() || (packet !== null && packet.length !== 513)) return
    const params = packet ? [{ startCode: packet[0], channels: Array.from(packet.subarray(1)) }] : []
    void this.client.send({ OptCmd: 'Signal|dmx512', addr: '', params }, { waitAck: false })
  }

  // 热备的钩子出错不能耽误指令：拦不拦按没开热备处理，同步失败只记日志
  private haGate(id: string, params: unknown[]): { block: string } | { noPlc: boolean } {
    if (!this.haHooks) return { noPlc: false }
    try {
      return this.haHooks.gate(id, params)
    } catch (err) {
      console.error('hot standby gate error', err)
      return { noPlc: false }
    }
  }

  private haSent(envelope: HaForwardEnvelope, stage: 'sent' | 'acked'): void {
    try {
      this.haHooks?.sent(envelope, stage)
    } catch (err) {
      console.error('hot standby sync error', err)
    }
  }

  // 发送消息
  private sendBuilt(
    id: string,
    addr: string,
    params: unknown[],
    opts?: CsocketSendOpts,
  ): Promise<SendData> {
    // 主控或屏幕主动停止后，仍按住的实体键不能继续发调速指令。
    if (id === 'Opera|stop' || id === 'Opera|eStop') {
      const ids = params.map(item => (item as { deviceId?: number })?.deviceId)
        .filter((value): value is number => typeof value === 'number')
      this.interruptPanelJog?.(ids.length ? ids : undefined)
    }
    const fence = this.motionFence()
    const observed = rendererStopGeneration.getStore()
    const stale = observed !== undefined && observed !== this.stopGeneration()
    const denied = motionAccessError(this.panelStatus(), this.license.snapshot(), id, params, opts?.paramHeard, fence.blocked, stale)
    if (denied) return Promise.resolve({ success: false, code: 'MOTION_NOT_AUTHORIZED', message: denied })
    // 主备热备：备机的配置带「不写 PLC」标志；备机不能做的（整台 PLC、没核对完时的设备操作）直接拦下
    const gate = this.haGate(id, params)
    if ('block' in gate) {
      console.warn('sendBuilt blocked by hot standby', id, gate.block)
      return Promise.resolve({ success: false, code: 'HA_BLOCKED', message: gate.block })
    }
    const projectIdEnabled = opts?.projectId ?? true
    const userNameEnabled = opts?.userName ?? true
    const paramHeard =
      opts?.paramHeard && opts.paramHeard.length > 0 ? opts.paramHeard : undefined
    const userName = userNameEnabled ? this.ctx.userName : undefined
    console.log('sendBuilt', id, JSON.stringify(params))
    const sending = this.client.send(
      {
        OptCmd: id,
        addr,
        params,
        ...(paramHeard ? { paramHeard } : {}),
        projectId: projectIdEnabled ? this.ctx.projectId : undefined,
        userName,
        ...(gate.noPlc ? { noPlc: true } : {}),
      },
      opts,
    )
    // 写完同步给另一台：停止类发出就同步，其它执行成功后同步；带标志的（备机的配置）走工程同步
    const forward: HaForwardEnvelope | null =
      this.haHooks && !gate.noPlc
        ? { OptCmd: id, addr, params, ...(paramHeard ? { paramHeard } : {}), ...(userName ? { userName } : {}) }
        : null
    if (forward) this.haSent(forward, 'sent')
    return new Promise<SendData>((resolve) => {
      sending.then((result) => {
        if(result.ok && result.data) {
          if (forward && isCppAckOk(result.data)) this.haSent(forward, 'acked')
          resolve(result.data)
        } else {
          resolve({ success: false,code: 'SEND_FAILED',message: 'SEND_FAILED' })
        }
      }).catch((err) => {
        console.error('sendBuilt error', err)
        resolve({ success: false,code: 'SEND_FAILED',message: 'SEND_FAILED' })
      })
    })
  }

  /*
  * 主备热备：机间链路由 C++ 搭，C++ 只原样转发（docs/cpp-hot-standby-api.md 7.3）
  */
  // 开启热备：主机在本机 IP 上监听；备机用本机 IP 去连主机
  haStart(params: { role: 'primary'; ip: string } | { role: 'standby'; ip: string; primaryIp: string }) {
    return this.sendBuilt('HA|start', '', [params], { projectId: false, userName: false })
  }
  // 关闭热备
  haStop() {
    return this.sendBuilt('HA|stop', '', [], { projectId: false, userName: false })
  }
  /** 发一条消息给另一台：不等应答，C++ 原样转发；返回是否交给了本机 C++ */
  async haSend(to: string[], payload: unknown): Promise<boolean> {
    const result = await this.client.send(
      { OptCmd: 'HA|send', addr: '', params: [{ to, payload }] },
      { waitAck: false },
    )
    return result.ok
  }
  /** 另一台同步来的指令：带「不写 PLC」标志交给本机 C++，只更新内存，不再同步出去 */
  async sendForwarded(envelope: HaForwardEnvelope): Promise<SendData> {
    const result = await this.client.send({
      OptCmd: envelope.OptCmd,
      addr: envelope.addr,
      params: envelope.params,
      ...(envelope.paramHeard && envelope.paramHeard.length > 0 ? { paramHeard: envelope.paramHeard } : {}),
      projectId: this.ctx.projectId,
      userName: envelope.userName,
      noPlc: true,
    })
    if (result.ok && result.data) return result.data
    return {
      success: false,
      code: result.ok ? 'SEND_FAILED' : result.code,
      message: result.ok ? 'SEND_FAILED' : result.message,
    }
  }

  /*
  * 额外，设备描述外的功能
  */
  // 打开项目：C++ 只收相对工程目录，如 .\Project\hi
  openProject(items: {
    projectPath: string
  }[], opts?: CsocketSendOpts) {
    this.axisDetailBase.resetProject()
    this.clearPlcMasterStatus()
    this.clearAxisModelInfo()
    const mapped = items.map((item) => ({
      projectPath: toCppRelativeProjectPath(item.projectPath),
    }))
    return this.sendBuilt('CONFIG|Pro|open', '', mapped, { timeoutMs: 10000, ...opts })
  }
  // 手动添加plc
  addDevicePlc(items: {
    deviceId: number,
    ip: string,
    port: number
  }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('CONFIG|DEV|addPlc', '', items, opts)
  }
  // 手动删除plc
  deleteDevicePlc(items: {
    deviceId: number
  }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('CONFIG|DEV|deletePlc', '', items, opts)
  }
  // 封装新增默认带默认值
  async addModelWithDefaultValues(
    items: {
      deviceId: number
      deviceType: number
      paramCount: ModelParamCount
    }[],
    opts?: CsocketSendOpts,
  ): Promise<SendData> {
    const addModelResult = await this.addModelPlc(
      items.map(({ deviceId, deviceType }) => ({ deviceId, deviceType })),
      opts,
    )
    if (!isCppAckOk(addModelResult)) return ackFailed(addModelResult)

    const configureResult = await this.configureModelParamModel(
      items.map(({ deviceId, paramCount }) => ({ deviceId, paramCount })),
      opts,
    )
    return isCppAckOk(configureResult)
      ? configureResult
      : ackFailed(configureResult)
  }
  // 封装修改物体类型：删旧 → 增新 → 配参（失败不回滚）
  async modifyModelType(items: {
    deviceId: number,
    oldDeviceType: number,
    deviceType: number
    paramCount: ModelParamCount
  }[], opts?: CsocketSendOpts): Promise<SendData>{
    console.log('modifyModelType', items)
    const deleteModelResult = await this.deleteModelPlc(
      items.map(({ deviceId, oldDeviceType }) => ({ deviceId, deviceType: oldDeviceType })),
      opts,
    )
    if (!isCppAckOk(deleteModelResult)) return ackFailed(deleteModelResult)
    const addModelResult = await this.addModelPlc(
      items.map(({ deviceId, deviceType }) => ({ deviceId, deviceType })),
      opts,
    )
    if (!isCppAckOk(addModelResult)) return ackFailed(addModelResult)

    const configureResult = await this.configureModelParamModel(
      items.map(({ deviceId, paramCount }) => ({ deviceId, paramCount })),
      opts,
    )
    return isCppAckOk(configureResult)
      ? configureResult
      : ackFailed(configureResult)
  }
  // 扫描全部主控
  async scanAllMaster(items?: unknown[], opts?: CsocketSendOpts) {
    const result = await this.sendBuilt('Info|scan', '0x104E', items ?? [], opts)
    if (Number(result.code) === LOG_RESULT.timeout) return { ...result, success: false }
    if (result.data) {
      const data = result.data?.map((item: any) => {
        return {
          ip: item.ip as string,
          plcModel: item.plcModel as number,
          axis: [...item.axisC.map((axis: any,index: number) => ({ busNo: 0, slaveNo: index, gourdNo: axis.gourdNo })), ...item.axisD.map((axis: any,index: number) => ({ busNo: 1, slaveNo: index + item.axisC.length, gourdNo: axis.gourdNo }))],
        }
      })
      result.data = data
      result.success = true
      return result
    }
    return {success: false,code: 'SCAN_FAILED',message: 'SCAN_FAILED'}
    // return {success: false,data:[{ ip: '192.168.1.30', plcModel: 4, axis: [{ busNo: 0, slaveNo: 0, gourdNo: 253 },{ busNo: 0, slaveNo: 1, gourdNo: 253 },{ busNo: 1, slaveNo: 2, gourdNo: 253 },{ busNo: 1, slaveNo: 3, gourdNo: 253 }] }]}
  }
  // plc下载工程：要下载的主控里有轴在运动就不下发（按 Info|axis 缓存判断）
  downloadPlcProject(items: { deviceId: number }[], opts?: CsocketSendOpts): Promise<SendData> {
    const targets = new Set(items.map((item) => item.deviceId))
    // 别的主控照常在跑，不影响。不知道归属的轴也算：可能是要下载的主控里原来那个工程的
    const blocked = axisMotionDownloadBlock(this.axisInfo.snapshot().filter(({ deviceId }) => {
      const plcId = this.owners.get(deviceId)
      return plcId === undefined || targets.has(plcId)
    }))
    if (blocked) {
      return Promise.resolve({ success: false, code: 'AXIS_MOVING', message: blocked })
    }
    return this.sendBuilt('CONFIG|Pro|download', '', items, opts)
  }

  // 动作准备Ready
  // 强制轨迹：先 actionDataSave（0x1016），存好了再发 1006 准备（就近算法的准备时间、各设备 V/A，速度按准备时的推子）；
  // 存失败或 PLC 报了错误就不发 1006。非强制照旧走 syncMovePrepare。
  actionReady(items: ActionDataSaveItem[], opts?: CsocketSendOpts): Promise<SendData[]> {
    const generation = this.motionFence().generation
    const isTMaped: ActionDataSaveItem[] = []
    const isNotTMaped: SyncMovePrepareSource[] = []
    items.forEach(item => {
      if (item.trajectoryMode) {
        isTMaped.push(item)
      } else {
      isNotTMaped.push({
        actionId: item.actionId,
        safeGroup: item.safeGroup,
        modelList: item.modelList,
        IOBlockList: item.IOBlockList,
        ...(item.startPlan ? { startPlan: item.startPlan } : {}),
        })
      }
    })
    const result: Promise<SendData[]>[] = []
    if(isTMaped.length > 0) {
      result.push((async () => {
        const saved = await this.actionDataSavePlc(isTMaped, opts)
        if (!actionDataSaved(saved)) return [saved]
        if (generation !== this.motionFence().generation) {
          return [saved, { success: false, code: 'MOTION_NOT_AUTHORIZED', message: '准备已中断，请重新准备' }]
        }
        const prepareItems = isTMaped.map(toReadyPrepareItem)
        const prepared = await this.sendBuilt(
          'Opera|actionSyncPrepare',
          '0x1006',
          prepareItems.flatMap(toActionSyncPrepareParams),
          { ...opts, paramHeard: prepareItems.map(toActionSyncPrepareHead) },
        )
        return [saved, isCppAckOk(prepared) ? prepared : ackFailed(prepared)]
      })())
    }
    if(isNotTMaped.length > 0) {
      result.push(this.syncMovePrepare(isNotTMaped, opts).then((ack) => [ack]))
    }
    return Promise.all(result).then((acks) => acks.flat())
  }
  // 动作执行 Go
  // 强制轨迹：只发 1007 启动（1006 准备已在 actionReady 里发过，速度用准备时的）；非强制照旧 syncMovebegin
  actionGo(items: ActionGoItem[], opts?: CsocketSendOpts) {
    const isTMapedHeadRelease: {
      actionId: number,
      startFlag: number,
      startTimestamp: number,
      deviceCount: number,
    }[] = []
    const isTMaped:{
      deviceId: number,
    }[] = []
    const isNotTMaped:  {
      actionId: number;
      startFlag: number;
      loopCount: number;
    }[] = []
    items.forEach(item => {
      if(item.trajectoryMode) {
        isTMapedHeadRelease.push({
          actionId: item.actionId,
          startFlag: 2,
          startTimestamp: Date.now() + 100,
          deviceCount: item.deviceId.length,
        })
        item.deviceId.forEach(deviceId => {
          isTMaped.push({
            deviceId: deviceId,
          })
        })
      } else {
        isNotTMaped.push({
          actionId: item.actionId,
          startFlag: 1,
          loopCount: item.loopCount,
        })
      }
    })
    const result: Promise<SendData>[] = []
    if(isTMaped.length > 0) {
      const releaseOpts = {
        ...opts,
        paramHeard: isTMapedHeadRelease,
      }
      result.push((async () => {
        const released = await this.sendBuilt('Opera|actionSyncRelease', '0x1007', isTMaped, releaseOpts)
        return isCppAckOk(released) ? released : ackFailed(released)
      })())
    }
    if(isNotTMaped.length > 0) {
      result.push(this.syncMovebegin(isNotTMaped, opts))
    }
    return Promise.all(result)
  }
  // 取消准备
  actionCancelPrepare(items:{
    actionId: number;
    trajectoryMode: boolean;
    deviceId: number[];
}[], opts?: CsocketSendOpts) {
    const isTMapedHeadRelease: {
      actionId: number,
      startFlag: number,
      startTimestamp: number,
      deviceCount: number,
    }[] = [] 
    const isTMaped:{
      deviceId: number,
    }[] = []
    const isNotTMaped:  {
      actionId: number;
      startFlag: number;
      loopCount: number;
    }[] = []
    items.forEach(item => {
      if(item.trajectoryMode) {
        isTMapedHeadRelease.push({
          actionId: item.actionId,
          startFlag: 0,
          startTimestamp: Date.now(),
          deviceCount: item.deviceId.length,
        })
        item.deviceId.forEach(deviceId => {
          isTMaped.push({
            deviceId: deviceId,
          })
        })
      } else {
        isNotTMaped.push({
          actionId: item.actionId,
          startFlag: 0,
          loopCount: 1,
        })
      }
    })
    const result: Promise<SendData>[] = []
    if(isTMaped.length > 0) {
      const releaseOpts = {
        ...opts,
        paramHeard: isTMapedHeadRelease,
      }
      result.push(this.sendBuilt('Opera|actionSyncRelease', '0x1007', isTMaped, releaseOpts))
    }
    if(isNotTMaped.length > 0) {
      result.push(this.syncMovebegin(isNotTMaped, opts))
    }
    return Promise.all(result)
  }
  // 调速
  actionSpeedScale(items: {
    actionId: number,
    trajectoryMode: boolean,
    prvSpeedScale: number,//上次调速值，1 = 100%
    speedScale: number,//本次调速值，1 = 100%
    runDirection: number,
    loopCount: number,
    deviceId: number[],
  }[], opts?: CsocketSendOpts) {
    const isTMapedHeadRelease: {
      actionId: number,
      runDirection: number,
      speedScale: number,
      loopCount: number,
      selectedCurveTimeMs: number,
      prepareTimeMs: number,
      deviceCount: number,
    }[] = []
    const isTMaped: {
      deviceId: number,
      velocityH: number,
      accelerationH: number,
      velocityP: number,
      accelerationP: number,
      velocityY: number,
      accelerationY: number,
    }[] = []

    const isNotTMaped: {
      actionId: number,
      command:{
        appliedFactor: number,
        requestedFactor: number,
        reverse: boolean
      }
    }[] = []
    items.forEach(item => {
      if(item.trajectoryMode) {
        isTMapedHeadRelease.push({
          actionId: item.actionId,
          runDirection: item.runDirection === 2 ? 2 : 1,
          // 取整，避免 0.57*100=56.999… 被截成 56
          speedScale: Math.round(item.speedScale * 100),
          loopCount: item.loopCount,
          selectedCurveTimeMs: 0,
          prepareTimeMs: 0,
          deviceCount: item.deviceId.length,
        })
  
        item.deviceId.forEach(deviceId => {
          isTMaped.push({
            deviceId: deviceId,
            velocityH: 0,
            accelerationH: 0,
            velocityP: 0,
            accelerationP: 0,
            velocityY: 0,
            accelerationY: 0,
          })
        })
      } else {
        isNotTMaped.push({
          actionId: item.actionId,
          command: {
            appliedFactor: item.prvSpeedScale,
            requestedFactor: item.speedScale,
            reverse: item.runDirection === 2,
          },
        })
      }
    })
    const result: Promise<SendData>[] = []
    if(isTMaped.length > 0) {
      const localOpts = {
        ...opts,
        paramHeard: isTMapedHeadRelease,
      }
      result.push(this.sendBuilt('Opera|actionSyncPrepare', '0x1006', isTMaped, localOpts))
    }
    if(isNotTMaped.length > 0) {
      result.push(this.sendBuilt('Opera|syncAdjustSpeed', '', isNotTMaped, opts))
    }
    console.log('actionSpeedScale result', result)
    return Promise.all(result).then((acks) => {
      console.log('actionSpeedScale acks', acks)
      return acks
    })
  }

  // 动作停止 Stop
  actionStop(items: {
    actionId: number,
    deviceId: number[],
    trajectoryMode: boolean;
  }[], opts?: CsocketSendOpts) {
    const isTMapedHead: {
      actionId: number,
      startFlag: number,
      deviceCount: number,
    }[] = []
    const isTMapedHeadCall: {
      actionId: number,
      runDirection: number,
      speedScale: number,
      loopCount: number,
      startMode: number,
      deviceCount: number,
    }[] = []
    const isTMaped: {
      deviceId: number,
    }[] = []
    const isNotTMaped: {
      actionId: number,
    }[] = []
    items.forEach(item => {
      if(item.trajectoryMode) {
        isTMapedHead.push({
          actionId: item.actionId,
          startFlag: 0,
          deviceCount: item.deviceId.length,
        })
        isTMapedHeadCall.push({
          actionId: item.actionId,
          runDirection: 1,
          speedScale: 100,
          loopCount: 1,
          startMode: 0,
          deviceCount: item.deviceId.length,
        })
        item.deviceId.forEach(deviceId => {
          isTMaped.push({
            deviceId: deviceId,
          })
        })
      } else {
        isNotTMaped.push({
          actionId: item.actionId,
        })
      }
    })
    const result: Promise<SendData>[] = []
    if(isNotTMaped.length > 0) {
      result.push(this.sendBuilt('Opera|syncMoveEnd','0x01FF',isNotTMaped, opts))
    }
    if(isTMaped.length > 0) {
      let localOpts = {
        ...opts,
        paramHeard: isTMapedHead,
      }
      const callOpts = {
        ...opts,
        paramHeard: isTMapedHeadCall,
      }
      result.push((async () => {
        // const released = await this.sendBuilt('Opera|actionSyncRelease', '0x1007', isTMaped, localOpts)
        // if (!isCppAckOk(released)) return ackFailed(released)
        const call = await this.sendBuilt('Opera|actionCall', '0x1005', isTMaped, callOpts)
        return isCppAckOk(call) ? call : ackFailed(call)
      })())
    }
    return Promise.all(result)
  }

  /*
  * 电机
  */
  // 配置轴参数
  configureAxisParamMotor(items: {
    paramCount: {
      deviceId: number,// 电机id
      axisDirection: number,// 电机方向
      workingStroke: number,// 工作行程
      reductionRatio: number,// 减速比
      positionError: number,// 位置误差
      maxAxisVelocity: number,// 最大速度
      weightLow: number,// 称重下限
      weightHigh: number,// 称重上限
      loadLow: number,// 力矩下限
      loadHigh: number,// 力矩上限
      xUpperLimitEnable: 0 | 1,// 驱动器上限位开关
      xLowerLimitEnable: 0 | 1,// 驱动器下限位开关
    }
  }[], opts?: CsocketSendOpts) {
    const mapped = items.map((item) => ({
      paramCount: Object.keys(item.paramCount).length,
      ...item.paramCount,
    }))
    return this.sendBuilt('Config|axisParam', '0x0020', mapped, opts)
  }
  // 轴使能/断使能
  enableMotor(items: { 
    deviceId: number //电机id
    enableFlag: number //使能标志
  }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|enable', '0x0001', items, opts)
  }
  // 报警复位
  resetAlarmMotor(items: {
    deviceId: number //电机id
  }[
    
  ], opts?: CsocketSendOpts) {

    return this.sendBuilt('Opera|resetAlarm', '0x0002', items, opts)
  }
  // 清除731报警
  clear731AlarmMotor(items: 
    {
      deviceId: number //电机id
    }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|clear731Alarm', '0x0004', items, opts)
  }
  // 点亮从站灯带
  lightSlaveMotor(items: { deviceId: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|lightSlave', '0x0005', items, opts)
  }
  // 轴设定位移,position为0时为设原点
  setPositionMotor(
    items: { deviceId: number //电机id
    positionSign: number; position: number }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Opera|setPosition', '0x0003', items, opts)
  }
  // 轴点动
  jogMotor(items: { 
    deviceId: number //电机id
    rangeProtectEnable: number //范围保护
    direction: number//方向
    velocity?: number
    acceleration?: number
    deceleration?: number
   }[], opts?: CsocketSendOpts) {
    const mapped = items.map((item) => ({
      deviceId: item.deviceId,
      rangeProtectEnable: item.rangeProtectEnable,
      direction: item.direction,
      velocity: item.velocity ?? 0,
      acceleration: item.acceleration ?? 0,
      deceleration: item.deceleration ?? 0,
    }))
    return this.sendBuilt('Opera|jog', '0x0006', mapped, opts)
  }
  // 绝对位置运动
  moveAbsMotor(
    items: { 
      deviceId: number //电机id
      rangeProtectEnable: number //范围保护
      positionSign: number //位置正负号
      position: number //位置
    }[],
    opts?: CsocketSendOpts,
  ) {
    const mapped = items.map((item) => ({
      deviceId: item.deviceId,
      moveDirection: 0, // 单电机按直线轴走，方向固定为 0
      rangeProtectEnable: item.rangeProtectEnable,
      positionSign: item.positionSign,
      position: item.position,
      velocity: 0,
      acceleration: 0,
      deceleration: 0,
    }))
    return this.sendBuilt('Opera|moveAbs', '0x0007', mapped, opts)
  }
  // 停止
  stopMotor(items: { deviceId: number }[], opts?: CsocketSendOpts) {
    const mapped = items.map((item) => ({
      deviceId: item.deviceId,
      deceleration: 0, // 走默认的减速时间
    }))
    return this.sendBuilt('Opera|stop', '0x0008', mapped, opts)
  }
  // 急停
  eStopMotor(items: { deceleration: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|eStop', '0x0009', items, opts)
  }
  // 扭矩测试
  torqueTestMotor(items: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|torqueTest', '0x000A', items, opts)
  }
  // 刹车测试
  brakeTestMotor(items: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|brakeTest', '0x000B', items, opts)
  }
  // 通讯测试
  commTestMotor(items: {
    deviceId: number //电机id
  }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|commTest', '0x000C', items, opts)
  }
  // 配置轴运行参数
  configureAxisRunParamMotor(
    items: {
      paramCount: {
        deviceId: number;
        defaultVelocity: number;
        defaultAcceleration: number;
        defaultDeceleration: number;
        maximumStroke: number;
      };
    }[],
    opts?: CsocketSendOpts,
  ) {
    const mapped = items.map((item) => ({
      paramCount: Object.keys(item.paramCount).length,
      ...item.paramCount,
    }));
    return this.sendBuilt('Config|axis_runconfig', '0x0023', mapped, opts);
  }
  // 读取
  // 读取轴运动状态
  readAxisStateMotor(items: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|readAxisState', '0x0030', items, opts)
  }

  // 批量读取所选电机的诊断信息
  async readAxisDiagnosticsPolling(
    items: { deviceId: number }[],
    opts?: CsocketSendOpts,
  ): Promise<CppAckResult<AxisInfo>> {
    if (!Array.isArray(items)) throw new TypeError('电机选择应为数组')
    const selected = selectedAxisIds(items.map(item => item?.deviceId))
    if (!selected.size) return { success: true, data: [] }
    const params = Array.from(selected, deviceId => ({ deviceId }))
    const ack = await this.sendBuilt(AXIS_DETAIL_QUERY, AXIS_DETAIL_ADDRESS, params, {
      ...opts,
      timeoutMs: opts?.timeoutMs ?? AXIS_DETAIL_ACK_TIMEOUT_MS,
    })
    console.log('readAxisDiagnosticsPolling', JSON.stringify(ack));
    return { ...ack, data: ack.success ? readAxisDiagnosticRows(ack.data, selected) : [] }
  }
  // 读取轴参数
  readAxisStatusMotor(items: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|readAxisParam', '0x0021', items, opts)
  }
  // 读取运行参数
  readAxisRunParamMotor(items: { deviceId: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|readrunconfig', '0x0024', items, opts)
    // return {success: true,data: [{deviceId: 2,defaultVelocity: 40,defaultAcceleration: 40,defaultDeceleration: 40,maximumStroke: 6000}]}
  }
  /*
  * 物体
  */
  // 耦合/解耦（解耦只发 deviceId + coupleFlag）
  coupleModel(
    items: {
      deviceId: number
      coupleFlag: number
      hPosition?: number
      pPosition?: number
      yPosition?: number
    }[],
    opts?: CsocketSendOpts,
  ) {
    const mapped = items.map((item) =>
      item.coupleFlag === 0
        ? { deviceId: item.deviceId, coupleFlag: item.coupleFlag }
        : item,
    )
    return this.sendBuilt('Opera|couple', '0x0101', mapped, opts)
  }
  // 物体使能/断使能
  enableModel(items: {
    deviceId: number,//物体id
    enableFlag: number//使能标志
   }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|enable', '0x0102', items, opts)
  }
  // 物体复位
  resetModel(items: { deviceId: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|reset', '0x0103', items ?? [], opts)
  }
  // 物体点动
  jogModel(
    items: {
      deviceId: number,//物体id
      virtualAxisType: number,//虚轴类型 0为虚轴1 1为虚轴2 2为虚轴3
      direction: number,//方向
      velocity: number,//速度
      acceleration: number,//加速度
      deceleration: number,//减速度
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Opera|jog', '0x0104', items, opts)
  }
  // 目标位置运动（三轴）
  moveTargetModel(
    items: {
      deviceId: number,//物体id
      hMoveDirection: MoveDirection,//虚轴1方向 0就近 1数值增大 2数值减小
      hTargetPosition: number,//虚轴1目标位置，转动轴为 目标角度+360×圈数
      hVelocity: number,//虚轴1速度
      hAcceleration: number,//虚轴1加速度
      hDeceleration: number,//虚轴1减速度
      pMoveDirection: MoveDirection,//虚轴2方向
      pTargetPosition: number,//虚轴2目标位置
      pVelocity: number,//虚轴2速度
      pAcceleration: number,//虚轴2加速度
      pDeceleration: number,//虚轴2减速度
      yMoveDirection: MoveDirection,//虚轴3方向
      yTargetPosition: number,//虚轴3目标位置
      yVelocity: number,//虚轴3速度
      yAcceleration: number,//虚轴3加速度
      yDeceleration: number,//虚轴3减速度
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Opera|moveTarget', '0x0105', items, opts)
  }
  //  动作 同步模型目标位置运动预备（仅内部调用，不暴露 IPC）
  private syncMovePrepare(
    items: SyncMovePrepareSource[],
    opts?: CsocketSendOpts,
  ) {
    opts = {
      ...opts,
      timeoutMs: 30000,
    }
    return this.sendBuilt('Opera|syncMovePrepare', '0x010A', toSyncMovePrepareItems(items), opts)
  }
  // 动作 同步模型目标位置运动开始
  syncMovebegin(
    items: {
      actionId: number
      loopCount: number //0 为一直循环，1为次数1，2为次数2
      startFlag: number
    }[],
    opts?: CsocketSendOpts,
  ) {
    opts = {
      ...opts,
      paramHeard: items
    }
    return this.sendBuilt('Opera|syncMovebegin', '0x010B', [], opts)
  }
  // 减速停止
  stopModel(items: { deviceId: number}[], opts?: CsocketSendOpts) {
    const mapped = items.map((item) => ({
      deviceId: item.deviceId,
      hDeceleration: 0, // 走默认的减速时间
      pDeceleration: 0, // 走默认的减速时间
      yDeceleration: 0, // 走默认的减速时间
    }))
    return this.sendBuilt('Opera|stop', '0x0107', mapped, opts)
  }
  // 急停停止
  eStopModel(items: { deviceId: number }[], opts?: CsocketSendOpts) {
    const mapped = items.map((item) => ({
      deviceId: item.deviceId,
      hDeceleration: 0, // 走默认的减速时间
      pDeceleration: 0, // 走默认的减速时间
      yDeceleration: 0, // 走默认的减速时间
    }))
    return this.sendBuilt('Opera|eStop', '0x0108', mapped, opts)
  }
  // 配置物体参数(含悬挂点)
  configureModelParamModel(
    items: { deviceId: number; paramCount: ModelParamCount }[],
    opts?: CsocketSendOpts,
  ) {
    const mapped = items.map((item) => ({
      paramCount: Object.keys(item.paramCount).length + 1,
      deviceId: item.deviceId,
      ...item.paramCount,
    }))
    return this.sendBuilt('Config|modelParam', '0x012B', mapped, opts)
  }
 
  // 配置轨道绑定
  configureRailBindingModel(
    items: {
      paramCount: {
        railCount: number
        railList: {
          railNo: number
          carCount: number
          carList: { carModelNo: number }[]
        }[]
      }
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Config|configureRailBinding', '0x012C', items, opts)
  }
  // 读取
  readModelInfo(items: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|readModelInfo', '0x012D', items, opts)
  }

  /*
  * PLC 操作
  */
  // 仿真开关
  simulationSwitchPlc(
    items: { deviceId: number, switchFlag: number }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Opera|simulationSwitch', '0x1001', items, opts)
  }
  // 全场停止 plc主控id
  // 有主控断开时分两条发：断开的收不到也不会应答，不能耽误连着的，也不能让连着的算成失败。结果只看连着的
  allStopPlc(items: { deviceId: number }[], opts?: CsocketSendOpts) {
    const gone = (items ?? []).filter((item) => this.plcMasterStatus.isDisconnected(item.deviceId))
    const connected = (items ?? []).filter((item) => !gone.includes(item))
    if (!gone.length || !connected.length) return this.sendBuilt('Opera|AllStop', '0x1002', items ?? [], opts)
    const stopped = this.sendBuilt('Opera|AllStop', '0x1002', connected, opts)
    void this.sendBuilt('Opera|AllStop', '0x1002', gone, opts)
    return stopped
  }
  // 总线复位
  busResetPlc(items: { deviceId: number, busNo: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|busReset', '0x1003', items, opts)
  }
  // PLC复位
  resetPlc(items: { deviceId: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|plcReset', '0x1004', items ?? [], opts)
  }
  // 动作预演/准备
  actionPreparePlc(
    items: {
      syncGroupId: number
      startMode: number
      runDirection: number
      speedScale: number
      loopCount: number
      autoPositionCheckFlag: number
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Opera|actionPrepare', '0x1005', items, opts)
  }
  // 动作同步调用
  actionSyncCallPlc(
    items: {
      syncGroupId: number
      startMode: number
      runDirection: number
      speedScale: number
      loopCount: number
      autoPositionCheckFlag: number
      startTimestamp: number
    }[],
    opts?: CsocketSendOpts,
  ) {
    console.log('actionSyncCallPlc', JSON.stringify(items));
    return this.sendBuilt('Opera|actionSyncCall', '0x1006', items, opts)
  }
  // 停止动作
  stopActionPlc(items: { actionId: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|stopAction', '0x1007', items ?? [], opts)
  }
  // 动作数据保存
  actionDataSavePlc(
    items: ActionDataSaveItem[],
    opts?: CsocketSendOpts,
  ) {
    const mapped = items.map((item) => ({
      actionId: item.actionId,
      checkCode: 0,
      safeGroup: item.safeGroup,
      totalDuration: item.totalDuration,
      deviceCount: item.timelineCount
    }))
    opts = {
      ...opts,
      timeoutMs: 30000,
      paramHeard: mapped
    }
    const paramsMapped: any[] = []
    items.forEach((item) => {
      item.timelineList.forEach((timelineItem) => {
        paramsMapped.push({
          deviceId: timelineItem.modelId,
          virtualAxisNo: timelineItem.virtualAxisNo,
          segmentCount: timelineItem.segmentCount,
          segmentList: timelineItem.segmentList
        })
      })
    })
    return this.sendBuilt('Config2|actionDataSave', '0x1016', paramsMapped, opts)
  }
  
  // 规则启动
  ruleStartPlc(items: { enableFlag: number }[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|ruleStart', '0x1008', items, opts)
  }
  // 规则删除
  ruleDeletePlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Opera|ruleDelete', '0x1009', items ?? [], opts)
  }
  // 同步电机
  syncMotorPlc(
    items: {
      parentId: number,// 对应PLC的设备ID
      deviceId: number,// 电机id
      deviceType: number,// 电机类型
      axisIndex: number,// 电机索引
      busNo: number,// 从站口
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Config|addAxis', '0x1010', items, opts)
  }
  // 删除电机：同步剩余电机列表
  deleteMotorPlc(
    items: {
      parentId: number,// 对应PLC的设备ID
      deviceId: number,// 电机id
      deviceType: number,// 电机类型
      axisIndex: number,// 电机索引
      busNo: number,// 从站口
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.syncMotorPlc(items, opts)
  }
  // 增加物体
  addModelPlc(
    items: {
      deviceId: number,// 物体id
      deviceType: number,// 物体类型
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Config|addModel', '0x1011', items, opts)
  }
  // 删除物体
  deleteModelPlc(
    items: {
      deviceId: number,// 物体id
      deviceType: number,// 物体类型
    }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Config|deleteModel', '0x1012', items, opts)
  }
  // 下载PLC信息
  downloadPlcInfoPlc(
    items: { paramCount: { plcNo: number } }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Config|downloadPLCInfo', '0x1048', items, opts)
  }
  // 清除配置
  clearConfigPlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Config|clearConfig', '0x1049', items ?? [], opts)
  }
  
  // 断开运动配置关联
  disconnectMotionConfigPlc(
    items: { motionFlag: number }[],
    opts?: CsocketSendOpts,
  ) {
    return this.sendBuilt('Config|disconnectMotionConfig', '0x104C', items, opts)
  }

  // 写入安全组
  writeSafetyGroupPlc(items?: {
    groupId: number,
    enable: number,
    modelList: number[],// 模型设备id
  }[], opts?: CsocketSendOpts) {
    const mapped = items?.map((item) => ({
      groupId: item.groupId,
      enable: item.enable,
      modelCount: item.modelList.length,
      modelList: item.modelList.map((modelId) => ({
        modelId: modelId,
      })),
    }))
    return this.sendBuilt('Config|writeSafetyGroup', '0x1041', mapped ?? [], opts)
  }
  // // 读取安全组
  // readSafetyGroupPlc(items?: unknown[], opts?: CsocketSendOpts) {
  //   return this.sendBuilt('Config|readSafetyGroup', '0x1054', items ?? [], opts)
  // }

  /*
  * PLC 读取 / 状态查询
  */
  // 项目校验
  projectVerifyPlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|projectVerify', '0x104D', items ?? [], opts)
  }
  // 扫描主站
  scanMasterPlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|scanMaster', '0x104E', items ?? [], opts)
  }
  // 读取从站设备
  readSlaveDevicesPlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|readSlaveDevices', '0x104F', items ?? [], opts)
  }
  // 从站通讯异常
  slaveCommErrorPlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|slaveCommError', '0x1050', items ?? [], opts)
  }
  // 读取规则列表
  readRuleListPlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|readRuleList', '0x1051', items ?? [], opts)
  }
  // 自动列表读取
  autoListReadPlc(items?: unknown[], opts?: CsocketSendOpts) {
    return this.sendBuilt('Information|autoListRead', '0x1052', items ?? [], opts)
  }

  /*
  * 软件授权：离线期限（7 天）、到期都由 C++ 判断；这里转述，并保管本次运行是否已放行
  */
  // 查本地授权状态（每次启动）；正常就放行，并在后台联网校验一次更新授权（连不上网不影响）
  authLocalStatus(items?: unknown[], opts?: CsocketSendOpts): Promise<LicenseAck> {
    if (!this.licenseChecking) {
      this.licenseChecking = this.sendAuth(
        'Auth|localStatus',
        [],
        opts?.timeoutMs ?? LICENSE_TIMEOUTS.localStatusMs,
        '读取授权状态超时：控制服务没有回复',
      )
        .then((result) => {
          if (!isLicenseNoReply(result) && this.license.snapshot().info?.status === 'valid' && !this.licenseBackgroundVerified) {
            this.licenseBackgroundVerified = true
            void this.authVerify()
          }
          return result
        })
        .finally(() => {
          this.licenseChecking = null
        })
    }
    return this.licenseChecking
  }
  // 用授权码激活（未激活 / 已过期 / 续期）
  authActivate(items: LicenseActivateItem[], opts?: CsocketSendOpts): Promise<LicenseAck> {
    const code = typeof items?.[0]?.code === 'string' ? items[0].code.trim() : ''
    if (!code) return Promise.resolve(this.licenseAck(false, 'INVALID_INPUT', '请输入授权码'))
    return this.sendAuth(
      'Auth|activate',
      [{ code }],
      opts?.timeoutMs ?? LICENSE_TIMEOUTS.onlineMs,
      '激活超时：没有收到授权服务器的回复，请检查网络后重试',
    )
  }
  // 联网校验授权（离线超期时必须，正常时用来更新）
  authVerify(items?: unknown[], opts?: CsocketSendOpts): Promise<LicenseAck> {
    if (!this.licenseVerifying) {
      this.licenseVerifying = this.sendAuth(
        'Auth|verify',
        [],
        opts?.timeoutMs ?? LICENSE_TIMEOUTS.onlineMs,
        '联网校验超时：没有收到授权服务器的回复，请检查网络后重试',
      ).finally(() => {
        this.licenseVerifying = null
      })
    }
    return this.licenseVerifying
  }
  // 开发模式（未打包）跳过授权（授权页每一步都给）
  authSkip(): Promise<LicenseAck> {
    if (!this.license.skip()) {
      return Promise.resolve(this.licenseAck(false, 'NOT_ALLOWED', '正式版不能跳过授权'))
    }
    this.broadcastLicense()
    return Promise.resolve(this.licenseAck(true, undefined, ''))
  }

  private licenseAck(success: boolean, code: string | number | undefined, message: string): LicenseAck {
    return { success, code, message, data: [this.license.snapshot()] }
  }

  private broadcastLicense(): void {
    this.broadcast(CSOCKET_CHANNELS.licensePush, this.getLicenseSnapshot())
  }

  private ingestLicense(result: unknown): void {
    if (this.license.ingest(result)) this.broadcastLicense()
  }

  // 授权指令不走 sendBuilt：要先等连接，且超时 / 断开要留着原因给授权页（sendBuilt 统一成 SEND_FAILED）
  private async sendAuth(
    optCmd: string,
    params: unknown[],
    timeoutMs: number,
    timeoutMessage: string,
  ): Promise<LicenseAck> {
    if (!(await this.client.waitConnected(LICENSE_TIMEOUTS.connectWaitMs))) {
      return this.licenseAck(false, 'NOT_CONNECTED', '连接不上控制服务（YzRuntime），读取不到授权状态')
    }
    const sent = await this.client.send({ OptCmd: optCmd, addr: '0x0000', params }, { timeoutMs })
    if (!sent.ok) {
      if (sent.code === 'ACK_TIMEOUT') return this.licenseAck(false, 'ACK_TIMEOUT', timeoutMessage)
      if (sent.code === 'NOT_CONNECTED' || sent.code === 'DISCONNECTED') {
        return this.licenseAck(false, 'NOT_CONNECTED', '和控制服务（YzRuntime）的连接断开了')
      }
      return this.licenseAck(false, 'SEND_FAILED', sent.message)
    }
    this.ingestLicense(sent.data)
    return this.licenseAck(
      sent.data.success,
      sent.data.code,
      sent.data.message?.trim() || this.license.snapshot().info?.message || '',
    )
  }

  /** 资产库属于本机。写操作等待本机 C++ 的事务应答。 */
  async assetWrite(command: AssetWriteCommand): Promise<CppAckResult> {
    const userName = this.ctx.userName
    if (!userName) return { success: false, message: '请先登录后再操作资产' }
    let request: ReturnType<typeof assetWriteRequest>
    try {
      request = assetWriteRequest(command)
    } catch (err) {
      return { success: false, code: 'INVALID_PARAM', message: (err as Error).message }
    }
    const result = await this.client.send({ ...request, addr: '', userName })
    if (result.ok) return result.data
    const message = result.code === 'ACK_TIMEOUT'
      ? '资产写入应答超时，请刷新查看是否已保存'
      : `资产写入失败：${result.message}`
    return { success: false, code: result.code, message }
  }

  /*
  * 操作日志与报警记录：C++ 写入当前工程目录下的 log.db，这里直接读库（只读）
  */
  // 日志查询：时间范围 / 类别 / 用户 / 操作类型 / 日志级别，分页；operation 只存库不查
  logQuery(items: LogQueryParams[], opts?: CsocketSendOpts): Promise<SendData> {
    return readLogDb(
      (db) => ({ success: true, data: [queryLogs(db, items[0] ?? {})] }),
      { success: true, data: [{ total: 0, records: [] }] },
    )
  }
  // 筛选项：当前工程日志里出现过的用户、操作类型及时间范围
  logFilterOptions(items?: unknown[], opts?: CsocketSendOpts): Promise<SendData> {
    return readLogDb(
      (db) => ({ success: true, data: [readFilterOptions(db)] }),
      { success: true, data: [{ users: [], opTypes: [], timeRange: null }] },
    )
  }
  // 报警回看：报警前 10s ~ 后 5s 的记录和电机状态快照
  logAlarmReview(items: LogAlarmReviewParams[], opts?: CsocketSendOpts): Promise<SendData> {
    const notFound: SendData = { success: false, message: '报警记录不存在' }
    return readLogDb((db) => {
      const review = items[0] ? reviewAlarm(db, items[0].alarmId) : null
      return review ? { success: true, data: [review] } : notFound
    }, notFound)
  }
  // 界面侧事件（如保存工程）交给 C++ 写入；C++ 写完后会通过 Info|log 推送
  logWrite(items: LogWriteParams[], opts?: CsocketSendOpts): Promise<SendData> {
    items.forEach((item) => {
      item.category = 'system'
    })
    return this.sendBuilt('Log|write', '', items, opts)
    // const written = items
    //   .map((item) => mockLogWrite(item, this.ctx.userName).data?.[0])
    //   .filter((record): record is LogRecord => !!record)
    // this.broadcast(CSOCKET_CHANNELS.logPush, { success: true, data: written })
    // return Promise.resolve({ success: true, data: written })
  }

  // 读取主控状态（轮询）
  // readMasterStatusPollingPlc(items?: unknown[], opts?: CsocketSendOpts) {
  //   return this.sendBuilt('Information|readMasterStatusPolling', '0x1053', items ?? [], opts)
  // }
  // // 读取物体信息（轮询）
  // readModelInfoPollingPlc(items?: unknown[], opts?: CsocketSendOpts) {
  //   return this.sendBuilt('Information|readModelInfoPolling', '0x1054', items ?? [], opts)
  // }
  // // 读取轴信息（轮询）
  // readAxisInfoPollingPlc(items?: unknown[], opts?: CsocketSendOpts) {
  //   return this.sendBuilt('Information|readAxisInfoPolling', '0x1055', items ?? [], opts)
  // }
  // 时钟同步
  // clockSyncPlc(items?: unknown[], opts?: CsocketSendOpts) {
  //   return this.sendBuilt('Opera|clockSync', '0x1056', items ?? [], opts)
  // }
}
