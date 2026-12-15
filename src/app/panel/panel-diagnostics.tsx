import { useLayoutEffect, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Delete, Lightbulb, Power, Trash2, Usb } from 'lucide-react'
import { lampIndex, LAMP_COUNT, PANEL_LAMP_INDICES } from '@shared/panel/mapping'
import type { PanelInput, PanelLamp, PanelStatus } from '@shared/panel/types'
import { panel } from './panel-events'
import { motionControls, PanelMotionMeter } from './panel-motion-meter'
import { PanelProtocolDiagnostics, usePanelDiagnostics } from './panel-protocol-diagnostics'

export const statusText: Record<PanelStatus['state'], string> = {
  disabled: '硬件关闭', offline: '面板离线', authenticating: '板卡校验中', unverified: '板卡未验证', online: '面板在线',
}
const labels: Record<string, string> = {
  Couple:'耦合', Go:'执行', Reset:'复位', Enable:'使能', Focus:'聚焦', Undo:'撤销', Redo:'重做', Copy:'复制', Paste:'粘贴',
  Check:'检测', Save:'保存', Record:'记录', Info:'信息', Backspace:'退格', Sign:'−/+', Delete:'删除', Decimal:'.', Escape:'返回', Enter:'确定',
  KeyboardLock:'键盘锁', StopAll:'总停止', PrevChapter:'上一章', NextChapter:'下一章', PrevPage:'上一页', NextPage:'下一页',
  Show:'演出', Control:'控制', Build:'搭建', Program:'编程', Select:'选择', Talk:'按住说话', V1Stop:'P 停止',
  V1Enable:'P 使能', V2Enable:'R 使能', V3Enable:'Y 使能',
  V2Home:'R 回零', V2Stop:'R 停止', V3Home:'Y 回零', V3Stop:'Y 停止',
  JoystickX:'摇杆 X', JoystickY:'摇杆 Y', JoystickTwist:'摇杆 Z', Encoder1:'旋钮 R', Encoder2:'旋钮 Y',
  'Key.43':'回原', 'Key.53':'走平', 'Key.56':'就近',
}
const describe = (key: string) => labels[key] ?? key.replace(/^Digit/, '').replace(/^Fader/, 'F')
const captions: Partial<Record<string, ReactNode>> = {
  Backspace: <Delete className="mx-auto size-4" aria-hidden />,
  Delete: <Trash2 className="mx-auto size-4" aria-hidden />,
  V1Stop: '停止', V2Home: '回零', V2Stop: '停止', V3Home: '回零', V3Stop: '停止',
}
const inputType: Record<PanelInput['type'], string> = {
  keydown: '按下', keyup: '松开', faderchange: '位置', encoderturn: '增量', joystickchange: '摇杆',
}
const channelRows = [
  { prefix: 'A', row: 'row-start-2' }, { prefix: 'C', row: 'row-start-3' },
  { prefix: 'Fader', row: 'row-start-5 items-center' },
  { prefix: 'B', row: 'row-start-6' }, { prefix: 'D', row: 'row-start-7' },
]

type PanelDiagnosticsProps = { status: PanelStatus; allowMaintenance?: boolean }

export function PanelDiagnostics({ status, allowMaintenance }: PanelDiagnosticsProps) {
  if (status.state === 'disabled') return null
  return <ActivePanelDiagnostics status={status} allowMaintenance={allowMaintenance} />
}

