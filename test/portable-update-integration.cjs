'use strict'

// 在控台或 WSL 中用 Node 22.18+ 运行。只使用临时目录、临时密钥和模拟程序。
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash, generateKeyPairSync, randomBytes, sign } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { setTimeout: delay } = require('node:timers/promises')

const helper = 'resources/linux/portable-update.cjs'
const fileList = 'resources/linux/release-files.json'
const startup = pathToFileURL(path.join(__dirname, '../electron/main/update/portable-startup.ts')).href
const products = { 'linux-single': 'yzapp', 'linux-three': 'yzapp-three-screen' }
const scenarios = {
  success: '正常升级',
  rollback: '新版本启动失败并恢复原版本',
  replace: '部分文件已替换时中断并恢复原版本',
  digest: '签名后篡改清单中的摘要',
  archive: '签名后篡改归档内容且不改变长度',
  cancel: '解包通过后取消更新',
}
const version = '1.2.0'
const original = '1.1.0'
const relaunchArgs = ['--no-sandbox']
// 只通过更新助手的环境传入临时模拟值。模拟程序仅记录比对结果。
const panelAuth = { YZ_PANEL_AUTH_SECRET: randomBytes(32).toString('hex'), YZ_PANEL_AUTH_DIGEST: 'binary' }
const authCheck = createHash('sha256').update(JSON.stringify(Object.values(panelAuth))).digest('hex')

function write(root, file, value) {
  const absolute = path.join(root, file)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, value)
}

const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8').trim()

// 由实际更新助手拉起。启动记录放在应用目录外，回滚时不会被旧目录覆盖。
function mockApp(target, release, fail) {
  return `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const version = '${release}'
const auth = JSON.stringify([process.env.YZ_PANEL_AUTH_SECRET, process.env.YZ_PANEL_AUTH_DIGEST])
const marker = path.join(__dirname, '..', version + '.started')
fs.writeFileSync(marker + '.tmp', JSON.stringify({
  authOk: createHash('sha256').update(auth).digest('hex') === '${authCheck}',
  argsOk: JSON.stringify(process.argv.slice(2)) === '${JSON.stringify(relaunchArgs)}',
  appMode: !process.env.ELECTRON_RUN_AS_NODE,
  trial: !!process.env.YZAPP_UPDATE_TRIAL,
}))
fs.renameSync(marker + '.tmp', marker)
if (version === '${original}') process.exit(0)
if (${fail}) process.exit(1)
const nonce = process.env.YZAPP_UPDATE_TRIAL
if (!nonce) process.exit(2)
import(${JSON.stringify(startup)}).then(async api => {
  if (api.checkPortableStartup(__dirname, nonce) !== 'trial') process.exit(3)
  await api.confirmPortableStartup({ appDir: __dirname, nonce, version, target: '${target}', healthy: async () => true })
  fs.writeFileSync(path.join(__dirname, '..', 'trial-finished'), 'ok')
})
`
}

async function makeRelease(root, target, release, publicKey, fail = false) {
  const { writePortableMetadata } = await import('../scripts/release-audit.mjs')
  const files = {
    [helper]: fs.readFileSync(path.join(__dirname, '../build/linux/portable-update.cjs')),
    'resources/linux/signing-key.ts': 'export const UPDATE_SIGNING_PUBLIC_KEY = `' + publicKey + '`\n',
    'resources/linux/release-target': target + '\n',
    'resources/app.asar': release,
    'yzapp': mockApp(target, release, fail),
    'YXZ': '#!/bin/sh\nexit 0\n',
    'Runtime/YzRuntime': '#!/bin/sh\nexit 0\n',
    'Runtime/config/algorithm/adjust_speed.py': '# ' + release,
    'Runtime/config/PlcDevice.json': JSON.stringify({ defaults: release }),
    'Configs/motors/default.json': JSON.stringify({ defaults: release }),
    'AiAgent/.env': 'PROFILE=default',
    [release === original ? 'resources/old-only.dat' : 'resources/new-only.dat']: release,
  }
  for (const [name, data] of Object.entries(files)) write(root, name, data)
  for (const exe of ['yzapp', 'YXZ', 'Runtime/YzRuntime']) fs.chmodSync(path.join(root, exe), 0o755)
  fs.symlinkSync('algorithm', path.join(root, 'Runtime/config/current'))
  await writePortableMetadata(root, release)
  for (const name of ['resources/linux/release-version', fileList]) files[name] = fs.readFileSync(path.join(root, name))
  return files
}

