// @vitest-environment jsdom
/**
 * 控制页右栏停在哪个页签、开着还是收起，摇杆、旋钮和耦合、使能、复位、记录键都能操作所选物体。
 * 右栏、手动控制、点动输入和功能键都用真实代码，只替换数据来源和下发接口。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionId } from '../shared/auth/permissions'
import type { PanelMotionFrame } from '../shared/panel/motion'
import type { PanelStatus } from '../shared/panel/types'
import { TestPermissionsProvider } from '../src/app/auth/permissions'
import { DisplayLengthUnitProvider } from '../src/app/project/display-length-unit-provider'
import { usePanelFunctionKeys } from '../src/app/panel/panel-function-keys'
import { panelLampColor } from '../src/app/panel/panel-lights'
import { usePanelMotionInput } from '../src/app/panel/panel-motion'
import { RightTabPanel } from '../src/app/pages/console/components/right-tab-panel/right-tab-panel'
import { GoReadyProvider, useGoReady } from '../src/app/pages/console/hooks/go-ready-provider'
import { ControlLayoutProvider, useControlLayout, type ControlRightTabId } from '../src/app/pages/console/hooks/use-control-layout'
import { forgetJogCoast } from '../src/app/pages/console/hooks/jog-start-throttle'
import { readViewportJogTarget } from '../src/app/pages/console/hooks/viewport-jog-keys'
import type { DeviceSessions } from '../src/app/pages/console/hooks/plc-sessions'
import { testSessions } from '../src/app/pages/console/hooks/plc-sessions.fixture'

const app = vi.hoisted(() => ({
  events: new EventTarget(),
  status: {} as PanelStatus,
  lights: vi.fn(),
  selectedIds: [1],
  snapshots: new Map<number, unknown>(),
  previewId: null as number | null,
  mode: 'rehearsal',
  projectOpen: true,
  hasChapter: true,
  capture: vi.fn(),
  couple: vi.fn(),
  toast: { info: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
  plc: null as unknown as DeviceSessions,
}))

vi.mock('sonner', () => ({ toast: app.toast }))
vi.mock('../src/app/panel/panel-events', () => ({ panel: {
  getStatus: () => app.status, subscribeStatus: () => () => {}, hasConfiguredHardware: () => true, isHardwareEnabled: () => true,
  setLights: app.lights, isKeyLocked: () => !!app.status.keyLocked, isDiagnostic: () => false,
  addEventListener: (type: string, fn: EventListener) => app.events.addEventListener(type, fn),
  removeEventListener: (type: string, fn: EventListener) => app.events.removeEventListener(type, fn),
} }))
vi.mock('../src/app/display/console-displays', () => ({ useConsoleDisplays: () => ({ isTriple: false, views: null }) }))
vi.mock('../src/app/project/use-project', () => ({ useProject: () => ({
  currentProject: app.projectOpen ? { id: 'stage', document: { motion: { actionSequences: [{ id: 7, name: '02 升起' }] } } } : null,
  persistManualJog: vi.fn(),
}) }))
vi.mock('../src/app/pages/console/hooks/use-edit-sequence', () => ({ useEditSequence: () => null }))
vi.mock('../src/app/project/use-project-document', () => ({ useProjectDocument: () => undefined }))
vi.mock('../src/app/pages/console/hooks/use-console-nav', () => ({ useConsoleNav: () => ({ activeNav: 'control' }) }))
vi.mock('../src/app/pages/console/hooks/use-console-mode', () => ({ useConsoleMode: () => ({ mode: app.mode }) }))
vi.mock('../src/app/pages/console/hooks/plc-runtime-provider', () => ({ usePlcSessions: () => app.plc }))
vi.mock('../src/app/pages/console/hooks/use-selection', () => ({ useSelection: () => ({
  selectedId: app.selectedIds[0] ?? null, multiSelectedIds: app.selectedIds,
}) }))
vi.mock('../src/app/pages/console/hooks/use-controlled-objects', () => ({ useControlledObjects: () => ({
  snapshots: [...app.snapshots.values()], getById: (id: number) => app.snapshots.get(id),
}) }))
vi.mock('../src/app/pages/console/hooks/use-project-store', () => ({ useProjectStore: () => ({ objects, motors: [] }) }))
vi.mock('../src/app/pages/console/hooks/use-sequence-preview', () => ({ useSequencePreview: () => ({ sequenceId: app.previewId }) }))
vi.mock('../src/app/pages/console/hooks/use-program', () => ({ useProgram: () => ({
  addCapturedPoseSequence: app.capture, currentChapterId: app.hasChapter ? 'c1' : '', isProgramEmpty: !app.hasChapter,
  program: { chapters: app.hasChapter ? [{ id: 'c1', name: '第一章', items: [] }] : [] },
}) }))
vi.mock('../src/app/pages/console/hooks/use-couple-flow', () => ({ useCoupleFlow: () => ({
  phase: 'idle', busy: false, preview: null, errorMessage: '', reset: vi.fn(),
  handleCouple: app.couple, handleDecouple: vi.fn(), handleConfirmPreview: vi.fn(),
}) }))
vi.mock('../src/app/pages/console/components/program-panel/program-panel', () => ({
  ProgramPanel: () => <><p>节目单</p><input aria-label="节目备注" /><select aria-label="章节"><option>第一章</option></select></>,
}))
vi.mock('../src/app/pages/console/components/right-tab-panel/log-tab/log-tab', () => ({ LogTab: () => <p>日志列表</p> }))
vi.mock('../src/app/pages/console/components/right-tab-panel/detail-tab/detail-tab', () => ({ DetailTab: () => <p>详情页</p> }))

const windows = [window]
const axis = (speed: number) => ({ speed, accelTime: 2, minAngle: -20, maxAngle: 1000, defaultMaxVelocity: 60 })
const objects = [1, 2].map(id => ({
  id, name: `摆动架-0${id}`, controlType: 'dualTiltFourPointSwing', modelRunDirection: 1,
  motionParams: { h: axis(50), p: axis(2), y: axis(2) },
}))
const snapshot = (id: number, over: Record<string, unknown> = {}) => ({
  descriptor: { id, name: `摆动架-0${id}`, type: 'swing', status: 'ready', dimensions: [
    { key: 'height', label: '升降', unit: 'mm' }, { key: 'pitch', label: '摆动 X', unit: '°' }, { key: 'yaw', label: '摆动 Y', unit: '°' },
  ], ...(over.descriptor as object) },
  positions: { h: 100, p: 0, y: 0 }, live: true, modelStatus: 16, ...Object.fromEntries(Object.entries(over).filter(([key]) => key !== 'descriptor')),
})

let receive: (frame: PanelMotionFrame) => void
let layout: ReturnType<typeof useControlLayout>
let go: ReturnType<typeof useGoReady>
let seq = 0
let time = 10_000
let toastId = 0
const jog = vi.fn()
const enableModel = vi.fn(async () => ({ success: true }))
const resetModel = vi.fn(async () => ({ success: true }))

function Panel({ plcOnline = true }: { plcOnline?: boolean }) {
  layout = useControlLayout()
  go = useGoReady()
  usePanelMotionInput(windows, app.mode !== 'show' && !app.status.stopBlocked, app.plc.online, 'control')
  usePanelFunctionKeys(windows, { available: true, plcOnline, status: app.status, calibrationOpen: false, commands: {} })
  return <RightTabPanel collapsed={!layout.rightPanelVisible} />
}
const page = (props: { plcOnline?: boolean; permissions?: readonly PermissionId[] } = {}) => {
  const body = (
    <DisplayLengthUnitProvider initialUnit="mm"><ControlLayoutProvider><GoReadyProvider>
      <Panel plcOnline={props.plcOnline} />
    </GoReadyProvider></ControlLayoutProvider></DisplayLengthUnitProvider>
  )
  return props.permissions ? <TestPermissionsProvider permissions={props.permissions}>{body}</TestPermissionsProvider> : body
}

const TABS: Record<ControlRightTabId, string> = { manual: '手动控制', program: '节目', log: '日志', detail: '详情' }
/** 打开右栏并切到某个页签，或者收起右栏 */
const show = (where: ControlRightTabId | 'collapsed') => {
  act(() => {
    if (layout.rightPanelVisible !== (where !== 'collapsed')) layout.toggleRightPanel()
  })
  if (where !== 'collapsed') fireEvent.click(screen.getByRole('tab', { name: TABS[where] }))
}
async function frame(values: PanelMotionFrame['values'] = [0, 0, 0], held = -1, deltas: PanelMotionFrame['deltas'] = [0, 0]) {
  await act(async () => {
    vi.advanceTimersByTime(50)
    time += 50
    receive({ values, deltas, session: 1, seq: ++seq, consoleId: 'desk', at: Date.now(),
      enabled: [held === 0, held === 1, held === 2], stops: [false, false, false] })
  })
}
const key = (control: string) => act(() => { app.events.dispatchEvent(new CustomEvent('keydown', { detail: { control } })) })
const lamp = (control: string) => app.lights.mock.calls.flatMap(([lights]) => lights)
  .filter((light: { control: string }) => light.control === control).at(-1)?.rgb
