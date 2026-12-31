// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConsolePanelControls } from '../src/app/panel/console-panel-controls'
import type { PanelStatus } from '../shared/panel/types'
import { KeySnapshots } from '../shared/panel/mapping'
import { panel } from '../src/app/panel/panel-events'
import { panelLampColor } from '../src/app/panel/panel-lights'
import type { DeviceSessions } from '../src/app/pages/console/hooks/plc-sessions'
import { testSessions } from '../src/app/pages/console/hooks/plc-sessions.fixture'

const context = vi.hoisted(() => ({
  status:{ state:'online', session:1, consoleId:'desk', keyLocked:false } as PanelStatus,
  go:vi.fn(async () => {}), navigate:vi.fn(), setCurrentChapter:vi.fn(), chapter:'1',
  activeNav:'control', toggleMonitorPanel:vi.fn(),
  views:null as {workspace:{view:Window},panel:{view:Window}} | null,
  manual:true, permitted:true, switchUser:false, logoutInPlace:vi.fn(async () => {}),
  plc:null as unknown as DeviceSessions,
}))
const events = new EventTarget()
vi.mock('../src/app/panel/panel-events', () => ({panel:{
  getStatus:()=>context.status, subscribeStatus:()=>()=>{}, setLights:vi.fn(), setSelectInputFocused:vi.fn(),
  isKeyLocked:()=>!!context.status.keyLocked, isDiagnostic:()=>false,
  runLockLogout:(logout:()=>Promise<void>)=>logout(),
  addEventListener:(type:string,fn:EventListener)=>events.addEventListener(type,fn),
  removeEventListener:(type:string,fn:EventListener)=>events.removeEventListener(type,fn),
}}))
vi.mock('@/app/auth/use-auth',()=>({useAuth:()=>({isAuthenticated:true})}))
vi.mock('@/app/display/console-displays',()=>({useConsoleDisplays:()=>({views:context.views,isTriple:!!context.views})}))
vi.mock('@/app/project/use-project',()=>({useProject:()=>({currentProject:{name:'测试工程'}})}))
vi.mock('@/app/auth/permissions',()=>({usePermissions:()=>({can:()=>context.permitted})}))
vi.mock('@/app/pages/console/hooks/use-console-mode',()=>({useConsoleMode:()=>({mode:'rehearsal',isLocked:false})}))
vi.mock('@/app/pages/console/hooks/use-console-nav',()=>({useConsoleNav:()=>({activeNav:context.activeNav,navigate:context.navigate})}))
vi.mock('@/app/pages/console/hooks/use-control-layout',()=>({useControlLayout:()=>({
  monitorPanelVisible:true,toggleMonitorPanel:context.toggleMonitorPanel,
})}))
vi.mock('@/app/pages/console/hooks/use-program',()=>({useProgram:()=>({
  program:{chapters:[{id:'1'},{id:'2'}]}, currentChapterId:context.chapter,setCurrentChapter:context.setCurrentChapter,
})}))
vi.mock('@/app/pages/console/hooks/go-ready-provider',()=>({useGoReady:()=>({
  state:{phase:context.manual?'armed':'idle',entries:context.manual?[{objectId:'5',dispatched:false}]:[]},plan:{},go:context.go,goBlock:()=>null,
})}))
vi.mock('@/app/pages/console/hooks/plc-runtime-provider',()=>({usePlcSessions:()=>context.plc}))
vi.mock('@/app/pages/console/components/login-overlay/console-login-context',()=>({useConsoleLogin:()=>({
  switchUserOpen:context.switchUser, logoutInPlace:context.logoutInPlace,
})}))

const key = (control:string) => act(()=>{ events.dispatchEvent(new CustomEvent('keydown',{ detail:{control, type:'keydown',value:1,session:1,consoleId:'desk'} })) })
const release = (control: string) => act(() => { events.dispatchEvent(new CustomEvent('keyup', { detail: { control } })) })
const lamp = (control: string) => vi.mocked(panel.setLights).mock.calls.flatMap(([lights]) => lights)
  .filter(light => light.control === control).at(-1)?.rgb
