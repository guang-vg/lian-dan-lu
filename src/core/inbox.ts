import {
  DEFAULT_TOPIC,
  isEntryKind,
  MAX_CONTENT_LEN,
  summarizeContent,
  validateEntryDraft
} from './entryEdit'
import type { EntryDraftErrors } from './entryEdit'
import { fileExtension, isSafePlainFileName } from './fileNames'
import { resolveTemplateFileName, validateTemplateVars } from './template'
import type { EntryDraft, InboxDraftMeta, InboxFormat, TemplateFile, TemplateVar } from './types'

const DRAFT_EXTENSIONS = ['.json', '.md', '.markdown', '.txt']
const MAX_DRAFT_FILES = 50
const MAX_META_AGENT_LEN = 60
const MAX_META_SOURCE_LEN = 120

export type ParsedInboxDraft =
  | { ok: true; draft: EntryDraft; vars: TemplateVar[]; files: TemplateFile[]; meta: InboxDraftMeta }
  | { ok: false; reason: string }

/** Only plain `.json` / `.md` / `.markdown` / `.txt` files are treated as drafts in the inbox. */
export function isDraftFileName(name: unknown): name is string {
  return isSafePlainFileName(name) && DRAFT_EXTENSIONS.includes(fileExtension(name))
}

export function draftFormat(fileName: string): InboxFormat {
  const extension = fileExtension(fileName)
  if (extension === '.json') return 'json'
  if (extension === '.md' || extension === '.markdown') return 'markdown'
  return 'text'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function fail(reason: string): ParsedInboxDraft {
  return { ok: false, reason }
}

function firstError(errors: EntryDraftErrors): string {
  return Object.values(errors)[0] ?? '草稿内容无效'
}

/** A draft without a summary shows (and becomes) the first line of its content, like a new entry. */
function withDerivedSummary(draft: EntryDraft): EntryDraft {
  return draft.summary ? draft : { ...draft, summary: summarizeContent(draft.body) }
}

type FilesResult = { ok: true; files: TemplateFile[] } | { ok: false; reason: string }

function parseDraftFiles(input: unknown): FilesResult {
  if (input === undefined || input === null) return { ok: true, files: [] }
  if (!Array.isArray(input)) return { ok: false, reason: '模板文件格式无效' }
  if (input.length > MAX_DRAFT_FILES) {
    return { ok: false, reason: `模板文件最多 ${MAX_DRAFT_FILES} 个` }
  }

  const files: TemplateFile[] = []
  const seen = new Set<string>()
  for (const item of input) {
    if (!isPlainObject(item)) return { ok: false, reason: '模板文件格式无效' }
    const check = resolveTemplateFileName(item.name)
    if (!check.ok) return { ok: false, reason: `模板文件名无效：${check.reason}` }
    const content = typeof item.content === 'string' ? item.content.replace(/\r\n?/g, '\n') : ''
    if (!content.trim()) return { ok: false, reason: `模板文件「${check.name}」没有内容` }
    if (content.length > MAX_CONTENT_LEN) {
      return { ok: false, reason: `模板文件「${check.name}」内容过长` }
    }
    if (seen.has(check.name)) return { ok: false, reason: `模板文件「${check.name}」重复` }
    seen.add(check.name)
    files.push({ name: check.name, content })
  }
  return { ok: true, files }
}

function readMeta(outer: Record<string, unknown>, src: Record<string, unknown>): InboxDraftMeta {
  return {
    agent: firstText(outer.agent, src.agent).slice(0, MAX_META_AGENT_LEN),
    source: firstText(outer.source, src.source).slice(0, MAX_META_SOURCE_LEN),
    createdAt: firstText(outer.createdAt, src.createdAt)
  }
}

function parseJsonDraft(raw: string): ParsedInboxDraft {
  let data: unknown
  try {
    data = JSON.parse(stripBom(raw))
  } catch {
    return fail('不是有效的 JSON 格式')
  }
  if (!isPlainObject(data)) return fail('草稿内容不是 JSON 对象')

  // Accept both a bare draft and a `{ "entry": { … }, "agent": "…" }` wrapper.
  const src = isPlainObject(data.entry) ? data.entry : data
  const filesResult = parseDraftFiles(src.files)
  if (!filesResult.ok) return fail(filesResult.reason)

  const varsResult =
    src.vars === undefined || src.vars === null
      ? { ok: true as const, vars: [] as TemplateVar[] }
      : validateTemplateVars(src.vars)
  if (!varsResult.ok) return fail(varsResult.error)

  const files = filesResult.files
  const bodyText = firstText(src.body, src.content)
  const validation = validateEntryDraft({
    title: src.title,
    kind: src.kind,
    topic: firstText(src.topic) || DEFAULT_TOPIC,
    summary: src.summary,
    // A multi-file draft has no body; the first file only stands in for the "content required" check.
    body: files.length > 0 ? bodyText || files[0].content : bodyText,
    privateNote: src.privateNote
  })
  if (!validation.ok) return fail(firstError(validation.errors))

  return {
    ok: true,
    draft: withDerivedSummary(validation.draft),
    vars: varsResult.vars,
    files,
    meta: readMeta(data, src)
  }
}

function splitFrontmatter(text: string): { front: Record<string, string>; body: string } {
  const lines = text.split('\n')
  if (lines[0]?.trim() !== '---') return { front: {}, body: text }

  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i
      break
    }
  }
  if (end === -1) return { front: {}, body: text }

  const front: Record<string, string> = {}
  for (let i = 1; i < end; i += 1) {
    const line = lines[i]
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const value = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (key) front[key] = value
  }
  return { front, body: lines.slice(end + 1).join('\n') }
}

function parseTextDraft(fileName: string, raw: string): ParsedInboxDraft {
  const text = stripBom(raw).replace(/\r\n?/g, '\n')
  const { front, body } = splitFrontmatter(text)
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? ''
  const fallbackTitle = fileName.replace(/\.[^.]+$/, '')

  const validation = validateEntryDraft({
    title: firstText(front.title, heading, fallbackTitle),
    kind: isEntryKind(front.kind) ? front.kind : 'pitfall',
    topic: firstText(front.topic) || DEFAULT_TOPIC,
    summary: front.summary ?? '',
    body,
    privateNote: front.privateNote ?? ''
  })
  if (!validation.ok) return fail(firstError(validation.errors))

  return {
    ok: true,
    draft: withDerivedSummary(validation.draft),
    vars: [],
    files: [],
    meta: {
      agent: firstText(front.agent).slice(0, MAX_META_AGENT_LEN),
      source: firstText(front.source).slice(0, MAX_META_SOURCE_LEN),
      createdAt: firstText(front.createdAt)
    }
  }
}

/**
 * Read one inbox file into a validated entry draft. JSON drafts are structured; Markdown and
 * plain-text drafts may carry a `---` header (title / kind / topic / summary / agent) and fall
 * back to the first `# heading` or the file name for the title.
 */
export function parseInboxDraft(fileName: string, raw: string): ParsedInboxDraft {
  return draftFormat(fileName) === 'json' ? parseJsonDraft(raw) : parseTextDraft(fileName, raw)
}
