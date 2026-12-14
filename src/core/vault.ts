import { randomBytes } from 'crypto'
import { constants } from 'fs'
import type { Dirent } from 'fs'
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile
} from 'fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'path'
import {
  AGENT_DEFINITIONS,
  buildGuide,
  classifySkillOutcomes,
  collectSkillSources,
  defaultAgentDir,
  exportSkillPackage,
  inspectSync,
  isAgentId,
  syncSkillsToDir
} from './agents'
import type { SourceSkill } from './agents'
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
import {
  MAX_PACK_BYTES,
  MAX_PACK_ENTRIES,
  MAX_PACK_SKILLS,
  MAX_SENDER_LEN,
  MAX_SKILL_FILE_CHARS,
  buildImportedEntry,
  buildPackDocument,
  nextFreeSlug,
  parsePackDocument,
  sameEntryContent,
  sameSkillFiles,
  serializePack,
  withSkillName
} from './pack'
import type { PackParseResult } from './pack'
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
  BackupPreview,
  BackupRestoreResult,
  BackupResult,
  GenerateResult,
  InboxItem,
  InboxState,
  PackConflictPolicy,
  PackEntry,
  PackEntryPreview,
  PackExportResult,
  PackImportOutcome,
  PackImportResult,
  PackItemStatus,
  PackPreview,
  PackSkill,
  PackSkillPreview,
  QueueAddOutcome,
  QueueItem,
  RestoreResult,
  SettingsPatch,
  SkillDetail,
  SkillSummary,
  SkillsState,
  SyncResult,
  TemplateVar,
  TrashRecord,
  VaultEntry,
  VaultMeta,
  VaultPaths,
  VaultSettings,
  VaultSnapshot,
  VaultSubDir
} from './types'
import { MAX_REPO_LEN, normalizeMirror, parseRepo } from './update'
import { ZIP_MAX_ARCHIVE_BYTES, createZip, isSafeArchivePath, readZip } from './zip'
import type { ZipEntry, ZipSourceFile } from './zip'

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
    agentDirs: {},
    packSender: '',
    updateRepo: '',
    entriesAtLastBackup: 0
  }
})

/** Keep only a whole number of entries between 0 and 1000; anything else falls back to `fallback`. */
function readReminderInterval(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000
    ? value
    : fallback
}

/** Keep only a whole count that is not negative; anything else falls back to `fallback`. */
function readCount(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback
}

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
        backupReminderInterval: readReminderInterval(
          parsed.settings?.backupReminderInterval,
          base.settings.backupReminderInterval
        ),
        mirrorPrefix:
          typeof parsed.settings?.mirrorPrefix === 'string'
            ? parsed.settings.mirrorPrefix
            : base.settings.mirrorPrefix,
        agentDirs: readAgentDirs(parsed.settings?.agentDirs),
        packSender:
          typeof parsed.settings?.packSender === 'string'
            ? parsed.settings.packSender.slice(0, MAX_SENDER_LEN)
            : base.settings.packSender,
        updateRepo:
          typeof parsed.settings?.updateRepo === 'string'
            ? parsed.settings.updateRepo.slice(0, MAX_REPO_LEN)
            : base.settings.updateRepo,
        entriesAtLastBackup: readCount(
          parsed.settings?.entriesAtLastBackup,
          base.settings.entriesAtLastBackup
        )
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

/**
 * Write the JSON, the readable Markdown mirror and the first version snapshot of an entry.
 * With `exclusive`, the JSON file is created only when it does not exist yet, so an import can
 * never replace an entry that is already in the library.
 */
