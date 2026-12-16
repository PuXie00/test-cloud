import './panel-motion-display.css'

export const motionControls = ['P', 'R', 'Y'] as const
type Control = typeof motionControls[number]

interface Props {
  control: Control
  value?: number
  enabled?: boolean
  running?: boolean
  label?: string
  detail?: string
}

function Joystick({ value, enabled }: { value: number; enabled: boolean }) {
  const height = Math.abs(value) * 21 / 100
  return <>
    {enabled && <rect x="13" y="1" width="22" height="46" rx="5" stroke="currentColor" fill="none" strokeWidth="2" />}
    <rect x="17" y="3" width="14" height="42" rx="3" fill="var(--border)" />
    <rect x="17" y={value > 0 ? 24 - height : 24} width="14" height={height} rx="1" fill="currentColor" />
    <path d="M13 24H35" stroke="var(--foreground)" strokeWidth="1.5" />
    <path d="M6 9h6M9 6v6M6 39h6" stroke="var(--muted-foreground)" strokeWidth="1.6" />
    <path d="M34 13h4M34 35h4" stroke="var(--muted-foreground)" />
  </>
}

function Dial({ value, enabled }: { value?: number; enabled: boolean }) {
  const reverse = value !== undefined && value < 0
  return <>
    {enabled && <circle cx="24" cy="24" r="23" stroke="currentColor" strokeWidth="1.8" fill="none" />}
    <circle cx="24" cy="24" r="18.8" stroke="var(--border)" strokeWidth="4.5" fill="none" />
    <circle cx="24" cy="24" r="14.6" fill="var(--border)" />
    <circle cx="24" cy="24" r="12.7" fill="var(--card)" />
    {value !== undefined && <g transform={reverse ? 'translate(48 0) scale(-1 1)' : undefined}>
      <circle cx="24" cy="24" r="18.8" pathLength="100" transform="rotate(-90 24 24)"
        stroke="currentColor" strokeWidth="4.5" fill="none" strokeDasharray={Math.abs(value) + ' 100'} />
      <path d="M24 10V14" transform={`rotate(${Math.abs(value) * 3.6} 24 24)`}
        stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      {value !== 0 && <path d="M29 27A6 6 0 1 1 29 21M25 21H30V16" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />}
    </g>}
    <path d="M24 1.5V9" stroke="var(--foreground)" strokeWidth="1.6" />
  </>
}

/** 只读的实体输入幅度。校准复用图形，不接入业务控制。 */
export function PanelMotionMeter({ control, value, enabled = false, running = false, label, detail }: Props) {
  const percent = value !== undefined && Number.isFinite(value)
    ? Math.sign(value) * Math.round(Math.min(100, Math.abs(value)) * 10) / 10 : undefined
  const missing = percent === undefined
  const signed = missing ? '—' : (percent > 0 ? '+' : percent < 0 ? '−' : '') + Math.abs(percent) + '%'
  const state = missing ? '无数据' : running ? '点动中' : enabled ? '使能按住' : '未按使能'
  const name = control + (control === 'P' ? ' 摇杆' : ' 旋钮')
  const direction = percent ? percent > 0 ? '正向 / 上' : '反向 / 下' : undefined
  const description = [label, signed, direction, state, detail].filter(Boolean).join(' · ')
  return <div className="panel-motion-meter" data-control={control} data-held={!missing && enabled}
    data-signal={missing ? 'missing' : running ? 'running' : 'input'}
    role={missing ? 'img' : 'meter'} aria-label={name} aria-valuemin={missing ? undefined : -100}
    aria-valuemax={missing ? undefined : 100} aria-valuenow={percent} aria-valuetext={missing ? undefined : description}
    title={name + ' · ' + description}>
    <span className="panel-motion-code"><b>{control}</b><span>{label}</span></span>
    <svg className="panel-motion-gauge" viewBox="0 0 48 48" aria-hidden="true">
      {control === 'P'
        ? <Joystick value={percent ?? 0} enabled={!missing && enabled} />
        : <Dial value={percent} enabled={!missing && enabled} />}
    </svg>
    <span className="panel-motion-number">{signed}</span>
    <span className="panel-motion-readout">{detail || (missing ? '' : state)}</span>
  </div>
}
