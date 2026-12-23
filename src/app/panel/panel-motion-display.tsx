import { useEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { statusText } from './panel-diagnostics'
import { panel } from './panel-events'
import { usePanelMotion, usePanelMotionMessages } from './panel-motion'
import { motionControls, PanelMotionMeter } from './panel-motion-meter'

type Props = { variant: 'compact' | 'workspace' | 'debug'; debugNotice?: string | null }

const useConfigured = () => useSyncExternalStore(panel.subscribeStatus, panel.hasConfiguredHardware)

/** 只说操作提示和板卡未验证。在线、离线、校验中都不写字，离线时三路表显示「—」；连接状态看系统设置「控台配置」和底栏图标。 */
function useMotionState(debugNotice?: string | null) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus)
  const { axes, notice } = usePanelMotion()
  const online = status.state === 'online'
  const reconnecting = status.state === 'offline' || status.state === 'authenticating'
  return { axes, online, message: online ? debugNotice || notice : reconnecting ? undefined : statusText[status.state] }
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

const WARNING_LINGER_MS = 3000

/**
 * 手动控制没显示时用弹出提示代替它的标题栏：按下使能，在设备动之前报出是哪一台、最快多少，松开收起；
 * 推了、转了不起作用，说明原因。
 */
export function PanelMotionToast() {
  const { prompt, warning } = usePanelMotionMessages()
  const shown = useRef<{ id: string | number; until: number } | undefined>(undefined)

  useEffect(() => {
    if (!warning) return
    // 拧旋钮时原因会逐帧出现又消失，还没收起就接着用同一条。
    const id = toast.warning(warning, {
      id: shown.current && Date.now() < shown.current.until ? shown.current.id : undefined, duration: Infinity,
    })
    return () => {
      toast.warning(warning, { id, duration: WARNING_LINGER_MS })
      shown.current = { id, until: Date.now() + WARNING_LINGER_MS - 500 }
    }
  }, [warning])

  useEffect(() => {
    if (!prompt || warning) return
    if (shown.current) toast.dismiss(shown.current.id)
    shown.current = undefined
    // 每次按下都用新的一条：连续点按时，收起动画没放完的那条不能再用，会跟着一起消失。
    const id = toast.info(prompt, { duration: Infinity })
    return () => { toast.dismiss(id) }
  }, [prompt, warning])

  return null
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
