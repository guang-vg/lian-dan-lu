import { getKindInfo } from './format'
import type {
  DiffRow,
  DiffSection,
  EntryDiff,
  EntryVersionDiff,
  TemplateFile,
  VaultEntry
} from './types'

/**
 * Entry fields whose change creates a new version. Fill-in values, reuse counts and the
 * outdated flag are usage state, so changing them never adds a version.
 */
export type ContentField = 'title' | 'kind' | 'topic' | 'summary' | 'body' | 'files' | 'privateNote'

const FIELD_LABELS: Record<ContentField, string> = {
  title: '标题',
  kind: '类型',
  topic: '专题',
  summary: '摘要',
  body: '正文',
  files: '模板文件',
  privateNote: '私密备注'
}

const VERSION_PATTERN = /^v([1-9][0-9]{0,5})$/
const MAX_SUMMARY_ITEMS = 6
const MAX_SUMMARY_LINES_PER_SIDE = 3
const MAX_SUMMARY_LINE_CHARS = 90
/** Above this many line pairs the diff falls back to "whole block replaced" to stay instant. */
const MAX_DIFF_CELLS = 1_500_000
const DIFF_CONTEXT_LINES = 2
const MAX_DIFF_ROWS = 240

export type RollbackBuild = { ok: true; entry: VaultEntry } | { ok: false; error: string }

/** Version labels double as snapshot file names, so only `v1`…`v999999` are accepted. */
export function isSafeVersionLabel(ver: unknown): ver is string {
  return typeof ver === 'string' && VERSION_PATTERN.test(ver)
}

export function parseVersionNumber(ver: unknown): number {
  return isSafeVersionLabel(ver) ? Number(ver.slice(1)) : 0
}

/** The next label that is not used by the current version or by any recorded one. */
export function nextVersionLabel(entry: Pick<VaultEntry, 'version' | 'history'>): string {
  let max = parseVersionNumber(entry.version)
  for (const item of entry.history ?? []) {
    max = Math.max(max, parseVersionNumber(item?.ver))
  }
  return `v${max + 1}`
}

/** List the content fields that differ between two versions of the same entry. */
export function diffContentFields(prev: VaultEntry, next: VaultEntry): ContentField[] {
  const fields: ContentField[] = []
  if (prev.title !== next.title) fields.push('title')
  if (prev.kind !== next.kind) fields.push('kind')
  if (prev.topic !== next.topic) fields.push('topic')
  if ((prev.summary ?? '') !== (next.summary ?? '')) fields.push('summary')
  if ((prev.body ?? '') !== (next.body ?? '')) fields.push('body')
  if (JSON.stringify(prev.files ?? []) !== JSON.stringify(next.files ?? [])) fields.push('files')
  if ((prev.privateNote ?? '') !== (next.privateNote ?? '')) fields.push('privateNote')
  return fields
}

export function describeChangedFields(fields: ContentField[]): string {
  return fields.map((field) => FIELD_LABELS[field]).join('、')
}

function clipLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_SUMMARY_LINE_CHARS ? `${flat.slice(0, MAX_SUMMARY_LINE_CHARS)}…` : flat
}

function orderedUnion(first: string[], second: string[]): string[] {
  return [...first, ...second.filter((name) => !first.includes(name))]
}

function pushSample(out: string[], mark: string, prefix: string, rows: DiffRow[]): void {
  const shown = rows
    .filter((row) => row.text.trim().length > 0)
    .slice(0, MAX_SUMMARY_LINES_PER_SIDE)
  for (const row of shown) out.push(`${mark} ${prefix}${clipLine(row.text)}`)
  if (rows.length > shown.length) out.push(`${mark} ${prefix}… 另有 ${rows.length - shown.length} 行`)
}

function collectLineChanges(
  del: string[],
  add: string[],
  before: string,
  after: string,
  prefix = ''
): void {
  const rows = diffLines(before, after)
  pushSample(del, '-', prefix, rows.filter((row) => row.type === 'del'))
  pushSample(add, '+', prefix, rows.filter((row) => row.type === 'add'))
}

function collectFileChanges(
  del: string[],
  add: string[],
  before: TemplateFile[],
  after: TemplateFile[]
): void {
  for (const name of orderedUnion(
    before.map((file) => file.name),
    after.map((file) => file.name)
  )) {
    const oldContent = before.find((file) => file.name === name)?.content
    const newContent = after.find((file) => file.name === name)?.content
    if (oldContent === newContent) continue
    if (oldContent === undefined) add.push(`+ 新增文件 ${name}`)
    else if (newContent === undefined) del.push(`- 删除文件 ${name}`)
    else collectLineChanges(del, add, oldContent, newContent, `[${name}] `)
  }
}

