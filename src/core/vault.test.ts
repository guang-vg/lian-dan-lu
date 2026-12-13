import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { todayStamp } from './entryEdit'
import {
  createEntry,
  ensureVaultInitialized,
  getVaultSubDirPath,
  moveEntryToTrash,
  resolveVaultPaths,
  restoreEntryFromTrash,
  updateEntry
} from './vault'

const createdDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'liandanlu-vault-'))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    createdDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

describe('ensureVaultInitialized', () => {
  it('creates open directory layout and seeds 3 starter entries on first run', async () => {
    const root = await makeTempDir()
    const snapshot = await ensureVaultInitialized(root)

    expect(snapshot.meta.schemaVersion).toBe(1)
    expect(snapshot.meta.seeded).toBe(true)
    expect(snapshot.entries).toHaveLength(3)
    expect(snapshot.entries.map((e) => e.id)).toEqual(['lib-1', 'lib-2', 'lib-3'])
    expect(snapshot.inboxCount).toBe(0)
    expect(snapshot.skillCount).toBe(0)

    const paths = resolveVaultPaths(root)
    const entryFiles = await readdir(paths.entriesDir)
    const mdFiles = await readdir(paths.markdownDir)
    expect(entryFiles.sort()).toEqual(['lib-1.json', 'lib-2.json', 'lib-3.json'])
    expect(mdFiles.sort()).toEqual(['lib-1.md', 'lib-2.md', 'lib-3.md'])

    const mdContent = await readFile(join(paths.markdownDir, 'lib-1.md'), 'utf-8')
    expect(mdContent).toContain('# Python 自动化脚本起手模板')
    expect(mdContent).not.toContain('内网代理地址')
  })

  it('never overwrites existing entries or re-seeds after user deletes starter entries', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    // Modify one entry and delete another, mimicking user activity.
    const lib1Path = join(paths.entriesDir, 'lib-1.json')
    const lib1 = JSON.parse(await readFile(lib1Path, 'utf-8')) as { title: string }
    lib1.title = '自定义修改后的标题'
    await writeFile(lib1Path, JSON.stringify(lib1, null, 2), 'utf-8')
    await unlink(join(paths.entriesDir, 'lib-2.json'))
    await unlink(join(paths.entriesDir, 'lib-3.json'))

    const second = await ensureVaultInitialized(root)
    expect(second.entries).toHaveLength(1)
    expect(second.entries[0]?.title).toBe('自定义修改后的标题')

    // Even if all entries are deleted, seeded=true prevents re-creating starters.
    await unlink(lib1Path)
    const third = await ensureVaultInitialized(root)
    expect(third.entries).toHaveLength(0)
  })

  it('skips malformed JSON files gracefully without crashing initialization', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    await writeFile(join(paths.entriesDir, 'broken.json'), '{not-valid-json', 'utf-8')

    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries).toHaveLength(3)
  })

  it('resolves whitelisted vault subdirectories safely', () => {
    const paths = resolveVaultPaths('C:\\VaultTest')
    expect(getVaultSubDirPath(paths, 'root')).toBe(paths.root)
    expect(getVaultSubDirPath(paths, 'inbox')).toBe(paths.inboxDir)
    expect(getVaultSubDirPath(paths, 'skills')).toBe(paths.skillsDir)
    expect(getVaultSubDirPath(paths, 'markdown')).toBe(paths.markdownDir)
    expect(getVaultSubDirPath(paths, 'trash')).toBe(paths.trashDir)
  })
})

