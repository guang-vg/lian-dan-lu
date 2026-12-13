import { mkdir, mkdtemp, readdir, readFile, rm, unlink, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { todayStamp } from './entryEdit'
import { CORE_SKILL_SLUG, parseSkillFile, slugifyTopic } from './skills'
import {
  acceptInboxDraft,
  addQueueFiles,
  condenseTopicSkill,
  createEntry,
  deleteSkill,
  ensureVaultInitialized,
  generateEntryFiles,
  getVaultSubDirPath,
  moveEntryToTrash,
  purgeInboxDraft,
  purgeQueueFile,
  readEntryVersion,
  readInboxState,
  readSkill,
  readSkillsState,
  recordEntryReuse,
  resolveVaultPaths,
  restoreCoreSkill,
  restoreEntryFromTrash,
  rollbackEntryVersion,
  saveEntryFile,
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
    // The built-in butler skill is part of a fresh vault (T-05).
    expect(snapshot.skillCount).toBe(1)

    const paths = resolveVaultPaths(root)
    const entryFiles = await readdir(paths.entriesDir)
    const mdFiles = await readdir(paths.markdownDir)
    expect(entryFiles.sort()).toEqual(['lib-1.json', 'lib-2.json', 'lib-3.json'])
    expect(mdFiles.sort()).toEqual(['lib-1.md', 'lib-2.md', 'lib-3.md'])

    const coreSkill = await readFile(
      join(paths.skillsDir, 'compound-vault-manager', 'SKILL.md'),
      'utf-8'
    )
    expect(coreSkill).toContain('name: compound-vault-manager')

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
    expect(getVaultSubDirPath(paths, 'queue')).toBe(paths.queueDir)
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

describe('template reuse: counting, single-file save and skeleton generation', () => {
  it('counts a reuse without changing the update date and keeps the Markdown mirror in sync', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    const first = await recordEntryReuse(root, 'lib-2')
    const second = await recordEntryReuse(root, 'lib-2')
    expect(first.hits).toBe(9)
    expect(second.hits).toBe(10)
    expect(second.updated).toBe('11-20')

    const onDisk = JSON.parse(await readFile(join(paths.entriesDir, 'lib-2.json'), 'utf-8'))
    expect(onDisk.hits).toBe(10)
    expect(await readFile(join(paths.markdownDir, 'lib-2.md'), 'utf-8')).toContain('hits: 10')

    await expect(recordEntryReuse(root, '../lib-2')).rejects.toThrow('条目编号无效')
    await expect(recordEntryReuse(root, 'missing')).rejects.toThrow('条目不存在或已被删除')
  })

  it('never loses a count when several reuses overlap', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)

    await Promise.all(Array.from({ length: 5 }, () => recordEntryReuse(root, 'lib-2')))

    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries.find((e) => e.id === 'lib-2')?.hits).toBe(13)
  })

  it('generates all files into an empty directory, remembers the fill-in values and counts one reuse', async () => {
    const root = await makeTempDir()
    const target = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    const vars = [
      { key: '项目名', value: '报销整理' },
      { key: '作者', value: '小周' },
      { key: '输出目录', value: 'out' }
    ]

    const { result, entry } = await generateEntryFiles(root, 'lib-1', vars, target)

    expect(result.created).toBe(3)
    expect(result.skipped).toBe(0)
    expect(entry.hits).toBe(10)
    expect(entry.vars).toEqual(vars)
    expect(await readFile(join(target, 'main.py'), 'utf-8')).toContain('【报销整理】运行完成 · 维护人：小周')
    expect(await readFile(join(target, 'README.md'), 'utf-8')).toContain('# 报销整理')

    const onDisk = JSON.parse(await readFile(join(paths.entriesDir, 'lib-1.json'), 'utf-8'))
    expect(onDisk.hits).toBe(10)
    expect(onDisk.vars).toEqual(vars)
    expect(onDisk.files).toHaveLength(3)
  })

  it('never overwrites existing files and counts no reuse when nothing was created', async () => {
    const root = await makeTempDir()
    const target = await makeTempDir()
    await ensureVaultInitialized(root)

    await writeFile(join(target, 'main.py'), '我的 main.py', 'utf-8')
    await writeFile(join(target, '启动.bat'), '我的启动', 'utf-8')
    await writeFile(join(target, 'README.md'), '我的说明', 'utf-8')

    const { result, entry } = await generateEntryFiles(root, 'lib-1', undefined, target)

    expect(result.created).toBe(0)
    expect(result.skipped).toBe(3)
    expect(result.outcomes.every((o) => o.reason === '已存在同名文件，未覆盖')).toBe(true)
    expect(entry.hits).toBe(9)
    expect(await readFile(join(target, 'main.py'), 'utf-8')).toBe('我的 main.py')
    expect(await readFile(join(target, '启动.bat'), 'utf-8')).toBe('我的启动')
    expect(await readFile(join(target, 'README.md'), 'utf-8')).toBe('我的说明')
  })

  it('rejects invalid generation requests without touching the vault or the target directory', async () => {
    const root = await makeTempDir()
    const target = await makeTempDir()
    await ensureVaultInitialized(root)

    await expect(generateEntryFiles(root, 'lib-1', undefined, 'relative/dir')).rejects.toThrow(
      '请选择有效的生成目录'
    )
    await expect(generateEntryFiles(root, '../lib-1', undefined, target)).rejects.toThrow('条目编号无效')
    await expect(generateEntryFiles(root, 'lib-2', undefined, target)).rejects.toThrow(
      '这条经验不是多文件模板，请改用「保存文件」'
    )
    await expect(generateEntryFiles(root, 'lib-1', [{ key: 'a', value: 1 }], target)).rejects.toThrow(
      '填空变量格式无效'
    )
    await expect(generateEntryFiles(root, 'missing', undefined, target)).rejects.toThrow(
      '条目不存在或已被删除'
    )

    expect(await readdir(target)).toEqual([])
    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries.find((e) => e.id === 'lib-1')?.hits).toBe(9)
  })

  it('saves a single rendered segment and counts one reuse', async () => {
    const root = await makeTempDir()
    const target = await makeTempDir()
    await ensureVaultInitialized(root)

    const card = await saveEntryFile(root, 'lib-3', { targetPath: join(target, '速通卡.md') })
    expect(card.fileName).toBe('速通卡.md')
    expect(card.unfilled).toEqual([])
    expect(await readFile(card.path, 'utf-8')).toContain(
      '# 《DeepSeek Harness 自定义 Skill》速通卡（2026-12-13）'
    )
    expect(card.entry.hits).toBe(6)

    const bat = await saveEntryFile(root, 'lib-1', {
      fileIndex: 1,
      targetPath: join(target, 'run.bat')
    })
    expect(await readFile(bat.path, 'utf-8')).toContain('chcp 65001')
    expect(bat.entry.hits).toBe(10)

    await expect(
      saveEntryFile(root, 'lib-1', { fileIndex: 9, targetPath: join(target, 'x.txt') })
    ).rejects.toThrow('要保存的文件不存在')
    await expect(saveEntryFile(root, 'lib-3', { targetPath: 'not-absolute.md' })).rejects.toThrow(
      '请选择有效的保存位置'
    )
  })

  it('keeps the placeholder of an unfilled variable in the saved file and reports it', async () => {
    const root = await makeTempDir()
    const target = await makeTempDir()
    await ensureVaultInitialized(root)

    const saved = await saveEntryFile(root, 'lib-3', {
      vars: [
        { key: '学习主题', value: '' },
        { key: '日期', value: '2026-12-13' }
      ],
      targetPath: join(target, 'card.md')
    })

    expect(saved.unfilled).toEqual(['学习主题'])
    expect(await readFile(saved.path, 'utf-8')).toContain('# 《{{学习主题}}》速通卡（2026-12-13）')
  })
})

