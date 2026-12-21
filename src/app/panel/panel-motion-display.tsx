import { useSyncExternalStore } from 'react'
import { panel } from './panel-events'
import { usePanelMotion } from './panel-motion'
import { motionControls, PanelMotionMeter } from './panel-motion-meter'

type Props = { variant: 'compact' | 'workspace' | 'debug'; debugNotice?: string | null }

export function PanelMotionDisplay(props: Props) {
  const configured = useSyncExternalStore(panel.subscribeStatus, panel.hasConfiguredHardware)
  return configured ? <MotionDisplay {...props} /> : null
}

function MotionDisplay({ variant, debugNotice }: Props) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus)
  const { axes, notice } = usePanelMotion()
  const online = status.state === 'online'
  const message = online ? debugNotice || notice || (variant === 'compact' ? '面板在线' : undefined) : '面板离线'
  const controls = variant === 'debug' ? motionControls.slice(0, 1) : motionControls
  return <section className="panel-motion" data-variant={variant} aria-label="运动输入" title={message}>
    {variant !== 'debug' && message && (
      <span className="panel-motion-notice" data-status={!online ? 'offline' : notice ? 'notice' : 'online'}>
        {message}
      </span>
    )}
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
