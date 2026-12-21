import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { ReleaseTarget } from '../../../shared/release-targets.mjs'

type Recovery = 'clean' | 'busy' | 'restored'

/** 普通双击不能抢占正在更新的控台。中断后先恢复原版，再重新加载其 app.asar。 */
export function checkPortableStartup(appDir: string, nonce?: string): Recovery | 'trial' {
  const work = path.join(appDir, '.yz-update')
  if (nonce) {
    const session = JSON.parse(readFileSync(path.join(work, 'session.json'), 'utf8'))
    if (session.nonce !== nonce || session.pid !== process.ppid) throw new Error('试启动信息与本次更新不符')
    return 'trial'
  }
  if (!existsSync(work)) return 'clean'
  const helper = createRequire(import.meta.url)(path.join(appDir, 'resources/linux/portable-update.cjs'))
  const previous = process.noAsar
  try {
    // 回退的是实际归档文件，不能按 Electron 的虚拟目录处理。
    process.noAsar = true
    return helper.recoverInterrupted(appDir)
  } finally {
    process.noAsar = previous
  }
}

type StartupCheck = {
  appDir: string
  nonce: string
  version: string
  target: ReleaseTarget
  healthy: () => Promise<boolean>
}

/** 不依赖外部设备在线。主界面与两个本机服务稳定后再确认，在助手提交前不开放操作。 */
export async function confirmPortableStartup({ appDir, nonce, version, target, healthy }: StartupCheck) {
  const work = path.join(appDir, '.yz-update')
  const deadline = Date.now() + 45_000
  let passed = 0
  while (passed < 6) {
    if (Date.now() >= deadline) throw new Error('新版启动检查超时')
    passed = await healthy() ? passed + 1 : 0
    if (passed < 6) await delay(300)
  }
  const ready = path.join(work, 'ready.json')
  writeFileSync(ready + '.tmp', JSON.stringify({ pid: process.pid, nonce, version, target }), { flag: 'wx' })
  renameSync(ready + '.tmp', ready)
  const commitDeadline = Date.now() + 10_000
  while (existsSync(work)) {
    if (Date.now() >= commitDeadline || !await healthy()) throw new Error('新版未能稳定启动')
    await delay(200)
  }
}