describe('AI inbox: drafts delivered by an Agent', () => {
  it('lists readable drafts and unreadable files, newest first', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    const now = Date.now()

    await writeFile(
      join(paths.inboxDir, 'older.json'),
      JSON.stringify({ title: '旧草稿', body: '旧正文', agent: 'A' }),
      'utf-8'
    )
    await writeFile(
      join(paths.inboxDir, 'newer.md'),
      '---\ntitle: 新草稿\ntopic: 专题\n---\n新正文',
      'utf-8'
    )
    await writeFile(join(paths.inboxDir, 'broken.json'), '{oops', 'utf-8')
    await writeFile(join(paths.inboxDir, 'notes.pdf'), 'x', 'utf-8')

    const stamp = async (name: string, secondsAgo: number): Promise<void> => {
      const when = new Date(now - secondsAgo * 1000)
      await utimes(join(paths.inboxDir, name), when, when)
    }
    await stamp('newer.md', 10)
    await stamp('broken.json', 30)
    await stamp('older.json', 60)

    const state = await readInboxState(root)
    expect(state.inbox.map((item) => item.fileName)).toEqual([
      'newer.md',
      'broken.json',
      'older.json'
    ])
    expect(state.inbox[0]).toMatchObject({
      ok: true,
      format: 'markdown',
      draft: { title: '新草稿', topic: '专题', body: '新正文' }
    })
    expect(state.inbox[1]).toMatchObject({ ok: false, reason: '不是有效的 JSON 格式' })
    expect(state.inbox[2]).toMatchObject({ ok: true, format: 'json', meta: { agent: 'A' } })
    expect(state.queue).toEqual([])
    expect((await ensureVaultInitialized(root)).inboxCount).toBe(3)
  })

  it('turns a draft into a real entry and removes the draft file', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    await writeFile(
      join(paths.inboxDir, 'draft.json'),
      JSON.stringify({
        title: '双击闪退修复',
        kind: 'pitfall',
        topic: 'Windows 发给朋友',
        summary: '入口加 pause',
        body: '入口加 pause',
        privateNote: '只给自己看',
        agent: 'DeepSeek Harness'
      }),
      'utf-8'
    )

    const { entry, removed } = await acceptInboxDraft(root, 'draft.json')
    expect(removed).toBe(true)
    expect(entry).toMatchObject({
      version: 'v1',
      hits: 0,
      outdated: false,
      title: '双击闪退修复',
      topic: 'Windows 发给朋友',
      summary: '入口加 pause',
      body: '入口加 pause',
      privateNote: '只给自己看'
    })
    expect(entry.history[0]).toMatchObject({
      ver: 'v1',
      note: '由 DeepSeek Harness 投递草稿转正'
    })
    expect(await readdir(paths.inboxDir)).not.toContain('draft.json')

    const onDisk = JSON.parse(await readFile(join(paths.entriesDir, `${entry.id}.json`), 'utf-8'))
    expect(onDisk.title).toBe('双击闪退修复')
    const md = await readFile(join(paths.markdownDir, `${entry.id}.md`), 'utf-8')
    expect(md).toContain('# 双击闪退修复')
    expect(md).not.toContain('只给自己看')
    expect(await readdir(join(paths.historyDir, entry.id))).toEqual(['v1.json'])

    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries).toHaveLength(4)
    expect(snapshot.entries[0]?.id).toBe(entry.id)
    expect(snapshot.inboxCount).toBe(0)
  })

  it('accepts a multi-file template draft with fill-in variables', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    await writeFile(
      join(paths.inboxDir, 'skeleton.json'),
      JSON.stringify({
        title: '脚本骨架',
        kind: 'template',
        topic: 'Windows 发给朋友',
        files: [
          { name: 'main.py', content: 'print("{{项目名}}")' },
          { name: 'README.md', content: '# {{项目名}}' }
        ],
        vars: [{ key: '项目名', value: '报销' }]
      }),
      'utf-8'
    )

    const { entry } = await acceptInboxDraft(root, 'skeleton.json')
    expect(entry.files).toEqual([
      { name: 'main.py', content: 'print("{{项目名}}")' },
      { name: 'README.md', content: '# {{项目名}}' }
    ])
    expect(entry.vars).toEqual([{ key: '项目名', value: '报销' }])
    expect(entry.body).toBeUndefined()
    expect(entry.history[0].note).toBe('由 AI 收件箱草稿转正')
    expect(await readFile(join(paths.markdownDir, `${entry.id}.md`), 'utf-8')).toContain('## 模板文件')
  })

  it('refuses unreadable drafts, missing files and unsafe names without touching the library', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    await writeFile(join(paths.inboxDir, 'broken.json'), '{oops', 'utf-8')

    await expect(acceptInboxDraft(root, 'broken.json')).rejects.toThrow(
      '无法收入：不是有效的 JSON 格式'
    )
    await expect(acceptInboxDraft(root, 'missing.json')).rejects.toThrow(
      '这条草稿已被处理或已不存在'
    )
    await expect(acceptInboxDraft(root, '../draft.json')).rejects.toThrow('草稿文件名无效')
    await expect(acceptInboxDraft(root, 'notes.pdf')).rejects.toThrow('草稿文件名无效')

    expect((await readdir(paths.entriesDir)).sort()).toEqual([
      'lib-1.json',
      'lib-2.json',
      'lib-3.json'
    ])
    expect(await readdir(paths.inboxDir)).toEqual(['broken.json'])
  })

  it('permanently deletes a discarded draft and reports a missing one', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    await writeFile(
      join(paths.inboxDir, 'a.json'),
      JSON.stringify({ title: 'a', body: 'a' }),
      'utf-8'
    )

    expect(await purgeInboxDraft(root, 'a.json')).toBe(true)
    expect(await readdir(paths.inboxDir)).not.toContain('a.json')
    expect(await purgeInboxDraft(root, 'a.json')).toBe(false)
    await expect(purgeInboxDraft(root, '../a.json')).rejects.toThrow('草稿文件名无效')
  })
})

