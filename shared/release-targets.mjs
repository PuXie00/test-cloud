// 编译、签发及应用内更新使用同一份发行配置。
export const RELEASE_TARGETS = {
  'win-pc': { label: '电脑版', platform: 'win32', product: 'yzapp', threeScreen: false, hardware: false },
  'linux-single': { label: '单屏控台版', platform: 'linux', product: 'yzapp', threeScreen: false, hardware: true },
  'linux-three': { label: '三屏控台版', platform: 'linux', product: 'yzapp-three-screen', threeScreen: true, hardware: true },
}

export const isReleaseTarget = value => typeof value === 'string' && Object.hasOwn(RELEASE_TARGETS, value)

export function latestIndexName(target, arch) {
  const { platform, threeScreen } = RELEASE_TARGETS[target]
  return `latest-${platform}-${arch}${threeScreen ? '-three-screen' : ''}.json`
}

export function installerFileName(target, version, arch) {
  if (!isReleaseTarget(target)) throw new Error(`未知发行版本：${target}`)
  const win = RELEASE_TARGETS[target].platform === 'win32'
  if (arch !== 'x64' && (win || arch !== 'arm64')) throw new Error(`${target} 不支持架构 ${arch}`)
  const suffix = win ? 'x64.exe' : `${arch}.tar.gz`
  return `yzapp-${target}_${version}_${suffix}`
}