function capLines(lines: string[], mark: string): string {
  if (lines.length === 0) return `${mark} 无`
  if (lines.length <= MAX_SUMMARY_ITEMS) return lines.join('\n')
  const kept = lines.slice(0, MAX_SUMMARY_ITEMS - 1)
  return [...kept, `${mark} … 另有 ${lines.length - kept.length} 项`].join('\n')
}

/**
 * Build the short "− removed / + added" record stored with a version. It never contains the
 * private note text, and it stays a few lines long however big the edit was.
 */
export function summarizeVersionChange(
  prev: VaultEntry,
  next: VaultEntry,
  fields: ContentField[]
): { del: string; add: string } {
  const del: string[] = []
  const add: string[] = []

  for (const field of fields) {
    switch (field) {
      case 'title':
      case 'topic':
      case 'summary':
        del.push(`- ${FIELD_LABELS[field]}：${clipLine(String(prev[field] ?? ''))}`)
        add.push(`+ ${FIELD_LABELS[field]}：${clipLine(String(next[field] ?? ''))}`)
        break
      case 'kind':
        del.push(`- 类型：${getKindInfo(prev.kind).label}`)
        add.push(`+ 类型：${getKindInfo(next.kind).label}`)
        break
      case 'privateNote':
        del.push('- 私密备注：已修改')
        add.push('+ 私密备注：已修改')
        break
      case 'body':
        collectLineChanges(del, add, prev.body ?? '', next.body ?? '')
        break
      case 'files':
        collectFileChanges(del, add, prev.files ?? [], next.files ?? [])
        break
    }
  }

  return { del: capLines(del, '-'), add: capLines(add, '+') }
}

/** Turn an edited entry into the next version: new label, new record, older records kept. */
export function bumpEntryVersion(
  current: VaultEntry,
  next: VaultEntry,
  fields: ContentField[],
  stamp: string
): VaultEntry {
  const ver = nextVersionLabel(current)
  const { del, add } = summarizeVersionChange(current, next, fields)
  const record: EntryVersionDiff = {
    ver,
    date: stamp,
    note: `编辑：${describeChangedFields(fields)}`,
    del,
    add
  }
  return { ...next, version: ver, history: [record, ...(current.history ?? [])] }
}

/**
 * Restore the content of an older version as a brand-new version, so nothing is ever lost:
 * the version the user rolled back from stays in the list and can be restored again.
 * Usage state (fill-in values, reuse count, outdated flag) is kept as it is now.
 */
export function buildRollbackEntry(
  current: VaultEntry,
  target: VaultEntry,
  stamp: string
): RollbackBuild {
  const next: VaultEntry = {
    ...current,
    title: target.title,
    kind: target.kind,
    topic: target.topic,
    summary: target.summary ?? '',
    privateNote: target.privateNote ?? ''
  }

  if (target.files && target.files.length > 0) {
    next.files = target.files.map((file) => ({ ...file }))
    delete next.body
  } else {
    next.body = target.body ?? ''
    delete next.files
  }

  const fields = diffContentFields(current, next)
  if (fields.length === 0) {
    return { ok: false, error: '当前内容已经和这个版本一致，无需退回' }
  }

  const ver = nextVersionLabel(current)
  const { del, add } = summarizeVersionChange(current, next, fields)
  const record: EntryVersionDiff = { ver, date: stamp, note: `退回自 ${target.version}`, del, add }

  next.version = ver
  next.updated = stamp
  next.history = [record, ...(current.history ?? [])]
  return { ok: true, entry: next }
}

/**
 * Line-by-line difference from `before` to `after`. Unchanged lines are kept as context;
 * inside a changed block the removed lines come before the added ones.
 */