async function writeEntryFiles(
  paths: VaultPaths,
  entry: VaultEntry,
  exclusive = false
): Promise<void> {
  const jsonPath = join(paths.entriesDir, `${entry.id}.json`)
  const mdPath = join(paths.markdownDir, `${entry.id}.md`)
  const histEntryDir = join(paths.historyDir, entry.id)

  const json = `${JSON.stringify(entry, null, 2)}\n`
  if (exclusive) await writeFile(jsonPath, json, { encoding: 'utf-8', flag: 'wx' })
  else await writeFile(jsonPath, json, 'utf-8')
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

/* ── 朋友「能力包」：打包、预览与防冲撞拆包 ──────────────────────────────── */

type ReadablePack = Extract<PackParseResult, { ok: true }>

/** Read and validate a pack file the user dropped or picked; the content is never trusted. */
async function readPackUnlocked(
  filePath: unknown
): Promise<{ fileName: string; filePath: string; pack: ReadablePack }> {
  if (typeof filePath !== 'string' || !isAbsolute(filePath)) {
    throw new Error('请选择有效的能力包文件')
  }

  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(filePath)
  } catch {
    throw new Error('找不到这个能力包文件')
  }
  if (!info.isFile()) throw new Error('这不是一个文件')
  if (info.size > MAX_PACK_BYTES) throw new Error('能力包超过 20 MB，无法读取')

  let raw: string
  try {
    raw = await readFile(filePath, 'utf-8')
  } catch {
    throw new Error('能力包文件读取失败')
  }

  const parsed = parsePackDocument(raw)
  if (!parsed.ok) throw new Error(parsed.reason)
  return { fileName: basename(filePath), filePath, pack: parsed }
}

async function loadSkillSources(skillsDir: string): Promise<Map<string, SourceSkill>> {
  const sources = await collectSkillSources(skillsDir)
  return new Map(sources.map((source) => [source.slug, source]))
}

interface SkillTexts {
  /** Path inside the skill folder → text. */
  files: Map<string, string>
  /** Files left out of a pack, each with its reason. */
  skipped: string[]
}

/** Read every text file of one skill folder; anything that is not plain text is left out. */
async function readSkillTexts(source: SourceSkill): Promise<SkillTexts> {
  const files = new Map<string, string>()
  const skipped = source.skipped.map((item) => `${item.rel}（${item.reason}）`)

  for (const file of source.files) {
    let buffer: Buffer
    try {
      buffer = await readFile(file.path)
    } catch {
      skipped.push(`${file.rel}（读取失败）`)
      continue
    }
    const text = buffer.includes(0)
      ? null
      : buffer.toString('utf-8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    if (text === null) {
      skipped.push(`${file.rel}（不是文本文件）`)
      continue
    }
    if (text.length > MAX_SKILL_FILE_CHARS) {
      skipped.push(`${file.rel}（超过 1 MB）`)
      continue
    }
    files.set(file.rel, text)
  }

  return { files, skipped }
}

function readIdList(
  value: unknown,
  isSafe: (item: unknown) => item is string,
  max: number,
  what: string
): string[] {
  if (!Array.isArray(value)) throw new Error(`请选择要打包的${what}`)
  const ids: string[] = []
  for (const item of value) {
    if (!isSafe(item)) throw new Error(`${what}编号无效`)
    if (!ids.includes(item)) ids.push(item)
  }
  if (ids.length > max) throw new Error(`一次最多打包 ${max} 个${what}`)
  return ids
}

async function rememberPackSender(paths: VaultPaths, sender: string): Promise<void> {
  const meta = await readMetaOrDefault(paths)
  if (meta.settings.packSender === sender) return
  meta.settings.packSender = sender
  meta.updatedAt = new Date().toISOString()
  await writeJsonUtf8(paths.metaFile, meta)
}

export interface PackExportOptions {
  entryIds: unknown
  skillSlugs: unknown
  sender: unknown
  message: unknown
  targetPath: unknown
}

/**
 * Write the selected experiences and skills into one `.forgepack` file. Private notes never
 * leave the machine; everything else the user picked travels as it is.
 */
