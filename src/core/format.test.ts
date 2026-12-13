import { describe, expect, it } from 'vitest'
import {
  entryToMarkdown,
  extractTopics,
  filterEntries,
  getKindInfo,
  parseTemplateSegments
} from './format'
import { createStarterEntries } from './seed'
import { renderTemplateText } from './template'

describe('core formatting and filtering helpers', () => {
  it('filters entries by topic, kind, and search query', () => {
    const entries = createStarterEntries()
    expect(filterEntries(entries, 'all', 'all', '')).toHaveLength(3)
    expect(filterEntries(entries, 'Windows 发给朋友', 'all', '')).toHaveLength(2)
    expect(filterEntries(entries, 'all', 'pitfall', '')).toHaveLength(1)
    expect(filterEntries(entries, 'all', 'all', '中文路径')).toHaveLength(1)
    expect(filterEntries(entries, '学习复盘', 'template', '')).toHaveLength(0)
  })

  it('searches title, summary, topic, body, file content and private note; every term must match', () => {
    const entries = createStarterEntries()
    expect(filterEntries(entries, 'all', 'all', 'UTF-8')).toHaveLength(2)
    expect(filterEntries(entries, 'all', 'all', 'OUT.mkdir')).toHaveLength(1)
    expect(filterEntries(entries, 'all', 'all', '内网代理')).toHaveLength(1)
    expect(filterEntries(entries, 'all', 'all', 'python 启动')).toHaveLength(1)
    expect(filterEntries(entries, 'all', 'all', 'python 学习')).toHaveLength(0)
    expect(filterEntries(entries, 'Windows 发给朋友', 'pitfall', 'UTF-8')).toHaveLength(1)
  })

  it('aggregates topics with counts preserving order', () => {
    const topics = extractTopics(createStarterEntries())
    expect(topics).toEqual([
      { name: 'Windows 发给朋友', count: 2 },
      { name: '学习复盘', count: 1 }
    ])
  })

  it('maps entry kinds to display labels and dot classes', () => {
    expect(getKindInfo('pitfall')).toEqual({ label: '踩坑法则', dotClass: 'k-pitfall' })
    expect(getKindInfo('template')).toEqual({ label: '代码/骨架', dotClass: 'k-template' })
    expect(getKindInfo('doc')).toEqual({ label: '文档模板', dotClass: 'k-doc' })
  })

  it('parses template variable segments safely without HTML injection', () => {
    const segments = parseTemplateSegments('Hello {{作者}} -> {{未知}}', [
      { key: '作者', value: '阿林' }
    ])
    expect(segments).toEqual([
      { text: 'Hello ', isVar: false },
      { text: '阿林', isVar: true, key: '作者' },
      { text: ' -> {{未知}}', isVar: false }
    ])
  })

  it('keeps the placeholder of an unfilled variable so preview matches the output', () => {
    const segments = parseTemplateSegments('{{作者}} / {{未知}}', [{ key: '作者', value: '  ' }])
    expect(segments).toEqual([
      { text: '{{作者}}', isVar: true, key: '作者', unfilled: true },
      { text: ' / {{未知}}', isVar: false }
    ])
  })

  it('renders plain text and excludes privateNote from generated Markdown', () => {
    const entries = createStarterEntries()
    const tpl = entries[0]
    expect(renderTemplateText('OUT = "{{输出目录}}" by {{作者}}', tpl.vars)).toBe(
      'OUT = "output" by 阿林'
    )

    const md = entryToMarkdown(tpl)
    expect(md).toContain('## 模板文件')
    expect(md).toContain('main.py')
    expect(md).not.toContain(tpl.privateNote)
  })
})
