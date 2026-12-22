// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PanelMotionSampler, type PanelMotionFrame } from '../shared/panel/motion'
import { PanelJog } from '../electron/main/panel/jog'
import type { PanelJogRequest } from '../shared/panel/jog'
import { toast } from 'sonner'
import { usePanelMotionInput, usePanelMotionTarget, usePanelMotion, type PanelMotionTarget } from '../src/app/panel/panel-motion'
import { panel } from '../src/app/panel/panel-events'
import { panelLampColor } from '../src/app/panel/panel-lights'
import { getManualHoldIds } from '../src/app/hot-standby/manual-hold-registry'
import {
  cancelWaitingJog, endScreenJog, readJogCoast, tryStartScreenJog,
} from '../src/app/pages/console/hooks/jog-start-throttle'
import type { JogClearance } from '../src/app/pages/console/hooks/jog-clearance'

const windows = [window]
const session = Symbol('plc')
let receive: (frame: PanelMotionFrame) => void
const start = vi.fn()
const preview = [vi.fn(), vi.fn(), vi.fn()]
const jog = vi.fn()
let fault: (message: string) => void
let seq = 0
let time = 10000
const target = (id = 5, moving = false): PanelMotionTarget => ({
  kind: 'model', key: 'test/' + id, axes: preview.map((fn, index) => ({
    modelRunDirections: index === 0 ? { [id]: 2 as const } : undefined,
    label: 'V' + index, ids: [id], maxSpeed: 20, accelSeconds: 2, running: moving, preview: fn, onJogStart: start,
  })),
})

function Readout() {
  const { axes, notice } = usePanelMotion()
  return <><output>{axes.map(axis => axis.running ? '运行' : String(axis.value)).join('/')}</output>
    {notice && <span>{notice}</span>}</>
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
  vi.stubGlobal('panelApi', {
    onMotion: (fn: typeof receive) => { receive = fn; return () => {} }, jog,
    onJogFault: (fn: typeof fault) => { fault = fn; return () => {} },
  })
})
afterEach(() => {
  cleanup()
  jog.mockReset()
  endScreenJog()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
})

function renderPanelAxis(axis: 0 | 1 | 2, spec = target()) {
  const data = Buffer.alloc(256)
  const sampler = new PanelMotionSampler('desk', 1)
  const send = vi.fn().mockResolvedValue({ success: true })
  const fault = vi.fn()
  const api = spec.kind === 'model' ? { jogModel: send, jogMotor: vi.fn() } : { jogModel: vi.fn(), jogMotor: send }
  const main = new PanelJog(() => api, fault)
  jog.mockImplementation((request: PanelJogRequest) => main.request(request, 4))
  const page = render(<Owner spec={spec} />)
  const sample = async (pressed: boolean, position: number) => {
    await act(async () => {
      vi.advanceTimersByTime(50)
      time += 50
      data[[70, 74, 77][axis]] = Number(pressed)
      if (axis === 0) data.writeInt8(position, 71)
      else data.writeUInt16BE(position & 0xffff, axis === 1 ? 93 : 95)
      const report = sampler.read(data, time)
      main.frame(report)
      receive(report)
    })
  }
  return { page, sampler, sample, send, fault }
}

it.each([[10, 9.3], [100, 23.2]])('P 灵敏度 %i%% 仅影响中段，满杆按模型速度下发，回中低速，松开停止', async (p, midSpeed) => {
  const model = target()
  model.axes[0]!.maxSpeed = 58
  const { sampler, sample, send } = renderPanelAxis(0, model)
  sampler.setSensitivity({ p, r: 50, y: 50 })
  await sample(false, 0)
  await sample(true, 0)
  await sample(true, 5)
  expect(send).not.toHaveBeenCalled()
  expect(screen.queryByText(/零位低速/)).toBeNull()
  await sample(true, 43)
  expect(screen.getByText('43/0/0')).toBeTruthy()
  expect(send.mock.calls[0][0][0]).toMatchObject({ direction: 1, velocity: midSpeed })
  for (let i = 0; i < 4; i++) await sample(true, 100)
  expect(send.mock.calls[1][0][0]).toMatchObject({ direction: 1, velocity: 58, acceleration: 29, deceleration: 29 })
  for (const value of [5, 0, -3, -5, 0, 3, 0, 0]) {
    await sample(true, value)
    expect(screen.getByText('P 零位低速，松开停止')).toBeTruthy()
    expect(getManualHoldIds()).toEqual([5])
  }
  expect(send).toHaveBeenCalledTimes(3)
  expect(send.mock.calls[2][0][0]).toMatchObject({ direction: 1, velocity: 0.1 })
  await sample(false, 0)
  expect(send).toHaveBeenCalledTimes(4)
  expect(send.mock.calls[3][0][0]).toMatchObject({ direction: 0, velocity: 0 })
  expect(screen.queryByText(/零位低速/)).toBeNull()
  expect(getManualHoldIds()).toEqual([])
})

