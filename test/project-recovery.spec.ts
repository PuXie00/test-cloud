import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectResult } from '../shared/project/types'
import type { RecoveryCapture } from '../shared/project/recovery'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showOpenDialog: vi.fn(), showMessageBox: vi.fn() }))
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/app/yz', getVersion: () => '1' },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog,
}))
import { createProject, listProjects, openProject, readProjectDocument, writeProjectDocument } from '../electron/main/project/service'
import { listHistory } from '../electron/main/project/history'
import { recovery } from '../electron/main/project/recovery'
import { importProject } from '../electron/main/project/pack'
import { blobDir, recoveryDir } from '../electron/main/project/recovery-assets'
import { getHistoryDir, getModelsDir, getProjectDir, getProjectJsonPath } from '../electron/main/project/paths'
import { pointIds } from '../electron/main/project/recovery-store'

const value = <T>(result: ProjectResult<T>): T => {
  if (!result.ok) throw new Error(result.code + ': ' + result.message)
  return result.data
}
const name = '剧场'
let root: string
let capture: RecoveryCapture
let model: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-recovery-'))
  vi.stubEnv('YZ_PROJECT_ROOT', root)
  value(await createProject({ name }))
  const document = await readProjectDocument(name)
  capture = { document: { ...document, meta: { ...document.meta, note: '排练版' } }, drafts: [{ sequenceId: 1, base: { id: 1 }, draft: { id: 1 } }], baseRevision: document.meta.modifiedAt }
  model = path.join(getModelsDir(name), '台.glb')
  await fs.writeFile(model, 'model')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('project recovery', () => {
  it('rotates two complete autosaves, retains manual backups, and falls back from a truncated point', async () => {
    const manual = value(await recovery.backup({ name, capture, label: '首演' }))
    for (let i = 0; i < 3; i++) value(await recovery.write({ name, capture }))
    const autos = await pointIds(name, 'auto')
    expect(autos).toHaveLength(2)
    expect(await fs.readdir(blobDir(name))).toHaveLength(1)
    await fs.writeFile(path.join(recoveryDir(name), autos[0] + '.json'), '{')
    expect(value(await recovery.latest({ name }))?.point.id).toBe(autos[1])
    expect(value(await listHistory({ name }))).toContainEqual(expect.objectContaining({ id: manual.id, label: '首演', draftCount: 1 }))
    value(await recovery.discard({ name }))
    expect(value(await recovery.latest({ name }))).toBeNull()
    expect(value(await recovery.read({ name, id: manual.id })).capture).toEqual(capture)
  })

  it('snapshots the saved document and assets before replacing the original with its autosave and drafts', async () => {
    const cover = path.join(getProjectDir(name), 'cover.png')
    await fs.writeFile(cover, 'autosaved cover')
    const saved = await readProjectDocument(name)
    const point = value(await recovery.write({ name, capture }))
    await fs.writeFile(model, 'on-disk model')
    await fs.writeFile(cover, 'on-disk cover')
    const result = value(await recovery.resume({ name, id: point.id }))
    expect(result.capture.drafts).toEqual(capture.drafts)
    expect(result.capture.document.meta).toMatchObject({ id: saved.meta.id, name, note: '排练版' })
    expect(value(await listProjects()).map(project => project.name)).toEqual([name])
    expect((await readProjectDocument(name)).meta.note).toBe('排练版')
    const pending = value(await recovery.latest({ name }))!
    expect(pending.point.id).not.toBe(point.id)
    expect(await pointIds(name, 'auto')).toEqual([pending.point.id])
    expect(pending.capture.drafts).toEqual(capture.drafts)
    expect(await fs.readFile(model, 'utf8')).toBe('model')
    expect(await fs.readFile(cover, 'utf8')).toBe('autosaved cover')
    const previous = value(await listHistory({ name })).find(entry => entry.label === '恢复前备份')!
    expect(value(await recovery.read({ name, id: previous.id })).capture).toEqual({ document: saved, drafts: [] })
    const old = value(await recovery.restore({ name, id: previous.id, asCopy: true }))
    expect(await fs.readFile(path.join(getModelsDir(old.name), '台.glb'), 'utf8')).toBe('on-disk model')
    expect(await fs.readFile(path.join(getProjectDir(old.name), 'cover.png'), 'utf8')).toBe('on-disk cover')
  })

  it.runIf(process.platform === 'win32')('retains a restored model when the existing filename has different case', async () => {
    const point = value(await recovery.backup({ name, capture }))
    const uppercase = path.join(getModelsDir(name), '台.GLB')
    await fs.rename(model, model + '.renaming')
    await fs.rename(model + '.renaming', uppercase)
    await fs.writeFile(uppercase, 'different')
    value(await recovery.restore({ name, id: point.id, asCopy: false }))
    expect(await fs.readFile(model, 'utf8')).toBe('model')
  })

  it('opens a copy from an autosave with a missing formal document and leaves the source intact', async () => {
    const point = value(await recovery.write({ name, capture }))
    await fs.unlink(getProjectJsonPath(name))
    await fs.unlink(model)
    expect(value(await listProjects())).toContainEqual(expect.objectContaining({ name, compat: 'invalid', hasRecovery: true }))
    const copy = value(await recovery.restore({ name, id: point.id, asCopy: true }))
    expect(copy.state.capture.document.meta.id).not.toBe(capture.document.meta.id)
    expect((await readProjectDocument(copy.name)).meta.note).toBe('排练版')
    expect(await fs.readFile(path.join(getModelsDir(copy.name), '台.glb'), 'utf8')).toBe('model')
    expect(value(await recovery.latest({ name: copy.name }))?.capture.drafts).toEqual(capture.drafts)
    await expect(fs.stat(getProjectJsonPath(name))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await recovery.restore({ name, id: point.id, asCopy: false })).toMatchObject({ ok: false })
  })

  it('preserves the current work and restores the chosen manual version with its own resources', async () => {
    const point = value(await recovery.backup({ name, capture }))
    await fs.writeFile(model, 'changed')
    const current = { ...capture, document: { ...capture.document, meta: { ...capture.document.meta, note: '新编排' } } }
    const result = value(await recovery.restore({ name, id: point.id, asCopy: false, capture: current }))
    expect(result.state.capture.drafts).toEqual(capture.drafts)
    expect((await readProjectDocument(name)).meta.note).toBe('排练版')
    expect(await fs.readFile(model, 'utf8')).toBe('model')
    const previous = value(await listHistory({ name })).find(entry => entry.label === '恢复前备份')!
    expect(value(await recovery.read({ name, id: previous.id })).capture.document.meta.note).toBe('新编排')
  })

  it('preserves newer on-disk changes in a checkpoint and resumes in place', async () => {
    await writeProjectDocument(name, { ...capture.document, meta: { ...capture.document.meta, note: '另一版本' } })
    const point = value(await recovery.write({ name, capture }))
    value(await recovery.resume({ name, id: point.id }))
    expect((await readProjectDocument(name)).meta.note).toBe('排练版')
    const [previous] = value(await listHistory({ name }))
    expect(value(await recovery.read({ name, id: previous.id })).capture.document.meta.note).toBe('另一版本')
  })

  it('publishes the recovered device and rule configuration before opening the original project', async () => {
    capture.document.setup = {
      ...capture.document.setup,
      plcs: [{ id: 14, ip: '127.0.0.1', masterTypeId: 'AC802_0' }],
      motors: [{ id: 52, plcId: 14, productModel: 'M1', busNo: 0, axisType: 0,
        nodeAddress: null, controlledObjectId: null, axisKey: null, params: {} }],
    }
    capture.document.rules = { rules: [{ id: 'travel', name: '行程限制', enabled: true }] }
    const point = value(await recovery.write({ name, capture }))
    value(await recovery.resume({ name, id: point.id }))
    const { document } = value(await openProject({ name }))
    expect(document.setup).toEqual(capture.document.setup)
    expect(document.rules).toEqual(capture.document.rules)
  })

  it.each(['missing', 'damaged', 'newer'])('continues an autosave with a %s main file and preserves the original bytes and assets', async condition => {
    const point = value(await recovery.write({ name, capture }))
    const raw = condition === 'newer'
      ? Buffer.from(JSON.stringify({ ...capture.document, schemaVersion: '999' }))
      : Buffer.from([0x7b, 0xfc, 0xa0])
    if (condition === 'missing') await fs.unlink(getProjectJsonPath(name))
    else await fs.writeFile(getProjectJsonPath(name), raw)
    await fs.writeFile(model, 'old asset')
    value(await recovery.resume({ name, id: point.id }))
    expect((await readProjectDocument(name)).meta.id).toBe(capture.document.meta.id)
    expect(await fs.readFile(model, 'utf8')).toBe('model')
    const originals = path.join(getHistoryDir(name), 'Originals')
    const [directory] = await fs.readdir(originals)
    expect(await fs.readFile(path.join(originals, directory, 'Models', '台.glb'), 'utf8')).toBe('old asset')
    const preservedFile = fs.readFile(path.join(originals, directory, 'project.json'))
    if (condition === 'missing') await expect(preservedFile).rejects.toMatchObject({ code: 'ENOENT' })
    else expect(await preservedFile).toEqual(raw)
  })

  it.each([false, true])('leaves the source untouched when the pre-restore backup cannot publish (corrupt=%s)', async corrupt => {
    const point = value(await recovery.write({ name, capture }))
    if (corrupt) await fs.writeFile(getProjectJsonPath(name), '{')
    const raw = await fs.readFile(getProjectJsonPath(name))
    await fs.writeFile(model, 'original asset')
    const rename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      const dest = String(to)
      if (corrupt ? path.dirname(dest) === path.join(getHistoryDir(name), 'Originals') : path.basename(dest).startsWith('manual-')) {
        throw new Error('备份写入失败')
      }
      await rename(from, to)
    })
    expect(await recovery.resume({ name, id: point.id })).toMatchObject({ ok: false })
    expect(await fs.readFile(getProjectJsonPath(name))).toEqual(raw)
    expect(await fs.readFile(model, 'utf8')).toBe('original asset')
    expect(value(await recovery.latest({ name }))?.point.id).toBe(point.id)
    await expect(fs.stat(path.join(recoveryDir(name), 'restoring.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('finishes a committed autosave restore after source cleanup was interrupted', async () => {
    const point = value(await recovery.write({ name, capture: { ...capture, drafts: [] } }))
    const journal = path.join(recoveryDir(name), 'restoring.json')
    const unlink = fs.unlink.bind(fs)
    const interruption = vi.spyOn(fs, 'unlink').mockImplementation(async target => {
      if (target === journal) throw new Error('中断')
      await unlink(target)
    })
    expect(await recovery.resume({ name, id: point.id })).toMatchObject({ ok: false })
    expect(await pointIds(name, 'auto')).toHaveLength(0)
    interruption.mockRestore()
    expect(value(await recovery.resume({ name, id: point.id })).capture.document.meta.note).toBe('排练版')
    expect(value(await listHistory({ name })).filter(entry => entry.label === '恢复前备份')).toHaveLength(1)
    await expect(fs.stat(journal)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps a complete original file on a failed write and finishes an interrupted restore before reopening', async () => {
    const point = value(await recovery.backup({ name, capture }))
    const original = await fs.readFile(getProjectJsonPath(name), 'utf8')
    const rename = fs.rename.bind(fs)
    const breakPublish = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === getProjectJsonPath(name)) throw new Error('simulated publication failure')
      await rename(from, to)
    })
    expect(await recovery.restore({ name, id: point.id, asCopy: false })).toMatchObject({ ok: false })
    expect(await fs.readFile(getProjectJsonPath(name), 'utf8')).toBe(original)
    expect(await fs.readFile(path.join(recoveryDir(name), 'restoring.json'), 'utf8')).toBe(point.id)
    breakPublish.mockRestore()
    expect(value(await openProject({ name })).document.meta.note).toBe('排练版')
    expect(value(await recovery.latest({ name }))?.capture.drafts).toEqual(capture.drafts)
    await expect(fs.stat(path.join(recoveryDir(name), 'restoring.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('suppresses an older edit-only recovery after an explicit save of those edits', async () => {
    value(await recovery.write({ name, capture: { ...capture, drafts: [] } }))
    await writeProjectDocument(name, capture.document)
    expect(value(await recovery.latest({ name }))).toBeNull()
  })

  it('imports the exported point with its assets and editor drafts independently of the source folder', async () => {
    const point = value(await recovery.backup({ name, capture }))
    const archive = path.join(root, 'portable.yzproj')
    dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: archive })
    expect(value(await recovery.export({ name, id: point.id })).filePath).toBe(archive)
    await fs.rm(path.join(root, name), { recursive: true })
    dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [archive] })
    const imported = value(await importProject())
    expect((await readProjectDocument(imported.name)).meta.note).toBe('排练版')
    expect(await fs.readFile(model, 'utf8')).toBe('model')
    expect(value(await recovery.latest({ name }))?.capture.drafts).toEqual(capture.drafts)
    expect((await pointIds(name, 'manual')).length).toBe(0)
  })

  it('keeps the original and all its backups when an overwrite import cannot publish the replacement', async () => {
    const point = value(await recovery.backup({ name, capture }))
    const archive = path.join(root, 'portable.yzproj')
    dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: archive })
    value(await recovery.export({ name, id: point.id }))
    const original = await fs.readFile(getProjectJsonPath(name), 'utf8')
    dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [archive] })
    const rename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (path.basename(String(from)).startsWith('.import-') && to === path.join(root, name)) throw new Error('模拟覆盖失败')
      await rename(from, to)
    })
    expect(await importProject({ overwrite: true })).toMatchObject({ ok: false, code: 'IMPORT_FAILED' })
    expect(await fs.readFile(getProjectJsonPath(name), 'utf8')).toBe(original)
    expect(value(await recovery.read({ name, id: point.id })).capture.drafts).toEqual(capture.drafts)
  })
})
