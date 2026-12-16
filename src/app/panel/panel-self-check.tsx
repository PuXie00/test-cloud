import { useEffect, useState } from 'react'
import { Check, Lightbulb, LightbulbOff, RotateCcw, X } from 'lucide-react'
import { lampIndex } from '@shared/panel/mapping'
import type { PanelInput, PanelLamp, PanelStatus, PanelWireSnapshot } from '@shared/panel/types'
import { Button } from '@/app/components/ui/button'
import { cn } from '@/app/components/ui/utils'
import { PanelCheckPill, PanelCheckRow, type PanelCheckState } from './panel-check-row'
import { PanelFaderCheck, PanelMotionCheck, usePanelFaderTest, usePanelMotionTest } from './panel-control-test'
import { panel } from './panel-events'
import { PANEL_TEST_KEYS, PanelKeyCheck, usePanelKeyTest, type PanelKeyTestState } from './panel-key-test'
import { panelLampColor } from './panel-lights'

type Rgb = PanelLamp['rgb']

const colors: { label: string; rgb: Rgb; swatch: string }[] = [
  { label: '全白', rgb: [255, 255, 255], swatch: 'bg-white' },
  { label: '全红', rgb: [255, 0, 0], swatch: 'bg-red-500' },
  { label: '全绿', rgb: [0, 255, 0], swatch: 'bg-green-500' },
  { label: '全蓝', rgb: [0, 0, 255], swatch: 'bg-blue-500' },
  { label: '全灭', rgb: [0, 0, 0], swatch: 'bg-canvas' },
]

// 实体灯跟随自检进度：未测低亮白，按住为按下色，待复测为提示色，通过绿，异常红。
const untestedLamp: Rgb = [80, 80, 80]
const faultLamp: Rgb = [255, 0, 0]
const knobLamps = ['R', 'Y'].map(knob => ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(corner => lampIndex(knob + corner)))

function progressLamps({ held, passed, issues, target }: PanelKeyTestState, motion: readonly boolean[]) {
  const lamps: [number, Rgb][] = []
  for (const key of PANEL_TEST_KEYS) {
    const index = lampIndex(key)
    if (index === undefined) continue
    lamps.push([index, held.has(key) ? panelLampColor('pressed') : key === target ? panelLampColor('warning') :
      issues.has(key) ? faultLamp : passed.has(key) ? panelLampColor('running') : untestedLamp])
  }
  knobLamps.forEach((indices, knob) => {
    for (const index of indices) {
      if (index !== undefined) lamps.push([index, motion[knob + 1] ? panelLampColor('running') : untestedLamp])
    }
  })
  return lamps
}

type Props = {
  status: PanelStatus
  /** 当前会话已验证的实时输入。离线或等待首帧时为空。 */
  input?: NonNullable<PanelWireSnapshot['input']>
  onReset: () => void
}

/** 按键、灯光、推子、摇杆旋钮同时记录，沿实体面板过一遍即可得到结论。 */
export function PanelSelfCheck({ status, input, onReset }: Props) {
  const online = status.state === 'online'
  const keys = usePanelKeyTest(status)
  const faders = usePanelFaderTest(input?.faders)
  const motion = usePanelMotionTest(input)
  const [color, setColor] = useState<string>()
  const [verdict, setVerdict] = useState<'pass' | 'fail'>()
  const rgb = online ? colors.find(item => item.label === color)?.rgb : undefined

  // 整板试色临时接管实体灯，其余时间显示按键进度。
  useEffect(() => {
    if (rgb) panel.testAllLamps(rgb)
    else panel.showTestLamps(progressLamps(keys.test, motion.responded))
  }, [rgb, keys.test, motion.responded])
  // 按下任意实体键即回到按键进度。
  useEffect(() => {
    if (!rgb) return
    const leave = ({ detail }: CustomEvent<PanelInput>) => { if (detail.type === 'keydown') setColor(undefined) }
    panel.addEventListener('diagnosticinput', leave)
    return () => panel.removeEventListener('diagnosticinput', leave)
  }, [rgb])

  const judge = (next: 'pass' | 'fail') => {
    setVerdict(current => current === next ? undefined : next)
    setColor(undefined)
  }
  const lampState: PanelCheckState = verdict ?? 'pending'
  const states = [keys.state, lampState, faders.state, motion.state]
  const passed = states.filter(state => state === 'pass').length
  const failed = states.filter(state => state === 'fail').length

  return <section aria-label="自检" className="grid min-w-0 gap-2 rounded-md bg-muted p-3">
    <header className="flex min-h-9 items-center gap-3 px-1">
      <h3 className="text-body-md font-medium">自检</h3>
      <span role="status" className="flex items-center gap-2 text-body-sm">
        {passed === states.length ? <PanelCheckPill tone="pass">全部通过</PanelCheckPill> : <>
          {failed > 0 && <PanelCheckPill tone="fail">异常 {failed}</PanelCheckPill>}
          <span className="tabular-nums text-muted-foreground">通过 {passed}/{states.length}</span>
        </>}
      </span>
      <Button variant="ghost" size="icon" className="ml-auto" aria-label="重新测试" title="重新测试"
        disabled={!online} onClick={onReset}>
        <RotateCcw aria-hidden />
      </Button>
    </header>
    <ul className="grid min-w-0 gap-1.5">
      <PanelKeyCheck keys={keys} />
      <PanelCheckRow icon={Lightbulb} name="灯光" state={lampState} aside={<div className="flex gap-1">
        <Button variant="ghost" size="icon" aria-label="灯光正常" title="灯光正常" aria-pressed={verdict === 'pass'}
          disabled={!online} onClick={() => judge('pass')}
          className={cn('size-10', verdict === 'pass' && 'bg-show/15 text-show hover:bg-show/20 hover:text-show')}>
          <Check aria-hidden />
        </Button>
        <Button variant="ghost" size="icon" aria-label="灯光异常" title="灯光异常" aria-pressed={verdict === 'fail'}
          disabled={!online} onClick={() => judge('fail')}
          className={cn('size-10', verdict === 'fail' && 'bg-destructive/15 text-destructive hover:bg-destructive/20 hover:text-destructive')}>
          <X aria-hidden />
        </Button>
      </div>}>
        <div role="group" aria-label="整板颜色" className="flex shrink-0 gap-1">
          {colors.map(item => {
            const selected = !!rgb && color === item.label
            return <button key={item.label} type="button" aria-label={item.label} title={item.label} aria-pressed={selected}
              disabled={!online} onClick={() => setColor(selected ? undefined : item.label)}
              className={cn('grid size-10 place-items-center rounded-md outline-none transition-colors hover:bg-muted',
                'focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
                selected && 'bg-primary/15 ring-1 ring-inset ring-primary hover:bg-primary/15')}>
              <span className={cn('grid size-6 place-items-center rounded-sm ring-1 ring-inset ring-border', item.swatch)}>
                {item.label === '全灭' && <LightbulbOff className="size-3.5 text-muted-foreground" aria-hidden />}
              </span>
            </button>
          })}
        </div>
        <span className="flex min-w-0 flex-wrap gap-x-2 text-body-sm text-muted-foreground [&>span]:whitespace-nowrap">
          <span>查不亮、缺色、常亮</span><span>推子无灯</span>
        </span>
      </PanelCheckRow>
      <PanelFaderCheck faders={faders} />
      <PanelMotionCheck motion={motion} />
    </ul>
  </section>
}
