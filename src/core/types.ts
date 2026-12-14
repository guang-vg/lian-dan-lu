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
  /** Skill directory the user picked for an Agent instead of its default one. */
  agentDirs: Partial<Record<AgentId, string>>
  /** Name written into packs as the sender; remembered so it is typed only once. */
  packSender: string
  /** `用户名/仓库名` of the GitHub repository releases are published to; empty until set. */
  updateRepo: string
  /** Entry count the backup reminder counts from. */
  entriesAtLastBackup: number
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
  /** Older copies of skills that were refreshed inside an Agent's skill directory. */
  syncBackupDir: string
}

export interface VaultSnapshot {
  paths: VaultPaths
  meta: VaultMeta
  entries: VaultEntry[]
  trash: TrashRecord[]
  inboxCount: number
  skillCount: number
}

export type VaultSubDir = 'root' | 'inbox' | 'queue' | 'skills' | 'markdown' | 'trash'

/** Who delivered an inbox draft and where it came from; all fields are optional free text. */
export interface InboxDraftMeta {
  agent: string
  source: string
  createdAt: string
}

export type InboxFormat = 'json' | 'markdown' | 'text'

/** One file found in the local inbox folder, already parsed when it is a readable draft. */
export interface InboxItem {
  fileName: string
  format: InboxFormat
  receivedAt: string
  size: number
  ok: boolean
  reason?: string
  draft?: EntryDraft
  vars?: TemplateVar[]
  files?: TemplateFile[]
  meta?: InboxDraftMeta
}

/** One document copied into the local queue folder, waiting to be digested by an Agent. */
export interface QueueItem {
  fileName: string
  size: number
  addedAt: string
}

export interface InboxState {
  inbox: InboxItem[]
  queue: QueueItem[]
}

/** What happened to one file that was dropped into the queue. */
export interface QueueAddOutcome {
  name: string
  status: 'added' | 'skipped' | 'failed'
  reason?: string
}

export type DiffRowType = 'same' | 'add' | 'del' | 'gap'

export interface DiffRow {
  type: DiffRowType
  text: string
}

export interface DiffSection {
  label: string
  rows: DiffRow[]
  added: number
  removed: number
}

/** Difference between the current entry and one of its versions, grouped by changed part. */
export interface EntryDiff {
  sections: DiffSection[]
  added: number
  removed: number
}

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

/** One `SKILL.md` found in the local skills folder, already parsed when it is readable. */
export interface SkillSummary {
  slug: string
  name: string
  description: string
  builtin: boolean
  /** Topic a condensed skill was built from; empty for the built-in or a hand-written skill. */
  topic: string
  entryCount: number
  updatedAt: string
  size: number
  ok: boolean
  reason?: string
}

export interface SkillDetail extends SkillSummary {
  path: string
  content: string
}

/** How close one topic is to being condensed into its own skill. */
export interface TopicReadiness {
  topic: string
  total: number
  /** Entries that are not marked outdated; only these go into a skill. */
  valid: number
  outdated: number
  hits: number
  ready: boolean
  /** How many more valid entries the topic needs before it can be condensed. */
  missing: number
  slug: string
  condensed: boolean
}

export interface SkillsState {
  skills: SkillSummary[]
  topics: TopicReadiness[]
  minEntries: number
}

/* ── 多 Agent 一键同步 ──────────────────────────────────────────────────── */

export type AgentId = 'dsh' | 'workbuddy' | 'shared'

/** `ready`: the skill directory is there; `installed`: the tool is there, its skill directory is not; `missing`: neither. */
export type AgentConnection = 'ready' | 'installed' | 'missing'

export type SyncMode = 'sync' | 'export'

/** What happened to one file of one skill while syncing or exporting. */
export interface SyncFileOutcome {
  /** Folder name of the skill. */
  skill: string
  /** Path inside the skill folder, for example `SKILL.md`. */
  file: string
  status: 'created' | 'updated' | 'unchanged' | 'skipped' | 'failed'
  reason?: string
  path: string
  /** Where the previous version was parked before the file was refreshed. */
  backupPath?: string
}

export interface SyncResult {
  mode: SyncMode
  /** Directory the skills were written into (the new package folder for an export). */
  targetDir: string
  outcomes: SyncFileOutcome[]
  created: number
  updated: number
  unchanged: number
  skipped: number
  failed: number
  /** How many skills of the vault this run looked at. */
  skills: number
  /** Plain-language next steps for the user. */
  guide: string[]
}

export interface AgentStatus {
  id: AgentId
  name: string
  blurb: string
  /** Directory a sync writes into. */
  dir: string
  defaultDir: string
  /** True when the user picked another directory than the default one. */
  custom: boolean
  connection: AgentConnection
  /** Skills in the vault. */
  total: number
  /** Skills that are already identical in the target directory. */
  inPlace: number
  /** Skills a sync would add or refresh. */
  outdated: number
  /** Skills that exist in the target with different content and are never overwritten. */
  blocked: number
}

export interface AgentsState {
  agents: AgentStatus[]
  skillCount: number
}

/* ── 整库备份恢复、设置与检查更新 ─────────────────────────────────────────── */

