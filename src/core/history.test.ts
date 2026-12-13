import { describe, expect, it } from 'vitest'
import {
  buildEntryDiff,
  buildRollbackEntry,
  bumpEntryVersion,
  diffContentFields,
  diffLines,
  isSafeVersionLabel,
  nextVersionLabel,
  summarizeVersionChange
} from './history'
import { createStarterEntries } from './seed'
import type { VaultEntry } from './types'

function makeEntry(overrides: Partial<VaultEntry> = {}): VaultEntry {
  return {
    id: 'lib-t',
    kind: 'pitfall',
    topic: '专题',
    version: 'v1',
    hits: 3,
    updated: '12-01',
    outdated: false,
    title: '标题',
    summary: '摘要',
    privateNote: '',
    history: [{ ver: 'v1', date: '12-01', note: '手动新建入库', del: '- 无', add: '+ 新增条目' }],
    body: '第一行\n第二行\n第三行',
    ...overrides
  }
}

describe('version labels', () => {
  it('only accepts plain v1…v999999 labels', () => {
    expect(isSafeVersionLabel('v1')).toBe(true)
    expect(isSafeVersionLabel('v999999')).toBe(true)
    expect(isSafeVersionLabel('v0')).toBe(false)
    expect(isSafeVersionLabel('v1000000')).toBe(false)
    expect(isSafeVersionLabel('1')).toBe(false)
    expect(isSafeVersionLabel('../v1')).toBe(false)
    expect(isSafeVersionLabel('v1.json')).toBe(false)
    expect(isSafeVersionLabel(1)).toBe(false)
  })

  it('picks the next label that no current or recorded version uses', () => {
    const [lib1, , lib3] = createStarterEntries()
    expect(nextVersionLabel(lib1)).toBe('v4')
    expect(nextVersionLabel(lib3)).toBe('v3')
    expect(nextVersionLabel({ version: 'v2', history: [{ ver: 'v5', date: '', note: '', del: '', add: '' }] })).toBe(
      'v6'
    )
    expect(nextVersionLabel({ version: 'draft', history: [] })).toBe('v1')
  })
})

describe('diffLines', () => {
  it('reports an unchanged text as unchanged', () => {
    const rows = diffLines('a\nb', 'a\nb')
    expect(rows).toEqual([
      { type: 'same', text: 'a' },
      { type: 'same', text: 'b' }
    ])
  })

  it('marks a changed middle line as removed then added, keeping the context', () => {
    const rows = diffLines('a\nb\nc', 'a\nB\nc')
    expect(rows).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'B' },
      { type: 'same', text: 'c' }
    ])
  })

  it('handles pure insertions and pure deletions', () => {
    expect(diffLines('a\nc', 'a\nb\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'add', text: 'b' },
      { type: 'same', text: 'c' }
    ])
    expect(diffLines('a\nb\nc', 'a\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'same', text: 'c' }
    ])
  })

  it('treats CRLF and LF as the same line ending', () => {
    expect(diffLines('a\r\nb', 'a\nb')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'same', text: 'b' }
    ])
  })

  it('finds the single changed line in a long text', () => {
    const before = Array.from({ length: 1000 }, (_, idx) => `第 ${idx} 行`).join('\n')
    const after = before.replace('第 500 行', '第 500 行（已改）')
    const rows = diffLines(before, after)

    // 999 unchanged lines plus one removed and one added line.
    expect(rows).toHaveLength(1001)
    expect(rows.filter((row) => row.type === 'del')).toEqual([{ type: 'del', text: '第 500 行' }])
    expect(rows.filter((row) => row.type === 'add')).toEqual([{ type: 'add', text: '第 500 行（已改）' }])
  })

  it('falls back to a whole-block replacement for very large texts instead of hanging', () => {
    const a = Array.from({ length: 2000 }, (_, idx) => `甲 ${idx}`).join('\n')
    const b = Array.from({ length: 2000 }, (_, idx) => `乙 ${idx}`).join('\n')
    const rows = diffLines(a, b)

    expect(rows).toHaveLength(4000)
    expect(rows.filter((row) => row.type === 'del')).toHaveLength(2000)
    expect(rows.filter((row) => row.type === 'add')).toHaveLength(2000)
  })
})

