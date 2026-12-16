// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PanelInput, PanelStatus, PanelWireSnapshot } from '../shared/panel/types'
import { PanelMotionMeters } from '../src/app/panel/panel-control-test'
import { panel } from '../src/app/panel/panel-events'
import { PANEL_TEST_KEYS } from '../src/app/panel/panel-key-test'
import { PanelSelfCheck } from '../src/app/panel/panel-self-check'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const status: PanelStatus = { state: 'online', consoleId: 'desk', session: 1 }
const input = (value = 100): NonNullable<PanelWireSnapshot['input']> => ({
  hardware: 1, major: 1, minor: 1, cached: false, pressed: ['V2Enable'],
  faders: Array(12).fill(value), fader27: 0, fader28: 0, encoders: [0, 0], joystick: [0, 0, 0],
  motionValues: [12.5, -2.5, 0],
})
const check = (props: Partial<React.ComponentProps<typeof PanelSelfCheck>> = {}) =>
  <PanelSelfCheck status={status} input={input()} onReset={() => {}} {...props} />
const cell = (name: string) => screen.getByRole('listitem', { name })
const waitingFaders = () => within(screen.getByRole('list', { name: '推子响应' })).queryAllByRole('listitem', { name: /待推动/ })
type Bus = { emit(type: 'diagnosticinput', detail: PanelInput): void }
const emit = (...changes: Pick<PanelInput, 'type' | 'control' | 'value'>[]) => act(() => {
  for (const change of changes) (panel as unknown as Bus).emit('diagnosticinput', { consoleId: 'desk', session: 1, ...change })
})

it('显示摇杆行程、按住的旋钮幅度和松开的旋钮转速，不提供校准操作', () => {
  render(<PanelMotionMeters input={input()} />)
  const [p, r, y] = screen.getAllByRole('meter')
  expect(within(p).getByText('+12.5%')).toBeTruthy()
  expect(within(r).getByText('−2.5%')).toBeTruthy()
  expect(r.dataset.held).toBe('true')
  expect(within(r).getByText('幅度')).toBeTruthy()
  expect(within(y).getByText('转速')).toBeTruthy()
  expect(y.dataset.held).toBe('false')
  expect(screen.queryByText(/校准/)).toBeNull()
})

it('以首次位置为基准，小幅波动不计入响应，正反方向及慢推都能检测，推回后保留结果', () => {
  const view = render(check())
  expect(waitingFaders()).toHaveLength(12)
  view.rerender(check({ input: input(103) }))
  expect(waitingFaders()).toHaveLength(12)
  const next = input()
  next.faders[0] = 104
  next.faders[11] = 40
  view.rerender(check({ input: next }))
  view.rerender(check({ input: input() }))
  expect(cell('F1 有响应')).toBeTruthy()
  expect(cell('F12 有响应')).toBeTruthy()
  expect(waitingFaders()).toHaveLength(10)
  view.rerender(<PanelSelfCheck key="next" status={status} input={input(15)} onReset={() => {}} />)
  expect(waitingFaders()).toHaveLength(12)
})

it('快照间的推子和摇杆变化用诊断事件补齐，旋钮按计数变化检测，断线后重新取基准', () => {
  const register = vi.spyOn(panel, 'addEventListener')
  const unregister = vi.spyOn(panel, 'removeEventListener')
  const view = render(check())
  emit({ type: 'faderchange', control: 'Fader7', value: 20 })
  expect(cell('F7 有响应')).toBeTruthy()
  emit({ type: 'joystickchange', control: 'JoystickX', value: 9 }, { type: 'joystickchange', control: 'JoystickY', value: 100 })
  expect(cell('P 摇杆 待推动')).toBeTruthy()
  emit({ type: 'joystickchange', control: 'JoystickX', value: -10 })
  expect(cell('P 摇杆 有响应')).toBeTruthy()
  view.rerender(check({ input: { ...input(), encoders: [1, 0] } }))
  expect(cell('R 旋钮 待转动')).toBeTruthy()
  view.rerender(check({ input: { ...input(), encoders: [65534, 2] } }))
  expect(cell('R 旋钮 有响应')).toBeTruthy()
  expect(cell('Y 旋钮 有响应')).toBeTruthy()
  expect(within(cell('摇杆旋钮')).getByText('通过')).toBeTruthy()

  const listeners = register.mock.calls.filter(([name]) => name === 'diagnosticinput').map(([, listener]) => listener)
  expect(listeners).toHaveLength(3)
  view.rerender(check({ input: undefined }))
  const removed = unregister.mock.calls.filter(([name]) => name === 'diagnosticinput').map(([, listener]) => listener)
  expect(removed).toHaveLength(2)
  expect(removed.every(listener => listeners.includes(listener))).toBe(true)
  expect(screen.getAllByText('暂无数据')).toHaveLength(2)
  expect(waitingFaders()).toHaveLength(12)
  expect(cell('P 摇杆 待推动')).toBeTruthy()
  view.rerender(check({ input: input(200) }))
  expect(waitingFaders()).toHaveLength(12)
  expect(screen.queryByText('暂无数据')).toBeNull()
})

it('四项都通过时汇总为全部通过，异常项单独计数', () => {
  const view = render(check())
  const summary = () => within(screen.getByRole('region', { name: '自检' }).querySelector('header')!)
  expect(summary().getByText('通过 0/4')).toBeTruthy()
  emit(...[...PANEL_TEST_KEYS].flatMap(control => [
    { type: 'keydown' as const, control, value: 1 }, { type: 'keyup' as const, control, value: 0 },
  ]))
  expect(within(cell('按键')).getByText('97/97')).toBeTruthy()
  expect(within(cell('按键')).getByText('通过')).toBeTruthy()
  expect(summary().getByText('通过 1/4')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '灯光正常' }))
  view.rerender(check({ input: { ...input(0), joystick: [60, 0, 0], encoders: [8, 8] } }))
  expect(summary().getByText('全部通过')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '灯光异常' }))
  expect(summary().getByText('异常 1')).toBeTruthy()
  expect(summary().getByText('通过 3/4')).toBeTruthy()
})