async function makePackage(source, packageDir, target, privateKey, scenario) {
  const { createPortableArchive } = await import('../scripts/release-audit.mjs')
  fs.mkdirSync(packageDir, { recursive: true })
  const file = `yzapp-${target}_${version}_${process.arch}.tar.gz`
  const archive = path.join(packageDir, file)
  await createPortableArchive(source, archive)
  const contents = fs.readFileSync(archive)
  const manifest = Buffer.from(JSON.stringify({
    format: 1, target, product: products[target], platform: 'linux', arch: process.arch, version,
    releasedAt: new Date().toISOString(), notes: '免安装更新集成测试',
    installer: { file, size: contents.length, sha512: createHash('sha512').update(contents).digest('base64') },
  }, null, 2) + '\n')
  write(packageDir, 'manifest.json', manifest)
  write(packageDir, 'manifest.sig', sign(null, manifest, privateKey).toString('base64') + '\n')
  if (scenario === 'digest') {
    const changed = JSON.parse(manifest)
    changed.installer.sha512 = createHash('sha512').update('different').digest('base64')
    write(packageDir, 'manifest.json', JSON.stringify(changed, null, 2) + '\n')
  } else if (scenario === 'archive') {
    contents[Math.floor(contents.length / 2)] ^= 1
    fs.writeFileSync(archive, contents)
  }
}

async function waitFor(check, label) {
  const deadline = Date.now() + 30_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时：' + label)
    await delay(50)
  }
}

async function exercise(root, target, scenario) {
  const success = scenario === 'success'
  const rollback = scenario === 'rollback'
  const replace = scenario === 'replace'
  const apply = success || rollback || replace
  const appDir = path.join(root, 'Yue Zhong 2')
  const packageDir = path.join(root, '本机缓存', 'packages', version)
  const source = path.join(root, '新程序')
  const logFile = path.join(root, 'install.log')
  const resultFile = path.join(root, 'install-result.txt')
  const keys = generateKeyPairSync('ed25519')
  const pem = keys.publicKey.export({ type: 'spki', format: 'pem' })
  const oldFiles = await makeRelease(appDir, target, original, pem)
  const newFiles = await makeRelease(source, target, version, pem, rollback)
  await makePackage(source, packageDir, target, keys.privateKey, scenario)

  // 同时覆盖未纳入发行清单的数据和发版后在现场更改过的配置。
  const local = {
    'Project/演出 A/project.json': '{"name":"演出 A"}',
    'Project/演出 A/logs.db': '现场日志',
    'Project/assets.db': '资产记录',
    'Runtime/AuthConfig.ini': 'device-license',
    'Runtime/config/project.json': '{"local":true}',
    'Runtime/config/PlcDevice.json': '{"address":"现场"}',
    'Configs/motors/default.json': '{"speed":20}',
    'AiAgent/.env': 'PROFILE=local',
    'resources/现场自加文件.txt': 'local',
    '现场说明.txt': 'keep',
  }
  for (const [file, data] of Object.entries(local)) write(appDir, file, data)
  // 取消和拒绝时，既不能改变内容，也不能替换同内容文件或先改后恢复。
  const snapshot = () => Object.keys({ ...oldFiles, ...local }).map(name => {
    const { ino, ctimeNs } = fs.statSync(path.join(appDir, name), { bigint: true })
    return [name, ino, ctimeNs]
  })
  const before = snapshot()

  const env = { HOME: root, TMPDIR: root, LANG: 'C.UTF-8', PATH: path.dirname(process.execPath) + ':/usr/bin:/bin' }
  const app = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: appDir, env, stdio: 'ignore' })
  const args = { appDir, appPid: app.pid, packageDir, version, target, arch: process.arch, relaunchArgs, resultFile, logFile }
  const runner = spawn(process.execPath, [path.join(appDir, helper), JSON.stringify(args)], {
    cwd: root, env: { ...env, ...panelAuth, ELECTRON_RUN_AS_NODE: '1' },
  })
  let out = ''
  let err = ''
  runner.stdout.on('data', chunk => { out += chunk })
  runner.stderr.on('data', chunk => { err += chunk })
  const exited = child => child.exitCode !== null || child.signalCode !== null
  const diagnostics = () => [out, err, fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''].join('\n')
  try {
    await waitFor(() => out.includes('\n') || exited(runner), '助手解包检查')
    assert.equal(exited(app), false)
    assert.equal(read(appDir, 'resources/app.asar'), original, '原进程退出前不应替换文件')
    if (scenario === 'digest' || scenario === 'archive') {
      assert.ok(out.startsWith('ERROR ') && !out.includes('READY'), '损坏的升级包应在准备阶段被拒绝')
      assert.ok(out.includes(scenario === 'digest' ? '签名' : '归档内容校验'), '应明确区分清单签名和归档校验错误')
    } else {
      assert.ok(out.startsWith('READY\n'), '升级助手未就绪')
      // 删除排在清单末尾的暂存文件，确保助手在已替换其余程序后遇到磁盘错误。
      if (replace) fs.unlinkSync(path.join(appDir, '.yz-update/incoming/yzapp'))
      runner.stdin.end(apply ? 'GO\n' : '')
      if (apply) app.kill()
    }
    await waitFor(() => exited(runner), '更新助手退出')
    assert.equal(runner.exitCode, 0)
    if (apply) {
      assert.equal(read(root, 'install-result.txt'), replace ? '20' : rollback ? '21' : '0')
      await waitFor(() => fs.existsSync(path.join(root, success ? 'trial-finished' : original + '.started')), '程序启动')
      for (const release of replace ? [original] : rollback ? [version, original] : [version]) {
        assert.deepEqual(JSON.parse(read(root, release + '.started')), {
          authOk: true, argsOk: true, appMode: true, trial: release === version,
        }, '重启程序须继承按键板认证和启动参数，并清除助手专用环境')
      }
      if (success) assert.equal(fs.existsSync(path.join(root, original + '.started')), false)
      if (replace) assert.equal(fs.existsSync(path.join(root, version + '.started')), false)
    } else {
      if (scenario === 'cancel') assert.equal(fs.existsSync(resultFile), false)
      else assert.equal(read(root, 'install-result.txt'), '10')
      assert.equal(exited(app), false, '原进程应继续运行')
      assert.equal(fs.readdirSync(root).some(name => name.endsWith('.started')), false)
      assert.deepEqual(snapshot(), before, '未获准替换时原目录文件必须保持不变')
    }
    assert.equal(fs.readdirSync(appDir).some(name => name.startsWith('.yz-update')), false, '必须清理临时目录')
    assert.ok(Object.values(panelAuth).every(value => !diagnostics().includes(value)), '助手输出或日志包含认证参数')

    // 核对所有程序文件（含版本、清单、算法）、现场配置和新增/淘汰文件。
    for (const [name, expected] of Object.entries({ ...(success ? newFiles : oldFiles), ...local })) {
      assert.deepEqual(fs.readFileSync(path.join(appDir, name)), Buffer.from(expected), name)
    }
    const removed = success ? 'resources/old-only.dat' : 'resources/new-only.dat'
    assert.equal(fs.existsSync(path.join(appDir, removed)), false, removed)
    assert.equal(fs.readlinkSync(path.join(appDir, 'Runtime/config/current')), 'algorithm')
    for (const exe of ['yzapp', 'YXZ', 'Runtime/YzRuntime']) fs.accessSync(path.join(appDir, exe), fs.constants.X_OK)
    console.log('通过', target, scenarios[scenario])
  } catch (error) {
    let message = diagnostics()
    for (const value of Object.values(panelAuth)) message = message.replaceAll(value, '[隐藏]')
    console.error(target, scenarios[scenario], message)
    throw error
  } finally {
    for (const child of [app, runner]) if (!exited(child)) child.kill('SIGKILL')
  }
}

