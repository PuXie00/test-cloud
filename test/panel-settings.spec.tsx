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

it.each(['user', 'calibration'] as const)('hides panel configuration with hardware disabled, even for a settings administrator opening %s', initial => {
  can.mockReturnValue(true)
  const diagnostic = setPanelStatus('disabled')
  render(<Settings initial={initial} calibrationAvailable={false} />)
  expect(screen.queryByRole('button', { name: '控台配置' })).toBeNull()
  expect(screen.queryByRole('region', { name: '控台配置' })).toBeNull()
  expect(diagnostic).not.toHaveBeenCalled()
  if (initial === 'user') expect(screen.getByRole('heading', { name: '当前用户' })).toBeTruthy()
})

it('lets an operator inspect the offline panel and releases diagnosis on leaving settings or closing', () => {
  can.mockReturnValue(false)
  const diagnostic = setPanelStatus('offline')
  render(<Settings />)
  const dialog = screen.getByRole('dialog', { name: '系统设置' })
  const nav = within(dialog).getByRole('navigation', { name: '设置分类' })
  expect(within(nav).queryByRole('button', { name: '网络配置' })).toBeNull()
  const calibration = within(nav).getByRole('button', { name: '控台配置' })
  fireEvent.click(calibration)
  expect(screen.getAllByRole('dialog')).toEqual([dialog])
  expect(within(dialog).getByText('面板离线')).toBeTruthy()
  const configuration = within(within(dialog).getByRole('region', { name: '控台配置' }))
  expect(configuration.getByRole('tab', { name: '按键测试', selected: true })).toBeTruthy()
  fireEvent.mouseDown(configuration.getByRole('tab', { name: '灯光测试' }), { button: 0 })
  expect(configuration.getByRole<HTMLButtonElement>('button', { name: '全白' }).disabled).toBe(true)
  fireEvent.mouseDown(configuration.getByRole('tab', { name: '通信与升级' }), { button: 0 })
  expect(configuration.getByRole('region', { name: '中间层通讯' })).toBeTruthy()
  expect(configuration.queryByRole('button', { name: '升级按键板固件' })).toBeNull()
  expect(diagnostic.mock.calls).toEqual([[true]])
  fireEvent.click(within(nav).getByRole('button', { name: '用户' }))
  expect(within(dialog).getByRole('heading', { name: '当前用户' })).toBeTruthy()
  expect(diagnostic).toHaveBeenLastCalledWith(false)
  fireEvent.click(calibration)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(diagnostic.mock.calls).toEqual([[true], [false], [true], [false]])
})

it.each([false, true])('opens panel configuration directly and gates maintenance when showMode=%s', showMode => {
  can.mockReturnValue(true)
  const diagnostic = setPanelStatus('online')
  render(<Settings initial="calibration" showMode={showMode} />)
  const dialogs = screen.getAllByRole('dialog')
  expect(dialogs).toHaveLength(1)
  const settings = within(dialogs[0])
  expect(settings.getByRole('tab', { name: '按键测试', selected: true })).toBeTruthy()
  expect(settings.queryByRole('button', { name: '升级按键板固件' })).toBeNull()
  expect(settings.getByText('面板在线')).toBeTruthy()
  expect(diagnostic).toHaveBeenLastCalledWith(true)
  fireEvent.mouseDown(settings.getByRole('tab', { name: '通信与升级' }), { button: 0 })
  expect(settings.getByRole('region', { name: '中间层通讯' })).toBeTruthy()
  if (showMode) {
    expect(settings.queryByRole('button', { name: '用户' })).toBeNull()
    expect(settings.queryByRole('button', { name: '网络配置' })).toBeNull()
    expect(settings.queryByRole('button', { name: '升级按键板固件' })).toBeNull()
  } else {
    expect(settings.getByRole('button', { name: '升级按键板固件' })).toBeTruthy()
  }
})
