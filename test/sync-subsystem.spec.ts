import { describe, expect, it } from 'vitest'
// @ts-expect-error 同步脚本为 .mjs，没有类型声明
import { shouldCopy } from '../scripts/sync-subsystem.mjs'

describe('子系统同步过滤', () => {
  it.each([
    '',
    'src/app/project',
    'src/app/project/action-sequence/transition-defaults.ts',
    'electron/main/project/service.ts',
    'shared/project/types.ts',
    'src/app/components/agent-shell/dist/index.js',
  ])('同步源码和运行依赖 %s', (file) => {
    expect(shouldCopy(file)).toBe(true)
    expect(shouldCopy(file.replaceAll('/', '\\'))).toBe(true)
  })

  it.each([
    'Project',
    'project/22/project.json',
    'DIST/index.html',
    'dist-electron/main/index.js',
    'src/app/project/node_modules/example/index.js',
    'nested/.git/config',
    'YXZ.exe',
  ])('跳过工程数据、构建产物及原有排除项 %s', (file) => {
    expect(shouldCopy(file)).toBe(false)
    expect(shouldCopy(file.replaceAll('/', '\\'))).toBe(false)
  })
})
