import {
  MAX_CONTENT_LEN,
  MAX_SUMMARY_LEN,
  MAX_TITLE_LEN,
  MAX_TOPIC_LEN,
  buildEntryFromDraft,
  isEntryKind,
  isSafeEntryId,
  summarizeContent
} from './entryEdit'
import { isSafePlainFileName } from './fileNames'
import { CORE_SKILL_SLUG, isSafeSkillSlug, parseSkillFile } from './skills'
import { resolveTemplateFileName, validateTemplateVars } from './template'
import type {
  PackDocument,
  PackEntry,
  PackSkill,
  PackSkillFile,
  TemplateFile,
  VaultEntry
} from './types'

/**
 * 朋友「能力包」：one `.forgepack` file that carries experiences, templates and condensed skills
 * to a friend's vault. This module is pure logic (no file access): it builds a pack, reads an
 * untrusted pack back safely, and decides what collides with what.
 *
 * Privacy rule: a private note never leaves the machine. It is not written into a pack, and a
 * hand-edited pack that carries one has it dropped while being read.
 */

export const PACK_FORMAT = 'liandanlu-forgepack'
export const PACK_FORMAT_VERSION = 1
export const PACK_FILE_EXTENSION = '.forgepack'
export const MAX_PACK_BYTES = 20 * 1024 * 1024
export const MAX_PACK_ENTRIES = 500
export const MAX_PACK_SKILLS = 100
export const MAX_SKILL_FILES = 200
export const MAX_SKILL_FILE_CHARS = 1024 * 1024
export const MAX_SENDER_LEN = 40
export const MAX_MESSAGE_LEN = 200

const MAX_ENTRY_FILES = 50
const MAX_SKILL_PATH_SEGMENTS = 8
const MAX_SKILL_PATH_LEN = 400
const MAX_LABEL_LEN = 16
const SKILL_FILE = 'SKILL.md'

/** True for a file name that is meant to be a pack; the content is still validated before use. */
export function isPackFileName(name: unknown): boolean {
  return (
    typeof name === 'string' &&
    name.length > PACK_FILE_EXTENSION.length &&
    name.toLowerCase().endsWith(PACK_FILE_EXTENSION)
  )
}

/** Default file name offered by the save dialog when packing. */
export function suggestPackFileName(now: Date = new Date()): string {
  const two = (value: number): string => String(value).padStart(2, '0')
  const stamp = [
    now.getFullYear(),
    two(now.getMonth() + 1),
    two(now.getDate()),
    '-',
    two(now.getHours()),
    two(now.getMinutes())
  ].join('')
  return `炼丹炉能力包-${stamp}${PACK_FILE_EXTENSION}`
}

/** A short single-line text: no line breaks, no runs of spaces, never longer than `max`. */
function flatText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function normalizeSkillText(text: string): string {
  return normalizeNewlines(text.replace(/^\uFEFF/, ''))
}

/* ── 打包 ──────────────────────────────────────────────────────────────────── */

export interface PackBuildInput {
  sender: unknown
  message: unknown
  entries: VaultEntry[]
  skills: PackSkill[]
  now?: Date
}

export interface PackBuildOutput {
  doc: PackDocument
  /** Private notes that were left out. */
  strippedNotes: number
}

/**
 * Build the document that is written into a pack. Only what a friend needs travels: the content
 * and the template fill-in slots. Private notes, reuse counts, version records and creation
 * stamps stay on this machine.
 */
export function buildPackDocument(input: PackBuildInput): PackBuildOutput {
  let strippedNotes = 0

  const entries: PackEntry[] = input.entries.map((entry) => {
    if ((entry.privateNote ?? '').trim().length > 0) strippedNotes += 1

    const packed: PackEntry = {
      id: entry.id,
      kind: entry.kind,
      topic: entry.topic,
      title: entry.title,
      summary: entry.summary ?? '',
      outdated: Boolean(entry.outdated),
      version: entry.version ?? 'v1',
      updated: entry.updated ?? ''
    }

    const files = entry.files ?? []
    if (files.length > 0) packed.files = files.map((file) => ({ name: file.name, content: file.content }))
    else packed.body = entry.body ?? ''

    const vars = entry.vars ?? []
    if (vars.length > 0) packed.vars = vars.map((variable) => ({ key: variable.key, value: variable.value }))
    return packed
  })

  return {
    doc: {
      format: PACK_FORMAT,
      formatVersion: PACK_FORMAT_VERSION,
      createdAt: (input.now ?? new Date()).toISOString(),
      sender: flatText(input.sender, MAX_SENDER_LEN),
      message: flatText(input.message, MAX_MESSAGE_LEN),
      entries,
      skills: input.skills
    },
    strippedNotes
  }
}

