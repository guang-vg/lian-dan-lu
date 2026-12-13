import { randomBytes } from 'crypto'
import { constants } from 'fs'
import type { Dirent } from 'fs'
import { copyFile, mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from 'fs/promises'
import { basename, dirname, isAbsolute, join } from 'path'
import {
  AGENT_DEFINITIONS,
  buildGuide,
  classifySkillOutcomes,
  defaultAgentDir,
  exportSkillPackage,
  inspectSync,
  isAgentId,
  syncSkillsToDir
} from './agents'
import {
  applyEntryPatch,
  buildEntryFromDraft,
  isSafeEntryId,
  summarizeContent,
  todayStamp,
  validateEntryDraft
} from './entryEdit'
import { entryToMarkdown } from './format'
import { describeFsError, generateTemplateFiles, writeSingleFile } from './generate'
import { buildRollbackEntry, isSafeVersionLabel } from './history'
import { draftFormat, isDraftFileName, parseInboxDraft } from './inbox'
import { isSafeQueueFileName } from './queue'
import { createStarterEntries } from './seed'
import {
  CORE_SKILL_SLUG,
  MIN_TOPIC_ENTRIES,
  buildCoreSkill,
  buildTopicSkill,
  collectTopicReadiness,
  isSafeSkillSlug,
  parseSkillFile,
  slugifyTopic
} from './skills'
import { collectUnfilledVars, renderTemplateText, validateTemplateVars } from './template'
import type {
  AgentConnection,
  AgentId,
  AgentStatus,
  AgentsState,
  GenerateResult,
  InboxItem,
  InboxState,
  QueueAddOutcome,
  QueueItem,
  RestoreResult,
  SkillDetail,
  SkillSummary,
  SkillsState,
  SyncResult,
  TemplateVar,
  TrashRecord,
  VaultEntry,
  VaultMeta,
  VaultPaths,
  VaultSnapshot,
  VaultSubDir
} from './types'

let vaultQueue: Promise<unknown> = Promise.resolve()

/**
 * Run vault reads and writes one at a time. Overlapping operations (for example saving a
 * variable while a copy or a generation is in flight) can never interleave or lose a count.
 */
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = vaultQueue.then(task, task)
  vaultQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

const DEFAULT_META = (now: string): VaultMeta => ({
  schemaVersion: 1,
  seeded: false,
  createdAt: now,
  updatedAt: now,
  settings: {
    backupReminderInterval: 10,
    mirrorPrefix: '',
    agentDirs: {}
  }
})

/** Keep only the skill directories the user really picked: a known Agent and an absolute path. */
function readAgentDirs(value: unknown): Partial<Record<AgentId, string>> {
  const dirs: Partial<Record<AgentId, string>> = {}
  if (!value || typeof value !== 'object') return dirs
  for (const def of AGENT_DEFINITIONS) {
    const dir = (value as Record<string, unknown>)[def.id]
    if (typeof dir === 'string' && isAbsolute(dir)) dirs[def.id] = dir
  }
  return dirs
}

/** Resolve all canonical subdirectories and metadata file path inside the open vault root. */
export function resolveVaultPaths(rootDir: string): VaultPaths {
  return {
    root: rootDir,
    metaFile: join(rootDir, 'vault.json'),
    entriesDir: join(rootDir, 'entries'),
    markdownDir: join(rootDir, 'markdown'),
    historyDir: join(rootDir, 'history'),
    inboxDir: join(rootDir, 'inbox'),
    queueDir: join(rootDir, 'queue'),
    trashDir: join(rootDir, 'trash'),
    skillsDir: join(rootDir, 'skills'),
    syncBackupDir: join(rootDir, 'sync-backup')
  }
}

/** Map a whitelisted directory alias to its concrete path inside the vault. */
export function getVaultSubDirPath(paths: VaultPaths, subDir: VaultSubDir = 'root'): string {
  switch (subDir) {
    case 'inbox':
      return paths.inboxDir
    case 'queue':
      return paths.queueDir
    case 'skills':
      return paths.skillsDir
    case 'markdown':
      return paths.markdownDir
    case 'trash':
      return paths.trashDir
    case 'root':
    default:
      return paths.root
  }
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

async function writeJsonUtf8(filePath: string, data: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8')
}

async function readMetaSafely(metaFile: string): Promise<VaultMeta | null> {
  if (!(await fileExists(metaFile))) return null
  try {
    const raw = await readFile(metaFile, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<VaultMeta>
    const now = new Date().toISOString()
    const base = DEFAULT_META(now)
    return {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : base.schemaVersion,
      seeded: Boolean(parsed.seeded),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : base.createdAt,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : base.updatedAt,
      settings: {
        backupReminderInterval:
          typeof parsed.settings?.backupReminderInterval === 'number'
            ? parsed.settings.backupReminderInterval
            : base.settings.backupReminderInterval,
        mirrorPrefix:
          typeof parsed.settings?.mirrorPrefix === 'string'
            ? parsed.settings.mirrorPrefix
            : base.settings.mirrorPrefix,
        agentDirs: readAgentDirs(parsed.settings?.agentDirs)
      }
    }
  } catch {
    return null
  }
}

function isValidEntry(candidate: unknown): candidate is VaultEntry {
  if (!candidate || typeof candidate !== 'object') return false
  const e = candidate as Partial<VaultEntry>
  return (
    typeof e.id === 'string' &&
    e.id.length > 0 &&
    typeof e.title === 'string' &&
    typeof e.topic === 'string' &&
    (e.kind === 'pitfall' || e.kind === 'template' || e.kind === 'doc')
  )
}

async function writeEntryFiles(paths: VaultPaths, entry: VaultEntry): Promise<void> {
  const jsonPath = join(paths.entriesDir, `${entry.id}.json`)
  const mdPath = join(paths.markdownDir, `${entry.id}.md`)
  const histEntryDir = join(paths.historyDir, entry.id)

  await writeJsonUtf8(jsonPath, entry)
  await writeFile(mdPath, entryToMarkdown(entry), 'utf-8')
  await mkdir(histEntryDir, { recursive: true })
  const snapshotPath = join(histEntryDir, `${entry.version || 'v1'}.json`)
  if (!(await fileExists(snapshotPath))) {
    await writeJsonUtf8(snapshotPath, entry)
  }
}

async function removeIfExists(filePath: string): Promise<void> {
  try {
    await unlink(filePath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

async function readEntriesFromDisk(entriesDir: string): Promise<VaultEntry[]> {
  const names = await readdir(entriesDir)
  const jsonNames = names.filter((n) => n.endsWith('.json')).sort()
  const entries: VaultEntry[] = []

  for (const name of jsonNames) {
    try {
      const raw = await readFile(join(entriesDir, name), 'utf-8')
      const parsed: unknown = JSON.parse(raw)
      if (isValidEntry(parsed)) {
        entries.push(parsed)
      }
    } catch {
      // Skip malformed entry files so one corrupted JSON never blocks the rest of the library.
    }
  }

  // Newest created entries first; entries without a creation stamp keep their file-name order.
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const aTime = a.entry.createdAt ? Date.parse(a.entry.createdAt) : NaN
      const bTime = b.entry.createdAt ? Date.parse(b.entry.createdAt) : NaN
      const aHas = Number.isFinite(aTime)
      const bHas = Number.isFinite(bTime)
      if (aHas && bHas) return aTime === bTime ? a.index - b.index : bTime - aTime
      if (aHas) return -1
      if (bHas) return 1
      return a.index - b.index
    })
    .map((item) => item.entry)
}

function isTrashRecord(candidate: unknown, expectedId: string): candidate is TrashRecord {
  if (!candidate || typeof candidate !== 'object') return false
  const record = candidate as Partial<TrashRecord>
  return isValidEntry(record.entry) && record.entry.id === expectedId
}

/** Read every deleted entry parked in the trash folder, newest deletion first. */
export async function readTrashRecords(paths: VaultPaths): Promise<TrashRecord[]> {
  let names: string[] = []
  try {
    names = await readdir(paths.trashDir)
  } catch {
    return []
  }

  const records: TrashRecord[] = []
  for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
    const expectedId = name.slice(0, -'.json'.length)
    try {
      const parsed: unknown = JSON.parse(await readFile(join(paths.trashDir, name), 'utf-8'))
      if (isTrashRecord(parsed, expectedId)) {
        records.push({
          entry: parsed.entry,
          deletedAt: typeof parsed.deletedAt === 'string' ? parsed.deletedAt : ''
        })
      }
    } catch {
      // Skip malformed trash files so one corrupted JSON never hides the rest of the trash.
    }
  }

  return records.sort((a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || ''))
}

async function readEntryFromDisk(paths: VaultPaths, id: string): Promise<VaultEntry | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(paths.entriesDir, `${id}.json`), 'utf-8'))
    return isValidEntry(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function generateEntryId(paths: VaultPaths): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `lib-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const taken =
      (await fileExists(join(paths.entriesDir, `${candidate}.json`))) ||
      (await fileExists(join(paths.trashDir, `${candidate}.json`)))
    if (!taken) return candidate
  }
  throw new Error('无法生成唯一条目编号，请重试')
}

async function countInboxItems(inboxDir: string): Promise<number> {
  const names = await readdir(inboxDir)
  return names.filter((name) => isDraftFileName(name)).length
}

async function countSkills(skillsDir: string): Promise<number> {
  const items = await readdir(skillsDir, { withFileTypes: true })
  let count = 0
  for (const item of items) {
    if (!item.isDirectory()) continue
    if (await fileExists(join(skillsDir, item.name, 'SKILL.md'))) {
      count += 1
    }
  }
  return count
}

/**
 * Ensure the open local vault folder structure exists, seed 3 starter entries on first run
 * without ever overwriting existing user data, and return the current vault snapshot.
 */
async function ensureVaultUnlocked(rootDir: string): Promise<VaultSnapshot> {
  const paths = resolveVaultPaths(rootDir)

  await Promise.all([
    mkdir(paths.root, { recursive: true }),
    mkdir(paths.entriesDir, { recursive: true }),
    mkdir(paths.markdownDir, { recursive: true }),
    mkdir(paths.historyDir, { recursive: true }),
    mkdir(paths.inboxDir, { recursive: true }),
    mkdir(paths.queueDir, { recursive: true }),
    mkdir(paths.trashDir, { recursive: true }),
    mkdir(paths.skillsDir, { recursive: true })
  ])

  // The built-in butler skill ships with the app; an existing file is never overwritten.
  await ensureCoreSkillUnlocked(paths)

  let meta = await readMetaSafely(paths.metaFile)
  const existingEntryFiles = (await readdir(paths.entriesDir)).filter((n) => n.endsWith('.json'))

  if (!meta) {
    const now = new Date().toISOString()
    meta = DEFAULT_META(now)

    if (existingEntryFiles.length === 0) {
      for (const starter of createStarterEntries()) {
        await writeEntryFiles(paths, starter)
      }
    }

    meta.seeded = true
    meta.updatedAt = new Date().toISOString()
    await writeJsonUtf8(paths.metaFile, meta)
  } else if (!meta.seeded && existingEntryFiles.length === 0) {
    for (const starter of createStarterEntries()) {
      await writeEntryFiles(paths, starter)
    }
    meta.seeded = true
    meta.updatedAt = new Date().toISOString()
    await writeJsonUtf8(paths.metaFile, meta)
  }

  const [entries, trash, inboxCount, skillCount] = await Promise.all([
    readEntriesFromDisk(paths.entriesDir),
    readTrashRecords(paths),
    countInboxItems(paths.inboxDir),
    countSkills(paths.skillsDir)
  ])

  return {
    paths,
    meta,
    entries,
    trash,
    inboxCount,
    skillCount
  }
}

/** Create a new entry from validated form input and persist it to the open vault. */
async function createEntryUnlocked(rootDir: string, draftInput: unknown): Promise<VaultEntry> {
  const paths = resolveVaultPaths(rootDir)
  const { ok, errors, draft } = validateEntryDraft(draftInput)
  if (!ok) throw new Error(Object.values(errors)[0] ?? '输入无效')

  await Promise.all([
    mkdir(paths.entriesDir, { recursive: true }),
    mkdir(paths.markdownDir, { recursive: true }),
    mkdir(paths.historyDir, { recursive: true })
  ])

  const entry = buildEntryFromDraft(draft, await generateEntryId(paths))
  await writeEntryFiles(paths, entry)
  return entry
}

/** Apply a partial edit to an existing entry; a no-op save writes nothing. */
async function updateEntryUnlocked(
  rootDir: string,
  id: string,
  patch: unknown
): Promise<{ entry: VaultEntry; changed: boolean }> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  const paths = resolveVaultPaths(rootDir)
  const current = await readEntryFromDisk(paths, id)
  if (!current) throw new Error('条目不存在或已被删除')

  const result = applyEntryPatch(current, patch)
  if (!result.ok || !result.entry) throw new Error(result.error ?? '修改内容无效')
  if (result.changed) await writeEntryFiles(paths, result.entry)
  return { entry: result.entry, changed: result.changed }
}

/** Move an entry out of the library into the trash folder; its history snapshots are kept for restore. */
async function moveEntryToTrashUnlocked(rootDir: string, id: string): Promise<TrashRecord> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  const paths = resolveVaultPaths(rootDir)
  const entry = await readEntryFromDisk(paths, id)
  if (!entry) throw new Error('条目不存在或已被删除')

  await mkdir(paths.trashDir, { recursive: true })
  const record: TrashRecord = { entry, deletedAt: new Date().toISOString() }
  // Write the trash copy first so a crash mid-delete can never lose the entry.
  await writeJsonUtf8(join(paths.trashDir, `${id}.json`), record)
  await removeIfExists(join(paths.entriesDir, `${id}.json`))
  await removeIfExists(join(paths.markdownDir, `${id}.md`))
  return record
}

/** Restore a trashed entry; never overwrites an entry that already exists in the library. */
async function restoreEntryFromTrashUnlocked(rootDir: string, id: string): Promise<RestoreResult> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  const paths = resolveVaultPaths(rootDir)

  let parsed: unknown = null
  try {
    parsed = JSON.parse(await readFile(join(paths.trashDir, `${id}.json`), 'utf-8'))
  } catch {
    return { ok: false, reason: 'not-found' }
  }
  if (!isTrashRecord(parsed, id)) return { ok: false, reason: 'not-found' }
  if (await fileExists(join(paths.entriesDir, `${id}.json`))) return { ok: false, reason: 'conflict' }

  const record = parsed
  await writeEntryFiles(paths, record.entry)
  await removeIfExists(join(paths.trashDir, `${id}.json`))
  return { ok: true, entry: record.entry }
}

export function ensureVaultInitialized(rootDir: string): Promise<VaultSnapshot> {
  return serialize(() => ensureVaultUnlocked(rootDir))
}

export function createEntry(rootDir: string, draftInput: unknown): Promise<VaultEntry> {
  return serialize(() => createEntryUnlocked(rootDir, draftInput))
}

export function updateEntry(
  rootDir: string,
  id: string,
  patch: unknown
): Promise<{ entry: VaultEntry; changed: boolean }> {
  return serialize(() => updateEntryUnlocked(rootDir, id, patch))
}

export function moveEntryToTrash(rootDir: string, id: string): Promise<TrashRecord> {
  return serialize(() => moveEntryToTrashUnlocked(rootDir, id))
}

export function restoreEntryFromTrash(rootDir: string, id: string): Promise<RestoreResult> {
  return serialize(() => restoreEntryFromTrashUnlocked(rootDir, id))
}

function nextHits(entry: VaultEntry): number {
  const current = Number.isFinite(entry.hits) ? Math.max(0, Math.floor(entry.hits)) : 0
  return current + 1
}

/** Use the variables sent by the UI when present, otherwise the ones stored in the entry. */
function resolveEntryVars(entry: VaultEntry, varsInput: unknown): TemplateVar[] {
  if (varsInput === undefined || varsInput === null) return entry.vars ?? []
  const validated = validateTemplateVars(varsInput)
  if (!validated.ok) throw new Error(validated.error)
  return validated.vars
}

/** Persist the latest fill-in values and, when the template was really reused, count one more reuse. */
async function withVarsAndReuse(
  paths: VaultPaths,
  current: VaultEntry,
  vars: TemplateVar[],
  countReuse: boolean
): Promise<VaultEntry> {
  let next = current

  if (JSON.stringify(current.vars ?? []) !== JSON.stringify(vars)) {
    const patched = applyEntryPatch(current, { vars })
    if (!patched.ok || !patched.entry) throw new Error(patched.error ?? '填空变量无效')
    next = patched.entry
  }

  if (countReuse) next = { ...next, hits: nextHits(next) }
  if (next !== current) await writeEntryFiles(paths, next)
  return next
}

/** Count one more reuse of an entry (for example after copying its content) without touching its update date. */
async function recordEntryReuseUnlocked(rootDir: string, id: string): Promise<VaultEntry> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  const paths = resolveVaultPaths(rootDir)
  const current = await readEntryFromDisk(paths, id)
  if (!current) throw new Error('条目不存在或已被删除')

  const next: VaultEntry = { ...current, hits: nextHits(current) }
  await writeEntryFiles(paths, next)
  return next
}

export function recordEntryReuse(rootDir: string, id: string): Promise<VaultEntry> {
  return serialize(() => recordEntryReuseUnlocked(rootDir, id))
}

/** Read one entry of the library; throws a user-facing message when it does not exist. */
async function readEntryUnlocked(rootDir: string, id: string): Promise<VaultEntry> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  const entry = await readEntryFromDisk(resolveVaultPaths(rootDir), id)
  if (!entry) throw new Error('条目不存在或已被删除')
  return entry
}

export function readEntry(rootDir: string, id: string): Promise<VaultEntry> {
  return serialize(() => readEntryUnlocked(rootDir, id))
}

export interface SavedFileResult {
  path: string
  fileName: string
  unfilled: string[]
  entry: VaultEntry
}

export interface SaveEntryFileOptions {
  fileIndex?: unknown
  vars?: unknown
  targetPath: unknown
}

/**
 * Save one rendered segment of an entry (its body, or one file of a multi-file template) to a
 * path the user confirmed, remembering the latest fill-in values and counting one reuse.
 */
async function saveEntryFileUnlocked(
  rootDir: string,
  id: string,
  options: SaveEntryFileOptions
): Promise<SavedFileResult> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  const { fileIndex, vars: varsInput, targetPath } = options
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    throw new Error('请选择有效的保存位置')
  }

  const paths = resolveVaultPaths(rootDir)
  const current = await readEntryFromDisk(paths, id)
  if (!current) throw new Error('条目不存在或已被删除')

  const files = current.files ?? []
  let source: string
  if (files.length > 0) {
    if (!Number.isInteger(fileIndex) || Number(fileIndex) < 0 || Number(fileIndex) >= files.length) {
      throw new Error('要保存的文件不存在')
    }
    source = files[Number(fileIndex)].content
  } else {
    source = current.body ?? ''
    if (!source.trim()) throw new Error('这条经验没有可保存的内容')
  }

  const vars = resolveEntryVars(current, varsInput)
  try {
    await writeSingleFile(targetPath, renderTemplateText(source, vars))
  } catch (err) {
    throw new Error(`保存失败：${describeFsError(err)}`)
  }

  const entry = await withVarsAndReuse(paths, current, vars, true)
  return {
    path: targetPath,
    fileName: basename(targetPath),
    unfilled: collectUnfilledVars([source], vars),
    entry
  }
}

export function saveEntryFile(
  rootDir: string,
  id: string,
  options: SaveEntryFileOptions
): Promise<SavedFileResult> {
  return serialize(() => saveEntryFileUnlocked(rootDir, id, options))
}

/**
 * Generate every file of a multi-file template into a user-chosen directory with the given
 * fill-in values. Existing files are never overwritten; a reuse is counted only when at least
 * one file was really created.
 */
async function generateEntryFilesUnlocked(
  rootDir: string,
  id: string,
  varsInput: unknown,
  targetDir: unknown
): Promise<{ result: GenerateResult; entry: VaultEntry }> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  if (typeof targetDir !== 'string' || !isAbsolute(targetDir)) {
    throw new Error('请选择有效的生成目录')
  }

  const paths = resolveVaultPaths(rootDir)
  const current = await readEntryFromDisk(paths, id)
  if (!current) throw new Error('条目不存在或已被删除')

  const files = current.files ?? []
  if (files.length === 0) throw new Error('这条经验不是多文件模板，请改用「保存文件」')

  const vars = resolveEntryVars(current, varsInput)
  const result = await generateTemplateFiles(targetDir, files, vars)
  const entry = await withVarsAndReuse(paths, current, vars, result.created > 0)
  return { result, entry }
}

export function generateEntryFiles(
  rootDir: string,
  id: string,
  varsInput: unknown,
  targetDir: unknown
): Promise<{ result: GenerateResult; entry: VaultEntry }> {
  return serialize(() => generateEntryFilesUnlocked(rootDir, id, varsInput, targetDir))
}

/* ── AI 收件箱：Agent 投递的草稿 ─────────────────────────────────────────── */

const MAX_DRAFT_FILE_BYTES = 1024 * 1024

async function listFolderFiles(dir: string): Promise<Dirent[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((item) => item.isFile())
  } catch {
    return []
  }
}

async function readInboxItemsUnlocked(paths: VaultPaths): Promise<InboxItem[]> {
  const items: InboxItem[] = []

  for (const dirent of await listFolderFiles(paths.inboxDir)) {
    const fileName = dirent.name
    if (!isDraftFileName(fileName)) continue

    const filePath = join(paths.inboxDir, fileName)
    let size = 0
    let receivedAt = ''
    try {
      const info = await stat(filePath)
      size = info.size
      receivedAt = info.mtime.toISOString()
    } catch {
      continue
    }

    const base = { fileName, format: draftFormat(fileName), receivedAt, size }
    if (size > MAX_DRAFT_FILE_BYTES) {
      items.push({ ...base, ok: false, reason: '草稿文件超过 1 MB，无法读取' })
      continue
    }

    let raw: string
    try {
      raw = await readFile(filePath, 'utf-8')
    } catch {
      items.push({ ...base, ok: false, reason: '草稿文件读取失败' })
      continue
    }

    const parsed = parseInboxDraft(fileName, raw)
    if (!parsed.ok) {
      items.push({ ...base, ok: false, reason: parsed.reason })
      continue
    }
    items.push({
      ...base,
      ok: true,
      draft: parsed.draft,
      vars: parsed.vars,
      files: parsed.files,
      meta: parsed.meta
    })
  }

  return items.sort(
    (a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.fileName.localeCompare(b.fileName)
  )
}

/* ── 待消化队列：拖进来、等 Agent 拆解的零散资料 ─────────────────────────── */

const MAX_QUEUE_FILE_BYTES = 5 * 1024 * 1024
const MAX_QUEUE_ADD_COUNT = 200

async function readQueueItemsUnlocked(paths: VaultPaths): Promise<QueueItem[]> {
  const items: QueueItem[] = []
  for (const dirent of await listFolderFiles(paths.queueDir)) {
    if (!isSafeQueueFileName(dirent.name)) continue
    try {
      const info = await stat(join(paths.queueDir, dirent.name))
      items.push({ fileName: dirent.name, size: info.size, addedAt: info.mtime.toISOString() })
    } catch {
      // The file vanished between listing and reading; nothing to show.
    }
  }
  return items.sort((a, b) => a.fileName.localeCompare(b.fileName))
}

async function readInboxStateUnlocked(rootDir: string): Promise<InboxState> {
  const paths = resolveVaultPaths(rootDir)
  const [inbox, queue] = await Promise.all([
    readInboxItemsUnlocked(paths),
    readQueueItemsUnlocked(paths)
  ])
  return { inbox, queue }
}

/** List every draft waiting in the inbox and every document waiting in the queue. */
export function readInboxState(rootDir: string): Promise<InboxState> {
  return serialize(() => readInboxStateUnlocked(rootDir))
}

/**
 * Turn one inbox draft into a real library entry and remove the draft file. The entry is
 * written first, so a crash can never lose a draft that was already accepted.
 */
async function acceptInboxDraftUnlocked(
  rootDir: string,
  fileName: unknown
): Promise<{ entry: VaultEntry; removed: boolean }> {
  if (!isDraftFileName(fileName)) throw new Error('草稿文件名无效')
  const paths = resolveVaultPaths(rootDir)
  const filePath = join(paths.inboxDir, fileName)

  let raw: string
  try {
    raw = await readFile(filePath, 'utf-8')
  } catch {
    throw new Error('这条草稿已被处理或已不存在')
  }

  const parsed = parseInboxDraft(fileName, raw)
  if (!parsed.ok) throw new Error(`无法收入：${parsed.reason}`)

  await Promise.all([
    mkdir(paths.entriesDir, { recursive: true }),
    mkdir(paths.markdownDir, { recursive: true }),
    mkdir(paths.historyDir, { recursive: true })
  ])

  const entry = buildEntryFromDraft(parsed.draft, await generateEntryId(paths), new Date(), {
    vars: parsed.vars,
    files: parsed.files,
    note: parsed.meta.agent ? `由 ${parsed.meta.agent} 投递草稿转正` : '由 AI 收件箱草稿转正'
  })
  await writeEntryFiles(paths, entry)

  let removed = true
  try {
    await unlink(filePath)
  } catch (err) {
    // Already gone counts as removed; a locked file stays and is reported to the user.
    removed = (err as NodeJS.ErrnoException).code === 'ENOENT'
  }
  return { entry, removed }
}

export function acceptInboxDraft(
  rootDir: string,
  fileName: unknown
): Promise<{ entry: VaultEntry; removed: boolean }> {
  return serialize(() => acceptInboxDraftUnlocked(rootDir, fileName))
}

async function purgeFileUnlocked(dir: string, fileName: unknown): Promise<boolean> {
  try {
    await unlink(join(dir, fileName as string))
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new Error(`文件暂时删不掉：${describeFsError(err)}`)
  }
}

/** Permanently delete one inbox draft; `false` means it was already gone. */
async function purgeInboxDraftUnlocked(rootDir: string, fileName: unknown): Promise<boolean> {
  if (!isDraftFileName(fileName)) throw new Error('草稿文件名无效')
  return purgeFileUnlocked(resolveVaultPaths(rootDir).inboxDir, fileName)
}

export function purgeInboxDraft(rootDir: string, fileName: unknown): Promise<boolean> {
  return serialize(() => purgeInboxDraftUnlocked(rootDir, fileName))
}

/** Permanently delete one queued document; `false` means it was already gone. */
async function purgeQueueFileUnlocked(rootDir: string, fileName: unknown): Promise<boolean> {
  if (!isSafeQueueFileName(fileName)) throw new Error('文件名无效')
  return purgeFileUnlocked(resolveVaultPaths(rootDir).queueDir, fileName)
}

export function purgeQueueFile(rootDir: string, fileName: unknown): Promise<boolean> {
  return serialize(() => purgeQueueFileUnlocked(rootDir, fileName))
}

/**
 * Copy files the user dropped into the queue folder. Existing files are never overwritten;
 * folders and oversized files are skipped with a reason instead of failing the whole drop.
 */
async function addQueueFilesUnlocked(
  rootDir: string,
  sourcePaths: unknown
): Promise<QueueAddOutcome[]> {
  if (!Array.isArray(sourcePaths)) throw new Error('文件列表无效')
  if (sourcePaths.length === 0) return []
  if (sourcePaths.length > MAX_QUEUE_ADD_COUNT) {
    throw new Error(`一次最多加入 ${MAX_QUEUE_ADD_COUNT} 个文件`)
  }

  const paths = resolveVaultPaths(rootDir)
  await mkdir(paths.queueDir, { recursive: true })
  const outcomes: QueueAddOutcome[] = []

  for (const raw of sourcePaths) {
    const source = typeof raw === 'string' ? raw : ''
    const name = basename(source)
    if (!isAbsolute(source) || !isSafeQueueFileName(name)) {
      outcomes.push({ name: name || String(raw ?? ''), status: 'failed', reason: '不是有效的文件路径' })
      continue
    }

    let info: Awaited<ReturnType<typeof stat>>
    try {
      info = await stat(source)
    } catch {
      outcomes.push({ name, status: 'failed', reason: '找不到这个文件' })
      continue
    }
    if (info.isDirectory()) {
      outcomes.push({ name, status: 'skipped', reason: '暂不支持文件夹，请拖入文件' })
      continue
    }
    if (info.size > MAX_QUEUE_FILE_BYTES) {
      outcomes.push({ name, status: 'skipped', reason: '文件超过 5 MB，未加入' })
      continue
    }

    try {
      await copyFile(source, join(paths.queueDir, name), constants.COPYFILE_EXCL)
      outcomes.push({ name, status: 'added' })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      outcomes.push({
        name,
        status: code === 'EEXIST' ? 'skipped' : 'failed',
        reason: code === 'EEXIST' ? '已存在同名文件，未覆盖' : describeFsError(err)
      })
    }
  }

  return outcomes
}

export function addQueueFiles(rootDir: string, sourcePaths: unknown): Promise<QueueAddOutcome[]> {
  return serialize(() => addQueueFilesUnlocked(rootDir, sourcePaths))
}

/* ── 版本演进：读取历史快照与一键退回 ────────────────────────────────────── */

async function readVersionSnapshot(
  paths: VaultPaths,
  id: string,
  ver: string
): Promise<VaultEntry | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(paths.historyDir, id, `${ver}.json`), 'utf-8')
    )
    return isValidEntry(parsed) && parsed.id === id ? parsed : null
  } catch {
    return null
  }
}

/** Read the full content snapshot of one past version, or `null` when it was never stored. */
async function readEntryVersionUnlocked(
  rootDir: string,
  id: unknown,
  ver: unknown
): Promise<VaultEntry | null> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  if (!isSafeVersionLabel(ver)) throw new Error('版本号无效')
  return readVersionSnapshot(resolveVaultPaths(rootDir), id, ver)
}

export function readEntryVersion(
  rootDir: string,
  id: unknown,
  ver: unknown
): Promise<VaultEntry | null> {
  return serialize(() => readEntryVersionUnlocked(rootDir, id, ver))
}

/**
 * Restore the content of a past version as a new version. Nothing is deleted: the version
 * that was rolled back from stays in the list and can be restored again.
 */
async function rollbackEntryVersionUnlocked(
  rootDir: string,
  id: unknown,
  ver: unknown
): Promise<VaultEntry> {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  if (!isSafeVersionLabel(ver)) throw new Error('版本号无效')

  const paths = resolveVaultPaths(rootDir)
  const current = await readEntryFromDisk(paths, id)
  if (!current) throw new Error('条目不存在或已被删除')

  const target = await readVersionSnapshot(paths, id, ver)
  if (!target) throw new Error(`没有找到 ${ver} 的内容快照，无法退回`)

  const built = buildRollbackEntry(current, target, todayStamp(new Date()))
  if (!built.ok) throw new Error(built.error)

  const entry = built.entry.summary
    ? built.entry
    : {
        ...built.entry,
        summary: summarizeContent(built.entry.body ?? built.entry.files?.[0]?.content ?? '')
      }
  await writeEntryFiles(paths, entry)
  return entry
}

export function rollbackEntryVersion(
  rootDir: string,
  id: unknown,
  ver: unknown
): Promise<VaultEntry> {
  return serialize(() => rollbackEntryVersionUnlocked(rootDir, id, ver))
}

/* ── 专属 Skill：内置「经验管家」与同专题一键凝练 ─────────────────────────── */

const MAX_SKILL_FILE_BYTES = 512 * 1024
const MAX_TOPIC_LEN = 40

function skillFilePath(paths: VaultPaths, slug: string): string {
  return join(paths.skillsDir, slug, 'SKILL.md')
}

/** Write the built-in butler skill once; a file that is already there is never overwritten. */
async function ensureCoreSkillUnlocked(paths: VaultPaths): Promise<void> {
  const filePath = skillFilePath(paths, CORE_SKILL_SLUG)
  if (await fileExists(filePath)) return
  await mkdir(join(paths.skillsDir, CORE_SKILL_SLUG), { recursive: true })
  await writeFile(filePath, buildCoreSkill(paths), 'utf-8')
}

/** List every `skills/<名称>/SKILL.md`, built-in first, then newest first. */
async function readSkillSummariesUnlocked(paths: VaultPaths): Promise<SkillSummary[]> {
  let dirents: Dirent[] = []
  try {
    dirents = await readdir(paths.skillsDir, { withFileTypes: true })
  } catch {
    return []
  }

  const summaries: SkillSummary[] = []
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || !isSafeSkillSlug(dirent.name)) continue
    const filePath = skillFilePath(paths, dirent.name)

    let size = 0
    let updatedAt = ''
    try {
      const info = await stat(filePath)
      if (!info.isFile()) continue
      size = info.size
      updatedAt = info.mtime.toISOString()
    } catch {
      continue // A folder without SKILL.md is not a skill.
    }

    const base = { slug: dirent.name, builtin: dirent.name === CORE_SKILL_SLUG, updatedAt, size }
    if (size > MAX_SKILL_FILE_BYTES) {
      summaries.push({
        ...base,
        name: dirent.name,
        description: '',
        topic: '',
        entryCount: 0,
        ok: false,
        reason: 'SKILL.md 超过 512 KB，无法读取'
      })
      continue
    }

    try {
      const parsed = parseSkillFile(await readFile(filePath, 'utf-8'))
      summaries.push({
        ...base,
        name: parsed.name || dirent.name,
        description: parsed.description,
        topic: parsed.topic,
        entryCount: parsed.entryCount,
        ok: parsed.ok,
        reason: parsed.reason
      })
    } catch {
      summaries.push({
        ...base,
        name: dirent.name,
        description: '',
        topic: '',
        entryCount: 0,
        ok: false,
        reason: 'SKILL.md 读取失败'
      })
    }
  }

  return summaries.sort(
    (a, b) =>
      Number(b.builtin) - Number(a.builtin) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.slug.localeCompare(b.slug)
  )
}

async function readSkillsStateUnlocked(rootDir: string): Promise<SkillsState> {
  const paths = resolveVaultPaths(rootDir)
  await mkdir(paths.skillsDir, { recursive: true })
  await ensureCoreSkillUnlocked(paths)

  const [entries, skills] = await Promise.all([
    readEntriesFromDisk(paths.entriesDir),
    readSkillSummariesUnlocked(paths)
  ])

  return { skills, topics: collectTopicReadiness(entries, skills), minEntries: MIN_TOPIC_ENTRIES }
}

/** List every skill in the open vault and how far each topic is from being condensed. */
export function readSkillsState(rootDir: string): Promise<SkillsState> {
  return serialize(() => readSkillsStateUnlocked(rootDir))
}

/** Read the full text of one skill for the preview. */
async function readSkillUnlocked(rootDir: string, slug: unknown): Promise<SkillDetail> {
  if (!isSafeSkillSlug(slug)) throw new Error('Skill 名称无效')
  const paths = resolveVaultPaths(rootDir)
  const filePath = skillFilePath(paths, slug)

  let size = 0
  let updatedAt = ''
  let raw = ''
  try {
    const info = await stat(filePath)
    if (!info.isFile()) throw new Error('not a file')
    size = info.size
    updatedAt = info.mtime.toISOString()
    raw = await readFile(filePath, 'utf-8')
  } catch {
    throw new Error('这个 Skill 不存在或已被删除')
  }
  if (size > MAX_SKILL_FILE_BYTES) throw new Error('SKILL.md 超过 512 KB，无法预览')

  const parsed = parseSkillFile(raw)
  return {
    slug,
    name: parsed.name || slug,
    description: parsed.description,
    builtin: slug === CORE_SKILL_SLUG,
    topic: parsed.topic,
    entryCount: parsed.entryCount,
    updatedAt,
    size,
    ok: parsed.ok,
    reason: parsed.reason,
    path: filePath,
    content: raw
  }
}

export function readSkill(rootDir: string, slug: unknown): Promise<SkillDetail> {
  return serialize(() => readSkillUnlocked(rootDir, slug))
}

/**
 * Condense every valid entry of one topic into `skills/<名称>/SKILL.md`. A new skill needs a
 * mature topic; re-condensing refreshes the topic's own file as long as one valid entry is left.
 * A skill that belongs to something else is never overwritten.
 */
async function condenseTopicSkillUnlocked(
  rootDir: string,
  topicInput: unknown
): Promise<{ skill: SkillDetail; created: boolean }> {
  const topic = typeof topicInput === 'string' ? topicInput.trim() : ''
  if (!topic) throw new Error('请选择要凝练的专题')
  if (topic.length > MAX_TOPIC_LEN) throw new Error(`专题请控制在 ${MAX_TOPIC_LEN} 字以内`)

  const paths = resolveVaultPaths(rootDir)
  const entries = (await readEntriesFromDisk(paths.entriesDir)).filter(
    (entry) => entry.topic === topic
  )
  const validCount = entries.filter((entry) => !entry.outdated).length
  if (validCount === 0) throw new Error('这个专题还没有有效经验，无法凝练')

  const slug = slugifyTopic(topic)
  const filePath = skillFilePath(paths, slug)
  const existed = await fileExists(filePath)
  let ownSkill = false
  if (existed) {
    let existing = ''
    try {
      existing = await readFile(filePath, 'utf-8')
    } catch {
      throw new Error('同名 Skill 读取失败，未覆盖')
    }
    ownSkill = parseSkillFile(existing).topic === topic
  }

  // A new skill needs a mature topic; refreshing one's own skill only needs something to put in it.
  if (validCount < MIN_TOPIC_ENTRIES && !ownSkill) {
    throw new Error(`「${topic}」还差 ${MIN_TOPIC_ENTRIES - validCount} 条有效经验才能凝练`)
  }
  if (existed && !ownSkill) {
    throw new Error('这个技能名已被另一个 Skill 占用，未覆盖；请先在下面的列表里删除它')
  }

  try {
    await mkdir(join(paths.skillsDir, slug), { recursive: true })
    await writeFile(filePath, buildTopicSkill(topic, entries), 'utf-8')
  } catch (err) {
    throw new Error(`凝练失败：${describeFsError(err)}`)
  }

  return { skill: await readSkillUnlocked(rootDir, slug), created: !existed }
}

export function condenseTopicSkill(
  rootDir: string,
  topic: unknown
): Promise<{ skill: SkillDetail; created: boolean }> {
  return serialize(() => condenseTopicSkillUnlocked(rootDir, topic))
}

/**
 * Permanently delete one skill; `false` means it was already gone. The built-in skill cannot be
 * deleted, and files someone added next to SKILL.md are left untouched.
 */
async function deleteSkillUnlocked(rootDir: string, slug: unknown): Promise<boolean> {
  if (!isSafeSkillSlug(slug)) throw new Error('Skill 名称无效')
  if (slug === CORE_SKILL_SLUG) {
    throw new Error('内置「经验管家」不能删除；想回到默认内容，请点「恢复内置内容」')
  }

  const paths = resolveVaultPaths(rootDir)
  try {
    await unlink(skillFilePath(paths, slug))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new Error(`Skill 暂时删不掉：${describeFsError(err)}`)
  }

  // Remove the folder only when nothing else is left in it, so hand-added files are never destroyed.
  try {
    await rmdir(join(paths.skillsDir, slug))
  } catch {
    // Not empty, or already gone.
  }
  return true
}

export function deleteSkill(rootDir: string, slug: unknown): Promise<boolean> {
  return serialize(() => deleteSkillUnlocked(rootDir, slug))
}

/** Rewrite the built-in butler skill with the current built-in text. */
async function restoreCoreSkillUnlocked(rootDir: string): Promise<SkillDetail> {
  const paths = resolveVaultPaths(rootDir)
  try {
    await mkdir(join(paths.skillsDir, CORE_SKILL_SLUG), { recursive: true })
    await writeFile(skillFilePath(paths, CORE_SKILL_SLUG), buildCoreSkill(paths), 'utf-8')
  } catch (err) {
    throw new Error(`内置 Skill 写入失败：${describeFsError(err)}`)
  }
  return readSkillUnlocked(rootDir, CORE_SKILL_SLUG)
}

export function restoreCoreSkill(rootDir: string): Promise<SkillDetail> {
  return serialize(() => restoreCoreSkillUnlocked(rootDir))
}

/* ── 多 Agent 一键同步：把管家 Skill 与专属 Skills 送到 Agent 的技能目录 ───── */

export interface AgentEnv {
  /** The user's home directory; the default skill directories are resolved from it. */
  home: string
  env?: Record<string, string | undefined>
}

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isDirectory()
  } catch {
    return false
  }
}

/** The stored metadata, or a fresh one that never re-seeds the starter entries. */
async function readMetaOrDefault(paths: VaultPaths): Promise<VaultMeta> {
  const meta = await readMetaSafely(paths.metaFile)
  return meta ?? { ...DEFAULT_META(new Date().toISOString()), seeded: true }
}

async function buildAgentsStateUnlocked(
  rootDir: string,
  env: AgentEnv
): Promise<AgentsState> {
  const paths = resolveVaultPaths(rootDir)
  const meta = await readMetaOrDefault(paths)

  const agents: AgentStatus[] = await Promise.all(
    AGENT_DEFINITIONS.map(async (def) => {
      const defaultDir = defaultAgentDir(def.id, env.home, env.env)
      const custom = meta.settings.agentDirs[def.id]
      const dir = custom ?? defaultDir
      const connection: AgentConnection = (await isDirectory(dir))
        ? 'ready'
        : !custom && (await isDirectory(dirname(defaultDir)))
          ? 'installed'
          : 'missing'
      const counts = classifySkillOutcomes(await inspectSync(paths.skillsDir, dir))
      return {
        id: def.id,
        name: def.name,
        blurb: def.blurb,
        dir,
        defaultDir,
        custom: custom !== undefined,
        connection,
        total: counts.inPlace + counts.outdated + counts.blocked,
        ...counts
      }
    })
  )

  return { agents, skillCount: agents[0]?.total ?? 0 }
}

/** Which Agent tools are reachable on this machine and how far each directory is in sync. */
export function readAgentsState(rootDir: string, env: AgentEnv): Promise<AgentsState> {
  return serialize(() => buildAgentsStateUnlocked(rootDir, env))
}

async function writeAgentDirs(
  paths: VaultPaths,
  id: AgentId,
  dir: string | null
): Promise<void> {
  const meta = await readMetaOrDefault(paths)
  const agentDirs = { ...meta.settings.agentDirs }
  if (dir === null) delete agentDirs[id]
  else agentDirs[id] = dir
  meta.settings.agentDirs = agentDirs
  meta.updatedAt = new Date().toISOString()
  await writeJsonUtf8(paths.metaFile, meta)
}

/** Remember a skill directory the user picked for one Agent instead of its default one. */
async function setAgentDirUnlocked(
  rootDir: string,
  id: unknown,
  dir: unknown,
  env: AgentEnv
): Promise<AgentsState> {
  if (!isAgentId(id)) throw new Error('未知的 Agent')
  if (typeof dir !== 'string' || !isAbsolute(dir)) throw new Error('请选择有效的目录')
  await writeAgentDirs(resolveVaultPaths(rootDir), id, dir)
  return buildAgentsStateUnlocked(rootDir, env)
}

export function setAgentDir(
  rootDir: string,
  id: unknown,
  dir: unknown,
  env: AgentEnv
): Promise<AgentsState> {
  return serialize(() => setAgentDirUnlocked(rootDir, id, dir, env))
}

/** Go back to the default skill directory of one Agent. */
async function resetAgentDirUnlocked(
  rootDir: string,
  id: unknown,
  env: AgentEnv
): Promise<AgentsState> {
  if (!isAgentId(id)) throw new Error('未知的 Agent')
  await writeAgentDirs(resolveVaultPaths(rootDir), id, null)
  return buildAgentsStateUnlocked(rootDir, env)
}

export function resetAgentDir(rootDir: string, id: unknown, env: AgentEnv): Promise<AgentsState> {
  return serialize(() => resetAgentDirUnlocked(rootDir, id, env))
}

/** Copy every skill of the vault into the skill directory of one Agent. */
async function syncAgentSkillsUnlocked(
  rootDir: string,
  id: unknown,
  env: AgentEnv
): Promise<{ result: SyncResult; state: AgentsState }> {
  if (!isAgentId(id)) throw new Error('未知的 Agent')
  const paths = resolveVaultPaths(rootDir)
  const meta = await readMetaOrDefault(paths)
  const dir = meta.settings.agentDirs[id] ?? defaultAgentDir(id, env.home, env.env)
  const result = await syncSkillsToDir(paths.skillsDir, dir, {
    backupRoot: join(paths.syncBackupDir, id)
  })
  result.guide = buildGuide(id, result)
  return { result, state: await buildAgentsStateUnlocked(rootDir, env) }
}

export function syncAgentSkills(
  rootDir: string,
  id: unknown,
  env: AgentEnv
): Promise<{ result: SyncResult; state: AgentsState }> {
  return serialize(() => syncAgentSkillsUnlocked(rootDir, id, env))
}

/** Export every skill of the vault as a local package inside a directory the user chose. */
async function exportAgentSkillsUnlocked(
  rootDir: string,
  id: unknown,
  parentDir: unknown,
  env: AgentEnv
): Promise<{ result: SyncResult; state: AgentsState }> {
  if (!isAgentId(id)) throw new Error('未知的 Agent')
  if (typeof parentDir !== 'string' || !isAbsolute(parentDir)) {
    throw new Error('请选择有效的导出位置')
  }
  const paths = resolveVaultPaths(rootDir)
  const result = await exportSkillPackage(paths.skillsDir, parentDir)
  result.guide = buildGuide(id, result)
  return { result, state: await buildAgentsStateUnlocked(rootDir, env) }
}

export function exportAgentSkills(
  rootDir: string,
  id: unknown,
  parentDir: unknown,
  env: AgentEnv
): Promise<{ result: SyncResult; state: AgentsState }> {
  return serialize(() => exportAgentSkillsUnlocked(rootDir, id, parentDir, env))
}
