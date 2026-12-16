// @vitest-environment jsdom
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { PanelDiagnostics } from '../src/app/panel/panel-diagnostics'
import { panel } from '../src/app/panel/panel-events'
import type { PanelApi, PanelInput, PanelDiagnosticsSnapshot, PanelStatus } from '../shared/panel/types'

afterEach(() => { cleanup(); vi.restoreAllMocks(); delete window.panelApi })
const online: PanelStatus = { state: 'online', consoleId: '台 1', session: 1 }
const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

function openKeys() {
  const on = vi.spyOn(panel, 'addEventListener')
  const view = render(<PanelDiagnostics status={online} />)
  const emit = (control: string, type: PanelInput['type'], changes: Partial<PanelInput> = {}) => {
    const listener = on.mock.calls.filter(([name]) => name === 'diagnosticinput').at(-1)?.[1]
    const input: PanelInput = { consoleId: '台 1', session: 1, control, type, value: type === 'keydown' ? 1 : 0, ...changes }
    act(() => listener!(new CustomEvent('diagnosticinput', { detail: input })))
  }
  return { ...view, emit }
}

it('只统计完整按下与松开，忽略保留位、入页前按住的键、模拟量和旧会话', () => {
  const { emit } = openKeys()
  expect(screen.getByText('未测试 97')).toBeTruthy()
  emit('Info', 'keyup')
  emit('Key.43', 'keydown')
  emit('Fader1', 'faderchange')
  emit('A7', 'keydown', { session: 0 })
  emit('A7', 'keydown', { consoleId: '其他控台' })
  expect(screen.getByText('请按下任意实体按键')).toBeTruthy()
  emit('A7', 'keydown')
  emit('A7', 'keydown')
  expect(screen.getByText('按住中')).toBeTruthy()
  expect(screen.getByText('已通过 0')).toBeTruthy()
  emit('Select', 'keydown')
  expect(screen.getByText(/同时按住.*A7、选择/)).toBeTruthy()
  emit('Select', 'keyup')
  emit('A7', 'keyup')
  expect(screen.getByText('已通过 2')).toBeTruthy()
  expect(screen.getByText('未测试 95')).toBeTruthy()
  expect(screen.getByText('按下并松开')).toBeTruthy()
  tab('摇杆与推子')
  tab('按键测试')
  expect(screen.getByText('已通过 2')).toBeTruthy()
  fireEvent.click(button('重新测试'))
  expect(screen.getByText('未测试 97')).toBeTruthy()
})

it('定向复测显示错键，未按不自动失败，操作者可标记异常并重新验证', () => {
  const { emit } = openKeys()
  fireEvent.click(screen.getByText('通道 A'))
  fireEvent.click(button('复测 A7'))
  expect(screen.getByText('异常 0')).toBeTruthy()
  emit('A8', 'keydown')
  emit('A8', 'keyup')
  expect(screen.getByText('实际收到 A8')).toBeTruthy()
  fireEvent.click(button('标记错键'))
  expect(within(screen.getByRole('group', { name: '异常按键' })).getByText('触发了 A8')).toBeTruthy()
  expect(screen.getByText('已通过 0')).toBeTruthy()
  fireEvent.click(button('复测 A7'))
  emit('A7', 'keydown')
  emit('A7', 'keyup')
  expect(screen.getByText('异常 0')).toBeTruthy()
  expect(screen.getByText('已通过 1')).toBeTruthy()
  fireEvent.click(button('复测 A8'))
  fireEvent.click(button('标记无响应'))
  expect(screen.getByText('无响应')).toBeTruthy()
  emit('C3', 'keydown')
  fireEvent.click(button('标记未松开'))
  expect(screen.getByText('异常 2')).toBeTruthy()
  emit('C3', 'keyup')
  expect(screen.getByText('异常 2')).toBeTruthy()
})

it('断线或切换控台不继承按住状态和复测结果', () => {
  const { emit, rerender } = openKeys()
  emit('A1', 'keydown')
  emit('A1', 'keyup')
  emit('V2Enable', 'keydown')
  expect(screen.getByText('按住中')).toBeTruthy()
  rerender(<PanelDiagnostics status={{ ...online, state: 'offline' }} />)
  expect(screen.getByText('等待面板连接')).toBeTruthy()
  expect(screen.queryByText('按住中')).toBeNull()
  rerender(<PanelDiagnostics status={{ ...online, session: 2 }} />)
  emit('V2Enable', 'keyup', { session: 2 })
  expect(screen.getByText('已通过 0')).toBeTruthy()
})

