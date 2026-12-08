import { Keyboard } from 'lucide-react'
import { toast } from 'sonner'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import type { PanelInput, PanelLamp, PanelStatus } from '@shared/panel/types'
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
import { editPanelField } from './panel-keypad'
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
}

export function ConsolePanelControls(props: Props) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus)
  if (status.state === 'disabled') return null
  return <ActivePanelControls {...props} status={status} />
}

function ActivePanelControls({
  onStop, onShow, onUndo, onRedo, onSave, onOpenCalibration,
  calibrationOpen, canUndo, canRedo, canSave, status,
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
  const { program, currentChapterId, currentPageIndex, totalPages, setCurrentChapter, nextPage, prevPage } = useProgram()
  const available = isAuthenticated && !isLocked && !switchUserOpen
  const consumedStops = useRef(new Set<string>())
  const projectName = currentProject?.name
  const receiveStop = useCallback((request: NonNullable<PanelInput['stopRequest']>) => {
    if (consumedStops.current.has(request.id)) return
    if (consumedStops.current.size >= 64) {
      const oldest = consumedStops.current.values().next().value
      if (oldest) consumedStops.current.delete(oldest)
    }
    consumedStops.current.add(request.id)
    const result = window.panelApi?.getStopResult(request.id) ?? Promise.resolve(false)
    const confirmation = result.catch(() => false)
    if (request.project === projectName) {
      onStop(confirmation.then(confirmed => {
        if (!confirmed) toast.error('总停止未得到主控确认')
        return confirmed
      }))
    }
  }, [onStop, projectName])
  useEffect(() => {
    if (!projectName) return
    if (status.pendingStop) {
      receiveStop(status.pendingStop)
      return
    }
    if (!status.stopBlocked) return
    let active = true
    void window.panelApi?.getStatus().then(snapshot => {
      if (active && snapshot.pendingStop) receiveStop(snapshot.pendingStop)
    }).catch(() => {})
    return () => { active = false }
  }, [status.pendingStop, status.stopBlocked, status.session, projectName, receiveStop])
  const manualReady = available && mode !== 'show' && !!physicalSession && can('control.manual') &&
    !plan.error && manualPending.length > 0 && status.state === 'online' && !status.keyLocked && !status.stopBlocked
  const manualTarget = manualReady ? goTargetSummary(manualPending) : ''

  useEffect(() => {
    const enabled = available && !status.keyLocked && status.state === 'online'
    const controls: [string, boolean][] = [
      ['Info', enabled], ['Undo', enabled && canUndo], ['Redo', enabled && canRedo], ['Save', enabled && canSave],
      ['Control', enabled && activeNav === 'control'], ['Build', enabled && activeNav === 'devices'],
      ['Program', enabled && activeNav === 'sequences'], ['Show', enabled && mode === 'show'],
    ]
    const lights = controls.map(([control, on]): PanelLamp =>
      ({ control, rgb: on ? [35, 105, 125] : [0, 0, 0] }))
    lights.push({ control: 'KeyboardLock', rgb: status.state === 'online' && status.keyLocked ? [255, 160, 35] : [0, 0, 0] })
    panel.setLights(lights)
    return () => panel.setLights(lights.map(({ control }) => ({ control, rgb: [0, 0, 0] })))
  }, [available, status.state, status.session, status.keyLocked, canUndo, canRedo, canSave, activeNav, mode])

  useEffect(() => {
    if (manual.phase === 'idle') return
    const draw = () => {
      const focused = document.hasFocus() && !document.hidden &&
        !document.activeElement?.closest('input, textarea, select, [contenteditable=true], [data-panel-go-target]') &&
        !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')
      panel.setLights([{ control: 'Go', rgb: manualReady && focused && !manualSending.current ? [205,245,255] : [0,0,0] }])
    }
    draw()
    // 弹窗退场后可能直接回到 body，没有新的 focusin。
    const portals = new MutationObserver(draw)
    portals.observe(document.body, { childList: true })
    document.addEventListener('focusin', draw)
    window.addEventListener('focus', draw)
    window.addEventListener('blur', draw)
    return () => {
      portals.disconnect()
      document.removeEventListener('focusin', draw)
      window.removeEventListener('focus', draw)
      window.removeEventListener('blur', draw)
      panel.setLights([{ control: 'Go', rgb: [0,0,0] }])
    }
  }, [manual.phase, manualReady, calibrationOpen, status.session, sending])

  useEffect(() => {
    const keydown = ({ detail }: CustomEvent<PanelInput>) => {
      const key = detail.control
      if (key === 'StopAll') {
        const request = detail.stopRequest
        if (!request) onStop()
        else receiveStop(request)
        return
      }
      if (!available || !document.hasFocus()) return
      if (editPanelField(key)) return
      if (document.activeElement?.closest('input,textarea,select,[contenteditable="true"]')) return
      if (key === 'Info') {
        if (calibrationOpen || document.querySelector('[role="dialog"]:not([data-system-settings]), [role="alertdialog"], [role="menu"], [role="listbox"]')) return
        // 同一帧可能还有业务按键，先让校准页接管输入再处理下一键。
        flushSync(onOpenCalibration)
        return
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      switch (key) {
        case 'Go':
          if (manualReady && !manualSending.current && !document.activeElement?.closest('[data-panel-go-target]')) {
            manualSending.current = true
            setSending(true)
            panel.setLights([{ control:'Go', rgb:[0,0,0] }])
            void go().catch(() => toast.error('手动目标执行失败')).finally(() => {
              manualSending.current = false
              setSending(false)
            })
          }
          return
        case 'Show': onShow(); return
        case 'Control': navigate('control'); return
        case 'Build': if (mode !== 'show' && can('build.view')) navigate('devices'); return
        case 'Program': if (mode !== 'show' && can('action.view')) navigate('sequences'); return
        case 'Save': if (canSave) onSave(); return
        case 'Undo': onUndo(); return
        case 'Redo': onRedo(); return
      }
      if (activeNav !== 'control' || !can('control.run')) return
      if (key === 'PrevPage' && currentPageIndex > 0) prevPage()
      if (key === 'NextPage' && currentPageIndex + 1 < totalPages) nextPage()
      if (key === 'PrevChapter' || key === 'NextChapter') {
        const index = program.chapters.findIndex(chapter => chapter.id === currentChapterId)
        if (index < 0) return
        const chapter = program.chapters[index + (key === 'PrevChapter' ? -1 : 1)]
        if (chapter) setCurrentChapter(chapter.id)
      }
    }
    panel.addEventListener('keydown', keydown)
    return () => panel.removeEventListener('keydown', keydown)
  })

  const label = status.stopBlocked ? '总停待确认' :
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