function ActivePanelDiagnostics({ status, allowMaintenance = false }: PanelDiagnosticsProps) {
  const [last, setLast] = useState<PanelInput>()
  const [lamp, setLamp] = useState<number | null>(null)
  const [color, setColor] = useState('#ff0000')
  const rgb: PanelLamp['rgb'] = [parseInt(color.slice(1,3),16), parseInt(color.slice(3,5),16), parseInt(color.slice(5,7),16)]
  useLayoutEffect(() => {
    panel.setDiagnostic(true)
    const observe = (event: CustomEvent<PanelInput>) => setLast(event.detail)
    panel.addEventListener('diagnosticinput', observe)
    return () => {
      panel.removeEventListener('diagnosticinput', observe)
      panel.setDiagnostic(false)
    }
  }, [])
  useLayoutEffect(() => {
    setLast(undefined)
    setLamp(null)
  }, [status.state, status.session, status.consoleId])
  const data = usePanelDiagnostics(status)
  const input = data?.input
  const motion = status.state === 'online' && !input?.cached ? input?.motionValues : undefined
  const lampPosition = lamp === null ? -1 : PANEL_LAMP_INDICES.indexOf(lamp)
  const previousLamp = PANEL_LAMP_INDICES[lamp === null ? 0 : lampPosition - 1]
  const nextLamp = PANEL_LAMP_INDICES[lampPosition + 1]
  const choose = (index: number | null) => {
    setLamp(index)
    panel.testLamp(index, rgb)
  }
  const keycap = (key: string, label = describe(key), caption: ReactNode = captions[key] ?? label) => {
    const index = lampIndex(key)
    const active = input && !input.cached ? input.pressed.includes(key) :
      last?.control === key ? last.type !== 'keyup' : key === 'KeyboardLock' && status.keyLocked
    return <button type="button" key={key} aria-label={label} title={index === undefined ? label : label + ' · 灯 ' + index}
      disabled={index === undefined || status.state !== 'online'}
      onClick={() => choose(index ?? null)}
      className={'min-w-0 truncate rounded-sm px-1 py-1.5 text-xs ' + (active ? 'bg-primary text-primary-foreground' :
        index !== undefined && lamp === index ? 'bg-secondary text-secondary-foreground' : 'bg-accent text-foreground')}>
      {caption}
    </button>
  }
  const dial = (label: 'R' | 'Y') => (
    <div role="group" aria-label={label + ' 旋钮灯'} className="relative grid size-12 grid-cols-2 gap-px overflow-hidden rounded-full bg-input-background">
      {keycap(label + 'TopLeft', label + ' 左上', '')}
      {keycap(label + 'TopRight', label + ' 右上', '')}
      {keycap(label + 'BottomLeft', label + ' 左下', '')}
      {keycap(label + 'BottomRight', label + ' 右下', '')}
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 m-auto grid size-5 place-items-center rounded-full bg-input-background text-xs">{label}</span>
    </div>
  )
  const buttonClass = 'inline-flex h-8 items-center justify-center rounded-sm bg-accent px-2 disabled:opacity-40'
  const numpad = ['Digit1','Digit2','Digit3','Backspace','Digit4','Digit5','Digit6','Sign','Digit7','Digit8','Digit9','Delete','Decimal','Digit0','Escape','Enter']
  return <section aria-label="控台校准" className="grid min-w-0 gap-3">
      <header className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-heading-md font-semibold">控台校准</h2>
        <span className="font-mono text-sm">{status.consoleId || '本机'}</span>
        <span role="status" className={'text-sm ' + (status.state === 'online' ? 'text-show' : 'text-warning')}>{statusText[status.state]}</span>
        {status.detail && <span className="text-xs text-muted-foreground">{status.detail}</span>}
        <span className="ml-auto text-body-sm text-muted-foreground">校准期间，面板按键仅供测试（含「总停止」）</span>
      </header>
      <div className="grid grid-cols-[auto_minmax(4rem,1fr)_minmax(9rem,12rem)] items-center gap-3 rounded-md bg-muted p-3">
        <div className="grid justify-items-center gap-4">
          <span role="img" title="电源" aria-label="电源"><Power className="size-4" aria-hidden /></span>
          {keycap('KeyboardLock')}
          <span role="img" title="USB" aria-label="USB"><Usb className="size-4" aria-hidden /></span>
        </div>
        <div className="grid min-w-0 gap-1">
          <span className="text-xs text-muted-foreground">最近输入</span>
          <output className="break-words font-mono">{last ? describe(last.control) + '　' + inputType[last.type] + '　' + last.value : '—'}</output>
          {input && !input.cached && input.pressed.length > 0 && <output>按住　{input.pressed.map(describe).join('、')}</output>}
          <div role="group" aria-label="运动输入校准" className="panel-motion mt-2" data-variant="compact">
            {motionControls.map((control, index) => <PanelMotionMeter key={control} control={control}
              label={index === 0 ? '行程' : '转速'} value={motion?.[index]}
              enabled={input?.pressed.includes(`V${index + 1}Enable`)} />)}
          </div>
        </div>
        <div className="grid gap-4">
          <div role="group" aria-label="功能键区" className="grid grid-cols-[1fr_1.5fr] gap-3">
            <div className="grid content-between gap-1">{['Couple','Reset','Enable','Focus'].map(key => keycap(key))}</div>
            <div className="grid grid-cols-2 gap-1"><span className="col-span-2 grid">{keycap('Go')}</span>{['Undo','Redo','Copy','Paste','Check','Save','Record','Info'].map(key => keycap(key))}</div>
          </div>
          <div role="group" aria-label="数字键区" className="grid grid-cols-4 gap-1">{numpad.map(key => keycap(key))}</div>
        </div>
      </div>
      <div className="min-w-0 overflow-x-auto rounded-md bg-muted p-3">
        <div className="grid min-w-[46rem] grid-cols-[4rem_3.5rem_repeat(3,minmax(0,1fr))_7.5rem] grid-rows-[1.75rem_1.75rem_1.75rem_1.75rem_7.75rem_1.75rem_1.75rem] gap-x-2 gap-y-1">
          <div className="col-start-1 row-span-full grid grid-rows-subgrid">
            <span role="img" title="电气急停" aria-label="电气急停" className="m-auto size-6 rounded-full bg-destructive" />
            <div className="row-start-4 grid">{keycap('StopAll')}</div>
            <div role="group" aria-label="模式键区" className="row-start-5 grid gap-1">
              {['Show','Control','Build','Program'].map(key => keycap(key))}
            </div>
            <div className="row-start-7 grid">{keycap('Select')}</div>
          </div>
          <div className="col-start-2 row-span-full grid grid-rows-subgrid">
            <div className="row-start-2 grid">{keycap('PrevChapter')}</div>
            <div className="row-start-3 grid">{keycap('NextChapter')}</div>
            <div className="row-start-6 grid">{keycap('PrevPage')}</div>
            <div className="row-start-7 grid">{keycap('NextPage')}</div>
          </div>
          {[1,5,9].map(first => <div key={first} role="group" aria-label={`通道 ${first} 至 ${first+3}`} className="row-span-full grid grid-rows-subgrid">
            {channelRows.map(({ prefix, row }) => <div key={prefix} className={'grid grid-cols-4 gap-1 ' + row}>
              {[first, first+1, first+2, first+3].map(column => {
                if (prefix !== 'Fader') return keycap(prefix + column)
                const value = input && !input.cached ? input.faders[column - 1] : undefined
                return <div key={column} role="group" aria-label={`推子 F${column} 位置`} className="min-w-0 text-center text-xs">
                  <span aria-hidden="true" className="relative mx-auto my-1 block h-14 w-1 rounded-full bg-input-background">
                    {value !== undefined && <span className="absolute left-1/2 h-2 w-5 -translate-x-1/2 translate-y-1/2 rounded-sm bg-foreground"
                      style={{ bottom: `${value / 255 * 100}%` }} />}
                  </span>
                  F{column}<small className="block font-mono tabular-nums">{value ?? '—'}</small>
                </div>
              })}
            </div>)}
          </div>)}
          <div className="col-start-6 row-span-full grid grid-rows-subgrid">
            <div className="row-start-1 grid">{keycap('Talk')}</div>
            <div className="row-start-3 flex items-center justify-between">
              {keycap('V1Stop')}
              <span role="img" aria-label="P 摇杆" className="grid size-9 place-items-center rounded-sm bg-input-background text-xs">P</span>
            </div>
            <div className="row-start-5 flex items-center justify-between">
              {dial('R')}
              <div className="grid gap-1">{keycap('V2Home')}{keycap('V2Stop')}</div>
            </div>
            <div className="row-span-2 row-start-6 flex items-center justify-between">
              {dial('Y')}
              <div className="grid gap-1">{keycap('V3Home')}{keycap('V3Stop')}</div>
            </div>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Lightbulb className="size-4 text-muted-foreground" aria-hidden /><span className="text-sm">试灯</span>
        <button className={buttonClass} aria-label="上一个灯位" disabled={status.state !== 'online' || previousLamp === undefined} onClick={() => choose(previousLamp)}><ChevronLeft className="size-4" /></button>
        <output className="w-16 text-center font-mono">{lamp === null ? '—' : `${lamp} / ${LAMP_COUNT - 1}`}</output>
        <button className={buttonClass} aria-label="下一个灯位" disabled={status.state !== 'online' || nextLamp === undefined} onClick={() => choose(nextLamp)}><ChevronRight className="size-4" /></button>
        <input type="color" aria-label="试灯颜色" title="试灯颜色" disabled={status.state !== 'online'} className="h-8 w-9 rounded-sm bg-accent"
          value={color} onChange={event => setColor(event.target.value)} />
        <button className={buttonClass} disabled={status.state !== 'online' || lamp === null} onClick={() => choose(lamp)}>点亮此灯</button>
        <button className={buttonClass} disabled={status.state !== 'online' || lamp === null} onClick={() => { if (lamp !== null) panel.testLamp(lamp, [0,0,0]) }}>熄灭此灯</button>
        <button className={buttonClass} disabled={status.state !== 'online'} onClick={() => panel.testAllLamps(rgb)}>全部点亮</button>
        <button className={buttonClass} disabled={status.state !== 'online'} onClick={() => choose(null)}>全部熄灭</button>
      </div>
      <PanelProtocolDiagnostics key={status.session} data={data} online={status.state === 'online'} allowMaintenance={allowMaintenance} />
  </section>
}
