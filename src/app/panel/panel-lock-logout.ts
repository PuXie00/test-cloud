import { toast } from 'sonner'
import type { PanelInput } from '@shared/panel/types'
import type { PanelEvents } from './panel-events'
import { readPanelFocus } from './panel-focus'

const LOCK_DEBOUNCE_MS = 100
const QUICK_RETURN_MS = 800

/** 仅在同一操作员和面板会话内配对。锁定仍由原有电平逻辑立即处理。 */
export function bindPanelLockLogout(panel: PanelEvents, windows: readonly Window[], logout: () => Promise<void>) {
  const { consoleId, session } = panel.getStatus()
  let lockedAt: number | undefined

  const resetIfUnavailable = () => {
    const status = panel.getStatus()
    if (panel.isDiagnostic() || status.state !== 'online' || status.session !== session || status.consoleId !== consoleId) {
      lockedAt = undefined
    }
  }
  const onLock = ({ detail }: CustomEvent<PanelInput>) => {
    if (detail.control !== 'KeyboardLock') return
    const start = lockedAt
    lockedAt = undefined
    const now = detail.lockChangedAtMs
    // 首帧只同步电平。收包时间来自硬件服务，不受渲染进程积压影响。
    if (now === undefined || !Number.isFinite(now) || detail.session !== session || detail.consoleId !== consoleId) return
    if (detail.type === 'keydown') {
      lockedAt = now
      return
    }
    if (start === undefined || now - start < LOCK_DEBOUNCE_MS || now - start > QUICK_RETURN_MS) return
    if (readPanelFocus(windows).hasModal) {
      toast.warning('请先关闭弹窗或菜单，再用键盘锁退出登录')
      return
    }
    void panel.runLockLogout(logout).catch(() => toast.error('退出登录失败，请重试'))
  }
  panel.addEventListener('keydown', onLock)
  panel.addEventListener('keyup', onLock)
  panel.addEventListener('connectionchange', resetIfUnavailable)
  panel.addEventListener('contextchange', resetIfUnavailable)
  return () => {
    panel.removeEventListener('keydown', onLock)
    panel.removeEventListener('keyup', onLock)
    panel.removeEventListener('connectionchange', resetIfUnavailable)
    panel.removeEventListener('contextchange', resetIfUnavailable)
  }
}