async function exportPackUnlocked(
  rootDir: string,
  options: PackExportOptions
): Promise<PackExportResult> {
  const { targetPath } = options
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    throw new Error('请选择有效的保存位置')
  }
  const entryIds = readIdList(options.entryIds, isSafeEntryId, MAX_PACK_ENTRIES, '经验')
  const skillSlugs = readIdList(options.skillSlugs, isSafeSkillSlug, MAX_PACK_SKILLS, 'Skill')
  if (entryIds.length === 0 && skillSlugs.length === 0) {
    throw new Error('请先勾选要分享的经验或 Skill')
  }

  const paths = resolveVaultPaths(rootDir)
  const warnings: string[] = []

  const byId = new Map(
    (await readEntriesFromDisk(paths.entriesDir)).map((entry) => [entry.id, entry])
  )
  const entries: VaultEntry[] = []
  let missing = 0
  for (const id of entryIds) {
    const entry = byId.get(id)
    if (entry) entries.push(entry)
    else missing += 1
  }
  if (missing > 0) warnings.push(`${missing} 条经验已不在经验库里，没有打包`)

  const sources = await loadSkillSources(paths.skillsDir)
  const skills: PackSkill[] = []
  for (const slug of skillSlugs) {
    if (slug === CORE_SKILL_SLUG) {
      warnings.push('内置「经验管家」每台电脑自带，没有打包')
      continue
    }
    const source = sources.get(slug)
    if (!source) {
      warnings.push(`Skill「${slug}」已不存在，没有打包`)
      continue
    }
    const texts = await readSkillTexts(source)
    for (const item of texts.skipped) warnings.push(`Skill「${slug}」里的 ${item} 没有打包`)
    if (!texts.files.has('SKILL.md')) {
      warnings.push(`Skill「${slug}」的 SKILL.md 读不了，没有打包`)
      continue
    }
    skills.push({ slug, files: Array.from(texts.files, ([path, text]) => ({ path, text })) })
  }
  if (entries.length === 0 && skills.length === 0) throw new Error('没有可打包的内容')

  const { doc, strippedNotes } = buildPackDocument({
    sender: options.sender,
    message: options.message,
    entries,
    skills
  })
  const text = serializePack(doc)
  if (Buffer.byteLength(text, 'utf-8') > MAX_PACK_BYTES) {
    throw new Error('能力包超过 20 MB，请少选一些内容再打包')
  }

  // A hand-written skill can mention this machine's vault path; a friend's Agent would look in vain.
  const rootLower = paths.root.toLowerCase()
  for (const skill of skills) {
    if (skill.files.some((file) => file.text.toLowerCase().includes(rootLower))) {
      warnings.push(
        `Skill「${skill.slug}」里写了这台电脑的经验库路径，朋友电脑上会找不到；建议在「专属 Skill」页重新凝练后再打包`
      )
    }
  }

  try {
    await mkdir(dirname(targetPath), { recursive: true })
    await writeFile(targetPath, text, 'utf-8')
  } catch (err) {
    throw new Error(`保存失败：${describeFsError(err)}`)
  }

  if (doc.sender) await rememberPackSender(paths, doc.sender)

  return {
    path: targetPath,
    dir: dirname(targetPath),
    fileName: basename(targetPath),
    entries: entries.length,
    skills: skills.length,
    strippedNotes,
    warnings
  }
}

export function exportPack(
  rootDir: string,
  options: PackExportOptions
): Promise<PackExportResult> {
  return serialize(() => exportPackUnlocked(rootDir, options))
}

interface PackVerdict {
  status: Exclude<PackItemStatus, 'invalid'>
  reason?: string
}

/**
 * `same`: an identical copy is already here (under the same id or another one);
 * `conflict`: something with the same id or the same topic + title is here with other content.
 */
function classifyPackEntry(entry: PackEntry, locals: VaultEntry[]): PackVerdict {
  if (locals.some((local) => sameEntryContent(entry, local))) {
    return { status: 'same', reason: '本地已有相同内容' }
  }
  if (locals.some((local) => local.id === entry.id)) {
    return { status: 'conflict', reason: '本地已有同编号的另一条经验' }
  }
  if (locals.some((local) => local.topic === entry.topic && local.title === entry.title)) {
    return { status: 'conflict', reason: '本地已有同专题的同名经验' }
  }
  return { status: 'new' }
}

async function classifyPackSkill(
  skill: PackSkill,
  skillsDir: string,
  sources: Map<string, SourceSkill>
): Promise<PackVerdict> {
  const source = sources.get(skill.slug)
  if (!source) {
    if (await isDirectory(join(skillsDir, skill.slug))) {
      return { status: 'conflict', reason: '本地已有同名文件夹（不是技能），不会往里写' }
    }
    return { status: 'new' }
  }
  const texts = await readSkillTexts(source)
  if (sameSkillFiles(skill.files, texts.files)) {
    return { status: 'same', reason: '本地已有相同的 Skill' }
  }
  return { status: 'conflict', reason: '本地已有同名的其他 Skill' }
}

