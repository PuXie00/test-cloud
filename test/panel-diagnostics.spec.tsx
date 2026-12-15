// @vitest-environment jsdom
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { PanelDiagnostics } from '../src/app/panel/panel-diagnostics'
import { panel } from '../src/app/panel/panel-events'
import type { PanelApi, PanelDiagnosticsSnapshot } from '../shared/panel/types'

afterEach(() => { cleanup(); vi.restoreAllMocks(); delete window.panelApi })
it('offers the lamps in the physical keypad, command and navigation positions', () => {
  const testLamp = vi.spyOn(panel, 'testLamp')
  render(<PanelDiagnostics status={{state: 'online', session: 1, consoleId: '台 1'}} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('台 1')).toBeTruthy()
  const keypad = within(screen.getByRole('group', { name: '数字键区' }))
  expect(keypad.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
    '1', '2', '3', '退格', '4', '5', '6', '−/+', '7', '8', '9', '删除', '.', '0', '返回', '确定',
  ])
  const checkLamp = (name: string, address: number) => {
    const key = screen.getByLabelText(name, { selector: 'button', exact: true })
    expect(key.title).toBe(name + ' · 灯 ' + address)
    fireEvent.click(key)
    expect(testLamp).toHaveBeenLastCalledWith(address, [255,0,0])
  }
  checkLamp('执行', 52)
  checkLamp('搭建', 60)
  checkLamp('1', 23)
  checkLamp('7', 21)
  checkLamp('上一章', 48)
  checkLamp('下一页', 51)
  checkLamp('R 左下', 74)
  checkLamp('Y 右下', 77)
  checkLamp('键盘锁', 57)
  expect(screen.getByRole('img', { name: 'USB' })).toBeTruthy()
})
it('displays all twelve faders as read-only positions and skips their unused addresses during lamp tests', () => {
  const testLamp = vi.spyOn(panel,'testLamp')
  const diagnostic = vi.spyOn(panel,'setDiagnostic')
  const view = render(<PanelDiagnostics status={{ state:'online', session:1, consoleId:'台 1' }} />)
  expect(diagnostic).toHaveBeenCalledWith(true)
  expect(screen.getByRole('button',{name:'1'}).nextElementSibling?.textContent).toBe('2')
  const faders = screen.getAllByRole('group', {name: /^推子 F\d+ 位置$/})
  expect(faders).toHaveLength(12)
  expect(screen.queryByRole('button', { name: /^F\d+$/ })).toBeNull()
  for (const fader of faders) {
    expect(fader.tabIndex).toBe(-1)
    expect(within(fader).getByText('—')).toBeTruthy()
    fireEvent.click(fader)
  }
  expect(testLamp).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Y 左下' }))
  fireEvent.click(screen.getByRole('button', { name: '下一个灯位' }))
  fireEvent.click(screen.getByRole('button', { name: '上一个灯位' }))
  expect(testLamp.mock.calls.map(([index]) => index)).toEqual([78, 91, 78])
  view.unmount()
  expect(diagnostic).toHaveBeenLastCalledWith(false)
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
  expect(await screen.findByText('CH512=145')).toBeTruthy()
  expect(screen.getByText(/起始码 0x17/)).toBeTruthy()
  expect(screen.getByText(/按住.*A1、C1/)).toBeTruthy()
  const controls = within(screen.getByRole('group', { name: '运动输入校准' }))
  expect(controls.getAllByRole('meter').map(meter => meter.getAttribute('aria-valuenow'))).toEqual(['-100', '32', '0'])
  expect(controls.getByRole('meter', { name: 'R 旋钮' }).getAttribute('aria-valuetext')).toContain('使能按住')
  expect(controls.queryByRole('button')).toBeNull()
  expect(within(screen.getByRole('group', {name:'推子 F1 位置'})).getByText('0')).toBeTruthy()
  expect(within(screen.getByRole('group', {name:'推子 F12 位置'})).getByText('255')).toBeTruthy()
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
  expect(within(screen.getByRole('group', { name: '运动输入校准' })).queryByRole('meter')).toBeNull()
  expect(screen.getByText('通讯中断')).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '全部点亮' }).disabled).toBe(true)
  expect(getDiagnostics).toHaveBeenCalledTimes(1)
  const listener = subscribe.mock.calls.find(([type]) => type === 'diagnosticinput')?.[1]
  expect(listener).toBeTypeOf('function')

  view.rerender(disabled)
  expect(unsubscribe).toHaveBeenCalledWith('diagnosticinput', listener)
  expect(diagnostic.mock.calls).toEqual([[true], [false]])
  expect(view.container.childElementCount).toBe(0)
})
