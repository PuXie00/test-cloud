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
    modelRunDirections: axis === 0 && options.kind !== 'motor' ? { 5: 2, 8: 2 } : undefined,
    motorDirections: options.kind === 'motor' ? { 5: 1, 8: 1 } : undefined,
    kind: 'model', ids: [5, 8], maxSpeed: 20, accelSeconds: options.kind === 'motor' ? 0 : 2, rangeProtect: true, ...options,
  }, 10)
  const update = () => jog.request({ type: 'update', token: 'hold', seq }, 10)
  const ready = (value = 100) => { sample(false, 0); sample(true, 0); sample(true, value) }
  return { api, jog, sample, ready, start, update, fault }
}

it('P 混选正反向模型逐台换算，上推、回中低速、下推和松开均保留原目标', async () => {
  const { api, ready, start, sample, update } = setup()
  ready(100)
  expect(await start({ ids: [8, 5], modelRunDirections: { 5: 2, 8: 1 } })).toBe(true)
  for (const value of [0, -100]) {
    vi.advanceTimersByTime(200)
    sample(true, value)
    expect(await update()).toBe(true)
  }
  sample(false, -100)
  const commands = api.jogModel.mock.calls.map(([items]) =>
    items.map(({ deviceId, direction, velocity }: { deviceId: number; direction: number; velocity: number }) =>
      [deviceId, direction, velocity]))
  expect(commands).toEqual([
    [[8, 2, 20], [5, 1, 20]],
    [[8, 2, 0.1], [5, 1, 0.1]],
    [[8, 1, 20], [5, 2, 20]],
    [[8, 0, 0], [5, 0, 0]],
  ])
})

it('模型虚轴 1 缺少任一运行方向或方向非法时整组拒绝起动', async () => {
  const { api, ready, start } = setup()
  ready()
  expect(await start({ modelRunDirections: undefined })).toBe(false)
  expect(await start({ modelRunDirections: { 5: 1 } })).toBe(false)
  // @ts-expect-error 模拟 IPC 收到约定范围外的运行方向。
  expect(await start({ modelRunDirections: { 5: 1, 8: 3 } })).toBe(false)
  expect(api.jogModel).not.toHaveBeenCalled()
})

it.each([0, 1, 2] as const)('模型虚轴 %i 同一幅度逐台取满程速度和加减速时间，起动后参数锁定', async axis => {
  const { api, ready, start, sample, update } = setup(axis)
  const deviceParams = { 5: { maxSpeed: 6.09, accelSeconds: 2 }, 8: { maxSpeed: 10, accelSeconds: 4 } }
  ready(100)
  expect(await start({ ids: [8, 5], deviceParams })).toBe(true)
  expect(api.jogModel.mock.calls[0][0]).toEqual([
    { deviceId: 8, virtualAxisType: axis, direction: 1, velocity: 10, acceleration: 2.5, deceleration: 2.5 },
    { deviceId: 5, virtualAxisType: axis, direction: 1, velocity: 6, acceleration: 3, deceleration: 3 },
  ])
  deviceParams[8].maxSpeed = 1
  deviceParams[8].accelSeconds = 1
  vi.advanceTimersByTime(200)
  sample(true, 50)
  expect(await update()).toBe(true)
  const base = axis === 0 ? 0 : 0.1
  const speed = (max: number) => Math.round((base + (max - base) * motionRatio(axis, 50)) * 10) / 10
  expect(api.jogModel.mock.calls[1][0]).toMatchObject([
    { deviceId: 8, velocity: speed(10), acceleration: speed(10) / 4, deceleration: speed(10) / 4 },
    { deviceId: 5, velocity: speed(6), acceleration: speed(6) / 2, deceleration: speed(6) / 2 },
  ])
})