const commands = () => jog.mock.calls.map(([request]) => request.type)
const infos = () => app.toast.info.mock.calls.map(([text]) => text)
const warnings = () => [...new Set(app.toast.warning.mock.calls.map(([text]) => text))]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  time += 1000
  vi.spyOn(performance, 'now').mockImplementation(() => time)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  app.status = { state: 'online', session: 1, consoleId: 'desk', stopGeneration: 4 }
  app.plc = testSessions({ 1: [1], 2: [2] }, { 1: {}, 2: {} })
  app.selectedIds = [1]
  app.snapshots = new Map([1, 2].map(id => [id, snapshot(id)]))
  app.previewId = null
  app.mode = 'rehearsal'
  app.projectOpen = true
  app.hasChapter = true
  forgetJogCoast('model', [1, 2])
  app.capture.mockReturnValue({ saved: true, sequenceId: 8, name: '新序列 3', chapterName: '第一章', channelIndex: 0 })
  for (const kind of ['info', 'warning', 'success'] as const) {
    app.toast[kind].mockImplementation((_text: string, options?: { id?: number }) => options?.id ?? ++toastId)
  }
  jog.mockResolvedValue(true)
  vi.stubGlobal('panelApi', { onMotion: (fn: typeof receive) => { receive = fn; return () => {} }, jog, onJogFault: () => () => {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('csocketApi', { enableModel, resetModel, moveTargetModel: vi.fn(), stopModel: vi.fn() })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  jog.mockReset()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe.each(['program', 'log', 'detail', 'collapsed'] as const)('右栏停在 %s', where => {
  it('按下使能先报出对象和最快速度，推了才点动，松开停止并收起提示', async () => {
    render(page())
    show(where)
    await frame()
    await frame(undefined, 0)
    expect(infos()).toEqual(['P 升降 · 摆动架-01 · 最快 50 mm/s'])
    expect(jog).not.toHaveBeenCalled()

    await frame([60, 0, 0], 0)
    expect(jog.mock.calls[0][0]).toMatchObject({ type: 'start', axis: 0, kind: 'model', ids: [1], deviceParams: { 1: { maxSpeed: 50 } } })
    expect(app.toast.dismiss).not.toHaveBeenCalled()
    await frame()
    expect(commands()).toEqual(['start', 'stop'])
    expect(app.toast.dismiss).toHaveBeenCalledWith(app.toast.info.mock.results[0]!.value)
    expect(warnings()).toEqual([])
  })

  it('没按使能转旋钮只调影子，不点动也不弹提示', async () => {
    render(page())
    show(where)
    await frame()
    for (let i = 0; i < 6; i++) await frame(undefined, -1, [1, 0])
    expect(go.state.entries).toEqual([expect.objectContaining({ objectId: '1' })])
    expect(go.state.entries[0]!.target.v2).toBeGreaterThan(0)
    expect(jog).not.toHaveBeenCalled()
    expect([...infos(), ...warnings()]).toEqual([])
  })

  it('使能、复位、耦合先弹确认窗，写明物体，确认后才下发；记录键先取名选位置，确定后才存并说明存到哪', () => {
    render(page())
    show(where)
    for (const control of ['Enable', 'Reset', 'Record']) expect(lamp(control)).toEqual(panelLampColor('available'))
    expect(lamp('Couple')).toEqual(panelLampColor('active')) // 物体已耦合

    key('Enable')
    let dialog = screen.getByRole('alertdialog', { name: '使能 · 摆动架-01' })
    expect(enableModel).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '使能' }))
    expect(enableModel).toHaveBeenCalledWith([expect.objectContaining({ deviceId: 1 })])

    key('Reset')
    dialog = screen.getByRole('alertdialog', { name: '复位 · 摆动架-01' })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(resetModel).not.toHaveBeenCalled()

    key('Couple')
    dialog = screen.getByRole('alertdialog', { name: '耦合 · 摆动架-01' })
    fireEvent.click(within(dialog).getByRole('button', { name: '耦合' }))
    expect(app.couple).toHaveBeenCalledOnce()

    key('Record')
    // 填名字期间设备动了，存的仍是按下那一刻的
    app.snapshots = new Map([1, 2].map(id => [id, snapshot(id, { positions: { h: 900, p: 0, y: 0 } })]))
    const save = within(screen.getByRole('dialog', { name: '保存位姿到节目' }))
    expect(app.capture).not.toHaveBeenCalled()
    fireEvent.change(save.getByRole('textbox', { name: '动作名称' }), { target: { value: '开场位' } })
    fireEvent.click(save.getByRole('button', { name: 'F2' }))
    fireEvent.click(save.getByRole('button', { name: '保存' }))
    const [request, placement] = app.capture.mock.calls[0]!
    expect(request.objectIds).toEqual([1])
    expect(request.poseForObject(1).v1).toBe(100)
    expect(placement).toEqual({ name: '开场位', chapterId: 'c1', channelIndex: 1, beforeEntryId: undefined })
    expect(app.toast.success).toHaveBeenCalledWith('已存为「新序列 3」，加到「第一章」F1', undefined)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('3D 视图里的方向键没有使能键，仍只在手动控制打开时点动', () => {
    render(page())
    show(where)
    expect(readViewportJogTarget()).toBeNull()
    show('manual')
    expect(readViewportJogTarget()?.ArrowUp).toBeTypeOf('function')
    show(where)
    expect(readViewportJogTarget()).toBeNull()
  })
})

describe('手动控制打开着', () => {
  it('照旧可用，不弹提示', async () => {
    render(page())
    show('manual')
    await frame()
    await frame(undefined, 0)
    await frame([60, 0, 0], 0)
    await frame()
    expect(commands()).toEqual(['start', 'stop'])
    key('Record')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(app.capture).not.toHaveBeenCalled()
    key('Record')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(app.capture).toHaveBeenCalledOnce()
    expect([...infos(), ...warnings()]).toEqual([])
  })

  it('用不了时原因写在面板里，按键、推杆都不另外弹', async () => {
    app.previewId = 7
    render(page())
    show('manual')
    for (const control of ['Enable', 'Couple', 'Reset', 'Record']) key(control)
    await frame()
    await frame([60, 0, 0], 0)
    expect(screen.getByText('正在预览「02 升起」，无法操作')).toBeTruthy()
    expect([...infos(), ...warnings()]).toEqual([])
    expect(jog).not.toHaveBeenCalled()
  })

  it('只显示当前页签，藏着的手动控制不占位置、读屏也读不到', () => {
    const { container } = render(page())
    show('program')
    expect(screen.getByText('节目单')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '使能' })).toBeNull()
    expect(container.querySelector<HTMLElement>('[data-panel-manual]')?.hidden).toBe(true)
    show('collapsed')
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByText('节目单')).toBeNull()
    expect(container.querySelector('aside')?.hidden).toBe(true)
    show('manual')
    expect(screen.getByRole('button', { name: '使能' })).toBeTruthy()
    expect(container.querySelector('aside')?.hidden).toBe(false)
  })
})

