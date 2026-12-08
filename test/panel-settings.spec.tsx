// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { PanelStatus } from '@shared/panel/types'
import { panel } from '@/app/panel/panel-events'
import { SystemSettingsDialog } from '@/app/pages/console/components/system-settings/system-settings-dialog'
import type { SettingsNavId } from '@/app/pages/console/components/system-settings/system-settings-types'

const { can } = vi.hoisted(() => ({ can: vi.fn(() => false) }))
vi.mock('@/app/auth/permissions', () => ({ usePermissions: () => ({ can }) }))
vi.mock('@/app/license/use-license', () => ({ useLicense: () => ({ state: { info: null } }) }))
vi.mock('@/app/pages/console/components/system-settings/panels/user-panel', () => ({
  UserPanel: () => <h2>当前用户</h2>,
}))

function Settings({ initial = 'user', calibrationAvailable = true, showMode = false }: {
  initial?: SettingsNavId
  calibrationAvailable?: boolean
  showMode?: boolean
}) {
  const [section, setSection] = useState<SettingsNavId | null>(initial)
  return <SystemSettingsDialog section={section} onSectionChange={setSection}
    calibrationAvailable={calibrationAvailable} showMode={showMode} />
}

function setPanelStatus(state: PanelStatus['state']) {
  const status: PanelStatus = { state, consoleId: '测试控台', session: 1 }
  vi.spyOn(panel, 'getStatus').mockReturnValue(status)
  return vi.spyOn(panel, 'setDiagnostic')
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  can.mockReset()
})

it.each(['user', 'calibration'] as const)('hides calibration with hardware disabled, even for a settings administrator opening %s', initial => {
  can.mockReturnValue(true)
  const diagnostic = setPanelStatus('disabled')
  render(<Settings initial={initial} calibrationAvailable={false} />)
  expect(screen.queryByRole('button', { name: '控台校准' })).toBeNull()
  expect(screen.queryByRole('group', { name: '数字键区' })).toBeNull()
  expect(diagnostic).not.toHaveBeenCalled()
  if (initial === 'user') expect(screen.getByRole('heading', { name: '当前用户' })).toBeTruthy()
})

it('lets an operator open the offline physical panel in settings and releases diagnosis on leaving the page or closing', () => {
  can.mockReturnValue(false)
  const diagnostic = setPanelStatus('offline')
  render(<Settings />)
  const dialog = screen.getByRole('dialog', { name: '系统设置' })
  const nav = within(dialog).getByRole('navigation', { name: '设置分类' })
  expect(within(nav).queryByRole('button', { name: '网络配置' })).toBeNull()
  const calibration = within(nav).getByRole('button', { name: '控台校准' })
  fireEvent.click(calibration)
  expect(screen.getAllByRole('dialog')).toEqual([dialog])
  expect(within(dialog).getByText('面板离线')).toBeTruthy()
  expect(within(dialog).getByRole('group', { name: '数字键区' })).toBeTruthy()
  expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: '全部点亮' }).disabled).toBe(true)
  expect(within(dialog).queryByRole('button', { name: '升级按键板固件' })).toBeNull()
  expect(diagnostic.mock.calls).toEqual([[true]])
  fireEvent.click(within(nav).getByRole('button', { name: '用户' }))
  expect(within(dialog).getByRole('heading', { name: '当前用户' })).toBeTruthy()
  expect(diagnostic).toHaveBeenLastCalledWith(false)
  fireEvent.click(calibration)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(diagnostic.mock.calls).toEqual([[true], [false], [true], [false]])
})

it.each([false, true])('opens directly on the same physical panel and gates maintenance when showMode=%s', showMode => {
  can.mockReturnValue(true)
  const diagnostic = setPanelStatus('online')
  render(<Settings initial="calibration" showMode={showMode} />)
  const dialogs = screen.getAllByRole('dialog')
  expect(dialogs).toHaveLength(1)
  const settings = within(dialogs[0])
  expect(settings.getByRole('group', { name: '通道 9 至 12' })).toBeTruthy()
  expect(settings.getByText('面板在线')).toBeTruthy()
  expect(diagnostic).toHaveBeenLastCalledWith(true)
  if (showMode) {
    expect(settings.queryByRole('button', { name: '用户' })).toBeNull()
    expect(settings.queryByRole('button', { name: '网络配置' })).toBeNull()
    expect(settings.queryByRole('button', { name: '升级按键板固件' })).toBeNull()
  } else {
    expect(settings.getByRole('button', { name: '升级按键板固件' })).toBeTruthy()
  }
})
