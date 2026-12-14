import { describe, expect, it } from 'vitest'
import {
  PACK_FORMAT,
  PACK_FORMAT_VERSION,
  buildImportedEntry,
  buildPackDocument,
  isPackFileName,
  isSafeSkillFilePath,
  nextFreeSlug,
  parsePackDocument,
  sameEntryContent,
  sameSkillFiles,
  serializePack,
  suggestPackFileName,
  withSkillName
} from './pack'
import { CORE_SKILL_SLUG } from './skills'
import type { PackDocument, PackEntry, VaultEntry } from './types'

const SECRET = '内网代理 10.0.0.1，仅自己看'

function makeEntry(overrides: Partial<VaultEntry> & { id: string; title: string }): VaultEntry {
  return {
    kind: 'pitfall',
    topic: 'Windows 发给朋友',
    version: 'v3',
    hits: 9,
    updated: '12-10',
    outdated: false,
    summary: '摘要',
    privateNote: '',
    history: [{ ver: 'v3', date: '12-10', note: '编辑：正文', del: '- 旧', add: '+ 新' }],
    body: '正文',
    ...overrides
  }
}

function packDoc(overrides: Partial<PackDocument> = {}): PackDocument {
  return {
    format: PACK_FORMAT,
    formatVersion: PACK_FORMAT_VERSION,
    createdAt: '2026-12-14T01:00:00.000Z',
    sender: '小王',
    message: '这几条我踩过坑，送你',
    entries: [
      {
        id: 'lib-a',
        kind: 'pitfall',
        topic: 'Windows 发给朋友',
        title: '双击闪退修复',
        summary: '入口加 pause',
        body: '入口加 pause',
        outdated: false,
        version: 'v2',
        updated: '12-10'
      }
    ],
    skills: [
      {
        slug: 'windows-eb4b49',
        files: [
          { path: 'SKILL.md', text: '---\nname: windows-eb4b49\ndescription: 技能\n---\n\n正文' },
          { path: 'references/note.md', text: '附带资料' }
        ]
      }
    ],
    ...overrides
  }
}

describe('building a pack', () => {
  it('leaves private notes, reuse counts and version records at home', () => {
    const entry = makeEntry({ id: 'lib-1', title: '带备注的经验', privateNote: SECRET })
    const { doc, strippedNotes } = buildPackDocument({
      sender: '  小王\n',
      message: '送你\r\n这几条',
      entries: [entry],
      skills: []
    })

    expect(strippedNotes).toBe(1)
    expect(doc.sender).toBe('小王')
    expect(doc.message).toBe('送你 这几条')
    expect(doc.format).toBe(PACK_FORMAT)
    expect(doc.formatVersion).toBe(PACK_FORMAT_VERSION)

    const packed = doc.entries[0]
    expect(Object.keys(packed).sort()).toEqual(
      ['body', 'id', 'kind', 'outdated', 'summary', 'title', 'topic', 'updated', 'version'].sort()
    )
    expect(JSON.stringify(doc)).not.toContain(SECRET)
    expect(JSON.stringify(doc)).not.toContain('privateNote')
    expect(JSON.stringify(doc)).not.toContain('hits')
    expect(JSON.stringify(doc)).not.toContain('history')
  })

  it('keeps template files and fill-in values, and counts only real private notes', () => {
    const template = makeEntry({
      id: 'lib-2',
      title: '起手模板',
      kind: 'template',
      privateNote: '   ',
      body: undefined,
      vars: [{ key: '项目名', value: '发票整理' }],
      files: [{ name: 'main.py', content: 'print("{{项目名}}")' }]
    })
    const { doc, strippedNotes } = buildPackDocument({
      sender: '',
      message: '',
      entries: [template],
      skills: []
    })

    expect(strippedNotes).toBe(0)
    expect(doc.entries[0].files).toEqual([{ name: 'main.py', content: 'print("{{项目名}}")' }])
    expect(doc.entries[0].vars).toEqual([{ key: '项目名', value: '发票整理' }])
    expect(doc.entries[0].body).toBeUndefined()
    expect(doc.sender).toBe('')
  })

  it('survives a write and read round trip unchanged', () => {
    const { doc } = buildPackDocument({
      sender: '小王',
      message: '留言',
      entries: [makeEntry({ id: 'lib-1', title: '第一条' })],
      skills: [packDoc().skills[0]],
      now: new Date('2026-12-14T01:00:00.000Z')
    })
    const parsed = parsePackDocument(serializePack(doc))

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.sender).toBe('小王')
    expect(parsed.message).toBe('留言')
    expect(parsed.createdAt).toBe('2026-12-14T01:00:00.000Z')
    expect(parsed.entries).toHaveLength(1)
    expect(parsed.skills).toHaveLength(1)
    expect(parsed.strippedNotes).toBe(0)
    const skill = parsed.skills[0]
    expect(skill.ok && skill.name).toBe('windows-eb4b49')
    expect(skill.ok && skill.skill.files.map((file) => file.path)).toEqual([
      'SKILL.md',
      'references/note.md'
    ])
  })
})

