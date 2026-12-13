import type { EntryKind, TemplateVar, VaultEntry } from './types'

export interface KindDisplayInfo {
  label: string
  dotClass: 'k-pitfall' | 'k-template' | 'k-doc'
}

const KIND_INFO_MAP: Record<EntryKind, KindDisplayInfo> = {
  pitfall: { label: '踩坑法则', dotClass: 'k-pitfall' },
  template: { label: '代码/骨架', dotClass: 'k-template' },
  doc: { label: '文档模板', dotClass: 'k-doc' }
}

/** Return display label and signal dot class for an entry kind. */
export function getKindInfo(kind: EntryKind): KindDisplayInfo {
  return KIND_INFO_MAP[kind] ?? KIND_INFO_MAP.pitfall
}

/** Flatten every user-visible text of an entry into one lowercase haystack for instant search. */
export function buildSearchHaystack(entry: VaultEntry): string {
  const parts = [entry.title, entry.summary, entry.topic, entry.body ?? '', entry.privateNote ?? '']
  for (const file of entry.files ?? []) {
    parts.push(file.name, file.content)
  }
  return parts.join('\n').toLowerCase()
}

/** Filter entries by topic, kind, and search query (all whitespace-separated terms must match). */
export function filterEntries(
  entries: VaultEntry[],
  topicFilter: string,
  kindFilter: 'all' | EntryKind,
  query: string
): VaultEntry[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return entries.filter((entry) => {
    if (topicFilter !== 'all' && entry.topic !== topicFilter) return false
    if (kindFilter !== 'all' && entry.kind !== kindFilter) return false
    if (terms.length === 0) return true
    const haystack = buildSearchHaystack(entry)
    return terms.every((term) => haystack.includes(term))
  })
}

/** Aggregate unique topics with entry counts in first-seen order. */
export function extractTopics(entries: VaultEntry[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    counts.set(entry.topic, (counts.get(entry.topic) ?? 0) + 1)
  }
  return Array.from(counts.entries()).map(([name, count]) => ({ name, count }))
}

export interface TextSegment {
  text: string
  isVar: boolean
  key?: string
}

/**
 * Split a template string into plain text and `{{var}}` segments for safe React rendering
 * without HTML string injection.
 */
export function parseTemplateSegments(template: string, vars?: TemplateVar[]): TextSegment[] {
  const source = String(template ?? '')
  if (!vars || vars.length === 0) {
    return [{ text: source, isVar: false }]
  }

  const varMap = new Map<string, string>()
  for (const v of vars) {
    if (v.key) varMap.set(v.key, v.value)
  }

  const segments: TextSegment[] = []
  const tokenRegex = /\{\{([^{}]+)\}\}/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenRegex.exec(source)) !== null) {
    const key = match[1]
    if (!varMap.has(key)) continue

    if (match.index > lastIndex) {
      segments.push({ text: source.slice(lastIndex, match.index), isVar: false })
    }
    const value = varMap.get(key)
    segments.push({
      text: value && value.length > 0 ? value : `[${key}]`,
      isVar: true,
      key
    })
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < source.length) {
    segments.push({ text: source.slice(lastIndex), isVar: false })
  }

  return segments.length > 0 ? segments : [{ text: '', isVar: false }]
}

/** Replace `{{var}}` placeholders in plain text for clipboard export or file generation. */
export function interpolatePlainText(template: string, vars?: TemplateVar[]): string {
  let result = String(template ?? '')
  for (const v of vars ?? []) {
    result = result.split(`{{${v.key}}}`).join(v.value || v.key)
  }
  return result
}

/** Render an entry into human- and Agent-readable Markdown (never includes privateNote). */
export function entryToMarkdown(entry: VaultEntry): string {
  const lines: string[] = [
    '---',
    `id: ${entry.id}`,
    `title: ${entry.title}`,
    `kind: ${entry.kind}`,
    `topic: ${entry.topic}`,
    `version: ${entry.version}`,
    `hits: ${entry.hits}`,
    `updated: ${entry.updated}`,
    `outdated: ${entry.outdated}`,
    '---',
    '',
    `# ${entry.title}`,
    '',
    `> ${entry.summary}`,
    ''
  ]

  if (entry.vars && entry.vars.length > 0) {
    lines.push('## 填空变量', '')
    for (const v of entry.vars) {
      lines.push(`- \`{{${v.key}}}\`: ${v.value}`)
    }
    lines.push('')
  }

  if (entry.files && entry.files.length > 0) {
    lines.push('## 模板文件', '')
    for (const f of entry.files) {
      lines.push(`### ${f.name}`, '', '```', f.content, '```', '')
    }
  } else if (entry.body) {
    lines.push('## 正文规范', '', entry.body, '')
  }

  return lines.join('\n')
}
