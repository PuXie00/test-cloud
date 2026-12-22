export type SystemKeyboardMode = 'text' | 'password' | 'hidden'

/** Onboard 启动和每次弹出都使用同一尺寸，按当前屏幕可用空间缩小。 */
export const SYSTEM_KEYBOARD_SIZE = { width: 960, height: 310 } as const

/** 相对当前窗口高度的位置。键盘进程不需要知道输入框的值。 */
export type KeyboardAnchor = {
  top: number
  bottom: number
  stopTop?: number
  stopBottom?: number
}
