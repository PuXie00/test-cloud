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
  render(<PanelDiagnostics status={{state: 'online', session: 1, consoleId: '台 1'}} onClose={() => {}} />)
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
it('shows the physical number pad and tests the reversed fader lamp addresses', () => {
  const testLamp = vi.spyOn(panel,'testLamp')
  const diagnostic = vi.spyOn(panel,'setDiagnostic')
  const view = render(<PanelDiagnostics status={{ state:'online', session:1, consoleId:'台 1' }} onClose={() => {}} />)
  expect(diagnostic).toHaveBeenCalledWith(true)
  expect(screen.getByRole('button',{name:'1'}).nextElementSibling?.textContent).toBe('2')
  fireEvent.click(screen.getByRole('button',{name:'F1'}))
  expect(testLamp).toHaveBeenLastCalledWith(90, [255,0,0])
  fireEvent.click(screen.getByRole('button',{name:'F12'}))
  expect(testLamp).toHaveBeenLastCalledWith(79, [255,0,0])
  view.unmount()
  expect(diagnostic).toHaveBeenLastCalledWith(false)
})

it('shows current-session wire data and sends a firmware request only after explicit confirmation', async () => {
  const snapshot: PanelDiagnosticsSnapshot = {
    consoleId:'台 1', session:1, canUpgrade:true, upgrade:{state:'idle'},
    input:{hardware:17, major:2, minor:4, cached:false, pressed:['A1','C1'], faders:Array(12).fill(100),
      fader27:10, fader28:20, encoders:[512,65535], joystick:[-128,0,127]},
    dmx:{sequence:1, receivedAt:Date.now(), startCode:0x17, channels:[...Array(511).fill(0), 145]},
  }
  const startFirmwareUpgrade = vi.fn().mockResolvedValue(true)
  window.panelApi = { getDiagnostics: vi.fn().mockResolvedValue(snapshot), startFirmwareUpgrade } as unknown as PanelApi
  render(<PanelDiagnostics status={{state:'online', session:1, consoleId:'台 1'}} allowMaintenance onClose={()=>{}} />)
  expect(await screen.findByText('CH512=145')).toBeTruthy()
  expect(screen.getByText(/起始码 0x17/)).toBeTruthy()
  expect(screen.getByText(/按住.*A1、C1/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name:'升级按键板固件'}))
  const prompt = screen.getByRole('alertdialog')
  expect(startFirmwareUpgrade).not.toHaveBeenCalled()
  fireEvent.click(within(prompt).getByRole('button', {name:'取消'}))
  expect(startFirmwareUpgrade).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'升级按键板固件'}))
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name:'开始升级'}))
  expect(startFirmwareUpgrade).toHaveBeenCalledWith(1)
})
