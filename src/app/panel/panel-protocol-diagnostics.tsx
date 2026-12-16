import { useEffect, useState } from 'react'
import { Cpu, Upload } from 'lucide-react'
import { Button } from '@/app/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/app/components/ui/alert-dialog'
import { cn } from '@/app/components/ui/utils'
import { formatDateTime } from '@/app/pages/console/components/operation-log/log-display'
import { PANEL_FIRMWARE_FILE, type PanelDiagnosticsSnapshot, type PanelStatus } from '@shared/panel/types'

export function usePanelDiagnostics(status: PanelStatus) {
  const [snapshot, setSnapshot] = useState<PanelDiagnosticsSnapshot | null>(null)
  useEffect(() => {
    const api = window.panelApi
    setSnapshot(null)
    if (!api?.getDiagnostics) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      try {
        const data = await api.getDiagnostics()
        if (active) setSnapshot(data?.session === status.session && data.consoleId === status.consoleId ? data : null)
      } catch {
        if (active) setSnapshot(null)
      } finally {
        if (active) timer = setTimeout(read, 200)
      }
    }
    void read()
    return () => { active = false; clearTimeout(timer) }
  }, [status.session, status.consoleId, status.state])
  return snapshot?.session === status.session && snapshot.consoleId === status.consoleId ? snapshot : null
}

const hex = (byte: number) => '0x' + byte.toString(16).toUpperCase().padStart(2, '0')
const resultText: Record<number, string> = { 1: '升级包打开失败', 2: '升级包校验或升级失败', 3: '升级命令或路径错误' }
const upgradeTone = {
  idle: 'text-muted-foreground', pending: 'text-primary', success: 'text-show',
  error: 'text-destructive', timeout: 'text-warning', interrupted: 'text-warning',
} satisfies Record<PanelDiagnosticsSnapshot['upgrade']['state'], string>

/** 按键板身份、版本和固件升级。维护权限之外只显示版本。 */
export function PanelBoardCard({ consoleId, data, online, allowMaintenance }: {
  consoleId: string
  data: PanelDiagnosticsSnapshot | null
  online: boolean
  allowMaintenance: boolean
}) {
  const [confirm, setConfirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState('')
  const input = data?.input
  const versionUnset = input && !input.cached && input.hardware === 0 && input.major === 0 && input.minor === 0
  const firmware = data?.version ?? (input && !input.cached && !versionUnset ? input : undefined)
  const upgrade = data?.upgrade
  const firmwarePackage = data?.firmwarePackage
  const packageTime = firmwarePackage?.state === 'found' ? formatDateTime(firmwarePackage.modifiedAt) : undefined
  const enabled = online && allowMaintenance && data?.canUpgrade === true && !sending && upgrade?.state !== 'pending'
  useEffect(() => { if (!enabled) setConfirm(false) }, [enabled])
  const start = async () => {
    if (!data || !enabled) return
    setSending(true)
    setFailure('')
    try {
      if (!await window.panelApi?.startFirmwareUpgrade(data.session)) setFailure('升级请求未受理')
    } catch {
      setFailure('升级请求发送失败')
    } finally {
      setSending(false)
    }
  }
  const upgradeText = upgrade?.state === 'error' ? resultText[upgrade.code ?? -1] ?? '升级失败' :
    upgrade?.state === 'pending' ? '等待按键板应答' : upgrade?.state === 'timeout' ? '升级应答超时' :
    upgrade?.state === 'interrupted' ? '通讯中断，升级结果待核对' : upgrade?.state === 'success' ? '升级成功' : ''
  const message = failure || upgradeText || data?.upgradeBlock
  const tone = failure ? 'text-destructive' : upgradeText && upgrade ? upgradeTone[upgrade.state] : 'text-muted-foreground'
  const packageText = packageTime ? '升级包 ' + packageTime : firmwarePackage?.state === 'missing' ? '无升级包' :
    firmwarePackage?.state === 'unknown' ? '升级包无法读取' : undefined
  return <section aria-label="按键板" className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-muted p-4 text-body-sm">
    <Cpu className="size-5 shrink-0 text-muted-foreground" aria-hidden />
    <div className="grid min-w-0 flex-1 gap-1">
      <h3 className="break-words text-body-md font-medium">按键板　{consoleId}</h3>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        <span>硬件 <span className="font-mono tabular-nums">{input && !input.cached ? hex(input.hardware) : '—'}</span></span>
        <span>固件 <span className="font-mono tabular-nums text-foreground">
          {firmware ? `${firmware.major}.${firmware.minor}` : versionUnset ? '板端未填' : '—'}
        </span></span>
        {allowMaintenance && packageText && <span title={PANEL_FIRMWARE_FILE}>{packageText}</span>}
      </div>
    </div>
    {allowMaintenance && <Button variant="secondary" className="min-h-10" disabled={!enabled} onClick={() => setConfirm(true)}>
      <Upload aria-hidden />升级固件
    </Button>}
    {allowMaintenance && message && <span role="status" className={cn('w-full', tone)}>{message}</span>}
    {allowMaintenance &&
      <AlertDialog open={confirm && enabled} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>开始升级按键板固件？</AlertDialogTitle>
            <AlertDialogDescription>
              {(upgrade?.state === 'timeout' || upgrade?.state === 'interrupted') && '上次升级结果未确认，请先在工控机核对升级已结束。'}
              中间层将使用工控机上的 {PANEL_FIRMWARE_FILE}{packageTime ? `（${packageTime}）` : ' '}更新 MCU。升级期间面板操作会中断。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setConfirm(false); void start() }}>开始升级</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
  </section>
}

/** 中间层上报的原始读数，供排查通讯问题。 */
export function PanelWireData({ data }: { data: PanelDiagnosticsSnapshot | null }) {
  const input = data?.input
  const dmx = data?.dmx
  const activeChannels = dmx?.channels.flatMap((value, i) => value === 0 ? [] : [`CH${i + 1}=${value}`]) ?? []
  return <section aria-label="通信数据" className="grid min-w-0 gap-3 rounded-md bg-muted p-4 text-body-sm">
    <h3 className="text-body-md font-medium">通信数据</h3>
    {input?.cached && <span className="text-warning">等待 MCU 首帧</span>}
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 [&_dd]:font-mono [&_dt]:text-muted-foreground">
      <dt>旋钮 R / Y</dt><dd>{input && !input.cached ? input.encoders.join(' / ') : '—'}</dd>
      <dt>摇杆 X / Y / Z</dt><dd>{input && !input.cached ? input.joystick.join(' / ') : '—'}</dd>
      <dt>辅助推杆 27 / 28</dt><dd>{input && !input.cached ? input.fader27 + ' / ' + input.fader28 : '—'}</dd>
    </dl>
    <details>
      <summary className="cursor-pointer py-1">
        DMX512　{dmx ? `第 ${dmx.sequence} 帧 · 起始码 ${hex(dmx.startCode)} · ${activeChannels.length} 个非零通道` : '等待上报'}
      </summary>
      {dmx && <div className="mt-2 max-h-44 overflow-y-auto rounded-sm bg-input-background p-3 font-mono">
        <p>接收时间 {new Date(dmx.receivedAt).toLocaleTimeString()}</p>
        <p className="break-words">{activeChannels.join('　') || '512 个通道均为 0'}</p>
      </div>}
    </details>
  </section>
}