it.each([0, 1, 2] as const)('面板轴 %i 保留每台模型的速度和时间，单台参数变化时停止整组', async axis => {
  const models = (secondSpeed: number) => {
    const group = target()
    const spec = group.axes[axis]!
    spec.ids = [5, 8]
    spec.accelSeconds = 4
    spec.deviceParams = {
      5: { maxSpeed: 20, accelSeconds: 2 },
      8: { maxSpeed: secondSpeed, accelSeconds: 4 },
    }
    if (axis === 0) spec.modelRunDirections = { 5: 1, 8: 2 }
    return group
  }
  const { page, sample, send } = renderPanelAxis(axis, models(32))
  await sample(false, 0)
  await sample(true, 0)
  await sample(true, axis === 0 ? 100 : 40)
  expect(send.mock.calls[0][0]).toEqual([
    expect.objectContaining({ deviceId: 5, direction: axis === 0 ? 2 : 1, velocity: 20, acceleration: 10, deceleration: 10 }),
    expect.objectContaining({ deviceId: 8, direction: 1, velocity: 32, acceleration: 8, deceleration: 8 }),
  ])
  page.rerender(<Owner spec={models(32)} />)
  expect(send).toHaveBeenCalledOnce()
  page.rerender(<Owner spec={models(36)} />)
  expect(send.mock.calls[1][0]).toEqual([
    expect.objectContaining({ deviceId: 5, direction: 0 }),
    expect.objectContaining({ deviceId: 8, direction: 0 }),
  ])
  expect(getManualHoldIds()).toEqual([])
})

it('实轴 P 传递逐台参数和电机轴方向，重新配置单台方向时停止原组', async () => {
  const motors = (direction: 0 | 1): PanelMotionTarget => ({
    kind: 'motor', key: 'motors', rangeProtect: true, axes: [{
      label: '实轴', ids: [5, 8], running: false, maxSpeed: 40, accelSeconds: 0,
      motorDirections: { 5: 0, 8: direction },
      deviceParams: { 5: { maxSpeed: 40, accelSeconds: 0 }, 8: { maxSpeed: 100, accelSeconds: 0 } },
    }, null, null],
  })
  const { page, sample, send } = renderPanelAxis(0, motors(1))
  await sample(false, 0)
  await sample(true, 0)
  await sample(true, 100)
  expect(send.mock.calls[0][0]).toEqual([
    { deviceId: 5, direction: 2, velocity: 40, acceleration: 0, deceleration: 0, rangeProtectEnable: 1 },
    { deviceId: 8, direction: 1, velocity: 100, acceleration: 0, deceleration: 0, rangeProtectEnable: 1 },
  ])
  page.rerender(<Owner spec={motors(0)} />)
  expect(send.mock.calls[1][0]).toEqual([
    expect.objectContaining({ deviceId: 5, direction: 0 }),
    expect.objectContaining({ deviceId: 8, direction: 0 }),
  ])
  expect(getManualHoldIds()).toEqual([])
})

it('P 保持按住时模型运行方向变更，立即停止原目标且不会自动反向起动', async () => {
  const model = target()
  model.axes[0]!.modelRunDirections = { 5: 1 }
  const { page, sample, send } = renderPanelAxis(0, model)
  await sample(false, 0)
  await sample(true, 0)
  await sample(true, 100)
  expect(send.mock.calls[0][0][0]).toMatchObject({ deviceId: 5, direction: 2, velocity: 20 })
  page.rerender(<Owner spec={target()} />)
  expect(send.mock.calls[1][0][0]).toMatchObject({ deviceId: 5, direction: 0, velocity: 0 })
  expect(getManualHoldIds()).toEqual([])
  for (const value of [100, 0, 20, 80, 100]) await sample(true, value)
  expect(send).toHaveBeenCalledTimes(2)
})