const props = {
  onStop:vi.fn(),onUndo:vi.fn(),onRedo:vi.fn(),onShow:vi.fn(),onSave:vi.fn(),
  calibrationOpen:false,canUndo:true,canRedo:true,canSave:true,
}
beforeEach(()=>{
  vi.clearAllMocks()
  context.status={state:'online',session:1,consoleId:'desk',keyLocked:false}
  context.activeNav='control'
  context.plc=testSessions({1:[5],2:[6]},{1:{},2:{}})
  context.manual=true; context.permitted=true; context.switchUser=false; context.views=null; context.chapter='1'
  vi.spyOn(document,'hasFocus').mockReturnValue(true)
})
afterEach(()=>{cleanup(); delete context.status.pendingStop; delete window.panelApi; vi.restoreAllMocks(); vi.useRealTimers(); document.body.replaceChildren()})

it('实体 Info 仅在控制页切换监控，编辑字段和弹窗期间不响应', () => {
  context.permitted = false
  const view = render(<ConsolePanelControls {...props} />)
  for (const page of ['devices', 'sequences']) {
    context.activeNav = page
    view.rerender(<ConsolePanelControls {...props} />)
    key('Info')
    expect(lamp('Info')).toEqual(panelLampColor('unavailable'))
  }
  expect(context.toggleMonitorPanel).not.toHaveBeenCalled()
  expect(context.navigate).not.toHaveBeenCalled()
  context.activeNav = 'control'
  view.rerender(<ConsolePanelControls {...props} />)
  key('Info')
  release('Info')
  expect(context.toggleMonitorPanel).toHaveBeenCalledOnce()

  const field = document.body.appendChild(document.createElement('input'))
  field.focus()
  key('Info')
  field.blur()
  const confirm = document.createElement('div')
  confirm.setAttribute('role', 'alertdialog')
  document.body.append(confirm)
  key('Info')
  expect(context.toggleMonitorPanel).toHaveBeenCalledOnce()
})

it('blocks the Info shortcut when hardware is disabled, offline or switching users', () => {
  context.status = { state: 'disabled', session: 0, consoleId: '' }
  const view = render(<ConsolePanelControls {...props} />)
  expect(screen.queryByRole('button', { name: /控台配置/ })).toBeNull()
  key('Info')
  expect(context.toggleMonitorPanel).not.toHaveBeenCalled()
  context.status = { state: 'offline', session: 0, consoleId: 'desk' }
  view.rerender(<ConsolePanelControls {...props} />)
  key('Info')
  expect(context.toggleMonitorPanel).not.toHaveBeenCalled()
  context.status = { ...context.status, state: 'online' }
  context.switchUser = true
  view.rerender(<ConsolePanelControls {...props} />)
  key('Info')
  expect(context.toggleMonitorPanel).not.toHaveBeenCalled()
})

it('只在正常登录的同一操作会话内快速回扭才原地退出', () => {
  const view = render(<ConsolePanelControls {...props} />)
  const turn = (locked: boolean, lockChangedAtMs: number, calibrationOpen = false) => {
    context.status = { ...context.status, keyLocked: locked }
    view.rerender(<ConsolePanelControls {...props} calibrationOpen={calibrationOpen} />)
    const type = locked ? 'keydown' : 'keyup'
    act(() => { events.dispatchEvent(new CustomEvent(type, { detail: {
      control: 'KeyboardLock', type, value: locked ? 1 : 0, session: 1, consoleId: 'desk', lockChangedAtMs,
    } })) })
  }
  turn(true, 100, true)
  turn(false, 300, true)
  turn(true, 500)
  context.switchUser = true
  view.rerender(<ConsolePanelControls {...props} />)
  context.switchUser = false
  turn(false, 800)
  expect(context.logoutInPlace).not.toHaveBeenCalled()
  turn(true, 1000)
  turn(false, 1800)
  expect(context.logoutInPlace).toHaveBeenCalledOnce()
  expect(props.onStop).not.toHaveBeenCalled()
})