describe('digest queue: documents dropped in for an Agent', () => {
  it('copies files into the queue and never overwrites an existing one', async () => {
    const root = await makeTempDir()
    const src = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    await writeFile(join(src, 'a.md'), 'A 内容', 'utf-8')
    await writeFile(join(src, 'b.txt'), 'B 内容', 'utf-8')
    await mkdir(join(src, '文件夹'))
    await writeFile(join(paths.queueDir, 'b.txt'), '队列里已有的 b', 'utf-8')

    const outcomes = await addQueueFiles(root, [
      join(src, 'a.md'),
      join(src, 'b.txt'),
      join(src, '文件夹'),
      'relative.md',
      join(src, 'missing.md')
    ])

    expect(outcomes).toEqual([
      { name: 'a.md', status: 'added' },
      { name: 'b.txt', status: 'skipped', reason: '已存在同名文件，未覆盖' },
      { name: '文件夹', status: 'skipped', reason: '暂不支持文件夹，请拖入文件' },
      { name: 'relative.md', status: 'failed', reason: '不是有效的文件路径' },
      { name: 'missing.md', status: 'failed', reason: '找不到这个文件' }
    ])
    expect(await readFile(join(paths.queueDir, 'a.md'), 'utf-8')).toBe('A 内容')
    expect(await readFile(join(paths.queueDir, 'b.txt'), 'utf-8')).toBe('队列里已有的 b')

    const state = await readInboxState(root)
    expect(state.queue.map((item) => item.fileName)).toEqual(['a.md', 'b.txt'])
    expect(state.inbox).toEqual([])
  })

  it('skips oversized files and rejects malformed requests', async () => {
    const root = await makeTempDir()
    const src = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    const big = join(src, 'big.bin')
    await writeFile(big, Buffer.alloc(5 * 1024 * 1024 + 1))

    expect(await addQueueFiles(root, [big])).toEqual([
      { name: 'big.bin', status: 'skipped', reason: '文件超过 5 MB，未加入' }
    ])
    await expect(addQueueFiles(root, 'not-an-array')).rejects.toThrow('文件列表无效')
    await expect(
      addQueueFiles(
        root,
        Array.from({ length: 201 }, () => join(src, 'a.md'))
      )
    ).rejects.toThrow('一次最多加入 200 个文件')
    expect(await addQueueFiles(root, [])).toEqual([])
    expect(await readdir(paths.queueDir)).toEqual([])
  })

  it('permanently removes a queued document and reports a missing one', async () => {
    const root = await makeTempDir()
    const src = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    await writeFile(join(src, 'a.md'), 'A', 'utf-8')
    await addQueueFiles(root, [join(src, 'a.md')])

    expect(await purgeQueueFile(root, 'a.md')).toBe(true)
    expect(await readdir(paths.queueDir)).not.toContain('a.md')
    expect(await purgeQueueFile(root, 'a.md')).toBe(false)
    await expect(purgeQueueFile(root, '../a.md')).rejects.toThrow('文件名无效')
  })
})

