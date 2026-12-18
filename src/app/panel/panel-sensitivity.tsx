import { useEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import {
  DEFAULT_PANEL_SENSITIVITY, PANEL_SENSITIVITY_MAX, PANEL_SENSITIVITY_MIN,
  PANEL_SENSITIVITY_STEP, type PanelSensitivity,
} from '@shared/panel/sensitivity'
import { Slider } from '@/app/components/ui/slider'

const axes = ['p', 'r', 'y'] as const
const resetHint = '恢复至 ' + axes.map(axis => `${axis.toUpperCase()} ${DEFAULT_PANEL_SENSITIVITY[axis]}%`).join('、')
// 与下方滑块的 size-5 一致。Radix 让滑块两端各收进半个滑块，刻度按同样的偏移才能对准滑块中心。
const THUMB_PX = 20
function defaultMarkLeft(value: number) {
  const percent = (value - PANEL_SENSITIVITY_MIN) / (PANEL_SENSITIVITY_MAX - PANEL_SENSITIVITY_MIN) * 100
  return `calc(${percent}% + ${THUMB_PX / 2 * (1 - percent / 50)}px)`
}

export function PanelSensitivitySettings() {
  const [values, setValues] = useState<PanelSensitivity>()
  const [error, setError] = useState('')
  const saved = useRef<PanelSensitivity | undefined>(undefined)
  const pending = useRef<PanelSensitivity | undefined>(undefined)
  const saving = useRef(false)

  useEffect(() => {
    const api = window.panelApi
    if (!api?.getSensitivity || !api.setSensitivity) return
    let active = true
    api.getSensitivity().then(data => {
      if (!active) return
      saved.current = data
      setValues(data)
    }).catch(() => {
      if (active) setError('读取本机灵敏度失败')
    })
    return () => { active = false }
  }, [])

  // 拖动只更新读数。提交时串行保存，前一次写入期间只保留最新一组值。
  async function save(next: PanelSensitivity) {
    setValues(next)
    setError('')
    pending.current = next
    if (saving.current) return
    saving.current = true
    while (pending.current) {
      const writing = pending.current
      pending.current = undefined
      const ok = await window.panelApi?.setSensitivity?.(writing).catch(() => false)
      if (ok) saved.current = writing
      else if (!pending.current) {
        setValues(saved.current)
        setError('保存失败，已恢复上次设置')
      }
    }
    saving.current = false
  }

  if (!values) return error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null
  return <div role="group" aria-label="本机运动灵敏度" className="mt-1 grid min-w-0 gap-1 text-xs">
    <div className="flex flex-wrap items-center gap-x-2">
      <span className="font-medium">灵敏度</span>
      <span className="text-muted-foreground">仅本机</span>
      {error && <span role="alert" className="text-destructive">{error}</span>}
      <button type="button" aria-label="恢复默认灵敏度" title={resetHint}
        className="ml-auto inline-flex h-9 items-center gap-1 rounded-sm bg-accent px-2"
        onClick={() => save(DEFAULT_PANEL_SENSITIVITY)}>
        <RotateCcw className="size-3.5" aria-hidden />恢复默认
      </button>
    </div>
    <div className="grid grid-cols-3 gap-1">
      {axes.map(axis => <div key={axis} className="min-w-0 rounded-md bg-card px-3 pt-2">
        <div className="flex items-center justify-between">
          <span className="font-medium">{axis.toUpperCase()}</span>
          <span className="font-mono text-primary tabular-nums">{values[axis]}%</span>
        </div>
        <div className="relative">
          <Slider aria-label={axis.toUpperCase() + ' 灵敏度'} aria-valuetext={values[axis] + '%'}
            className="h-10 cursor-pointer [&_[data-slot=slider-track]]:h-2 [&_[data-slot=slider-thumb]]:size-5"
            min={PANEL_SENSITIVITY_MIN} max={PANEL_SENSITIVITY_MAX} step={PANEL_SENSITIVITY_STEP}
            value={[values[axis]]}
            onValueChange={([value]) => setValues({ ...values, [axis]: value })}
            onValueCommit={([value]) => save({ ...values, [axis]: value })} />
          {/* 三根轴默认值不同，拖动时能看到默认位置。 */}
          <span aria-hidden data-slot="slider-default-mark" data-value={DEFAULT_PANEL_SENSITIVITY[axis]}
            className="pointer-events-none absolute bottom-1 h-1.5 w-0.5 -translate-x-1/2 rounded-full bg-muted-foreground"
            style={{ left: defaultMarkLeft(DEFAULT_PANEL_SENSITIVITY[axis]) }} />
        </div>
      </div>)}
    </div>
  </div>
}
