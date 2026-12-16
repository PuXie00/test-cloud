import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PanelJog } from '../electron/main/panel/jog'
import { motionRatio, PANEL_JOG_LEASE_MS, type PanelJogAxis, type PanelJogRequest } from '../shared/panel/jog'
import type { PanelMotionFrame } from '../shared/panel/motion'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function setup(axis: PanelJogAxis = 0) {
  const api = { jogMotor: vi.fn().mockResolvedValue({ success: true }), jogModel: vi.fn().mockResolvedValue({ success: true }) }
  const fault = vi.fn()
  const jog = new PanelJog(() => api, fault)
  let seq = 0
  const sample = (enabled: boolean, value: number, override: Partial<PanelMotionFrame> = {}) => {
    const frame: PanelMotionFrame = { seq: ++seq, at: Date.now(), session: 2, consoleId: 'test',
      enabled: [false, false, false], values: [0, 0, 0], stops: [false, false, false], deltas: [0, 0] }
    frame.enabled[axis] = enabled
    frame.values[axis] = value
    jog.frame({ ...frame, ...override })
  }
  const start = (options: Partial<Extract<PanelJogRequest, { type: 'start' }>> = {}) => jog.request({
    type: 'start', token: 'hold', seq, session: 2, generation: 10, axis,
    kind: 'model', ids: [5, 8], maxSpeed: 20, accelSeconds: 2, rangeProtect: true, ...options,
  }, 10)
  const update = () => jog.request({ type: 'update', token: 'hold', seq }, 10)
  const ready = (value = 100) => { sample(false, 0); sample(true, 0); sample(true, value) }
  return { api, jog, sample, ready, start, update, fault }
}

it('P 的死区和比例曲线在两端对称，旋钮慢转也有正速度', () => {
  expect(motionRatio(0, 5)).toBe(0)
  expect(motionRatio(0, 50)).toBeCloseTo(0.287, 2)
  expect(motionRatio(0, -100)).toBe(-1)
  expect(motionRatio(1, 5)).toBeGreaterThan(0)
})

it.each([0, 1, 2] as const)('虚轴 %i 只从本路取速度，P 回中停，旋钮回零降到原方向低速', async axis => {
  const { api, sample, start, update, ready } = setup(axis)
  ready(-25)
  expect(await start()).toBe(true)
  const first = api.jogModel.mock.calls[0][0]
  expect(first.map((item: { deviceId: number }) => item.deviceId)).toEqual([5, 8])
  expect(first[0]).toMatchObject({ virtualAxisType: axis, direction: 2 })
  expect(first[0].velocity).toBeGreaterThan(0)
  expect(first[0].velocity).toBeLessThan(20)
  expect(await update()).toBe(false)
  vi.advanceTimersByTime(200)
  sample(true, -100)
  expect(await update()).toBe(true)
  expect(api.jogModel.mock.calls[1][0][0]).toMatchObject({ direction: 2, velocity: 20, acceleration: 10, deceleration: 10 })
  vi.advanceTimersByTime(200)
  sample(true, 0)
  expect(await update()).toBe(axis !== 0)
  expect(api.jogModel.mock.calls[2][0][0]).toMatchObject(axis === 0 ?
    { direction: 0, velocity: 0 } : { direction: 2, velocity: 1 })
})

it.each([1, 2] as const)('旋钮 %i 初按不动，快速过零保留一次原向低速，再反向调速，松开立即停', async axis => {
  const { api, ready, start, sample, update } = setup(axis)
  ready(0)
  expect(await start()).toBe(false)
  sample(true, 80)
  expect(await start()).toBe(true)
  for (const value of [40, 0, -10, -30, -40, -60, -80, -100]) {
    vi.advanceTimersByTime(50)
    sample(true, value)
    expect(await update()).toBe(true)
  }
  const commands = () => api.jogModel.mock.calls.map(([items]) => [items[0].direction, items[0].velocity])
  expect(commands()).toEqual([[1, expect.any(Number)], [1, 1], [2, 20]])
  vi.advanceTimersByTime(200)
  sample(true, 0)
  expect(await update()).toBe(true)
  expect(commands().at(-1)).toEqual([2, 1])
  for (let i = 0; i < 8; i++) {
    vi.advanceTimersByTime(50)
    sample(true, 0)
    expect(await update()).toBe(true)
  }
  expect(api.jogModel).toHaveBeenCalledTimes(4)
  sample(false, 0)
  expect(commands().at(-1)).toEqual([0, 0])
})

it('限速小于 1 时过零不越限，异常归零立即停且不得在原手势内续动', async () => {
  const { api, ready, start, sample, update } = setup(2)
  ready(-100)
  expect(await start({ maxSpeed: 0.6 })).toBe(true)
  vi.advanceTimersByTime(200)
  sample(true, 0)
  expect(await update()).toBe(true)
  expect(api.jogModel).toHaveBeenCalledOnce()
  expect(api.jogModel.mock.calls[0][0][0]).toMatchObject({ direction: 2, velocity: 0.6 })
  sample(true, 0, { invalid: true })
  expect(api.jogModel.mock.calls[1][0][0]).toMatchObject({ direction: 0, velocity: 0 })
  sample(true, 30)
  expect(await update()).toBe(false)
})