describe('点动途中', () => {
  const hold = async () => {
    await frame()
    await frame(undefined, 0)
    await frame([60, 0, 0], 0)
    expect(commands()).toEqual(['start'])
  }

  it('切页签、收起右栏都不停，看不到面板时补上对象提示，松开才停', async () => {
    render(page())
    show('manual')
    await hold()
    for (const where of ['program', 'log', 'collapsed', 'manual', 'detail'] as const) {
      show(where)
      await frame([60, 0, 0], 0)
    }
    expect(commands()).not.toContain('stop')
    expect(infos()).toEqual(Array(2).fill('P 升降 · 摆动架-01 · 最快 50 mm/s'))
    await frame()
    expect(commands().filter(type => type === 'stop')).toHaveLength(1)
  })

  it.each(['换选物体', '弹出确认窗', '点进输入框', '切到演出模式'])('%s 立即停，按住不放也不会接着动', async reason => {
    const view = render(page())
    show('program')
    await hold()
    if (reason === '换选物体') app.selectedIds = [2]
    if (reason === '切到演出模式') app.mode = 'show'
    if (reason === '弹出确认窗') key('Enable')
    if (reason === '点进输入框') act(() => screen.getByRole('textbox', { name: '节目备注' }).focus())
    view.rerender(page())
    await frame([60, 0, 0], 0)
    expect(commands().filter(type => type === 'stop')).toHaveLength(1)
    const count = jog.mock.calls.length
    for (let i = 0; i < 12; i++) await frame([60, 0, 0], 0)
    expect(jog).toHaveBeenCalledTimes(count)
  })
})

