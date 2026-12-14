import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { PACK_FORMAT, PACK_FORMAT_VERSION } from './pack'
import { CORE_SKILL_SLUG } from './skills'
import type { PackDocument, VaultEntry } from './types'
import {
  condenseTopicSkill,
  createEntry,
  ensureVaultInitialized,
  exportPack,
  importPack,
  moveEntryToTrash,
  previewPack,
  readEntry,
  readSkill,
  resolveVaultPaths,
  restoreEntryFromTrash,
  updateEntry
} from './vault'

const TOPIC = 'Windows 发给朋友'
const TOPIC_SLUG = 'windows-eb4b49'
const SECRET = '内网代理 10.0.0.1，仅自己看'
const createdDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'liandanlu-pack-'))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    createdDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

async function makeVault(): Promise<string> {
  const root = join(await makeTempDir(), 'vault')
  await ensureVaultInitialized(root)
  return root
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function readJson(path: string): Promise<VaultEntry> {
  return JSON.parse(await readFile(path, 'utf-8')) as VaultEntry
}

/** Overrides for a hand-made pack entry; `privateNote` only exists in a tampered pack. */
type PackEntryOverrides = Partial<PackDocument['entries'][number]> & { privateNote?: string }

function packEntry(overrides: PackEntryOverrides = {}): PackDocument['entries'][number] {
  const entry = {
    id: 'lib-friend-1',
    kind: 'pitfall',
    topic: '朋友专题',
    title: '朋友的经验',
    summary: '一句话摘要',
    body: '朋友写的正文',
    outdated: false,
    version: 'v2',
    updated: '12-10',
    ...overrides
  }
  return entry as PackDocument['entries'][number]
}

/** The pack shape of a local entry, exactly as an export would write it. */
function toPackEntry(entry: VaultEntry): PackDocument['entries'][number] {
  const packed: PackDocument['entries'][number] = {
    id: entry.id,
    kind: entry.kind,
    topic: entry.topic,
    title: entry.title,
    summary: entry.summary,
    outdated: entry.outdated,
    version: entry.version,
    updated: entry.updated
  }
  if (entry.files && entry.files.length > 0) packed.files = entry.files
  else packed.body = entry.body ?? ''
  if (entry.vars && entry.vars.length > 0) packed.vars = entry.vars
  return packed
}

function packSkill(slug: string, text?: string): PackDocument['skills'][number] {
  return {
    slug,
    files: [
      {
        path: 'SKILL.md',
        text: text ?? `---\nname: ${slug}\ndescription: 朋友的技能\n---\n\n# 技能\n`
      }
    ]
  }
}

/** Write a hand-made pack file, so tests can send things a real export would never produce. */
async function writePack(
  dir: string,
  name: string,
  doc: Partial<PackDocument>
): Promise<string> {
  const filePath = join(dir, name)
  await writeFile(
    filePath,
    JSON.stringify({
      format: PACK_FORMAT,
      formatVersion: PACK_FORMAT_VERSION,
      createdAt: '2026-12-14T01:00:00.000Z',
      sender: '小王',
      message: '送你',
      entries: [],
      skills: [],
      ...doc
    }),
    'utf-8'
  )
  return filePath
}

describe('packing for a friend', () => {
  it('writes one file with the picked entries and skill and no private note at all', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const own = await createEntry(root, {
      title: '带备注的新经验',
      kind: 'pitfall',
      topic: TOPIC,
      summary: '',
      body: '入口加 pause',
      privateNote: SECRET
    })
    await condenseTopicSkill(root, TOPIC)
    const targetPath = join(out, 'gift.forgepack')

    const result = await exportPack(root, {
      entryIds: ['lib-1', 'lib-2', own.id],
      skillSlugs: [TOPIC_SLUG],
      sender: '小王',
      message: '这几条我踩过坑，送你',
      targetPath
    })

    expect(result.path).toBe(targetPath)
    expect(result.dir).toBe(out)
    expect(result.fileName).toBe('gift.forgepack')
    expect(result.entries).toBe(3)
    expect(result.skills).toBe(1)
    // lib-1 carries a private note in the starter data, and so does the new entry.
    expect(result.strippedNotes).toBe(2)
    expect(result.warnings).toEqual([])

    const raw = await readFile(targetPath, 'utf-8')
    expect(raw).not.toContain(SECRET)
    expect(raw).not.toContain('内网代理')
    expect(raw).not.toContain('privateNote')
    expect(raw).not.toContain('"hits"')
    expect(raw).not.toContain('"history"')

    const doc = JSON.parse(raw) as PackDocument
    expect(doc.format).toBe(PACK_FORMAT)
    expect(doc.sender).toBe('小王')
    expect(doc.message).toBe('这几条我踩过坑，送你')
    expect(doc.entries.map((entry) => entry.id)).toEqual(['lib-1', 'lib-2', own.id])
    expect(doc.entries[0].files?.map((file) => file.name)).toEqual([
      'main.py',
      '启动.bat',
      'README.md'
    ])
    expect(doc.entries[0].vars?.[0]).toEqual({ key: '项目名', value: '发票自动整理' })
    expect(doc.skills[0].slug).toBe(TOPIC_SLUG)
    expect(doc.skills[0].files.map((file) => file.path)).toEqual(['SKILL.md'])

    // The sender name is remembered for the next pack; the local vault is otherwise untouched.
    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.meta.settings.packSender).toBe('小王')
    expect(snapshot.entries).toHaveLength(4)

    // Reading the pack back on the same machine recognizes every item as already here,
    // down to the starter entry whose text ends with a space.
    const back = await previewPack(root, targetPath)
    expect(back.entries.map((entry) => entry.status)).toEqual(['same', 'same', 'same'])
    expect(back.skills.map((skill) => skill.status)).toEqual(['same'])
  })

  it('refuses an empty selection, an unsafe id and a relative save path', async () => {
    const root = await makeVault()
    const out = await makeTempDir()

    await expect(
      exportPack(root, { entryIds: [], skillSlugs: [], sender: '', message: '', targetPath: join(out, 'a.forgepack') })
    ).rejects.toThrow('请先勾选要分享的经验或 Skill')
    await expect(
      exportPack(root, { entryIds: ['../lib-1'], skillSlugs: [], sender: '', message: '', targetPath: join(out, 'a.forgepack') })
    ).rejects.toThrow('经验编号无效')
    await expect(
      exportPack(root, { entryIds: ['lib-1'], skillSlugs: ['Bad Slug'], sender: '', message: '', targetPath: join(out, 'a.forgepack') })
    ).rejects.toThrow('Skill编号无效')
    await expect(
      exportPack(root, { entryIds: ['lib-1'], skillSlugs: [], sender: '', message: '', targetPath: 'relative\\a.forgepack' })
    ).rejects.toThrow('请选择有效的保存位置')
    await expect(
      exportPack(root, { entryIds: 'lib-1', skillSlugs: [], sender: '', message: '', targetPath: join(out, 'a.forgepack') })
    ).rejects.toThrow('请选择要打包的经验')

    expect(await readdir(out)).toEqual([])
  })

  it('leaves the built-in skill out and says so, and flags a skill that names this vault path', async () => {
    const root = await makeVault()
    const paths = resolveVaultPaths(root)
    const out = await makeTempDir()
    await mkdir(join(paths.skillsDir, 'hand-written'), { recursive: true })
    await writeFile(
      join(paths.skillsDir, 'hand-written', 'SKILL.md'),
      `---\nname: hand-written\ndescription: 手写\n---\n\n经验库在 ${paths.root}\n`,
      'utf-8'
    )
    await writeFile(join(paths.skillsDir, 'hand-written', 'logo.png'), Buffer.from([0, 1, 2, 3]))

    const result = await exportPack(root, {
      entryIds: [],
      skillSlugs: [CORE_SKILL_SLUG, 'hand-written'],
      sender: '',
      message: '',
      targetPath: join(out, 'skills.forgepack')
    })

    expect(result.entries).toBe(0)
    expect(result.skills).toBe(1)
    expect(result.warnings).toContain('内置「经验管家」每台电脑自带，没有打包')
    expect(result.warnings).toContain('Skill「hand-written」里的 logo.png（不是文本文件） 没有打包')
    expect(result.warnings.some((line) => line.includes('写了这台电脑的经验库路径'))).toBe(true)

    const doc = JSON.parse(await readFile(result.path, 'utf-8')) as PackDocument
    expect(doc.skills.map((skill) => skill.slug)).toEqual(['hand-written'])
    expect(doc.skills[0].files.map((file) => file.path)).toEqual(['SKILL.md'])
  })

  it('reports entries and skills that vanished before the pack was written', async () => {
    const root = await makeVault()
    const out = await makeTempDir()

    const result = await exportPack(root, {
      entryIds: ['lib-1', 'lib-gone'],
      skillSlugs: ['gone-skill'],
      sender: '',
      message: '',
      targetPath: join(out, 'partial.forgepack')
    })

    expect(result.entries).toBe(1)
    expect(result.warnings).toEqual([
      '1 条经验已不在经验库里，没有打包',
      'Skill「gone-skill」已不存在，没有打包'
    ])
    await expect(
      exportPack(root, {
        entryIds: ['lib-gone'],
        skillSlugs: [],
        sender: '',
        message: '',
        targetPath: join(out, 'empty.forgepack')
      })
    ).rejects.toThrow('没有可打包的内容')
  })
})

