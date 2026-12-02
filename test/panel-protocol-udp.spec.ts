import { createHash } from 'node:crypto'
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { openPanelWorker } from '../electron/hardware-service/udp'
import type { PanelWorkerMessage } from '../shared/panel/types'

const loopback = '127.0.0.1'
async function bindEphemeral(socket: Socket) {
  const ready = once(socket, 'listening')
  socket.bind(0, loopback)
  await ready
  return socket.address().port
}

const send = (socket: Socket, data: Buffer, peer: RemoteInfo) => new Promise<void>((resolve, reject) => {
  socket.send(data, peer.port, loopback, (err) => err ? reject(err) : resolve())
})

it('随机回环端口完成 worker 授权、过滤来源/畸形帧、按键上报及 RGB 往返', async () => {
  const board = createSocket('udp4')
  const foreign = createSocket('udp4')
  const boardPort = await bindEphemeral(board)
  await bindEphemeral(foreign)
  const packets: { data: Buffer; peer: RemoteInfo }[] = []
  board.on('message', (data, peer) => packets.push({ data, peer }))
  const messages: PanelWorkerMessage[] = []
  let notifyClose!: () => void
  const closed = new Promise<void>(resolve => { notifyClose = resolve })
  const profile = { algorithm: 'sha256', digest: 'binary', challenge: 'raw8', secret: 'udp-test-fixture' } as const
  const worker = openPanelWorker({
    hostPort: 0, boardPort, profile, consoleId: 'test-desk', session: 10,
    publish: m => messages.push(m), closed: notifyClose,
  })
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 3_000, interval: 5 })
  try {
    await wait(() => expect(packets).toHaveLength(1))
    const { data: challenge, peer } = packets[0]
    expect(challenge.subarray(0, 6).toString()).toBe('check+')
    expect(challenge.length).toBe(14)
    const digest = createHash('sha256').update(challenge.subarray(6)).update(profile.secret).digest()
    await send(board, Buffer.concat([Buffer.from([6]), digest]), peer)
    await wait(() => expect(packets.some(p => p.data.toString() === 'key+request')).toBe(true))

    const snapshot = Buffer.alloc(256)
    snapshot[0] = 2
    await send(board, snapshot, peer)
    await wait(() => expect(messages.some(m => m.type === 'input' && m.input.control === 'Fader12')).toBe(true))
    expect(messages).toContainEqual(expect.objectContaining({ status: expect.objectContaining({ state: 'online' }) }))
    const invalid = Buffer.from(snapshot)
    invalid[162] = 1
    await send(foreign, invalid, peer)
    await send(board, invalid.subarray(0, 250), peer)
    invalid[0] = 0
    await send(board, invalid, peer)
    snapshot[161] = 1
    await send(board, snapshot, peer)
    await wait(() => expect(messages.some(m => m.type === 'input' && m.input.control === 'A1')).toBe(true))
    expect(messages.some(m => m.type === 'input' && m.input.control === 'A2')).toBe(false)

    worker.handle({ type: 'lights', lamps: [{ control: 'A1', rgb: [9, 18, 27] }] })
    const frame = Buffer.alloc(348)
    frame.set([9, 18, 27], 47 * 3)
    await wait(() => expect(packets.some(p => p.data.equals(frame))).toBe(true))
    worker.handle({ type: 'shutdown' })
    await closed
    await wait(() => expect(packets.at(-1)?.data).toEqual(Buffer.alloc(348)))
  } finally {
    worker.handle({ type: 'shutdown' })
    await closed
    board.close()
    foreign.close()
  }
})
