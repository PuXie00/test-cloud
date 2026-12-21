/**
 * 升级包工具（格式见 shared/update/types.ts）。
 *
 * 1) 生成签名密钥，只做一次。私钥放仓库外、妥善保管（丢了怎么办见 shared/update/signing-key.ts）：
 *      pnpm update:keygen --out D:\keys\yz-update-key.pem
 *    公钥会写进 shared/update/signing-key.ts，提交这个文件；之后打的安装包才认这把私钥签的升级包。
 *
 * 2) 先生成正式安装包（电脑版）或程序目录归档（控台），再按发行版本签发，例如
 *      pnpm update:pack --target linux-single --key D:\keys\yz-update-key.pem --notes 更新说明.txt
 *    从 release/<版本>/<target>/build-info.json 读取构建记录。异机签发时，把构建记录和 .exe 或
 *    .tar.gz 一起复制，用 --installer 指定文件。升级包和在线更新索引默认输出到同目录。
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { RELEASE_TARGETS, installerFileName, isReleaseTarget, latestIndexName } from '../shared/release-targets.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC_KEY_FILE = path.join(REPO_ROOT, 'shared', 'update', 'signing-key.ts')
const KEY_CONST_RE = /export const UPDATE_SIGNING_PUBLIC_KEY = (?:'([^']*)'|`([^`]*)`)/

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

const requireRelease = (target, version) => {
  if (!isReleaseTarget(target)) throw new Error(`请用 --target 指定发行版本（${Object.keys(RELEASE_TARGETS).join('、')}）`)
  if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new Error(`版本号格式不对：${version}`)
  return RELEASE_TARGETS[target]
}

export const generateSigningKeys = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

export const publicKeyOf = (privateKeyPem) =>
  createPublicKey(createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'pem' })

/** signing-key.ts 里的公钥，没配为空字符串 */
export const readPublicKeyConstant = (source) => {
  const match = KEY_CONST_RE.exec(source)
  if (!match) throw new Error(`${PUBLIC_KEY_FILE} 里找不到 UPDATE_SIGNING_PUBLIC_KEY`)
  return (match[1] ?? match[2] ?? '').trim().replace(/\r\n/g, '\n')
}

export const writePublicKeyConstant = (source, publicKeyPem) => {
  if (!KEY_CONST_RE.test(source)) throw new Error(`${PUBLIC_KEY_FILE} 里找不到 UPDATE_SIGNING_PUBLIC_KEY`)
  return source.replace(KEY_CONST_RE, () => `export const UPDATE_SIGNING_PUBLIC_KEY = \`${publicKeyPem}\``)
}

const sha512File = (file) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')))
  })

/** 安装程序本来就压缩过，zip 里只存不压，现场解得快 */
const writeZip = async (dest, entries) => {
  const { ZipArchive } = await import('archiver')
  await new Promise((resolve, reject) => {
    const output = createWriteStream(dest)
    const archive = new ZipArchive({ store: true })
    output.on('close', resolve)
    output.on('error', reject)
    archive.on('warning', reject)
    archive.on('error', reject)
    archive.pipe(output)
    for (const entry of entries) {
      if (entry.file) archive.file(entry.file, { name: entry.name })
      else archive.append(entry.data, { name: entry.name })
    }
    Promise.resolve(archive.finalize()).catch(reject)
  })
}

/** 用同一份发行信息写签名清单和索引。正式签发入口 packBuiltUpdate 会传入安装包的构建记录。 */
export const packUpdate = async ({
  target,
  installer,
  expectedInstaller,
  privateKeyPem,
  version,
  notes = '',
  releasedAt = new Date().toISOString(),
  outDir,
  arch = 'x64',
}) => {
  const { platform, product } = requireRelease(target, version)
  if (!['x64', 'arm64'].includes(arch)) throw new Error(`不支持的架构：${arch}`)
  if (!path.basename(installer).endsWith(platform === 'win32' ? '.exe' : '.tar.gz')) {
    throw new Error(`认不出安装程序 ${path.basename(installer)}，请检查发行版本和安装包格式`)
  }
  const installerStat = await fs.lstat(installer)
  if (!installerStat.isFile() || !installerStat.size) throw new Error(`安装程序无效：${installer}`)
  const file = path.basename(installer)
  const size = installerStat.size
  const sha512 = await sha512File(installer)
  if (expectedInstaller && (expectedInstaller.file !== file || expectedInstaller.size !== size || expectedInstaller.sha512 !== sha512)) {
    throw new Error('安装包与构建记录不一致，请检查文件名、大小和 SHA-512')
  }
  const release = { target, product, platform, arch, version, releasedAt, notes }
  const manifest = {
    format: 1,
    ...release,
    installer: { file, size, sha512 },
  }
  // 签的是这几个字节；软件里按原样验，不重新序列化
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  const signature = sign(null, manifestBytes, createPrivateKey(privateKeyPem)).toString('base64')

  await fs.mkdir(outDir, { recursive: true })
  const packagePath = path.join(outDir, `yzapp-${target}_${version}_${arch}.yzupd`)
  await writeZip(packagePath, [
    { name: 'manifest.json', data: manifestBytes },
    { name: 'manifest.sig', data: Buffer.from(`${signature}\n`, 'utf8') },
    { name: manifest.installer.file, file: installer },
  ])

  const latest = {
    ...release,
    file: path.basename(packagePath),
    size: (await fs.stat(packagePath)).size,
    sha512: await sha512File(packagePath),
  }
  const latestPath = path.join(outDir, latestIndexName(target, arch))
  await fs.writeFile(latestPath, `${JSON.stringify(latest, null, 2)}\n`, 'utf8')
  return { packagePath, latestPath, manifest, latest }
}

