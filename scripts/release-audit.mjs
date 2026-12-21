import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, copyFile, lstat, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { promisify } from 'node:util'
import { RELEASE_TARGETS } from '../shared/release-targets.mjs'

const run = promisify(execFile)
const RELEASE_FILES = 'resources/linux/release-files.json'
const RUNTIME_PROGRAMS = ['Runtime/YzRuntime', 'YXZ']

// 检查实际可执行文件头，文件名正确也可能拷错架构。
async function checkBinary(file, platform, arch) {
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(64)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    if (bytesRead < head.length) throw new Error(`${file} 文件不完整`)
    if (platform === 'win32') {
      const pe = Buffer.alloc(6)
      await handle.read(pe, 0, pe.length, head.readUInt32LE(60))
      if (head.readUInt16LE(0) !== 0x5a4d || pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== 0x8664) {
        throw new Error(`${file} 需要 Windows x64 可执行文件`)
      }
    } else {
      if (head.readUInt32BE(0) !== 0x7f454c46 || head[4] !== 2 || head[5] !== 1 ||
          head.readUInt16LE(18) !== (arch === 'arm64' ? 183 : 62)) {
        throw new Error(`${file} 需要 Linux ${arch} 可执行文件`)
      }
    }
  } finally {
    await handle.close()
  }
}

// 从 Windows 复制到 WSL 时源文件可能丢失执行位。预检只校验格式和架构。
export async function checkRuntime(root, target, arch) {
  const { platform } = RELEASE_TARGETS[target]
  const ext = platform === 'win32' ? '.exe' : ''
  for (const name of RUNTIME_PROGRAMS) await checkBinary(path.join(root, name + ext), platform, arch)
}

/** 只在构建目录中补齐两个控台程序的权限。验收归档时不能修改解压结果。 */
export async function preparePortableExecutables(root) {
  if (process.platform !== 'linux') return
  const base = await realpath(root)
  for (const name of RUNTIME_PROGRAMS) {
    const file = path.join(base, name)
    const info = await lstat(file)
    if (!info.isFile() || await realpath(file) !== file) throw new Error(`${file} 必须是程序目录内的普通文件`)
    if ((info.mode & 0o7777) === 0o755) continue
    // 打包工具可能用硬链接复用源文件。先分离副本，避免 chmod 同时修改编译机的原件。
    if (info.nlink > 1) {
      const copy = file + '.executable.tmp'
      await copyFile(file, copy, constants.COPYFILE_EXCL)
      await rename(copy, file)
    }
    await chmod(file, 0o755)
  }
}

async function requireFile(file) {
  const info = await stat(file)
  if (!info.isFile() || !info.size) throw new Error(`缺少有效文件 ${file}`)
}

/** 只列入发行文件；不把目录记作发行文件，否则回退时可能连同设备后来添加的文件一起删除。 */
async function portableFiles(root) {
  const base = await realpath(root)
  const files = []
  const outside = file => {
    const rel = path.relative(base, file)
    return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
  }
  const visit = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      const name = path.relative(base, file).split(path.sep).join('/')
      if (/^AuthConfig\.init?$/i.test(entry.name)) throw new Error(`程序目录混入本机授权文件 ${name}`)
      if (entry.isDirectory()) {
        await visit(file)
        continue
      }
      if (entry.isSymbolicLink()) {
        // 只允许复制整个目录后仍能解析到目录内部的链接，不能把构建机的绝对路径带上控台。
        const link = await readlink(file)
        if (path.isAbsolute(link) || outside(path.resolve(dir, link)) || outside(await realpath(file))) {
          throw new Error(`程序目录包含无效的符号链接 ${name}`)
        }
      } else if (!entry.isFile()) {
        throw new Error(`程序目录包含不支持的文件 ${name}`)
      }
      files.push(name)
    }
  }
  await visit(base)
  return files.sort()
}

export async function writePortableMetadata(root, version) {
  await writeFile(path.join(root, 'resources/linux/release-version'), version + '\n', { flag: 'wx' })
  const files = await portableFiles(root)
  files.push(RELEASE_FILES)
  await writeFile(path.join(root, RELEASE_FILES), JSON.stringify(files.sort()) + '\n', { flag: 'wx' })
}

