import { memo, useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, Keyboard } from 'lucide-react'
import type { PanelInput, PanelStatus } from '@shared/panel/types'
import { Button } from '@/app/components/ui/button'
import { Progress } from '@/app/components/ui/progress'
import { cn } from '@/app/components/ui/utils'
import { PanelCheckRow, type PanelCheckState } from './panel-check-row'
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
export const PANEL_TEST_KEYS: ReadonlySet<string> = new Set(groups.flatMap(group => group.keys))
export const panelKeyLabel = (key: string) => labels[key] ?? key.replace(/^Digit/, '')

export type PanelKeyTestState = {
  held: Set<string>
  passed: Set<string>
  issues: Map<string, string>
  target?: string
  last?: string
}
const empty = (): PanelKeyTestState => ({ held: new Set(), passed: new Set(), issues: new Map() })

function record(state: PanelKeyTestState, input: PanelInput): PanelKeyTestState {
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

/** 当前显示的键及其结论，渲染和标记异常共用。 */
function describe({ target, last, held, passed }: PanelKeyTestState) {
  const current = target ?? [...held].at(-1) ?? last
  const down = !!current && held.has(current)
  const mismatch = !!target && !!last && last !== target && !down
  const success = !!current && !target && !down && passed.has(current)
  const problem = down ? '未松开' : mismatch ? '触发了 ' + panelKeyLabel(last!) : '无响应'
  return { current, down, mismatch, success, problem }
}

/** 页面打开且面板在线时记录每个键的完整按下与松开。 */
export function usePanelKeyTest(status: PanelStatus) {
  const [test, setTest] = useState(empty)
  const online = status.state === 'online'
  useLayoutEffect(() => {
    if (!online) {
      setTest(prev => ({ ...prev, held: new Set(), target: undefined, last: undefined }))
      return
    }
    const observe = ({ detail }: CustomEvent<PanelInput>) => {
      if (detail.consoleId !== status.consoleId || detail.session !== status.session ||
          (detail.type !== 'keydown' && detail.type !== 'keyup') || !PANEL_TEST_KEYS.has(detail.control)) return
      setTest(prev => record(prev, detail))
    }
    panel.addEventListener('diagnosticinput', observe)
    return () => panel.removeEventListener('diagnosticinput', observe)
  }, [online, status.consoleId, status.session])

  const choose = useCallback((key?: string) => setTest(prev => ({ ...prev, target: key, last: undefined })), [])
  const mark = useCallback(() => setTest(prev => {
    const { current, problem } = describe(prev)
    if (!current) return prev
    const passed = new Set(prev.passed)
    passed.delete(current)
    return { held: prev.held, passed, issues: new Map(prev.issues).set(current, problem) }
  }), [])
  const state: PanelCheckState = test.issues.size ? 'fail' : test.passed.size === PANEL_TEST_KEYS.size ? 'pass' : 'pending'
  return useMemo(() => ({ test, state, online, choose, mark }), [test, state, online, choose, mark])
}

export type PanelKeyTest = ReturnType<typeof usePanelKeyTest>

export const PanelKeyCheck = memo(function PanelKeyCheck({ keys }: { keys: PanelKeyTest }) {
  const { test, state, online, choose, mark } = keys
  const { target, last, issues, passed, held } = test
  const { current, down, mismatch, success, problem } = describe(test)
  const total = PANEL_TEST_KEYS.size
  const remaining = total - passed.size - issues.size
  const waiting = groups.map(group => ({ ...group, keys: group.keys.filter(key => !passed.has(key) && !issues.has(key)) }))
    .filter(group => group.keys.length)
  const chip = (key: string) => (
    <Button key={key} size="sm" variant={target === key ? 'default' : 'secondary'} disabled={!online}
      aria-label={'复测 ' + panelKeyLabel(key)} aria-pressed={target === key} onClick={() => choose(key)}
      className="min-w-10 px-2 text-body-sm">{panelKeyLabel(key)}</Button>
  )
  const feedback = current ? <>
    {target && <span className="text-muted-foreground">复测</span>}
    <strong className={cn('text-lg font-semibold', down ? 'text-primary' : success ? 'text-show' : 'text-foreground')}>
      {panelKeyLabel(current)}
    </strong>
    {success ? <span className="inline-flex items-center gap-1 text-show"><Check className="size-4" aria-hidden />按下并松开</span>
      : down ? <span className="text-primary">按住中</span>
      : mismatch ? <span className="text-warning">实际收到 {panelKeyLabel(last!)}</span>
      : !target && issues.has(current) ? <span className="text-destructive">{issues.get(current)}</span>
      : <span className="text-muted-foreground">{current === 'KeyboardLock' ? '请锁定后再解锁' : '请按下对应实体键'}</span>}
  </> : <span className="text-muted-foreground">
    {!online ? '等待面板连接' : passed.size === total ? '全部按键已通过' : '请按下任意实体按键'}
  </span>

  return <PanelCheckRow icon={Keyboard} name="按键" state={state} failCount={issues.size} detail={<>
    <div aria-live="polite" className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-body-sm">
      {feedback}
      {(target || down) && <Button size="sm" variant="ghost" onClick={mark} className="text-body-sm">
        {mismatch ? '标记错键' : '标记' + problem}
      </Button>}
      {target && <Button size="sm" variant="ghost" onClick={() => choose()}>取消复测</Button>}
      {held.size > 1 && <span className="text-primary">同时按住　{[...held].map(panelKeyLabel).join('、')}</span>}
    </div>
    {issues.size > 0 && <div role="group" aria-label="异常按键" className="grid gap-1 rounded-md bg-destructive/10 p-2">
      {[...issues].map(([key, reason]) => <div key={key} className="flex items-center gap-3 px-2 text-body-sm text-destructive">
        <b>{panelKeyLabel(key)}</b><span>{reason}</span>
        <Button className="ml-auto" size="sm" variant="secondary" aria-label={'复测 ' + panelKeyLabel(key)} onClick={() => choose(key)}>复测</Button>
      </div>)}
    </div>}
    {remaining > 0 && remaining <= 12 && <div role="group" aria-label="未测试按键" className="flex min-w-0 flex-wrap items-center gap-1">
      <span className="mr-2 text-body-sm text-muted-foreground">未测试</span>{waiting.flatMap(group => group.keys.map(chip))}
    </div>}
    {remaining > 12 && <details aria-label="未测试按键" className="group/untested min-w-0">
      <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 text-body-sm text-muted-foreground hover:text-foreground">
        未测试 {remaining}<ChevronDown className="size-4 group-open/untested:rotate-180" aria-hidden />
      </summary>
      <div className="mt-1 grid min-w-0 gap-1">
        {waiting.map(({ name, keys }) => <details key={name} className="group min-w-0 rounded-sm bg-muted px-3">
          <summary className="flex min-h-8 min-w-0 cursor-pointer list-none items-center gap-3 text-body-sm">
            <span className="w-14 shrink-0">{name}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{keys.map(panelKeyLabel).join('　')}</span>
            <span className="font-mono tabular-nums">{keys.length}</span>
            <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" aria-hidden />
          </summary>
          <div className="flex flex-wrap gap-1 pb-2">{keys.map(chip)}</div>
        </details>)}
      </div>
    </details>}
  </>}>
    <Progress aria-label="按键进度" value={passed.size * 100 / total}
      aria-valuenow={passed.size} aria-valuemax={total} aria-valuetext={passed.size + '/' + total}
      className="h-1.5 bg-muted [&>[data-slot=progress-indicator]]:bg-show" />
    <span className="shrink-0 font-mono text-body-sm tabular-nums">{passed.size}/{total}</span>
  </PanelCheckRow>
})
