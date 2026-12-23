// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { panel } from '@/app/panel/panel-events'
import { PanelMotionDisplay, PanelMotionNotice } from '@/app/panel/panel-motion-display'
import { usePanelMotion } from '@/app/panel/panel-motion'

vi.mock('@/app/panel/panel-motion', () => ({ usePanelMotion: vi.fn() }))

beforeEach(() => {
  vi.spyOn(panel, 'hasConfiguredHardware').mockReturnValue(true)
  vi.spyOn(panel, 'getStatus').mockReturnValue({ state: 'online', session: 1, consoleId: 'desk' })
  vi.mocked(usePanelMotion).mockReturnValue({
    axes: [
      { value: 62, enabled: false, running: false, label: '升降', detail: '实位 1200 mm' },
      { value: -38, enabled: true, running: false, label: '摆动 X' },
      { value: 24, enabled: true, running: true, label: '偏转' },
    ],
    notice: 'Y 点动中',
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it.each(['compact', 'workspace', 'debug'] as const)('collapses %s before hardware is configured', variant => {
  vi.mocked(panel.hasConfiguredHardware).mockReturnValue(false)
  const view = render(<PanelMotionDisplay variant={variant} />)
  expect(view.container.childElementCount).toBe(0)
  expect(usePanelMotion).not.toHaveBeenCalled()
})

it('keeps the first reverse tick visible even at minimum sensitivity', () => {
  vi.mocked(usePanelMotion).mockReturnValue({ axes: [52.5, -0.5, 0.5].map(value => ({
    value, enabled: false, running: false, label: '',
  })) })
  render(<PanelMotionDisplay variant="compact" />)
  expect(screen.getByText('+52.5%')).toBeTruthy()
  expect(screen.getByText('−0.5%')).toBeTruthy()
  expect(screen.getByText('+0.5%')).toBeTruthy()
  expect(screen.getByRole('meter', { name: 'R 旋钮' }).getAttribute('aria-valuetext')).toContain('反向 / 下')
})

it('shows signed displacement and both dial directions without claiming movement from the enable key', () => {
  render(<PanelMotionDisplay variant="compact" />)
  const axes = screen.getAllByRole('meter')
  expect(axes.map(axis => axis.getAttribute('aria-valuenow'))).toEqual(['62', '-38', '24'])
  expect(within(axes[0]).getByText('+62%')).toBeTruthy()
  expect(within(axes[1]).getByText('−38%')).toBeTruthy()
  expect(axes[0].querySelector('rect[fill="currentColor"]')?.getAttribute('y')).toBe('10.98')
  expect(axes[1].querySelector('g')?.getAttribute('transform')).toContain('scale(-1 1)')
  expect(axes[2].querySelector('g')?.hasAttribute('transform')).toBe(false)
  expect(axes[1].getAttribute('aria-valuetext')).toContain('使能按住')
  expect(axes[1].dataset.signal).toBe('input')
  expect(axes[2].dataset.signal).toBe('running')
  expect(screen.queryByRole('button')).toBeNull()
})

it('手动控制里在线、离线、校验中都不显示状态，操作提示和未验证才出现，三路表位置不变', () => {
  vi.mocked(usePanelMotion).mockReturnValue({ axes: [62, -38, 24].map(value => ({
    value, enabled: false, running: false, label: '',
  })) })
  const both = () => <><PanelMotionNotice /><PanelMotionDisplay variant="compact" /></>
  const view = render(both())
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText(/面板/)).toBeNull()
  const meters = screen.getAllByRole('meter')

  vi.mocked(usePanelMotion).mockReturnValue({ axes: [], notice: '松开使能并回中' })
  view.rerender(both())
  expect(screen.getByRole('status').textContent).toBe('松开使能并回中')

  vi.mocked(panel.getStatus).mockReturnValue({ state: 'offline', session: 1, consoleId: 'desk' })
  view.rerender(both())
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText(/离线|松开使能/)).toBeNull()
  const missing = screen.getAllByRole('img')
  expect(missing).toHaveLength(3)
  missing.forEach((item, index) => expect(item).toBe(meters[index]))
  expect(screen.getAllByText('—')).toHaveLength(3)
  expect(screen.queryByText('+62%')).toBeNull()

  vi.mocked(panel.getStatus).mockReturnValue({ state: 'authenticating', session: 1, consoleId: 'desk' })
  view.rerender(both())
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText(/校验/)).toBeNull()

  vi.mocked(panel.getStatus).mockReturnValue({ state: 'unverified', session: 1, consoleId: 'desk' })
  view.rerender(both())
  expect(screen.getByRole('status').textContent).toBe('板卡未验证')
})

it.each(['compact', 'workspace', 'debug'] as const)('在线时 %s 不写状态', variant => {
  vi.mocked(usePanelMotion).mockReturnValue({ axes: [] })
  const view = render(<><PanelMotionNotice /><PanelMotionDisplay variant={variant} /></>)
  expect(view.container.innerHTML).not.toMatch(/面板|在线/)
})

it('未接入硬件时不显示提示', () => {
  vi.mocked(panel.hasConfiguredHardware).mockReturnValue(false)
  const view = render(<PanelMotionNotice />)
  expect(view.container.childElementCount).toBe(0)
})

it('shows the assigned dimension on the workspace and suppresses stale readings on disconnect', () => {
  const view = render(<PanelMotionDisplay variant="workspace" />)
  expect(screen.getByText('V1 · 升降')).toBeTruthy()
  expect(screen.getByText('实位 1200 mm')).toBeTruthy()
  expect(screen.getByText('Y 点动中')).toBeTruthy()
  vi.mocked(panel.getStatus).mockReturnValue({ state: 'offline', session: 1, consoleId: 'desk' })
  view.rerender(<PanelMotionDisplay variant="workspace" />)
  expect(screen.queryByText('面板离线')).toBeNull()
  expect(screen.queryByRole('meter')).toBeNull()
  expect(screen.queryByText('实位 1200 mm')).toBeNull()
  expect(screen.queryByText('Y 点动中')).toBeNull()
  expect(screen.getAllByRole('img').map(el => el.dataset.signal)).toEqual(['missing', 'missing', 'missing'])
})

it('limits physical-axis debug to the P joystick and keeps a centered input distinct from offline', () => {
  vi.mocked(usePanelMotion).mockReturnValue({ axes: [{ value: 0, enabled: false, running: false, label: '电机 M03' }] })
  render(<PanelMotionDisplay variant="debug" />)
  const joystick = screen.getByRole('meter', { name: 'P 摇杆' })
  expect(screen.getAllByRole('meter')).toHaveLength(1)
  expect(screen.queryByRole('img')).toBeNull()
  expect(within(joystick).getByText('0%')).toBeTruthy()
  expect(within(joystick).getByText('电机 M03')).toBeTruthy()
})

it.each(['offline', 'authenticating'] as const)('调试页 %s 时只显示空表，不写状态和旧提示', state => {
  vi.mocked(panel.getStatus).mockReturnValue({ state, session: 1, consoleId: 'desk' })
  const view = render(<PanelMotionDisplay variant="debug" debugNotice="先选电机" />)
  expect(screen.getByText('—')).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/离线|校验|先选电机/)
})

it('shows operator instructions on the debug strip even before a new valid motion frame', () => {
  vi.mocked(usePanelMotion).mockReturnValue({ axes: [], notice: '松开使能并回中' })
  render(<PanelMotionDisplay variant="debug" />)
  expect(screen.getByText('松开使能并回中')).toBeTruthy()
  expect(screen.getByText('—')).toBeTruthy()
})
