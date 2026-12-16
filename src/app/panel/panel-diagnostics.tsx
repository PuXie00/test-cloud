import { useLayoutEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { PanelDiagnosticsSnapshot, PanelStatus, PanelWireSnapshot } from '@shared/panel/types'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/app/components/ui/collapsible'
import { cn } from '@/app/components/ui/utils'
import { panel } from './panel-events'
import { PanelMotionMeters } from './panel-control-test'
import { PanelBoardCard, PanelWireData, usePanelDiagnostics } from './panel-protocol-diagnostics'
import { PanelSelfCheck } from './panel-self-check'

export const statusText: Record<PanelStatus['state'], string> = {
  disabled: '硬件关闭', offline: '面板离线', authenticating: '板卡校验中', unverified: '板卡未验证', online: '面板在线',
}

type PanelDiagnosticsProps = { status: PanelStatus; allowMaintenance?: boolean }

export function PanelDiagnostics(props: PanelDiagnosticsProps) {
  return props.status.state === 'disabled' ? null : <ActivePanelDiagnostics {...props} />
}

function PanelAdvanced({ input, data }: { input?: NonNullable<PanelWireSnapshot['input']>; data: PanelDiagnosticsSnapshot | null }) {
  return <Collapsible className="grid min-w-0 gap-3">
    <CollapsibleTrigger className={cn('group flex min-h-10 w-fit items-center gap-2 rounded-sm px-1 text-body-sm',
      'text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50')}>
      <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
      <span className="text-foreground">高级</span><span>灵敏度 · 通信数据</span>
    </CollapsibleTrigger>
    <CollapsibleContent className="grid min-w-0 gap-3">
      <PanelMotionMeters input={input} />
      <PanelWireData data={data} />
    </CollapsibleContent>
  </Collapsible>
}

/** 一页完成按键板检查与升级：版本在上，四项自检居中，调试数据收在「高级」。 */
function ActivePanelDiagnostics({ status, allowMaintenance = false }: PanelDiagnosticsProps) {
  const [round, setRound] = useState(0)
  const online = status.state === 'online'
  const session = JSON.stringify([status.consoleId, status.session, status.state])
  useLayoutEffect(() => {
    panel.setDiagnostic(true)
    return () => panel.setDiagnostic(false)
  }, [])
  const data = usePanelDiagnostics(status)
  const live = online && data?.input && !data.input.cached ? data.input : undefined
  return <section aria-label="控台配置" className="grid min-w-0 gap-3">
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2 className="text-heading-md font-semibold">控台配置</h2>
      <span role="status" className={cn('inline-flex items-center gap-1.5 text-body-sm', online ? 'text-show' : 'text-warning')}>
        <span aria-hidden className="size-1.5 rounded-full bg-current" />{statusText[status.state]}
      </span>
      <span className="ml-auto text-body-sm text-muted-foreground">配置期间，面板按键仅供测试（含「总停止」）</span>
      {!online && status.detail && <span className="w-full break-words text-body-sm text-muted-foreground">{status.detail}</span>}
    </header>
    <PanelBoardCard key={session} consoleId={status.consoleId} data={data} online={online} allowMaintenance={allowMaintenance} />
    <PanelSelfCheck key={session + '#' + round} status={status} input={live} onReset={() => setRound(value => value + 1)} />
    <PanelAdvanced input={live} data={data} />
  </section>
}