// 在原生文件系统验证真实 ELF 文件、执行位和符号链接，避免只验证开发机上的文件名。
async function checkLinuxFiles(dir) {
  const { checkPackagedFiles, writePortableMetadata, createPortableArchive, inspectInstaller } =
    await import('../scripts/release-audit.mjs')
  const appDir = path.join(dir, 'linux-unpacked')
  const target = 'linux-single'
  const binary = fs.readFileSync('/usr/bin/true')
  for (const name of ['yzapp', 'Runtime/YzRuntime', 'YXZ']) {
    write(appDir, name, binary)
    fs.chmodSync(path.join(appDir, name), 0o755)
  }
  for (const name of [helper, 'resources/app.asar', 'resources/linux/signing-key.ts']) write(appDir, name, 'mock')
  write(appDir, 'resources/linux/release-target', target)
  fs.symlinkSync('../YXZ', path.join(appDir, 'Runtime/link'))
  await writePortableMetadata(appDir, version)
  const verify = () => checkPackagedFiles(appDir, target, process.arch, version)
  await verify()
  const file = path.join(dir, 'portable.tar.gz')
  await createPortableArchive(appDir, file)
  await inspectInstaller(file, target, process.arch, version)
  fs.symlinkSync('..', path.join(appDir, 'escape'))
  await assert.rejects(verify(), /符号链接/)
  fs.unlinkSync(path.join(appDir, 'escape'))
  fs.chmodSync(path.join(appDir, 'yzapp'), 0o644)
  await assert.rejects(verify(), /执行权限/)
  console.log('通过 ELF 归档、相对链接、越界链接及执行权限检查')
}

async function main() {
  assert.equal(process.platform, 'linux', '请使用控台或 WSL 运行此脚本')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yz portable-'))
  try {
    await checkLinuxFiles(path.join(root, '构建检查'))
    for (const target of Object.keys(products)) {
      for (const scenario of Object.keys(scenarios)) {
        await exercise(path.join(root, target, scenarios[scenario]), target, scenario)
      }
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
