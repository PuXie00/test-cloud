// @vitest-environment jsdom
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { lampIndex } from '../shared/panel/mapping'
import { PanelDiagnostics } from '../src/app/panel/panel-diagnostics'
import { panel } from '../src/app/panel/panel-events'
import { panelLampColor } from '../src/app/panel/panel-lights'
import type { PanelApi, PanelInput, PanelDiagnosticsSnapshot, PanelStatus } from '../shared/panel/types'

afterEach(() => { cleanup(); vi.restoreAllMocks(); delete window.panelApi })
const online: PanelStatus = { state: 'online', consoleId: '台 1', session: 1 }
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const row = (name: string) => within(screen.getByRole('listitem', { name }))
const pressed = (name: string) => button(name).getAttribute('aria-pressed')
type Bus = { emit(type: 'diagnosticinput', detail: PanelInput): void }
const emit = (control: string, type: PanelInput['type'], changes: Partial<PanelInput> = {}) => {
  const input: PanelInput = { consoleId: '台 1', session: 1, control, type, value: type === 'keydown' ? 1 : 0, ...changes }
  act(() => (panel as unknown as Bus).emit('diagnosticinput', input))
}
const press = (control: string) => { emit(control, 'keydown'); emit(control, 'keyup') }

it('只统计完整按下与松开，忽略保留位、入页前按住的键、模拟量和旧会话', () => {
  render(<PanelDiagnostics status={online} />)
  expect(row('按键').getByText('0/97')).toBeTruthy()
  expect(row('按键').getByText('未测试 97')).toBeTruthy()
  emit('Info', 'keyup')
  emit('Key.43', 'keydown')
  emit('Fader1', 'faderchange')
  emit('A7', 'keydown', { session: 0 })
  emit('A7', 'keydown', { consoleId: '其他控台' })
  expect(screen.getByText('请按下任意实体按键')).toBeTruthy()
  emit('A7', 'keydown')
  emit('A7', 'keydown')
  expect(screen.getByText('按住中')).toBeTruthy()
  expect(row('按键').getByText('0/97')).toBeTruthy()
  emit('Select', 'keydown')
  expect(screen.getByText(/同时按住.*A7、选择/)).toBeTruthy()
  emit('Select', 'keyup')
  emit('A7', 'keyup')
  expect(row('按键').getByText('2/97')).toBeTruthy()
  expect(screen.getByRole('progressbar', { name: '按键进度' }).getAttribute('aria-valuetext')).toBe('2/97')
  expect(row('按键').getByText('未测试 95')).toBeTruthy()
  expect(screen.getByText('按下并松开')).toBeTruthy()
  fireEvent.click(button('重新测试'))
  expect(row('按键').getByText('0/97')).toBeTruthy()
  expect(screen.queryByText('按下并松开')).toBeNull()
})

it('定向复测显示错键，未按不自动失败，操作者可标记异常并重新验证', () => {
  render(<PanelDiagnostics status={online} />)
  fireEvent.click(screen.getByText('未测试 97'))
  fireEvent.click(screen.getByText('通道 A'))
  fireEvent.click(button('复测 A7'))
  expect(screen.queryByRole('group', { name: '异常按键' })).toBeNull()
  press('A8')
  expect(screen.getByText('实际收到 A8')).toBeTruthy()
  fireEvent.click(button('标记错键'))
  expect(within(screen.getByRole('group', { name: '异常按键' })).getByText('触发了 A8')).toBeTruthy()
  expect(row('按键').getByText('0/97')).toBeTruthy()
  expect(row('按键').getByText('异常 1')).toBeTruthy()
  fireEvent.click(button('复测 A7'))
  press('A7')
  expect(screen.queryByRole('group', { name: '异常按键' })).toBeNull()
  expect(row('按键').getByText('1/97')).toBeTruthy()
  expect(row('按键').getByText('通道 A').closest('details')?.open).toBe(true)
  fireEvent.click(button('复测 A8'))
  fireEvent.click(button('标记无响应'))
  expect(within(screen.getByRole('group', { name: '异常按键' })).getByText('无响应')).toBeTruthy()
  emit('C3', 'keydown')
  fireEvent.click(button('标记未松开'))
  expect(row('按键').getByText('异常 2')).toBeTruthy()
  emit('C3', 'keyup')
  expect(row('按键').getByText('异常 2')).toBeTruthy()
})

