'use strict'

// 以控台自带的 Electron (ELECTRON_RUN_AS_NODE) 独立运行，替换过程中不能再加载应用目录内的模块。
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { pipeline } = require('node:stream/promises')

const WORK = '.yz-update'
const META = 'resources/linux/'
const INVENTORY = META + 'release-files.json'
const PRODUCTS = { 'linux-single': 'yzapp', 'linux-three': 'yzapp-three-screen' }
const binaries = ['yzapp', 'YXZ', 'Runtime/YzRuntime']
const required = [...binaries, 'resources/app.asar', INVENTORY, META + 'release-version',
  META + 'release-target', META + 'signing-key.ts', META + 'portable-update.cjs']

class UpdateError extends Error {}
function check(condition, message) {
  if (!condition) throw new UpdateError(message)
}

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })
}

function smallFile(file, limit = 1024 * 1024) {
  const info = stat(file)
  check(info?.isFile() && info.size > 0 && info.size <= limit, '更新文件缺失或大小异常')
  return fs.readFileSync(file)
}

// 先完整写入，再原子替换。恢复流程只依据已落盘的变更清单处理自己管理的文件。
function writeState(file, data) {
  const temp = file + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flush: true })
  fs.renameSync(temp, file)
}

function log(file, message) {
  try { fs.appendFileSync(file, new Date().toISOString() + ' ' + message + '\n', { mode: 0o600 }) } catch {}
}

function report(request, code, error) {
  if (error) log(request.logFile, String(error))
  log(request.logFile, '更新结果 ' + code)
  try { fs.writeFileSync(request.resultFile, String(code)) } catch {}
}

function publicKey(root) {
  const source = smallFile(path.join(root, META + 'signing-key.ts')).toString()
  const match = /export const UPDATE_SIGNING_PUBLIC_KEY = (?:'([^']*)'|\x60([^\x60]*)\x60)/.exec(source)
  const pem = (match?.[1] || match?.[2] || '').trim()
  check(pem, '没有配置升级签名公钥')
  return crypto.createPublicKey(pem)
}

function verifyPackage(request) {
  const { appDir, packageDir, arch, target, version } = request
  const installed = smallFile(path.join(appDir, META + 'release-target'), 64).toString().trim()
  check(Object.hasOwn(PRODUCTS, target) && installed === target, '本机发行版本标识不匹配')
  const bytes = smallFile(path.join(packageDir, 'manifest.json'))
  const signature = smallFile(path.join(packageDir, 'manifest.sig'), 4096).toString()
  const key = publicKey(appDir)
  check(key.asymmetricKeyType === 'ed25519' && crypto.verify(null, bytes, key, Buffer.from(signature, 'base64')), '升级包签名不正确')
  const manifest = JSON.parse(bytes)
  check(manifest.format === 1 && manifest.target === target && manifest.product === PRODUCTS[target] &&
    manifest.platform === 'linux' && manifest.arch === arch && arch === process.arch && manifest.version === version,
  '升级包的发行版本、版本号或架构与本机不符')
  const item = manifest.installer
  check(item && typeof item.file === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+~-]{0,199}\.tar\.gz$/.test(item.file) &&
    Number.isSafeInteger(item.size) && item.size > 0 && typeof item.sha512 === 'string', '需要有效的控台目录升级包')
  return item
}

function validName(name) {
  return typeof name === 'string' && !/[\\\x00-\x1f]/.test(name) &&
    !name.split('/').some(part => !part || part === '.' || part === '..' || part === WORK)
}

// 升级包只允许树内相对链接，且不允许借已有目录链接写到程序目录外。
function checkParents(root, name) {
  check(validName(name), '程序文件路径无效')
  let dir = root
  for (const part of name.split('/').slice(0, -1)) {
    const next = path.join(dir, part)
    const info = stat(next)
    if (!info) break
    check(info.isDirectory(), '程序子目录冲突或包含目录链接')
    dir = next
  }
  return dir
}

function inventory(root) {
  checkParents(root, INVENTORY)
  const list = JSON.parse(smallFile(path.join(root, INVENTORY), 16 * 1024 * 1024))
  check(Array.isArray(list) && list.every(validName), '程序文件清单无效')
  const files = new Set(list)
  check(files.size === list.length && required.every(file => files.has(file)), '程序文件清单不完整')
  return files
}

