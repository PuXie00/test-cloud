// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PanelInput, PanelWireSnapshot } from '../shared/panel/types'
import { PanelControlTest } from '../src/app/panel/panel-control-test'
import { panel } from '../src/app/panel/panel-events'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const input = (value = 100): NonNullable<PanelWireSnapshot['input']> => ({
  hardware: 1, major: 1, minor: 1, cached: false, pressed: ['V2Enable'],
  faders: Array(12).fill(value), fader27: 0, fader28: 0, encoders: [0, 0], joystick: [0, 0, 0],
  motionValues: [12.5, -2.5, 0],
})

const fader = (number: number) => within(screen.getByText('F' + number).closest('li')!)

it('显示摇杆行程、按住的旋钮幅度和松开的旋钮转速，不提供校准操作', () => {
  render(<PanelControlTest online input={input()} />)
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
  const view = render(<PanelControlTest online input={input()} />)
  expect(screen.getAllByText('待推动')).toHaveLength(12)
  view.rerender(<PanelControlTest online input={input(103)} />)
  expect(screen.getAllByText('待推动')).toHaveLength(12)
  const next = input()
  next.faders[0] = 104
  next.faders[11] = 40
  view.rerender(<PanelControlTest online input={next} />)
  view.rerender(<PanelControlTest online input={input()} />)
  expect(fader(1).getByText('有响应')).toBeTruthy()
  expect(fader(12).getByText('有响应')).toBeTruthy()
  expect(screen.getAllByText('待推动')).toHaveLength(10)
  expect(screen.getByText('有响应 2 / 12')).toBeTruthy()
  view.rerender(<PanelControlTest online input={input(15)} sessionKey="next" />)
  expect(screen.getAllByText('待推动')).toHaveLength(12)
})

it('快照间的推子变化使用诊断事件检测，断线后移除监听并重新获取基准', () => {
  const register = vi.spyOn(panel, 'addEventListener')
  const unregister = vi.spyOn(panel, 'removeEventListener')
  const view = render(<PanelControlTest online input={input()} />)
  const listener = register.mock.calls.find(([name]) => name === 'diagnosticinput')![1]
  act(() => listener(new CustomEvent<PanelInput>('diagnosticinput', { detail: {
    type: 'faderchange', control: 'Fader7', value: 20, consoleId: 'desk', session: 1,
  } })))
  expect(fader(7).getByText('有响应')).toBeTruthy()
  view.rerender(<PanelControlTest online={false} input={input()} />)
  expect(unregister).toHaveBeenCalledWith('diagnosticinput', listener)
  expect(screen.queryByRole('meter')).toBeNull()
  expect(screen.getByText('暂无数据')).toBeTruthy()
  view.rerender(<PanelControlTest online input={{ ...input(0), cached: true }} />)
  expect(screen.getByText('暂无数据')).toBeTruthy()
  view.rerender(<PanelControlTest online input={input(200)} />)
  expect(screen.getAllByText('待推动')).toHaveLength(12)
})