it('断线或切换控台不继承按住状态和复测结果', () => {
  const view = render(<PanelDiagnostics status={online} />)
  press('A1')
  emit('V2Enable', 'keydown')
  expect(screen.getByText('按住中')).toBeTruthy()
  view.rerender(<PanelDiagnostics status={{ ...online, state: 'offline' }} />)
  expect(screen.getByText('等待面板连接')).toBeTruthy()
  expect(screen.queryByText('按住中')).toBeNull()
  view.rerender(<PanelDiagnostics status={{ ...online, session: 2 }} />)
  emit('V2Enable', 'keyup', { session: 2 })
  expect(row('按键').getByText('0/97')).toBeTruthy()
})

it('实体灯跟随按键进度，整板试色临时接管，按键或给出灯光结论后恢复', () => {
  const all = vi.spyOn(panel, 'testAllLamps')
  const single = vi.spyOn(panel, 'testLamp')
  const progress = vi.spyOn(panel, 'showTestLamps')
  const view = render(<PanelDiagnostics status={online} />)
  const lamp = (control: string) => new Map(progress.mock.lastCall![0]).get(lampIndex(control)!)
  const untested = [80, 80, 80]
  expect(lamp('A1')).toEqual(untested)
  expect(lamp('RTopLeft')).toEqual(untested)
  expect(new Map(progress.mock.lastCall![0]).size).toBe(102)
  emit('A1', 'keydown')
  expect(lamp('A1')).toEqual(panelLampColor('pressed'))
  emit('A1', 'keyup')
  expect(lamp('A1')).toEqual(panelLampColor('running'))
  fireEvent.click(screen.getByText('未测试 96'))
  fireEvent.click(screen.getByText('通道 A'))
  fireEvent.click(button('复测 A2'))
  expect(lamp('A2')).toEqual(panelLampColor('warning'))
  fireEvent.click(button('标记无响应'))
  expect(lamp('A2')).toEqual([255, 0, 0])

  expect(row('灯光').getAllByRole('button').map(node => node.getAttribute('aria-label')))
    .toEqual(['全白', '全红', '全绿', '全蓝', '全灭', '灯光正常', '灯光异常'])
  for (const [name, rgb] of [['全白', [255, 255, 255]], ['全红', [255, 0, 0]], ['全绿', [0, 255, 0]],
    ['全蓝', [0, 0, 255]], ['全灭', [0, 0, 0]]] as const) {
    fireEvent.click(button(name))
    expect(all).toHaveBeenLastCalledWith(rgb)
    expect(pressed(name)).toBe('true')
  }
  const restored = progress.mock.calls.length
  fireEvent.click(button('全灭'))
  expect(pressed('全灭')).toBe('false')
  expect(progress).toHaveBeenCalledTimes(restored + 1)
  fireEvent.click(button('全红'))
  emit('B1', 'keydown')
  expect(pressed('全红')).toBe('false')
  expect(lamp('B1')).toEqual(panelLampColor('pressed'))
  emit('B1', 'keyup')
  fireEvent.click(button('全蓝'))
  fireEvent.click(button('灯光异常'))
  expect(pressed('全蓝')).toBe('false')
  expect(row('灯光').getByText('异常')).toBeTruthy()
  fireEvent.click(button('灯光正常'))
  expect(pressed('灯光正常')).toBe('true')
  expect(row('灯光').getByText('通过')).toBeTruthy()
  fireEvent.click(button('灯光正常'))
  expect(pressed('灯光正常')).toBe('false')
  expect(row('灯光').queryByText('通过')).toBeNull()

  view.rerender(<PanelDiagnostics status={{ ...online, state: 'offline' }} />)
  expect(button('全白').disabled).toBe(true)
  expect(button('灯光正常').disabled).toBe(true)
  expect(single).not.toHaveBeenCalled()
})

const wireSnapshot = (): PanelDiagnosticsSnapshot => ({
  consoleId: '台 1', session: 1, canUpgrade: true, upgrade: { state: 'idle' },
  firmwarePackage: { state: 'found', modifiedAt: new Date(2026, 11, 10, 14, 32, 5).getTime() },
  input: { hardware: 17, major: 2, minor: 4, cached: false, pressed: ['A1', 'C1', 'V2Enable'], faders: [0, ...Array(10).fill(100), 255],
    motionValues: [-100, 32, 0],
    fader27: 10, fader28: 20, encoders: [512, 65535], joystick: [-128, 0, 127] },
  dmx: { sequence: 1, receivedAt: Date.now(), startCode: 0x17, channels: [...Array(511).fill(0), 145] },
})