it('P 按住使能过零换向复用同一目标，松开时不等待下一次调速', async () => {
  const { sample, send, fault } = renderPanelAxis(0)
  await sample(false, 0)
  await sample(true, 0)
  await sample(true, -100)
  for (const value of [-20, -4, 30, 60, 70, 80, 90, 100]) await sample(true, value)
  await sample(false, 100)
  expect(send.mock.calls.map(([items]) => [items[0].direction, items[0].velocity]))
    .toEqual([[2, 20], [2, 0.1], [1, 20], [0, 0]])
  expect(start).toHaveBeenCalledOnce()
  expect(new Set(jog.mock.calls.map(([req]) => req.token)).size).toBe(1)
  expect(fault).not.toHaveBeenCalled()
})

it('按住 R 拧到 50 即按满速点动，再拧不变速，反拧一格减速，拧回起点只剩低速，松开停止', async () => {
  const { sample, send } = renderPanelAxis(1)
  await sample(false, 0)
  await sample(true, 0)
  await sample(true, 20)
  expect(screen.getByText('0/100/0')).toBeTruthy()
  expect(send.mock.calls[0][0][0]).toMatchObject({ direction: 1, virtualAxisType: 1, velocity: 20 })
  for (let i = 0; i < 6; i++) await sample(true, 40)
  expect(screen.getByText('0/100/0')).toBeTruthy()
  expect(send).toHaveBeenCalledOnce()
  await sample(true, 39)
  expect(screen.getByText('0/95/0')).toBeTruthy()
  expect(send.mock.calls[1][0][0].velocity).toBeLessThan(20)
  for (let i = 0; i < 4; i++) await sample(true, 20)
  expect(send.mock.calls.at(-1)?.[0][0]).toMatchObject({ direction: 1, velocity: 0.1 })
  await sample(false, 20)
  expect(send.mock.calls.at(-1)?.[0][0]).toMatchObject({ direction: 0, velocity: 0 })
})

it('从按键板计数到点动命令，按住 R 停转保持 60%，反拧减速，松开立即只停一次', async () => {
  const { sample, send, fault } = renderPanelAxis(1)
  await sample(false, 100)
  await sample(true, 100)
  await sample(true, 112)
  for (let i = 0; i < 20; i++) await sample(true, 112)
  expect(screen.getByText('0/60/0')).toBeTruthy()
  expect(lamp('RTopRight')).toEqual(panelLampColor('active'))
  expect(send).toHaveBeenCalledOnce()
  const initial = send.mock.calls[0][0][0]
  expect(initial).toMatchObject({ direction: 1, virtualAxisType: 1, deviceId: 5 })
  await sample(true, 108)
  expect(screen.getByText('0/40/0')).toBeTruthy()
  expect(send.mock.calls[1][0][0].direction).toBe(1)
  expect(send.mock.calls[1][0][0].velocity).toBeLessThan(initial.velocity)
  await sample(false, 109)
  expect(screen.getByText('0/0/0')).toBeTruthy()
  expect(send).toHaveBeenCalledTimes(3)
  expect(send.mock.calls[2][0][0]).toMatchObject({ direction: 0, velocity: 0, deviceId: 5 })
  expect(preview[1]).not.toHaveBeenCalled()
  await sample(false, 110)
  expect(preview[1]).not.toHaveBeenCalled()
  await sample(false, 111)
  expect(preview[1]).toHaveBeenCalledWith(0.1)
  expect(send).toHaveBeenCalledTimes(3)
  expect(fault).not.toHaveBeenCalled()
})

it.each([1, 2] as const)('旋钮 %i 同一次按住从正向到反向或反向到正向，无中间停令或二次起动', async axis => {
  const { sample: turn, send, fault, page } = renderPanelAxis(axis)
  const sign = axis === 1 ? 1 : -1
  const sample = (pressed: boolean, offset: number) => turn(pressed, sign * offset)
  await sample(false, 0)
  await sample(true, 0)
  await sample(true, 0)
  expect(send).not.toHaveBeenCalled()
  await sample(true, 12)
  page.rerender(<Owner spec={target(5, true)} />)
  for (const value of [8, 4, 0, 0]) await sample(true, value)
  expect(screen.getByText((axis === 1 ? 'R' : 'Y') + ' 零位低速，松开停止')).toBeTruthy()
  expect(getManualHoldIds()).toEqual([5])
  expect(send.mock.calls[1][0][0]).toMatchObject({ direction: axis, velocity: 0.1 })
  for (const value of [-3, -6, -9, -12]) await sample(true, value)
  expect(send.mock.calls[2][0][0]).toMatchObject({ direction: 3 - axis, virtualAxisType: axis, deviceId: 5 })
  expect(send.mock.calls[2][0][0].velocity).toBe(send.mock.calls[0][0][0].velocity)
  expect(screen.queryByText(/零位低速/)).toBeNull()
  expect(start).toHaveBeenCalledOnce()
  await sample(false, -12)
  expect(send.mock.calls.map(([items]) => items[0].direction)).toEqual([axis, axis, 3 - axis, 0])
  expect(new Set(jog.mock.calls.map(([req]) => req.token)).size).toBe(1)
  expect(getManualHoldIds()).toEqual([])
  expect(fault).not.toHaveBeenCalled()
})