it.each(['通过', '拒绝', '提前松开'])('过零降速应答%s，只有应答成功并持续按住才能在新输入上换向', async reason => {
  const { api, sample, ready, start, update, fault } = setup(1)
  ready(80)
  expect(await start()).toBe(true)
  let ack!: (result: { success: boolean; message?: string }) => void
  api.jogModel.mockReturnValueOnce(new Promise(resolve => { ack = resolve }))
  vi.advanceTimersByTime(200)
  sample(true, 0)
  const slowing = update()
  expect(api.jogModel.mock.calls[1][0][0]).toMatchObject({ direction: 1, velocity: 1 })
  for (let i = 1; i <= 8; i++) {
    vi.advanceTimersByTime(50)
    sample(true, -i * 10)
    expect(await update()).toBe(true)
  }
  expect(api.jogModel).toHaveBeenCalledTimes(2)
  if (reason === '提前松开') {
    sample(false, 0)
    expect(api.jogModel.mock.calls[2][0][0].direction).toBe(0)
  }
  ack(reason === '拒绝' ? { success: false, message: '调速失败' } : { success: true })
  expect(await slowing).toBe(reason === '通过')
  if (reason === '通过') expect(api.jogModel).toHaveBeenCalledTimes(2)
  sample(true, -100)
  expect(await update()).toBe(reason === '通过')
  expect(api.jogModel.mock.calls.map(([items]) => items[0].direction)).toEqual([1, 1, reason === '通过' ? 2 : 0])
  expect(fault.mock.calls).toEqual(reason === '拒绝' ? [['调速失败']] : [])
})

it('应答慢于 250 ms 时新输入续期，变速只取最新值，松开不等调速应答', async () => {
  const { api, ready, start, sample, update, fault } = setup()
  let ack!: (result: { success: boolean }) => void
  api.jogModel.mockReturnValueOnce(new Promise(resolve => { ack = resolve }))
  ready(20)
  const starting = start()
  expect(api.jogModel.mock.calls[0][1]).toEqual({ timeoutMs: 1000 })
  for (let i = 1; i <= 9; i++) {
    vi.advanceTimersByTime(50)
    sample(true, 20 + i * 5)
    expect(await update()).toBe(true)
  }
  expect(api.jogModel).toHaveBeenCalledOnce()
  ack({ success: true })
  expect(await starting).toBe(true)
  api.jogModel.mockReturnValueOnce(new Promise(resolve => { ack = resolve }))
  sample(true, 100)
  const changing = update()
  expect(api.jogModel.mock.calls[1][0][0]).toMatchObject({ direction: 1, velocity: 20 })
  sample(false, 100)
  expect(api.jogModel.mock.calls[2][0][0].direction).toBe(0)
  ack({ success: true })
  expect(await changing).toBe(false)
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.jogModel).toHaveBeenCalledTimes(3)
  expect(fault).not.toHaveBeenCalled()
})

it('实轴限位传递且松开使能不排在待应答的起动之后，旧回包也不能续动', async () => {
  const { api, sample, ready, start, update } = setup()
  let ack!: (result: { success: boolean }) => void
  api.jogMotor.mockReturnValueOnce(new Promise(resolve => { ack = resolve }))
  ready()
  const pending = start({ kind: 'motor', accelSeconds: 0 })
  expect(api.jogMotor.mock.calls[0][0][0]).toMatchObject({ rangeProtectEnable: 1, direction: 1, velocity: 20, acceleration: 0 })
  sample(false, 100)
  expect(api.jogMotor.mock.calls[1][0][0]).toMatchObject({ rangeProtectEnable: 1, direction: 0, velocity: 0 })
  ack({ success: true })
  expect(await pending).toBe(false)
  expect(await update()).toBe(false)
  expect(api.jogMotor).toHaveBeenCalledTimes(2)
})

it('禁止带偏转接管、跨代次、未读速度、错误目标和旋钮直接控制电机', async () => {
  const { api, sample, start, ready } = setup(2)
  sample(true, 0)
  sample(true, 65)
  expect(await start()).toBe(false)
  sample(false, 65)
  sample(true, 65)
  expect(await start()).toBe(false)
  ready()
  for (const invalid of [{ kind: 'motor' as const }, { axis: 1 as const }, { maxSpeed: 0 }, { maxSpeed: Infinity },
    { ids: [8, 8] }, { ids: [] }, { ids: [0] }, { session: 1 }, { generation: 9 }, { seq: 500 }]) {
    expect(await start(invalid)).toBe(false)
  }
  expect(api.jogModel).not.toHaveBeenCalled()
  expect(api.jogMotor).not.toHaveBeenCalled()
})