describe('previewing a friend pack', () => {
  it('sorts every item into new, already here, colliding and unreadable without writing anything', async () => {
    const root = await makeVault()
    const paths = resolveVaultPaths(root)
    const out = await makeTempDir()
    await updateEntry(root, 'lib-2', { body: '我自己改过的正文' })
    const localTemplate = await readEntry(root, 'lib-1')
    await mkdir(join(paths.skillsDir, TOPIC_SLUG), { recursive: true })
    await writeFile(
      join(paths.skillsDir, TOPIC_SLUG, 'SKILL.md'),
      '---\nname: windows-eb4b49\ndescription: 我自己的\n---\n\n我自己的技能\n',
      'utf-8'
    )
    const packPath = await writePack(out, 'friend.forgepack', {
      entries: [
        packEntry({ id: 'lib-new', title: '全新的一条' }),
        toPackEntry(localTemplate),
        packEntry({ id: 'lib-2', title: 'Windows 中文路径与工作目录避坑法则', topic: TOPIC, body: '朋友那边的正文' }),
        packEntry({ id: 'lib-other', title: '新技术 10 分钟速通学习卡', topic: '学习复盘' }),
        packEntry({ id: '../bad', title: '坏掉的一条' })
      ],
      skills: [
        packSkill('friend-skill'),
        packSkill(TOPIC_SLUG, '---\nname: windows-eb4b49\ndescription: 同名\n---\n\n别的内容\n'),
        packSkill(CORE_SKILL_SLUG)
      ]
    })
    const before = (await readdir(paths.entriesDir)).sort()
    const skillsBefore = (await readdir(paths.skillsDir)).sort()

    const preview = await previewPack(root, packPath)

    expect(preview.filePath).toBe(packPath)
    expect(preview.fileName).toBe('friend.forgepack')
    expect(preview.sender).toBe('小王')
    expect(preview.message).toBe('送你')
    expect(preview.entries.map((entry) => entry.status)).toEqual([
      'new',
      'same',
      'conflict',
      'conflict',
      'invalid'
    ])
    expect(preview.entries[1].title).toBe('Python 自动化脚本起手模板')
    expect(preview.entries[2].reason).toBe('本地已有同编号的另一条经验')
    expect(preview.entries[3].reason).toBe('本地已有同专题的同名经验')
    expect(preview.entries[4].reason).toBe('条目编号无效')
    expect(preview.skills.map((skill) => skill.status)).toEqual(['new', 'conflict', 'invalid'])
    expect(preview.skills[0].name).toBe('friend-skill')
    expect(preview.skills[2].reason).toBe('内置「经验管家」每台电脑自带，不需要导入')
    expect(preview.newEntries).toBe(1)
    expect(preview.sameEntries).toBe(1)
    expect(preview.conflictEntries).toBe(2)
    expect(preview.invalidEntries).toBe(1)
    expect(preview.newSkills).toBe(1)
    expect(preview.conflictSkills).toBe(1)
    expect(preview.invalidSkills).toBe(1)
    expect(preview.strippedNotes).toBe(0)

    // A preview only looks.
    expect((await readdir(paths.entriesDir)).sort()).toEqual(before)
    expect((await readdir(paths.skillsDir)).sort()).toEqual(skillsBefore)
  })

  it('refuses a file that is not a pack, a missing file and a folder', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const notAPack = join(out, 'notes.forgepack')
    await writeFile(notAPack, 'just some text', 'utf-8')
    const wrongType = join(out, 'wrong.forgepack')
    await writeFile(wrongType, JSON.stringify({ format: 'zip', entries: [] }), 'utf-8')

    await expect(previewPack(root, notAPack)).rejects.toThrow('这不是炼丹炉能力包文件')
    await expect(previewPack(root, wrongType)).rejects.toThrow('这不是炼丹炉能力包文件')
    await expect(previewPack(root, join(out, 'missing.forgepack'))).rejects.toThrow('找不到这个能力包文件')
    await expect(previewPack(root, out)).rejects.toThrow('这不是一个文件')
    await expect(previewPack(root, 'friend.forgepack')).rejects.toThrow('请选择有效的能力包文件')
  })
})