it('未按使能时 P、R、Y 按各自灵敏度控制影子，使用同帧设置且只缩放一次', async () => {
  const sampler = new PanelMotionSampler('desk', 1)
  sampler.setSensitivity({ p: 10, r: 10, y: 75 })
  const input = Buffer.alloc(256)
  render(<Owner spec={target()} />)
  act(() => receive(sampler.read(input, time)))
  input.writeInt8(100, 71)
  input.writeUInt16BE(65526, 93)
  input.writeUInt16BE(4, 95)
  act(() => {
    vi.advanceTimersByTime(50)
    receive(sampler.read(input, time += 50))
  })
  expect(preview[0].mock.calls[0][0]).toBe(0.05)
  input.writeInt8(43, 71)
  act(() => {
    vi.advanceTimersByTime(50)
    receive(sampler.read(input, time += 50))
  })
  expect(preview[0].mock.calls[1][0]).toBeCloseTo(0.008, 5)
  expect(preview[1].mock.calls[0][0]).toBeCloseTo(-0.1)
  expect(preview[2].mock.calls[0][0]).toBeCloseTo(0.3)
  expect(jog).not.toHaveBeenCalled()
})

it('松开时 IPC 抛出错误，显示原始错误文案', async () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue(1)
  render(<Owner spec={target()} />)
  await frame()
  await frame(undefined, 2)
  await frame([0, 0, -30], 2)
  jog.mockRejectedValueOnce(new Error('连接已断开'))
  await frame()
  expect(error).toHaveBeenCalledOnce()
  expect(error).toHaveBeenCalledWith('连接已断开')
})

