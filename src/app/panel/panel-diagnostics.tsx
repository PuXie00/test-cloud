import { useLayoutEffect, useState } from 'react'
import { Check, Lightbulb, LightbulbOff } from 'lucide-react'
import type { PanelLamp, PanelStatus } from '@shared/panel/types'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/app/components/ui/tabs'
import { Button } from '@/app/components/ui/button'
import { cn } from '@/app/components/ui/utils'
import { panel } from './panel-events'
import { PanelKeyTest } from './panel-key-test'
import { PanelControlTest } from './panel-control-test'
import { PanelProtocolDiagnostics, usePanelDiagnostics } from './panel-protocol-diagnostics'

export const statusText: Record<PanelStatus['state'], string> = {
  disabled: '硬件关闭', offline: '面板离线', authenticating: '板卡校验中', unverified: '板卡未验证', online: '面板在线',
}

const colors: { label: string; rgb: PanelLamp['rgb']; tint: string }[] = [
  { label: '全白', rgb: [255,255,255], tint: 'text-white' },
  { label: '全红', rgb: [255,0,0], tint: 'text-red-400' },
  { label: '全绿', rgb: [0,255,0], tint: 'text-green-400' },
  { label: '全蓝', rgb: [0,0,255], tint: 'text-blue-400' },
  { label: '全灭', rgb: [0,0,0], tint: 'text-muted-foreground' },
]

function LampTest({ online }: { online: boolean }) {
  const [selected, setSelected] = useState('全灭')
  // 离开试灯页时清掉整板测试色。关闭整个配置窗口由 setDiagnostic 恢复业务灯光。
  useLayoutEffect(() => () => {
    if (online) panel.testAllLamps([0,0,0])
  }, [online])

  return <div className="grid gap-4">
    <div className="grid gap-2 rounded-md bg-muted p-4">
      <h3 className="text-body-md font-medium">整板灯光</h3>
      <p className="text-body-sm text-muted-foreground">对照实灯检查不亮、缺色或常亮。中间 12 路推子无灯。</p>
      <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(5.75rem,1fr))] gap-2">
        {colors.map(({ label, rgb, tint }) => {
          const active = online && selected === label
          const Icon = label === '全灭' ? LightbulbOff : Lightbulb
          return <Button key={label} variant="ghost" aria-pressed={active} disabled={!online}
            onClick={() => { panel.testAllLamps(rgb); setSelected(label) }}
            className={cn('relative h-20 flex-col bg-accent text-body-md text-foreground hover:bg-accent/80',
              active && 'bg-primary/10 text-primary ring-1 ring-inset ring-primary hover:bg-primary/15')}>
            <Icon className={cn('size-5', tint)} aria-hidden />{label}
            {active && <Check className="absolute right-2 top-2 size-3.5" aria-hidden />}
          </Button>
        })}
      </div>
    </div>
  </div>
}

type PanelDiagnosticsProps = { status: PanelStatus; allowMaintenance?: boolean }

export function PanelDiagnostics(props: PanelDiagnosticsProps) {
  return props.status.state === 'disabled' ? null : <ActivePanelDiagnostics {...props} />
}

function ActivePanelDiagnostics({ status, allowMaintenance = false }: PanelDiagnosticsProps) {
  const [tab, setTab] = useState('keys')
  const online = status.state === 'online'
  const session = JSON.stringify([status.consoleId, status.session, status.state])
  useLayoutEffect(() => {
    panel.setDiagnostic(true)
    return () => panel.setDiagnostic(false)
  }, [])
  const data = usePanelDiagnostics(status)
  return <section aria-label="控台配置" className="grid min-w-0 gap-3">
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2 className="text-heading-md font-semibold">控台配置</h2>
      <span role="status" className={cn('inline-flex items-center gap-1.5 text-body-sm', online ? 'text-show' : 'text-warning')}>
        <span aria-hidden className="size-1.5 rounded-full bg-current" />{statusText[status.state]}
      </span>
      <span className="ml-auto text-body-sm text-muted-foreground">配置期间，面板按键仅供测试（含「总停止」）</span>
      {!online && status.detail && <span className="w-full break-words text-body-sm text-muted-foreground">{status.detail}</span>}
    </header>
    <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
      <TabsList aria-label="控台配置项目" className="grid h-auto grid-cols-2 sm:grid-cols-4">
        <TabsTrigger className="min-h-10" value="keys">按键测试</TabsTrigger>
        <TabsTrigger className="min-h-10" value="lights">灯光测试</TabsTrigger>
        <TabsTrigger className="min-h-10" value="controls">摇杆与推子</TabsTrigger>
        <TabsTrigger className="min-h-10" value="protocol">通信与升级</TabsTrigger>
      </TabsList>
      <TabsContent value="keys" forceMount hidden={tab !== 'keys'}>
        <PanelKeyTest key={session} status={status} active={tab === 'keys'} />
      </TabsContent>
      <TabsContent value="lights">
        <LampTest key={session} online={online} />
      </TabsContent>
      <TabsContent value="controls" forceMount hidden={tab !== 'controls'}>
        <PanelControlTest sessionKey={session} input={data?.input} online={online} />
      </TabsContent>
      <TabsContent value="protocol">
        <PanelProtocolDiagnostics key={session} data={data} online={online} allowMaintenance={allowMaintenance} />
      </TabsContent>
    </Tabs>
  </section>
}
