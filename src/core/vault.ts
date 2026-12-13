import { mkdir, readdir, readFile, stat, writeFile } from 'fs/promises'
import { join } from 'path'
import { entryToMarkdown } from './format'
import { createStarterEntries } from './seed'
import type { VaultEntry, VaultMeta, VaultPaths, VaultSnapshot, VaultSubDir } from './types'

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

  return entries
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
export async function ensureVaultInitialized(rootDir: string): Promise<VaultSnapshot> {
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

  const [entries, inboxCount, skillCount] = await Promise.all([
    readEntriesFromDisk(paths.entriesDir),
    countInboxItems(paths.inboxDir),
    countSkills(paths.skillsDir)
  ])

  return {
    paths,
    meta,
    entries,
    inboxCount,
    skillCount
  }
}