function countStatus<T extends { status: PackItemStatus }>(
  items: T[],
  status: PackItemStatus
): number {
  return items.filter((item) => item.status === status).length
}

/** Look at a pack without changing anything: what is new, what is already here, what collides. */
async function previewPackUnlocked(rootDir: string, filePath: unknown): Promise<PackPreview> {
  const { fileName, filePath: safePath, pack } = await readPackUnlocked(filePath)
  const paths = resolveVaultPaths(rootDir)
  const locals = await readEntriesFromDisk(paths.entriesDir)
  const sources = await loadSkillSources(paths.skillsDir)

  const entries: PackEntryPreview[] = []
  for (const item of pack.entries) {
    if (!item.ok) {
      entries.push({
        id: '',
        title: item.label,
        topic: '',
        kind: 'pitfall',
        version: '',
        updated: '',
        status: 'invalid',
        reason: item.reason,
        hadPrivateNote: false
      })
      continue
    }
    const verdict = classifyPackEntry(item.entry, locals)
    entries.push({
      id: item.entry.id,
      title: item.entry.title,
      topic: item.entry.topic,
      kind: item.entry.kind,
      version: item.entry.version,
      updated: item.entry.updated,
      status: verdict.status,
      reason: verdict.reason,
      hadPrivateNote: item.hadPrivateNote
    })
  }

  const skills: PackSkillPreview[] = []
  for (const item of pack.skills) {
    if (!item.ok) {
      skills.push({
        slug: '',
        name: item.label,
        topic: '',
        files: 0,
        status: 'invalid',
        reason: item.reason
      })
      continue
    }
    const verdict = await classifyPackSkill(item.skill, paths.skillsDir, sources)
    skills.push({
      slug: item.skill.slug,
      name: item.name,
      topic: item.topic,
      files: item.skill.files.length,
      status: verdict.status,
      reason: verdict.reason
    })
  }

  return {
    filePath: safePath,
    fileName,
    sender: pack.sender,
    message: pack.message,
    createdAt: pack.createdAt,
    entries,
    skills,
    newEntries: countStatus(entries, 'new'),
    sameEntries: countStatus(entries, 'same'),
    conflictEntries: countStatus(entries, 'conflict'),
    invalidEntries: countStatus(entries, 'invalid'),
    newSkills: countStatus(skills, 'new'),
    sameSkills: countStatus(skills, 'same'),
    conflictSkills: countStatus(skills, 'conflict'),
    invalidSkills: countStatus(skills, 'invalid'),
    strippedNotes: pack.strippedNotes
  }
}

export function previewPack(rootDir: string, filePath: unknown): Promise<PackPreview> {
  return serialize(() => previewPackUnlocked(rootDir, filePath))
}

async function isEntryIdTaken(paths: VaultPaths, id: string): Promise<boolean> {
  return (
    (await fileExists(join(paths.entriesDir, `${id}.json`))) ||
    (await fileExists(join(paths.trashDir, `${id}.json`)))
  )
}

function describeWriteError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (code === 'EEXIST') return '本地已有同编号的经验，未覆盖'
  return describeFsError(err)
}

/**
 * Merge a pack into the vault. Nothing that is already here is ever replaced or removed: a
 * colliding item is either left out (`skip`) or stored next to the local one under a new id or
 * folder name (`keep-both`).
 */
