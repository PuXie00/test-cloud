// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConsolePanelControls } from '../src/app/panel/console-panel-controls'
import type { PanelStatus } from '../shared/panel/types'
import { KeySnapshots } from '../shared/panel/mapping'
import { panel } from '../src/app/panel/panel-events'

const context = vi.hoisted(() => ({
  status:{ state:'online', session:1, consoleId:'desk', keyLocked:false } as PanelStatus,
  go:vi.fn(async () => {}), navigate:vi.fn(), nextPage:vi.fn(), setCurrentChapter:vi.fn(),
  manual:true, permitted:true, switchUser:false,
}))
const events = new EventTarget()
vi.mock('../src/app/panel/panel-events', () => ({panel:{
  getStatus:()=>context.status, subscribeStatus:()=>()=>{}, setLights:vi.fn(),
  addEventListener:(type:string,fn:EventListener)=>events.addEventListener(type,fn),
  removeEventListener:(type:string,fn:EventListener)=>events.removeEventListener(type,fn),
}}))
vi.mock('@/app/auth/use-auth',()=>({useAuth:()=>({isAuthenticated:true})}))
vi.mock('@/app/project/use-project',()=>({useProject:()=>({currentProject:{name:'测试工程'}})}))
vi.mock('@/app/auth/permissions',()=>({usePermissions:()=>({can:()=>context.permitted})}))
vi.mock('@/app/pages/console/hooks/use-console-mode',()=>({useConsoleMode:()=>({mode:'rehearsal',isLocked:false})}))
vi.mock('@/app/pages/console/hooks/use-console-nav',()=>({useConsoleNav:()=>({activeNav:'control',navigate:context.navigate})}))
vi.mock('@/app/pages/console/hooks/use-program',()=>({useProgram:()=>({
  program:{chapters:[{id:'1'},{id:'2'}]}, currentChapterId:'1', currentPageIndex:0,totalPages:2,
  nextPage:context.nextPage,prevPage:vi.fn(),setCurrentChapter:context.setCurrentChapter,
})}))
vi.mock('@/app/pages/console/hooks/go-ready-provider',()=>({useGoReady:()=>({
  state:{phase:context.manual?'armed':'idle',entries:context.manual?[{objectId:'5',dispatched:false}]:[]},plan:{},go:context.go,
})}))
vi.mock('@/app/pages/console/hooks/plc-runtime-provider',()=>({usePhysicalPlcSession:()=>1}))
vi.mock('@/app/pages/console/components/login-overlay/console-login-context',()=>({useConsoleLogin:()=>({switchUserOpen:context.switchUser})}))

const key = (control:string) => act(()=>{ events.dispatchEvent(new CustomEvent('keydown',{ detail:{control, type:'keydown',value:1,session:1,consoleId:'desk'} })) })
const props = {
  onStop:vi.fn(),onUndo:vi.fn(),onRedo:vi.fn(),onShow:vi.fn(),onSave:vi.fn(),
  onOpenCalibration:vi.fn(),calibrationOpen:false,canUndo:true,canRedo:true,canSave:true,
}
beforeEach(()=>{
  vi.clearAllMocks()
  context.status={state:'online',session:1,consoleId:'desk',keyLocked:false}
  context.manual=true; context.permitted=true; context.switchUser=false
  vi.spyOn(document,'hasFocus').mockReturnValue(true)
})
afterEach(()=>{cleanup(); delete context.status.pendingStop; delete window.panelApi; vi.restoreAllMocks(); document.body.replaceChildren()})

it('routes the hardware status button and Info key to calibration, including from another settings page', () => {
  context.permitted = false
  render(<ConsolePanelControls {...props} />)
  fireEvent.click(screen.getByRole('button', { name: /控台校准/ }))
  key('Info')
  const settings = document.createElement('div')
  settings.setAttribute('role', 'dialog')
  settings.setAttribute('data-system-settings', '')
  document.body.append(settings)
  key('Info')
  expect(props.onOpenCalibration).toHaveBeenCalledTimes(3)

  const field = document.createElement('input')
  settings.append(field)
  field.focus()
  key('Info')
  field.blur()
  const confirm = document.createElement('div')
  confirm.setAttribute('role', 'alertdialog')
  document.body.append(confirm)
  key('Info')
  expect(props.onOpenCalibration).toHaveBeenCalledTimes(3)
})

it('hides hardware shortcuts when disabled and keeps the status button available offline', () => {
  context.status = { state: 'disabled', session: 0, consoleId: '' }
  const view = render(<ConsolePanelControls {...props} />)
  expect(screen.queryByRole('button', { name: /控台校准/ })).toBeNull()
  key('Info')
  expect(props.onOpenCalibration).not.toHaveBeenCalled()
  context.status = { state: 'offline', session: 0, consoleId: 'desk' }
  view.rerender(<ConsolePanelControls {...props} />)
  const button = screen.getByRole('button', { name: /控台校准/ })
  fireEvent.click(button)
  expect(props.onOpenCalibration).toHaveBeenCalledOnce()
  context.switchUser = true
  view.rerender(<ConsolePanelControls {...props} />)
  fireEvent.click(button)
  key('Info')
  expect(props.onOpenCalibration).toHaveBeenCalledOnce()
})

it('lights the lock indicator while the physical key switch blocks ordinary controls', () => {
  context.status = { ...context.status, keyLocked: true }
  const view = render(<ConsolePanelControls {...props} />)
  expect(panel.setLights).toHaveBeenCalledWith(expect.arrayContaining([
    { control: 'KeyboardLock', rgb: [255, 160, 35] }, { control: 'Info', rgb: [0, 0, 0] },
  ]))
  context.status = { ...context.status, keyLocked: false }
  view.rerender(<ConsolePanelControls {...props} />)
  expect(panel.setLights).toHaveBeenCalledWith(expect.arrayContaining([
    { control: 'KeyboardLock', rgb: [0, 0, 0] }, { control: 'Info', rgb: [35, 105, 125] },
  ]))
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

it('restores the prepared manual GO lamp when the settings dialog closes without a focus event', async () => {
  const settings = document.createElement('div')
  settings.setAttribute('role', 'dialog')
  document.body.append(settings)
  render(<ConsolePanelControls {...props} />)
  expect(panel.setLights).toHaveBeenLastCalledWith([{control:'Go', rgb:[0,0,0]}])
  await act(async () => { settings.remove() })
  expect(panel.setLights).toHaveBeenLastCalledWith([{control:'Go', rgb:[205,245,255]}])
})

it('respects operator permissions and a login overlay, while keeping StopAll available', () => {
  context.permitted=false
  const view=render(<ConsolePanelControls {...props} />)
  key('NextPage'); key('NextChapter'); key('Go')
  expect(context.nextPage).not.toHaveBeenCalled()
  expect(context.go).not.toHaveBeenCalled()
  context.permitted=true
  view.rerender(<ConsolePanelControls {...props} />)
  key('NextPage'); key('NextChapter')
  expect(context.nextPage).toHaveBeenCalledTimes(1)
  expect(context.setCurrentChapter).toHaveBeenCalledWith('2')
  context.switchUser=true
  view.rerender(<ConsolePanelControls {...props} />)
  key('Show'); key('StopAll')
  expect(props.onShow).not.toHaveBeenCalled()
  expect(props.onStop).toHaveBeenCalledTimes(1)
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