// 不跟随依赖目录内的符号链接递归（相对链接可能指向另一个已列出的目录）。
function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(absolute)
    else yield { entry, absolute }
  }
}

function inspectTree(root, request) {
  const files = inventory(root)
  for (const { entry, absolute } of walk(root)) {
    const name = path.relative(root, absolute).split(path.sep).join('/')
    check(files.delete(name), '升级包中有清单外文件')
    if (entry.isSymbolicLink()) {
      const link = fs.readlinkSync(absolute)
      const resolved = path.relative(root, fs.realpathSync(absolute))
      const relative = path.relative(root, path.resolve(path.dirname(absolute), link))
      check(!path.isAbsolute(link) && validName(relative) && validName(resolved), '升级包包含无效链接')
    } else {
      check(entry.isFile() && fs.lstatSync(absolute).nlink === 1, '升级包中存在特殊文件')
    }
  }
  check(files.size === 0, '目录升级包缺少文件')
  for (const name of required) {
    const info = stat(path.join(root, name))
    check(info?.isFile() && info.size > 0, '升级包缺少必要程序')
    if (binaries.includes(name)) fs.accessSync(path.join(root, name), fs.constants.X_OK)
  }
  const marker = name => smallFile(path.join(root, META + name), 256).toString().trim()
  check(marker('release-target') === request.target && marker('release-version') === request.version, '目录内的发行版本或版本号不匹配')
  check(publicKey(root).equals(publicKey(request.appDir)), '目录内的升级签名公钥不匹配')
}

// 签名覆盖归档摘要。只解压已经复制并校验的私有副本，解包失败时应用仍在运行。
async function prepare(request, work) {
  const item = verifyPackage(request)
  const src = path.join(request.packageDir, item.file)
  check(stat(src)?.isFile() && stat(src).size === item.size, '升级归档大小不正确')
  const copy = path.join(work, 'payload.tar.gz')
  const hash = crypto.createHash('sha512')
  const input = fs.createReadStream(src, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW, end: item.size - 1 })
  input.on('data', chunk => hash.update(chunk))
  await pipeline(input, fs.createWriteStream(copy, { flags: 'wx', mode: 0o600 }))
  check(hash.digest('base64') === item.sha512 && stat(copy).size === item.size, '升级归档内容校验失败')
  const stage = path.join(work, 'incoming')
  fs.mkdirSync(stage)
  const tar = fs.existsSync('/usr/bin/tar') ? '/usr/bin/tar' : '/bin/tar'
  execFileSync(tar, ['-xzf', copy, '-C', stage, '--no-same-owner', '--no-same-permissions', '--keep-old-files'], {
    env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, timeout: 600000, windowsHide: true,
  })
  fs.unlinkSync(copy)
  inspectTree(stage, request)
  inventory(request.appDir)
}

// 已在现场存在的模板、授权和持久化配置优先。新模板允许补齐，程序和算法按清单更新。
function localData(name, appDir) {
  if (/^Project(?:\/|$)|(?:^|\/)AuthConfig\.init?$|^Runtime\/config\/project\.json$|^YXZ(_call)?\.json$/i.test(name)) return 'always'
  if (/^Configs\/|^Runtime\/config\/(?!algorithm\/)|(^|\/)\.env(\.|$)|\.(?:ini|conf|cfg|db|db-wal|db-shm|log)$/i.test(name)) return 'existing'
  for (const key of ['YZ_PROJECT_ROOT', 'YZ_CONFIGS_ROOT', 'YZ_USERS_FILE', 'YZ_HA_SETTINGS_FILE']) {
    if (!process.env[key]?.trim()) continue
    const site = path.resolve(appDir, process.env[key])
    const file = path.join(appDir, name)
    if (file === site || file.startsWith(site + path.sep)) return 'always'
  }
}

function planChanges(appDir, stage) {
  const before = inventory(appDir)
  const after = inventory(stage)
  const changes = []
  const checked = new Set()
  for (const name of new Set([...before, ...after])) {
    const policy = localData(name, appDir)
    if (policy === 'always') continue
    const parent = checkParents(appDir, name)
    const current = stat(path.join(appDir, name))
    if (current) {
      if (policy === 'existing') continue
      check(before.has(name), '新版文件与现场自建文件同名，请先处理冲突')
      check(current.isFile() || current.isSymbolicLink(), '程序文件与现场目录冲突')
    }
    if (!current && !after.has(name)) continue
    if (!checked.has(parent)) {
      try { fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK) }
      catch { throw new UpdateError('程序子目录不可写，请检查当前用户的权限') }
      checked.add(parent)
    }
    changes.push({ name, prior: !!current, incoming: after.has(name) })
  }
  return changes
}