async function importPackUnlocked(
  rootDir: string,
  filePath: unknown,
  policyInput: unknown
): Promise<PackImportResult> {
  if (policyInput !== 'keep-both' && policyInput !== 'skip') {
    throw new Error('请选择重名时的处理方式')
  }
  const policy: PackConflictPolicy = policyInput
  const { fileName, pack } = await readPackUnlocked(filePath)
  const paths = resolveVaultPaths(rootDir)

  await Promise.all([
    mkdir(paths.entriesDir, { recursive: true }),
    mkdir(paths.markdownDir, { recursive: true }),
    mkdir(paths.historyDir, { recursive: true }),
    mkdir(paths.skillsDir, { recursive: true })
  ])

  const outcomes: PackImportOutcome[] = []
  const locals = await readEntriesFromDisk(paths.entriesDir)

  for (const item of pack.entries) {
    if (!item.ok) {
      outcomes.push({
        kind: 'entry',
        name: item.label,
        status: 'skipped',
        reason: `无法识别：${item.reason}`
      })
      continue
    }
    const entry = item.entry
    const verdict = classifyPackEntry(entry, locals)
    if (verdict.status === 'same') {
      outcomes.push({ kind: 'entry', name: entry.title, status: 'skipped', reason: '本地已有相同内容' })
      continue
    }
    if (verdict.status === 'conflict' && policy === 'skip') {
      outcomes.push({
        kind: 'entry',
        name: entry.title,
        status: 'skipped',
        reason: `${verdict.reason}，按「跳过」未导入`
      })
      continue
    }

    let id = entry.id
    let renamed = false
    if (await isEntryIdTaken(paths, id)) {
      id = await generateEntryId(paths)
      renamed = true
    }
    const built = buildImportedEntry(entry, id, pack.sender)
    try {
      await writeEntryFiles(paths, built, true)
      locals.push(built)
      outcomes.push({
        kind: 'entry',
        name: entry.title,
        status: 'imported',
        reason:
          verdict.status === 'conflict'
            ? '与本地重名，已另存为新的一条（本地那条没动）'
            : renamed
              ? '原编号已被占用，已换一个编号存入'
              : undefined
      })
    } catch (err) {
      outcomes.push({
        kind: 'entry',
        name: entry.title,
        status: 'failed',
        reason: describeWriteError(err)
      })
    }
  }

  const sources = await loadSkillSources(paths.skillsDir)
  const takenSlugs = new Set(await readdir(paths.skillsDir))

  for (const item of pack.skills) {
    if (!item.ok) {
      outcomes.push({
        kind: 'skill',
        name: item.label,
        status: 'skipped',
        reason: `无法识别：${item.reason}`
      })
      continue
    }
    const skill = item.skill
    const verdict = await classifyPackSkill(skill, paths.skillsDir, sources)
    if (verdict.status === 'same') {
      outcomes.push({ kind: 'skill', name: item.name, status: 'skipped', reason: '本地已有相同的 Skill' })
      continue
    }
    if (verdict.status === 'conflict' && policy === 'skip') {
      outcomes.push({
        kind: 'skill',
        name: item.name,
        status: 'skipped',
        reason: `${verdict.reason}，按「跳过」未导入`
      })
      continue
    }

    const slug = nextFreeSlug(skill.slug, takenSlugs)
    const storedAs = slug === skill.slug ? undefined : slug
    // A kept duplicate declares its new folder name, so two skills never share one name.
    const files = storedAs ? withSkillName(skill.files, storedAs) : skill.files
    try {
      await mkdir(join(paths.skillsDir, slug))
      for (const file of files) {
        const target = join(paths.skillsDir, slug, ...file.path.split('/'))
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, file.text, { encoding: 'utf-8', flag: 'wx' })
      }
      takenSlugs.add(slug)
      outcomes.push({
        kind: 'skill',
        name: item.name,
        status: 'imported',
        storedAs,
        reason: storedAs ? `与本地重名，已另存为 ${storedAs}（本地那个没动）` : undefined
      })
    } catch (err) {
      outcomes.push({ kind: 'skill', name: item.name, status: 'failed', reason: describeFsError(err) })
    }
  }

  const count = (
    kind: PackImportOutcome['kind'],
    status: PackImportOutcome['status']
  ): number => outcomes.filter((outcome) => outcome.kind === kind && outcome.status === status).length

  return {
    fileName,
    policy,
    outcomes,
    importedEntries: count('entry', 'imported'),
    importedSkills: count('skill', 'imported'),
    skipped: count('entry', 'skipped') + count('skill', 'skipped'),
    failed: count('entry', 'failed') + count('skill', 'failed')
  }
}

export function importPack(
  rootDir: string,
  filePath: unknown,
  policy: unknown
): Promise<PackImportResult> {
  return serialize(() => importPackUnlocked(rootDir, filePath, policy))
}

/* ── 整库备份与恢复、设置 ──────────────────────────────────────────────────── */

/** Default file name offered by the save dialog when backing up. */
export function suggestBackupFileName(now: Date = new Date()): string {
  const two = (value: number): string => String(value).padStart(2, '0')
  const stamp = [
    now.getFullYear(),
    two(now.getMonth() + 1),
    two(now.getDate()),
    '-',
    two(now.getHours()),
    two(now.getMinutes()),
    two(now.getSeconds())
  ].join('')
  return `炼丹炉备份-${stamp}.zip`
}

