import { RELEASE_TARGETS, type ReleaseTarget } from '../../shared/release-targets.mjs'

declare const __RELEASE_TARGET__: ReleaseTarget | null
declare const __THREE_SCREEN_BUILD__: boolean
declare const __IGNORE_THREE_SCREEN_DETECTION__: boolean

// 正式和测试安装包由编译目标决定。只有开发预览允许在一块屏上模拟三屏。
const builtTarget = typeof __RELEASE_TARGET__ !== 'undefined' ? __RELEASE_TARGET__ : null
export const builtEdition = builtTarget ? RELEASE_TARGETS[builtTarget] : undefined
export const isThreeScreenBuild = builtEdition?.threeScreen ??
  (typeof __THREE_SCREEN_BUILD__ !== 'undefined' && __THREE_SCREEN_BUILD__)
const previewHardware = process.env.IS_HARDWARE ?? (typeof __YZ_ENV__ !== 'undefined' ? __YZ_ENV__.IS_HARDWARE : undefined)
export const releaseTarget: ReleaseTarget = builtTarget ?? (isThreeScreenBuild ? 'linux-three' :
  previewHardware === 'true' ? 'linux-single' : 'win-pc')
const defaultIgnoreDetection =
  typeof __IGNORE_THREE_SCREEN_DETECTION__ !== 'undefined' && __IGNORE_THREE_SCREEN_DETECTION__
const detectionOverride = process.env.IGNORE_THREE_SCREEN_DETECTION
export const ignoreThreeScreenDetection =
  !builtEdition && (detectionOverride === 'true' || (detectionOverride !== 'false' && defaultIgnoreDetection))
