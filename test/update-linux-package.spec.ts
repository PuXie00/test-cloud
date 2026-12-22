import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { portableEnvironment } from '../electron/main/update/installers'
import { checkPortableStartup, confirmPortableStartup } from '../electron/main/update/portable-startup'

const source = '../build/linux/portable-update.cjs'
const helper = createRequire(import.meta.url)(source)
const list = 'resources/linux/release-files.json'
const script = 'resources/linux/portable-update.cjs'
const required = ['yzapp', 'YXZ', 'Runtime/YzRuntime', 'resources/app.asar', script, list,
  'resources/linux/release-version', 'resources/linux/release-target', 'resources/linux/signing-key.ts']
let app: string
let work: string
let stage: string

function put(root: string, name: string, data: string) {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data, { mode: 0o755 })
}
const read = (file: string) => fs.readFileSync(path.join(app, file), 'utf8')

function populate(root: string, version: string, names: string[]) {
  const files = [...required, ...names]
  for (const name of files) put(root, name, version)
  put(root, list, JSON.stringify(files))
  put(root, script, fs.readFileSync(path.resolve(__dirname, source), 'utf8'))
}

beforeEach(() => {
  app = fs.mkdtempSync(path.join(os.tmpdir(), 'yz 控台-'))
  work = path.join(app, '.yz-update')
  stage = path.join(work, 'incoming')
  populate(app, 'old', ['old.dat'])
  populate(stage, 'new', ['new.dat'])
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(app, { recursive: true, force: true })
})

it.each(['linux-single', 'linux-three'])('%s 助手复核签名、架构、型号、版本和归档类型', target => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pem = publicKey.export({ format: 'pem', type: 'spki' })
  put(app, 'resources/linux/signing-key.ts', 'export const UPDATE_SIGNING_PUBLIC_KEY = ' + '`' + pem + '`')
  put(app, 'resources/linux/release-target', target)
  const req = { appDir: app, packageDir: work, version: '1.0.1', target, arch: process.arch }
  const installer = { file: 'yzapp.tar.gz', size: 20, sha512: 'digest' }
  const issue = (changes = {}) => {
    const manifest = JSON.stringify({
      target, platform: 'linux', product: target === 'linux-single' ? 'yzapp' : 'yzapp-three-screen',
      arch: process.arch, format: 1, version: req.version, installer, ...changes,
    })
    put(work, 'manifest.json', manifest)
    put(work, 'manifest.sig', sign(null, Buffer.from(manifest), privateKey).toString('base64'))
  }
  issue()
  expect(helper.verifyPackage(req)).toEqual(installer)
  put(work, 'manifest.json', '{}')
  expect(() => helper.verifyPackage(req)).toThrow('签名')
  for (const changes of [{ arch: 'other' }, { version: '1.0.2' }, { target: 'wrong' }, { product: 'wrong' }]) {
    issue(changes)
    expect(() => helper.verifyPackage(req)).toThrow('不符')
  }
  for (const file of ['yzapp.deb', '../yzapp.tar.gz']) {
    issue({ installer: { ...installer, file } })
    expect(() => helper.verifyPackage(req)).toThrow('目录升级包')
  }
})

it('保留工程、授权、原有配置和自建文件，新增默认配置，更新算法和程序，清理淘汰文件', () => {
  const preserved = ['Project/现场/project.json', 'Runtime/AuthConfig.ini', 'Runtime/AuthConfig.init',
    'Runtime/config/project.json', 'Runtime/config/auth.json', 'Configs/现场.json', 'AiAgent/.env', '设备/settings.json']
  const algorithm = 'Runtime/config/algorithm/compute.py'
  vi.stubEnv('YZ_CONFIGS_ROOT', path.join(app, '设备'))
  populate(app, 'old', [...preserved, algorithm, 'old.dat'])
  populate(stage, 'new', [...preserved, algorithm, 'new.dat', 'Configs/新增.json'])
  put(app, '本机说明.txt', '现场')
  const changes = helper.planChanges(app, stage)
  helper.backup(app, work, changes)
  helper.replace(app, work, changes)
  for (const name of preserved) expect(read(name)).toEqual('old')
  for (const name of ['yzapp', 'Configs/新增.json', 'new.dat', algorithm]) expect(read(name)).toEqual('new')
  expect(read('本机说明.txt')).toEqual('现场')
  expect(fs.existsSync(path.join(app, 'old.dat'))).toBe(false)
  helper.rollback(app, work)
  expect(read(algorithm)).toEqual('old')
  expect(read('old.dat')).toEqual('old')
  expect(fs.existsSync(path.join(app, 'new.dat'))).toBe(false)
  expect(read('本机说明.txt')).toEqual('现场')
})

