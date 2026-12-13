import { randomBytes } from 'crypto'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'fs/promises'
import { basename, isAbsolute, join } from 'path'
import {
  applyEntryPatch,
  buildEntryFromDraft,
  isSafeEntryId,
  validateEntryDraft
} from './entryEdit'
import { entryToMarkdown } from './format'
import { describeFsError, generateTemplateFiles, writeSingleFile } from './generate'
import { createStarterEntries } from './seed'
import { collectUnfilledVars, renderTemplateText, validateTemplateVars } from './template'
import type {
  GenerateResult,
  RestoreResult,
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
    mirrorPrefix: ''
  }
})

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
    skillsDir: join(rootDir, 'skills')
  }
}

/** Map a whitelisted directory alias to its concrete path inside the vault. */
export function getVaultSubDirPath(paths: VaultPaths, subDir: VaultSubDir = 'root'): string {
  switch (subDir) {
    case 'inbox':
      return paths.inboxDir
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
            : base.settings.mirrorPrefix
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
  return names.filter((n) => n.endsWith('.json') || n.endsWith('.md')).length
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