it('顶部显示版本和升级包，调试数据收在高级里，确认后才发送升级请求', async () => {
  const startFirmwareUpgrade = vi.fn().mockResolvedValue(true)
  window.panelApi = { getDiagnostics: vi.fn().mockResolvedValue(wireSnapshot()), startFirmwareUpgrade } as unknown as PanelApi
  render(<PanelDiagnostics status={online} allowMaintenance />)
  const board = within(screen.getByRole('region', { name: '按键板' }))
  expect(await board.findByText('2.4')).toBeTruthy()
  expect(board.getByText('0x11')).toBeTruthy()
  expect(board.getByText('升级包 12-10 14:32:05').getAttribute('title')).toBe('/opt/keyupdate.bin')
  expect(screen.queryByText(/DMX512/)).toBeNull()
  expect(screen.queryByRole('meter')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /高级/ }))
  const r = await screen.findByRole('meter', { name: 'R 旋钮' })
  expect(r.getAttribute('aria-valuetext')).toContain('幅度')
  expect(r.getAttribute('aria-valuenow')).toBe('32')
  expect(screen.queryByText('校准')).toBeNull()
  expect(await screen.findByText('CH512=145')).toBeTruthy()
  expect(screen.getByText(/起始码 0x17/)).toBeTruthy()
  fireEvent.click(board.getByRole('button', { name: '升级固件' }))
  const prompt = screen.getByRole('alertdialog')
  expect(within(prompt).getByText(/keyupdate\.bin（12-10 14:32:05）/)).toBeTruthy()
  expect(startFirmwareUpgrade).not.toHaveBeenCalled()
  fireEvent.click(within(prompt).getByRole('button', { name: '取消' }))
  expect(startFirmwareUpgrade).not.toHaveBeenCalled()
  fireEvent.click(board.getByRole('button', { name: '升级固件' }))
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '开始升级' }))
  expect(startFirmwareUpgrade).toHaveBeenCalledWith(1)
})

it('没有升级包或升级受阻时按钮不可用，并直接给出原因', async () => {
  const snapshot = { ...wireSnapshot(), canUpgrade: false, firmwarePackage: { state: 'missing' } } as PanelDiagnosticsSnapshot
  const getDiagnostics = vi.fn().mockResolvedValue(snapshot)
  window.panelApi = { getDiagnostics, startFirmwareUpgrade: vi.fn() } as unknown as PanelApi
  const view = render(<PanelDiagnostics status={online} allowMaintenance />)
  const board = within(screen.getByRole('region', { name: '按键板' }))
  expect(await board.findByText('无升级包')).toBeTruthy()
  expect(board.getByRole<HTMLButtonElement>('button', { name: '升级固件' }).disabled).toBe(true)
  getDiagnostics.mockResolvedValue({ ...snapshot, upgradeBlock: '请先暂停工程所有主控并停止运行任务' })
  expect(await board.findByRole('status')).toHaveProperty('textContent', '请先暂停工程所有主控并停止运行任务')
  view.rerender(<PanelDiagnostics status={online} />)
  expect(board.queryByText('无升级包')).toBeNull()
  expect(board.queryByRole('button', { name: '升级固件' })).toBeNull()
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
  expect(screen.getByText('通讯中断')).toBeTruthy()
  expect(button('全白').disabled).toBe(true)
  expect(button('重新测试').disabled).toBe(true)
  expect(screen.getAllByText('暂无数据')).toHaveLength(2)
  expect(getDiagnostics).toHaveBeenCalledTimes(1)
  expect(subscribe.mock.calls.some(([type]) => type === 'diagnosticinput')).toBe(false)
  view.rerender(<PanelDiagnostics status={online} />)
  const listener = subscribe.mock.calls.find(([type]) => type === 'diagnosticinput')?.[1]
  expect(listener).toBeTypeOf('function')

  view.rerender(disabled)
  expect(unsubscribe).toHaveBeenCalledWith('diagnosticinput', listener)
  expect(diagnostic.mock.calls).toEqual([[true], [false]])
  expect(view.container.childElementCount).toBe(0)
})
