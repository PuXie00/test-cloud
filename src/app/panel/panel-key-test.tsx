import { memo, useLayoutEffect, useState } from 'react'
import { Check, ChevronDown, Keyboard, RotateCcw } from 'lucide-react'
import type { PanelInput, PanelStatus } from '@shared/panel/types'
import { Button } from '@/app/components/ui/button'
import { cn } from '@/app/components/ui/utils'
import { panel } from './panel-events'

// 按实体键帽列出可测试的开关。预留输入、脚踏和电气急停不计入面板按键。
const labels: Record<string, string> = {
  Couple: '耦合', Go: '执行', Reset: '复位', Enable: '使能', Focus: '聚焦', Undo: '撤销', Redo: '重做',
  Copy: '复制', Paste: '粘贴', Check: '检测', Save: '保存', Record: '记录', Info: '信息',
  Backspace: '退格', Sign: '−/+', Delete: '删除', Decimal: '.', Escape: '返回', Enter: '确定',
  KeyboardLock: '键盘锁', StopAll: '总停止', PrevChapter: '上一章', NextChapter: '下一章',
  PrevPage: '上一页', NextPage: '下一页', Show: '演出', Control: '控制', Build: '搭建',
  Program: '编程', Select: '选择', Talk: '按住说话', V1Enable: 'P 使能', V1Stop: 'P 停止',
  V2Enable: 'R 使能', V2Home: 'R 回零', V2Stop: 'R 停止', V3Enable: 'Y 使能', V3Home: 'Y 回零', V3Stop: 'Y 停止',
}
const groups = [
  { name: '功能键', keys: ['Couple','Go','Reset','Enable','Focus','Undo','Redo','Copy','Paste','Check','Save','Record','Info'] },
  { name: '数字键', keys: [...Array.from({ length: 10 }, (_, i) => 'Digit' + i), 'Decimal','Sign','Backspace','Delete','Escape','Enter'] },
  { name: '操作键', keys: ['KeyboardLock','StopAll','Show','Control','Build','Program','Select','PrevChapter','NextChapter','PrevPage','NextPage','Talk'] },
  { name: '运动键', keys: ['V1Enable','V1Stop','V2Enable','V2Home','V2Stop','V3Enable','V3Home','V3Stop'] },
  ...['A','C','B','D'].map(row => ({ name: '通道 ' + row, keys: Array.from({ length: 12 }, (_, i) => row + (i + 1)) })),
]
const keySet = new Set(groups.flatMap(group => group.keys))
const label = (key: string) => labels[key] ?? key.replace(/^Digit/, '')

type KeyTest = {
  held: Set<string>
  passed: Set<string>
  issues: Map<string, string>
  target?: string
  last?: string
}
const empty = (): KeyTest => ({ held: new Set(), passed: new Set(), issues: new Map() })

function record(state: KeyTest, input: PanelInput): KeyTest {
  const { control, type } = input
  const { held, target } = state
  if (type === 'keydown') {
    if (held.has(control)) return state
    return { ...state, held: new Set(held).add(control), last: control }
  }
  // 打开页面之前按住的键（例如「信息」），仅松开一次不能判为通过。
  if (!held.has(control)) return state
  const next = { ...state, held: new Set(held) }
  next.held.delete(control)
  if (target && target !== control) return next
  if (state.issues.has(control) && target !== control) return next
  const issues = new Map(state.issues)
  issues.delete(control)
  return { ...next, passed: new Set(state.passed).add(control), last: control, issues, target: undefined }
}

