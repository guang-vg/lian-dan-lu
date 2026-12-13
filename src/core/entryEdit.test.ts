import { describe, expect, it } from 'vitest'
import {
  applyEntryPatch,
  buildEntryFromDraft,
  formatDateTime,
  isSafeEntryId,
  summarizeContent,
  todayStamp,
  validateEntryDraft
} from './entryEdit'
import { createStarterEntries } from './seed'

describe('entry draft validation', () => {
  it('accepts a complete draft and trims whitespace and CRLF line endings', () => {
    const result = validateEntryDraft({
      title: '  Windows 批处理闪退  ',
      kind: 'pitfall',
      topic: ' Windows 发给朋友 ',
      summary: ' 摘要 ',
      body: '第一行\r\n第二行  ',
      privateNote: ' 私密 '
    })

    expect(result.ok).toBe(true)
    expect(result.errors).toEqual({})
    expect(result.draft).toEqual({
      title: 'Windows 批处理闪退',
      kind: 'pitfall',
      topic: 'Windows 发给朋友',
      summary: '摘要',
      body: '第一行\n第二行',
      privateNote: '私密'
    })
  })

  it('reports missing title, topic and content and falls back to a safe kind', () => {
    const result = validateEntryDraft({ title: ' ', kind: 'weird' })

    expect(result.ok).toBe(false)
    expect(result.errors.title).toBe('请输入标题')
    expect(result.errors.topic).toBe('请填写专题')
    expect(result.errors.body).toBe('请输入可复用内容')
    expect(result.draft.kind).toBe('pitfall')
  })

  it('never throws on non-object input', () => {
    expect(validateEntryDraft(null).ok).toBe(false)
    expect(validateEntryDraft('x').ok).toBe(false)
    expect(validateEntryDraft(undefined).ok).toBe(false)
  })
})

describe('buildEntryFromDraft', () => {
  it('creates a v1 entry with derived summary and creation stamp', () => {
    const now = new Date(2026, 11, 13, 9, 30)
    const entry = buildEntryFromDraft(
      {
        title: '速通卡',
        kind: 'doc',
        topic: '学习复盘',
        summary: '',
        body: '# 标题\n\n正文',
        privateNote: 'n'
      },
      'lib-x',
      now
    )

    expect(entry.id).toBe('lib-x')
    expect(entry.version).toBe('v1')
    expect(entry.hits).toBe(0)
    expect(entry.outdated).toBe(false)
    expect(entry.updated).toBe('12-13')
    expect(entry.createdAt).toBe(now.toISOString())
    expect(entry.summary).toBe('# 标题')
    expect(entry.privateNote).toBe('n')
    expect(entry.history).toEqual([
      { ver: 'v1', date: '12-13', note: '手动新建入库', del: '- 无', add: '+ 新增条目' }
    ])
  })

  it('summarizes the first non-empty line and truncates long ones', () => {
    expect(summarizeContent('\n\n  短句  \n后文')).toBe('短句')
    expect(summarizeContent('a'.repeat(80))).toBe(`${'a'.repeat(60)}…`)
    expect(summarizeContent('')).toBe('')
  })

  it('builds a multi-file template entry with fill-in variables and a custom v1 note', () => {
    const now = new Date(2026, 11, 13, 9, 30)
    const entry = buildEntryFromDraft(
      {
        title: '脚本骨架',
        kind: 'template',
        topic: 'Windows 发给朋友',
        summary: '',
        body: '',
        privateNote: ''
      },
      'lib-y',
      now,
      {
        vars: [{ key: '项目名', value: '报销整理' }],
        files: [
          { name: 'main.py', content: 'print("{{项目名}}")' },
          { name: 'README.md', content: '# {{项目名}}' }
        ],
        note: '由 DeepSeek Harness 投递草稿转正'
      }
    )

    expect(entry.version).toBe('v1')
    expect(entry.files).toHaveLength(2)
    expect(entry.body).toBeUndefined()
    expect(entry.vars).toEqual([{ key: '项目名', value: '报销整理' }])
    expect(entry.summary).toBe('print("{{项目名}}")')
    expect(entry.history[0].note).toBe('由 DeepSeek Harness 投递草稿转正')
  })
})

