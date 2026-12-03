import { loadEnv } from 'vite'
import { describe, expect, it } from 'vitest'
import {
  parseProjectSchemaVersionSetting,
  PROJECT_FORMAT_VERSION,
  readFormatVersion,
  toStoredSchemaVersion,
} from '../shared/project/project-format'
import { PROJECT_SCHEMA_VERSION } from '../src/app/project/project-document-types'

describe('project format version', () => {
  it('reads version numbers', () => {
    expect(readFormatVersion('2')).toBe(2)
    expect(readFormatVersion('1')).toBe(1)
  })

  it('rejects anything else', () => {
    for (const value of [undefined, null, 1, 3, '', '0', '01', '2.0', '1.4.0', '1.3.0-draft', 'v2', '9007199254740992', 0, -1, 1.5, {}]) {
      expect(readFormatVersion(value)).toBeNull()
    }
  })

  it('writes the plain version number', () => {
    expect(toStoredSchemaVersion(1)).toBe('1')
    expect(toStoredSchemaVersion(2)).toBe('2')
    for (const version of [1, 2, 7]) {
      expect(readFormatVersion(toStoredSchemaVersion(version))).toBe(version)
    }
  })

  it('takes the current version from .env', () => {
    expect(PROJECT_FORMAT_VERSION).toBe(Number(loadEnv('test', process.cwd(), 'YZ_').YZ_PROJECT_SCHEMA_VERSION ?? '1'))
    expect(PROJECT_SCHEMA_VERSION).toBe(toStoredSchemaVersion(PROJECT_FORMAT_VERSION))
  })

  it('accepts only a positive integer in YZ_PROJECT_SCHEMA_VERSION', () => {
    expect(parseProjectSchemaVersionSetting(undefined)).toBe(1)
    expect(parseProjectSchemaVersionSetting(' 3 ')).toBe(3)
    for (const bad of ['0', '1.0', 'v2', 'abc']) {
      expect(() => parseProjectSchemaVersionSetting(bad)).toThrow('YZ_PROJECT_SCHEMA_VERSION')
    }
  })
})