describe('reading an untrusted pack', () => {
  it('rejects anything that is not a pack', () => {
    expect(parsePackDocument(undefined)).toEqual({ ok: false, reason: '这不是炼丹炉能力包文件' })
    expect(parsePackDocument('not json at all')).toEqual({
      ok: false,
      reason: '这不是炼丹炉能力包文件（内容读不懂）'
    })
    expect(parsePackDocument('[]')).toEqual({ ok: false, reason: '这不是炼丹炉能力包文件' })
    expect(parsePackDocument(JSON.stringify({ format: 'something-else' }))).toEqual({
      ok: false,
      reason: '这不是炼丹炉能力包文件'
    })
    expect(
      parsePackDocument(JSON.stringify({ format: PACK_FORMAT, formatVersion: 'one' }))
    ).toEqual({ ok: false, reason: '能力包的版本信息缺失，无法读取' })
    expect(
      parsePackDocument(JSON.stringify({ format: PACK_FORMAT, formatVersion: 99, entries: [] }))
    ).toEqual({ ok: false, reason: '这个能力包来自更新版本的炼丹炉，请先升级软件再拆' })
    expect(
      parsePackDocument(JSON.stringify({ format: PACK_FORMAT, formatVersion: 1, entries: {} }))
    ).toEqual({ ok: false, reason: '能力包结构无效，无法读取' })
  })

  it('drops a private note a hand-edited pack carries and says how many', () => {
    const doc = packDoc()
    const raw = JSON.stringify({
      ...doc,
      entries: [{ ...doc.entries[0], privateNote: SECRET }]
    })
    const parsed = parsePackDocument(raw)

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.strippedNotes).toBe(1)
    const item = parsed.entries[0]
    expect(item.ok && item.hadPrivateNote).toBe(true)
    expect(item.ok && JSON.stringify(item.entry)).not.toContain(SECRET)
  })

  it('reports a broken entry on its own and keeps the good ones', () => {
    const good = packDoc().entries[0]
    // Deliberately malformed items: a real pack never contains these, a hand-edited one can.
    const broken: unknown[] = [
      good,
      { ...good, id: '../escape' },
      { ...good, id: 'lib-b', title: '' },
      { ...good, id: 'lib-c', kind: 'video' },
      { ...good, id: 'lib-d', body: '' },
      { ...good, id: 'lib-e', body: 'x'.repeat(200_001) },
      { ...good, id: 'lib-f', files: [{ name: '../evil.py', content: 'x' }] },
      { ...good, id: 'lib-g', vars: [{ key: 'a', value: 1 }] },
      'not an object'
    ]
    const raw = JSON.stringify(packDoc({ entries: broken as PackDocument['entries'] }))
    const parsed = parsePackDocument(raw)

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.entries).toHaveLength(9)
    expect(parsed.entries.map((item) => item.ok)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false
    ])
    const reasons = parsed.entries.filter((item) => !item.ok).map((item) => item.reason)
    expect(reasons).toContain('条目编号无效')
    expect(reasons).toContain('缺少标题')
    expect(reasons).toContain('类型无效')
    expect(reasons).toContain('缺少可复用内容')
    expect(reasons).toContain('内容过长')
    expect(reasons.some((reason) => reason?.startsWith('模板文件名无效'))).toBe(true)
    expect(reasons).toContain('填空变量格式无效')
    // A broken item still shows a readable label instead of an empty row.
    expect(parsed.entries[2].ok || parsed.entries[2].label).toBe('第 3 条')
  })

  it('accepts a multi-file template and normalizes its line endings', () => {
    const raw = JSON.stringify(
      packDoc({
        entries: [
          {
            id: 'lib-t',
            kind: 'template',
            topic: '脚手架',
            title: '多文件模板',
            summary: '',
            files: [
              { name: 'src/main.py', content: 'print(1)\r\nprint(2)' },
              { name: 'README.md', content: '# 标题' }
            ],
            outdated: false,
            version: 'v1',
            updated: '12-14'
          }
        ]
      })
    )
    const parsed = parsePackDocument(raw)

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const item = parsed.entries[0]
    expect(item.ok).toBe(true)
    if (!item.ok) return
    expect(item.entry.files?.[0]).toEqual({ name: 'src/main.py', content: 'print(1)\nprint(2)' })
    expect(item.entry.body).toBeUndefined()
  })

  it('never lets a skill file path escape its folder', () => {
    const raw = JSON.stringify(
      packDoc({
        skills: [
          { slug: 'ok-skill', files: [{ path: 'SKILL.md', text: '---\nname: ok-skill\n---\n' }] },
          { slug: 'Bad_Slug', files: [{ path: 'SKILL.md', text: 'x' }] },
          { slug: CORE_SKILL_SLUG, files: [{ path: 'SKILL.md', text: 'x' }] },
          { slug: 'no-main', files: [{ path: 'notes.md', text: 'x' }] },
          { slug: 'escape', files: [{ path: 'SKILL.md', text: 'x' }, { path: '../evil.md', text: 'x' }] },
          { slug: 'backslash', files: [{ path: 'SKILL.md', text: 'x' }, { path: '..\\evil.md', text: 'x' }] },
          { slug: 'absolute', files: [{ path: 'SKILL.md', text: 'x' }, { path: 'C:/evil.md', text: 'x' }] },
          { slug: 'hidden', files: [{ path: 'SKILL.md', text: 'x' }, { path: '.ssh/config', text: 'x' }] },
          { slug: 'dup', files: [{ path: 'SKILL.md', text: 'x' }, { path: 'SKILL.md', text: 'y' }] },
          { slug: 'empty', files: [] },
          { slug: 'nameless', files: [{ path: 'SKILL.md', text: '---\ndescription: 没有名字\n---\n\n正文' }] }
        ]
      })
    )
    const parsed = parsePackDocument(raw)

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.skills.map((item) => item.ok)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false
    ])
    const reasons = parsed.skills.filter((item) => !item.ok).map((item) => item.reason)
    expect(reasons).toContain('Skill 名称无效')
    expect(reasons).toContain('内置「经验管家」每台电脑自带，不需要导入')
    expect(reasons).toContain('缺少 SKILL.md')
    expect(reasons.filter((reason) => reason === 'Skill 里有不安全的文件路径')).toHaveLength(4)
    expect(reasons).toContain('Skill 里有重复的文件路径')
    expect(reasons).toContain('SKILL.md 开头缺少 name 说明')
  })

  it('refuses a pack with more items than the limits allow', () => {
    const entries = Array.from({ length: 501 }, (_, index) => ({
      ...packDoc().entries[0],
      id: `lib-${index}`,
      title: `第 ${index} 条`
    }))
    const parsed = parsePackDocument(JSON.stringify(packDoc({ entries })))

    expect(parsed.ok).toBe(false)
    expect(parsed.ok || parsed.reason).toContain('能力包内容过多')
  })

  it('checks skill file paths with the same rule the import uses', () => {
    expect(isSafeSkillFilePath('SKILL.md')).toBe(true)
    expect(isSafeSkillFilePath('references/note.md')).toBe(true)
    expect(isSafeSkillFilePath('../x.md')).toBe(false)
    expect(isSafeSkillFilePath('a//b.md')).toBe(false)
    expect(isSafeSkillFilePath('/etc/passwd')).toBe(false)
    expect(isSafeSkillFilePath('a/b/c/d/e/f/g/h/i.md')).toBe(false)
    expect(isSafeSkillFilePath('con.md')).toBe(false)
    expect(isSafeSkillFilePath(42)).toBe(false)
  })
})