it('更新助手切换工作目录之前固定四个现场配置的相对路径', () => {
  const env = { YZ_PROJECT_ROOT: '  ./现场工程 ', YZ_CONFIGS_ROOT: '../现场配置',
    YZ_USERS_FILE: './用户.json', YZ_HA_SETTINGS_FILE: './ha.json' }
  const result = portableEnvironment({ ...process.env, ...env })
  for (const [key, value] of Object.entries(env)) expect(result[key]).toBe(path.resolve(value.trim()))
  expect(env.YZ_CONFIGS_ROOT).toBe('../现场配置')
})

it('拒绝覆盖清单外的同名现场文件，拒绝越界路径', () => {
  put(app, 'new.dat', '保留')
  expect(() => helper.planChanges(app, stage)).toThrow('同名')
  expect(read('new.dat')).toBe('保留')
  for (const name of ['../local', '.yz-update/undo.json', '/etc/passwd', 'x\\y']) {
    put(stage, list, JSON.stringify([...required, name]))
    expect(() => helper.planChanges(app, stage)).toThrow('清单无效')
  }
})

it('替换中断后下次启动先恢复，原目录和未修改的文件保持可用', () => {
  put(work, 'session.json', JSON.stringify({ pid: 2147483647, nonce: 'interrupted' }))
  const changes = helper.planChanges(app, stage)
  helper.backup(app, work, changes)
  fs.unlinkSync(path.join(stage, 'Runtime/YzRuntime'))
  expect(() => helper.replace(app, work, changes)).toThrow()
  expect(read('yzapp')).toBe('new')
  expect(checkPortableStartup(app)).toBe('restored')
  expect(read('yzapp')).toBe('old')
  expect(read('Runtime/YzRuntime')).toBe('old')
  expect(read('old.dat')).toBe('old')
  expect(checkPortableStartup(app)).toBe('clean')
})

it('更新期间拒绝普通启动，试启动只认当前助手和本次随机标识', () => {
  put(work, 'session.json', JSON.stringify({ pid: process.pid, nonce: 'active' }))
  expect(checkPortableStartup(app)).toBe('busy')
  expect(() => checkPortableStartup(app, 'wrong')).toThrow('不符')
  put(work, 'session.json', JSON.stringify({ pid: process.ppid, nonce: 'trial' }))
  expect(checkPortableStartup(app, 'trial')).toBe('trial')
})

it('服务不稳定时不确认，连续就绪后写入校验信息并等待助手提交', async () => {
  const healthy = vi.fn(async () => true).mockResolvedValueOnce(false)
  const confirm = confirmPortableStartup({ appDir: app, target: 'linux-three', nonce: 'trial', version: '3.1.0', healthy })
  expect(fs.existsSync(path.join(work, 'ready.json'))).toBe(false)
  await vi.waitFor(() => expect(fs.existsSync(path.join(work, 'ready.json'))).toBe(true), { timeout: 8000 })
  expect(healthy.mock.calls.length).toBeGreaterThanOrEqual(7)
  expect(JSON.parse(read('.yz-update/ready.json'))).toEqual({
    nonce: 'trial', pid: process.pid, target: 'linux-three', version: '3.1.0',
  })
  fs.renameSync(work, work + '.done')
  await confirm
})
