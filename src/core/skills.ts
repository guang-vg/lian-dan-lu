import type { EntryKind, SkillSummary, TopicReadiness, VaultEntry, VaultPaths } from './types'
import { WINDOWS_RESERVED } from './fileNames'

/** Folder name of the built-in butler skill inside the open vault. */
export const CORE_SKILL_SLUG = 'compound-vault-manager'
/** Friendly name shown for the built-in skill; its frontmatter `name` stays the folder name. */
export const CORE_SKILL_TITLE = '经验管家'
/** A topic can be condensed once it holds at least this many valid (not outdated) entries. */
export const MIN_TOPIC_ENTRIES = 2

/** A skill stays readable for an Agent: only the most reused entries, each clipped to a sane size. */
const MAX_SKILL_ENTRIES = 12
const MAX_ENTRY_CHARS = 3000
const MAX_SLUG_LEN = 64
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PLAIN_TOPIC = /^[a-z0-9]+(?:[ -][a-z0-9]+)*$/
const YAML_SPECIAL = /[:#"'\\{}[\]&*!|>%@`,]/
const TOPIC_MARKER = /<!--\s*forge-skill\s+topic=(\S+)\s+entries=(\d+)\s+generated=\S+\s*-->/

const KIND_GROUPS: Array<{ kind: EntryKind; heading: string; label: string }> = [
  { kind: 'pitfall', heading: '必须遵守的踩坑法则', label: '踩坑法则' },
  { kind: 'template', heading: '可复用的代码与骨架模板', label: '模板' },
  { kind: 'doc', heading: '文档与学习模板', label: '文档' }
]

export interface ParsedSkillFile {
  ok: boolean
  reason?: string
  name: string
  description: string
  topic: string
  entryCount: number
}

/** A skill folder name is also a file name, so only lowercase words joined by single hyphens are allowed. */
export function isSafeSkillSlug(slug: unknown): slug is string {
  return (
    typeof slug === 'string' &&
    slug.length > 0 &&
    slug.length <= MAX_SLUG_LEN &&
    SLUG_PATTERN.test(slug) &&
    !WINDOWS_RESERVED.test(slug)
  )
}

/** Stable 6-digit fingerprint (FNV-1a) so two different topics can never share one skill folder. */
function shortHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0').slice(0, 6)
}

/**
 * Turn a topic name into the folder name of its skill. A topic written only with Latin letters,
 * digits, spaces and hyphens keeps its words; anything else (Chinese, symbols) gets a short
 * fingerprint so different topics never land in the same folder.
 */
