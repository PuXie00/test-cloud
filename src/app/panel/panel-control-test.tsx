import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Gamepad2, SlidersHorizontal } from 'lucide-react'
import type { PanelInput, PanelWireSnapshot } from '@shared/panel/types'
import { PanelCheckCells, PanelCheckRow, type PanelCheckState } from './panel-check-row'
import { panel } from './panel-events'
import { motionControls, PanelMotionMeter } from './panel-motion-meter'
import { PanelSensitivitySettings } from './panel-sensitivity'

type WireInput = NonNullable<PanelWireSnapshot['input']>

const faderNumbers = Array.from({ length: 12 }, (_, index) => index + 1)
// 0～255 的量程内，排除静止时几个计数的小幅波动。
const movementThreshold = 4
// 摇杆 ±127，越过中位死区两倍才算推动。旋钮按绝对计数，转过两格即算。
const joystickThreshold = 10
const encoderThreshold = 2
const encoderDistance = (from: number, to: number) => {
  const distance = Math.abs(to - from) % 65536
  return Math.min(distance, 65536 - distance)
}

function useDiagnosticInput(active: boolean, observe: (input: PanelInput) => void) {
  useEffect(() => {
    if (!active) return
    const listener = ({ detail }: CustomEvent<PanelInput>) => observe(detail)
    panel.addEventListener('diagnosticinput', listener)
    return () => panel.removeEventListener('diagnosticinput', listener)
  }, [active, observe])
}

/** 以首个实时快照为基准记录动过的推子。快速推回原位可能落在两次快照之间，实时事件也参与检测。 */
export function usePanelFaderTest(positions?: number[]) {
  const baseline = useRef<number[] | undefined>(undefined)
  const [responded, setResponded] = useState<ReadonlySet<number>>(() => new Set())
  const live = !!positions
  const check = useCallback((index: number, value: number) => {
    const start = baseline.current?.[index]
    if (start !== undefined && Math.abs(value - start) >= movementThreshold) {
      setResponded(previous => previous.has(index) ? previous : new Set(previous).add(index))
    }
  }, [])
  useEffect(() => {
    if (!positions) {
      baseline.current = undefined
      setResponded(previous => previous.size ? new Set() : previous)
    } else if (!baseline.current) baseline.current = positions.slice()
    else positions.forEach((value, index) => check(index, value))
  }, [positions, check])
  useDiagnosticInput(live, useCallback(input => {
    if (input.type === 'faderchange') check(Number(input.control.slice('Fader'.length)) - 1, input.value)
  }, [check]))
  const state: PanelCheckState = responded.size === faderNumbers.length ? 'pass' : 'pending'
  return useMemo(() => ({ responded, live, state }), [responded, live, state])
}

/** P 摇杆越过中位、R/Y 旋钮计数变化即算有响应。基准取首个实时快照。 */
export function usePanelMotionTest(input?: WireInput) {
  const baseline = useRef<{ joystick: number; encoders: number[] } | undefined>(undefined)
  const [responded, setResponded] = useState<readonly boolean[]>(() => [false, false, false])
  const live = !!input
  const mark = useCallback((axis: number) => {
    setResponded(previous => previous[axis] ? previous : previous.map((done, index) => done || index === axis))
  }, [])
  useEffect(() => {
    const start = baseline.current
    if (!input) {
      baseline.current = undefined
      setResponded(previous => previous.some(Boolean) ? [false, false, false] : previous)
    } else if (!start) baseline.current = { joystick: input.joystick[0], encoders: input.encoders.slice() }
    else {
      if (Math.abs(input.joystick[0] - start.joystick) >= joystickThreshold) mark(0)
      input.encoders.forEach((position, index) => {
        if (encoderDistance(start.encoders[index], position) >= encoderThreshold) mark(index + 1)
      })
    }
  }, [input, mark])
  // 摇杆松手即回中，快照之间的推动由实时事件补齐。
  useDiagnosticInput(live, useCallback(change => {
    const start = baseline.current
    if (start && change.type === 'joystickchange' && change.control === 'JoystickX' &&
        Math.abs(change.value - start.joystick) >= joystickThreshold) mark(0)
  }, [mark]))
  const state: PanelCheckState = responded.every(Boolean) ? 'pass' : 'pending'
  return useMemo(() => ({ responded, live, state }), [responded, live, state])
}

const noData = <span className="text-body-sm text-muted-foreground">暂无数据</span>

export function PanelFaderCheck({ faders }: { faders: ReturnType<typeof usePanelFaderTest> }) {
  return <PanelCheckRow icon={SlidersHorizontal} name="推子" state={faders.state} aside={!faders.live && noData}>
    <PanelCheckCells label="推子响应" cells={faderNumbers.map((number, index) => {
      const done = faders.responded.has(index)
      return { id: 'F' + number, text: String(number), done, label: `F${number} ${done ? '有响应' : '待推动'}` }
    })} />
  </PanelCheckRow>
}

const motionNames = ['P 摇杆', 'R 旋钮', 'Y 旋钮']

export function PanelMotionCheck({ motion }: { motion: ReturnType<typeof usePanelMotionTest> }) {
  return <PanelCheckRow icon={Gamepad2} name="摇杆旋钮" state={motion.state} aside={!motion.live && noData}>
    <PanelCheckCells label="摇杆旋钮响应" cells={motionControls.map((control, index) => {
      const done = motion.responded[index]
      return { id: control, text: control, done, label: `${motionNames[index]} ${done ? '有响应' : index ? '待转动' : '待推动'}` }
    })} />
  </PanelCheckRow>
}

/** 摇杆行程、按住的旋钮幅度和松开的旋钮转速，以及本机灵敏度。 */
export function PanelMotionMeters({ input }: { input?: WireInput }) {
  return <section aria-label="摇杆与旋钮" className="grid min-w-0 gap-2 rounded-md bg-muted p-4">
    <h3 className="text-body-md font-medium">摇杆与旋钮</h3>
    <div className="panel-motion" data-variant="calibration">
      {motionControls.map((control, index) => {
        const enabled = input?.pressed.includes(`V${index + 1}Enable`)
        return <PanelMotionMeter key={control} control={control} enabled={enabled}
          label={index === 0 ? '行程' : enabled ? '幅度' : '转速'} value={input?.motionValues?.[index]} />
      })}
    </div>
    <PanelSensitivitySettings />
  </section>
}