it('未使能时按实际采样时长和编码器增量改影子，速率尾段不重复累加', async () => {
  render(<Owner spec={target()} />)
  await frame()
  await frame([100, -35, 10], -1, [-7, 2])
  expect(preview[0]).toHaveBeenCalledWith(0.05)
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

/** clear 由测试控制，模拟手动页对回原、减速和故障的判断。 */
function gated() {
  const spec = target()
  const state: { current: JogClearance } = { current: { state: 'ready' } }
  for (const axis of spec.axes) axis!.clear = () => state.current
  const starts = () => jog.mock.calls.filter(([request]) => request.type === 'start').length
  const press = async (value = 60) => {
    await frame()
    await frame(undefined, 0)
    await frame([value, 0, 0], 0)
  }
  return { spec, state, starts, press }
}

it('松开后还在减速就再按使能推杆，按住等停稳后自动接着动，不用重按', async () => {
  const { spec, state, starts, press } = gated()
  render(<Owner spec={spec} />)
  await press()
  expect(starts()).toBe(1)
  await frame()
  expect(readJogCoast('model', 5)?.axis).toBe(0)
  state.current = { state: 'wait', notice: '虚轴 1 正在减速，停稳后接着动' }
  await press(40)
  for (let i = 0; i < 20; i++) await frame([40, 0, 0], 0)
  expect(starts()).toBe(1)
  expect(screen.getByText('虚轴 1 正在减速，停稳后接着动')).toBeTruthy()
  // 回中只收起提示，不算松开
  await frame(undefined, 0)
  expect(screen.queryByText(/正在减速/)).toBeNull()
  state.current = { state: 'ready' }
  await frame([30, 0, 0], 0)
  expect(starts()).toBe(2)
  expect(screen.queryByText(/正在减速/)).toBeNull()
})

it('等停稳时松开、按了停止或等满 10 秒都作罢，停稳后不会自己动，重按才起动', async () => {
  const { spec, state, starts, press } = gated()
  render(<Owner spec={spec} />)
  for (const reason of ['松开', '停止', '超时']) {
    state.current = { state: 'wait', notice: '正在停止回原，停稳后点动' }
    await press()
    if (reason === '松开') await frame([60, 0, 0])
    if (reason === '停止') {
      act(() => cancelWaitingJog())
      expect(screen.getByText('已停止，松开后重按')).toBeTruthy()
    }
    if (reason === '超时') {
      for (let i = 0; i < 201; i++) await frame([60, 0, 0], 0)
      expect(screen.getByText('设备还没停稳，检查后重按')).toBeTruthy()
    }
    state.current = { state: 'ready' }
    for (let i = 0; i < 5; i++) await frame([60, 0, 0], reason === '松开' ? -1 : 0)
    expect(starts()).toBe(0)
  }
  await press()
  expect(starts()).toBe(1)
  // 已经在点动时，屏幕上的停止由主进程撤销，这里不插手
  act(() => cancelWaitingJog())
  expect(getManualHoldIds()).toEqual([5])
})

it('不能动时说明原因，条件恢复后也要松开重按', async () => {
  const { spec, state, starts, press } = gated()
  render(<Owner spec={spec} />)
  state.current = { state: 'blocked', notice: '虚轴 2 正在减速，停稳后再操作' }
  await press()
  expect(screen.getByText('虚轴 2 正在减速，停稳后再操作')).toBeTruthy()
  state.current = { state: 'ready' }
  for (let i = 0; i < 12; i++) await frame([60, 0, 0], 0)
  expect(starts()).toBe(0)
  expect(screen.getByText('虚轴 2 正在减速，停稳后再操作')).toBeTruthy()
  await press()
  expect(starts()).toBe(1)
})

it('停止还没应答、起动间隔没到时保持按住，条件满足后起动一次', async () => {
  const { spec, starts, press } = gated()
  render(<Owner spec={spec} />)
  await press()
  let stopped!: (ok: boolean) => void
  jog.mockImplementationOnce(() => new Promise(resolve => { stopped = resolve }))
  await frame()
  expect(jog.mock.calls.at(-1)?.[0].type).toBe('stop')
  await press()
  for (let i = 0; i < 12; i++) await frame([60, 0, 0], 0)
  expect(starts()).toBe(1)
  expect(screen.getByText('正在停止，停稳后接着动')).toBeTruthy()
  await act(async () => stopped(true))
  await frame([60, 0, 0], 0)
  expect(starts()).toBe(2)
  // 立刻松开重按：离上次起动不足 500 ms，按住到时间再起动
  await frame()
  await press()
  expect(starts()).toBe(2)
  for (let i = 0; i < 10; i++) await frame([60, 0, 0], 0)
  expect(starts()).toBe(3)
  // 等间隔时按了停止，到时间也不起动
  await frame()
  await press()
  act(() => cancelWaitingJog())
  for (let i = 0; i < 12; i++) await frame([60, 0, 0], 0)
  expect(starts()).toBe(3)
})

it('没有这根虚轴、速度无效、别处正在点动，各有各的提示', async () => {
  const { spec, press } = gated()
  const page = render(<Owner spec={spec} />)
  page.rerender(<Owner spec={{ ...spec, key: 'no-axis', axes: [null, spec.axes[1], null] }} />)
  await press()
  expect(screen.getByText('所选物体没有虚轴 1')).toBeTruthy()
  page.rerender(<Owner spec={{ ...spec, key: 'fault', axes: [{ ...spec.axes[0]!, maxSpeed: 0, refusal: '升降台 报警（超行程），先复位' }, null, null] }} />)
  await press()
  expect(screen.getByText('升降台 报警（超行程），先复位')).toBeTruthy()
  page.rerender(<Owner spec={spec} />)
  expect(tryStartScreenJog()).toBe(true)
  await press()
  expect(screen.getByText('屏幕上正在点动，松开后再操作')).toBeTruthy()
  expect(jog).not.toHaveBeenCalled()
})

it('主控拒绝起动时补上设备状态，已经动起来后的调速失败照原文', async () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue(1)
  const { spec, press } = gated()
  spec.axes[0]!.refusal = '升降台 正在停止，停稳后再操作'
  render(<Owner spec={spec} />)
  let answer!: (ok: boolean) => void
  jog.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  await press()
  act(() => fault('点动指令失败'))
  expect(error).toHaveBeenLastCalledWith('点动指令失败：升降台 正在停止，停稳后再操作')
  await act(async () => answer(false))
  time += 500
  await press()
  act(() => fault('调速失败'))
  expect(error).toHaveBeenLastCalledWith('调速失败')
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
