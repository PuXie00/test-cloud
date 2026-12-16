// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { PanelApi, PanelInput, PanelStatus } from '@shared/panel/types'
import { TopBar } from '@/app/pages/console/components/TopBar'
import { panel } from '@/app/panel/panel-events'
import { panelLampColor } from '@/app/panel/panel-lights'

const operator = vi.hoisted(() => ({ authenticated: true, locked: false }))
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
vi.mock('@/app/pages/console/hooks/use-program', () => ({ useProgram: () => ({ program: { name: '', chapters: [] } }) }))
vi.mock('@/app/pages/console/hooks/use-console-nav', () => ({ useConsoleNav: () => ({ activeNav: 'control' }) }))
vi.mock('@/app/pages/console/hooks/go-ready-provider', () => ({
  useGoReady: () => ({ state: { phase: 'idle', entries: [] }, plan: {} }),
}))
vi.mock('@/app/pages/console/hooks/plc-runtime-provider', () => ({
  usePlcRuntime: () => ({ systemStatus: { kind: 'normal' } }), usePhysicalPlcSession: () => null,
}))
vi.mock('@/app/pages/console/hooks/axis-motion', () => ({ useAxisMotionLocks: () => ({ setup: null }) }))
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
  const press = (control: string) => act(() => {
    receiveInput({ type: 'keydown', control, value: 1, ...scope })
    receiveInput({ type: 'keyup', control, value: 0, ...scope })
  })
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

it('uses the confirmed hardware switch for the toolbar, settings category and physical Info shortcut', () => {
  render(<TopBar onStop={vi.fn()} />)
  const toolbar = within(screen.getByRole('banner'))
  expect(toolbar.queryByRole('button', { name: /控台配置/ })).toBeNull()
  openSettings()
  expect(screen.getByRole('button', { name: '网络配置' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '控台配置' })).toBeNull()
  status('offline')
  fireEvent.click(screen.getByRole('button', { name: '控台配置' }))
  expect(screen.getByRole('tab', { name: '按键测试', selected: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))

  fireEvent.click(toolbar.getByRole('button', { name: /控台配置 · 面板离线/ }))
  expect(screen.getByRole('dialog', { name: '系统设置' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: '按键测试', selected: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  status('online')
  openSettings()
  const settings = screen.getByRole('dialog', { name: '系统设置' })
  expect(within(settings).getByRole('heading', { name: '当前用户' })).toBeTruthy()
  act(() => receiveInput({ type: 'keydown', control: 'Info', value: 1, ...scope }))
  expect(screen.getAllByRole('dialog')).toEqual([settings])
  expect(within(settings).getByRole('tab', { name: '按键测试', selected: true })).toBeTruthy()
  expect(setDiagnostic.mock.calls).toEqual([[true], [false], [true], [false], [true]])
})

it.each(['lock', 'logout'] as const)('releases panel configuration on %s and leaves it closed when the operator returns', reason => {
  status('offline')
  const view = render(<TopBar onStop={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /控台配置 · 面板离线/ }))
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