describe('version history: snapshots and one-click rollback', () => {
  it('stores a snapshot for every new version and restores an older one exactly', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    const edited = await updateEntry(root, 'lib-2', { title: '改过的标题', body: '改过的正文' })
    expect(edited.entry.version).toBe('v3')
    expect(edited.entry.history[0]).toMatchObject({ ver: 'v3', note: '编辑：标题、正文' })
    expect((await readdir(join(paths.historyDir, 'lib-2'))).sort()).toEqual(['v2.json', 'v3.json'])

    const before = await readEntryVersion(root, 'lib-2', 'v2')
    expect(before).toMatchObject({ id: 'lib-2', title: 'Windows 中文路径与工作目录避坑法则' })
    expect(before?.body).toContain('【触发场景】')
    expect(await readEntryVersion(root, 'lib-2', 'v3')).toEqual(edited.entry)

    const rolled = await rollbackEntryVersion(root, 'lib-2', 'v2')
    expect(rolled).toMatchObject({
      version: 'v4',
      title: 'Windows 中文路径与工作目录避坑法则',
      updated: todayStamp(),
      hits: 8
    })
    expect(rolled.body).toBe(before?.body)
    expect(rolled.history.map((item) => item.ver)).toEqual(['v4', 'v3', 'v2', 'v1'])
    expect(rolled.history[0].note).toBe('退回自 v2')

    // The version rolled back from is still restorable.
    const forward = await rollbackEntryVersion(root, 'lib-2', 'v3')
    expect(forward).toMatchObject({ version: 'v5', title: '改过的标题', body: '改过的正文' })

    const onDisk = JSON.parse(await readFile(join(paths.entriesDir, 'lib-2.json'), 'utf-8'))
    expect(onDisk.version).toBe('v5')
    expect(await readFile(join(paths.markdownDir, 'lib-2.md'), 'utf-8')).toContain('# 改过的标题')
    expect((await readdir(join(paths.historyDir, 'lib-2'))).sort()).toEqual([
      'v2.json',
      'v3.json',
      'v4.json',
      'v5.json'
    ])
  })

  it('does not create a version for fill-in values, reuse counts or the outdated flag', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    await updateEntry(root, 'lib-1', { vars: [{ key: '项目名', value: 'X' }] })
    await recordEntryReuse(root, 'lib-1')
    await updateEntry(root, 'lib-1', { outdated: true })

    const snapshot = await ensureVaultInitialized(root)
    const entry = snapshot.entries.find((item) => item.id === 'lib-1')
    expect(entry?.version).toBe('v3')
    expect(entry?.history).toHaveLength(3)
    expect(entry?.hits).toBe(10)
    expect(entry?.outdated).toBe(true)
    expect(await readdir(join(paths.historyDir, 'lib-1'))).toEqual(['v3.json'])
  })

  it('restores a multi-file template version file by file', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)

    const edited = await updateEntry(root, 'lib-1', {
      fileIndex: 1,
      fileContent: '@echo off\nrem 改过'
    })
    expect(edited.entry.version).toBe('v4')

    const rolled = await rollbackEntryVersion(root, 'lib-1', 'v3')
    expect(rolled.version).toBe('v5')
    expect(rolled.files).toHaveLength(3)
    expect(rolled.files?.[1].content).toContain('chcp 65001')
    expect(rolled.files?.[1].content).not.toContain('rem 改过')
    expect(rolled.files?.[0].content).toBe(edited.entry.files?.[0].content)
  })

  it('rejects unknown versions, missing snapshots and unsafe ids', async () => {
    const root = await makeTempDir()
    const before = await ensureVaultInitialized(root)
    const original = before.entries.find((entry) => entry.id === 'lib-2')

    await expect(readEntryVersion(root, 'lib-2', 'v9')).resolves.toBeNull()
    await expect(readEntryVersion(root, 'lib-2', '../v2')).rejects.toThrow('版本号无效')
    await expect(readEntryVersion(root, '../lib-2', 'v2')).rejects.toThrow('条目编号无效')
    await expect(rollbackEntryVersion(root, 'lib-2', 'v1')).rejects.toThrow(
      '没有找到 v1 的内容快照，无法退回'
    )
    await expect(rollbackEntryVersion(root, 'lib-2', 'v0')).rejects.toThrow('版本号无效')
    await expect(rollbackEntryVersion(root, 'missing', 'v1')).rejects.toThrow('条目不存在或已被删除')
    await expect(rollbackEntryVersion(root, 'lib-2', 'v2')).rejects.toThrow(
      '当前内容已经和这个版本一致，无需退回'
    )

    const after = await ensureVaultInitialized(root)
    expect(after.entries.find((entry) => entry.id === 'lib-2')).toEqual(original)
  })
})