describe('unpacking a friend pack', () => {
  it('skip policy: imports only what is new and leaves every local file byte-identical', async () => {
    const root = await makeVault()
    const paths = resolveVaultPaths(root)
    const out = await makeTempDir()
    await updateEntry(root, 'lib-2', { body: '我自己改过的正文', privateNote: SECRET })
    const localBefore = await readFile(join(paths.entriesDir, 'lib-2.json'), 'utf-8')
    const packPath = await writePack(out, 'friend.forgepack', {
      entries: [
        packEntry({ id: 'lib-new', title: '全新的一条' }),
        packEntry({ id: 'lib-2', title: 'Windows 中文路径与工作目录避坑法则', topic: TOPIC, body: '朋友那边的正文' }),
        packEntry({ id: 'lib-other', title: '新技术 10 分钟速通学习卡', topic: '学习复盘' })
      ],
      skills: [packSkill('friend-skill')]
    })

    const result = await importPack(root, packPath, 'skip')

    expect(result.policy).toBe('skip')
    expect(result.importedEntries).toBe(1)
    expect(result.importedSkills).toBe(1)
    expect(result.skipped).toBe(2)
    expect(result.failed).toBe(0)
    expect(result.outcomes.map((outcome) => outcome.status)).toEqual([
      'imported',
      'skipped',
      'skipped',
      'imported'
    ])
    expect(result.outcomes[1].reason).toBe('本地已有同编号的另一条经验，按「跳过」未导入')
    expect(result.outcomes[2].reason).toBe('本地已有同专题的同名经验，按「跳过」未导入')

    expect(await readFile(join(paths.entriesDir, 'lib-2.json'), 'utf-8')).toBe(localBefore)
    const imported = await readEntry(root, 'lib-new')
    expect(imported.title).toBe('全新的一条')
    expect(imported.version).toBe('v1')
    expect(imported.hits).toBe(0)
    expect(imported.privateNote).toBe('')
    expect(imported.history[0].note).toBe('来自「小王」的能力包')
    expect(imported.body).toBe('朋友写的正文')

    // The Markdown mirror and the first snapshot exist for the imported entry, like any other.
    const md = await readFile(join(paths.markdownDir, 'lib-new.md'), 'utf-8')
    expect(md).toContain('# 全新的一条')
    expect(await readdir(join(paths.historyDir, 'lib-new'))).toEqual(['v1.json'])

    const skill = await readSkill(root, 'friend-skill')
    expect(skill.name).toBe('friend-skill')
    expect(skill.topic).toBe('')
    expect(skill.content).toContain('# 技能')
  })

  it('keep-both policy: stores colliding items next to the local ones under new names', async () => {
    const root = await makeVault()
    const paths = resolveVaultPaths(root)
    const out = await makeTempDir()
    await updateEntry(root, 'lib-2', { body: '我自己改过的正文' })
    await mkdir(join(paths.skillsDir, TOPIC_SLUG), { recursive: true })
    await writeFile(
      join(paths.skillsDir, TOPIC_SLUG, 'SKILL.md'),
      '---\nname: windows-eb4b49\ndescription: 我自己的\n---\n\n我自己的技能\n',
      'utf-8'
    )
    const localEntryBefore = await readFile(join(paths.entriesDir, 'lib-2.json'), 'utf-8')
    const localSkillBefore = await readFile(join(paths.skillsDir, TOPIC_SLUG, 'SKILL.md'), 'utf-8')
    const packPath = await writePack(out, 'friend.forgepack', {
      entries: [
        packEntry({ id: 'lib-2', title: 'Windows 中文路径与工作目录避坑法则', topic: TOPIC, body: '朋友那边的正文' }),
        packEntry({ id: 'lib-other', title: '新技术 10 分钟速通学习卡', topic: '学习复盘' })
      ],
      skills: [packSkill(TOPIC_SLUG, '---\nname: windows-eb4b49\ndescription: 朋友的\n---\n\n朋友的技能\n')]
    })

    const result = await importPack(root, packPath, 'keep-both')

    expect(result.importedEntries).toBe(2)
    expect(result.importedSkills).toBe(1)
    expect(result.skipped).toBe(0)
    expect(result.failed).toBe(0)

    // The local entry and the local skill are exactly as they were.
    expect(await readFile(join(paths.entriesDir, 'lib-2.json'), 'utf-8')).toBe(localEntryBefore)
    expect(await readFile(join(paths.skillsDir, TOPIC_SLUG, 'SKILL.md'), 'utf-8')).toBe(localSkillBefore)

    // The friend's same-id entry came in under a fresh id; the same-name one kept its own id.
    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries).toHaveLength(5)
    const duplicate = snapshot.entries.find((entry) => entry.id !== 'lib-2' && entry.title === 'Windows 中文路径与工作目录避坑法则')
    expect(duplicate?.body).toBe('朋友那边的正文')
    expect(duplicate?.id).toMatch(/^lib-[a-z0-9-]+$/)
    expect((await readEntry(root, 'lib-2')).body).toBe('我自己改过的正文')
    expect((await readEntry(root, 'lib-other')).topic).toBe('学习复盘')

    const kept = result.outcomes.find((outcome) => outcome.kind === 'skill')
    expect(kept?.storedAs).toBe(`${TOPIC_SLUG}-2`)
    expect(kept?.reason).toBe('与本地重名，已另存为 windows-eb4b49-2（本地那个没动）')
    const keptText = await readFile(join(paths.skillsDir, `${TOPIC_SLUG}-2`, 'SKILL.md'), 'utf-8')
    expect(keptText).toContain('朋友的技能')
    expect(keptText).toContain('name: windows-eb4b49-2')
    expect(keptText).not.toContain('name: windows-eb4b49\n')
  })

  it('importing the same pack twice adds nothing the second time', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const packPath = await writePack(out, 'friend.forgepack', {
      entries: [
        packEntry({ id: 'lib-new', title: '全新的一条' }),
        packEntry({ id: 'lib-2', title: 'Windows 中文路径与工作目录避坑法则', topic: TOPIC, body: '朋友那边的正文' })
      ],
      skills: [packSkill('friend-skill')]
    })

    const first = await importPack(root, packPath, 'keep-both')
    expect(first.importedEntries).toBe(2)
    expect(first.importedSkills).toBe(1)

    const preview = await previewPack(root, packPath)
    expect(preview.entries.map((entry) => entry.status)).toEqual(['same', 'same'])
    expect(preview.skills.map((skill) => skill.status)).toEqual(['same'])

    const second = await importPack(root, packPath, 'keep-both')
    expect(second.importedEntries).toBe(0)
    expect(second.importedSkills).toBe(0)
    expect(second.skipped).toBe(3)
    expect(second.outcomes.every((outcome) => outcome.reason?.startsWith('本地已有相同'))).toBe(true)
    expect((await ensureVaultInitialized(root)).entries).toHaveLength(5)
  })

  it('does not reuse an id that is parked in the trash', async () => {
    const root = await makeVault()
    const paths = resolveVaultPaths(root)
    const out = await makeTempDir()
    const packPath = await writePack(out, 'friend.forgepack', {
      entries: [packEntry({ id: 'lib-new', title: '全新的一条' })]
    })

    await importPack(root, packPath, 'skip')
    await moveEntryToTrash(root, 'lib-new')
    const second = await importPack(root, packPath, 'skip')

    expect(second.importedEntries).toBe(1)
    expect(second.outcomes[0].reason).toBe('原编号已被占用，已换一个编号存入')
    expect(await exists(join(paths.entriesDir, 'lib-new.json'))).toBe(false)
    expect(await exists(join(paths.trashDir, 'lib-new.json'))).toBe(true)
    expect((await ensureVaultInitialized(root)).entries).toHaveLength(4)
    // The trashed copy can still be restored, because its id was not taken over.
    expect(await restoreEntryFromTrash(root, 'lib-new')).toMatchObject({ ok: true })
  })

  it('never lets a private note from a hand-edited pack reach the library', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const packPath = await writePack(out, 'tampered.forgepack', {
      entries: [packEntry({ id: 'lib-new', title: '全新的一条', privateNote: SECRET })]
    })

    const preview = await previewPack(root, packPath)
    expect(preview.strippedNotes).toBe(1)
    expect(preview.entries[0].hadPrivateNote).toBe(true)

    const result = await importPack(root, packPath, 'skip')
    expect(result.importedEntries).toBe(1)
    const onDisk = await readJson(join(resolveVaultPaths(root).entriesDir, 'lib-new.json'))
    expect(onDisk.privateNote).toBe('')
    const md = await readFile(join(resolveVaultPaths(root).markdownDir, 'lib-new.md'), 'utf-8')
    expect(md).not.toContain(SECRET)
  })

  it('writes skill files only inside a new skill folder, never into an existing one', async () => {
    const root = await makeVault()
    const paths = resolveVaultPaths(root)
    const out = await makeTempDir()
    await mkdir(join(paths.skillsDir, 'notes-only'), { recursive: true })
    await writeFile(join(paths.skillsDir, 'notes-only', 'keep.txt'), '我自己的文件', 'utf-8')
    const packPath = await writePack(out, 'friend.forgepack', {
      skills: [
        {
          slug: 'friend-skill',
          files: [
            { path: 'SKILL.md', text: '---\nname: friend-skill\ndescription: 技能\n---\n' },
            { path: 'references/note.md', text: '附带资料' },
            { path: '../escaped.md', text: '不该写出去' }
          ]
        },
        {
          slug: 'notes-only',
          files: [{ path: 'SKILL.md', text: '---\nname: notes-only\n---\n' }]
        }
      ]
    })

    const preview = await previewPack(root, packPath)
    expect(preview.skills.map((skill) => skill.status)).toEqual(['invalid', 'conflict'])
    expect(preview.skills[0].reason).toBe('Skill 里有不安全的文件路径')
    expect(preview.skills[1].reason).toBe('本地已有同名文件夹（不是技能），不会往里写')

    const result = await importPack(root, packPath, 'keep-both')
    expect(result.importedSkills).toBe(1)
    expect(result.skipped).toBe(1)
    expect(result.outcomes[0].reason).toBe('无法识别：Skill 里有不安全的文件路径')
    expect(result.outcomes[1].storedAs).toBe('notes-only-2')

    expect(await exists(join(paths.skillsDir, 'friend-skill'))).toBe(false)
    expect(await exists(join(paths.skillsDir, 'escaped.md'))).toBe(false)
    expect(await exists(join(paths.root, 'escaped.md'))).toBe(false)
    expect(await readFile(join(paths.skillsDir, 'notes-only', 'keep.txt'), 'utf-8')).toBe('我自己的文件')
    expect(await exists(join(paths.skillsDir, 'notes-only', 'SKILL.md'))).toBe(false)
    expect(await readFile(join(paths.skillsDir, 'notes-only-2', 'SKILL.md'), 'utf-8')).toContain(
      'name: notes-only'
    )
  })

  it('keeps the fill-in slots and template files of an imported template', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const packPath = await writePack(out, 'friend.forgepack', {
      entries: [
        packEntry({
          id: 'lib-tpl',
          kind: 'template',
          topic: '脚手架',
          title: '多文件模板',
          summary: '',
          body: undefined,
          files: [
            { name: 'src/main.py', content: 'print("{{项目名}}")\r\n' },
            { name: 'README.md', content: '# {{项目名}}' }
          ],
          vars: [{ key: '项目名', value: '示例项目' }],
          outdated: true
        })
      ]
    })

    const result = await importPack(root, packPath, 'skip')
    expect(result.importedEntries).toBe(1)

    const entry = await readEntry(root, 'lib-tpl')
    expect(entry.files).toEqual([
      { name: 'src/main.py', content: 'print("{{项目名}}")\n' },
      { name: 'README.md', content: '# {{项目名}}' }
    ])
    expect(entry.vars).toEqual([{ key: '项目名', value: '示例项目' }])
    expect(entry.body).toBeUndefined()
    expect(entry.summary).toBe('print("{{项目名}}")')
    expect(entry.outdated).toBe(true)
  })

  it('rejects an unknown policy and a file that is not a pack', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const packPath = await writePack(out, 'friend.forgepack', {
      entries: [packEntry({ id: 'lib-new', title: '全新的一条' })]
    })
    const notAPack = join(out, 'notes.forgepack')
    await writeFile(notAPack, 'just some text', 'utf-8')

    await expect(importPack(root, packPath, 'overwrite')).rejects.toThrow('请选择重名时的处理方式')
    await expect(importPack(root, notAPack, 'skip')).rejects.toThrow('这不是炼丹炉能力包文件')
    expect(await exists(join(resolveVaultPaths(root).entriesDir, 'lib-new.json'))).toBe(false)
  })

  it('carries a pack from one vault into another end to end', async () => {
    const sender = await makeVault()
    const receiver = await makeVault()
    const out = await makeTempDir()
    const own = await createEntry(sender, {
      title: '发给朋友的一条',
      kind: 'doc',
      topic: '朋友专题',
      summary: '摘要',
      body: '正文内容',
      privateNote: SECRET
    })
    await condenseTopicSkill(sender, TOPIC)

    const exported = await exportPack(sender, {
      entryIds: [own.id, 'lib-3'],
      skillSlugs: [TOPIC_SLUG],
      sender: '小王',
      message: '送你',
      targetPath: join(out, 'gift.forgepack')
    })
    const preview = await previewPack(receiver, exported.path)
    expect(preview.newEntries).toBe(1)
    expect(preview.sameEntries).toBe(1)
    expect(preview.newSkills).toBe(1)
    expect(preview.conflictEntries).toBe(0)

    const result = await importPack(receiver, exported.path, 'skip')
    expect(result.importedEntries).toBe(1)
    expect(result.importedSkills).toBe(1)
    expect(result.skipped).toBe(1)

    const snapshot = await ensureVaultInitialized(receiver)
    expect(snapshot.entries).toHaveLength(4)
    const received = snapshot.entries.find((entry) => entry.id === own.id)
    expect(received?.title).toBe('发给朋友的一条')
    expect(received?.privateNote).toBe('')
    expect(JSON.stringify(snapshot.entries)).not.toContain(SECRET)
    expect(snapshot.skillCount).toBe(2)
    expect((await readSkill(receiver, TOPIC_SLUG)).topic).toBe(TOPIC)
  })
})
