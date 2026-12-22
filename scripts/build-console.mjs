import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { build as buildVite } from 'vite'
import { installerFileName, isReleaseTarget, RELEASE_TARGETS } from '../shared/release-targets.mjs'
import {
  checkPackagedFiles, checkRuntime, createPortableArchive, inspectInstaller, preparePortableExecutables, writePortableMetadata,
} from './release-audit.mjs'

const projectDir = fileURLToPath(new URL('../', import.meta.url))
const runFile = promisify(execFile)

// electron-builder can reuse the Electron installed for development when it matches the requested target.
async function installedElectronDist({ platformName, arch, version }) {
  if (platformName !== process.platform || arch !== process.arch) return null
  const packageDir = path.join(projectDir, 'node_modules/electron')
  const dist = path.join(packageDir, 'dist')
  try {
    const relativeExecutable = (await readFile(path.join(packageDir, 'path.txt'), 'utf8')).trim()
    const { stdout } = await runFile(path.join(dist, relativeExecutable), [
      '-p', '[process.platform, process.arch, process.versions.electron].join("/")',
    ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 10000 })
    return stdout.trim() === [platformName, arch, version].join('/') ? dist : null
  } catch {
    return null
  }
}

export function selectTarget(requested, platform = process.platform) {
  const target = requested ?? (platform === 'win32' ? 'win-pc' : undefined)
  if (!isReleaseTarget(target)) throw new Error('--target 请选择 win-pc、linux-single 或 linux-three')
  if (RELEASE_TARGETS[target].platform !== platform) {
    throw new Error(`${target} 需要在 ${RELEASE_TARGETS[target].platform} 编译机上构建`)
  }
  return target
}

export function installerConfig(mode, target, arch = process.arch, assets = '.') {
  if (!['production', 'staging'].includes(mode)) throw new Error('--mode 只接受 production 或 staging')
  const artifactName = installerFileName(target, '${version}', arch)
  const { platform } = RELEASE_TARGETS[target]
  const program = platform === 'win32' ? 'YXZ.exe' : 'YXZ'
  const specific = { artifactName, extraFiles: [{ from: path.posix.join(assets, program), to: program }] }
  if (platform === 'linux') {
    // 让两种 CPU 的目录都叫 linux-unpacked；正式版本和机型由上级目录隔开。
    specific.defaultArch = arch
    specific.extraResources = [{ from: 'build/linux/' + target, to: 'linux/release-target' }]
  }
  // electron-builder 会合并并追加数组。基础配置只保留共享文件，平台运行程序仅在这里添加一次。
  return {
    extends: mode === 'staging' ? 'electron-builder.dev.json' : 'electron-builder.json',
    electronDist: installedElectronDist,
    directories: { output: (mode === 'staging' ? 'release/staging/' : 'release/') + '${version}/' + target },
    extraMetadata: { releaseTarget: target },
    extraFiles: [{
      from: path.posix.join(assets, 'Runtime'),
      to: 'Runtime',
      filter: [
        '**/*', '!AuthConfig.ini', '!AuthConfig.init', '!**/AuthConfig.{ini,init}',
        '!config/project.json', '!**/Project/**', '!**/logs/**', '!**/__pycache__/**',
        '!**/*.{log,tmp,db,db-shm,db-wal}', '!YXZ_call.json', '!YXZ.json',
      ],
    }],
    [platform === 'win32' ? 'win' : 'linux']: specific,
    afterPack: async ({ appOutDir, packager }) => {
      if (platform === 'linux') {
        await preparePortableExecutables(appOutDir)
        await writePortableMetadata(appOutDir, packager.appInfo.version)
      }
      await checkPackagedFiles(appOutDir, target, arch, packager.appInfo.version)
    },
  }
}

async function main() {
  const { values } = parseArgs({
    options: { mode: { type: 'string', default: 'production' }, target: { type: 'string' } },
  })
  const target = selectTarget(values.target)
  const { label, product, platform } = RELEASE_TARGETS[target]
  const { arch } = process
  const { mode } = values
  const { version } = JSON.parse(await readFile(path.join(projectDir, 'package.json'), 'utf8'))
  const resourceDir = `build-resources/${platform === 'win32' ? 'windows' : 'linux'}-${arch}`
  // 兼容单平台编译机原来的 Runtime/ 和 YXZ；独立目录存在时，必须整套使用，不混搭。
  const assets = existsSync(path.join(projectDir, resourceDir)) ? resourceDir : '.'
  const config = installerConfig(mode, target, arch, assets)
  const out = path.join(projectDir, config.directories.output.replace('${version}', version))
  const record = path.join(out, 'build-info.json')
  console.log(`构建${label} v${version} (${mode}, ${arch})，运行资源 ${assets}`)
  await rm(record, { force: true })
  await checkRuntime(path.join(projectDir, assets), target, arch)
  process.env.YZAPP_RELEASE_TARGET = target
  await buildVite({ root: projectDir, mode })
  const { default: builder } = await import('electron-builder')
  const targets = platform === 'win32'
    ? builder.Platform.WINDOWS.createTarget('nsis', builder.Arch[arch])
    : builder.Platform.LINUX.createTarget('dir', builder.Arch[arch])
  const results = await builder.build({ projectDir, config, targets, publish: 'never' })
  const file = path.join(out, installerFileName(target, version, arch))
  if (platform === 'linux') {
    const folder = path.join(out, 'linux-unpacked')
    await createPortableArchive(folder, file)
    console.log(`免安装程序目录：${folder}`)
  } else if (!results.some(result => path.resolve(result) === file)) {
    throw new Error(`未生成预期的安装包 ${file}`)
  }
  const installer = await inspectInstaller(file, target, arch, version)
  const info = { format: 1, target, platform, product, arch, version, mode, installer }
  await writeFile(record, JSON.stringify(info, null, 2) + '\n')
  console.log(`发行文件已校验：${file}\n签发记录：${record}`)
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main()
}
