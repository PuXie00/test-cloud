import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { confirmPanelBindings, encodeLights, KeySnapshots, lampIndex } from '../shared/panel/mapping'
import { createBoardChallenge, readBoardProfile } from '../electron/hardware-service/auth'
import { PanelSession } from '../electron/hardware-service/session'
import type { PanelWorkerMessage } from '../shared/panel/types'

const snapshot = () => {
  const data = Buffer.alloc(256)
  data[0] = 2
  return data
}

const profile = { algorithm: 'sha256', digest: 'hex', challenge: 'digits8', secret: 'test-fixture' } as const
const reply = (request: Buffer) => Buffer.concat([
  Buffer.from([6]),
  Buffer.from(createHash('sha256').update(request.subarray(6)).update('test-fixture').digest('hex')),
])

describe('按键板协议', () => {
  it('按实物列和独立 RGB 编号编码，清除省略的灯，不接受错误颜色或未定键', () => {
    const frame = encodeLights([
      { control: 'A1', rgb: [2, 3, 4] }, { control: 'C1', rgb: [10, 20, 30] },
      { control: 'Fader12', rgb: [50, 60, 70] }, { control: 'Light.115', rgb: [7, 8, 9] },
    ])
    expect(frame.length).toBe(348)
    expect(Array.from(frame.slice(47 * 3, 48 * 3))).toEqual([2, 3, 4])
    expect(Array.from(frame.slice(46 * 3, 47 * 3))).toEqual([10, 20, 30])
    expect(Array.from(frame.slice(79 * 3, 80 * 3))).toEqual([50, 60, 70])
    expect(Array.from(frame.slice(-3))).toEqual([7, 8, 9])
    expect([lampIndex('A12'), lampIndex('C12'), lampIndex('B1'), lampIndex('D1')]).toEqual([24, 25, 92, 104])
    expect(lampIndex('Go')).toBeUndefined()
    expect(encodeLights([{ control: 'Light.116', rgb: [1, 2, 3] }, { control: 'A1', rgb: [-1, 2, 3] }]).some(Boolean)).toBe(false)
  })

  it('首帧同步锁和推子，已按键释放后才能再次触发；重复、非按键帧无边沿', () => {
    const inputs = new KeySnapshots()
    const data = snapshot()
    data[25] = 1
    data[161] = 1
    data[103] = 94
    data.writeUInt16BE(65535, 91)
    const initial = inputs.accept(data)
    expect(initial?.map(e => e.control)).toHaveLength(13)
    expect(initial).toContainEqual({ type: 'keydown', control: 'KeyboardLock', value: 1 })
    expect(initial).toContainEqual({ type: 'faderchange', control: 'Fader3', value: 94 })
    expect(inputs.accept(data)).toEqual([])
    expect(inputs.accept(Buffer.alloc(513))).toBeNull()
    data[161] = 0
    expect(inputs.accept(data)).toEqual([])
    data[161] = 1
    data[72] = 255
    data.writeUInt16BE(0, 91)
    const changes = inputs.accept(data)
    expect(changes).toContainEqual({ type: 'keydown', control: 'A1', value: 1 })
    expect(changes).toContainEqual({ type: 'encoderturn', control: 'Encoder1', value: 1 })
    expect(changes).toContainEqual({ type: 'joystickchange', control: 'JoystickX', value: -1 })
    data[161] = 0
    data[28] = 1
    data[81] = 1
    expect(inputs.accept(data)).toEqual(expect.arrayContaining([
      { type: 'keyup', control: 'A1', value: 0 }, { type: 'keydown', control: 'Key.28', value: 1 },
      { type: 'keydown', control: 'Key.81', value: 1 },
    ]))
  })

  it('需要明确的厂商 profile，挑战一次一换，固定编码校验完整应答', () => {
    expect(readBoardProfile({})).toBeNull()
    expect(readBoardProfile({ YZ_PANEL_AUTH_ALGORITHM: 'sha256', YZ_PANEL_AUTH_SECRET: 'test' })).toBeNull()
    const challenge = createBoardChallenge(profile)
    expect(challenge.request.toString('ascii')).toMatch(/^check\+\d{8}$/)
    expect(challenge.verify(reply(challenge.request))).toBe(true)
    expect(challenge.verify(reply(challenge.request).subarray(0, 5))).toBe(false)
    expect(challenge.verify(Buffer.alloc(65, 6))).toBe(false)
  })

  it('仅在授权及首个快照到达后 online，离线释放会话、不重放灯或动作', () => {
    const messages: PanelWorkerMessage[] = []
    const writes: Buffer[] = []
    let exits = 0
    const session = new PanelSession('desk-A', 4, profile, {
      send: data => writes.push(Buffer.from(data)), publish: m => messages.push(m), disconnect: () => { exits += 1 },
    })
    session.start(0)
    session.receive(snapshot(), 5)
    session.lights([{ control: 'A1', rgb: [255, 0, 0] }])
    expect(messages.map(m => m.type)).toEqual(['status'])
    expect(writes).toHaveLength(1)
    session.receive(reply(writes[0]), 10)
    expect(writes.at(-1)?.toString()).toBe('key+request')
    session.receive(snapshot(), 15)
    expect(messages[1]).toMatchObject({ type: 'status', status: { state: 'online', session: 4 } })
    expect(writes.at(-1)).toEqual(Buffer.alloc(348))
    const lamps = [{ control: 'B3', rgb: [3, 2, 1] as [number, number, number] }]
    session.lights(lamps)
    const count = writes.length
    session.lights(lamps)
    expect(writes).toHaveLength(count)
    session.tick(10_000)
    expect(exits).toBe(1)
    expect(messages.at(-1)).toMatchObject({ type: 'status', status: { state: 'offline' } })
    session.receive(snapshot(), 10_010)
    session.lights(lamps)
    expect(writes.at(-1)).toEqual(Buffer.alloc(348))
  })

  it('未授权板仅发布诊断键和推子状态；不允许点灯，挑战重试次数有上限', () => {
    for (const configured of [null, profile]) {
      const messages: PanelWorkerMessage[] = []
      const writes: Buffer[] = []
      const session = new PanelSession('desk-B', 8, configured, {
        send: data => writes.push(Buffer.from(data)), publish: m => messages.push(m), disconnect: () => {},
      })
      session.start(0)
      for (let i = 1; i <= 12; i += 1) {
        session.receive(Buffer.alloc(65, 6), (i - 1) * 2000 + 1)
        session.receive(snapshot(), (i - 1) * 2000 + 1)
        session.tick(i * 2000)
      }
      const state = snapshot()
      state[81] = 1
      session.receive(state, 24_010)
      expect(messages.filter(m => m.type === 'status').at(-1)).toMatchObject({ status: { state: 'unverified' } })
      expect(messages.at(-1)).toMatchObject({ input: { type: 'keydown', control: 'Key.81' } })
      expect(messages.some(m => m.type === 'status' && m.status.state === 'online')).toBe(false)
      session.lights([{ control: 'Light.0', rgb: [255, 255, 255] }])
      session.shutdown()
      expect(writes.filter(w => w.toString('ascii', 0, 6) === 'check+')).toHaveLength(configured ? 3 : 0)
      expect(writes.some(w => w.toString() === 'key+request')).toBe(true)
      expect(writes.some(w => w.length === 348)).toBe(false)
    }
  })

  it('轮询回调排队期间也拒绝超时后才抵达的变更，丢失的灯帧可以被刷新', () => {
    const messages: PanelWorkerMessage[] = []
    const writes: Buffer[] = []
    const session = new PanelSession('desk-C', 9, profile, {
      send: data => writes.push(Buffer.from(data)), publish: m => messages.push(m), disconnect: () => {},
    })
    session.start(0)
    session.receive(reply(writes[0]), 10)
    const state = snapshot()
    session.receive(state, 20)
    session.lights([{ control: 'B1', rgb: [0, 40, 0] }])
    const expected = Buffer.from(writes.at(-1)!)
    session.receive(state, 1_900)
    session.tick(2_100)
    expect(writes.at(-1)).toEqual(expected)
    state[211] = 1
    session.receive(state, 5_000)
    expect(messages.at(-1)).toMatchObject({ type: 'status', status: { state: 'offline' } })
    expect(messages.some(m => m.type === 'input' && m.input.control === 'B1')).toBe(false)
  })

  it('更换不匹配板后可在退避结束时重新认证，关闭会取消待校验的挑战', () => {
    const messages: PanelWorkerMessage[] = []
    const writes: Buffer[] = []
    const session = new PanelSession('desk-D', 5, profile, {
      send: data => writes.push(data), publish: m => messages.push(m), disconnect: () => {},
    })
    session.start(0)
    session.receive(Buffer.from([6, 1]), 5)
    session.tick(1_000)
    session.tick(2_000)
    session.tick(3_000)
    expect(messages.at(-1)).toMatchObject({ status: { state: 'unverified' } })
    session.tick(33_000)
    expect(messages.at(-1)).toMatchObject({ status: { state: 'authenticating' } })
    session.shutdown()
    const count = writes.length
    session.receive(reply(writes.at(-1)!), 33_001)
    session.receive(snapshot(), 33_002)
    session.tick(35_000)
    expect(writes.length).toBe(count)
    expect(messages.some(m => m.type === 'input')).toBe(false)
  })

  it('未验证诊断转为授权会话时要求重新松开已按住的键', () => {
    const messages: PanelWorkerMessage[] = []
    const writes: Buffer[] = []
    const session = new PanelSession('desk-E', 6, profile, {
      send: data => writes.push(data), publish: m => messages.push(m), disconnect: () => {},
    })
    session.start(0)
    session.receive(Buffer.from([6, 1]), 5)
    session.tick(1_000)
    session.tick(2_000)
    session.tick(3_000)
    const data = snapshot()
    session.receive(data, 3_001)
    data[211] = 1
    session.receive(data, 3_010)
    expect(messages.at(-1)).toMatchObject({ input: { type: 'keydown', control: 'B1' } })
    for (let now = 4_000; now <= 33_000; now += 1_000) {
      session.receive(data, now)
      session.tick(now)
    }
    expect(messages.at(-1)).toMatchObject({ status: { state: 'authenticating' } })
    session.receive(reply(writes.at(-1)!), 33_010)
    const from = messages.length
    session.receive(data, 33_020)
    data[211] = 0
    session.receive(data, 33_030)
    expect(messages[from]).toMatchObject({ status: { state: 'online' } })
    expect(messages.slice(from).some(m => m.type === 'input' && m.input.control === 'B1')).toBe(false)
    data[211] = 1
    session.receive(data, 33_040)
    expect(messages.at(-1)).toMatchObject({ input: { type: 'keydown', control: 'B1' } })
  })

  it('维持续约只使用已认证的有效快照，重复快照可以续约并限制上报频率', () => {
    const messages: PanelWorkerMessage[] = []
    const writes: Buffer[] = []
    const session = new PanelSession('desk-F', 7, profile, {
      send: data => writes.push(data), publish: m => messages.push(m), disconnect: () => {},
    })
    const pulses = () => messages.filter(m => m.type === 'heartbeat')
    session.start(0)
    session.receive(snapshot(), 1)
    expect(pulses()).toHaveLength(0)
    session.receive(reply(writes[0]), 5)
    session.receive(snapshot(), 10)
    session.receive(snapshot(), 30)
    session.receive(Buffer.alloc(513), 510)
    session.tick(520)
    expect(pulses()).toEqual([{ type: 'heartbeat', session: 7, consoleId: 'desk-F' }])
    session.receive(snapshot(), 600)
    expect(pulses()).toHaveLength(2)
    session.tick(4_000)
    session.receive(snapshot(), 4_001)
    expect(pulses()).toHaveLength(2)
  })

  it('现场确认绑定只使用空闲数字输入和灯位，重复或冲突不覆盖已有控件', () => {
    const verified = confirmPanelBindings({
      Go: { input: 'Key.81', lamp: 'Light.52' }, Build: { input: 'Key.28', lamp: 'Light.60' },
    })
    const input = new KeySnapshots(verified)
    const frame = snapshot()
    input.accept(frame)
    frame[81] = frame[28] = 1
    expect(input.accept(frame)).toEqual(expect.arrayContaining([
      { type: 'keydown', control: 'Go', value: 1 }, { type: 'keydown', control: 'Build', value: 1 },
    ]))
    expect(lampIndex('Go', verified)).toBe(52)
    expect(encodeLights([{ control: 'Build', rgb: [1, 2, 3] }], verified).slice(180, 183)).toEqual(Uint8Array.of(1, 2, 3))
    for (const raw of [
      { Go: { input: 'Key.162', lamp: 'Light.47' }, Build: { input: 'Key.112', lamp: 'Light.196' } },
      { Go: { input: 'Key.81', lamp: 'Light.52' }, Build: { input: 'Key.81', lamp: 'Light.52' } },
    ]) {
      const invalid = confirmPanelBindings(raw)
      expect(invalid.inputs.size).toBe(0)
      expect(invalid.lamps.size).toBe(0)
      expect(lampIndex('A1', invalid)).toBe(47)
    }
  })
})
