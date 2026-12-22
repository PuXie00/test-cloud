import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProjectResult } from '../shared/project/types'

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/app/yz', getVersion: () => '1' },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: {},
}))
import { listHistory } from '../electron/main/project/history'
import { getModelsDir, getProjectDir, getProjectJsonPath } from '../electron/main/project/paths'
import { recovery } from '../electron/main/project/recovery'
import {
  closeProject, createProject, getCurrentProjectName, listProjects, onCurrentProjectChange,
  openProject, readProjectDocument, renameProject, saveProject,
} from '../electron/main/project/service'

const value = <T>(result: ProjectResult<T>): T => {
  if (!result.ok) throw new Error(result.code + ': ' + result.message)
  return result.data
}
const names = async () => value(await listProjects()).map(project => project.name).sort()
let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-rename-'))
  vi.stubEnv('YZ_PROJECT_ROOT', root)
  value(await createProject({ name: '联排' }))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeProject()
  await fs.rm(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

it('renames the open project with its models, logs and backups, and keeps saving under the new name', async () => {
  const before = await readProjectDocument('联排')
  await fs.writeFile(path.join(getModelsDir('联排'), '台.glb'), 'model')
  await fs.writeFile(path.join(getProjectDir('联排'), 'logs.db'), 'log')
  value(await recovery.backup({ name: '联排', label: '首演' }))
  const changed = vi.fn()
  const unsubscribe = onCurrentProjectChange(changed)

  const summary = value(await renameProject({ name: '联排', newName: ' 首演版 ' }))
  unsubscribe()
  expect(summary).toMatchObject({ name: '首演版', id: before.meta.id, modifiedAt: before.meta.modifiedAt, projectPath: getProjectDir('首演版') })
  expect(changed.mock.calls).toEqual([[{ name: '首演版', id: before.meta.id }]])
  expect(getCurrentProjectName()).toBe('首演版')
  expect(await names()).toEqual(['首演版'])
  expect(await fs.readFile(path.join(getModelsDir('首演版'), '台.glb'), 'utf8')).toBe('model')
  expect(await fs.readFile(path.join(getProjectDir('首演版'), 'logs.db'), 'utf8')).toBe('log')
  expect(value(await listHistory({ name: '首演版' }))).toContainEqual(expect.objectContaining({ label: '首演' }))

  const { document } = value(await openProject({ name: '首演版' }))
  expect(document.meta.name).toBe('首演版')
  value(await saveProject({ document }))
  expect(await names()).toEqual(['首演版'])
})

it('leaves the open project alone when another project is renamed', async () => {
  value(await createProject({ name: '备用' }))
  value(await renameProject({ name: '联排', newName: '彩排' }))
  expect(getCurrentProjectName()).toBe('备用')
  expect(await names()).toEqual(['备用', '彩排'].sort())
})

it('rejects empty, invalid, hidden and duplicate names without touching either project', async () => {
  value(await createProject({ name: '备用' }))
  const files = () => Promise.all(['联排', '备用'].map(name => fs.readFile(getProjectJsonPath(name), 'utf8')))
  const before = await files()
  for (const [newName, code] of [['  ', 'INVALID_NAME'], ['a/b', 'INVALID_NAME'], ['.联排', 'INVALID_NAME'], ['备用', 'ALREADY_EXISTS']]) {
    expect(await renameProject({ name: '联排', newName })).toMatchObject({ ok: false, code })
  }
  expect(await renameProject({ name: '不存在', newName: '新名' })).toMatchObject({ ok: false, code: 'NOT_FOUND' })
  expect(await names()).toEqual(['备用', '联排'].sort())
  expect(await files()).toEqual(before)
})

it('restores the old folder when the document cannot be updated, and reports a folder in use', async () => {
  const rename = fs.rename
  const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('project.json')) throw new Error('磁盘已满')
    return rename(from, to)
  })
  expect(await renameProject({ name: '联排', newName: '首演版' })).toMatchObject({ ok: false, code: 'RENAME_FAILED' })
  expect(getCurrentProjectName()).toBe('联排')
  spy.mockRejectedValue(Object.assign(new Error('busy'), { code: 'EBUSY' }))
  expect(await renameProject({ name: '联排', newName: '首演版' })).toMatchObject({ ok: false, code: 'IN_USE' })
  spy.mockRestore()
  expect(await names()).toEqual(['联排'])
  value(await openProject({ name: '联排' }))
})

it('does not let a queued autosave recreate the old folder', async () => {
  const document = await readProjectDocument('联排')
  const [renamed, write] = await Promise.all([
    renameProject({ name: '联排', newName: '首演版' }),
    (async () => {
      // 改名已排进队列后才到的存档
      await vi.waitFor(async () => expect(await fs.readdir(root)).toEqual(['首演版']), { interval: 1 })
      return recovery.write({ name: '联排', capture: { document, drafts: [], baseRevision: null } })
    })(),
  ])
  expect(renamed.ok).toBe(true)
  expect(write).toMatchObject({ ok: false, code: 'NOT_FOUND' })
  expect(await fs.readdir(root)).toEqual(['首演版'])
})
