import { useSyncExternalStore } from 'react'
import { statusText } from './panel-diagnostics'
import { panel } from './panel-events'
import { usePanelMotion } from './panel-motion'
import { motionControls, PanelMotionMeter } from './panel-motion-meter'

type Props = { variant: 'compact' | 'workspace' | 'debug'; debugNotice?: string | null }

const useConfigured = () => useSyncExternalStore(panel.subscribeStatus, panel.hasConfiguredHardware)

/** 只说异常和操作提示。在线是正常状态，不占位置；连接状态看系统设置「控台配置」和底栏图标。 */
function useMotionState(debugNotice?: string | null) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus)
  const { axes, notice } = usePanelMotion()
  const online = status.state === 'online'
  return { axes, online, message: online ? debugNotice || notice : statusText[status.state] }
}

export function PanelMotionDisplay(props: Props) {
  return useConfigured() ? <MotionDisplay {...props} /> : null
}

/** compact 的提示放在「点动控制」标题栏，出现和消失都不推动下面的按钮。 */
export function PanelMotionNotice() {
  return useConfigured() ? <MotionNotice /> : null
}

function MotionNotice() {
  const { message } = useMotionState()
  return message ? <span role="status" title={message}
    className="min-w-0 flex-1 truncate text-body-sm text-warning">{message}</span> : null
}

function MotionDisplay({ variant, debugNotice }: Props) {
  const { axes, online, message } = useMotionState(debugNotice)
  const controls = variant === 'debug' ? motionControls.slice(0, 1) : motionControls
  return <section className="panel-motion" data-variant={variant} aria-label="运动输入" title={message}>
    {variant === 'workspace' && message && <span className="panel-motion-notice">{message}</span>}
    {controls.map((control, index) => {
      const axis = axes[index]
      const label = variant === 'workspace' ? [`V${index + 1}`, axis?.label].filter(Boolean).join(' · ') : axis?.label
      const detail = variant === 'debug' && message ? message : online ? axis?.detail : undefined
      return <PanelMotionMeter key={control} control={control} label={label}
        value={online ? axis?.value : undefined} enabled={online && axis?.enabled}
        running={online && axis?.running} detail={detail} />
    })}
  </section>
}
