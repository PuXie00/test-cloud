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
  fireEvent.click(screen.getByRole('button', { name: /高级/ }))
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
  const reset = settings.getByRole('button', { name: '恢复默认灵敏度' })
  expect(reset.getAttribute('title')).toBe('恢复至 P 65%、R 50%、Y 50%')
  fireEvent.click(reset)
  await waitFor(() => expect(setSensitivity).toHaveBeenLastCalledWith({ p: 65, r: 50, y: 50 }))
  expect(['P', 'R', 'Y'].map(axis => slider(axis).getAttribute('aria-valuetext'))).toEqual(['65%', '50%', '50%'])
})

it('marks each axis default under its slider without exposing the mark to assistive technology', async () => {
  const { view } = await openSettings()
  const marks = [...view.container.querySelectorAll<HTMLElement>('[data-slot=slider-default-mark]')]
  expect(marks.map(mark => mark.dataset.value)).toEqual(['65', '50', '50'])
  expect(marks.every(mark => mark.getAttribute('aria-hidden') === 'true')).toBe(true)
  // 10%～100% 的滑块：65% 在 61.1% 处，左移 2.2 px；50% 在 44.4% 处，右移 1.1 px，与 Radix 的滑块中心一致。
  const offset = (mark: HTMLElement) => {
    const match = /^calc\(([\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(mark.style.left)
    return match && [Number(match[1]), Number(match[2] + match[3])]
  }
  expect(offset(marks[0])).toEqual([expect.closeTo(61.11, 2), expect.closeTo(-2.22, 2)])
  expect(offset(marks[1])).toEqual([expect.closeTo(44.44, 2), expect.closeTo(1.11, 2)])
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