/** True when `target` is a file inside the folder `root` (a backup must never live in the vault). */
function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

async function readSettingsUnlocked(rootDir: string): Promise<VaultSettings> {
  return (await readMetaOrDefault(resolveVaultPaths(rootDir))).settings
}

export function readSettings(rootDir: string): Promise<VaultSettings> {
  return serialize(() => readSettingsUnlocked(rootDir))
}

async function updateSettingsUnlocked(
  rootDir: string,
  patchInput: unknown
): Promise<VaultSnapshot> {
  if (!patchInput || typeof patchInput !== 'object' || Array.isArray(patchInput)) {
    throw new Error('设置内容无效')
  }
  const patch = patchInput as SettingsPatch
  const paths = resolveVaultPaths(rootDir)
  const meta = await readMetaOrDefault(paths)

  if (patch.backupReminderInterval !== undefined) {
    const value = patch.backupReminderInterval
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1000) {
      throw new Error('备份提醒间隔请填 0 到 1000 之间的整数')
    }
    meta.settings.backupReminderInterval = value
  }
  if (patch.mirrorPrefix !== undefined) {
    const mirror = normalizeMirror(patch.mirrorPrefix)
    if (!mirror.ok) throw new Error(mirror.reason)
    meta.settings.mirrorPrefix =
      typeof patch.mirrorPrefix === 'string' ? patch.mirrorPrefix.trim() : ''
  }
  if (patch.updateRepo !== undefined) {
    const raw = typeof patch.updateRepo === 'string' ? patch.updateRepo.trim() : ''
    if (raw) {
      const repo = parseRepo(raw)
      if (!repo.ok) throw new Error(repo.reason)
      meta.settings.updateRepo = `${repo.owner}/${repo.repo}`
    } else {
      meta.settings.updateRepo = ''
    }
  }
  if (patch.entriesAtLastBackup !== undefined) {
    const value = patch.entriesAtLastBackup
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error('备份提醒的起点无效')
    }
    meta.settings.entriesAtLastBackup = value
  }

  meta.updatedAt = new Date().toISOString()
  await writeJsonUtf8(paths.metaFile, meta)
  return ensureVaultUnlocked(rootDir)
}

export function updateSettings(rootDir: string, patch: unknown): Promise<VaultSnapshot> {
  return serialize(() => updateSettingsUnlocked(rootDir, patch))
}

interface VaultFile {
  rel: string
  path: string
}

