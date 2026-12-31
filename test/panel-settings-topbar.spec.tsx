// @vitest-environment jsdom
import type { ReactElement } from 'react'
import { useState } from 'react'
import { act, cleanup, fireEvent, render as renderUI, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { PanelApi, PanelInput, PanelStatus } from '@shared/panel/types'
import { TopBar } from '@/app/pages/console/components/TopBar'
import { ConsoleFooter } from '@/app/pages/console/components/footer/console-footer'
import { ExternalSignalDialog } from '@/app/pages/console/components/external-signals/external-signal-dialog'
import { SignalsContext, useExternalSignals } from '@/app/pages/console/hooks/external-signals'
import { ControlLayoutProvider, useControlLayout } from '@/app/pages/console/hooks/use-control-layout'
import { panel } from '@/app/panel/panel-events'
import { panelLampColor } from '@/app/panel/panel-lights'

const operator = vi.hoisted(() => ({ authenticated: true, locked: false }))
const noSessions = vi.hoisted(() => ({ online: false, keyOf: () => null }))
vi.mock('@/app/auth/use-auth', () => ({ useAuth: () => ({ isAuthenticated: operator.authenticated }) }))
vi.mock('@/app/pages/console/hooks/use-console-mode', () => ({
  useConsoleMode: () => ({ mode: 'rehearsal', isLocked: operator.locked }),
}))
vi.mock('@/app/pages/console/components/login-overlay/console-login-context', () => ({
  useConsoleLogin: () => ({ switchUserOpen: false }),
}))
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@/app/license/use-license', () => ({ useLicense: () => ({ state: { info: null } }) }))
vi.mock('@/app/project/use-project', () => ({ useProject: () => ({}) }))
vi.mock('@/app/pages/console/hooks/use-project-store', () => ({ useProjectStore: () => ({ plcs: [] }) }))
vi.mock('@/app/pages/console/hooks/use-log-stream', () => ({ useLogStream: () => ({ latest: null }) }))
vi.mock('@/app/pages/console/hooks/use-program', () => ({ useProgram: () => ({ program: { name: '', chapters: [] } }) }))
vi.mock('@/app/pages/console/hooks/use-console-nav', () => ({ useConsoleNav: () => ({ activeNav: 'control' }) }))
vi.mock('@/app/pages/console/hooks/go-ready-provider', () => ({
  useGoReady: () => ({ state: { phase: 'idle', entries: [] }, plan: {}, goBlock: () => null }),
}))
vi.mock('@/app/pages/console/hooks/plc-runtime-provider', () => ({
  usePlcRuntime: () => ({ summary: { plcs: [] }, sessions: noSessions }), usePlcSessions: () => noSessions,
}))
vi.mock('@/app/pages/console/hooks/axis-motion', () => ({
  useSetupMotionLock: () => null, useAxisMotion: () => ({ movingAxisIds: [] }),
}))
vi.mock('@/app/pages/console/components/action-builder/use-action-builder', () => ({ useActionBuilder: () => ({}) }))
vi.mock('@/app/pages/console/hooks/use-save-project', () => ({ useSaveProject: () => vi.fn() }))
vi.mock('@/app/pages/console/hooks/project-leave-guard-provider', () => ({ useConfirmProjectLeave: () => vi.fn() }))
vi.mock('@/app/pages/console/components/drive-debug/alignment-checklist/alignment-checklist-provider', () => ({
  useAlignmentChecklist: () => ({ allConfirmed: true }),
}))
vi.mock('@/app/pages/console/components/drive-debug/alignment-checklist/alignment-checklist-dialog', () => ({ AlignmentChecklistDialog: () => null }))
vi.mock('@/app/pages/console/components/system-status/system-status-popover', () => ({ SystemStatusPopover: () => null }))
vi.mock('@/app/pages/console/components/operation-log/operation-log-dialog', () => ({ OperationLogDialog: () => null }))
vi.mock('@/app/pages/console/components/permissions/permissions-dialog', () => ({ PermissionsDialog: () => null }))
vi.mock('@/app/pages/console/components/hot-standby/hot-standby-dialog', () => ({ HotStandbyDialog: () => null }))
vi.mock('@/app/pages/console/components/hot-standby/hot-standby-pill', () => ({ HotStandbyPill: () => null }))
vi.mock('@/app/components/project-center', () => ({ ProjectCenterDialog: () => null }))
vi.mock('@/app/pages/console/components/system-settings/panels/user-panel', () => ({ UserPanel: () => <h2>当前用户</h2> }))

let receiveStatus: (status: PanelStatus) => void
let receiveInput: (input: PanelInput) => void
const setDiagnostic = vi.fn()
const scope = { session: 1, consoleId: 'desk' }
const status = (state: PanelStatus['state']) => act(() => receiveStatus({ state, ...scope, keyLocked: false }))
const render = (ui: ReactElement) => renderUI(ui, { wrapper: ControlLayoutProvider })
const press = (control: string) => act(() => {
  receiveInput({ type: 'keydown', control, value: 1, ...scope })
  receiveInput({ type: 'keyup', control, value: 0, ...scope })
})
const openSettings = () => {
  fireEvent.click(screen.getByRole('button', { name: '打开应用菜单' }))
  fireEvent.click(screen.getByRole('button', { name: '系统设置' }))
}

beforeAll(() => {
  window.panelApi = {
    getStatus: async () => ({ state: 'disabled', ...scope }),
    onStatus: fn => { receiveStatus = fn; return () => {} },
    onInput: fn => { receiveInput = fn; return () => {} },
    setLights: vi.fn(), setDiagnostic, getDiagnostics: async () => null,
    getStopResult: async () => false, setStopTargets: vi.fn(), startFirmwareUpgrade: async () => false,
  } satisfies PanelApi
  panel.connect()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
beforeEach(() => {
  status('disabled')
  setDiagnostic.mockClear()
  operator.authenticated = true
  operator.locked = false
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
afterAll(() => { delete window.panelApi; vi.unstubAllGlobals() })

it('keeps Show pending until the operator decides and lets Return cancel the actual dialog', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(0)
  status('online')
  render(<TopBar onStop={vi.fn()} />)
  press('Show')
  expect(screen.getByRole('alertdialog', { name: '进入演出模式' })).toBeTruthy()
  press('Enter')
  expect(screen.getByRole('alertdialog', { name: '进入演出模式' })).toBeTruthy()
  await act(async () => {})
  const lights = vi.mocked(window.panelApi!.setLights).mock.lastCall?.[0]
  expect(lights).toContainEqual({ control: 'Show', rgb: panelLampColor('pending') })
  press('Escape')
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('单屏底栏统计已建与生效数量，底栏和应用菜单打开同一个外部信号弹窗', () => {
  function Console() {
    const [open, setOpen] = useState(false)
    const base = useExternalSignals()
    const target = { programId: 'p', chapterId: 'c', entryId: 'e', sequenceId: 2 }
    const rule = { ruleId: 1, type: 'timecode' as const, condition: { timecode: '00:00:00:01', fps: 24 }, enabled: true, target }
    return <SignalsContext.Provider value={{
      ...base, open, setOpen, status: 'synced', rules: [rule, { ...rule, ruleId: 2, enabled: false }],
      targets: [{ target, program: '晚会', chapter: '第一幕', channel: 'F1', order: 1, name: '升台', state: '未准备' }],
    }}>
      <TopBar onStop={vi.fn()} /><ConsoleFooter /><ExternalSignalDialog />
    </SignalsContext.Provider>
  }
  render(<Console />)
  const footer = within(screen.getByRole('contentinfo'))
  expect(footer.getByLabelText('时码').textContent).toContain('--:--:--:--')
  fireEvent.click(footer.getByRole('button', { name: /外部信号 2 条.*1 已生效/ }))
  const dialog = screen.getByRole('dialog', { name: '外部信号配置' })
  expect(within(dialog).getAllByText('升台')).toHaveLength(2)
  fireEvent.click(within(dialog).getAllByRole('button', { name: '关闭' })[0])
  fireEvent.click(screen.getByRole('button', { name: '打开应用菜单' }))
  fireEvent.click(screen.getByText('外部信号配置'))
  expect(screen.getByRole('dialog', { name: '外部信号配置' })).toBeTruthy()
})

it('面板状态只在外部信号左侧显示图标，点击不打开设置', () => {
  render(<><TopBar onStop={vi.fn()} /><ConsoleFooter /></>)
  const footer = within(screen.getByRole('contentinfo'))
  expect(footer.queryByRole('img')).toBeNull()
  status('offline')
  const toolbar = within(screen.getByRole('banner'))
  expect(toolbar.queryByRole('button', { name: /控台配置/ })).toBeNull()
  expect(toolbar.queryByLabelText('面板离线')).toBeNull()
  const icon = footer.getByRole('img', { name: '面板离线' })
  expect(footer.getByRole('button', { name: /外部信号/ }).previousElementSibling).toBe(icon)
  expect(icon.classList.contains('text-warning')).toBe(true)
  expect(icon.closest('button, a, [tabindex]')).toBeNull()
  expect(footer.queryByText('面板离线')).toBeNull()
  fireEvent.click(icon)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(setDiagnostic).not.toHaveBeenCalled()
})

it.each([
  { keyLocked: false, label: '面板在线' },
  { keyLocked: true, label: '面板已锁' },
])('总停前后及等待期间底栏「$label」图标保持绿色', ({ keyLocked, label }) => {
  render(<ConsoleFooter />)
  for (const stopBlocked of [false, true, false]) {
    act(() => receiveStatus({ ...scope, state: 'online', keyLocked, stopBlocked }))
    const icon = screen.getByRole('img', { name: label })
    expect(icon.classList.contains('text-show')).toBe(true)
    expect(icon.classList.contains('text-warning')).toBe(false)
    expect(screen.queryByText(label)).toBeNull()
  }
})

it('实体 Info 与控制页监控开关共用显隐状态，键灯随两种操作同步', async () => {
  const MonitorToggle = () => {
    const { monitorPanelVisible, toggleMonitorPanel } = useControlLayout()
    return <button aria-pressed={monitorPanelVisible} onClick={toggleMonitorPanel}>监控</button>
  }
  status('online')
  render(<><TopBar onStop={vi.fn()} /><MonitorToggle /></>)
  const expectMonitor = async (visible: boolean) => {
    await act(async () => {})
    expect(screen.getByRole('button', { name: '监控', pressed: visible })).toBeTruthy()
    expect(vi.mocked(window.panelApi!.setLights).mock.lastCall?.[0]).toContainEqual({
      control: 'Info', rgb: panelLampColor(visible ? 'active' : 'available'),
    })
  }
  await expectMonitor(true)
  press('Info')
  await expectMonitor(false)
  press('Info')
  await expectMonitor(true)
  fireEvent.click(screen.getByRole('button', { name: '监控' }))
  await expectMonitor(false)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(setDiagnostic).not.toHaveBeenCalled()
})

it('控台配置仍可从系统设置进入，实体 Info 不切换设置页', () => {
  render(<TopBar onStop={vi.fn()} />)
  const toolbar = within(screen.getByRole('banner'))
  expect(toolbar.queryByRole('button', { name: /控台配置/ })).toBeNull()
  openSettings()
  expect(screen.getByRole('button', { name: '网络配置' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '控台配置' })).toBeNull()
  status('offline')
  fireEvent.click(screen.getByRole('button', { name: '控台配置' }))
  expect(screen.getByRole('region', { name: '自检' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))

  status('online')
  openSettings()
  const settings = screen.getByRole('dialog', { name: '系统设置' })
  expect(within(settings).getByRole('heading', { name: '当前用户' })).toBeTruthy()
  press('Info')
  expect(screen.getAllByRole('dialog')).toEqual([settings])
  expect(within(settings).getByRole('heading', { name: '当前用户' })).toBeTruthy()
  expect(within(settings).queryByRole('region', { name: '自检' })).toBeNull()
  expect(setDiagnostic.mock.calls).toEqual([[true], [false]])
})

it.each(['lock', 'logout'] as const)('releases panel configuration on %s and leaves it closed when the operator returns', reason => {
  status('offline')
  const view = render(<TopBar onStop={vi.fn()} />)
  openSettings()
  fireEvent.click(screen.getByRole('button', { name: '控台配置' }))
  expect(setDiagnostic).toHaveBeenLastCalledWith(true)
  operator.locked = reason === 'lock'
  operator.authenticated = reason !== 'logout'
  view.rerender(<TopBar onStop={vi.fn()} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(setDiagnostic).toHaveBeenLastCalledWith(false)
  operator.locked = false
  operator.authenticated = true
  view.rerender(<TopBar onStop={vi.fn()} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  openSettings()
  expect(screen.getByRole('heading', { name: '当前用户' })).toBeTruthy()
})
