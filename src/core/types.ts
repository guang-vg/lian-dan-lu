export type EntryKind = 'pitfall' | 'template' | 'doc'

export type NavView = 'library' | 'inbox' | 'skills' | 'agents'

export interface TemplateVar {
  key: string
  value: string
}

export interface TemplateFile {
  name: string
  content: string
}

export interface EntryVersionDiff {
  ver: string
  date: string
  note: string
  del: string
  add: string
}

export interface VaultEntry {
  id: string
  kind: EntryKind
  topic: string
  version: string
  hits: number
  updated: string
  outdated: boolean
  title: string
  summary: string
  privateNote: string
  history: EntryVersionDiff[]
  createdAt?: string
  vars?: TemplateVar[]
  files?: TemplateFile[]
  body?: string
}

/** Fields collected by the new-entry form. */
export interface EntryDraft {
  title: string
  kind: EntryKind
  topic: string
  summary: string
  body: string
  privateNote: string
}

/** Partial edit of an existing entry; only provided fields are changed. */
export interface EntryPatch {
  title?: string
  kind?: EntryKind
  topic?: string
  summary?: string
  body?: string
  privateNote?: string
  outdated?: boolean
  vars?: TemplateVar[]
  fileIndex?: number
  fileContent?: string
}

/** A deleted entry parked in the local trash folder, waiting for restore. */
export interface TrashRecord {
  entry: VaultEntry
  deletedAt: string
}

export type RestoreResult =
  | { ok: true; entry: VaultEntry }
  | { ok: false; reason: 'not-found' | 'conflict' }

export interface VaultSettings {
  backupReminderInterval: number
  mirrorPrefix: string
}

export interface VaultMeta {
  schemaVersion: number
  seeded: boolean
  createdAt: string
  updatedAt: string
  settings: VaultSettings
}

export interface VaultPaths {
  root: string
  metaFile: string
  entriesDir: string
  markdownDir: string
  historyDir: string
  inboxDir: string
  queueDir: string
  trashDir: string
  skillsDir: string
}

export interface VaultSnapshot {
  paths: VaultPaths
  meta: VaultMeta
  entries: VaultEntry[]
  trash: TrashRecord[]
  inboxCount: number
  skillCount: number
}

export type VaultSubDir = 'root' | 'inbox' | 'skills' | 'markdown' | 'trash'

/** What happened to one template file during generation into a user-chosen directory. */
export interface GenerateFileOutcome {
  name: string
  status: 'created' | 'skipped' | 'failed'
  reason?: string
  path?: string
}

export interface GenerateResult {
  targetDir: string
  outcomes: GenerateFileOutcome[]
  created: number
  skipped: number
  failed: number
  /** Variables left unfilled; their `{{占位符}}` is kept in the generated files. */
  unfilled: string[]
}

export interface GenerateRequest {
  entryId: string
  vars?: TemplateVar[]
}

export interface GenerateResponse {
  cancelled: boolean
  result?: GenerateResult
  entry?: VaultEntry
  snapshot?: VaultSnapshot
}

export interface SaveFileRequest {
  entryId: string
  fileIndex?: number
  vars?: TemplateVar[]
}

export interface SaveFileResponse {
  cancelled: boolean
  path?: string
  dir?: string
  fileName?: string
  unfilled?: string[]
  entry?: VaultEntry
  snapshot?: VaultSnapshot
}

export interface ReuseResponse {
  entry: VaultEntry
  snapshot: VaultSnapshot
}
