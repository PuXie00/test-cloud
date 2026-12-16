import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/** 仅供硬件子进程，当前板卡的回包默认为 SHA-256 原始摘要。 */
export interface BoardProfile {
  algorithm: 'md5' | 'sha256' | 'sha512'
  digest: 'binary' | 'hex'
  challenge: 'digits8' | 'raw8'
  secret: string
}

// 厂家 App 端协议常量只供本硬件子进程校验回包。
const vendorAuthKey = 'yz[2014$&h\\o07#^'

export function readBoardProfile(env: NodeJS.ProcessEnv): BoardProfile | null {
  const algorithm = env.YZ_PANEL_AUTH_ALGORITHM ?? 'sha256'
  const digest = env.YZ_PANEL_AUTH_DIGEST ?? 'binary'
  const challenge = env.YZ_PANEL_AUTH_CHALLENGE ?? 'digits8'
  const secret = env.YZ_PANEL_AUTH_SECRET ?? vendorAuthKey
  if (algorithm !== 'md5' && algorithm !== 'sha256' && algorithm !== 'sha512') return null
  if (digest !== 'binary' && digest !== 'hex') return null
  if (challenge !== 'digits8' && challenge !== 'raw8') return null
  if (!secret) return null
  return { algorithm, digest, challenge, secret }
}

export function createBoardChallenge(profile: BoardProfile) {
  const nonce = profile.challenge === 'raw8'
    ? randomBytes(8)
    : Buffer.from(randomInt(100_000_000).toString().padStart(8, '0'), 'ascii')
  const expected = createHash(profile.algorithm).update(nonce).update(profile.secret, 'utf8').digest()
  return {
    request: Buffer.concat([Buffer.from('check+', 'ascii'), nonce]),
    responseLength: 1 + expected.length * (profile.digest === 'hex' ? 2 : 1),
    verify(packet: Buffer): boolean {
      if (packet[0] !== 0x06) return false
      const payload = packet.subarray(1)
      if (profile.digest === 'binary') {
        return payload.length === expected.length && timingSafeEqual(payload, expected)
      }
      if (payload.length !== expected.length * 2) return false
      // latin1 保留所有高位；ascii 的高位屏蔽会让异常字节混入有效十六进制。
      const hex = payload.toString('latin1')
      if (!/^[0-9a-f]+$/i.test(hex)) return false
      return timingSafeEqual(Buffer.from(hex, 'hex'), expected)
    },
  }
}