describe('comparing a pack with the local vault', () => {
  const packed: PackEntry = {
    id: 'lib-a',
    kind: 'pitfall',
    topic: '专题',
    title: '标题',
    summary: '摘要',
    body: '正文',
    outdated: false,
    version: 'v2',
    updated: '12-10'
  }

  it('ignores private notes, reuse counts and versions when telling "same content"', () => {
    const local = makeEntry({
      id: 'lib-a',
      title: '标题',
      topic: '专题',
      summary: '摘要',
      body: '正文',
      privateNote: SECRET,
      hits: 12,
      version: 'v7'
    })
    expect(sameEntryContent(packed, local)).toBe(true)
    expect(sameEntryContent(packed, { ...local, body: '改过的正文' })).toBe(false)
    expect(sameEntryContent(packed, { ...local, title: '别的标题' })).toBe(false)
    expect(sameEntryContent({ ...packed, vars: [{ key: 'a', value: 'b' }] }, local)).toBe(false)
  })

  it('treats an empty pack summary as the first line of the content', () => {
    const local = makeEntry({ id: 'lib-a', title: '标题', topic: '专题', summary: '正文', body: '正文' })
    expect(sameEntryContent({ ...packed, summary: '' }, local)).toBe(true)
    expect(sameEntryContent({ ...packed, summary: '' }, { ...local, summary: '别的摘要' })).toBe(false)
    expect(sameEntryContent({ ...packed, summary: '' }, { ...local, body: '正文\n第二行' })).toBe(false)
  })

  it('compares skill folders file by file', () => {
    const files = [
      { path: 'SKILL.md', text: 'A' },
      { path: 'references/note.md', text: 'B' }
    ]
    expect(sameSkillFiles(files, new Map([['SKILL.md', 'A'], ['references/note.md', 'B']]))).toBe(true)
    expect(sameSkillFiles(files, new Map([['SKILL.md', 'A']]))).toBe(false)
    expect(sameSkillFiles(files, new Map([['SKILL.md', 'A'], ['references/note.md', 'C']]))).toBe(false)
  })

  it('renames a kept duplicate in its own header, and leaves everything else alone', () => {
    const files = [
      { path: 'SKILL.md', text: '---\nname: friend-demo\ndescription: 技能\n---\n\n# 技能\n\nname: 正文里的不是标题\n' },
      { path: 'references/note.md', text: 'name: 附带资料' }
    ]
    const renamed = withSkillName(files, 'friend-demo-2')

    expect(renamed[0].text).toBe(
      '---\nname: friend-demo-2\ndescription: 技能\n---\n\n# 技能\n\nname: 正文里的不是标题\n'
    )
    expect(renamed[1]).toBe(files[1])
    expect(files[0].text).toContain('name: friend-demo\n')

    // A header without a name line, or a file without a header, is returned unchanged.
    const untitled = [{ path: 'SKILL.md', text: '---\ndescription: 没有名字\n---\n' }]
    expect(withSkillName(untitled, 'x')).toEqual(untitled)
    const plain = [{ path: 'SKILL.md', text: '# 没有头部' }]
    expect(withSkillName(plain, 'x')).toEqual(plain)
  })

  it('finds a free folder name next to a taken one', () => {
    expect(nextFreeSlug('windows-eb4b49', new Set())).toBe('windows-eb4b49')
    expect(nextFreeSlug('windows-eb4b49', new Set(['windows-eb4b49']))).toBe('windows-eb4b49-2')
    expect(
      nextFreeSlug('windows-eb4b49', new Set(['windows-eb4b49', 'windows-eb4b49-2']))
    ).toBe('windows-eb4b49-3')
    const long = 'a'.repeat(64)
    const free = nextFreeSlug(long, new Set([long]))
    expect(free.length).toBeLessThanOrEqual(64)
    expect(free).toBe(`${'a'.repeat(60)}-2`)
  })

  it('starts an imported entry at v1 with no private note and no reuse count', () => {
    const built = buildImportedEntry(packed, 'lib-new', '小王', new Date('2026-12-14T02:00:00.000Z'))

    expect(built.id).toBe('lib-new')
    expect(built.version).toBe('v1')
    expect(built.hits).toBe(0)
    expect(built.privateNote).toBe('')
    expect(built.outdated).toBe(false)
    expect(built.createdAt).toBe('2026-12-14T02:00:00.000Z')
    expect(built.history).toEqual([
      { ver: 'v1', date: '12-14', note: '来自「小王」的能力包', del: '- 无', add: '+ 新增条目' }
    ])
    expect(buildImportedEntry(packed, 'lib-new', '').history[0].note).toBe('来自朋友的能力包')
  })
})

describe('pack file names', () => {
  it('recognizes the extension regardless of case', () => {
    expect(isPackFileName('炼丹炉能力包-20261214-0930.forgepack')).toBe(true)
    expect(isPackFileName('A.FORGEPACK')).toBe(true)
    expect(isPackFileName('.forgepack')).toBe(false)
    expect(isPackFileName('pack.zip')).toBe(false)
    expect(isPackFileName(undefined)).toBe(false)
  })

  it('suggests a dated file name', () => {
    expect(suggestPackFileName(new Date(2026, 11, 14, 9, 5))).toBe(
      '炼丹炉能力包-20261214-0905.forgepack'
    )
  })
})