export function serializePack(doc: PackDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`
}

/* ── 读包（内容不可信，逐项校验） ──────────────────────────────────────────── */

export type ParsedPackEntry =
  | { ok: true; entry: PackEntry; hadPrivateNote: boolean }
  | { ok: false; label: string; reason: string }

export type ParsedPackSkill =
  | { ok: true; skill: PackSkill; name: string; topic: string }
  | { ok: false; label: string; reason: string }

export type PackParseResult =
  | {
      ok: true
      sender: string
      message: string
      createdAt: string
      entries: ParsedPackEntry[]
      skills: ParsedPackSkill[]
      /** Private notes a hand-edited pack carried; they are dropped here. */
      strippedNotes: number
    }
  | { ok: false; reason: string }

function invalidEntry(label: string, reason: string): ParsedPackEntry {
  return { ok: false, label, reason }
}

function invalidSkill(label: string, reason: string): ParsedPackSkill {
  return { ok: false, label, reason }
}

function parsePackEntry(raw: unknown, index: number): ParsedPackEntry {
  const fallback = `第 ${index + 1} 条`
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return invalidEntry(fallback, '条目格式无效')
  }

  const src = raw as Record<string, unknown>
  // Text fields are kept exactly as the sender has them, so a pack that comes back unchanged
  // is recognized as "already here" instead of as a collision.
  const title = typeof src.title === 'string' ? src.title : ''
  const label = title.trim() || fallback

  if (!isSafeEntryId(src.id)) return invalidEntry(label, '条目编号无效')
  if (!title.trim()) return invalidEntry(label, '缺少标题')
  if (title.length > MAX_TITLE_LEN) return invalidEntry(label, `标题超过 ${MAX_TITLE_LEN} 字`)

  const topic = typeof src.topic === 'string' ? src.topic : ''
  if (!topic.trim()) return invalidEntry(label, '缺少专题')
  if (topic.length > MAX_TOPIC_LEN) return invalidEntry(label, `专题超过 ${MAX_TOPIC_LEN} 字`)

  if (!isEntryKind(src.kind)) return invalidEntry(label, '类型无效')

  const summary = typeof src.summary === 'string' ? src.summary : ''
  if (summary.length > MAX_SUMMARY_LEN) return invalidEntry(label, `摘要超过 ${MAX_SUMMARY_LEN} 字`)

  const entry: PackEntry = {
    id: src.id,
    kind: src.kind,
    topic,
    title,
    summary,
    outdated: src.outdated === true,
    version: flatText(src.version, MAX_LABEL_LEN),
    updated: flatText(src.updated, MAX_LABEL_LEN)
  }

  if (src.files !== undefined) {
    if (!Array.isArray(src.files)) return invalidEntry(label, '模板文件格式无效')
    if (src.files.length > MAX_ENTRY_FILES) {
      return invalidEntry(label, `模板文件超过 ${MAX_ENTRY_FILES} 个`)
    }
    const files: TemplateFile[] = []
    for (const item of src.files) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return invalidEntry(label, '模板文件格式无效')
      }
      const { name, content } = item as Record<string, unknown>
      const check = resolveTemplateFileName(name)
      if (!check.ok) return invalidEntry(label, `模板文件名无效：${check.reason}`)
      if (typeof content !== 'string' || content.length > MAX_CONTENT_LEN) {
        return invalidEntry(label, '模板文件内容过大或格式无效')
      }
      if (!content.trim()) return invalidEntry(label, `模板文件「${check.name}」是空的`)
      files.push({ name: String(name), content: normalizeNewlines(content) })
    }
    if (files.length > 0) entry.files = files
  }

  if (!entry.files) {
    const body = typeof src.body === 'string' ? normalizeNewlines(src.body) : ''
    if (!body.trim()) return invalidEntry(label, '缺少可复用内容')
    if (body.length > MAX_CONTENT_LEN) return invalidEntry(label, '内容过长')
    entry.body = body
  }

  if (src.vars !== undefined) {
    const validated = validateTemplateVars(src.vars)
    if (!validated.ok) return invalidEntry(label, validated.error)
    if (validated.vars.length > 0) entry.vars = validated.vars
  }

  const hadPrivateNote =
    typeof src.privateNote === 'string' && src.privateNote.trim().length > 0
  return { ok: true, entry, hadPrivateNote }
}

/** A path inside a skill folder: plain Windows-safe segments joined by `/`, never escaping it. */
export function isSafeSkillFilePath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_SKILL_PATH_LEN) return false
  if (path.includes('\\')) return false
  const segments = path.split('/')
  if (segments.length > MAX_SKILL_PATH_SEGMENTS) return false
  return segments.every((segment) => isSafePlainFileName(segment))
}

function parsePackSkill(raw: unknown, index: number): ParsedPackSkill {
  const fallback = `第 ${index + 1} 个 Skill`
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return invalidSkill(fallback, 'Skill 格式无效')
  }

  const src = raw as Record<string, unknown>
  const slug = typeof src.slug === 'string' ? src.slug : ''
  const label = slug || fallback

  if (!isSafeSkillSlug(slug)) return invalidSkill(label, 'Skill 名称无效')
  if (slug === CORE_SKILL_SLUG) {
    return invalidSkill(label, '内置「经验管家」每台电脑自带，不需要导入')
  }
  if (!Array.isArray(src.files) || src.files.length === 0) {
    return invalidSkill(label, `缺少 ${SKILL_FILE}`)
  }
  if (src.files.length > MAX_SKILL_FILES) {
    return invalidSkill(label, `一个 Skill 最多 ${MAX_SKILL_FILES} 个文件`)
  }

  const files: PackSkillFile[] = []
  const seen = new Set<string>()
  for (const item of src.files) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return invalidSkill(label, 'Skill 文件格式无效')
    }
    const { path, text } = item as Record<string, unknown>
    if (!isSafeSkillFilePath(path)) return invalidSkill(label, 'Skill 里有不安全的文件路径')
    if (typeof text !== 'string' || text.length > MAX_SKILL_FILE_CHARS) {
      return invalidSkill(label, 'Skill 里有文件过大或格式无效')
    }
    if (seen.has(path)) return invalidSkill(label, 'Skill 里有重复的文件路径')
    seen.add(path)
    files.push({ path, text: normalizeSkillText(text) })
  }

  const main = files.find((file) => file.path === SKILL_FILE)
  if (!main) return invalidSkill(label, `缺少 ${SKILL_FILE}`)
  const parsed = parseSkillFile(main.text)
  // The app can only show and sync a skill whose header names it, so a nameless one is not imported.
  if (!parsed.ok) return invalidSkill(label, parsed.reason ?? 'SKILL.md 开头缺少 name 说明')
  return { ok: true, skill: { slug, files }, name: parsed.name || slug, topic: parsed.topic }
}

/**
 * Read a pack file's text into safe, normalized items. A broken item is reported on its own and
 * never blocks the rest; only a file that is not a pack at all is rejected as a whole.
 */
export function parsePackDocument(raw: unknown): PackParseResult {
  if (typeof raw !== 'string') return { ok: false, reason: '这不是炼丹炉能力包文件' }

  let doc: unknown
  try {
    doc = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, reason: '这不是炼丹炉能力包文件（内容读不懂）' }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, reason: '这不是炼丹炉能力包文件' }
  }

  const src = doc as Record<string, unknown>
  if (src.format !== PACK_FORMAT) return { ok: false, reason: '这不是炼丹炉能力包文件' }

  const version = src.formatVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { ok: false, reason: '能力包的版本信息缺失，无法读取' }
  }
  if (version > PACK_FORMAT_VERSION) {
    return { ok: false, reason: '这个能力包来自更新版本的炼丹炉，请先升级软件再拆' }
  }

  const rawEntries = src.entries ?? []
  const rawSkills = src.skills ?? []
  if (!Array.isArray(rawEntries) || !Array.isArray(rawSkills)) {
    return { ok: false, reason: '能力包结构无效，无法读取' }
  }
  if (rawEntries.length > MAX_PACK_ENTRIES || rawSkills.length > MAX_PACK_SKILLS) {
    return {
      ok: false,
      reason: `能力包内容过多（最多 ${MAX_PACK_ENTRIES} 条经验、${MAX_PACK_SKILLS} 个 Skill）`
    }
  }

  const entries = rawEntries.map((item, index) => parsePackEntry(item, index))
  const skills = rawSkills.map((item, index) => parsePackSkill(item, index))
  const strippedNotes = entries.reduce(
    (count, item) => count + (item.ok && item.hadPrivateNote ? 1 : 0),
    0
  )

  return {
    ok: true,
    sender: flatText(src.sender, MAX_SENDER_LEN),
    message: flatText(src.message, MAX_MESSAGE_LEN),
    createdAt: typeof src.createdAt === 'string' ? src.createdAt.slice(0, 40) : '',
    entries,
    skills,
    strippedNotes
  }
}

/* ── 与本地比较、合并 ──────────────────────────────────────────────────────── */

function effectiveSummary(entry: { summary: string; body?: string; files?: TemplateFile[] }): string {
  return entry.summary || summarizeContent(entry.files?.[0]?.content ?? entry.body ?? '')
}

/** Same experience content, ignoring private notes, reuse counts and version records. */
export function sameEntryContent(pack: PackEntry, local: VaultEntry): boolean {
  return (
    pack.title === local.title &&
    pack.kind === local.kind &&
    pack.topic === local.topic &&
    effectiveSummary(pack) === (local.summary ?? '') &&
    (pack.body ?? '') === (local.body ?? '') &&
    JSON.stringify(pack.files ?? []) === JSON.stringify(local.files ?? []) &&
    JSON.stringify(pack.vars ?? []) === JSON.stringify(local.vars ?? [])
  )
}

/** Every file of the pack exists in the local skill folder with the same text. */
export function sameSkillFiles(packFiles: PackSkillFile[], local: ReadonlyMap<string, string>): boolean {
  return packFiles.every((file) => local.get(file.path) === file.text)
}

/**
 * Give a skill the name it is stored under in its own `SKILL.md` header, so two skills kept
 * side by side never declare the same name. Other files and the body stay as they are.
 */
export function withSkillName(files: PackSkillFile[], name: string): PackSkillFile[] {
  return files.map((file) => {
    if (file.path !== SKILL_FILE) return file
    const lines = file.text.split('\n')
    if (lines[0]?.trim() !== '---') return file
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
    if (end < 0) return file
    const at = lines.findIndex(
      (line, index) => index > 0 && index < end && /^name\s*:/.test(line)
    )
    if (at < 0) return file
    const next = [...lines]
    next[at] = `name: ${name}`
    return { ...file, text: next.join('\n') }
  })
}

/** A folder name that is not taken yet: the original, or the original with `-2`, `-3`… */
export function nextFreeSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  const stem = base.slice(0, 60).replace(/-+$/, '')
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${stem}-${n}`
    if (isSafeSkillSlug(candidate) && !taken.has(candidate)) return candidate
  }
  throw new Error('无法为这个 Skill 找到可用的名字')
}

/**
 * Build the local entry for an imported experience. It starts its own life here: version v1,
 * zero reuses, no private note, and one version record that says where it came from.
 */
export function buildImportedEntry(
  entry: PackEntry,
  id: string,
  sender: string,
  now: Date = new Date()
): VaultEntry {
  const files = entry.files ?? []
  const built = buildEntryFromDraft(
    {
      title: entry.title,
      kind: entry.kind,
      topic: entry.topic,
      summary: entry.summary,
      body: files.length > 0 ? '' : entry.body ?? '',
      privateNote: ''
    },
    id,
    now,
    {
      vars: entry.vars,
      files,
      note: sender ? `来自「${sender}」的能力包` : '来自朋友的能力包'
    }
  )
  return { ...built, outdated: entry.outdated }
}
