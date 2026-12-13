import { describe, expect, it } from 'vitest'
import {
  CORE_SKILL_SLUG,
  MIN_TOPIC_ENTRIES,
  buildCoreSkill,
  buildTopicSkill,
  collectTopicReadiness,
  isSafeSkillSlug,
  parseSkillFile,
  slugifyTopic,
  toYamlScalar
} from './skills'
import type { SkillSummary, VaultEntry } from './types'
import { resolveVaultPaths } from './vault'

function makeEntry(overrides: Partial<VaultEntry> & { id: string; title: string }): VaultEntry {
  return {
    kind: 'pitfall',
    topic: 'Windows 发给朋友',
    version: 'v1',
    hits: 0,
    updated: '12-13',
    outdated: false,
    summary: '',
    privateNote: '',
    history: [],
    body: '正文',
    ...overrides
  }
}

function makeSkill(overrides: Partial<SkillSummary> & { slug: string }): SkillSummary {
  return {
    name: overrides.slug,
    description: '',
    builtin: false,
    topic: '',
    entryCount: 0,
    updatedAt: '2026-12-13T00:00:00.000Z',
    size: 0,
    ok: true,
    ...overrides
  }
}

describe('skill folder names', () => {
  it('accepts only lowercase words joined by single hyphens', () => {
    expect(isSafeSkillSlug(CORE_SKILL_SLUG)).toBe(true)
    expect(isSafeSkillSlug('windows-1a2b3c')).toBe(true)
    expect(isSafeSkillSlug('a1')).toBe(true)
    expect(isSafeSkillSlug('Windows')).toBe(false)
    expect(isSafeSkillSlug('a_b')).toBe(false)
    expect(isSafeSkillSlug('a--b')).toBe(false)
    expect(isSafeSkillSlug('-a')).toBe(false)
    expect(isSafeSkillSlug('a-')).toBe(false)
    expect(isSafeSkillSlug('a/b')).toBe(false)
    expect(isSafeSkillSlug('../x')).toBe(false)
    expect(isSafeSkillSlug('con')).toBe(false)
    expect(isSafeSkillSlug('')).toBe(false)
    expect(isSafeSkillSlug(undefined)).toBe(false)
    expect(isSafeSkillSlug('a'.repeat(65))).toBe(false)
  })

  it('keeps plain Latin topics readable and gives every other topic a unique, safe name', () => {
    expect(slugifyTopic('Python Automation')).toBe('python-automation')
    expect(slugifyTopic('python-automation')).toBe('python-automation')

    const chinese = slugifyTopic('Windows 发给朋友')
    expect(chinese.startsWith('windows-')).toBe(true)
    expect(isSafeSkillSlug(chinese)).toBe(true)
    expect(slugifyTopic('Windows 发给朋友')).toBe(chinese)
    expect(slugifyTopic('学习复盘').startsWith('topic-')).toBe(true)

    // Topics that only differ by punctuation must never share one folder.
    expect(slugifyTopic('C++')).not.toBe(slugifyTopic('C#'))
    expect(slugifyTopic('学习复盘')).not.toBe(slugifyTopic('学习计划'))
    for (const topic of ['C++', 'C#', '学习复盘', 'Windows 发给朋友', 'compound vault manager']) {
      expect(isSafeSkillSlug(slugifyTopic(topic))).toBe(true)
    }

    // The built-in skill folder can never be taken by a topic.
    expect(slugifyTopic('compound vault manager')).not.toBe(CORE_SKILL_SLUG)
    expect(slugifyTopic('compound-vault-manager')).not.toBe(CORE_SKILL_SLUG)

    const long = slugifyTopic(`${'a'.repeat(40)} ${'b'.repeat(40)}`)
    expect(isSafeSkillSlug(long)).toBe(true)
    expect(long.length).toBeLessThanOrEqual(64)
  })
})

describe('frontmatter values', () => {
  it('leaves plain text alone and quotes anything a YAML reader could misread', () => {
    expect(toYamlScalar('炼丹炉「经验管家」')).toBe('炼丹炉「经验管家」')
    expect(toYamlScalar('一行\n两行\t文字')).toBe('一行 两行 文字')
    expect(toYamlScalar('  ')).toBe('""')
    expect(toYamlScalar('比例 3: 1')).toBe('"比例 3: 1"')
    expect(toYamlScalar('他说 "你好"')).toBe('"他说 \\"你好\\""')
    expect(toYamlScalar('C:\\工具')).toBe('"C:\\\\工具"')
    expect(toYamlScalar('- 列表开头')).toBe('"- 列表开头"')
  })
})