it('电机 P 混选时按每台实轴的方向、默认速度和主控默认加减速点动', async () => {
  const { api, sample, update, start } = setup()
  const frame = { sensitivity: { p: 100, r: 50, y: 50 } }
  sample(false, 0, frame)
  sample(true, 0, frame)
  sample(true, 52.5, frame)
  const motorDirections = { 5: 0, 8: 1 } as const
  const deviceParams = { 5: { maxSpeed: 100, accelSeconds: 0 }, 8: { maxSpeed: 60, accelSeconds: 0 } }
  expect(await start({ kind: 'motor', motorDirections, deviceParams })).toBe(true)
  expect(api.jogMotor.mock.calls[0][0]).toEqual([
    { deviceId: 5, rangeProtectEnable: 1, direction: 2, velocity: 50, acceleration: 0, deceleration: 0 },
    { deviceId: 8, rangeProtectEnable: 1, direction: 1, velocity: 30, acceleration: 0, deceleration: 0 },
  ])
  for (const value of [0, -100]) {
    vi.advanceTimersByTime(200)
    sample(true, value, frame)
    expect(await update()).toBe(true)
  }
  expect(api.jogMotor.mock.calls[1][0]).toMatchObject([{ direction: 2, velocity: 0.1 }, { direction: 1, velocity: 0.1 }])
  expect(api.jogMotor.mock.calls[2][0]).toMatchObject([{ direction: 1, velocity: 100 }, { direction: 2, velocity: 60 }])
})

it('自定义电机加减速度不随推幅变化，停止时参数全部为零', async () => {
  const { api, ready, start, sample, update } = setup()
  const params = { maxSpeed: 23.3, accelSeconds: 0, acceleration: 120 }
  ready()
  expect(await start({ kind: 'motor', deviceParams: { 5: params, 8: params } })).toBe(true)
  vi.advanceTimersByTime(200)
  sample(true, 0)
  expect(await update()).toBe(true)
  sample(false, 0)
  for (const i of [0, 1]) {
    expect(api.jogMotor.mock.calls.map(([items]) => items[i])).toMatchObject([
      { direction: 1, velocity: 23.3, acceleration: 120, deceleration: 120 },
      { direction: 1, velocity: 0.1, acceleration: 120, deceleration: 120 },
      { direction: 0, velocity: 0, acceleration: 0, deceleration: 0 },
    ])
  }
})

it('首台始终为 0.1 时仍为其他目标调速，快速过零须整组降速应答后才反向', async () => {
  const { api, ready, start, sample, update } = setup()
  const deviceParams = { 5: { maxSpeed: 0.1, accelSeconds: 0 }, 8: { maxSpeed: 10, accelSeconds: 0 } }
  ready(50)
  expect(await start({ kind: 'motor', deviceParams })).toBe(true)
  vi.advanceTimersByTime(200)
  sample(true, 100)
  expect(await update()).toBe(true)
  expect(api.jogMotor.mock.calls[1][0]).toMatchObject([{ velocity: 0.1 }, { velocity: 10 }])
  let ack!: (result: { success: boolean }) => void
  api.jogMotor.mockReturnValueOnce(new Promise(resolve => { ack = resolve }))
  vi.advanceTimersByTime(50)
  sample(true, 0)
  await update()
  vi.advanceTimersByTime(150)
  sample(true, -100)
  const changing = update()
  expect(api.jogMotor.mock.calls[2][0]).toMatchObject([{ direction: 1, velocity: 0.1 }, { direction: 1, velocity: 0.1 }])
  vi.advanceTimersByTime(200)
  sample(true, -100)
  expect(await update()).toBe(true)
  expect(api.jogMotor).toHaveBeenCalledTimes(3)
  ack({ success: true })
  expect(await changing).toBe(true)
  sample(true, -100)
  expect(await update()).toBe(true)
  expect(api.jogMotor.mock.calls[3][0]).toMatchObject([{ direction: 2, velocity: 0.1 }, { direction: 2, velocity: 10 }])
})