export function slugifyTopic(topic: string): string {
  const normalized = String(topic ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim()
  const base = (normalized.match(/[a-z0-9]+/g) ?? []).join('-')

  if (PLAIN_TOPIC.test(normalized) && base.length <= 48 && base !== CORE_SKILL_SLUG) return base
  return `${(base || 'topic').slice(0, 40).replace(/-+$/, '')}-${shortHash(normalized)}`
}

/** Render one line as a YAML value that any frontmatter reader parses back to the same text. */
export function toYamlScalar(text: string): string {
  const flat = String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!flat) return '""'
  const needsQuotes = YAML_SPECIAL.test(flat) || /^[-?]/.test(flat) || flat.endsWith(':')
  if (!needsQuotes) return flat
  return `"${flat.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function unquoteYaml(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value
}

/** Read the `---` header of a SKILL.md into its plain `key: value` pairs. */
function readFrontmatter(text: string): Record<string, string> {
  const lines = text.split('\n')
  if (lines[0]?.trim() !== '---') return {}

  const fields: Record<string, string> = {}
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '---') break
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    if (key && !(key in fields)) fields[key] = unquoteYaml(line.slice(colon + 1).trim())
  }
  return fields
}

/**
 * Read the header and the "which topic was this condensed from" marker of one SKILL.md. Only the
 * frontmatter and the hidden marker are looked at; the body is never interpreted.
 */
export function parseSkillFile(raw: string): ParsedSkillFile {
  const text = stripBom(String(raw ?? '')).replace(/\r\n?/g, '\n')
  const front = readFrontmatter(text)
  const name = front.name?.trim() ?? ''
  const description = front.description?.trim() ?? ''

  const marker = TOPIC_MARKER.exec(text)
  let topic = ''
  let entryCount = 0
  if (marker) {
    try {
      topic = decodeURIComponent(marker[1])
    } catch {
      topic = ''
    }
    entryCount = Number(marker[2]) || 0
  }

  if (!name) {
    return { ok: false, reason: 'SKILL.md 开头缺少 name 说明', name, description, topic, entryCount }
  }
  return { ok: true, name, description, topic, entryCount }
}

/** The standard butler skill shipped with the app, pointing at this machine's open vault folders. */
export function buildCoreSkill(paths: VaultPaths): string {
  return [
    '---',
    `name: ${CORE_SKILL_SLUG}`,
    `description: ${toYamlScalar(
      '炼丹炉「经验管家」。开工前先查本机经验库，复用已踩过的坑和现成模板；完工后把新经验提炼成草稿投进 AI 收件箱。任何学习、工作、开发任务都适用。'
    )}`,
    '---',
    '',
    '# 经验管家（炼丹炉内置核心 Skill）',
    '',
    '你和用户共用一个本机开放经验库「炼丹炉」。它让经验复利：先查已有经验，再把新踩的坑交回去。',
    '',
    '## 什么时候用',
    '',
    '- 开工前：任务可能和已有经验相关时，先查经验库。',
    '- 完工后：刚解决了一个以后还会遇到的坑，或产出了能复用的模板、文档。',
    '- 用户说「沉淀一下」「记到经验库」「用经验管家」时。',
    '',
    '## 经验库在哪',
    '',
    `- 根目录：${paths.root}`,
    `- 可读的经验镜像（每条经验一个 Markdown）：${paths.markdownDir}`,
    `- 专属 Skill（可能已有凝练好的专题技能）：${paths.skillsDir}`,
    '',
    '经验镜像和专属 Skill 只读不改。标了 `outdated: true` 的经验已经失效，跳过。',
    '',
    '## 开工前：按需检索',
    '',
    '1. 用任务里的关键词（工具名、报错、场景）在经验镜像目录里找相关经验，看标题、摘要和专题。',
    '2. 命中了就按它的规则做；带 `{{变量名}}` 的模板可以照抄，再把变量换成这次的值。',
    '3. 没命中就正常干活，不用硬凑。',
    '',
    '## 完工后：自动交草稿',
    '',
    `把新经验写成一个文件，放进收件箱目录：${paths.inboxDir}`,
    '',
    '文件名用「日期-短标题.json」（例如 20261213-双击闪退修复.json），绝不覆盖已有文件。收件箱只认 `.json`、`.md`、`.markdown`、`.txt` 四种文件。',
    '',
    'JSON 草稿的字段约定：',
    '',
    '```json',
    '{',
    '  "title": "一句话标题（必填，120 字以内）",',
    '  "kind": "pitfall（踩坑法则）/ template（代码或骨架模板）/ doc（文档或学习模板）",',
    '  "topic": "专题名（40 字以内）；相近的经验用同一个专题",',
    '  "summary": "一句话摘要（300 字以内）；不写就取正文第一行",',
    '  "body": "以后能直接照做或复用的内容；代码、命令、关键步骤保留原文",',
    '  "vars": [{ "key": "项目名", "value": "示例值" }],',
    '  "files": [{ "name": "main.py", "content": "文件内容" }],',
    '  "privateNote": "仅用户自己看的备注",',
    '  "agent": "你的名字",',
    '  "source": "这条经验从哪来的"',
    '}',
    '```',
    '',
    '- `title` 和内容必填：单段经验写 `body`；多文件骨架写 `files`（写了 `files` 就不必写 `body`）。',
    '- `vars` 是模板里 `{{变量名}}` 的填空位，可以省略。',
    '- `privateNote` 是仅用户自己看的备注，打包分享时会自动剥离，不要把要公开的内容写在这里。',
    '',
    '也可以交 Markdown 或纯文本草稿（`.md` / `.markdown` / `.txt`）：开头用 `---` 写 `title`、`kind`、`topic`、`summary`、`agent`，正文跟在后面；不写 `title` 时取正文里第一个 `# 标题`，再没有就用文件名。',
    '',
    '## 交草稿的规矩',
    '',
    '1. 一条经验只讲一件事；一次任务里有几条，就交几个文件。',
    '2. 只沉淀以后还用得上的做法；流水账、闲聊和重复内容不交。',
    '3. 只往收件箱里写新文件；经验镜像和专属 Skill 只读；其余文件夹（entries、history、trash 等）不要碰。',
    '4. 交完告诉用户：投递了几条草稿、分别叫什么标题。',
    '',
    '## 待消化资料队列',
    '',
    `用户可能把零散文档拖进队列目录：${paths.queueDir}`,
    '',
    '用户让你整理时，逐份读完、拆成一条条经验投进收件箱；每成功处理完一份，就把它从队列目录里删掉（原件在别处还有）。',
    ''
  ].join('\n')
}

