import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/opt/yz/yzapp.exe', getVersion: () => '2.3.0' },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog,
  ipcMain: { handle: vi.fn() },
}))

vi.mock('../shared/project/project-format', async (importOriginal) => ({
  ...await importOriginal<typeof import('../shared/project/project-format')>(),
  PROJECT_FORMAT_VERSION: 2,
}))

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-format-'))
process.env.YZ_PROJECT_ROOT = tmpRoot

const service = await import('../electron/main/project/service')
const history = await import('../electron/main/project/history')
const { exportProject, importProject } = await import('../electron/main/project/pack')

const { createEmptyDocument } = await import('../electron/main/project/empty-document')

const doc = (name: string, schemaVersion: string) => {
  const document = createEmptyDocument({ id: `id-${name}`, name, author: 'op' })
  document.schemaVersion = schemaVersion
  document.meta.createdAt = '2026-01-01T00:00:00.000Z'
  document.meta.modifiedAt = '2026-01-02T00:00:00.000Z'
  document.setup.plcs = [{ id: 14, ip: '127.0.0.1', masterTypeId: 'AC802_0' }]
  return document
}

const withoutChannelPlacement = (name: string, placement: { entryId?: string; channelIndex?: number } = {}) => {
  const document = doc(name, '2')
  document.motion.programs = [{ id: 'p', name: '节目', chapters: [
    { id: 'c', name: '章节', items: [{ kind: 'sequence', refId: 1, ...placement }] },
  ] }]
  return document
}

const projectJson = (name: string) => path.join(tmpRoot, name, 'project.json')

const writeRaw = async (name: string, text: string) => {
  await fs.mkdir(path.join(tmpRoot, name), { recursive: true })
  await fs.writeFile(projectJson(name), text, 'utf8')
}

const writeDoc = async (name: string, schemaVersion: string) =>
  writeRaw(name, JSON.stringify(doc(name, schemaVersion), null, 2))

const unwrap = <T>(result: { ok: true; data: T } | { ok: false; code: string; message: string }): T => {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  return result.data
}

beforeEach(async () => {
  await service.closeProject()
  for (const entry of await fs.readdir(tmpRoot)) {
    await fs.rm(path.join(tmpRoot, entry), { recursive: true, force: true })
  }
})

afterAll(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true })
  delete process.env.YZ_PROJECT_ROOT
})

describe('project list', () => {
  it('starts empty and lists only the project created by the operator', async () => {
    expect(unwrap(await service.listProjects())).toEqual([])
    expect(await fs.readdir(tmpRoot)).toEqual([])
    unwrap(await service.createProject({ name: '新工程', author: 'operator' }))
    expect(unwrap(await service.listProjects()).map((entry) => entry.name)).toEqual(['新工程'])
    const { document } = unwrap(await service.openProject({ name: '新工程' }))
    expect(document.setup).toMatchObject({ plcs: [], motors: [], controlledObjects: [] })
    expect(document.motion).toMatchObject({ programs: [], actionSequences: [] })
  })

  it('lists every project with whether this version can open it', async () => {
    await writeDoc('cur', '2')
    await writeDoc('old', '1')
    await writeDoc('new', '3')
    await writeRaw('bad', '{ not json')
    await fs.mkdir(path.join(tmpRoot, 'not-a-project'))
    await writeDoc('.ha-incoming', '2')

    const byName = new Map(unwrap(await service.listProjects()).map((s) => [s.name, s]))

    expect([...byName.keys()].sort()).toEqual(['bad', 'cur', 'new', 'old'])
    expect(byName.get('cur')).toMatchObject({ compat: 'ok', formatVersion: 2, schemaVersion: '2' })
    expect(byName.get('cur')?.compatMessage).toBeUndefined()
    expect(byName.get('old')).toMatchObject({
      compat: 'invalid',
      formatVersion: 1,
      schemaVersion: '1',
      deviceCount: 1,
    })
    expect(byName.get('old')?.compatMessage).toContain('v1')
    // 版本过高的照样显示名称、时间、数量
    expect(byName.get('new')).toMatchObject({
      compat: 'too-new',
      formatVersion: 3,
      id: 'id-new',
      author: 'op',
      modifiedAt: '2026-01-02T00:00:00.000Z',
      controlledObjectCount: 0,
    })
    expect(byName.get('new')?.compatMessage).toContain('更高版本')
    expect(byName.get('bad')).toMatchObject({ compat: 'invalid', formatVersion: null, id: 'folder:bad' })
    expect(byName.get('bad')?.compatMessage).toContain('无法读取')
  })
})