export function diffLines(before: string, after: string): DiffRow[] {
  const a = String(before ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const b = String(after ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1

  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const rows: DiffRow[] = []
  for (let i = 0; i < start; i += 1) rows.push({ type: 'same', text: a[i] })

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)

  if (midA.length === 0 || midB.length === 0 || midA.length * midB.length > MAX_DIFF_CELLS) {
    for (const text of midA) rows.push({ type: 'del', text })
    for (const text of midB) rows.push({ type: 'add', text })
  } else {
    const n = midA.length
    const m = midB.length
    const width = m + 1
    // table[i * width + j] = length of the longest common subsequence of midA[i..] and midB[j..]
    const table = new Uint16Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i * width + j] =
          midA[i] === midB[j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }

    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        rows.push({ type: 'same', text: midA[i] })
        i += 1
        j += 1
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        rows.push({ type: 'del', text: midA[i] })
        i += 1
      } else {
        rows.push({ type: 'add', text: midB[j] })
        j += 1
      }
    }
    while (i < n) {
      rows.push({ type: 'del', text: midA[i] })
      i += 1
    }
    while (j < m) {
      rows.push({ type: 'add', text: midB[j] })
      j += 1
    }
  }

  for (let i = endA; i < a.length; i += 1) rows.push({ type: 'same', text: a[i] })
  return rows
}

/** Keep a little context around every change and fold long unchanged runs into one gap row. */
function collapseDiffRows(rows: DiffRow[]): DiffRow[] {
  const keep = new Array<boolean>(rows.length).fill(false)
  rows.forEach((row, idx) => {
    if (row.type === 'same') return
    const from = Math.max(0, idx - DIFF_CONTEXT_LINES)
    const to = Math.min(rows.length - 1, idx + DIFF_CONTEXT_LINES)
    for (let k = from; k <= to; k += 1) keep[k] = true
  })

  const out: DiffRow[] = []
  let gap = 0
  rows.forEach((row, idx) => {
    if (keep[idx]) {
      if (gap > 0) {
        out.push({ type: 'gap', text: `⋯ 省略 ${gap} 行未改动` })
        gap = 0
      }
      out.push(row)
    } else {
      gap += 1
    }
  })
  if (gap > 0) out.push({ type: 'gap', text: `⋯ 省略 ${gap} 行未改动` })

  return out.length > MAX_DIFF_ROWS
    ? [...out.slice(0, MAX_DIFF_ROWS), { type: 'gap', text: `⋯ 仅显示前 ${MAX_DIFF_ROWS} 行` }]
    : out
}

function makeSection(label: string, rows: DiffRow[]): DiffSection {
  return {
    label,
    rows: collapseDiffRows(rows),
    added: rows.filter((row) => row.type === 'add').length,
    removed: rows.filter((row) => row.type === 'del').length
  }
}

function textSection(label: string, before: string, after: string): DiffSection | null {
  if (before === after) return null
  return makeSection(label, diffLines(before, after))
}

function singleLineSection(label: string, before: string, after: string): DiffSection | null {
  if (before === after) return null
  return makeSection(label, [
    { type: 'del', text: before },
    { type: 'add', text: after }
  ])
}

/**
 * Show what would change when the current entry became `to` (an older version): `del` rows are
 * in the current content only, `add` rows are restored from `to`. Only changed parts appear.
 */
export function buildEntryDiff(from: VaultEntry, to: VaultEntry): EntryDiff {
  const sections: Array<DiffSection | null> = [
    singleLineSection('标题', from.title, to.title),
    singleLineSection('类型', getKindInfo(from.kind).label, getKindInfo(to.kind).label),
    singleLineSection('专题', from.topic, to.topic),
    singleLineSection('摘要', from.summary ?? '', to.summary ?? ''),
    (from.privateNote ?? '') === (to.privateNote ?? '')
      ? null
      : makeSection('私密备注', [
          { type: 'del', text: '（备注内容不同）' },
          { type: 'add', text: '（备注内容不同）' }
        ])
  ]

  const fromFiles = from.files ?? []
  const toFiles = to.files ?? []
  if (fromFiles.length > 0 || toFiles.length > 0) {
    for (const name of orderedUnion(
      fromFiles.map((file) => file.name),
      toFiles.map((file) => file.name)
    )) {
      const before = fromFiles.find((file) => file.name === name)?.content
      const after = toFiles.find((file) => file.name === name)?.content
      if (before === after) continue
      if (before === undefined) {
        sections.push(makeSection(`文件 ${name}`, [{ type: 'add', text: after ?? '' }]))
      } else if (after === undefined) {
        sections.push(makeSection(`文件 ${name}`, [{ type: 'del', text: before }]))
      } else {
        sections.push(textSection(`文件 ${name}`, before, after))
      }
    }
  } else {
    sections.push(textSection('正文', from.body ?? '', to.body ?? ''))
  }

  const present = sections.filter((section): section is DiffSection => section !== null)
  return {
    sections: present,
    added: present.reduce((sum, section) => sum + section.added, 0),
    removed: present.reduce((sum, section) => sum + section.removed, 0)
  }
}