/** List every plain file of the vault; links and unreadable names are left out and reported. */
async function walkVaultFiles(
  dir: string,
  prefix: string,
  out: VaultFile[],
  skipped: string[]
): Promise<void> {
  let dirents: Dirent[] = []
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch {
    skipped.push(prefix || '.')
    return
  }
  for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${dirent.name}` : dirent.name
    if (dirent.isSymbolicLink() || (!dirent.isDirectory() && !dirent.isFile())) {
      skipped.push(rel)
      continue
    }
    if (dirent.isDirectory()) {
      await walkVaultFiles(join(dir, dirent.name), rel, out, skipped)
      continue
    }
    if (!isSafeArchivePath(rel)) {
      skipped.push(rel)
      continue
    }
    out.push({ rel, path: join(dir, dirent.name) })
  }
}

async function createBackupUnlocked(
  rootDir: string,
  targetPathInput: unknown
): Promise<BackupResult> {
  if (typeof targetPathInput !== 'string' || !isAbsolute(targetPathInput)) {
    throw new Error('请选择有效的保存位置')
  }
  const targetPath = /\.zip$/i.test(targetPathInput) ? targetPathInput : `${targetPathInput}.zip`
  const paths = resolveVaultPaths(rootDir)
  if (isInside(paths.root, targetPath)) {
    throw new Error('备份不能存进经验库文件夹里，请换一个位置')
  }

  const found: VaultFile[] = []
  const skipped: string[] = []
  await walkVaultFiles(paths.root, '', found, skipped)

  const sources: ZipSourceFile[] = []
  for (const file of found) {
    try {
      const [data, info] = await Promise.all([readFile(file.path), stat(file.path)])
      sources.push({ name: file.rel, data, mtime: info.mtime })
    } catch {
      skipped.push(file.rel)
    }
  }

  const zip = await createZip(sources)
  try {
    await mkdir(dirname(targetPath), { recursive: true })
    await writeFile(targetPath, zip)
  } catch (err) {
    throw new Error(`保存失败：${describeFsError(err)}`)
  }

  // A finished backup is where the reminder counts from.
  const meta = await readMetaOrDefault(paths)
  const entryCount = (await readEntriesFromDisk(paths.entriesDir)).length
  meta.settings.entriesAtLastBackup = entryCount
  meta.updatedAt = new Date().toISOString()
  await writeJsonUtf8(paths.metaFile, meta)

  return {
    path: targetPath,
    dir: dirname(targetPath),
    fileName: basename(targetPath),
    bytes: zip.length,
    entries: entryCount,
    skills: await countSkills(paths.skillsDir),
    files: sources.length,
    createdAt: meta.updatedAt,
    skipped
  }
}

export function createBackup(rootDir: string, targetPath: unknown): Promise<BackupResult> {
  return serialize(() => createBackupUnlocked(rootDir, targetPath))
}

interface LoadedBackup {
  filePath: string
  fileName: string
  bytes: number
  /** Files with the vault root already stripped, so `entries/lib-1.json` is always at the top. */
  files: ZipEntry[]
}

function findBackupRoot(files: ZipEntry[]): string | null {
  if (files.some((file) => file.name === 'vault.json')) return ''
  const tops = new Set(files.map((file) => file.name.split('/')[0]))
  if (tops.size !== 1) return null
  const top = [...tops][0]
  return files.some((file) => file.name === `${top}/vault.json`) ? `${top}/` : null
}

async function loadBackup(filePathInput: unknown): Promise<LoadedBackup> {
  if (typeof filePathInput !== 'string' || !isAbsolute(filePathInput)) {
    throw new Error('请选择有效的备份文件')
  }
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(filePathInput)
  } catch {
    throw new Error('找不到这个备份文件')
  }
  if (!info.isFile()) throw new Error('这不是一个文件')
  if (info.size > ZIP_MAX_ARCHIVE_BYTES) throw new Error('备份文件超过 1 GB，无法读取')

  let buffer: Buffer
  try {
    buffer = await readFile(filePathInput)
  } catch {
    throw new Error('备份文件读取失败')
  }
  let files: ZipEntry[]
  try {
    files = readZip(buffer)
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : '备份文件读不懂')
  }
  const root = findBackupRoot(files)
  if (root === null) throw new Error('这不是炼丹炉的备份文件（里面没有 vault.json）')
  return {
    filePath: filePathInput,
    fileName: basename(filePathInput),
    bytes: buffer.length,
    files: root ? files.map((file) => ({ ...file, name: file.name.slice(root.length) })) : files
  }
}

interface BackupCounts {
  entries: number
  skills: number
  inbox: number
  queue: number
  trash: number
  updatedAt: string
}

function countBackup(files: ZipEntry[]): BackupCounts {
  const counts: BackupCounts = {
    entries: 0,
    skills: 0,
    inbox: 0,
    queue: 0,
    trash: 0,
    updatedAt: ''
  }
  for (const file of files) {
    const parts = file.name.split('/')
    if (file.name === 'vault.json') {
      try {
        const meta = JSON.parse(file.data.toString('utf-8')) as { updatedAt?: unknown }
        if (typeof meta.updatedAt === 'string') counts.updatedAt = meta.updatedAt
      } catch {
        // A vault.json that cannot be read is replaced by a fresh one on the next start.
      }
    } else if (parts.length === 2 && parts[0] === 'entries' && parts[1].endsWith('.json')) {
      try {
        if (isValidEntry(JSON.parse(file.data.toString('utf-8')))) counts.entries += 1
      } catch {
        // Not an entry file.
      }
    } else if (
      parts.length === 3 &&
      parts[0] === 'skills' &&
      parts[2] === 'SKILL.md' &&
      isSafeSkillSlug(parts[1])
    ) {
      counts.skills += 1
    } else if (parts.length === 2 && parts[0] === 'inbox' && isDraftFileName(parts[1])) {
      counts.inbox += 1
    } else if (parts.length === 2 && parts[0] === 'queue' && isSafeQueueFileName(parts[1])) {
      counts.queue += 1
    } else if (parts.length === 2 && parts[0] === 'trash' && parts[1].endsWith('.json')) {
      counts.trash += 1
    }
  }
  return counts
}

async function inspectBackupUnlocked(rootDir: string, filePath: unknown): Promise<BackupPreview> {
  const backup = await loadBackup(filePath)
  const counts = countBackup(backup.files)
  const paths = resolveVaultPaths(rootDir)
  const [entries, skills, inbox, queue, info] = await Promise.all([
    readEntriesFromDisk(paths.entriesDir),
    countSkills(paths.skillsDir),
    countInboxItems(paths.inboxDir),
    readQueueItemsUnlocked(paths),
    stat(backup.filePath)
  ])
  return {
    filePath: backup.filePath,
    fileName: backup.fileName,
    bytes: backup.bytes,
    createdAt: counts.updatedAt || info.mtime.toISOString(),
    entries: counts.entries,
    skills: counts.skills,
    inbox: counts.inbox,
    queue: counts.queue,
    trash: counts.trash,
    files: backup.files.length,
    currentEntries: entries.length,
    currentSkills: skills,
    currentInbox: inbox,
    currentQueue: queue.length
  }
}

export function inspectBackup(rootDir: string, filePath: unknown): Promise<BackupPreview> {
  return serialize(() => inspectBackupUnlocked(rootDir, filePath))
}

/** Move everything in the vault aside first, so a locked file stops the restore before anything is gone. */
async function clearVaultContents(root: string): Promise<void> {
  const names = await readdir(root)
  const tag = `.restore-old-${Date.now()}`
  const parked: string[] = []
  try {
    for (let index = 0; index < names.length; index += 1) {
      await rename(join(root, names[index]), join(root, `${tag}-${index}`))
      parked.push(names[index])
    }
  } catch {
    for (let index = parked.length - 1; index >= 0; index -= 1) {
      await rename(join(root, `${tag}-${index}`), join(root, parked[index])).catch(() => {})
    }
    throw new Error('经验库里有文件正被占用，恢复已取消；请先关掉占用它的程序再试')
  }
  for (let index = 0; index < parked.length; index += 1) {
    await rm(join(root, `${tag}-${index}`), { recursive: true, force: true })
  }
}

async function restoreBackupUnlocked(
  rootDir: string,
  filePath: unknown
): Promise<BackupRestoreResult> {
  const backup = await loadBackup(filePath)
  const counts = countBackup(backup.files)
  const paths = resolveVaultPaths(rootDir)
  if (isInside(paths.root, backup.filePath)) {
    throw new Error('备份文件放在经验库文件夹里了，请先把它挪到别处再恢复')
  }

  // Nothing is replaced before the vault as it is now has been backed up successfully.
  const stamp = basename(suggestBackupFileName(new Date()), '.zip').replace('炼丹炉备份-', '')
  const safetyPath = join(dirname(backup.filePath), `炼丹炉恢复前自动备份-${stamp}.zip`)
  await createBackupUnlocked(rootDir, safetyPath)

  await clearVaultContents(paths.root)
  for (const file of backup.files) {
    const target = join(paths.root, ...file.name.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, file.data)
  }

  // The restored vault starts counting the reminder again from what it now holds.
  const metaPath = join(paths.root, 'vault.json')
  try {
    const meta = JSON.parse(await readFile(metaPath, 'utf-8')) as Record<string, unknown>
    const settings = (
      meta.settings && typeof meta.settings === 'object' ? meta.settings : {}
    ) as Record<string, unknown>
    settings.entriesAtLastBackup = counts.entries
    meta.settings = settings
    await writeJsonUtf8(metaPath, meta)
  } catch {
    // Without a readable vault.json the next start simply writes a fresh one.
  }

  return {
    safetyPath,
    entries: counts.entries,
    skills: counts.skills,
    files: backup.files.length,
    bytes: backup.bytes
  }
}

export function restoreBackup(rootDir: string, filePath: unknown): Promise<BackupRestoreResult> {
  return serialize(() => restoreBackupUnlocked(rootDir, filePath))
}