it('任一实轴方向或逐台参数缺失、非法均拒绝整组，不回退到公共参数', async () => {
  const { api, ready, start } = setup()
  ready()
  const motor = { kind: 'motor' } as const
  const p = { maxSpeed: 10, accelSeconds: 0 }
  expect(await start({ ...motor, motorDirections: undefined })).toBe(false)
  expect(await start({ ...motor, motorDirections: { 5: 0 } })).toBe(false)
  // @ts-expect-error 模拟非法电机方向
  expect(await start({ ...motor, motorDirections: { 5: 0, 8: 2 } })).toBe(false)
  expect(await start({ ...motor, deviceParams: { 5: p } })).toBe(false)
  for (const invalid of [{ maxSpeed: 0.09 }, { maxSpeed: NaN }, { accelSeconds: -1 }, { acceleration: 1.1 },
    { acceleration: 0 }, { acceleration: 65536 }, { acceleration: Infinity }]) {
    expect(await start({ ...motor, deviceParams: { 5: p, 8: { ...p, ...invalid } } })).toBe(false)
  }
  const m = { maxSpeed: 1, accelSeconds: 2 }
  expect(await start({ deviceParams: { 8: m } })).toBe(false)
  expect(await start({ deviceParams: { 5: m, 8: p } })).toBe(false)
  expect(await start({ deviceParams: { 5: m, 8: { ...m, acceleration: 5 } } })).toBe(false)
  expect(api.jogMotor).not.toHaveBeenCalled()
  expect(api.jogModel).not.toHaveBeenCalled()
})

it('P 的死区和比例曲线在两端对称，旋钮慢转也有正速度', () => {
  expect(motionRatio(0, 5)).toBe(0)
  expect(motionRatio(0, -50)).toBe(-motionRatio(0, 50))
  expect(motionRatio(0, -100)).toBe(-1)
  expect(motionRatio(1, 5)).toBeGreaterThan(0)
})

it.each([0, 1, 2] as const)('轴 %i 非零速度以 0.1 起步，调速只发送一位小数，低于最低速度时拒绝起动', async axis => {
  const { api, ready, sample, start, update } = setup(axis)
  ready(axis === 0 ? -6 : -0.5)
  expect(await start({ maxSpeed: 0.099 })).toBe(false)
  expect(api.jogModel).not.toHaveBeenCalled()
  expect(await start({ maxSpeed: 2.99, accelSeconds: 3 })).toBe(true)
  expect(api.jogModel.mock.calls[0][0][0]).toMatchObject({
    direction: 2, velocity: 0.1, acceleration: 0.1 / 3, deceleration: 0.1 / 3,
  })
  for (const value of [51, 75, 100]) {
    vi.advanceTimersByTime(200)
    sample(true, -value)
    expect(await update()).toBe(true)
  }
  const velocities = api.jogModel.mock.calls.map(([items]) => items[0].velocity)
  expect(velocities).toHaveLength(4)
  expect(velocities.at(-1)).toBe(2.9)
  for (const speed of velocities) expect(Number.isInteger(speed * 10)).toBe(true)
  sample(false, 0)
  expect(api.jogModel.mock.calls.at(-1)?.[0][0]).toMatchObject({ direction: 0, velocity: 0 })
})

it('P 的实体调速读取同帧灵敏度，相同一位小数的速度不重复发送', async () => {
  const { api, sample, start, update } = setup()
  const frame = { sensitivity: { p: 10, r: 50, y: 50 } }
  sample(false, 0, frame)
  sample(true, 0, frame)
  sample(true, 43, frame)
  expect(await start({ kind: 'motor', maxSpeed: 2.5, accelSeconds: 0 })).toBe(true)
  expect(api.jogMotor.mock.calls[0][0][0]).toMatchObject({ direction: 1, velocity: 0.4, acceleration: 0 })
  vi.advanceTimersByTime(200)
  sample(true, 44, frame)
  expect(await update()).toBe(true)
  expect(api.jogMotor).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(200)
  sample(true, 100, frame)
  expect(await update()).toBe(true)
  expect(api.jogMotor.mock.calls[1][0][0].velocity).toBe(2.5)
})