it('灯光仅有五种整板状态，离开页签或断线后清除试灯', () => {
  const all = vi.spyOn(panel, 'testAllLamps')
  const single = vi.spyOn(panel, 'testLamp')
  const view = render(<PanelDiagnostics status={online} />)
  tab('灯光测试')
  expect(screen.getAllByRole('button').map(node => node.textContent)).toEqual(['全白','全红','全绿','全蓝','全灭'])
  for (const [name, rgb] of [['全白',[255,255,255]], ['全红',[255,0,0]], ['全绿',[0,255,0]],
    ['全蓝',[0,0,255]], ['全灭',[0,0,0]]] as const) {
    fireEvent.click(button(name))
    expect(all).toHaveBeenLastCalledWith(rgb)
    expect(button(name).getAttribute('aria-pressed')).toBe('true')
  }
  fireEvent.click(button('全蓝'))
  tab('按键测试')
  expect(all).toHaveBeenLastCalledWith([0,0,0])
  tab('灯光测试')
  fireEvent.click(button('全红'))
  view.rerender(<PanelDiagnostics status={{ ...online, state: 'offline' }} />)
  expect(button('全白').disabled).toBe(true)
  expect(all).toHaveBeenLastCalledWith([0,0,0])
  expect(single).not.toHaveBeenCalled()
})

it('shows current-session wire data and sends a firmware request only after explicit confirmation', async () => {
  const snapshot: PanelDiagnosticsSnapshot = {
    consoleId:'台 1', session:1, canUpgrade:true, upgrade:{state:'idle'},
    input:{hardware:17, major:2, minor:4, cached:false, pressed:['A1','C1','V2Enable'], faders:[0, ...Array(10).fill(100), 255],
      motionValues:[-100,32,0],
      fader27:10, fader28:20, encoders:[512,65535], joystick:[-128,0,127]},
    dmx:{sequence:1, receivedAt:Date.now(), startCode:0x17, channels:[...Array(511).fill(0), 145]},
  }
  const startFirmwareUpgrade = vi.fn().mockResolvedValue(true)
  window.panelApi = { getDiagnostics: vi.fn().mockResolvedValue(snapshot), startFirmwareUpgrade } as unknown as PanelApi
  render(<PanelDiagnostics status={{state:'online', session:1, consoleId:'台 1'}} allowMaintenance />)
  expect(screen.queryByText(/DMX512/)).toBeNull()
  tab('摇杆与推子')
  const r = await screen.findByRole('meter', { name: 'R 旋钮' })
  expect(r.getAttribute('aria-valuetext')).toContain('幅度')
  expect(r.getAttribute('aria-valuenow')).toBe('32')
  expect(screen.queryByText('校准')).toBeNull()
  tab('通信与升级')
  expect(await screen.findByText('CH512=145')).toBeTruthy()
  expect(screen.getByText(/起始码 0x17/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name:'升级按键板固件'}))
  const prompt = screen.getByRole('alertdialog')
  expect(startFirmwareUpgrade).not.toHaveBeenCalled()
  fireEvent.click(within(prompt).getByRole('button', {name:'取消'}))
  expect(startFirmwareUpgrade).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'升级按键板固件'}))
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name:'开始升级'}))
  expect(startFirmwareUpgrade).toHaveBeenCalledWith(1)
})

it('starts only for enabled hardware and tears down the live subscription when disabled', () => {
  const getDiagnostics = vi.fn().mockResolvedValue(null)
  window.panelApi = { getDiagnostics } as unknown as PanelApi
  const diagnostic = vi.spyOn(panel, 'setDiagnostic')
  const subscribe = vi.spyOn(panel, 'addEventListener')
  const unsubscribe = vi.spyOn(panel, 'removeEventListener')
  const disabled = <PanelDiagnostics status={{ state: 'disabled', consoleId: '', session: 0 }} />
  const view = render(disabled)
  expect(view.container.childElementCount).toBe(0)
  expect(diagnostic).not.toHaveBeenCalled()
  expect(getDiagnostics).not.toHaveBeenCalled()

  view.rerender(<PanelDiagnostics status={{ state: 'offline', consoleId: '台 2', session: 2, detail: '通讯中断' }} />)
  expect(screen.getByText('面板离线')).toBeTruthy()
  tab('灯光测试')
  expect(screen.getByText('通讯中断')).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '全白' }).disabled).toBe(true)
  expect(getDiagnostics).toHaveBeenCalledTimes(1)
  view.rerender(<PanelDiagnostics status={online} />)
  expect(subscribe.mock.calls.some(([type]) => type === 'diagnosticinput')).toBe(false)
  tab('按键测试')
  const listener = subscribe.mock.calls.find(([type]) => type === 'diagnosticinput')?.[1]
  expect(listener).toBeTypeOf('function')

  view.rerender(disabled)
  expect(unsubscribe).toHaveBeenCalledWith('diagnosticinput', listener)
  expect(diagnostic.mock.calls).toEqual([[true], [false]])
  expect(view.container.childElementCount).toBe(0)
})
