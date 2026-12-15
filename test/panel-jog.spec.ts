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

it.each([0, 1, 2] as const)('虚轴 %i 只从本路实测幅度取速度，变速不改目标，停转立即停止', async axis => {
  const { api, sample, start, update, ready } = setup(axis)
  ready(-25)
  expect(await start()).toBe(true)
  const first = api.jogModel.mock.calls[0][0]
  expect(first.map((item: { deviceId: number }) => item.deviceId)).toEqual([5, 8])
  expect(first[0]).toMatchObject({ virtualAxisType: axis, direction: 2 })
  expect(first[0].velocity).toBeGreaterThan(0)
  expect(first[0].velocity).toBeLessThan(20)
  expect(await update()).toBe(false)
  vi.advanceTimersByTime(50)
  sample(true, -100)
  expect(await update()).toBe(true)
  expect(api.jogModel.mock.calls[1][0][0]).toMatchObject({ direction: 2, velocity: 20, acceleration: 10, deceleration: 10 })
  sample(true, 0)
  expect(api.jogModel.mock.calls[2][0][0]).toMatchObject({ direction: 0, velocity: 0 })
  expect(await update()).toBe(false)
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

it('主控未确认起动也请求停止，停止失败向操作员报告', async () => {
  const { api, ready, start, fault } = setup()
  api.jogModel.mockRejectedValue(new Error('断线'))
  ready()
  expect(await start()).toBe(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(api.jogModel.mock.calls[1][0][0].direction).toBe(0)
  expect(fault).toHaveBeenCalledWith(expect.stringContaining('未确认点动停止'))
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