/** Settings the user can change from the settings dialog. */
export interface SettingsPatch {
  /** Remind after this many new entries since the last backup; `0` turns the reminder off. */
  backupReminderInterval?: number
  /** Optional domestic mirror; GitHub download addresses are appended to it. */
  mirrorPrefix?: string
  /** `用户名/仓库名` or any GitHub address of the repository releases are published to. */
  updateRepo?: string
  /** Entry count the reminder counts from; set after a backup or after the user was reminded. */
  entriesAtLastBackup?: number
}

export interface BackupResult {
  path: string
  dir: string
  fileName: string
  bytes: number
  entries: number
  skills: number
  files: number
  createdAt: string
  /** Files that could not be read or are not plain files; they are not in the backup. */
  skipped: string[]
}

/** What a backup holds and what the vault holds right now, shown before a restore. */
export interface BackupPreview {
  filePath: string
  fileName: string
  bytes: number
  createdAt: string
  entries: number
  skills: number
  inbox: number
  queue: number
  trash: number
  files: number
  currentEntries: number
  currentSkills: number
  currentInbox: number
  currentQueue: number
}

export interface BackupRestoreResult {
  /** Where the vault as it was before the restore was parked automatically. */
  safetyPath: string
  entries: number
  skills: number
  files: number
  bytes: number
}

export interface UpdateAsset {
  name: string
  size: number
  /** Where the file is downloaded from; already routed through the mirror when one is set. */
  url: string
}

export interface UpdateRelease {
  /** Version without the leading `v`, for example `0.2.0`. */
  version: string
  tag: string
  name: string
  publishedAt: string
  /** Release page; already routed through the mirror when one is set. */
  pageUrl: string
  installer?: UpdateAsset
  portable?: UpdateAsset
}

export type UpdateCheck =
  | { status: 'available'; current: string; latest: UpdateRelease; mirrored: boolean }
  | { status: 'up-to-date'; current: string; latest: UpdateRelease; mirrored: boolean }
  | { status: 'failed'; current: string; reason: string }

/* ── 朋友「能力包」：打包与防冲撞拖入拆包 ─────────────────────────────────── */

/** What happens to an item of a pack that collides with something already in the local vault. */
export type PackConflictPolicy = 'keep-both' | 'skip'

/** One experience as it travels inside a pack: no private note, no reuse count, no version history. */
export interface PackEntry {
  id: string
  kind: EntryKind
  topic: string
  title: string
  summary: string
  body?: string
  files?: TemplateFile[]
  vars?: TemplateVar[]
  outdated: boolean
  /** Version label on the sender's machine; shown in the preview only. */
  version: string
  /** Update stamp on the sender's machine; shown in the preview only. */
  updated: string
}

export interface PackSkillFile {
  /** Path inside the skill folder, for example `SKILL.md`. */
  path: string
  text: string
}

export interface PackSkill {
  slug: string
  files: PackSkillFile[]
}

export interface PackDocument {
  format: 'liandanlu-forgepack'
  formatVersion: number
  createdAt: string
  sender: string
  message: string
  entries: PackEntry[]
  skills: PackSkill[]
}

/**
 * `new`: nothing like it is here yet; `same`: the local copy has the same content;
 * `conflict`: something with the same name is here and is never overwritten;
 * `invalid`: the item could not be read and is left out.
 */
export type PackItemStatus = 'new' | 'same' | 'conflict' | 'invalid'

export interface PackEntryPreview {
  id: string
  title: string
  topic: string
  kind: EntryKind
  version: string
  updated: string
  status: PackItemStatus
  reason?: string
  /** True when the pack carried a private note for this entry; it was dropped while reading. */
  hadPrivateNote: boolean
}

export interface PackSkillPreview {
  slug: string
  name: string
  topic: string
  files: number
  status: PackItemStatus
  reason?: string
}

export interface PackPreview {
  filePath: string
  fileName: string
  sender: string
  message: string
  createdAt: string
  entries: PackEntryPreview[]
  skills: PackSkillPreview[]
  newEntries: number
  sameEntries: number
  conflictEntries: number
  invalidEntries: number
  newSkills: number
  sameSkills: number
  conflictSkills: number
  invalidSkills: number
  /** Private notes found inside the pack and dropped while reading it. */
  strippedNotes: number
}

export interface PackImportOutcome {
  kind: 'entry' | 'skill'
  name: string
  status: 'imported' | 'skipped' | 'failed'
  reason?: string
  /** Folder name a kept duplicate was stored under; only set when it differs from the original. */
  storedAs?: string
}

export interface PackImportResult {
  fileName: string
  policy: PackConflictPolicy
  outcomes: PackImportOutcome[]
  importedEntries: number
  importedSkills: number
  skipped: number
  failed: number
}

export interface PackExportRequest {
  entryIds: string[]
  skillSlugs: string[]
  sender: string
  message: string
}

export interface PackExportResult {
  path: string
  dir: string
  fileName: string
  entries: number
  skills: number
  /** Private notes that were left out of the pack. */
  strippedNotes: number
  /** Plain-language things the user should know about the pack. */
  warnings: string[]
}
