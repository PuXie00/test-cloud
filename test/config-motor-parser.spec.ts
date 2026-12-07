import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '../electron/main/getConfig/load-catalog'
import { parseMotorDescription } from '../electron/main/getConfig/parsers/motor'

vi.mock('electron', () => ({ app: { isPackaged: false } }))

const variableAttr = {
  id: 'positionError2',
  type: 'variable',
  label: '位置偏差2',
  dataType: 'uint16',
  display: true,
}

describe('motor configuration attributes', () => {
  it('loads both SV660 limit switches from the device catalog with their configured defaults', async () => {
    const catalog = await loadCatalog(path.resolve(__dirname, '..', 'Configs'))
    if (!catalog.ok) throw new Error(catalog.error)
    const sv660 = catalog.data.motors.find(motor => motor.id === 'YZ_AXIS_HOIST_500KG')
    expect(sv660?.configAttributes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'xUpperLimitEnable', addr: '0x002B', type: 'basic', dataType: 'enum',
        byteLength: 1, display: true, DefaultValue: 1, values: [[0, '关闭'], [1, '开启']],
      }),
      expect.objectContaining({
        id: 'xLowerLimitEnable', addr: '0x002C', type: 'basic', dataType: 'enum',
        byteLength: 1, display: true, DefaultValue: 1, values: [[0, '关闭'], [1, '开启']],
      }),
    ]))
    expect(sv660?.variableConfig.some(attr => /LimitEnable$/.test(attr.id))).toBe(false)
  })

  it('preserves configurationAttributes precedence when both attribute names exist', () => {
    const model = parseMotorDescription({
      device: { id: 'test-axis', name: '测试轴' },
      Attribute: {
        configurationAttributes: [variableAttr],
        configAttributes: [{ ...variableAttr, id: 'ignored' }],
      },
    }, 'legacy')
    expect(model?.configAttributes).toEqual([variableAttr])
    expect(model?.variableConfig).toEqual([variableAttr])
  })
})