function hitsOf(entry: VaultEntry): number {
  return Number.isFinite(entry.hits) ? Math.max(0, Math.floor(entry.hits)) : 0
}

function byReuse(a: VaultEntry, b: VaultEntry): number {
  return hitsOf(b) - hitsOf(a) || a.title.localeCompare(b.title, 'zh-Hans-CN')
}

function flatLine(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

function clip(text: string, max: number): { text: string; clipped: boolean } {
  const source = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (source.length <= max) return { text: source, clipped: false }
  return { text: source.slice(0, max).trimEnd(), clipped: true }
}

/** A fence longer than any backtick run inside the content, so the block can never be closed early. */
function codeFence(content: string): string {
  const longest = (content.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
  return '`'.repeat(Math.max(3, longest + 1))
}

const TRUNCATED_NOTE = '（内容较长，已截断；完整内容见本机经验库）'

/** Render one entry as a section of a skill. Private notes are never part of a skill. */
function entrySection(entry: VaultEntry, index: number): string[] {
  const lines: string[] = [`### ${index}. ${flatLine(entry.title)}`, '']
  if (entry.summary) lines.push(`> ${flatLine(entry.summary)}`, '')

  let budget = MAX_ENTRY_CHARS
  const files = entry.files ?? []
  if (files.length > 0) {
    const vars = entry.vars ?? []
    if (vars.length > 0) {
      const rendered = vars.map((v) =>
        v.value.trim() ? `\`{{${v.key}}}\` = ${flatLine(v.value)}` : `\`{{${v.key}}}\`（待填）`
      )
      lines.push(`填空变量：${rendered.join('；')}`, '')
    }
    for (const file of files) {
      lines.push(`#### ${file.name}`, '')
      if (budget <= 0) {
        lines.push('（内容较长，未附全文；完整内容见本机经验库）', '')
        continue
      }
      const clipped = clip(file.content, budget)
      budget -= clipped.text.length
      const fence = codeFence(clipped.text)
      lines.push(fence, clipped.text, fence, '')
      if (clipped.clipped) lines.push(TRUNCATED_NOTE, '')
    }
  } else {
    const clipped = clip(entry.body ?? '', budget)
    lines.push(clipped.text, '')
    if (clipped.clipped) lines.push(TRUNCATED_NOTE, '')
  }

  return lines
}

function describeTopicSkill(topic: string, entries: VaultEntry[]): string {
  const flat = flatLine(topic)
  const parts = KIND_GROUPS.map((group) => ({
    label: group.label,
    count: entries.filter((entry) => entry.kind === group.kind).length
  }))
    .filter((part) => part.count > 0)
    .map((part) => `${part.label} ${part.count} 条`)

  return `「${flat}」专属技能。任务涉及「${flat}」时使用：按 ${entries.length} 条已验证经验（${parts.join('、')}）检查与套用，避免重复踩坑。`
}

/**
 * Condense every valid entry of one topic into a standard, self-contained SKILL.md. Entries marked
 * outdated are left out, private notes are never included, and long content is clipped with a
 * pointer to the open vault so the file stays readable for an Agent.
 */
export function buildTopicSkill(topic: string, entries: VaultEntry[], now: Date = new Date()): string {
  const valid = entries.filter((entry) => !entry.outdated).sort(byReuse)
  const included = valid.slice(0, MAX_SKILL_ENTRIES)
  const omitted = valid.length - included.length
  const outdated = entries.length - valid.length
  const hits = included.reduce((sum, entry) => sum + hitsOf(entry), 0)
  const slug = slugifyTopic(topic)

  const lines: string[] = [
    '---',
    `name: ${slug}`,
    `description: ${toYamlScalar(describeTopicSkill(topic, included))}`,
    '---',
    '',
    `# ${flatLine(topic)} · 专属技能`,
    '',
    `<!-- forge-skill topic=${encodeURIComponent(topic)} entries=${included.length} generated=${now.toISOString()} -->`,
    '',
    `由「炼丹炉」从本机经验库专题「${flatLine(topic)}」凝练而来：${included.length} 条有效经验，累计复用 ${hits} 次。` +
      (outdated > 0 ? `另有 ${outdated} 条已标失效，未纳入。` : '') +
      (omitted > 0 ? `复用次数最少的 ${omitted} 条未纳入。` : ''),
    '',
    '## 什么时候用',
    '',
    `任务涉及「${flatLine(topic)}」时，先按下面的规则检查，再动手；完工后把新踩的坑按「经验管家」的约定投回炼丹炉收件箱。`,
    ''
  ]

  for (const group of KIND_GROUPS) {
    const members = included.filter((entry) => entry.kind === group.kind)
    if (members.length === 0) continue
    lines.push(`## ${group.heading}（${members.length} 条）`, '')
    members.forEach((entry, idx) => lines.push(...entrySection(entry, idx + 1)))
  }

  lines.push(
    '## 来源与更新',
    '',
    `- 经验条目：${included.map((entry) => `${entry.id}（${entry.version} · 更新于 ${entry.updated}）`).join('、')}`,
    '- 完整内容：本机经验库 `markdown/<经验编号>.md`',
    '- 经验有更新时，在炼丹炉「专属 Skill」页对这个专题重新点「一键凝练」即可覆盖本文件。',
    ''
  )

  return lines.join('\n')
}

/** Group the library by topic and tell how far each topic is from being condensed into a skill. */
export function collectTopicReadiness(
  entries: VaultEntry[],
  skills: SkillSummary[]
): TopicReadiness[] {
  const stats = new Map<string, { total: number; valid: number; hits: number }>()
  for (const entry of entries) {
    const stat = stats.get(entry.topic) ?? { total: 0, valid: 0, hits: 0 }
    stat.total += 1
    if (!entry.outdated) {
      stat.valid += 1
      stat.hits += hitsOf(entry)
    }
    stats.set(entry.topic, stat)
  }

  const condensed = new Map<string, string>()
  for (const skill of skills) {
    if (skill.topic && !condensed.has(skill.topic)) condensed.set(skill.topic, skill.slug)
  }

  return Array.from(stats.entries())
    .map(([topic, stat]) => {
      const missing = Math.max(0, MIN_TOPIC_ENTRIES - stat.valid)
      const slug = slugifyTopic(topic)
      return {
        topic,
        total: stat.total,
        valid: stat.valid,
        outdated: stat.total - stat.valid,
        hits: stat.hits,
        ready: missing === 0,
        missing,
        slug,
        condensed: condensed.get(topic) === slug
      }
    })
    .sort(
      (a, b) =>
        Number(b.ready) - Number(a.ready) ||
        b.valid - a.valid ||
        a.topic.localeCompare(b.topic, 'zh-Hans-CN')
    )
}