export const PanelKeyTest = memo(function PanelKeyTest({ status, active }: { status: PanelStatus; active: boolean }) {
  const [test, setTest] = useState(empty)
  const { target, last, issues, passed, held } = test
  const online = status.state === 'online'
  useLayoutEffect(() => {
    if (!active || !online) {
      setTest(prev => ({ ...prev, held: new Set(), target: undefined, last: undefined }))
      return
    }
    const observe = ({ detail }: CustomEvent<PanelInput>) => {
      if (detail.consoleId !== status.consoleId || detail.session !== status.session ||
          (detail.type !== 'keydown' && detail.type !== 'keyup') || !keySet.has(detail.control)) return
      setTest(prev => record(prev, detail))
    }
    panel.addEventListener('diagnosticinput', observe)
    return () => panel.removeEventListener('diagnosticinput', observe)
  }, [active, online, status.consoleId, status.session])

  const choose = (key?: string) => setTest(prev => ({ ...prev, target: key, last: undefined }))
  const current = target ?? [...held].at(-1) ?? last
  const down = !!current && held.has(current)
  const mismatch = target && last && last !== target && !down
  const success = !!current && !target && !down && passed.has(current)
  const problem = down ? '未松开' : mismatch ? '触发了 ' + label(last) : '无响应'
  const mark = () => {
    if (!current) return
    const next = new Set(passed)
    next.delete(current)
    setTest({ held, passed: next, issues: new Map(issues).set(current, problem) })
  }
  const remaining = keySet.size - passed.size - issues.size
  const waiting = groups.map(group => ({ ...group, keys: group.keys.filter(key => !passed.has(key) && !issues.has(key)) }))
    .filter(group => group.keys.length)
  const chip = (key: string) => (
    <Button key={key} size="sm" variant={target === key ? 'default' : 'secondary'} disabled={!online}
      aria-label={'复测 ' + label(key)} aria-pressed={target === key} onClick={() => choose(key)}
      className="min-w-10 px-2 text-body-sm">{label(key)}</Button>
  )
  return <div className="grid min-w-0 grid-cols-1 gap-3">
    <div className="flex min-h-28 flex-col items-center justify-center gap-1.5 rounded-md bg-muted p-2 text-center" aria-live="polite">
      {current ? <>
        <div className="text-body-sm text-muted-foreground">
          {target ? '单键复测' : /^[ACBD]\d+$/.test(current) ? '第 ' + current.slice(1) + ' 通道' : '最近按键'}
        </div>
        <strong className={cn('text-3xl font-semibold', down ? 'text-primary' : success ? 'text-show' : 'text-foreground')}>{label(current)}</strong>
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-body-sm">
          {success ? <span className="inline-flex items-center gap-1 text-show"><Check className="size-4" />按下并松开</span>
            : down ? <span className="text-primary">按住中</span>
            : mismatch ? <span className="text-warning">实际收到 {label(last)}</span>
            : current === 'KeyboardLock' ? '请锁定后再解锁' : '请按下对应实体键'}
          {(target || down) && <Button size="sm" variant="ghost" onClick={mark} className="text-body-sm">
            {mismatch ? '标记错键' : '标记' + problem}
          </Button>}
          {target && <Button size="sm" variant="ghost" onClick={() => choose()}>取消复测</Button>}
        </div>
      </> : <>
        <Keyboard className="size-7 text-muted-foreground" aria-hidden />
        <span className="text-body-md">{!online ? '等待面板连接' : passed.size === keySet.size ? '全部按键已通过' : '请按下任意实体按键'}</span>
      </>}
      {held.size > 1 && <span className="text-body-sm text-primary">同时按住　{[...held].map(label).join('、')}</span>}
    </div>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-body-sm tabular-nums">
      <span className="text-show">已通过 {passed.size}</span>
      <span>未测试 {remaining}</span>
      <span className={issues.size ? 'text-destructive' : 'text-muted-foreground'}>异常 {issues.size}</span>
      <Button variant="ghost" size="sm" className="ml-auto" disabled={!online} onClick={() => setTest(empty())}>
        <RotateCcw aria-hidden />重新测试
      </Button>
    </div>
    {issues.size > 0 && <div role="group" aria-label="异常按键" className="grid gap-1 rounded-md bg-destructive/10 p-2">
      {[...issues].map(([key, reason]) => <div key={key} className="flex items-center gap-3 px-2 text-body-sm text-destructive">
        <b>{label(key)}</b><span>{reason}</span>
        <Button className="ml-auto" size="sm" variant="secondary" aria-label={'复测 ' + label(key)} onClick={() => choose(key)}>复测</Button>
      </div>)}
    </div>}
    {remaining > 0 && <div role="group" aria-label="未测试按键" className="grid min-w-0 grid-cols-1 gap-1">
      <div className="text-body-sm text-muted-foreground">未测试 · 点选按键复测</div>
      {remaining <= 12 ? <div className="flex flex-wrap gap-1">{waiting.flatMap(group => group.keys.map(chip))}</div> :
        waiting.map(({ name, keys }) => <details key={name} className="group min-w-0 rounded-sm bg-muted px-3">
          <summary className="flex min-h-8 min-w-0 cursor-pointer list-none items-center gap-3 text-body-sm">
            <span className="w-14 shrink-0">{name}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{keys.map(label).join('　')}</span>
            <span className="font-mono tabular-nums">{keys.length}</span>
            <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" aria-hidden />
          </summary>
          <div className="flex flex-wrap gap-1 pb-2">{keys.map(chip)}</div>
        </details>)}
    </div>}
  </div>
})
