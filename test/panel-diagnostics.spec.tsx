// @vitest-environment jsdom
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { PanelDiagnostics } from '../src/app/panel/panel-diagnostics'
import { panel } from '../src/app/panel/panel-events'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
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
    expect(testLamp).toHaveBeenLastCalledWith(address)
  }
  checkLamp('执行', 52)
  checkLamp('搭建', 60)
  checkLamp('1', 23)
  checkLamp('7', 21)
  checkLamp('上一章', 48)
  checkLamp('下一页', 51)
  checkLamp('R 左下', 74)
  checkLamp('Y 右下', 77)
  checkLamp('USB 位置灯', 57)
  expect(screen.getByLabelText('键盘锁', { selector: 'button' })).toHaveProperty('disabled', true)
})
it('shows the physical number pad and tests the reversed fader lamp addresses', () => {
  const testLamp = vi.spyOn(panel,'testLamp')
  const diagnostic = vi.spyOn(panel,'setDiagnostic')
  const view = render(<PanelDiagnostics status={{ state:'online', session:1, consoleId:'台 1' }} onClose={() => {}} />)
  expect(diagnostic).toHaveBeenCalledWith(true)
  expect(screen.getByRole('button',{name:'1'}).nextElementSibling?.textContent).toBe('2')
  fireEvent.click(screen.getByRole('button',{name:'F1'}))
  expect(testLamp).toHaveBeenLastCalledWith(90)
  fireEvent.click(screen.getByRole('button',{name:'F12'}))
  expect(testLamp).toHaveBeenLastCalledWith(79)
  view.unmount()
  expect(diagnostic).toHaveBeenLastCalledWith(false)
})
