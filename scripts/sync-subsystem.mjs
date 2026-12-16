import { cp } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const sourceRoot = fileURLToPath(new URL('..', import.meta.url))
const defaultDestination = '\\\\wsl.localhost\\Ubuntu-24.04\\home\\adminroot\\project\\console'

// 仅排除根目录的工程数据和构建产物。源码中的 project 模块和 agent-shell/dist 必须同步。
const excludedRootDirectories = new Set(['project', 'dist'])

/** 目录名不区分大小写。relese 按输入保留，release 是仓库里的实际目录。 */
const excludedDirectories = new Set([
  '.git',
  '.cursor',
  '.superpowers',
  'aiagent',
  'dist-electron',
  'doc',
  'docs',
  'node_modules',
  'outputs',
  'relese',
  'release',
  'runtime',
])
const excludedFiles = new Set(['yxz.exe'])

export const shouldCopy = (relativePath) => {
  const parts = relativePath.split(/[\\/]/).filter(Boolean)
  for (let index = 0; index < parts.length; index += 1) {
    const name = parts[index].toLowerCase()
    if (index === 0 && excludedRootDirectories.has(name)) return false
    if (excludedDirectories.has(name)) return false
    if (index === parts.length - 1 && excludedFiles.has(name)) return false
  }
  return true
}

export const syncSubsystem = async (destination = defaultDestination) => {
  const from = path.resolve(sourceRoot)
  const to = path.resolve(destination)
  const fromPrefix = from.endsWith(path.sep) ? from : from + path.sep
  if (to === from || to.startsWith(fromPrefix)) {
    throw new Error('目标目录不能是源目录本身或它的子目录')
  }

  let copied = 0
  let skipped = 0
  await cp(from, to, {
    recursive: true,
    force: true,
    filter: (source) => {
      const allowed = shouldCopy(path.relative(from, source))
      if (allowed) copied += 1
      else skipped += 1
      return allowed
    },
  })
  console.log(`已替换 ${copied} 项到 ${to}，跳过 ${skipped} 项`)
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) {
  await syncSubsystem(process.argv[2])
}
