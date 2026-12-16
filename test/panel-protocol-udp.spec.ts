import { createHash } from 'node:crypto'
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { readBoardProfile } from '../electron/hardware-service/auth'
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

const fixtureSecret = 'udp-test-fixture'
const boards = [
  {
    name: '默认 SHA-256 原始字节',
    responseLength: 33,
    env: {},
    boardDigest(nonce: Buffer) {
      expect(nonce.toString('latin1')).toMatch(/^\d{8}$/)
      return createHash('sha256').update(nonce).update(fixtureSecret).digest()
    },
  },
  {
    name: '显式 SHA-256 十六进制',
    responseLength: 65,
    env: { YZ_PANEL_AUTH_CHALLENGE: 'raw8', YZ_PANEL_AUTH_ALGORITHM: 'sha256', YZ_PANEL_AUTH_DIGEST: 'hex' },
    boardDigest(nonce: Buffer) {
      const hex = createHash('sha256').update(nonce).update(fixtureSecret).digest('hex')
      return Buffer.from(hex, 'ascii')
    },
  },
]

it.each(boards)('$name 回环授权、过滤来源/畸形帧、按键上报及 RGB 往返', async ({ env, boardDigest, responseLength }) => {
  const profile = readBoardProfile({ ...env, YZ_PANEL_AUTH_SECRET: fixtureSecret })
  expect(profile).not.toBeNull()
  const board = createSocket('udp4')
  const foreign = createSocket('udp4')
  const boardPort = await bindEphemeral(board)
  await bindEphemeral(foreign)
  const packets: { data: Buffer; peer: RemoteInfo }[] = []
  board.on('message', (data, peer) => packets.push({ data, peer }))
  const messages: PanelWorkerMessage[] = []
  let notifyClose!: () => void
  const closed = new Promise<void>(resolve => { notifyClose = resolve })
  const worker = openPanelWorker({
    hostPort: 0, boardPort, profile, consoleId: 'test-desk', session: 10,
    publish: m => messages.push(m), closed: notifyClose,
  })
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 3_000, interval: 5 })
  try {
    const challenges = () => packets.filter(p => p.data.toString('ascii', 0, 6) === 'check+')
    const keyRequests = () => packets.filter(p => p.data.toString() === 'key+request')
    await wait(() => expect(challenges()).toHaveLength(1))
    await wait(() => expect(keyRequests()).toHaveLength(1))
    const { data: challenge, peer } = challenges()[0]
    expect(challenge.subarray(0, 6).toString()).toBe('check+')
    expect(challenge.length).toBe(14)
    const response = Buffer.concat([Buffer.from([0x06]), boardDigest(challenge.subarray(6))])
    expect(response).toHaveLength(responseLength)
    await send(board, response, peer)
    await wait(() => expect(keyRequests()).toHaveLength(2))

    const snapshot = Buffer.alloc(256)
    snapshot[0] = 2
    snapshot[253] = 0x11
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
