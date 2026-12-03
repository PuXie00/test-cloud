import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { build as buildVite, loadEnv } from 'vite'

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

export function selectScreen(requested, env) {
  if (requested === 'three' || requested === 'single') return requested
  if (requested !== undefined) throw new Error('--screen 只接受 single 或 three')
  if (env.IS_THREE_SCREEN === 'false') return 'three'
  if (env.IS_THREE_SCREEN === 'true' || env.IS_THREE_SCREEN === undefined) return 'single'
  throw new Error('IS_THREE_SCREEN 只接受 true（单屏）或 false（三屏）')
}

export function installerConfig(mode, screen) {
  const edition = screen === 'three' ? 'three-screen' : 'single-screen'
  const prefix = `yzapp-${edition}_` + '${version}'
  const artifactName = prefix + '.${ext}'
  return {
    extends: mode === 'staging' ? 'electron-builder.dev.json' : 'electron-builder.json',
    electronDist: installedElectronDist,
    directories: { output: 'release/${version}/' + edition },
    win: { artifactName },
    mac: { artifactName },
    linux: {
      artifactName: prefix + '_${arch}.${ext}',
      ...(screen === 'three' && { extraResources: [{ from: 'build/linux/three-screen-product', to: 'linux/three-screen-product' }] }),
    },
  }
}

async function main() {
  const { values } = parseArgs({
    options: { mode: { type: 'string', default: 'production' }, screen: { type: 'string' }, linux: { type: 'boolean' } },
  })
  const screen = selectScreen(values.screen, loadEnv(values.mode, projectDir, ['IS_THREE_SCREEN']))
  process.env.IS_THREE_SCREEN = screen === 'three' ? 'false' : 'true'
  console.log(`构建${screen === 'three' ? '三屏' : '单屏'}版 (${values.mode})`)
  await buildVite({ root: projectDir, mode: values.mode })
  const { default: builder } = await import('electron-builder')
  await builder.build({
    projectDir,
    config: installerConfig(values.mode, screen),
    targets: values.linux ? builder.Platform.LINUX.createTarget('deb') : undefined,
  })
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main()
}