it.each(['反向', '两路使能', '停止键', '过期', '失联', '渲染端挂起'])('%s 时撤销原目标且不可续期', async reason => {
  const { api, ready, start, sample, update, jog } = setup()
  ready()
  expect(await start()).toBe(true)
  if (reason === '反向') sample(true, -5.1)
  if (reason === '两路使能') sample(true, 100, { enabled: [true, true, false] })
  if (reason === '停止键') sample(true, 100, { stops: [true, false, false] })
  if (reason === '过期') sample(true, 100, { at: Date.now() - PANEL_JOG_LEASE_MS })
  if (reason === '失联') jog.reset()
  if (reason === '渲染端挂起') {
    for (let i = 0; i < 5; i++) { vi.advanceTimersByTime(50); sample(true, 100) }
  }
  expect(api.jogModel).toHaveBeenCalledTimes(2)
  expect(api.jogModel.mock.calls[1][0][0].direction).toBe(0)
  sample(true, 100)
  expect(await update()).toBe(false)
})

it('起动和保护停止均断线仍请求停止，同一错误只报一次', async () => {
  const { api, ready, start, fault } = setup()
  api.jogModel.mockRejectedValue(new Error('断线'))
  ready()
  expect(await start()).toBe(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(api.jogModel.mock.calls[1][0][0].direction).toBe(0)
  expect(fault).toHaveBeenCalledOnce()
  expect(fault).toHaveBeenCalledWith('断线')
})

it('起动被拒时保留主控错误，即使保护停令成功也要提示', async () => {
  const { api, ready, start, fault } = setup()
  api.jogModel.mockResolvedValueOnce({ success: false, message: '未耦合' })
  ready()
  expect(await start()).toBe(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(api.jogModel.mock.calls[1][0][0].direction).toBe(0)
  expect(fault.mock.calls).toEqual([['未耦合']])
})

it.each(['model', 'motor'] as const)('%s 释放使能时仅显示主控原始错误，重复停令不重复提示', async kind => {
  const { api, jog, ready, start, sample, fault, update } = setup()
  ready()
  expect(await start({ kind })).toBe(true)
  const send = kind === 'motor' ? api.jogMotor : api.jogModel
  send.mockResolvedValueOnce({ success: false, message: '设备不在线' })
  sample(false, 100)
  expect(await jog.request({ type: 'stop', token: 'hold' }, 10)).toBe(false)
  expect(send).toHaveBeenCalledTimes(2)
  expect(fault).toHaveBeenCalledOnce()
  expect(fault).toHaveBeenCalledWith('设备不在线')
  sample(true, 100)
  expect(await update()).toBe(false)
})

it('主控明确拒绝调速时透传原因，保护停令失败无文案时沿用普通点动提示', async () => {
  const { api, ready, start, sample, update, fault } = setup()
  ready()
  expect(await start()).toBe(true)
  api.jogModel.mockResolvedValueOnce({ success: false, message: '速度超限' })
    .mockResolvedValueOnce({ success: false })
  vi.advanceTimersByTime(200)
  sample(true, 60)
  expect(await update()).toBe(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(api.jogModel.mock.calls[2][0][0].direction).toBe(0)
  expect(fault.mock.calls).toEqual([['速度超限'], ['点动指令失败']])
})

it('无有效应答不续动，也不生成主控返回的错误', async () => {
  const { api, ready, start, update, fault } = setup()
  api.jogModel.mockResolvedValue(undefined)
  ready()
  expect(await start()).toBe(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(api.jogModel.mock.calls[1][0][0].direction).toBe(0)
  expect(await update()).toBe(false)
  expect(fault).not.toHaveBeenCalled()
})

it('起动请求滞后至直接反向或撤销后，拒绝按旧采样重新起动', async () => {
  const { jog, ready, start, api, sample } = setup()
  ready()
  sample(true, -60)
  expect(await start({ seq: 3 })).toBe(false)
  expect(api.jogModel).not.toHaveBeenCalled()
  ready()
  expect(await start()).toBe(true)
  expect(await jog.request({ type: 'stop', token: 'hold' }, 10)).toBe(true)
  expect(await start()).toBe(false)
  expect(api.jogModel).toHaveBeenCalledTimes(2)
})

it('界面停止命中占用设备时停止整个点动组，按住不能再变速', async () => {
  const { jog, ready, start, api, sample, update } = setup()
  ready()
  expect(await start()).toBe(true)
  jog.interrupt([7])
  expect(api.jogModel).toHaveBeenCalledOnce()
  jog.interrupt([8])
  expect(api.jogModel.mock.calls[1][0].map((item: { direction: number }) => item.direction)).toEqual([0, 0])
  sample(true, 30)
  expect(await update()).toBe(false)
})