describe('skills: built-in butler skill and one-click condensing', () => {
  const TOPIC = 'Windows 发给朋友'
  const coreFile = (root: string): string =>
    join(resolveVaultPaths(root).skillsDir, CORE_SKILL_SLUG, 'SKILL.md')

  it('ships the built-in butler skill, never overwrites it and can restore it on request', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)

    const builtIn = await readFile(coreFile(root), 'utf-8')
    expect(builtIn).toContain('name: compound-vault-manager')
    expect(builtIn).toContain(resolveVaultPaths(root).inboxDir)

    const state = await readSkillsState(root)
    expect(state.minEntries).toBe(2)
    expect(state.skills).toHaveLength(1)
    expect(state.skills[0]).toMatchObject({
      slug: CORE_SKILL_SLUG,
      name: CORE_SKILL_SLUG,
      builtin: true,
      topic: '',
      ok: true
    })
    expect(state.skills[0]?.description).toContain('经验管家')

    // A hand-edited built-in file is left alone, and the list says why it cannot be read.
    await writeFile(coreFile(root), '我自己改过的内容', 'utf-8')
    await ensureVaultInitialized(root)
    expect(await readFile(coreFile(root), 'utf-8')).toBe('我自己改过的内容')
    const edited = await readSkillsState(root)
    expect(edited.skills[0]).toMatchObject({ ok: false, reason: 'SKILL.md 开头缺少 name 说明' })

    const restored = await restoreCoreSkill(root)
    expect(restored.ok).toBe(true)
    expect(restored.content).toBe(builtIn)
    expect(await readFile(coreFile(root), 'utf-8')).toBe(builtIn)
  })

  it('condenses a mature topic into a standard SKILL.md and lists it', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    const slug = slugifyTopic(TOPIC)

    const before = await readSkillsState(root)
    expect(before.topics.map((topic) => topic.topic)).toEqual([TOPIC, '学习复盘'])
    expect(before.topics[0]).toMatchObject({ valid: 2, ready: true, missing: 0, condensed: false })
    expect(before.topics[1]).toMatchObject({ valid: 1, ready: false, missing: 1 })

    await expect(condenseTopicSkill(root, '学习复盘')).rejects.toThrow('还差 1 条有效经验')

    const { skill, created } = await condenseTopicSkill(root, TOPIC)
    expect(created).toBe(true)
    expect(skill.slug).toBe(slug)
    expect(skill.path).toBe(join(paths.skillsDir, slug, 'SKILL.md'))
    expect(skill.ok).toBe(true)
    expect(skill.topic).toBe(TOPIC)
    expect(skill.entryCount).toBe(2)

    const onDisk = await readFile(skill.path, 'utf-8')
    expect(onDisk).toBe(skill.content)
    expect(parseSkillFile(onDisk)).toMatchObject({ ok: true, name: slug, topic: TOPIC })
    expect(onDisk).toContain('Python 自动化脚本起手模板')
    expect(onDisk).toContain('Windows 中文路径与工作目录避坑法则')
    expect(onDisk).toContain('## 来源与更新')
    // A skill is shared with Agents, so a private note must never end up in it.
    expect(onDisk).not.toContain('内网代理地址')

    const after = await readSkillsState(root)
    expect(after.skills.map((item) => item.slug)).toEqual([CORE_SKILL_SLUG, slug])
    expect(after.topics[0]).toMatchObject({ condensed: true, slug })
    expect((await ensureVaultInitialized(root)).skillCount).toBe(2)
    expect((await readSkill(root, slug)).content).toBe(onDisk)
  })

  it('re-condensing refreshes the same file and leaves outdated entries out', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const slug = slugifyTopic(TOPIC)

    const first = await condenseTopicSkill(root, TOPIC)
    await updateEntry(root, 'lib-2', { body: '改过的新正文' })
    const second = await condenseTopicSkill(root, TOPIC)
    expect(second.created).toBe(false)
    expect(second.skill.path).toBe(first.skill.path)
    expect(second.skill.content).toContain('改过的新正文')
    expect((await readdir(resolveVaultPaths(root).skillsDir)).sort()).toEqual(
      [CORE_SKILL_SLUG, slug].sort()
    )

    await updateEntry(root, 'lib-2', { outdated: true })
    const third = await condenseTopicSkill(root, TOPIC)
    expect(third.skill.entryCount).toBe(1)
    expect(third.skill.content).not.toContain('Windows 中文路径与工作目录避坑法则')
    expect(third.skill.content).toContain('另有 1 条已标失效，未纳入')

    // With nothing valid left the existing file stays exactly as it was.
    await updateEntry(root, 'lib-1', { outdated: true })
    await expect(condenseTopicSkill(root, TOPIC)).rejects.toThrow('还没有有效经验')
    expect(await readFile(third.skill.path, 'utf-8')).toBe(third.skill.content)
  })

  it('never overwrites a skill that belongs to something else', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    const slug = slugifyTopic(TOPIC)
    const handMade = '---\nname: windows-x\ndescription: 手写的技能\n---\n\n手写内容'
    await mkdir(join(paths.skillsDir, slug), { recursive: true })
    await writeFile(join(paths.skillsDir, slug, 'SKILL.md'), handMade, 'utf-8')

    await expect(condenseTopicSkill(root, TOPIC)).rejects.toThrow('已被另一个 Skill 占用')
    expect(await readFile(join(paths.skillsDir, slug, 'SKILL.md'), 'utf-8')).toBe(handMade)

    const state = await readSkillsState(root)
    expect(state.skills.find((item) => item.slug === slug)).toMatchObject({
      name: 'windows-x',
      topic: '',
      description: '手写的技能'
    })
    expect(state.topics[0]?.condensed).toBe(false)
  })

  it('deletes a skill without touching the built-in one or hand-added files', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    const slug = slugifyTopic(TOPIC)
    await condenseTopicSkill(root, TOPIC)
    await writeFile(join(paths.skillsDir, slug, '我的补充.txt'), '别删我', 'utf-8')

    await expect(deleteSkill(root, CORE_SKILL_SLUG)).rejects.toThrow('不能删除')
    expect(await readFile(coreFile(root), 'utf-8')).toContain('经验管家')

    expect(await deleteSkill(root, slug)).toBe(true)
    expect(await readdir(join(paths.skillsDir, slug))).toEqual(['我的补充.txt'])
    expect(await readFile(join(paths.skillsDir, slug, '我的补充.txt'), 'utf-8')).toBe('别删我')
    expect(await deleteSkill(root, slug)).toBe(false)

    const state = await readSkillsState(root)
    expect(state.skills.map((item) => item.slug)).toEqual([CORE_SKILL_SLUG])
    expect(state.topics[0]?.condensed).toBe(false)
    expect((await ensureVaultInitialized(root)).skillCount).toBe(1)
  })

  it('rejects unknown topics, unsafe names and missing skills without writing anything', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    await expect(condenseTopicSkill(root, '  ')).rejects.toThrow('请选择要凝练的专题')
    await expect(condenseTopicSkill(root, '不存在的专题')).rejects.toThrow('还没有有效经验')
    await expect(condenseTopicSkill(root, 'x'.repeat(41))).rejects.toThrow('专题请控制在 40 字以内')
    await expect(readSkill(root, '../compound-vault-manager')).rejects.toThrow('Skill 名称无效')
    await expect(readSkill(root, 'missing-skill')).rejects.toThrow('这个 Skill 不存在或已被删除')
    await expect(deleteSkill(root, '../x')).rejects.toThrow('Skill 名称无效')

    expect(await readdir(paths.skillsDir)).toEqual([CORE_SKILL_SLUG])
    expect(await readdir(paths.entriesDir)).toHaveLength(3)
  })
})