describe('built-in butler skill', () => {
  const paths = resolveVaultPaths('C:\\Users\\test\\炼丹炉\\CompoundVault')
  const skill = buildCoreSkill(paths)

  it('is a standard SKILL.md that names the inbox, the readable mirror and the queue', () => {
    const parsed = parseSkillFile(skill)
    expect(parsed.ok).toBe(true)
    expect(parsed.name).toBe(CORE_SKILL_SLUG)
    expect(parsed.description).toContain('经验管家')
    expect(parsed.topic).toBe('')

    expect(skill.startsWith('---\n')).toBe(true)
    expect(skill).toContain(paths.inboxDir)
    expect(skill).toContain(paths.markdownDir)
    expect(skill).toContain(paths.queueDir)
    expect(skill).toContain(paths.skillsDir)
    expect(skill).toContain('绝不覆盖已有文件')
  })

  it('writes the draft contract that used to live only in the code', () => {
    for (const field of [
      '"title"',
      '"kind"',
      '"topic"',
      '"summary"',
      '"body"',
      '"vars"',
      '"files"',
      '"privateNote"',
      '"agent"',
      '"source"'
    ]) {
      expect(skill).toContain(field)
    }
    for (const extension of ['.json', '.md', '.markdown', '.txt']) {
      expect(skill).toContain(`\`${extension}\``)
    }
    expect(skill).toContain('outdated: true')
    expect(skill).toContain('只读不改')
  })
})

describe('condensing one topic into a skill', () => {
  const entries: VaultEntry[] = [
    makeEntry({
      id: 'lib-1',
      kind: 'template',
      title: 'Python 自动化脚本起手模板',
      summary: '新建脚本直接铺好目录',
      hits: 9,
      version: 'v3',
      privateNote: '已清掉旧版内网代理地址',
      vars: [{ key: '项目名', value: '发票自动整理' }],
      files: [
        { name: 'main.py', content: 'print("{{项目名}}")' },
        { name: '启动.bat', content: '@echo off\npause' }
      ]
    }),
    makeEntry({
      id: 'lib-2',
      kind: 'pitfall',
      title: 'Windows 中文路径避坑',
      summary: '禁止假设当前路径',
      hits: 8,
      body: '所有路径基于程序本体目录。'
    }),
    makeEntry({
      id: 'lib-3',
      kind: 'doc',
      title: '已失效的旧规则',
      hits: 99,
      outdated: true,
      body: '这条已经不用了。'
    })
  ]
  const skill = buildTopicSkill('Windows 发给朋友', entries, new Date('2026-12-13T08:00:00.000Z'))

  it('produces a parseable SKILL.md that remembers its topic', () => {
    const parsed = parseSkillFile(skill)
    expect(parsed.ok).toBe(true)
    expect(parsed.name).toBe(slugifyTopic('Windows 发给朋友'))
    expect(parsed.description).toContain('Windows 发给朋友')
    expect(parsed.topic).toBe('Windows 发给朋友')
    expect(parsed.entryCount).toBe(2)
    expect(skill).toContain('<!-- forge-skill topic=')
    expect(skill).toContain('generated=2026-12-13T08:00:00.000Z')
  })

  it('includes every valid entry by kind and leaves out outdated ones and private notes', () => {
    expect(skill).toContain('## 必须遵守的踩坑法则（1 条）')
    expect(skill).toContain('## 可复用的代码与骨架模板（1 条）')
    expect(skill).not.toContain('## 文档与学习模板')
    expect(skill).toContain('### 1. Windows 中文路径避坑')
    expect(skill).toContain('所有路径基于程序本体目录。')
    expect(skill).toContain('### 1. Python 自动化脚本起手模板')
    expect(skill).toContain('#### main.py')
    expect(skill).toContain('print("{{项目名}}")')
    expect(skill).toContain('`{{项目名}}` = 发票自动整理')
    expect(skill).toContain('另有 1 条已标失效，未纳入')
    expect(skill).not.toContain('已失效的旧规则')
    expect(skill).not.toContain('这条已经不用了。')
    expect(skill).not.toContain('内网代理地址')
    expect(skill).toContain('lib-1（v3 · 更新于 12-13）')
  })

  it('clips very long content and caps the number of entries so the file stays readable', () => {
    const many = Array.from({ length: 15 }, (_, idx) =>
      makeEntry({
        id: `lib-${idx}`,
        title: `经验 ${idx}`,
        hits: 100 - idx,
        body: idx === 0 ? '长'.repeat(5000) : '短正文'
      })
    )
    const big = buildTopicSkill('专题', many)

    expect(parseSkillFile(big).entryCount).toBe(12)
    expect(big).toContain('复用次数最少的 3 条未纳入')
    expect(big).not.toContain('经验 14')
    expect(big).toContain('长'.repeat(3000))
    expect(big).not.toContain('长'.repeat(3001))
    expect(big).toContain('内容较长，已截断')
  })

  it('uses a longer fence when a template file itself contains code fences', () => {
    const withFence = buildTopicSkill('专题', [
      makeEntry({
        id: 'lib-1',
        kind: 'template',
        title: '带围栏的模板',
        files: [{ name: 'README.md', content: '```python\nprint(1)\n```' }]
      }),
      makeEntry({ id: 'lib-2', title: '第二条' })
    ])
    expect(withFence).toContain('````\n```python\nprint(1)\n```\n````')
  })

  it('round-trips a topic with characters that need quoting', () => {
    const tricky = buildTopicSkill('比例 3: 1 的 "坑"', [
      makeEntry({ id: 'lib-1', title: 'A' }),
      makeEntry({ id: 'lib-2', title: 'B' })
    ])
    const parsed = parseSkillFile(tricky)
    expect(parsed.ok).toBe(true)
    expect(parsed.topic).toBe('比例 3: 1 的 "坑"')
    expect(parsed.description).toContain('比例 3: 1 的 "坑"')
  })
})

