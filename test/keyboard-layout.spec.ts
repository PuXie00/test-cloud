// @vitest-environment jsdom
import { expect, it } from 'vitest'
import layout from '../electron/keyboard-service/YzConsole.onboard?raw'
import geometry from '../electron/keyboard-service/YzConsole.svg?raw'

const parser = new DOMParser()
const keyboard = parser.parseFromString(layout, 'application/xml')
const svg = parser.parseFromString(geometry, 'image/svg+xml')
const pages = Array.from(keyboard.querySelectorAll('panel[layer]'))

it('uses the same icons and English key legends on both pages', () => {
  for (const page of pages) {
    const key = (id: string) => page.querySelector(`key[id="${id}"]`)!
    expect(key('move').getAttribute('image')).toBe('move.svg')
    expect(key('hide').getAttribute('image')).toBe('hide.svg')
    expect(key('RTRN').getAttribute('label')).toBe('⏎')
    expect(key('SPCE').getAttribute('label')).toBe('Space')
    for (const element of page.querySelectorAll('key')) {
      expect(element.getAttribute('label') ?? '').not.toMatch(/\p{Script=Han}/u)
      expect(element.getAttribute('tooltip') ?? '').not.toMatch(/\p{Script=Han}/u)
    }
  }
  expect(pages[0].querySelector('key[id="layer1"]')?.getAttribute('label')).toBe('#+=')
  expect(pages[1].querySelector('key[id="layer0"]')?.getAttribute('label')).toBe('ABC')
})

it('keeps five rows of distinct touch targets, including the digit row and controls on both pages', () => {
  expect(pages.map(page => page.getAttribute('layer'))).toEqual(['alpha', 'symbols'])
  for (const page of pages) {
    expect(page.getAttribute('filename')).toBe('YzConsole.svg')
    const keys = Array.from(page.querySelectorAll('key'))
    const ids = keys.map(key => key.id)
    expect(ids).toEqual(expect.arrayContaining(['LEFT', 'RGHT', 'move', 'hide', 'SPCE', 'RTRN', 'BKSP']))
    expect(ids.filter(id => ['LCTL', 'LALT', 'LWIN', 'settings', 'quit'].includes(id))).toEqual([])
    const rects = keys.map(key => {
      const rect = svg.getElementById(key.getAttribute('svg_id')!)!
      const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(attr => Number(rect.getAttribute(attr)))
      expect(width).toBeGreaterThan(0)
      expect(height).toBeGreaterThan(0)
      return { id: key.id, x, y, right: x + width, bottom: y + height }
    })
    const rows = [...new Set(rects.map(r => r.y))].sort((a, b) => a - b)
    expect(rows).toHaveLength(5)
    const [width, height] = ['width', 'height'].map(attr => Number(svg.documentElement.getAttribute(attr)))
    for (const [index, y] of rows.entries()) {
      const row = rects.filter(r => r.y === y).sort((a, b) => a.x - b.x)
      if (index === 0) {
        expect(row.map(r => r.id)).toEqual(Array.from({ length: 10 }, (_, i) => 'AE' + String(i + 1).padStart(2, '0')))
      }
      expect(y).toBeGreaterThanOrEqual(0)
      expect(row[0].x).toBeGreaterThanOrEqual(0)
      row.forEach((r, i) => {
        expect(r.right).toBeLessThanOrEqual(row[i + 1]?.x ?? width)
        expect(r.bottom).toBeLessThanOrEqual(rows[index + 1] ?? height)
      })
    }
  }
})

it('offers the full alphabet, shift, page switching and all 32 printable ASCII password symbols', () => {
  const [alpha, symbols] = pages
  const ids = Array.from(alpha.querySelectorAll('key'), key => key.id)
  expect(ids).toEqual(expect.arrayContaining(['LFSH', 'layer1']))
  for (const [row, count] of [['AD', 10], ['AC', 9], ['AB', 7]] as const) {
    for (let n = 1; n <= count; n++) expect(ids).toContain(row + String(n).padStart(2, '0'))
  }
  expect(symbols.querySelector('key[id="layer0"]')).not.toBeNull()
  const punctuation = Array.from(symbols.querySelectorAll('key[char]'), key => {
    expect(key.getAttribute('unlatch_layer')).toBe('false')
    expect(key.getAttribute('label')).toBe(key.getAttribute('char'))
    return key.getAttribute('char')!
  })
  const ascii = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
  expect(punctuation.sort()).toEqual(ascii.filter(c => !/[A-Za-z0-9]/.test(c)))
})
