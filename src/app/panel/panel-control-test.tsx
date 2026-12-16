import { useCallback, useEffect, useState } from 'react'
import type { PanelInput, PanelWireSnapshot } from '@shared/panel/types'
import { panel } from './panel-events'
import { motionControls, PanelMotionMeter } from './panel-motion-meter'
import { PanelSensitivitySettings } from './panel-sensitivity'

const faderNumbers = Array.from({ length: 12 }, (_, index) => index + 1)
// 0～255 的量程内，排除静止时几个计数的小幅波动。
const movementThreshold = 4

function FaderTest({ positions }: { positions?: number[] }) {
  const [baseline] = useState(() => positions?.slice())
  const [responded, setResponded] = useState(() => new Set<number>())
  const check = useCallback((index: number, value: number) => {
    const start = baseline?.[index]
    if (start !== undefined && Math.abs(value - start) >= movementThreshold) {
      setResponded(previous => previous.has(index) ? previous : new Set(previous).add(index))
    }
  }, [baseline])

  useEffect(() => {
    positions?.forEach((value, index) => check(index, value))
  }, [positions, check])

  // 快速推回原位可能落在两次快照之间，实时事件也参与检测。
  useEffect(() => {
    if (!baseline) return
    const observe = ({ detail }: CustomEvent<PanelInput>) => {
      if (detail.type === 'faderchange') check(Number(detail.control.slice('Fader'.length)) - 1, detail.value)
    }
    panel.addEventListener('diagnosticinput', observe)
    return () => panel.removeEventListener('diagnosticinput', observe)
  }, [baseline, check])

  return <section aria-label="推子测试" className="@container grid min-w-0 gap-2">
    <div className="flex items-center gap-3">
      <h3 className="text-sm font-medium">推子</h3>
      <span className="text-xs text-muted-foreground" aria-live="polite">
        {positions ? `有响应 ${responded.size} / 12` : '暂无数据'}
      </span>
    </div>
    <ul className="grid grid-cols-3 gap-1 @sm:grid-cols-4 @xl:grid-cols-6">
      {faderNumbers.map((number, index) => {
        const active = responded.has(index)
        return <li key={number} className={'flex flex-wrap items-center justify-center gap-x-2 rounded-md py-2 text-xs ' +
          (active ? 'bg-show/10 text-show' : 'bg-muted text-muted-foreground')}>
          <span className="font-mono font-medium tabular-nums">F{number}</span>
          <span>{!positions ? '—' : active ? '有响应' : '待推动'}</span>
        </li>
      })}
    </ul>
  </section>
}

type PanelControlTestProps = { input?: PanelWireSnapshot['input']; online: boolean; sessionKey?: string }

export function PanelControlTest({ input, online, sessionKey }: PanelControlTestProps) {
  const live = online && !input?.cached ? input : undefined
  return <div className="grid min-w-0 gap-4">
    <section aria-label="摇杆与旋钮" className="grid min-w-0 gap-2">
      <h3 className="text-sm font-medium">摇杆与旋钮</h3>
      <div className="panel-motion" data-variant="compact">
        {motionControls.map((control, index) => {
          const enabled = live?.pressed.includes(`V${index + 1}Enable`)
          return <PanelMotionMeter key={control} control={control} enabled={enabled}
            label={index === 0 ? '行程' : enabled ? '幅度' : '转速'} value={live?.motionValues?.[index]} />
        })}
      </div>
      <PanelSensitivitySettings />
    </section>
    <FaderTest key={live ? 'live-' + sessionKey : 'idle'} positions={live?.faders} />
  </div>
}