describe('entry lifecycle: create, update, trash and restore', () => {
  it('creates an entry that survives a restart as JSON, Markdown and a v1 snapshot', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    const entry = await createEntry(root, {
      title: '双击闪退修复',
      kind: 'pitfall',
      topic: 'Windows 发给朋友',
      summary: '',
      body: '入口加 pause',
      privateNote: '只给自己看'
    })

    expect(entry.id).toMatch(/^lib-[a-z0-9-]+$/)
    expect(entry.version).toBe('v1')
    expect(entry.hits).toBe(0)
    expect(entry.outdated).toBe(false)
    expect(entry.summary).toBe('入口加 pause')

    const onDisk = JSON.parse(await readFile(join(paths.entriesDir, `${entry.id}.json`), 'utf-8'))
    expect(onDisk.title).toBe('双击闪退修复')
    expect(onDisk.privateNote).toBe('只给自己看')

    const md = await readFile(join(paths.markdownDir, `${entry.id}.md`), 'utf-8')
    expect(md).toContain('# 双击闪退修复')
    expect(md).not.toContain('只给自己看')
    expect(await readdir(join(paths.historyDir, entry.id))).toEqual(['v1.json'])

    // A fresh read (what the app does on every launch) still finds the entry, newest first.
    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries).toHaveLength(4)
    expect(snapshot.entries[0]?.id).toBe(entry.id)
    expect(snapshot.trash).toHaveLength(0)
  })

  it('rejects invalid drafts and unsafe ids without writing or deleting anything', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    await expect(createEntry(root, { title: '', body: '' })).rejects.toThrow('请输入标题')
    await expect(createEntry(root, { title: '有标题', topic: '专题', body: '' })).rejects.toThrow(
      '请输入可复用内容'
    )
    expect((await readdir(paths.entriesDir)).sort()).toEqual(['lib-1.json', 'lib-2.json', 'lib-3.json'])

    await expect(updateEntry(root, '../lib-1', { title: 'x' })).rejects.toThrow('条目编号无效')
    await expect(moveEntryToTrash(root, '..\\lib-1')).rejects.toThrow('条目编号无效')
    await expect(restoreEntryFromTrash(root, '../x')).rejects.toThrow('条目编号无效')
    await expect(updateEntry(root, 'missing', { title: 'x' })).rejects.toThrow('条目不存在或已被删除')
    await expect(moveEntryToTrash(root, 'missing')).rejects.toThrow('条目不存在或已被删除')
    expect((await readdir(paths.entriesDir)).sort()).toEqual(['lib-1.json', 'lib-2.json', 'lib-3.json'])
  })

  it('updates an entry, keeps the Markdown mirror in sync and preserves the original snapshot', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    const result = await updateEntry(root, 'lib-2', {
      title: '新标题',
      privateNote: '新备注',
      body: '新正文',
      outdated: true
    })

    expect(result.changed).toBe(true)
    expect(result.entry.title).toBe('新标题')
    expect(result.entry.outdated).toBe(true)
    expect(result.entry.updated).toBe(todayStamp())

    const md = await readFile(join(paths.markdownDir, 'lib-2.md'), 'utf-8')
    expect(md).toContain('# 新标题')
    expect(md).toContain('outdated: true')
    expect(md).not.toContain('新备注')

    const noop = await updateEntry(root, 'lib-2', { title: '新标题' })
    expect(noop.changed).toBe(false)

    const snapshotFile = JSON.parse(await readFile(join(paths.historyDir, 'lib-2', 'v2.json'), 'utf-8'))
    expect(snapshotFile.title).toBe('Windows 中文路径与工作目录避坑法则')
  })

  it('moves a deleted entry to trash and restores it completely', async () => {
    const root = await makeTempDir()
    const before = await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    const original = before.entries.find((e) => e.id === 'lib-1')

    const record = await moveEntryToTrash(root, 'lib-1')
    expect(record.entry).toEqual(original)
    expect(record.deletedAt).toBeTruthy()

    const afterDelete = await ensureVaultInitialized(root)
    expect(afterDelete.entries.map((e) => e.id)).toEqual(['lib-2', 'lib-3'])
    expect(afterDelete.trash.map((t) => t.entry.id)).toEqual(['lib-1'])
    expect(await readdir(paths.entriesDir)).not.toContain('lib-1.json')
    expect(await readdir(paths.markdownDir)).not.toContain('lib-1.md')

    const restored = await restoreEntryFromTrash(root, 'lib-1')
    expect(restored.ok).toBe(true)

    const afterRestore = await ensureVaultInitialized(root)
    expect(afterRestore.entries.find((e) => e.id === 'lib-1')).toEqual(original)
    expect(afterRestore.trash).toHaveLength(0)
    expect(await readFile(join(paths.markdownDir, 'lib-1.md'), 'utf-8')).toContain(
      '# Python 自动化脚本起手模板'
    )
    // The seed-time snapshot of the current version is kept through the delete, and the
    // in-entry version records come back untouched (asserted by the deep equality above).
    expect(await readdir(join(paths.historyDir, 'lib-1'))).toEqual(['v3.json'])
    expect(afterRestore.entries.find((e) => e.id === 'lib-1')?.history).toHaveLength(3)
  })

  it('never overwrites an existing entry when restoring from trash', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    await moveEntryToTrash(root, 'lib-3')

    // Simulate an entry with the same id reappearing in the library before the restore.
    await writeFile(
      join(paths.entriesDir, 'lib-3.json'),
      JSON.stringify({ id: 'lib-3', kind: 'doc', topic: 't', title: '同名新条目' }),
      'utf-8'
    )

    const result = await restoreEntryFromTrash(root, 'lib-3')
    expect(result).toEqual({ ok: false, reason: 'conflict' })
    expect(JSON.parse(await readFile(join(paths.entriesDir, 'lib-3.json'), 'utf-8')).title).toBe(
      '同名新条目'
    )
    expect(await readdir(paths.trashDir)).toContain('lib-3.json')

    expect(await restoreEntryFromTrash(root, 'never-deleted')).toEqual({
      ok: false,
      reason: 'not-found'
    })
  })

  it('skips malformed trash files and still lists real deletions', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    await writeFile(join(paths.trashDir, 'broken.json'), '{not-valid-json', 'utf-8')
    await writeFile(
      join(paths.trashDir, 'mismatch.json'),
      JSON.stringify({ entry: { id: 'other-id', kind: 'doc', topic: 't', title: 'x' }, deletedAt: '' }),
      'utf-8'
    )
    await moveEntryToTrash(root, 'lib-2')
    await moveEntryToTrash(root, 'lib-3')

    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries.map((e) => e.id)).toEqual(['lib-1'])
    expect(snapshot.trash.map((t) => t.entry.id).sort()).toEqual(['lib-2', 'lib-3'])
  })
})