// 在原目录内暂存。硬链接保留旧文件的权限和内容，替换只通过 rename，不修改旧 inode。
function backup(appDir, work, changes) {
  const previous = path.join(work, 'previous')
  fs.mkdirSync(previous)
  for (const { name, prior } of changes) {
    if (!prior) continue
    const file = path.join(appDir, name)
    const copy = path.join(previous, name)
    fs.mkdirSync(path.dirname(copy), { recursive: true })
    if (fs.lstatSync(file).isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(file), copy)
    else {
      try { fs.linkSync(file, copy) }
      catch { fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL) }
    }
  }
  writeState(path.join(work, 'undo.json'), changes)
}

function replace(appDir, work, changes) {
  for (const { name, incoming } of changes) {
    const file = path.join(appDir, name)
    checkParents(appDir, name)
    if (incoming) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.renameSync(path.join(work, 'incoming', name), file)
    } else fs.unlinkSync(file)
  }
}

// 逆序恢复，可在进程中断后重复运行。未消费的暂存文件从未写进现场。
function rollback(appDir, work) {
  const journal = path.join(work, 'undo.json')
  if (!stat(journal)) return
  const changes = JSON.parse(smallFile(journal, 64 * 1024 * 1024))
  check(Array.isArray(changes), '无法读取回退清单')
  const errors = []
  for (const { name, prior, incoming } of changes.reverse()) {
    try {
      checkParents(appDir, name)
      check(typeof prior === 'boolean' && typeof incoming === 'boolean' &&
        localData(name, appDir) !== 'always', '回退清单包含无效的程序文件')
      const file = path.join(appDir, name)
      const saved = path.join(work, 'previous', name)
      if (incoming && stat(path.join(work, 'incoming', name))) continue
      if (prior) {
        checkParents(work, 'previous/' + name)
        if (stat(saved)) fs.renameSync(saved, file)
        else check(stat(file), '缺少旧版文件')
      } else if (incoming && stat(file)) {
        fs.unlinkSync(file)
      }
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length) throw new AggregateError(errors, '部分文件无法恢复，保留备份目录')
  fs.unlinkSync(journal)
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (err) { return err.code !== 'ESRCH' }
}

async function waitUntil(checkReady, ms) {
  const deadline = Date.now() + ms
  do {
    if (checkReady()) return true
    await delay(200)
  } while (Date.now() < deadline)
  return false
}

function launch(request, nonce) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.YZAPP_UPDATE_TRIAL
  if (nonce) env.YZAPP_UPDATE_TRIAL = nonce
  const child = spawn(path.join(request.appDir, 'yzapp'), request.relaunchArgs, {
    cwd: request.appDir, env, detached: true, stdio: 'ignore',
  })
  return child
}

async function stopTrial(child) {
  // 独立会话只属于本次试启动，连同它启动的 C++ 和运动学进程一起结束。
  if (!child?.pid) return
  const group = -child.pid
  if (!alive(group)) return
  try { process.kill(group, 'SIGTERM') } catch (err) { if (err.code !== 'ESRCH') throw err }
  if (await waitUntil(() => !alive(group), 5000)) return
  try { process.kill(group, 'SIGKILL') } catch (err) { if (err.code !== 'ESRCH') throw err }
  check(await waitUntil(() => !alive(child.pid), 5000), '新版程序无法退出')
}

async function waitForTrial(child, request, work, nonce) {
  const file = path.join(work, 'ready.json')
  const ready = await waitUntil(() => {
    check(child.exitCode === null && child.signalCode === null, '新版启动时退出')
    if (!stat(file)) return false
    const message = JSON.parse(smallFile(file, 4096))
    check(message.nonce === nonce && message.pid === child.pid && message.target === request.target &&
      message.version === request.version, '新版启动确认与升级目标不符')
    return true
  }, 60000)
  check(ready, '新版启动确认超时')
  await delay(1200)
  check(child.exitCode === null && child.signalCode === null && alive(child.pid), '新版没有稳定运行')
}