describe('open and save', () => {
  it('refuses projects saved by a newer version', async () => {
    await writeDoc('new', '3')
    const result = await service.openProject({ name: 'new' })
    expect(result).toMatchObject({ ok: false, code: 'SCHEMA_TOO_NEW' })
    expect(!result.ok && result.message).toContain('工程「new」')
    expect(service.getCurrentProjectName()).toBeNull()
  })

  it('reports unreadable projects with their own code', async () => {
    await writeRaw('bad', '{"schemaVersion":"what"}')
    expect(await service.openProject({ name: 'bad' })).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' })
  })

  it('rejects an old file without changing the current project or either file', async () => {
    await writeDoc('cur', '2')
    unwrap(await service.openProject({ name: 'cur' }))
    await writeDoc('older', '1')
    const original = await fs.readFile(projectJson('older'), 'utf8')

    expect(await service.openProject({ name: 'older' })).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' })
    expect(service.getCurrentProjectName()).toBe('cur')
    expect(await fs.readFile(projectJson('older'), 'utf8')).toBe(original)
  })

  it('rejects channel-less entries on save or restore without changing the existing project', async () => {
    await writeDoc('stage', '2')
    unwrap(await service.openProject({ name: 'stage' }))
    const original = await fs.readFile(projectJson('stage'), 'utf8')
    const malformed = withoutChannelPlacement('stage')
    expect(await service.saveProject({ document: malformed })).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' })
    await fs.writeFile(path.join(tmpRoot, 'stage', 'History', 'bad.json'), JSON.stringify(malformed))
    const result = await history.restoreHistory({ historyId: 'bad' })
    expect(result).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' })
    expect(!result.ok && result.message).toContain('items[0].channelIndex')
    expect(await fs.readFile(projectJson('stage'), 'utf8')).toBe(original)
    expect(unwrap(await history.listHistory({ name: 'stage' }))).toEqual([])
  })

  it('rejects a numeric schemaVersion instead of rewriting it', async () => {
    const raw = JSON.stringify({ ...doc('numeric', '2'), schemaVersion: 2 })
    await writeRaw('numeric', raw)
    expect(await service.openProject({ name: 'numeric' })).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' })
    expect(await fs.readFile(projectJson('numeric'), 'utf8')).toBe(raw)
  })

  it('saves and copies the current format without creating history entries', async () => {
    await writeDoc('cur', '2')
    const { document } = unwrap(await service.openProject({ name: 'cur' }))
    document.meta.note = '联排'
    unwrap(await service.saveProject({ document }))
    const original = await fs.readFile(projectJson('cur'), 'utf8')
    expect(unwrap(await history.listHistory({ name: 'cur' }))).toEqual([])
    unwrap(await service.saveProjectAs({ newName: 'copy' }))
    expect(JSON.parse(await fs.readFile(projectJson('copy'), 'utf8'))).toMatchObject({
      schemaVersion: '2', meta: { name: 'copy', note: '联排' },
    })
    expect(await fs.readFile(projectJson('cur'), 'utf8')).toBe(original)
  })

  it.each([
    ['an older schema', () => doc('stage', '1')],
    ['a missing entry ID', () => withoutChannelPlacement('stage', { channelIndex: 0 })],
    ['a missing channel index', () => withoutChannelPlacement('stage', { entryId: 'a' })],
  ] as const)('rejects a package with %s before overwriting the project', async (_case, build) => {
    await writeRaw('stage', JSON.stringify(build()))
    const filePath = path.join(tmpRoot, 'stage.yzproj')
    dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath })
    unwrap(await exportProject({ name: 'stage' }))
    await writeDoc('stage', '2')
    const original = await fs.readFile(projectJson('stage'), 'utf8')
    dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [filePath] })
    expect(await importProject({ overwrite: true })).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' })
    expect(await fs.readFile(projectJson('stage'), 'utf8')).toBe(original)
  })
})

describe('history restore across formats', () => {
  const addSnapshot = async (project: string, id: string, schemaVersion: string) => {
    await fs.mkdir(path.join(tmpRoot, project, 'History'), { recursive: true })
    await fs.writeFile(
      path.join(tmpRoot, project, 'History', `${id}.json`),
      JSON.stringify(doc(project, schemaVersion)),
    )
    const indexPath = path.join(tmpRoot, project, 'History', 'index.json')
    const index = JSON.parse(await fs.readFile(indexPath, 'utf8').catch(() => '[]'))
    index.unshift({ id, label: id, createdAt: '2026-01-01T00:00:00.000Z' })
    await fs.writeFile(indexPath, JSON.stringify(index))
  }

  it('restores a project this version cannot open, without opening it', async () => {
    await writeDoc('new', '3')
    const tooNewText = await fs.readFile(projectJson('new'), 'utf8')
    await addSnapshot('new', 'manual', '2')

    const restored = unwrap(await history.restoreHistory({ historyId: 'manual', name: 'new' }))

    expect(restored.schemaVersion).toBe('2')
    expect(unwrap(await service.listProjects())[0]).toMatchObject({ name: 'new', compat: 'ok' })
    // 恢复前把版本过高的原文件原样备份了
    const entries = unwrap(await history.listHistory({ name: 'new' }))
    const autoBackup = entries.find((e) => e.label === 'auto-before-restore')
    expect(autoBackup?.author).toBe('op')
    expect(await fs.readFile(path.join(tmpRoot, 'new', 'History', `${autoBackup?.id}.json`), 'utf8')).toBe(
      tooNewText,
    )
  })

  it.each([['1', 'INVALID_DOCUMENT'], ['3', 'SCHEMA_TOO_NEW']])('refuses a v%s snapshot before modifying any files', async (version, code) => {
    await writeDoc('cur', '2')
    await addSnapshot('cur', 'incompatible', version)
    unwrap(await service.openProject({ name: 'cur' }))

    const result = await history.restoreHistory({ historyId: 'incompatible' })

    expect(result).toMatchObject({ ok: false, code })
    expect(unwrap(await history.listHistory({ name: 'cur' }))).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(projectJson('cur'), 'utf8')).schemaVersion).toBe('2')
  })
})