it('手动控制里设的自定义速度，切走页签、收起右栏后照样生效，不会变回默认', async () => {
  render(page())
  const jogging = () => within(screen.getByRole('group', { name: '点动控制' }))
  show('manual')
  fireEvent.click(jogging().getByRole('checkbox', { name: '默认速度' }))
  const slider = jogging().getAllByRole('slider')[0]!
  slider.focus()
  fireEvent.keyDown(slider, { key: 'Home' })
  show('collapsed')
  await frame()
  await frame(undefined, 0)
  await frame([60, 0, 0], 0)
  expect(jog.mock.calls[0][0]).toMatchObject({ type: 'start', maxSpeed: 0.1, deviceParams: undefined })
  expect(infos()).toEqual(['P 升降 · 摆动架-01 · 最快 0.1 mm/s'])
  await frame()
  show('manual')
  expect(jogging().getByRole('checkbox', { name: '默认速度' }).getAttribute('aria-checked')).toBe('false')
})

it('选了几台时提示写明台数和名字', async () => {
  app.selectedIds = [1, 2]
  render(page())
  show('log')
  await frame()
  await frame(undefined, 1)
  expect(infos()).toEqual(['R 摆动 X · 2 台：摆动架-01、摆动架-02 · 最快 2 °/s'])
})

