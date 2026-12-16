import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/app/components/ui/utils'

export type PanelCheckState = 'pending' | 'pass' | 'fail'

/** 自检结论共用的状态胶囊。 */
export function PanelCheckPill({ tone, children }: { tone: 'pass' | 'fail'; children: ReactNode }) {
  return <span className={cn('inline-flex min-w-14 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 py-0.5 text-label-caps',
    tone === 'pass' ? 'bg-show/15 text-show' : 'bg-destructive/15 text-destructive')}>
    <span aria-hidden className="size-1.5 rounded-full bg-current" />{children}
  </span>
}

type RowProps = {
  icon: LucideIcon
  name: string
  state: PanelCheckState
  failCount?: number
  aside?: ReactNode
  detail?: ReactNode
  children: ReactNode
}

/** 一个自检项：名称、进度和结论同行，操作与明细排在下方。待测时结论只占位，保持各行对齐。 */
export function PanelCheckRow({ icon: Icon, name, state, failCount, aside, detail, children }: RowProps) {
  return <li aria-label={name} data-state={state} className={cn('grid min-w-0 gap-2 rounded-md bg-input-background px-3 py-2',
    state === 'pass' && 'ring-1 ring-inset ring-show/40', state === 'fail' && 'ring-1 ring-inset ring-destructive/50')}>
    <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <span className="flex w-24 shrink-0 items-center gap-2 text-body-md">
        <Icon className="size-4 text-muted-foreground" aria-hidden />{name}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-3">{children}</div>
      {aside}
      {state === 'pending' ? <span aria-hidden className="w-14 shrink-0" />
        : <PanelCheckPill tone={state}>{state === 'pass' ? '通过' : '异常' + (failCount ? ' ' + failCount : '')}</PanelCheckPill>}
    </div>
    {detail && <div className="grid min-w-0 gap-2 sm:pl-[6.75rem]">{detail}</div>}
  </li>
}

export type PanelCheckCell = { id: string; text: string; done: boolean; label: string }

/** 按实体位置排列的小格，动过的变为通过色。 */
export function PanelCheckCells({ label, cells }: { label: string; cells: PanelCheckCell[] }) {
  return <ul aria-label={label} className="flex min-w-0 flex-wrap gap-1">
    {cells.map(cell => <li key={cell.id} aria-label={cell.label} title={cell.label} data-done={cell.done}
      className={cn('min-w-7 rounded-sm px-1.5 py-0.5 text-center font-mono text-body-sm tabular-nums',
        cell.done ? 'bg-show/15 text-show' : 'bg-muted text-muted-foreground')}>{cell.text}</li>)}
  </ul>
}