describe('topic readiness', () => {
  const entries: VaultEntry[] = [
    makeEntry({ id: 'lib-1', topic: 'Windows 发给朋友', kind: 'template', title: 'A', hits: 9 }),
    makeEntry({ id: 'lib-2', topic: 'Windows 发给朋友', kind: 'pitfall', title: 'B', hits: 8 }),
    makeEntry({ id: 'lib-3', topic: '学习复盘', kind: 'doc', title: 'C', hits: 5 }),
    makeEntry({ id: 'lib-4', topic: '旧专题', kind: 'doc', title: 'D', hits: 7, outdated: true })
  ]

  it('counts only valid entries, reports what is missing and puts ready topics first', () => {
    const topics = collectTopicReadiness(entries, [])

    expect(topics.map((item) => item.topic)).toEqual(['Windows 发给朋友', '学习复盘', '旧专题'])
    expect(topics[0]).toMatchObject({
      total: 2,
      valid: 2,
      outdated: 0,
      hits: 17,
      ready: true,
      missing: 0,
      condensed: false,
      slug: slugifyTopic('Windows 发给朋友')
    })
    expect(topics[1]).toMatchObject({ valid: 1, ready: false, missing: MIN_TOPIC_ENTRIES - 1 })
    expect(topics[2]).toMatchObject({ total: 1, valid: 0, outdated: 1, hits: 0, ready: false })
  })

  it('marks a topic as condensed only when its own skill file exists', () => {
    const slug = slugifyTopic('Windows 发给朋友')
    const topics = collectTopicReadiness(entries, [
      makeSkill({ slug: CORE_SKILL_SLUG, builtin: true }),
      makeSkill({ slug: 'other-folder', topic: 'Windows 发给朋友' })
    ])
    expect(topics[0]?.condensed).toBe(false)

    const condensed = collectTopicReadiness(entries, [makeSkill({ slug, topic: 'Windows 发给朋友' })])
    expect(condensed[0]?.condensed).toBe(true)
  })

  it('writes only the sections a topic really has', () => {
    const docsOnly = buildTopicSkill('学习复盘', [
      makeEntry({ id: 'a', kind: 'doc', title: '速通卡' }),
      makeEntry({ id: 'b', kind: 'doc', title: '复盘模板' })
    ])
    expect(docsOnly).toContain('## 文档与学习模板（2 条）')
    expect(docsOnly).not.toContain('## 必须遵守的踩坑法则')
    expect(docsOnly).not.toContain('## 可复用的代码与骨架模板')
    expect(parseSkillFile(docsOnly).description).toContain('文档 2 条')
  })
})
