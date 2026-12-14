import type { EntryDraft, EntryKind, EntryPatch, TemplateFile, TemplateVar, VaultEntry } from './types'
import { bumpEntryVersion, diffContentFields } from './history'
import { validateTemplateVars } from './template'

export const DEFAULT_TOPIC = '日常沉淀'

const ENTRY_KINDS: readonly string[] = ['pitfall', 'template', 'doc']
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/
export const MAX_TITLE_LEN = 120
export const MAX_TOPIC_LEN = 40
export const MAX_SUMMARY_LEN = 300
const MAX_NOTE_LEN = 2000
export const MAX_CONTENT_LEN = 200_000
const AUTO_SUMMARY_LEN = 60

/** Optional parts a new entry can carry besides the form fields (used by inbox drafts). */
export interface EntryBuildExtras {
  vars?: TemplateVar[]
  files?: TemplateFile[]
  /** Version note of the v1 record; defaults to a manually created entry. */
  note?: string
}

export interface EntryDraftErrors {
  title?: string
  topic?: string
  summary?: string
  body?: string
}

export interface DraftValidation {
  ok: boolean
  errors: EntryDraftErrors
  draft: EntryDraft
}

export interface PatchApplication {
  ok: boolean
  error?: string
  changed: boolean
  entry?: VaultEntry
}

/** Entry ids double as file names, so only plain ASCII words, dashes and underscores are allowed. */
export function isSafeEntryId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID_PATTERN.test(id)
}

export function isEntryKind(value: unknown): value is EntryKind {
  return typeof value === 'string' && ENTRY_KINDS.includes(value)
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/** Local MM-DD stamp, consistent with the date format already used by existing entries. */
export function todayStamp(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${month}-${day}`
}

/** Format an ISO timestamp as local MM-DD HH:mm for the trash list. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${todayStamp(date)} ${hours}:${minutes}`
}

/** Derive a one-line summary from the first non-empty line of the content. */
export function summarizeContent(content: string): string {
  const firstLine = normalizeNewlines(content)
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  const flat = (firstLine ?? '').replace(/\s+/g, ' ')
  return flat.length > AUTO_SUMMARY_LEN ? `${flat.slice(0, AUTO_SUMMARY_LEN)}…` : flat
}

/** Validate and normalize raw form input (or Agent input) into a clean draft. */
export function validateEntryDraft(input: unknown): DraftValidation {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<
    Record<keyof EntryDraft, unknown>
  >
  const title = asText(raw.title).trim()
  const topic = asText(raw.topic).trim()
  const summary = asText(raw.summary).trim()
  const body = normalizeNewlines(asText(raw.body)).trim()
  const privateNote = asText(raw.privateNote).trim()
  const kind: EntryKind = isEntryKind(raw.kind) ? raw.kind : 'pitfall'
  const errors: EntryDraftErrors = {}

  if (!title) errors.title = '请输入标题'
  else if (title.length > MAX_TITLE_LEN) errors.title = `标题请控制在 ${MAX_TITLE_LEN} 字以内`

  if (!topic) errors.topic = '请填写专题'
  else if (topic.length > MAX_TOPIC_LEN) errors.topic = `专题请控制在 ${MAX_TOPIC_LEN} 字以内`

  if (summary.length > MAX_SUMMARY_LEN) {
    errors.summary = `摘要请控制在 ${MAX_SUMMARY_LEN} 字以内`
  }

  if (!body) errors.body = '请输入可复用内容'
  else if (body.length > MAX_CONTENT_LEN) errors.body = '内容过长，请拆成多条经验'

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    draft: { title, kind, topic, summary, body, privateNote }
  }
}

/** Build a brand-new v1 entry from a validated draft. */
export function buildEntryFromDraft(
  draft: EntryDraft,
  id: string,
  now: Date = new Date(),
  extras: EntryBuildExtras = {}
): VaultEntry {
  const stamp = todayStamp(now)
  const files = extras.files ?? []
  const entry: VaultEntry = {
    id,
    kind: draft.kind,
    topic: draft.topic,
    version: 'v1',
    hits: 0,
    updated: stamp,
    createdAt: now.toISOString(),
    outdated: false,
    title: draft.title,
    summary: draft.summary || summarizeContent(files.length > 0 ? files[0].content : draft.body),
    privateNote: draft.privateNote,
    history: [
      {
        ver: 'v1',
        date: stamp,
        note: extras.note ?? '手动新建入库',
        del: '- 无',
        add: '+ 新增条目'
      }
    ]
  }

  if (files.length > 0) entry.files = files.map((file) => ({ ...file }))
  else entry.body = draft.body
  if ((extras.vars ?? []).length > 0) entry.vars = (extras.vars ?? []).map((v) => ({ ...v }))

  return entry
}