describe('change records', () => {
  it('lists only the content fields that really changed', () => {
    const prev = makeEntry()
    const next = { ...prev, title: '新标题', privateNote: '新备注', hits: 9, outdated: true }
    expect(diffContentFields(prev, next)).toEqual(['title', 'privateNote'])
    expect(diffContentFields(prev, { ...prev })).toEqual([])
  })

  it('summarizes single-line fields and never quotes the private note', () => {
    const prev = makeEntry()
    const next = { ...prev, title: '新标题', kind: 'template' as const, privateNote: '只给自己看的秘密' }
    const { del, add } = summarizeVersionChange(prev, next, ['title', 'kind', 'privateNote'])

    expect(del).toBe('- 标题：标题\n- 类型：踩坑法则\n- 私密备注：已修改')
    expect(add).toBe('+ 标题：新标题\n+ 类型：代码/骨架\n+ 私密备注：已修改')
    expect(del).not.toContain('秘密')
    expect(add).not.toContain('秘密')
  })

  it('summarizes body changes as a few removed and added lines', () => {
    const prev = makeEntry({ body: '一\n二\n三\n四\n五' })
    const next = { ...prev, body: '一\n二甲\n三\n四甲\n五' }
    const { del, add } = summarizeVersionChange(prev, next, ['body'])

    expect(del).toBe('- 二\n- 四')
    expect(add).toBe('+ 二甲\n+ 四甲')
  })

  it('summarizes added, removed and edited template files', () => {
    const prev = makeEntry({
      body: undefined,
      files: [
        { name: 'a.txt', content: '保留' },
        { name: 'b.txt', content: '旧内容' },
        { name: 'c.txt', content: '将被删除' }
      ]
    })
    const next = {
      ...prev,
      files: [
        { name: 'a.txt', content: '保留' },
        { name: 'b.txt', content: '新内容' },
        { name: 'd.txt', content: '新增' }
      ]
    }
    const { del, add } = summarizeVersionChange(prev, next, ['files'])

    expect(del).toBe('- [b.txt] 旧内容\n- 删除文件 c.txt')
    expect(add).toBe('+ [b.txt] 新内容\n+ 新增文件 d.txt')
  })

  it('caps a long record and says how much was left out', () => {
    const prev = makeEntry({ body: Array.from({ length: 20 }, (_, idx) => `旧 ${idx}`).join('\n') })
    const next = {
      ...prev,
      title: '新标题',
      topic: '新专题',
      summary: '新摘要',
      body: Array.from({ length: 20 }, (_, idx) => `新 ${idx}`).join('\n')
    }
    const { del, add } = summarizeVersionChange(prev, next, ['title', 'topic', 'summary', 'body'])

    // 3 single-line fields + 3 sample lines + 1 "more lines" line = 7 items per side.
    expect(del.split('\n')).toHaveLength(6)
    expect(add.split('\n')).toHaveLength(6)
    expect(del.endsWith('- … 另有 2 项')).toBe(true)
    expect(add.endsWith('+ … 另有 2 项')).toBe(true)
  })

  it('turns an edited entry into the next version and keeps every older record', () => {
    const current = makeEntry()
    const edited = { ...current, body: '改过的正文' }
    const next = bumpEntryVersion(current, edited, ['body'], '12-13')

    expect(next.version).toBe('v2')
    expect(next.body).toBe('改过的正文')
    expect(next.history[0]).toEqual({
      ver: 'v2',
      date: '12-13',
      note: '编辑：正文',
      del: '- 第一行\n- 第二行\n- 第三行',
      add: '+ 改过的正文'
    })
    expect(next.history.slice(1)).toEqual(current.history)
    expect(current.version).toBe('v1')
  })
})

