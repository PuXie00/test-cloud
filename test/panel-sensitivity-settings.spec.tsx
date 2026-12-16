// @vitest-environment jsdom
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { PanelDiagnostics } from '../src/app/panel/panel-diagnostics'
import type { PanelApi } from '../shared/panel/types'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete window.panelApi
})

async function openSettings(setSensitivity = vi.fn().mockResolvedValue(true)) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const getSensitivity = vi.fn().mockResolvedValue({ p: 25, r: 50, y: 80 })
  window.panelApi = { getDiagnostics: vi.fn().mockResolvedValue(null), getSensitivity, setSensitivity } as unknown as PanelApi
  const view = render(<PanelDiagnostics status={{ state: 'offline', session: 0, consoleId: '' }} />)
  fireEvent.mouseDown(screen.getByRole('tab', { name: '摇杆与推子' }), { button: 0 })
  const settings = within(await screen.findByRole('group', { name: '本机运动灵敏度' }))
  const slider = (axis: string) => settings.getByRole('slider', { name: axis + ' 灵敏度' })
  return { view, settings, slider, getSensitivity, setSensitivity }
}

it('adjusts each local axis offline, retains settings on reconnect and resets all three together', async () => {
  const { view, settings, slider, getSensitivity, setSensitivity } = await openSettings()
  expect(settings.getByText('仅本机')).toBeTruthy()
  expect(['P', 'R', 'Y'].map(axis => slider(axis).getAttribute('aria-valuetext'))).toEqual(['25%', '50%', '80%'])
  expect(setSensitivity).not.toHaveBeenCalled()
  fireEvent.keyDown(slider('P'), { key: 'ArrowRight' })
  expect(setSensitivity).toHaveBeenCalledWith({ p: 30, r: 50, y: 80 })
  fireEvent.keyDown(slider('R'), { key: 'Home' })
  await waitFor(() => expect(setSensitivity).toHaveBeenLastCalledWith({ p: 30, r: 10, y: 80 }))
  fireEvent.keyDown(slider('Y'), { key: 'End' })
  await waitFor(() => expect(setSensitivity).toHaveBeenLastCalledWith({ p: 30, r: 10, y: 100 }))
  view.rerender(<PanelDiagnostics status={{ state: 'online', session: 1, consoleId: '台 2' }} />)
  expect(getSensitivity).toHaveBeenCalledTimes(1)
  expect(slider('R').getAttribute('aria-valuenow')).toBe('10')
  fireEvent.click(settings.getByRole('button', { name: '恢复默认灵敏度' }))
  await waitFor(() => expect(setSensitivity).toHaveBeenLastCalledWith({ p: 50, r: 50, y: 50 }))
  expect(settings.getAllByText('50%')).toHaveLength(3)
})

it('serializes local changes and restores the last saved values if a later write fails', async () => {
  let finish!: (success: boolean) => void
  const save = vi.fn().mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve })).mockResolvedValue(false)
  const { settings, slider } = await openSettings(save)
  fireEvent.keyDown(slider('R'), { key: 'ArrowLeft' })
  fireEvent.keyDown(slider('R'), { key: 'ArrowLeft' })
  fireEvent.keyDown(slider('Y'), { key: 'ArrowRight' })
  expect(save).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledWith({ p: 25, r: 45, y: 80 })
  finish(true)
  expect(await settings.findByRole('alert')).toBeTruthy()
  expect(save).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenLastCalledWith({ p: 25, r: 40, y: 85 })
  expect(slider('R').getAttribute('aria-valuenow')).toBe('45')
  expect(slider('Y').getAttribute('aria-valuenow')).toBe('80')
})