it('lights the lock indicator while the physical key switch blocks ordinary controls', () => {
  context.status = { ...context.status, keyLocked: true }
  const view = render(<ConsolePanelControls {...props} />)
  expect(panel.setLights).toHaveBeenCalledWith(expect.arrayContaining([
    { control: 'KeyboardLock', rgb: panelLampColor('active') }, { control: 'Info', rgb: panelLampColor('unavailable') },
  ]))
  key('StopAll')
  expect(props.onStop).toHaveBeenCalledOnce()
  expect(lamp('StopAll')).toEqual(panelLampColor('pressed'))
  release('StopAll')
  expect(lamp('StopAll')).toEqual(panelLampColor('available'))
  context.status = { ...context.status, keyLocked: false }
  view.rerender(<ConsolePanelControls {...props} />)
  expect(panel.setLights).toHaveBeenCalledWith(expect.arrayContaining([
    { control: 'KeyboardLock', rgb: panelLampColor('unavailable') }, { control: 'Info', rgb: panelLampColor('active') },
  ]))
})

it('follows the available action, held edge, telemetry and confirmation dialog with the same physical lamp', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(0)
  const run = vi.fn()
  const view = render(<>
    <ConsolePanelControls {...props} />
    <div role="listbox" aria-label="动作序列库列表" />
    <button data-panel-command="Couple" onClick={run}>耦合</button>
  </>)
  const button = screen.getByRole('button', { name: '耦合' })
  expect(lamp('Couple')).toEqual(panelLampColor('available'))
  key('Couple')
  expect(run).toHaveBeenCalledOnce()
  expect(lamp('Couple')).toEqual(panelLampColor('pressed'))
  release('Couple')
  await act(async () => { button.dataset.panelState = 'warning' })
  expect(lamp('Couple')).toEqual(panelLampColor('warning'))
  await act(async () => { button.dataset.panelState = 'active' })
  expect(lamp('Couple')).toEqual(panelLampColor('active'))
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'alertdialog')
  dialog.dataset.panelPendingCommand = 'Couple'
  await act(async () => { document.body.append(dialog) })
  expect(lamp('Couple')).toEqual(panelLampColor('pending'))
  expect(lamp('NextPage')).toEqual(panelLampColor('unavailable'))
  expect(lamp('Escape')).toEqual(panelLampColor('available'))
  await act(async () => { dialog.dataset.panelEscapeDisabled = '' })
  expect(lamp('Escape')).toEqual(panelLampColor('unavailable'))
  key('Couple')
  key('Go')
  expect(run).toHaveBeenCalledOnce()
  expect(context.go).not.toHaveBeenCalled()
  await act(async () => { dialog.remove(); button.setAttribute('disabled', '') })
  expect(lamp('Couple')).toEqual(panelLampColor('unavailable'))
  key('Couple')
  expect(run).toHaveBeenCalledOnce()
  view.unmount()
})

