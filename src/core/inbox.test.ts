import { describe, expect, it } from 'vitest'
import { draftFormat, isDraftFileName, parseInboxDraft } from './inbox'

describe('draft file names', () => {
  it('accepts plain draft file names, including Chinese ones', () => {
    expect(isDraftFileName('draft.json')).toBe(true)
    expect(isDraftFileName('20261213-双击闪退修复.md')).toBe(true)
    expect(isDraftFileName('notes.MD')).toBe(true)
    expect(isDraftFileName('memo.markdown')).toBe(true)
    expect(isDraftFileName('memo.txt')).toBe(true)
  })

  it('rejects anything that is not a plain draft file name', () => {
    const bad: unknown[] = [
      '../evil.json',
      'sub/dir.json',
      'a\\b.json',
      '.hidden.json',
      'draft.pdf',
      'draft',
      'draft.json.',
      'CON.json',
      'C:evil.json',
      '',
      42,
      null
    ]
    for (const name of bad) {
      expect(isDraftFileName(name)).toBe(false)
    }
  })

  it('detects the format from the extension', () => {
    expect(draftFormat('a.json')).toBe('json')
    expect(draftFormat('a.md')).toBe('markdown')
    expect(draftFormat('a.markdown')).toBe('markdown')
    expect(draftFormat('a.txt')).toBe('text')
  })
})

describe('parseInboxDraft: JSON', () => {
  it('reads a complete draft', () => {
    const parsed = parseInboxDraft(
      'd.json',
      JSON.stringify({
        title: ' 标题 ',
        kind: 'pitfall',
        topic: ' 专题 ',
        summary: ' 摘要 ',
        body: '第一行\r\n第二行',
        privateNote: ' 备注 ',
        agent: 'DeepSeek Harness',
        source: '会话 12'
      })
    )

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.draft).toEqual({
      title: '标题',
      kind: 'pitfall',
      topic: '专题',
      summary: '摘要',
      body: '第一行\n第二行',
      privateNote: '备注'
    })
    expect(parsed.meta).toEqual({ agent: 'DeepSeek Harness', source: '会话 12', createdAt: '' })
    expect(parsed.files).toEqual([])
    expect(parsed.vars).toEqual([])
  })

  it('fills in safe defaults and accepts the content alias and an entry wrapper', () => {
    const parsed = parseInboxDraft(
      'd.json',
      JSON.stringify({ entry: { title: '标题', content: '正文', kind: 'weird' }, agent: 'WorkBuddy' })
    )

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.draft.kind).toBe('pitfall')
    expect(parsed.draft.topic).toBe('日常沉淀')
    expect(parsed.draft.body).toBe('正文')
    expect(parsed.draft.summary).toBe('正文')
    expect(parsed.meta.agent).toBe('WorkBuddy')
  })

  it('reads a multi-file template draft with fill-in variables', () => {
    const parsed = parseInboxDraft(
      't.json',
      JSON.stringify({
        title: '骨架',
        kind: 'template',
        topic: 'T',
        files: [
          { name: 'src/main.py', content: 'print("{{项目名}}")' },
          { name: 'README.md', content: '# {{项目名}}' }
        ],
        vars: [{ key: '项目名', value: '报销' }]
      })
    )

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.files).toEqual([
      { name: 'src/main.py', content: 'print("{{项目名}}")' },
      { name: 'README.md', content: '# {{项目名}}' }
    ])
    expect(parsed.vars).toEqual([{ key: '项目名', value: '报销' }])
  })

  it('explains why a draft cannot be used', () => {
    const draft = (value: unknown): string => JSON.stringify(value)

    expect(parseInboxDraft('d.json', '{not json')).toEqual({
      ok: false,
      reason: '不是有效的 JSON 格式'
    })
    expect(parseInboxDraft('d.json', '[]')).toEqual({
      ok: false,
      reason: '草稿内容不是 JSON 对象'
    })
    expect(parseInboxDraft('d.json', draft({ body: '正文' }))).toEqual({
      ok: false,
      reason: '请输入标题'
    })
    expect(parseInboxDraft('d.json', draft({ title: '标题' }))).toEqual({
      ok: false,
      reason: '请输入可复用内容'
    })
    expect(parseInboxDraft('d.json', draft({ title: 't'.repeat(200), body: 'x' }))).toEqual({
      ok: false,
      reason: '标题请控制在 120 字以内'
    })
    expect(parseInboxDraft('d.json', draft({ title: '标题', body: 'x', files: 'x' }))).toEqual({
      ok: false,
      reason: '模板文件格式无效'
    })
    expect(
      parseInboxDraft('d.json', draft({ title: '标题', body: 'x', files: [{ name: '../evil.py', content: 'x' }] }))
    ).toEqual({ ok: false, reason: '模板文件名无效：文件名不能包含上级目录（..）' })
    expect(
      parseInboxDraft('d.json', draft({ title: '标题', body: 'x', files: [{ name: 'a.py', content: '  ' }] }))
    ).toEqual({ ok: false, reason: '模板文件「a.py」没有内容' })
    expect(
      parseInboxDraft(
        'd.json',
        draft({
          title: '标题',
          body: 'x',
          files: [
            { name: 'a.py', content: '1' },
            { name: 'a.py', content: '2' }
          ]
        })
      )
    ).toEqual({ ok: false, reason: '模板文件「a.py」重复' })
    expect(parseInboxDraft('d.json', draft({ title: '标题', body: 'x', vars: 'x' }))).toEqual({
      ok: false,
      reason: '填空变量格式无效'
    })
  })
})