const isInside = (child, parent) => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

const exists = (file) =>
  fs.access(file).then(
    () => true,
    () => false,
  )

const die = (message) => {
  console.error(message)
  process.exit(1)
}

const keygen = async (args) => {
  const { values } = parseArgs({ args, options: { out: { type: 'string' }, force: { type: 'boolean' } } })
  if (!values.out) die('用 --out 指定私钥保存位置（放在仓库外面）')
  const out = path.resolve(values.out)
  if (isInside(out, REPO_ROOT)) die('私钥不能放在仓库里，换一个仓库外的位置')
  if (await exists(out)) die(`${out} 已经存在，换个位置或先挪走`)
  const source = await fs.readFile(PUBLIC_KEY_FILE, 'utf8')
  if (readPublicKeyConstant(source) && !values.force) {
    die(
      'signing-key.ts 里已经有公钥了。换钥匙后，已经装出去的软件不认新钥匙签的升级包，' +
        '得在现场手动运行一次安装程序。确定要换就加 --force',
    )
  }
  const keys = generateSigningKeys()
  await fs.mkdir(path.dirname(out), { recursive: true })
  await fs.writeFile(out, keys.privateKeyPem, { mode: 0o600, flag: 'wx' })
  await fs.writeFile(PUBLIC_KEY_FILE, writePublicKeyConstant(source, keys.publicKeyPem), 'utf8')
  console.log(`私钥：${out}（妥善保管，不要提交、不要发给别人）`)
  console.log(`公钥已写进 ${path.relative(REPO_ROOT, PUBLIC_KEY_FILE)}，请提交这个文件`)
}

/** 构建机和签发机允许分开。只签同目录构建记录指向的正式安装包，不按目录内容或文件名前缀推断机型。 */
export const packBuiltUpdate = async ({ target, version, installer, outDir, privateKeyPem, notes, releasedAt }) => {
  const { platform, product } = requireRelease(target, version)
  const dir = installer ? path.dirname(path.resolve(installer)) : path.join(REPO_ROOT, 'release', version, target)
  const recordPath = path.join(dir, 'build-info.json')
  let build
  try {
    build = JSON.parse(await fs.readFile(recordPath, 'utf8'))
  } catch {
    throw new Error(`无法读取构建记录 ${recordPath}，请保留与安装包配套的 build-info.json`)
  }
  if (build?.format !== 1 || build.mode !== 'production') throw new Error('需要正式版安装包的有效构建记录')
  if (build.target !== target || build.platform !== platform || build.product !== product || build.version !== version) {
    throw new Error(`构建记录与发行版本 ${target} v${version} 不匹配`)
  }
  const file = installerFileName(target, version, build.arch)
  if (build.installer?.file !== file || (installer && path.basename(installer) !== file)) {
    throw new Error('安装包文件名与构建记录中的发行版本、版本号或架构不匹配')
  }
  return packUpdate({
    target,
    version,
    arch: build.arch,
    installer: path.join(dir, file),
    expectedInstaller: build.installer,
    privateKeyPem,
    notes,
    releasedAt,
    outDir: path.resolve(outDir ?? dir),
  })
}

const pack = async (args) => {
  const { values } = parseArgs({
    args,
    options: {
      target: { type: 'string' },
      key: { type: 'string' },
      installer: { type: 'string' },
      notes: { type: 'string' },
      out: { type: 'string' },
      'released-at': { type: 'string' },
    },
  })
  if (!values.key) die('用 --key 指定私钥文件')
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  requireRelease(values.target, pkg.version)
  const privateKeyPem = await fs.readFile(path.resolve(values.key), 'utf8')
  const configured = readPublicKeyConstant(await fs.readFile(PUBLIC_KEY_FILE, 'utf8'))
  if (!configured) die('signing-key.ts 里还没有公钥，先 pnpm update:keygen')
  if (publicKeyOf(privateKeyPem).trim() !== configured) {
    die('这把私钥和 signing-key.ts 里的公钥对不上，装出去的软件会拒绝这个升级包')
  }
  const notes = values.notes ? (await fs.readFile(path.resolve(values.notes), 'utf8')).trim() : ''
  const result = await packBuiltUpdate({
    target: values.target,
    installer: values.installer,
    privateKeyPem,
    version: pkg.version,
    notes,
    releasedAt: values['released-at'],
    outDir: values.out,
  })
  console.log(`升级包：${result.packagePath}`)
  console.log(`latest 文件：${result.latestPath}`)
}

const main = async () => {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'keygen') return keygen(args)
  if (command === 'pack') return pack(args)
  die('用法：node scripts/update-package.mjs keygen --out <私钥路径> | pack --target <发行版本> --key <私钥路径> [--notes <文件>]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => die(err instanceof Error ? err.message : String(err)))
}