describe('applyEntryPatch', () => {
  it('marks an entry outdated without touching other fields or creating a version', () => {
    const [entry] = createStarterEntries()
    const frozen = JSON.parse(JSON.stringify(entry))
    const result = applyEntryPatch(entry, { outdated: true }, new Date(2026, 11, 13))

    expect(result.ok).toBe(true)
    expect(result.changed).toBe(true)
    expect(result.entry?.outdated).toBe(true)
    expect(result.entry?.updated).toBe('12-13')
    expect(result.entry?.title).toBe(entry.title)
    expect(result.entry?.version).toBe(entry.version)
    expect(result.entry?.history).toEqual(entry.history)
    expect(entry).toEqual(frozen)
  })

  it('edits title, topic, private note and body as a new version with a change record', () => {
    const entry = createStarterEntries()[1]
    const result = applyEntryPatch(entry, {
      title: '  新标题 ',
      topic: '新专题',
      privateNote: '新备注',
      body: '新正文\r\n第二行'
    })

    expect(result.ok).toBe(true)
    expect(result.entry).toMatchObject({
      title: '新标题',
      topic: '新专题',
      privateNote: '新备注',
      body: '新正文\n第二行',
      version: 'v3'
    })

    const history = result.entry?.history ?? []
    expect(history).toHaveLength(entry.history.length + 1)
    expect(history[0]).toMatchObject({
      ver: 'v3',
      date: todayStamp(),
      note: '编辑：标题、专题、正文、私密备注'
    })
    // The record is a short summary: it names the changed parts and never quotes the private note.
    expect(history[0].del).toContain('- 标题：Windows 中文路径与工作目录避坑法则')
    expect(history[0].del).toContain('- 专题：Windows 发给朋友')
    expect(history[0].del).toContain('- … 另有 2 项')
    expect(history[0].add).toContain('+ 标题：新标题')
    expect(history[0].add).toContain('+ 新正文')
    expect(history[0].add).toContain('+ 私密备注：已修改')
    expect(history[0].del).not.toContain('新备注')
    expect(history[0].add).not.toContain('新备注')
    // Older records stay untouched, newest first.
    expect(history.slice(1)).toEqual(entry.history)
  })

  it('edits a single file of a multi-file template and leaves the others untouched', () => {
    const entry = createStarterEntries()[0]
    const result = applyEntryPatch(entry, { fileIndex: 1, fileContent: '@echo off\r\nrem 新内容' })

    expect(result.ok).toBe(true)
    expect(result.entry?.files?.[1]).toEqual({ name: '启动.bat', content: '@echo off\nrem 新内容' })
    expect(result.entry?.files?.[0]).toEqual(entry.files?.[0])
    expect(result.entry?.files?.[2]).toEqual(entry.files?.[2])
    expect(result.entry?.version).toBe('v4')
    expect(result.entry?.history?.[0]).toMatchObject({ ver: 'v4', note: '编辑：模板文件' })
    expect(result.entry?.history?.[0].add).toContain('+ [启动.bat] rem 新内容')
    expect(result.entry?.history?.[0].del).toContain('- [启动.bat] chcp 65001 >nul')
    expect(result.entry?.history?.[0].del).toContain('- [启动.bat] … 另有 2 行')
  })

  it('derives a summary again when the user clears it', () => {
    const entry = createStarterEntries()[1]
    const result = applyEntryPatch(entry, { summary: '   ' })

    expect(result.ok).toBe(true)
    expect(result.entry?.summary).toBe('【触发场景】编写要发给朋友双击运行的 Windows 工具或自动化脚本。')
    expect(result.entry?.version).toBe('v3')
    expect(result.entry?.history?.[0].note).toBe('编辑：摘要')
  })

  it('rejects invalid patches with a user-facing message', () => {
    const entry = createStarterEntries()[0]
    expect(applyEntryPatch(entry, null).ok).toBe(false)
    expect(applyEntryPatch(entry, { title: '  ' }).error).toBe('请输入标题')
    expect(applyEntryPatch(entry, { kind: 'weird' }).error).toBe('类型无效')
    expect(applyEntryPatch(entry, { topic: '' }).error).toBe('请填写专题')
    expect(applyEntryPatch(entry, { outdated: 'yes' }).error).toBe('失效标记无效')
    expect(applyEntryPatch(entry, { body: '正文' }).error).toBe('该条目为多文件模板，请按文件修改内容')
    expect(applyEntryPatch(entry, { fileIndex: 9, fileContent: 'x' }).error).toBe('要修改的文件不存在')
    expect(applyEntryPatch(entry, { fileIndex: 0, fileContent: '  ' }).error).toBe('请输入可复用内容')
  })

  it('updates template variables and rejects malformed ones', () => {
    const entry = createStarterEntries()[0]
    const result = applyEntryPatch(
      entry,
      { vars: [{ key: ' 项目名 ', value: '新项目' }, { key: '作者', value: '' }] },
      new Date(2026, 11, 13)
    )

    expect(result.ok).toBe(true)
    expect(result.changed).toBe(true)
    expect(result.entry?.vars).toEqual([
      { key: '项目名', value: '新项目' },
      { key: '作者', value: '' }
    ])
    expect(result.entry?.files).toEqual(entry.files)
    expect(result.entry?.updated).toBe('12-13')
    // Fill-in values are usage state: saving them must not create a new version.
    expect(result.entry?.version).toBe(entry.version)
    expect(result.entry?.history).toEqual(entry.history)

    expect(applyEntryPatch(entry, { vars: 'x' }).error).toBe('填空变量格式无效')
    expect(applyEntryPatch(entry, { vars: [{ key: 'a', value: 1 }] }).error).toBe('填空变量格式无效')
    expect(applyEntryPatch(entry, { vars: [{ key: 'a', value: 'x' }, { key: 'a', value: 'y' }] }).error).toBe(
      '填空变量「a」重复'
    )
  })

  it('reports no change when the same variable values are saved again', () => {
    const entry = createStarterEntries()[0]
    const result = applyEntryPatch(entry, { vars: entry.vars })
    expect(result.changed).toBe(false)
    expect(result.entry).toBe(entry)
  })

  it('reports no change for an identical patch', () => {
    const entry = createStarterEntries()[2]
    const result = applyEntryPatch(entry, { title: entry.title, summary: entry.summary })

    expect(result.ok).toBe(true)
    expect(result.changed).toBe(false)
    expect(result.entry).toBe(entry)
  })
})

describe('entry helpers', () => {
  it('only accepts safe entry ids', () => {
    expect(isSafeEntryId('lib-1')).toBe(true)
    expect(isSafeEntryId('lib-m8x1k2-9f3a1c')).toBe(true)
    expect(isSafeEntryId('../evil')).toBe(false)
    expect(isSafeEntryId('a/b')).toBe(false)
    expect(isSafeEntryId('a\\b')).toBe(false)
    expect(isSafeEntryId('')).toBe(false)
    expect(isSafeEntryId(42)).toBe(false)
  })

  it('formats timestamps and tolerates invalid ones', () => {
    expect(formatDateTime('not-a-date')).toBe('')
    expect(formatDateTime(new Date(2026, 11, 13, 9, 5).toISOString())).toBe('12-13 09:05')
  })

  it('stamps dates as MM-DD', () => {
    expect(todayStamp(new Date(2026, 0, 5))).toBe('01-05')
    expect(todayStamp(new Date(2026, 11, 13))).toBe('12-13')
  })
})