describe('parseInboxDraft: Markdown and plain text', () => {
  it('reads a header block', () => {
    const raw = [
      '---',
      'title: 双击闪退修复',
      'kind: pitfall',
      'topic: Windows 发给朋友',
      'summary: 入口加 pause',
      'agent: DeepSeek Harness',
      '---',
      '',
      '# 标题',
      '',
      '正文第一行',
      '正文第二行'
    ].join('\n')

    const parsed = parseInboxDraft('d.md', raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.draft).toEqual({
      title: '双击闪退修复',
      kind: 'pitfall',
      topic: 'Windows 发给朋友',
      summary: '入口加 pause',
      body: '# 标题\n\n正文第一行\n正文第二行',
      privateNote: ''
    })
    expect(parsed.meta.agent).toBe('DeepSeek Harness')
  })

  it('falls back to the first heading, then to the file name', () => {
    const heading = parseInboxDraft('a.md', '# 第一个标题\n\n正文')
    expect(heading.ok).toBe(true)
    if (heading.ok) {
      expect(heading.draft.title).toBe('第一个标题')
      expect(heading.draft.topic).toBe('日常沉淀')
      expect(heading.draft.kind).toBe('pitfall')
    }

    const named = parseInboxDraft('2026-12-13-闪退.md', '只有正文')
    expect(named.ok).toBe(true)
    if (named.ok) {
      expect(named.draft.title).toBe('2026-12-13-闪退')
      expect(named.draft.summary).toBe('只有正文')
    }
  })

  it('treats an unclosed header block as plain content', () => {
    const parsed = parseInboxDraft('a.md', '---\ntitle: x\n正文')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.draft.title).toBe('a')
    expect(parsed.draft.body).toBe('---\ntitle: x\n正文')
  })

  it('reads plain text files', () => {
    const parsed = parseInboxDraft('memo.txt', '第一行\n第二行')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.draft.title).toBe('memo')
    expect(parsed.draft.body).toBe('第一行\n第二行')
  })

  it('rejects a file without usable content', () => {
    expect(parseInboxDraft('a.md', '---\ntitle: x\n---\n')).toEqual({
      ok: false,
      reason: '请输入可复用内容'
    })
    expect(parseInboxDraft('a.md', '   \n')).toEqual({
      ok: false,
      reason: '请输入可复用内容'
    })
  })

  it('tolerates a UTF-8 byte order mark and CRLF line endings', () => {
    const parsed = parseInboxDraft('a.md', '\uFEFF---\r\ntitle: 标题\r\n---\r\n正文\r\n第二行')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.draft.title).toBe('标题')
    expect(parsed.draft.body).toBe('正文\n第二行')
  })
})
