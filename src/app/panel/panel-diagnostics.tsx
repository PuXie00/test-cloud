import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Lightbulb } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/app/components/ui/dialog'
import { lampIndex, LAMP_COUNT } from '@shared/panel/mapping'
import type { PanelInput, PanelStatus } from '@shared/panel/types'
import { panel } from './panel-events'

export const statusText: Record<PanelStatus['state'], string> = {
  disabled: '硬件关闭', offline: '面板离线', authenticating: '板卡校验中', unverified: '板卡未验证', online: '面板在线',
}
const labels: Record<string, string> = {
  Couple:'耦合', Go:'执行', Reset:'复位', Enable:'使能', Focus:'聚焦', Undo:'撤销', Redo:'重做', Copy:'复制', Paste:'粘贴',
  Check:'检测', Save:'保存', Record:'记录', Info:'信息', Backspace:'⌫', Sign:'−/+', Delete:'删除', Decimal:'.', Escape:'返回', Enter:'确定',
  KeyboardLock:'键盘锁', StopAll:'总停止', PrevChapter:'上一章', NextChapter:'下一章', PrevPage:'上一页', NextPage:'下一页',
  Show:'演出', Control:'控制', Build:'搭建', Program:'编程', Select:'选择', Talk:'按住说话', V1Stop:'P 停止',
  V2Home:'R 回零', V2Stop:'R 停止', V3Home:'Y 回零', V3Stop:'Y 停止',
}
const describe = (key: string) => labels[key] ?? key.replace(/^Digit/, '').replace(/^Fader/, 'F')
const inputType: Record<PanelInput['type'], string> = {
  keydown: '按下', keyup: '松开', faderchange: '位置', encoderturn: '增量', joystickchange: '摇杆',
}
const columns = Array.from({ length: 12 }, (_, i) => i + 1)

export function PanelDiagnostics({ status, onClose }: { status: PanelStatus; onClose: () => void }) {
  const [last, setLast] = useState<PanelInput>()
  const [lamp, setLamp] = useState<number | null>(null)
  useEffect(() => {
    panel.setDiagnostic(true)
    const observe = (event: CustomEvent<PanelInput>) => setLast(event.detail)
    panel.addEventListener('diagnosticinput', observe)
    return () => {
      panel.removeEventListener('diagnosticinput', observe)
      panel.setDiagnostic(false)
    }
  }, [])
  useEffect(() => {
    setLast(undefined)
    setLamp(null)
    panel.testLamp(null)
  }, [status.state, status.session])

  const choose = (index: number | null) => {
    setLamp(index)
    panel.testLamp(index)
  }
  const keycap = (key: string, label = describe(key)) => {
    const index = lampIndex(key)
    const active = last?.control === key && (last.type !== 'keyup')
    return <button type="button" key={key} aria-label={label} title={index === undefined ? label + ' · 灯号待核对' : label + ' · 灯 ' + index}
      disabled={index === undefined || status.state !== 'online'}
      onClick={() => choose(index ?? null)}
      className={'min-w-0 truncate rounded-sm px-1 py-1.5 text-xs ' + (active ? 'bg-primary text-primary-foreground' :
        index !== undefined && lamp === index ? 'bg-secondary text-secondary-foreground' : 'bg-accent text-foreground')}>
      {label}
    </button>
  }
  const buttonClass = 'inline-flex h-8 items-center justify-center rounded-sm bg-accent px-2 disabled:opacity-40'
  const numpad = ['Digit1','Digit2','Digit3','Backspace','Digit4','Digit5','Digit6','Sign','Digit7','Digit8','Digit9','Delete','Decimal','Digit0','Escape','Enter']
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
      <DialogHeader>
        <DialogTitle>实体面板诊断</DialogTitle>
        <DialogDescription>{statusText[status.state]} · {status.consoleId || '本机'}　{status.detail}</DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-4 rounded-md bg-muted p-3">
        {keycap('KeyboardLock')}
        <div className="grid min-w-0 gap-1">
          <span className="text-xs text-muted-foreground">最近输入</span>
          <output className="break-words font-mono">{last ? describe(last.control) + '　' + inputType[last.type] + '　' + last.value : '—'}</output>
        </div>
        <div className="flex gap-3">
          <div className="grid grid-cols-1 gap-1">{['Couple','Reset','Enable','Focus'].map(key => keycap(key))}</div>
          <div className="grid grid-cols-2 gap-1"><span className="col-span-2 grid">{keycap('Go')}</span>{['Undo','Redo','Copy','Paste','Check','Save','Record','Info'].map(key => keycap(key))}</div>
          <div className="grid grid-cols-4 gap-1">{numpad.map(key => keycap(key))}</div>
        </div>
      </div>
      <div className="overflow-x-auto rounded-md bg-muted p-3">
        <div className="flex min-w-[660px] items-stretch gap-3">
          <div className="grid content-between gap-1">
            <span title="电气急停" className="m-auto size-6 rounded-full bg-destructive" aria-label="电气急停" />
            {['StopAll','Show','Control','Build','Program','Select'].map(key => keycap(key))}
          </div>
          <div className="grid content-between gap-1">{['PrevChapter','NextChapter','PrevPage','NextPage'].map(key => keycap(key))}</div>
          {[0,4,8].map(start => <div key={start} className="grid flex-1 grid-cols-4 gap-1">
            {['A','C','Fader','B','D'].flatMap(row => columns.slice(start,start+4).map(column =>
              keycap(row + column, row === 'Fader' ? 'F' + column : row + column)))}
          </div>)}
          <div className="grid gap-1">{['Talk','V1Stop','V2Home','V2Stop','V3Home','V3Stop'].map(key => keycap(key))}</div>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Lightbulb className="size-4 text-muted-foreground" aria-hidden /><span className="text-sm">试灯</span>
        <button className={buttonClass} aria-label="上一个灯位" disabled={status.state !== 'online' || lamp === 0} onClick={() => choose(Math.max(0,(lamp ?? 1)-1))}><ChevronLeft className="size-4" /></button>
        <output className="w-16 text-center font-mono">{lamp === null ? '—' : lamp + ' / 115'}</output>
        <button className={buttonClass} aria-label="下一个灯位" disabled={status.state !== 'online' || lamp === LAMP_COUNT-1} onClick={() => choose(Math.min(LAMP_COUNT-1,(lamp ?? -1)+1))}><ChevronRight className="size-4" /></button>
        <button className={buttonClass} disabled={lamp === null} onClick={() => choose(null)}>熄灭</button>
        <span className="ml-auto text-sm text-muted-foreground">诊断期间面板按键仅供核对</span>
      </div>
    </DialogContent>
  </Dialog>
}