it('blocks drive commands while waiting for a total stop and keeps the editing keys available', () => {
  vi.spyOn(Date, 'now').mockReturnValue(0)
  const enable = vi.fn()
  context.status.stopBlocked = true
  render(<><ConsolePanelControls {...props} saving />
    <button data-panel-command="Enable" onClick={enable}>使能</button></>)
  key('Enable'); key('Save'); key('Undo')
  expect(enable).not.toHaveBeenCalled()
  expect(props.onSave).not.toHaveBeenCalled()
  expect(props.onUndo).toHaveBeenCalledOnce()
  expect(lamp('Enable')).toEqual(panelLampColor('unavailable'))
  expect(lamp('Save')).toEqual(panelLampColor('pending'))
  expect(lamp('StopAll')).toEqual(panelLampColor('pending'))
  key('StopAll')
  expect(props.onStop).toHaveBeenCalledOnce()
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('resolves identical drive buttons by the focused display and never guesses between remote selections', () => {
  const displays = [0, 1].map(() => document.body.appendChild(document.createElement('iframe')).contentWindow!)
  const [workspace, lower] = displays
  context.views = { workspace: { view: workspace }, panel: { view: lower } }
  let focused: Window = window
  for (const view of [window, ...displays]) vi.spyOn(view.document, 'hasFocus').mockImplementation(() => view === focused)
  const buttons = displays.map(view => {
    const button = view.document.body.appendChild(view.document.createElement('button'))
    button.dataset.panelCommand = 'Enable'
    button.onclick = vi.fn()
    return button
  })
  render(<ConsolePanelControls {...props} />)
  key('Enable')
  expect(lamp('Enable')).toEqual(panelLampColor('unavailable'))
  buttons[1].hidden = true
  key('Enable')
  expect(buttons[0].onclick).not.toHaveBeenCalled()
  buttons[1].hidden = false
  focused = lower
  buttons[1].disabled = true
  key('Enable')
  expect(buttons[0].onclick).not.toHaveBeenCalled()
  expect(buttons[1].onclick).not.toHaveBeenCalled()
  buttons[1].disabled = false
  key('Enable')
  expect(buttons[1].onclick).toHaveBeenCalledOnce()
})

it('控制页的手动控制藏着或在另一块屏上，耦合、使能、复位、记录键照样按到它；有两份时不猜', async () => {
  const displays = [0, 1].map(() => document.body.appendChild(document.createElement('iframe')).contentWindow!)
  context.views = { workspace: { view: displays[0] }, panel: { view: displays[1] } }
  for (const view of [window, ...displays]) vi.spyOn(view.document, 'hasFocus').mockImplementation(() => view === window)
  const mount = (view: Window) => {
    const root = view.document.body.appendChild(view.document.createElement('div'))
    root.dataset.panelManual = 'true'
    const run = vi.fn()
    for (const command of ['Couple', 'Enable', 'Reset', 'Record', 'Focus']) {
      const button = root.appendChild(view.document.createElement('button'))
      button.dataset.panelCommand = command
      button.onclick = () => run(command)
    }
    return { root, run }
  }
  const { root, run } = mount(displays[1])
  render(<ConsolePanelControls {...props} />)
  const press = (...controls: string[]) => {
    run.mockClear()
    for (const control of controls) { key(control); release(control) }
    return run.mock.calls.flat()
  }
  for (const hidden of [false, true]) {
    root.hidden = hidden
    expect(press('Couple', 'Enable', 'Reset', 'Record', 'Focus')).toEqual(['Couple', 'Enable', 'Reset', 'Record'])
  }
  const own = document.body.appendChild(document.createElement('button'))
  own.dataset.panelCommand = 'Enable'
  own.onclick = vi.fn()
  expect(press('Enable')).toEqual([])
  expect(own.onclick).toHaveBeenCalledOnce()
  own.remove()
  expect(lamp('Enable')).toEqual(panelLampColor('available'))
  await act(async () => { mount(window).root.hidden = true })
  expect(press('Couple', 'Enable', 'Reset', 'Record')).toEqual([])
  expect(lamp('Enable')).toEqual(panelLampColor('unavailable'))
})

it('keeps Return inside the overlay and reserves P/R/Y and Talk for calibration', () => {
  const cancel = vi.fn()
  const background = vi.fn()
  render(<><ConsolePanelControls {...props} />
    <input aria-label="后台字段" onKeyDown={background} />
    <div role="dialog" onKeyDown={event => { if (event.key === 'Escape') cancel() }} /></>)
  screen.getByRole('textbox').focus()
  key('Escape')
  expect(cancel).toHaveBeenCalledOnce()
  expect(background).not.toHaveBeenCalled()
  for (const control of ['V1Enable','V2Enable','V3Enable','V1Stop','V2Home','V2Stop','V3Home','V3Stop','Talk']) {
    key(control)
    expect(lamp(control)).toBeUndefined()
  }
  expect(context.go).not.toHaveBeenCalled()
})

it('routes manual GO only with a visible target and never alongside a selected programme slot', async () => {
  render(<ConsolePanelControls {...props} />)
  expect(screen.getByText(/执行目标/)).toBeTruthy()
  const target = document.createElement('button')
  target.setAttribute('data-panel-go-target','f1'); document.body.append(target); target.focus()
  key('Go')
  expect(context.go).not.toHaveBeenCalled()
  target.blur()
  await act(async()=>{ key('Go'); key('Go'); await Promise.resolve() })
  expect(context.go).toHaveBeenCalledTimes(1)
})

it('pulses only pending keys together and releases GO to the channel when manual control ends', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(0)
  let finish!: () => void
  context.go.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const view = render(<ConsolePanelControls {...props} saving />)
  expect(lamp('Go')).toEqual(panelLampColor('active'))
  key('Go')
  release('Go')
  expect(lamp('Go')).toEqual(panelLampColor('pending'))
  expect(vi.getTimerCount()).toBe(1)
  act(() => vi.advanceTimersByTime(400))
  const pulse = panelLampColor('pending', 400)
  expect(pulse).not.toEqual(panelLampColor('pending', 0))
  expect(panel.setLights).toHaveBeenLastCalledWith([
    { control: 'Save', rgb: pulse }, { control: 'Go', rgb: pulse },
  ])
  await act(async () => { finish() })
  view.rerender(<ConsolePanelControls {...props} />)
  expect(lamp('Go')).toEqual(panelLampColor('active'))
  expect(vi.getTimerCount()).toBe(0)
  context.manual = false
  view.rerender(<ConsolePanelControls {...props} />)
  expect(lamp('Go')).toEqual(panelLampColor('unavailable'))
  vi.mocked(panel.setLights).mockClear()
  key('Go')
  key('Undo')
  expect(lamp('Go')).toBeUndefined()
  expect(context.go).toHaveBeenCalledOnce()
})

it('restores the prepared manual GO lamp when the settings dialog closes without a focus event', async () => {
  const settings = document.createElement('div')
  settings.setAttribute('role', 'dialog')
  document.body.append(settings)
  render(<ConsolePanelControls {...props} />)
  expect(lamp('Go')).toEqual(panelLampColor('unavailable'))
  await act(async () => { settings.remove() })
  expect(lamp('Go')).toEqual(panelLampColor('active'))
})

it('respects operator permissions and a login overlay, while keeping StopAll available', () => {
  context.permitted=false
  const view=render(<ConsolePanelControls {...props} />)
  key('NextPage'); key('NextChapter'); key('Go')
  expect(context.setCurrentChapter).not.toHaveBeenCalled()
  expect(context.go).not.toHaveBeenCalled()
  context.permitted=true
  view.rerender(<ConsolePanelControls {...props} />)
  key('NextPage'); key('NextChapter')
  expect(context.setCurrentChapter).toHaveBeenCalledTimes(2)
  expect(context.setCurrentChapter).toHaveBeenCalledWith('2')
  key('PrevPage')
  expect(context.setCurrentChapter).toHaveBeenCalledTimes(2)
  context.chapter='2'
  view.rerender(<ConsolePanelControls {...props} />)
  key('NextPage'); key('NextChapter')
  expect(context.setCurrentChapter).toHaveBeenCalledTimes(2)
  key('PrevPage'); key('PrevChapter')
  expect(context.setCurrentChapter).toHaveBeenCalledTimes(4)
  expect(context.setCurrentChapter).toHaveBeenLastCalledWith('1')
  context.switchUser=true
  view.rerender(<ConsolePanelControls {...props} />)
  key('Show'); key('StopAll')
  expect(props.onShow).not.toHaveBeenCalled()
  expect(props.onStop).toHaveBeenCalledTimes(1)
})

it('routes the keypad and GO through the focused display and honors dialogs anywhere in the console', async () => {
  const [right, lower] = ['right', 'lower'].map(() => {
    const frame = document.body.appendChild(document.createElement('iframe'))
    return frame.contentWindow!
  })
  context.views = {workspace:{view:right}, panel:{view:lower}}
  let focused: Window | null = lower
  for (const view of [window, right, lower]) vi.spyOn(view.document, 'hasFocus').mockImplementation(() => focused === view)
  render(<ConsolePanelControls {...props} />)

  const lowerInput = lower.document.body.appendChild(lower.document.createElement('input'))
  lowerInput.focus()
  key('Digit5')
  expect(lowerInput.value).toBe('5')
  const modal = right.document.body.appendChild(right.document.createElement('div'))
  modal.setAttribute('role','dialog')
  key('Digit6'); key('Build'); key('Go'); key('StopAll')
  expect(lowerInput.value).toBe('5')
  expect(context.navigate).not.toHaveBeenCalled()
  expect(context.go).not.toHaveBeenCalled()
  expect(props.onStop).toHaveBeenCalledTimes(1)
  lowerInput.blur()
  key('Info')
  expect(context.toggleMonitorPanel).not.toHaveBeenCalled()
  const menu = document.body.appendChild(document.createElement('div'))
  menu.setAttribute('role', 'listbox')
  menu.dataset.slot = 'select-content'
  key('Info')
  expect(context.toggleMonitorPanel).not.toHaveBeenCalled()
  menu.remove()

  focused = right
  const modalInput = modal.appendChild(right.document.createElement('input'))
  modalInput.focus()
  key('Digit7')
  expect(modalInput.value).toBe('7')
  modal.remove()
  key('Info')
  release('Info')
  expect(context.toggleMonitorPanel).toHaveBeenCalledOnce()
  const target = right.document.body.appendChild(right.document.createElement('button'))
  target.dataset.panelGoTarget = 'f2'
  target.focus()
  key('Go')
  expect(context.go).not.toHaveBeenCalled()
  target.blur()
  await act(async()=>{key('Go')})
  expect(context.go).toHaveBeenCalledTimes(1)
  focused = null
  key('Build'); key('Go')
  expect(context.navigate).not.toHaveBeenCalled()
  expect(context.go).toHaveBeenCalledTimes(1)
})

it('routes the physical Build and GO switches independently of the numeric keypad', async () => {
  render(<ConsolePanelControls {...props} />)
  const input = document.createElement('input')
  document.body.append(input)
  const decoder = new KeySnapshots()
  const frame = new Uint8Array(256)
  frame[0] = 2
  decoder.accept(frame)
  const press = (offset: number) => {
    frame[offset] = 1
    for (const change of decoder.accept(frame) ?? []) {
      if (change.type === 'keydown') key(change.control)
    }
    frame[offset] = 0
    decoder.accept(frame)
  }
  input.focus()
  press(3)
  press(9)
  expect(input.value).toBe('17')
  expect(context.go).not.toHaveBeenCalled()
  input.blur()
  press(28)
  expect(context.navigate).toHaveBeenCalledWith('devices')
  await act(async () => { press(81) })
  expect(context.go).toHaveBeenCalledTimes(1)
})

it('consumes an already-issued total stop only once when a window mounts and receives the same edge', async () => {
  const stopRequest = { id:'stop-one', project:'测试工程' }
  context.status.pendingStop = stopRequest
  const getStopResult = vi.fn(async () => true)
  window.panelApi = {getStopResult} as unknown as Window['panelApi']
  render(<ConsolePanelControls {...props} />)
  act(() => { events.dispatchEvent(new CustomEvent('keydown',{ detail:{control:'StopAll',stopRequest} })) })
  expect(getStopResult).toHaveBeenCalledTimes(1)
  expect(props.onStop).toHaveBeenCalledTimes(1)
  await expect(props.onStop.mock.calls[0][0]).resolves.toBe(true)
})

it.each([undefined, { id: 'old-request', project: '旧工程' }])('recovers a completed physical stop on mount without resending it (cached request %j)', async cached => {
  const stopRequest = { id: 'completed', project: '测试工程' }
  context.status.stopBlocked = false
  context.status.stopGeneration = 2
  context.status.pendingStop = cached
  const getStatus = vi.fn(async () => ({ ...context.status, pendingStop: stopRequest }))
  const getStopResult = vi.fn(async () => true)
  window.panelApi = { getStatus, getStopResult } as unknown as Window['panelApi']
  await act(async () => { render(<ConsolePanelControls {...props} />) })
  expect(getStopResult.mock.calls).toEqual([['completed']])
  expect(props.onStop).toHaveBeenCalledOnce()
  await expect(props.onStop.mock.calls[0][0]).resolves.toBe(true)
  act(() => {
    events.dispatchEvent(new CustomEvent('keydown', { detail: { control: 'StopAll', stopRequest } }))
    events.dispatchEvent(new CustomEvent('keydown', { detail: { control: 'StopAll', stopRequest: { id: 'elsewhere', project: '其它工程' } } }))
  })
  expect(getStopResult).toHaveBeenCalledTimes(1)
  expect(props.onStop).toHaveBeenCalledTimes(1)
})