describe('buildRollbackEntry', () => {
  it('restores the content of an older version as a new version and keeps usage state', () => {
    const target = makeEntry({
      version: 'v1',
      title: '旧标题',
      summary: '旧摘要',
      topic: '旧专题',
      kind: 'doc',
      privateNote: '旧备注',
      body: '旧正文',
      vars: [{ key: '项目名', value: '旧值' }]
    })
    const frozen = JSON.parse(JSON.stringify(target))
    const current: VaultEntry = {
      ...target,
      version: 'v3',
      updated: '12-12',
      title: '新标题',
      summary: '新摘要',
      topic: '新专题',
      kind: 'pitfall',
      privateNote: '新备注',
      body: '新正文',
      hits: 12,
      outdated: true,
      vars: [{ key: '项目名', value: '现在填的值' }],
      history: [
        { ver: 'v3', date: '12-12', note: '编辑：标题', del: '', add: '' },
        { ver: 'v2', date: '12-05', note: '编辑：正文', del: '', add: '' },
        { ver: 'v1', date: '12-01', note: '手动新建入库', del: '', add: '' }
      ]
    }

    const result = buildRollbackEntry(current, target, '12-13')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const entry = result.entry

    expect(entry).toMatchObject({
      id: 'lib-t',
      version: 'v4',
      updated: '12-13',
      title: '旧标题',
      summary: '旧摘要',
      topic: '旧专题',
      kind: 'doc',
      privateNote: '旧备注',
      body: '旧正文'
    })
    // Usage state is not content: it stays exactly as it is now.
    expect(entry.hits).toBe(12)
    expect(entry.outdated).toBe(true)
    expect(entry.vars).toEqual([{ key: '项目名', value: '现在填的值' }])
    // Nothing is deleted: the version rolled back from is still in the list.
    expect(entry.history.map((item) => item.ver)).toEqual(['v4', 'v3', 'v2', 'v1'])
    expect(entry.history[0].note).toBe('退回自 v1')
    expect(target).toEqual(frozen)
  })

  it('switches between a body entry and a multi-file template', () => {
    const bodyEntry = makeEntry({ body: '单段正文', files: undefined })
    const fileEntry: VaultEntry = {
      ...bodyEntry,
      body: undefined,
      files: [{ name: 'main.py', content: 'print(1)' }]
    }

    const toFiles = buildRollbackEntry(bodyEntry, fileEntry, '12-13')
    expect(toFiles.ok).toBe(true)
    if (toFiles.ok) {
      expect(toFiles.entry.files).toEqual([{ name: 'main.py', content: 'print(1)' }])
      expect(toFiles.entry.body).toBeUndefined()
    }

    const toBody = buildRollbackEntry(fileEntry, bodyEntry, '12-13')
    expect(toBody.ok).toBe(true)
    if (toBody.ok) {
      expect(toBody.entry.body).toBe('单段正文')
      expect(toBody.entry.files).toBeUndefined()
    }
  })

  it('refuses to create an empty version when the content is already identical', () => {
    const current = makeEntry({ version: 'v2', history: [] })
    const result = buildRollbackEntry(current, { ...current, version: 'v1' }, '12-13')
    expect(result).toEqual({ ok: false, error: '当前内容已经和这个版本一致，无需退回' })
  })

  it('can go back and forth without losing any version', () => {
    const v1 = makeEntry({ body: '第一版' })
    const v2 = bumpEntryVersion(v1, { ...v1, body: '第二版' }, ['body'], '12-02')
    const back = buildRollbackEntry(v2, v1, '12-03')
    expect(back.ok).toBe(true)
    if (!back.ok) return
    expect(back.entry.body).toBe('第一版')
    expect(back.entry.version).toBe('v3')

    const forward = buildRollbackEntry(back.entry, v2, '12-04')
    expect(forward.ok).toBe(true)
    if (!forward.ok) return
    expect(forward.entry.body).toBe('第二版')
    expect(forward.entry.version).toBe('v4')
    expect(forward.entry.history.map((item) => item.ver)).toEqual(['v4', 'v3', 'v2', 'v1'])
  })
})

describe('buildEntryDiff', () => {
  it('shows only the parts that differ, with removed lines first', () => {
    const current = makeEntry({ version: 'v2', title: '新标题', body: '一\n二\n三' })
    const older = makeEntry({ version: 'v1', title: '旧标题', body: '一\n旧二\n三' })
    const diff = buildEntryDiff(current, older)

    expect(diff.sections.map((section) => section.label)).toEqual(['标题', '正文'])
    expect(diff.removed).toBe(2)
    expect(diff.added).toBe(2)
    const body = diff.sections[1]
    expect(body.rows.map((row) => row.type)).toEqual(['same', 'del', 'add', 'same'])
  })

  it('reports no difference for identical content', () => {
    const entry = makeEntry()
    expect(buildEntryDiff(entry, { ...entry, hits: 99, version: 'v9' })).toEqual({
      sections: [],
      added: 0,
      removed: 0
    })
  })

  it('folds long unchanged runs into one gap row', () => {
    const before = Array.from({ length: 30 }, (_, idx) => `行 ${idx}`).join('\n')
    const after = `${before}\n新增的一行`
    const diff = buildEntryDiff(makeEntry({ body: before }), makeEntry({ body: after }))

    const rows = diff.sections[0].rows
    expect(rows[0]).toEqual({ type: 'gap', text: '⋯ 省略 28 行未改动' })
    expect(rows.slice(-2)).toEqual([
      { type: 'same', text: '行 29' },
      { type: 'add', text: '新增的一行' }
    ])
  })

  it('compares multi-file templates per file and labels only the changed ones', () => {
    const base = makeEntry({
      body: undefined,
      files: [
        { name: 'a.txt', content: '不变' },
        { name: 'b.txt', content: '新的 b' }
      ]
    })
    const older = makeEntry({
      body: undefined,
      files: [
        { name: 'a.txt', content: '不变' },
        { name: 'b.txt', content: '旧的 b' },
        { name: 'c.txt', content: '只有旧版有' }
      ]
    })
    const diff = buildEntryDiff(base, older)

    expect(diff.sections.map((section) => section.label)).toEqual(['文件 b.txt', '文件 c.txt'])
    expect(diff.sections[0].rows).toEqual([
      { type: 'del', text: '新的 b' },
      { type: 'add', text: '旧的 b' }
    ])
    expect(diff.sections[1].rows).toEqual([{ type: 'add', text: '只有旧版有' }])
  })

  it('never shows the private note text, only that it differs', () => {
    const diff = buildEntryDiff(
      makeEntry({ privateNote: '现在的秘密' }),
      makeEntry({ privateNote: '以前的秘密' })
    )
    expect(diff.sections).toHaveLength(1)
    expect(diff.sections[0].label).toBe('私密备注')
    expect(JSON.stringify(diff)).not.toContain('秘密')
  })
})
