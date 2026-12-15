import { Keyboard } from 'lucide-react'
import { toast } from 'sonner'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { PanelInput, PanelStatus } from '@shared/panel/types'
import { useAuth } from '@/app/auth/use-auth'
import { usePermissions } from '@/app/auth/permissions'
import { useProject } from '@/app/project/use-project'
import { useConsoleMode } from '@/app/pages/console/hooks/use-console-mode'
import { useConsoleNav } from '@/app/pages/console/hooks/use-console-nav'
import { useProgram } from '@/app/pages/console/hooks/use-program'
import { useGoReady } from '@/app/pages/console/hooks/go-ready-provider'
import { goTargetSummary, pendingGoEntries } from '@/app/pages/console/hooks/go-ready'
import { usePhysicalPlcSession } from '@/app/pages/console/hooks/plc-runtime-provider'
import { useConsoleLogin } from '@/app/pages/console/components/login-overlay/console-login-context'
import { panel } from './panel-events'
import { trackPanelSelectFocus, usePanelWindows } from './panel-focus'
import { usePanelFunctionKeys } from './panel-function-keys'
import { usePanelMotionInput } from './panel-motion'
import { statusText } from './panel-diagnostics'

interface Props {
  onStop: (alreadySent?: Promise<boolean>) => void
  onShow: () => void
  onUndo: () => void
  onRedo: () => void
  onSave: () => void
  onOpenCalibration: () => void
  calibrationOpen: boolean
  canUndo: boolean
  canRedo: boolean
  canSave: boolean
  saving?: boolean
}

export function ConsolePanelControls(props: Props) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus)
  if (status.state === 'disabled') return null
  return <ActivePanelControls {...props} status={status} />
}

function ActivePanelControls({
  onStop, onShow, onUndo, onRedo, onSave, onOpenCalibration,
  calibrationOpen, canUndo, canRedo, canSave, saving, status,
}: Props & { status: PanelStatus }) {
  const { isAuthenticated } = useAuth()
  const { currentProject } = useProject()
  const { switchUserOpen } = useConsoleLogin()
  const { mode, isLocked } = useConsoleMode()
  const { can } = usePermissions()
  const { activeNav, navigate } = useConsoleNav()
  const { state: manual, plan, go } = useGoReady()
  const physicalSession = usePhysicalPlcSession()
  const manualPending = pendingGoEntries(manual.entries)
  const manualSending = useRef(false)
  const [sending, setSending] = useState(false)
  const windows = usePanelWindows()
  const { program, currentChapterId, setCurrentChapter } = useProgram()
  const available = isAuthenticated && !isLocked && !switchUserOpen
  usePanelMotionInput(windows, available && !calibrationOpen && mode !== 'show' && status.state === 'online' &&
    !status.stopBlocked, physicalSession, [currentProject?.id, mode, activeNav, status.session, status.stopGeneration].join('/'))
  useEffect(() => {
    if (available) return trackPanelSelectFocus(windows, focused => panel.setSelectInputFocused(focused))
  }, [available, windows])
  const consumedStops = useRef(new Set<string>())
  const projectName = currentProject?.name
  const receiveStop = useCallback((request: NonNullable<PanelInput['stopRequest']>) => {
    if (request.project !== projectName || consumedStops.current.has(request.id)) return
    if (consumedStops.current.size >= 64) {
      const oldest = consumedStops.current.values().next().value
      if (oldest) consumedStops.current.delete(oldest)
    }
    consumedStops.current.add(request.id)
    const result = window.panelApi?.getStopResult(request.id) ?? Promise.resolve(false)
    onStop(result)
  }, [onStop, projectName])
  useEffect(() => {
    if (!projectName) return
    if (status.pendingStop?.project === projectName) {
      receiveStop(status.pendingStop)
      return
    }
    // 窗口装载前主控就可能已应答，按停令代次恢复本次结果。
    let active = true
    void window.panelApi?.getStatus().then(snapshot => {
      if (active && snapshot.pendingStop) receiveStop(snapshot.pendingStop)
    }).catch(() => {})
    return () => { active = false }
  }, [status.pendingStop, status.stopGeneration, status.session, projectName, receiveStop])
  const manualReady = available && mode !== 'show' && !!physicalSession && can('control.manual') &&
    !plan.error && manualPending.length > 0 && status.state === 'online' && !status.keyLocked && !status.stopBlocked
  const manualTarget = manualReady ? goTargetSummary(manualPending) : ''

  const index = program.chapters.findIndex(chapter => chapter.id === currentChapterId)
  const chapterCommand = (offset: number) => {
    const chapter = index >= 0 && program.chapters[index + offset]
    if (chapter && activeNav === 'control' && can('control.run')) return { run: () => setCurrentChapter(chapter.id) }
  }
  const previous = chapterCommand(-1)
  const next = chapterCommand(1)
  const sendManual = () => {
    if (manualSending.current) return
    manualSending.current = true
    setSending(true)
    void go().catch(() => toast.error('手动目标执行失败')).finally(() => {
      manualSending.current = false
      setSending(false)
    })
  }
  usePanelFunctionKeys(windows, { available, plcOnline: !!physicalSession, status, calibrationOpen, commands: {
    // 有手动目标时独占 GO。目标不可执行时仍需保留灯位，防止误指向通道。
    Go: manual.phase === 'idle' ? undefined : sending ? { state: 'pending' } : manualReady ? { state: 'active', run: sendManual } : {},
    Info: { run: onOpenCalibration },
    Save: saving ? { state: 'pending' } : canSave ? { run: onSave } : undefined,
    Undo: canUndo ? { run: onUndo } : undefined,
    Redo: canRedo ? { run: onRedo } : undefined,
    Show: { run: onShow, state: mode === 'show' ? 'active' : undefined },
    Control: { run: () => navigate('control'), state: activeNav === 'control' ? 'active' : undefined },
    Build: mode !== 'show' && can('build.view') ? { run: () => navigate('devices'), state: activeNav === 'devices' ? 'active' : undefined } : undefined,
    Program: mode !== 'show' && can('action.view') ? { run: () => navigate('sequences'), state: activeNav === 'sequences' ? 'active' : undefined } : undefined,
    PrevPage: previous, PrevChapter: previous, NextPage: next, NextChapter: next,
  } })

  useEffect(() => {
    const keydown = ({ detail }: CustomEvent<PanelInput>) => {
      if (detail.control !== 'StopAll') return
      if (detail.stopRequest) receiveStop(detail.stopRequest)
      else onStop()
    }
    panel.addEventListener('keydown', keydown)
    return () => panel.removeEventListener('keydown', keydown)
  }, [onStop, receiveStop])

  const label = status.stopBlocked ? '正在总停止' :
    status.state === 'online' && status.keyLocked ? '面板已锁' : statusText[status.state]
  return <>
    {manualTarget && !calibrationOpen && <span className="max-w-52 truncate text-body-sm text-foreground" title={manualTarget}>执行目标　{manualTarget}</span>}
    <button type="button" aria-label={'控台校准 · ' + label} title={status.detail ?? '打开控台校准'}
      disabled={!available} onClick={onOpenCalibration}
      className={'inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-body-sm hover:bg-muted ' +
        (status.state === 'online' && !status.stopBlocked ? 'text-show' : 'text-warning')}>
      <Keyboard className="size-4" aria-hidden />{label}
    </button>
  </>
}
