import type { PanelLamp } from '@shared/panel/types'

type Rgb = PanelLamp['rgb']

// 所有业务键共用。未分配也保留低亮度的青白底光，纯黑留给清灯和校准。
const colors = {
  unavailable: [30, 40, 44],
  available: [20, 102, 126],
  active: [76, 214, 251],
  pressed: [205, 245, 255],
  running: [74, 222, 128],
  warning: [255, 183, 125],
} satisfies Record<string, Rgb>

export type PanelLampState = keyof typeof colors | 'pending'

export function panelLampColor(state: PanelLampState, now = Date.now()): Rgb {
  if (state !== 'pending') return colors[state]
  // 共同的两秒周期让同时等待的按键同步呼吸，低谷仍可辨认。
  const intensity = 0.7 - 0.3 * Math.cos(now * Math.PI / 1000)
  return colors.active.map(value => Math.round(value * intensity)) as Rgb
}
