// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PanelMotionFrame } from '../shared/panel/motion'
import { usePanelMotionInput, usePanelMotionTarget, usePanelMotion, type PanelMotionTarget } from '../src/app/panel/panel-motion'
import { panel } from '../src/app/panel/panel-events'
import { panelLampColor } from '../src/app/panel/panel-lights'
import { getManualHoldIds } from '../src/app/hot-standby/manual-hold-registry'
import { tryStartScreenJog, endScreenJog } from '../src/app/pages/console/hooks/jog-start-throttle'

const windows = [window]
const session = Symbol('plc')
let receive: (frame: PanelMotionFrame) => void
const start = vi.fn()
const preview = [vi.fn(), vi.fn(), vi.fn()]
const jog = vi.fn()
let seq = 0
let time = 10000
const target = (id = 5, moving = false): PanelMotionTarget => ({
  kind: 'model', key: 'test/' + id, axes: preview.map((fn, index) => ({
    label: 'V' + index, ids: [id], maxSpeed: 20, accelSeconds: 2, running: moving, preview: fn, onJogStart: start,
  })),
})

function Readout() {
  const { axes } = usePanelMotion()
  return <output>{axes.map(axis => axis.running ? '运行' : String(axis.value)).join('/')}</output>
}
function Owner({ spec, enabled = true }: {spec: PanelMotionTarget | null; enabled?: boolean}) {
  usePanelMotionInput(windows, enabled, session, 'test')
  usePanelMotionTarget(spec)
  return <Readout />
}

async function frame(values: PanelMotionFrame['values'] = [0, 0, 0], held = -1, deltas: PanelMotionFrame['deltas'] = [0, 0]) {
  await act(async () => {
    vi.advanceTimersByTime(50)
    time += 50
    receive({ values, deltas, session: 1, seq: ++seq, consoleId: 'desk', at: Date.now(),
      enabled: [held === 0, held === 1, held === 2], stops: [false, false, false] })
  })
}
const lamp = (control: string) => vi.mocked(panel.setLights).mock.calls.at(-1)?.[0].find(x => x.control === control)?.rgb

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  time += 1000
  vi.spyOn(performance, 'now').mockImplementation(() => time)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(panel, 'getStatus').mockReturnValue({ session: 1, consoleId: 'desk', state: 'online', stopGeneration: 4 })
  vi.spyOn(panel, 'setLights').mockImplementation(() => {})
  jog.mockResolvedValue(true)
  vi.stubGlobal('panelApi', { onMotion: (fn: typeof receive) => { receive = fn; return () => {} }, jog })
})
afterEach(() => {
  cleanup()
  endScreenJog()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('未使能时按实际采样时长和编码器增量改影子，速率尾段不重复累加', async () => {
  render(<Owner spec={target()} />)
  await frame()
  await frame([100, -35, 10], -1, [-7, 2])
  expect(preview[0]).toHaveBeenCalledWith(1)
  expect(preview[1].mock.calls[0][0]).toBeCloseTo(-0.7)
  expect(preview[2]).toHaveBeenCalledWith(0.2)
  expect(lamp('RTopLeft')).toEqual(panelLampColor('active'))
  expect(lamp('RTopRight')).toEqual(panelLampColor('unavailable'))
  expect(screen.getByText('100/-35/10')).toBeTruthy()
  await frame([0, -35, 10])
  await frame()
  for (const fn of preview) expect(fn).toHaveBeenCalledOnce()
  expect(jog).not.toHaveBeenCalled()
})

it('先按使能并转动，回包和遥测都到达后只点亮对应轴，松开不把余量带入影子', async () => {
  const page = render(<Owner spec={target()} />)
  await frame()
  await frame(undefined, 1)
  await frame([0, 25, 0], 1, [5, 0])
  expect(jog).toHaveBeenCalledWith(expect.objectContaining({ type: 'start', ids: [5], axis: 1, generation: 4 }))
  expect(getManualHoldIds()).toEqual([5])
  expect(start).toHaveBeenCalledOnce()
  expect(lamp('RTopRight')).toEqual(panelLampColor('active'))
  page.rerender(<Owner spec={target(5, true)} />)
  expect(screen.getByText('0/运行/0')).toBeTruthy()
  expect(lamp('RTopRight')).toEqual(panelLampColor('running'))
  await frame([0, 75, 0], 1)
  expect(jog.mock.calls.at(-1)?.[0].type).toBe('update')
  expect(tryStartScreenJog()).toBe(false)
  await frame([0, 50, 0], -1, [1, 0])
  expect(jog.mock.calls.at(-1)?.[0].type).toBe('stop')
  expect(getManualHoldIds()).toEqual([])
  page.rerender(<Owner spec={target()} />)
  await frame([0, 25, 0], -1, [1, 0])
  expect(preview[1]).not.toHaveBeenCalled()
  await frame()
  await frame([0, 5, 0], -1, [1, 0])
  expect(preview[1]).toHaveBeenCalledWith(0.1)
})

it('先推后使能、初次已按住、等待回中、界面点动占用时都不直接起动', async () => {
  render(<Owner spec={target()} />)
  await frame(undefined, 0)
  await frame([80, 0, 0], 0)
  await frame()
  await frame([80, 0, 0])
  await frame([80, 0, 0], 0)
  await frame(undefined, 0)
  await frame([80, 0, 0], 0)
  expect(tryStartScreenJog()).toBe(true)
  await frame()
  await frame(undefined, 0)
  await frame([80, 0, 0], 0)
  expect(jog).not.toHaveBeenCalled()
})

it.each(['选中目标', '焦点', '弹窗', '页面', '超时', '运动反馈'])('%s 变更停止原来的目标，禁止按住时自动接管', async reason => {
  const page = render(<Owner spec={target()} />)
  await frame()
  await frame(undefined, 0)
  await frame([60, 0, 0], 0)
  const token = jog.mock.calls[0][0].token
  if (reason === '运动反馈') {
    page.rerender(<Owner spec={target(5, true)} />)
    page.rerender(<Owner spec={target(5, false)} />)
  }
  if (reason === '选中目标') page.rerender(<Owner spec={target(6)} />)
  if (reason === '页面') page.rerender(<Owner spec={target()} enabled={false} />)
  if (reason === '超时') act(() => vi.advanceTimersByTime(300))
  if (reason === '焦点') {
    vi.mocked(document.hasFocus).mockReturnValue(false)
    act(() => { window.dispatchEvent(new Event('blur')) })
  }
  if (reason === '弹窗') {
    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    document.body.append(modal)
    await frame([60, 0, 0], 0)
    modal.remove()
  }
  expect(jog.mock.calls.at(-1)?.[0]).toEqual({ type: 'stop', token })
  await frame([60, 0, 0], 0)
  expect(jog).toHaveBeenCalledTimes(2)
})