// 原子移出事务目录，避免清理中断后将已确认的新版本误判为需要回退。
function finish(work) {
  const done = work + '.done-' + crypto.randomUUID()
  fs.renameSync(work, done)
  try { fs.rmSync(done, { recursive: true, force: true }) } catch { /* 不影响已完成的更新 */ }
}

// 如果更新助手在替换中意外退出，下次启动先恢复，再允许加载工程或启动设备进程。
function recoverInterrupted(appDir) {
  const work = path.join(appDir, WORK)
  if (!stat(work)) return 'clean'
  check(stat(work).isDirectory(), '更新工作目录无效')
  const session = JSON.parse(smallFile(path.join(work, 'session.json'), 4096))
  check(Number.isSafeInteger(session.pid) && session.pid > 0 && typeof session.nonce === 'string', '更新记录无效')
  if (alive(session.pid)) return 'busy'
  const changed = !!stat(path.join(work, 'undo.json'))
  rollback(appDir, work)
  finish(work)
  return changed ? 'restored' : 'clean'
}

function waitForPermission() {
  return new Promise(resolve => {
    let command = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => {
      command += chunk
      if (command.length > 3) {
        process.stdin.destroy()
        resolve(false)
      }
    })
    process.stdin.once('end', () => resolve(command === 'GO\n'))
    process.stdin.once('error', () => resolve(false))
    process.stdout.once('error', () => resolve(false))
  })
}

async function run(request) {
  const { appDir, appPid, packageDir, relaunchArgs } = request
  check(path.isAbsolute(appDir) && path.dirname(appDir) !== appDir &&
    path.resolve(__dirname, '../..') === fs.realpathSync(appDir) && path.isAbsolute(packageDir) &&
    Number.isSafeInteger(appPid) && appPid > 0 && Array.isArray(relaunchArgs) &&
    relaunchArgs.every(arg => typeof arg === 'string'), '更新启动参数无效')
  const work = path.join(appDir, WORK)
  const nonce = crypto.randomUUID()
  const permission = waitForPermission()
  let ownWork = false
  try {
    fs.mkdirSync(work, { mode: 0o700 })
    ownWork = true
    writeState(path.join(work, 'session.json'), { pid: process.pid, nonce })
    await prepare(request, work)
    // 现场文件冲突尽量在退出前发现。待旧版完全退出后重新核对再备份。
    planChanges(appDir, path.join(work, 'incoming'))
    process.stdout.write('READY\n')
    if (!await permission) {
      finish(work)
      return
    }
  } catch (error) {
    if (ownWork) {
      try { finish(work) } catch (cleanup) { log(request.logFile, String(cleanup)) }
    }
    report(request, 10, error)
    const reason = error instanceof UpdateError ? error.message :
      error.code === 'ENOSPC' ? '程序所在磁盘空间不足' :
      error.code === 'EEXIST' ? '已有更新任务，请稍后重试' :
      '升级准备失败，请检查程序目录权限、可用空间和升级包'
    process.stdout.write('ERROR ' + reason + '\n')
    return
  } finally {
    process.stdin.destroy()
  }

  if (!await waitUntil(() => !alive(appPid), 60000)) {
    report(request, 30)
    finish(work)
    return
  }

  let failure = 20
  let child
  try {
    const changes = planChanges(appDir, path.join(work, 'incoming'))
    backup(appDir, work, changes)
    replace(appDir, work, changes)
    failure = 21
    child = launch(request, nonce)
    await once(child, 'spawn')
    await waitForTrial(child, request, work, nonce)
    report(request, 0)
    finish(work)
    child.unref()
  } catch (error) {
    try {
      await stopTrial(child)
      rollback(appDir, work)
      finish(work)
      report(request, failure, error)
      const restored = launch(request)
      await once(restored, 'spawn')
      restored.unref()
    } catch (recovery) {
      log(request.logFile, String(error))
      report(request, 22, recovery)
      child?.unref()
      process.exitCode = 22
    }
  }
}

module.exports = { verifyPackage, inspectTree, planChanges, backup, replace, rollback, recoverInterrupted }

if (require.main === module) {
  process.noAsar = true
  run(JSON.parse(process.argv[2])).catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