it.each([0, 1, 2] as const)('虚轴 %i 只从本路取速度，回零降到原方向低速，松开使能才停止', async axis => {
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
  expect(await update()).toBe(true)
  expect(api.jogModel.mock.calls[2][0][0]).toMatchObject({ direction: 2, velocity: 0.1 })
  sample(false, 0)
  expect(api.jogModel.mock.calls[3][0][0]).toMatchObject({ direction: 0, velocity: 0 })
})

it.each([0, 1, 2] as const)('轴 %i 初按不动，快速过零保留一次原向低速，再反向调速，松开立即停', async axis => {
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
  expect(commands()).toEqual([[1, expect.any(Number)], [1, 0.1], [2, 20]])
  vi.advanceTimersByTime(200)
  sample(true, 0)
  expect(await update()).toBe(true)
  expect(commands().at(-1)).toEqual([2, 0.1])
  for (let i = 0; i < 8; i++) {
    vi.advanceTimersByTime(50)
    sample(true, 0)
    expect(await update()).toBe(true)
  }
  expect(api.jogModel).toHaveBeenCalledTimes(4)
  sample(false, 0)
  expect(commands().at(-1)).toEqual([0, 0])
})

it('实轴 P 在整个中位死区维持原方向低速，继续同向推杆可加速，停止键立即停', async () => {
  const { api, ready, sample, start, update } = setup()
  ready(-100)
  expect(await start({ kind: 'motor', accelSeconds: 0 })).toBe(true)
  for (const value of [-5, 0, 5, -5, -100]) {
    vi.advanceTimersByTime(200)
    sample(true, value)
    expect(await update()).toBe(true)
  }
  expect(api.jogMotor.mock.calls.map(([items]) => [items[0].direction, items[0].velocity]))
    .toEqual([[2, 20], [2, 0.1], [2, 20]])
  sample(true, 0, { stops: [true, false, false] })
  expect(api.jogMotor.mock.calls[3][0][0]).toMatchObject({ direction: 0, velocity: 0 })
  expect(await update()).toBe(false)
})

it('限速小于 1 时过零不越限，异常归零立即停且不得在原手势内续动', async () => {
  const { api, ready, start, sample, update } = setup(2)
  ready(-100)
  expect(await start({ maxSpeed: 0.6 })).toBe(true)
  vi.advanceTimersByTime(200)
  sample(true, 0)
  expect(await update()).toBe(true)
  expect(api.jogModel).toHaveBeenCalledTimes(2)
  expect(api.jogModel.mock.calls[0][0][0]).toMatchObject({ direction: 2, velocity: 0.6 })
  expect(api.jogModel.mock.calls[1][0][0]).toMatchObject({ direction: 2, velocity: 0.1 })
  sample(true, 0, { invalid: true })
  expect(api.jogModel.mock.calls[2][0][0]).toMatchObject({ direction: 0, velocity: 0 })
  sample(true, 30)
  expect(await update()).toBe(false)
})

it.each([
  [0, '通过'], [0, '拒绝'], [0, '提前松开'],
  [1, '通过'], [1, '拒绝'], [1, '提前松开'],
] as const)('轴 %i 过零降速应答%s，只有应答成功并持续按住才能在新输入上换向', async (axis, reason) => {
  const { api, sample, ready, start, update, fault } = setup(axis)
  ready(80)
  expect(await start()).toBe(true)
  let ack!: (result: { success: boolean; message?: string }) => void
  api.jogModel.mockReturnValueOnce(new Promise(resolve => { ack = resolve }))
  vi.advanceTimersByTime(200)
  sample(true, 0)
  const slowing = update()
  expect(api.jogModel.mock.calls[1][0][0]).toMatchObject({ direction: 1, velocity: 0.1 })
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