function reject(error: string): PatchApplication {
  return { ok: false, error, changed: false }
}

/**
 * Apply a partial edit to an entry. Never mutates the input entry; returns a new entry only when
 * something actually changed, so a no-op save does not bump the update date.
 */
export function applyEntryPatch(
  current: VaultEntry,
  patch: unknown,
  now: Date = new Date()
): PatchApplication {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return reject('修改内容无效')
  }

  const raw = patch as Partial<Record<keyof EntryPatch, unknown>>
  const next: VaultEntry = { ...current }

  if (raw.title !== undefined) {
    const title = asText(raw.title).trim()
    if (!title) return reject('请输入标题')
    if (title.length > MAX_TITLE_LEN) return reject(`标题请控制在 ${MAX_TITLE_LEN} 字以内`)
    next.title = title
  }

  if (raw.kind !== undefined) {
    if (!isEntryKind(raw.kind)) return reject('类型无效')
    next.kind = raw.kind
  }

  if (raw.topic !== undefined) {
    const topic = asText(raw.topic).trim()
    if (!topic) return reject('请填写专题')
    if (topic.length > MAX_TOPIC_LEN) return reject(`专题请控制在 ${MAX_TOPIC_LEN} 字以内`)
    next.topic = topic
  }

  if (raw.summary !== undefined) {
    const summary = asText(raw.summary).trim()
    if (summary.length > MAX_SUMMARY_LEN) return reject(`摘要请控制在 ${MAX_SUMMARY_LEN} 字以内`)
    next.summary = summary
  }

  if (raw.privateNote !== undefined) {
    const privateNote = asText(raw.privateNote).trim()
    if (privateNote.length > MAX_NOTE_LEN) return reject(`私密备注请控制在 ${MAX_NOTE_LEN} 字以内`)
    next.privateNote = privateNote
  }

  if (raw.outdated !== undefined) {
    if (typeof raw.outdated !== 'boolean') return reject('失效标记无效')
    next.outdated = raw.outdated
  }

  if (raw.vars !== undefined) {
    const validated = validateTemplateVars(raw.vars)
    if (!validated.ok) return reject(validated.error)
    if (validated.vars.length > 0) next.vars = validated.vars
    else delete next.vars
  }

  if (raw.body !== undefined) {
    if (next.files && next.files.length > 0) return reject('该条目为多文件模板，请按文件修改内容')
    const body = normalizeNewlines(asText(raw.body)).trim()
    if (!body) return reject('请输入可复用内容')
    if (body.length > MAX_CONTENT_LEN) return reject('内容过长，请拆成多条经验')
    next.body = body
  }

  if (raw.fileContent !== undefined) {
    const files = next.files ?? []
    const fileIndex = raw.fileIndex
    if (!Number.isInteger(fileIndex) || Number(fileIndex) < 0 || Number(fileIndex) >= files.length) {
      return reject('要修改的文件不存在')
    }
    const content = normalizeNewlines(asText(raw.fileContent))
    if (!content.trim()) return reject('请输入可复用内容')
    if (content.length > MAX_CONTENT_LEN) return reject('内容过长，请拆成多条经验')
    const targetIndex = Number(fileIndex)
    next.files = files.map((file, idx) => (idx === targetIndex ? { ...file, content } : file))
  }

  // An explicitly cleared summary falls back to the first line of the content instead of staying blank.
  if (raw.summary !== undefined && !next.summary) {
    next.summary = summarizeContent(next.body ?? next.files?.[0]?.content ?? '')
  }

  const unchanged = JSON.stringify({ ...next, updated: current.updated }) === JSON.stringify(current)
  if (unchanged) return { ok: true, changed: false, entry: current }

  const stamp = todayStamp(now)
  const fields = diffContentFields(current, next)
  // Only a real content edit creates a new version; fill-in values and the outdated flag do not.
  const versioned = fields.length > 0 ? bumpEntryVersion(current, next, fields, stamp) : next
  return { ok: true, changed: true, entry: { ...versioned, updated: stamp } }
}
