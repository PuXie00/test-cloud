export type SystemKeyboardMode = 'text' | 'password' | 'hidden'

/** 相对当前窗口高度的位置。键盘进程不需要知道输入框的值。 */
export type KeyboardAnchor = {
  top: number
  bottom: number
  stopTop?: number
  stopBottom?: number
}
