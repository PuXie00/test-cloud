declare const __THREE_SCREEN_BUILD__: boolean
declare const __IGNORE_THREE_SCREEN_DETECTION__: boolean

// 现场配置约定 IS_THREE_SCREEN=false 启用三屏。
export const isThreeScreenBuild = typeof __THREE_SCREEN_BUILD__ !== 'undefined' && __THREE_SCREEN_BUILD__
const defaultIgnoreDetection =
  typeof __IGNORE_THREE_SCREEN_DETECTION__ !== 'undefined' && __IGNORE_THREE_SCREEN_DETECTION__
const detectionOverride = process.env.IGNORE_THREE_SCREEN_DETECTION
export const ignoreThreeScreenDetection =
  detectionOverride === 'true' || (detectionOverride !== 'false' && defaultIgnoreDetection)
