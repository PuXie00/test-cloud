// @vitest-environment jsdom
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PanelDiagnostics } from '../src/app/panel/panel-diagnostics'
import { panel } from '../src/app/panel/panel-events'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('shows the physical number pad and tests the reversed fader lamp addresses', () => {
  const testLamp = vi.spyOn(panel,'testLamp')
  const diagnostic = vi.spyOn(panel,'setDiagnostic')
  const view = render(<PanelDiagnostics status={{ state:'online', session:1, consoleId:'台 1' }} onClose={() => {}} />)
  expect(diagnostic).toHaveBeenCalledWith(true)
  expect(screen.getByRole('button',{name:'1'}).nextElementSibling?.textContent).toBe('2')
  fireEvent.click(screen.getByRole('button',{name:'F1'}))
  expect(testLamp).toHaveBeenLastCalledWith(90)
  fireEvent.click(screen.getByRole('button',{name:'F12'}))
  expect(testLamp).toHaveBeenLastCalledWith(79)
  view.unmount()
  expect(diagnostic).toHaveBeenLastCalledWith(false)
})