/** afterPack 看到的是实际复制结果，遗漏过滤规则或覆盖 extraResources 都要在此处停止。 */
export async function checkPackagedFiles(root, target, arch, version) {
  await checkRuntime(root, target, arch)
  const { platform } = RELEASE_TARGETS[target]
  await requireFile(path.join(root, 'resources', 'app.asar'))
  const entries = await readdir(path.join(root, 'Runtime'), { recursive: true })
  for (const entry of entries) {
    const file = entry.replaceAll('\\', '/')
    if (/(^|\/)(AuthConfig\.init?|Project|logs|__pycache__|YXZ(_call)?\.json)(\/|$)|^config\/project\.json$|\.(log|tmp|db(-shm|-wal)?)$/i.test(file)) {
      throw new Error(`安装包混入本机文件 Runtime/${file}`)
    }
    if (platform === 'linux' ? /\.(dll|exe)$/i.test(file) : /(^|\/)YzRuntime$|\.so(\.|$)/i.test(file)) {
      throw new Error(`运行资源平台不匹配 Runtime/${file}`)
    }
  }
  if ((await readdir(root)).some(name => name.toLowerCase() === 'project')) throw new Error('安装包混入 Project 工程目录')
  if (platform !== 'linux') return
  await checkBinary(path.join(root, 'yzapp'), platform, arch)
  if (process.platform === 'linux') {
    for (const name of ['yzapp', ...RUNTIME_PROGRAMS]) {
      const file = path.join(root, name)
      const info = await lstat(file)
      if (!info.isFile() || !(info.mode & 0o100)) throw new Error(`${file} 缺少执行权限`)
    }
  }
  const helpers = path.join(root, 'resources', 'linux')
  for (const file of ['portable-update.cjs', 'signing-key.ts']) await requireFile(path.join(helpers, file))
  const marker = await readFile(path.join(helpers, 'release-target'), 'utf8')
  if (marker.trim() !== target) {
    throw new Error('安装包的升级标识与发行版本不符')
  }
  if ((await readFile(path.join(helpers, 'release-version'), 'utf8')).trim() !== version) {
    throw new Error('程序目录的版本号与构建版本不符')
  }
  const files = JSON.parse(await readFile(path.join(root, RELEASE_FILES), 'utf8'))
  if (JSON.stringify(files) !== JSON.stringify(await portableFiles(root))) throw new Error('发行文件清单与程序目录不一致')
}

/** 从程序目录内部归档，保留执行权限和相对符号链接。GNU tar 的硬链接展开为独立普通文件。 */
export async function createPortableArchive(root, file) {
  const options = process.platform === 'linux' ? ['--format=gnu', '--hard-dereference'] : []
  await run('tar', [...options, '-czf', file, '-C', root, '.'], { windowsHide: true })
}

/** 必须读完最终归档，避免为中断、截断的安装包生成签发记录。 */
export async function inspectInstaller(file, target, arch, version) {
  const { platform } = RELEASE_TARGETS[target]
  if (platform === 'linux') {
    // 检查设备实际会解出的内容。归档缺失执行位、顶层多套了一层目录等错误都不能签发。
    const dir = await mkdtemp(path.join(path.dirname(file), '.check-release-'))
    try {
      await run('tar', ['-xzpf', file, '-C', dir], { windowsHide: true })
      await checkPackagedFiles(dir, target, arch, version)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  } else {
    // 与当前 electron-builder 复用同一套 7za，直接测试 NSIS 中内嵌的应用归档。
    const builderRequire = createRequire(import.meta.resolve('electron-builder'))
    const { getPath7za } = builderRequire('app-builder-lib/out/toolsets/7zip')
    await run(await getPath7za(), ['t', '-bd', file], { windowsHide: true })
  }
  const hash = createHash('sha512')
  for await (const part of createReadStream(file)) hash.update(part)
  return { file: path.basename(file), size: (await stat(file)).size, sha512: hash.digest('base64') }
}