describe('不能操作时说明原因', () => {
  const push = async () => {
    await frame()
    await frame([60, 0, 0])
  }

  it.each([
    ['没选物体', () => { app.selectedIds = [] }, '请先选择受控物体'],
    ['正在预览节目', () => { app.previewId = 7 }, '正在预览「02 升起」，按「返回」后可操作'],
    ['没有状态数据', () => { app.snapshots.set(1, snapshot(1, { live: undefined })) }, '所选物体没有状态数据，暂不能操作'],
  ])('%s：推摇杆、按键都弹原因，不动设备和影子', async (_name, prepare, reason) => {
    prepare()
    render(page())
    show('program')
    await push()
    expect(warnings()).toEqual([reason])
    expect(app.toast.warning.mock.calls[0]![1]).toMatchObject({ duration: Infinity })
    await frame()
    expect(app.toast.warning).toHaveBeenLastCalledWith(reason, expect.objectContaining({ duration: 3000 }))
    app.toast.warning.mockClear()
    for (const control of _name === '没有状态数据' ? [] : ['Enable', 'Couple', 'Reset', 'Record']) {
      expect(lamp(control)).toEqual(panelLampColor('unavailable'))
      key(control)
      expect(app.toast.warning).toHaveBeenLastCalledWith(reason, { id: 'panel-function-key' })
    }
    expect(jog).not.toHaveBeenCalled()
    expect(go.state.entries).toEqual([])
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(app.capture).not.toHaveBeenCalled()
  })

  it('焦点在输入框、下拉框里：说清怎么离开，离开后立即可用', async () => {
    render(page())
    show('program')
    act(() => screen.getByRole('textbox', { name: '节目备注' }).focus())
    await push()
    key('Enable')
    expect(warnings()).toEqual(['正在输入，按「确定」后再操作'])
    act(() => screen.getByRole('combobox', { name: '章节' }).focus())
    await push()
    expect(warnings().at(-1)).toBe('输入框或选项框还占着焦点，点一下别处再操作')
    act(() => (document.activeElement as HTMLElement).blur())
    await frame()
    await frame(undefined, 0)
    await frame([60, 0, 0], 0)
    expect(commands()).toEqual(['start'])
  })

  it('弹窗开着、正在总停止、键盘锁住：推了不动并说明', async () => {
    const view = render(page())
    show('program')
    key('Reset')
    await push()
    expect(warnings()).toEqual(['先处理打开的窗口或菜单，再操作'])
    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    app.status = { ...app.status, stopBlocked: true }
    view.rerender(page())
    await push()
    key('Enable')
    expect(warnings().slice(1)).toEqual(['正在总停止，结束后再操作'])

    app.status = { ...app.status, stopBlocked: false, keyLocked: true }
    view.rerender(page())
    await push()
    expect(warnings().at(-1)).toBe('键盘已锁，解锁后再操作')
    expect(jog).not.toHaveBeenCalled()
    expect(go.state.entries).toEqual([])
  })

  it('没有章节时调出影子即可打开保存窗口，取消不创建章节，确认才保存影子和通道', async () => {
    app.hasChapter = false
    app.snapshots.set(1, snapshot(1, { live: false, positions: null, descriptor: { status: 'offline' } }))
    render(page({ plcOnline: false }))
    show('manual')
    const button = () => screen.getByRole<HTMLButtonElement>('button', { name: '保存影子位姿' })
    expect(button().disabled).toBe(true)
    expect(screen.queryByText('离线时保存影子，先调出影子')).toBeNull()
    await frame()
    for (let i = 0; i < 4; i++) await frame([60, 0, 0])
    const height = go.state.entries[0]!.target.v1
    expect(button().disabled).toBe(false)
    fireEvent.click(button())
    expect(screen.getByText('保存时新建首个章节')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(app.capture).not.toHaveBeenCalled()
    key('Record')
    fireEvent.click(screen.getByRole('button', { name: 'F2' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(app.capture).toHaveBeenCalledOnce()
    const [request, placement] = app.capture.mock.calls[0]!
    expect(request.poseForObject(1).v1).toBe(height)
    expect(placement).toMatchObject({ createFirstChapter: true, channelIndex: 1 })
    expect(jog).not.toHaveBeenCalled()
  })

  it('无章节且没有节目编排权限时说明不能新建章节的原因', () => {
    app.hasChapter = false
    render(page({ permissions: ['control.manual', 'action.edit'] }))
    show('manual')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '保存当前位姿' }).disabled).toBe(true)
    expect(screen.getByText('新建章节需要节目编排权限')).toBeTruthy()
  })

  it('主控没连上：按键说明未连接，摇杆仍可调离线影子', async () => {
    app.snapshots.set(1, snapshot(1, { live: false, positions: null, descriptor: { status: 'offline' } }))
    render(page({ plcOnline: false }))
    show('log')
    key('Enable')
    expect(warnings()).toEqual(['未连接主控，不能使能'])
    key('Record')
    expect(warnings().at(-1)).toBe('离线时保存影子，先调出影子')
    await frame()
    for (let i = 0; i < 4; i++) await frame([60, 0, 0])
    expect(Math.abs(go.state.entries[0]?.target.v1 ?? 0)).toBeGreaterThan(1)
    key('Record')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(app.toast.success).toHaveBeenCalledOnce()

    // 按下使能时不能说「最快多少」，好像推了就会动
    await frame()
    await frame(undefined, 0)
    expect(infos()).toEqual([])
    await frame([60, 0, 0], 0)
    expect(warnings().at(-1)).toBe('所选物体离线，连上后才能点动')
    expect(jog).not.toHaveBeenCalled()
  })

  it('物体正在跑节目：点动和调影子都被拦住，提示写明是哪台', async () => {
    app.snapshots.set(1, snapshot(1, { modelStatus: 17, descriptor: { status: 'running' } }))
    render(page())
    show('program')
    await frame()
    await frame([60, 0, 0])
    expect(warnings()).toEqual(['摆动架-01 正在运动，停稳后再操作'])
    await frame()
    await frame(undefined, 0)
    await frame([60, 0, 0], 0)
    expect(jog).not.toHaveBeenCalled()
    expect(warnings()).toEqual(['摆动架-01 正在运动，停稳后再操作'])
  })

  it('没有手动运动权限：只能用有权限的键，推摇杆说明没有权限', async () => {
    render(page({ permissions: ['control.device'] }))
    show('program')
    await push()
    expect(warnings()).toEqual(['当前账号没有手动运动权限'])
    key('Enable')
    expect(screen.getByRole('alertdialog', { name: '使能 · 摆动架-01' })).toBeTruthy()
    for (const control of ['Couple', 'Record']) expect(lamp(control)).toEqual(panelLampColor('unavailable'))
  })

  it('切到别的软件、控制台没有焦点时不出声，也不动设备和影子', async () => {
    app.selectedIds = []
    render(page())
    show('program')
    vi.mocked(document.hasFocus).mockReturnValue(false)
    await push()
    await frame()
    await frame([60, 0, 0], 0)
    expect(app.toast.warning.mock.calls.map(([text]) => text)).not.toContain('请先选择受控物体')
    expect(jog).not.toHaveBeenCalled()
    expect(go.state.entries).toEqual([])
  })

  it('没存成留在弹窗里说明原因', () => {
    app.capture.mockReturnValue({ saved: false, reason: '所选章节已不存在' })
    render(page())
    show('detail')
    key('Record')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(screen.getByRole('alert').textContent).toBe('没有保存：所选章节已不存在')
    expect(app.toast.success).not.toHaveBeenCalled()
  })
})

it('连续点按使能，每次都用新的提示；拧旋钮时同一条原因不重复弹', async () => {
  render(page())
  show('program')
  await frame()
  for (let i = 0; i < 3; i++) {
    await frame(undefined, 0)
    await frame()
  }
  const ids = app.toast.info.mock.results.map(result => result.value)
  expect(new Set(ids).size).toBe(3)
  expect(app.toast.info.mock.calls.every(([, options]) => options.id === undefined)).toBe(true)
  expect(app.toast.dismiss.mock.calls.map(([id]) => id)).toEqual(ids)

  app.previewId = 7
  show('log')
  app.toast.warning.mockClear()
  for (let i = 0; i < 8; i++) await frame(undefined, -1, [i % 2, 0])
  expect(new Set(app.toast.warning.mock.results.map(result => result.value)).size).toBe(1)
})

it('还没打开工程就进了控制页：藏着的手动控制不报错，推摇杆提示先选物体', async () => {
  app.projectOpen = false
  app.selectedIds = []
  app.snapshots = new Map()
  render(page())
  await frame()
  await frame([60, 0, 0])
  key('Record')
  expect(warnings()).toEqual(['请先选择受控物体'])
  expect(app.capture).not.toHaveBeenCalled()
})

it('演出模式、没有任何手动权限时不挂手动控制，摇杆和按键都不起作用', async () => {
  const view = render(page())
  show('program')
  app.mode = 'show'
  view.rerender(page())
  await frame()
  await frame(undefined, 0)
  await frame([60, 0, 0], 0)
  key('Enable')
  expect(view.container.querySelector('[data-panel-manual]')).toBeNull()
  await frame()

  app.mode = 'rehearsal'
  view.rerender(page())
  cleanup()
  const other = render(page({ permissions: ['control.run'] }))
  show('program')
  await frame()
  await frame(undefined, 0)
  await frame([60, 0, 0], 0)
  key('Enable')
  expect(other.container.querySelector('[data-panel-manual]')).toBeNull()
  expect(jog).not.toHaveBeenCalled()
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect([...infos(), ...warnings()]).toEqual([])
})

