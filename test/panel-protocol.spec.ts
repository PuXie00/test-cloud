import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { encodeLights, KeySnapshots, lampIndex } from '../shared/panel/mapping'
import { createBoardChallenge, readBoardProfile } from '../electron/hardware-service/auth'
import { PanelSession } from '../electron/hardware-service/session'
import type { PanelInput, PanelWorkerMessage } from '../shared/panel/types'

const snapshot = () => {
  const data = Buffer.alloc(256)
  data[0] = 2
  data[253] = 0x11
  return data
}

const appEnv = { APP_ROOT: '', VITE_PUBLIC: '' }
const profile = { algorithm: 'sha256', digest: 'hex', challenge: 'digits8', secret: 'test-fixture' } as const
const challenges = (writes: Buffer[]) => writes.filter(data => data.toString('ascii', 0, 6) === 'check+')
const keyRequests = (writes: Buffer[]) => writes.filter(data => data.equals(Buffer.from('key+request')))
const reply = (request: Buffer) => Buffer.concat([
  Buffer.from([6]),
  Buffer.from(createHash('sha256').update(request.subarray(6)).update('test-fixture').digest('hex')),
])

describe('按键板协议', () => {
  it('按实物列和独立 RGB 编号编码，清除省略的灯，不接受错误颜色或未定键', () => {
    const frame = encodeLights([
      { control: 'A1', rgb: [2, 3, 4] }, { control: 'C1', rgb: [10, 20, 30] },
      { control: 'Talk', rgb: [50, 60, 70] }, { control: 'Light.115', rgb: [7, 8, 9] },
    ])
    expect(frame.length).toBe(348)
    expect(Array.from(frame.slice(47 * 3, 48 * 3))).toEqual([2, 3, 4])
    expect(Array.from(frame.slice(46 * 3, 47 * 3))).toEqual([10, 20, 30])
    expect(Array.from(frame.slice(91 * 3, 92 * 3))).toEqual([50, 60, 70])
    expect(Array.from(frame.slice(-3))).toEqual([7, 8, 9])
    expect([lampIndex('A12'), lampIndex('C12'), lampIndex('B1'), lampIndex('D1')]).toEqual([24, 25, 92, 104])
    expect(lampIndex('KeyboardLock')).toBe(57)
    expect(lampIndex('Usb')).toBeUndefined()
    expect(lampIndex('Key.56')).toBeUndefined()
    expect(['RTopLeft', 'RTopRight', 'RBottomRight', 'RBottomLeft',
      'YTopLeft', 'YTopRight', 'YBottomRight', 'YBottomLeft'].map(key => lampIndex(key)))
      .toEqual([71, 72, 73, 74, 75, 76, 77, 78])
    expect(encodeLights([{ control: 'Light.116', rgb: [1, 2, 3] }, { control: 'A1', rgb: [-1, 2, 3] }]).some(Boolean)).toBe(false)
  })

  it('12 路推子只上报位置，按名称或原始灯号设置时其 RGB 槽位都保持为零', () => {
    const snapshots = new KeySnapshots()
    const state = snapshot()
    snapshots.accept(state)
    for (let channel = 1; channel <= 12; channel++) {
      const control = `Fader${channel}`
      const rawLamp = `Light.${91 - channel}`
      state[100 + channel] = channel * 20
      expect(snapshots.accept(state)).toEqual([{ type: 'faderchange', control, value: channel * 20 }])
      expect(lampIndex(control)).toBeUndefined()
      expect(lampIndex(rawLamp)).toBeUndefined()
      expect(encodeLights([{ control, rgb: [255,1,2] }, { control: rawLamp, rgb: [3,4,5] }]).some(Boolean)).toBe(false)
    }
  })

  it('首帧同步锁和推子，已按键释放后才能再次触发；重复、非按键帧无边沿', () => {
    const inputs = new KeySnapshots()
    const data = snapshot()
    data[25] = 1
    data[161] = 1
    data[103] = 94
    data.writeUInt16BE(65535, 93)
    const initial = inputs.accept(data)
    expect(initial?.map(e => e.control)).toHaveLength(13)
    expect(initial).toContainEqual({ type: 'keydown', control: 'KeyboardLock', value: 1 })
    expect(initial).toContainEqual({ type: 'faderchange', control: 'Fader3', value: 94 })
    expect(inputs.accept(data)).toEqual([])
    expect(inputs.accept(Buffer.alloc(513))).toBeNull()
    data[161] = 0
    expect(inputs.accept(data)).toEqual([])
    data[161] = 1
    data[71] = 255
    data.writeUInt16BE(0, 93)
    const changes = inputs.accept(data)
    expect(changes).toContainEqual({ type: 'keydown', control: 'A1', value: 1 })
    expect(changes).toContainEqual({ type: 'encoderturn', control: 'Encoder1', value: 1 })
    expect(changes).toContainEqual({ type: 'joystickchange', control: 'JoystickX', value: -1 })
    data[161] = 0
    data[28] = 1
    data[81] = 1
    expect(inputs.accept(data)).toEqual(expect.arrayContaining([
      { type: 'keyup', control: 'A1', value: 0 }, { type: 'keydown', control: 'Build', value: 1 },
      { type: 'keydown', control: 'Go', value: 1 },
    ]))
  })

  it('默认验证 0x06 加完整的 32 字节 SHA-256 原始摘要', () => {
    const env = { ...appEnv, YZ_PANEL_AUTH_CHALLENGE: 'digits8', YZ_PANEL_AUTH_SECRET: 'test-fixture' }
    const defaults = readBoardProfile(env)
    expect(defaults).toMatchObject({ algorithm: 'sha256', digest: 'binary' })
    const challenge = createBoardChallenge(defaults!)
    const digest = createHash('sha256').update(challenge.request.subarray(6)).update('test-fixture').digest()
    const response = Buffer.concat([Buffer.from([0x06]), digest])
    expect(response).toHaveLength(33)
    expect(challenge.verify(response)).toBe(true)
    expect(challenge.verify(response.subarray(0, 32))).toBe(false)
    expect(challenge.verify(Buffer.concat([response, Buffer.from([0])]))).toBe(false)
    expect(challenge.verify(Buffer.concat([Buffer.from([0x05]), digest]))).toBe(false)
    const hex = Buffer.from(digest.toString('hex'), 'ascii')
    expect(challenge.verify(Buffer.concat([Buffer.from([0x06]), hex]))).toBe(false)
    expect(challenge.verify(Buffer.concat([Buffer.from([0x06]), hex.subarray(0, 32)]))).toBe(false)
    response[32] ^= 0xff
    expect(challenge.verify(response)).toBe(false)
  })

  it('显式选择 hex 时校验 64 个 ASCII 十六进制字符', () => {
    const env = { ...appEnv, YZ_PANEL_AUTH_CHALLENGE: 'digits8', YZ_PANEL_AUTH_SECRET: 'test-fixture', YZ_PANEL_AUTH_DIGEST: 'hex' }
    const configured = readBoardProfile(env)
    expect(configured).toMatchObject({ algorithm: 'sha256', digest: 'hex' })
    const challenge = createBoardChallenge(configured!)
    const digest = createHash('sha256').update(challenge.request.subarray(6)).update('test-fixture').digest('hex')
    const response = (payload: string | Buffer, command = 0x06) =>
      Buffer.concat([Buffer.from([command]), typeof payload === 'string' ? Buffer.from(payload, 'ascii') : payload])

    expect(challenge.verify(response(digest))).toBe(true)
    expect(challenge.verify(response(digest.toUpperCase()))).toBe(true)
    expect(challenge.verify(response(digest.slice(0, 32)))).toBe(false)
    expect(challenge.verify(response(digest, 0x05))).toBe(false)
    expect(challenge.verify(response(Buffer.from(digest, 'hex')))).toBe(false)
    expect(challenge.verify(response(digest + '\r\n'))).toBe(false)
    expect(challenge.verify(response('g' + digest.slice(1)))).toBe(false)
    const wrongDigit = digest[0] === '0' ? '1' : '0'
    expect(challenge.verify(response(wrongDigit + digest.slice(1)))).toBe(false)
    expect(readBoardProfile({ ...env, YZ_PANEL_AUTH_ALGORITHM: 'unsupported' })).toBeNull()
    expect(readBoardProfile({ ...env, YZ_PANEL_AUTH_DIGEST: 'base64' })).toBeNull()
  })

  it('无部署参数时使用厂家 8 位数字挑战以及 Python 参考实现的已知摘要', () => {
    const factory = readBoardProfile(appEnv)
    expect(factory?.algorithm).toBe('sha256')
    expect(factory?.digest).toBe('binary')
    expect(factory?.challenge).toBe('digits8')
    expect(createBoardChallenge(factory!).request.toString('ascii')).toMatch(/^check\+\d{8}$/)
    // 参考值由厂家 Python 的 hashlib.sha256(b"12345678" + AUTH_KEY).digest() 计算。
    const actual = createHash(factory!.algorithm).update('12345678', 'ascii').update(factory!.secret).digest('hex')
    expect(actual).toBe('45a3969d72f4ea6e53aa81826dc53d365788c505d11e8c7dcb068c00e6448fc0')
    expect(readBoardProfile({ ...appEnv, YZ_PANEL_AUTH_SECRET: '' })).toBeNull()
    expect(readBoardProfile({ ...appEnv, YZ_PANEL_AUTH_CHALLENGE: 'invalid' })).toBeNull()
  })

  it('保留显式配置的校验格式', () => {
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
    expect(challenges(writes)).toHaveLength(1)
    expect(keyRequests(writes)).toHaveLength(1)
    session.tick(1_001)
    expect(challenges(writes)).toHaveLength(1)
    const challenge = challenges(writes)[0]
    expect(session.receive(reply(challenge), 2_450)).toBe(true)
    expect(keyRequests(writes)).toHaveLength(2)
    const emptyCache = Buffer.alloc(256)
    emptyCache[0] = 2
    expect(session.receive(emptyCache, 2_455)).toBe(false)
    expect(session.receive(reply(challenge), 2_457)).toBe(false)
    expect(messages.some(message => message.type === 'input' || message.type === 'heartbeat')).toBe(false)
    expect(messages.some(message => message.type === 'status' && message.status.state === 'online')).toBe(false)
    session.receive(snapshot(), 2_465)
    expect(messages[1]).toMatchObject({ type: 'status', status: { state: 'online', session: 4 } })
    expect(writes.at(-1)).toEqual(Buffer.alloc(348))
    const lamps = [{ control: 'B3', rgb: [3, 2, 1] as [number, number, number] }]
    session.lights(lamps)
    const count = writes.length
    session.lights(lamps)
    expect(writes).toHaveLength(count)
    session.receive(emptyCache, 2_475)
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
      expect(messages.at(-1)).toMatchObject({ input: { type: 'keydown', control: 'Go' } })
      expect(messages.some(m => m.type === 'status' && m.status.state === 'online')).toBe(false)
      expect(messages.some(m => m.type === 'motion')).toBe(false)
      session.lights([{ control: 'Light.0', rgb: [255, 255, 255] }])
      session.shutdown()
      expect(challenges(writes)).toHaveLength(configured ? 3 : 0)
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
    session.receive(reply(challenges(writes)[0]), 10)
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
    expect(session.receive(Buffer.alloc(65, 0x01), 5)).toBe(false)
    expect(session.receive(reply(challenges(writes)[0]), 2_500)).toBe(false)
    session.tick(2_500)
    session.tick(5_000)
    session.tick(7_500)
    expect(messages.at(-1)).toMatchObject({ status: { state: 'unverified' } })
    session.tick(37_500)
    expect(messages.at(-1)).toMatchObject({ status: { state: 'authenticating' } })
    session.shutdown()
    const count = writes.length
    session.receive(reply(challenges(writes).at(-1)!), 37_501)
    session.receive(snapshot(), 37_502)
    session.tick(39_000)
    expect(writes.length).toBe(count)
    expect(messages.some(m => m.type === 'input')).toBe(false)
  })

  it('仅在在线会话内给键盘锁变化标记收包时间，重连首帧只同步锁状态', () => {
    const inputs: PanelInput[] = []
    const connect = (id: number) => {
      const writes: Buffer[] = []
      const session = new PanelSession('desk', id, profile, {
        send: data => writes.push(data), disconnect: () => {},
        publish(message) { if (message.type === 'input') inputs.push(message.input) },
      })
      session.start(0)
      session.receive(reply(challenges(writes)[0]), 10)
      return session
    }
    const session = connect(1)
    const data = snapshot()
    session.receive(data, 20)
    data[25] = 1
    data[211] = 1
    session.receive(data, 100.5)
    session.receive(data, 500)
    data[25] = 0
    session.receive(data, 900.5)
    session.offline('断开')
    data[25] = 1
    session.receive(data, 950)
    connect(2).receive(data, 20)

    expect(inputs.filter(input => input.control === 'KeyboardLock')
      .map(input => [input.session, input.value, input.lockChangedAtMs]))
      .toEqual([[1, 0, undefined], [1, 1, 100.5], [1, 0, 900.5], [2, 1, undefined]])
    expect(inputs.find(input => input.control === 'B1')).not.toHaveProperty('lockChangedAtMs')
  })

  it('未验证诊断转为授权会话时要求重新松开已按住的键', () => {
    const messages: PanelWorkerMessage[] = []
    const writes: Buffer[] = []
    const session = new PanelSession('desk-E', 6, profile, {
      send: data => writes.push(data), publish: m => messages.push(m), disconnect: () => {},
    })
    session.start(0)
    session.receive(Buffer.from([6, 1]), 5)
    session.tick(2_500)
    session.tick(5_000)
    session.tick(7_500)
    const data = snapshot()
    session.receive(data, 7_501)
    data[25] = 1
    data[211] = 1
    session.receive(data, 7_510)
    expect(messages.at(-1)).toMatchObject({ input: { type: 'keydown', control: 'B1' } })
    for (let now = 8_500; now <= 37_500; now += 1_000) {
      session.receive(data, now)
      session.tick(now)
    }
    expect(messages.at(-1)).toMatchObject({ status: { state: 'authenticating' } })
    session.receive(reply(challenges(writes).at(-1)!), 37_510)
    const from = messages.length
    session.receive(data, 37_520)
    data[211] = 0
    session.receive(data, 37_530)
    expect(messages[from]).toMatchObject({ status: { state: 'online' } })
    expect(messages.some(m => m.type === 'input' && m.input.lockChangedAtMs !== undefined)).toBe(false)
    expect(messages.slice(from).some(m => m.type === 'input' && m.input.control === 'B1')).toBe(false)
    data[211] = 1
    session.receive(data, 37_540)
    expect(messages.at(-2)).toMatchObject({ input: { type: 'keydown', control: 'B1' } })
    expect(messages.at(-1)).toMatchObject({ type: 'motion', frame: { seq: 3 } })
  })

  it('每帧先分派键边沿再分派运动，活动时加快轮询，计时器与无效包不能生成续期信号', () => {
    const messages: PanelWorkerMessage[] = []
    const writes: Buffer[] = []
    const session = new PanelSession('desk-G', 8, profile, {
      send: data => writes.push(data), publish: m => messages.push(m), disconnect: () => {},
    })
    const frames = () => messages.filter(m => m.type === 'motion')
    session.start(0)
    session.receive(reply(challenges(writes)[0]), 10)
    const data = snapshot()
    data.writeInt8(-5, 71)
    session.receive(data, 20)
    session.tick(60)
    expect(keyRequests(writes)).toHaveLength(2)
    data[70] = 1
    session.receive(data, 70)
    expect(messages.at(-2)).toMatchObject({ input: { type: 'keydown', control: 'V1Enable' } })
    expect(messages.at(-1)).toMatchObject({ type: 'motion', frame: {
      seq: 2, session: 8, consoleId: 'desk-G', enabled: [true, false, false],
    } })
    session.tick(80)
    session.tick(129)
    expect(keyRequests(writes)).toHaveLength(3)
    session.tick(130)
    session.receive(Buffer.alloc(513), 131)
    expect(keyRequests(writes)).toHaveLength(4)
    expect(frames()).toHaveLength(2)
    session.receive(data, 132)
    expect(frames()).toHaveLength(3)
    data[70] = 0
    data[71] = 55
    session.receive(data, 140)
    session.tick(180)
    expect(keyRequests(writes)).toHaveLength(5)
    data[71] = 0
    data.writeUInt16BE(5, 93)
    session.receive(data, 190)
    session.tick(230)
    expect(keyRequests(writes)).toHaveLength(6)
    session.receive(data, 290)
    expect(messages.at(-1)).toMatchObject({ type: 'motion', frame: { values: [0, 0, 0] } })
    session.tick(340)
    expect(keyRequests(writes)).toHaveLength(6)
    session.receive(Buffer.alloc(256), 350)
    session.tick(3000)
    session.receive(data, 3001)
    expect(frames()).toHaveLength(6)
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
    session.receive(reply(challenges(writes)[0]), 5)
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

  it('实体键帽按输入表解码，按灯位图相同位置点亮唯一的灯', () => {
    const points: [string, number, number][] = [
      ['Digit1', 3, 23], ['Digit2', 4, 16], ['Digit3', 5, 15], ['Backspace', 14, 8],
      ['Digit4', 6, 22], ['Digit5', 7, 17], ['Digit6', 8, 14], ['Sign', 15, 9],
      ['Digit7', 9, 21], ['Digit8', 10, 18], ['Digit9', 11, 13], ['Delete', 16, 10],
      ['Decimal', 12, 19], ['Digit0', 2, 20], ['Escape', 17, 11], ['Enter', 13, 12],
      ['Couple', 30, 66], ['Reset', 31, 65], ['Enable', 32, 64], ['Focus', 33, 63], ['Go', 81, 52],
      ['Undo', 34, 7], ['Redo', 42, 0], ['Copy', 35, 6], ['Paste', 36, 1],
      ['Check', 46, 5], ['Save', 47, 2], ['Record', 48, 4], ['Info', 49, 3],
      ['Show', 26, 62], ['Control', 27, 61], ['Build', 28, 60], ['Program', 29, 59],
      ['PrevChapter', 50, 48], ['NextChapter', 51, 49], ['PrevPage', 55, 50], ['NextPage', 44, 51],
      ['StopAll', 24, 58], ['Select', 54, 53], ['Talk', 80, 91], ['V1Stop', 52, 54],
      ['V2Home', 76, 67], ['V2Stop', 75, 68], ['V3Home', 79, 69], ['V3Stop', 78, 70],
    ]
    const input = new KeySnapshots()
    const frame = snapshot()
    input.accept(frame)
    for (const [control, offset, index] of points) {
      frame[offset] = 1
      expect(input.accept(frame)).toEqual([{ type: 'keydown', control, value: 1 }])
      frame[offset] = 0
      expect(input.accept(frame)).toEqual([{ type: 'keyup', control, value: 0 }])
      expect(lampIndex(control), control).toBe(index)
      const expected = new Uint8Array(348)
      expected.set([1, 2, 3], index * 3)
      expect(encodeLights([{ control, rgb: [1, 2, 3] }])).toEqual(expected)
    }
  })
})
