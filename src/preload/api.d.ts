import type {
  AgentId,
  AgentsState,
  BackupPreview,
  BackupRestoreResult,
  BackupResult,
  EntryDraft,
  EntryPatch,
  GenerateRequest,
  GenerateResponse,
  InboxState,
  PackConflictPolicy,
  PackExportRequest,
  PackExportResult,
  PackImportResult,
  PackPreview,
  QueueAddOutcome,
  RestoreResult,
  ReuseResponse,
  SaveFileRequest,
  SaveFileResponse,
  SettingsPatch,
  SkillDetail,
  SkillsState,
  SyncResult,
  UpdateCheck,
  TrashRecord,
  VaultEntry,
  VaultSnapshot,
  VaultSubDir
} from '../core/types'

export interface CreateEntryResult {
  entry: VaultEntry
  snapshot: VaultSnapshot
}

export interface UpdateEntryResult {
  entry: VaultEntry
  changed: boolean
  snapshot: VaultSnapshot
}

export interface DeleteEntryResult {
  record: TrashRecord
  snapshot: VaultSnapshot
}

export interface RestoreEntryResult {
  result: RestoreResult
  snapshot: VaultSnapshot
}

export interface AcceptInboxResult {
  entry: VaultEntry
  /** False when the draft file could not be removed and is still sitting in the inbox. */
  removed: boolean
  state: InboxState
  snapshot: VaultSnapshot
}

export interface PurgeResult {
  /** False when the file was already gone. */
  removed: boolean
  state: InboxState
}

export interface QueueAddResult {
  outcomes: QueueAddOutcome[]
  state: InboxState
}

export interface PickQueueResult {
  cancelled: boolean
  outcomes?: QueueAddOutcome[]
  state?: InboxState
}

export interface EntryVersionResult {
  found: boolean
  entry?: VaultEntry
}

export interface RollbackResult {
  entry: VaultEntry
  snapshot: VaultSnapshot
}

export interface CondenseSkillResult {
  skill: SkillDetail
  /** False when the topic already had a skill and it was refreshed instead. */
  created: boolean
  state: SkillsState
  snapshot: VaultSnapshot
}

export interface DeleteSkillResult {
  /** False when the skill was already gone. */
  removed: boolean
  state: SkillsState
  snapshot: VaultSnapshot
}

export interface RestoreCoreSkillResult {
  skill: SkillDetail
  state: SkillsState
  snapshot: VaultSnapshot
}

export interface SyncAgentResult {
  result: SyncResult
  state: AgentsState
}

export interface ExportAgentResult {
  cancelled: boolean
  result?: SyncResult
  state?: AgentsState
}

export interface ChooseAgentDirResult {
  cancelled: boolean
  state?: AgentsState
}

export interface ResetAgentDirResult {
  state: AgentsState
}

export interface ExportPackResult {
  cancelled: boolean
  result?: PackExportResult
  /** Present after a successful export; carries the remembered sender name. */
  snapshot?: VaultSnapshot
}

export interface PickPackResult {
  /** Absolute path of the chosen pack file, or null when the dialog was cancelled. */
  path: string | null
}

export interface ImportPackResult {
  result: PackImportResult
  snapshot: VaultSnapshot
  skills: SkillsState
}

export interface CreateBackupResult {
  cancelled: boolean
  result?: BackupResult
  /** Present after a successful backup; carries the new reminder baseline. */
  snapshot?: VaultSnapshot
}

export interface PickBackupResult {
  /** Absolute path of the chosen backup file, or null when the dialog was cancelled. */
  path: string | null
}

export interface RestoreBackupResult {
  result: BackupRestoreResult
  snapshot: VaultSnapshot
  skills: SkillsState
  state: InboxState
}

export interface PurgeRequest {
  inbox: string[]
  queue: string[]
  skills: string[]
}

export interface PurgeCount {
  inbox: number
  queue: number
  skills: number
}

export interface ForgeApi {
  getVaultSnapshot: () => Promise<VaultSnapshot>
  openVaultDirectory: (subDir?: VaultSubDir) => Promise<{ ok: boolean; path: string }>
  getAppVersion: () => Promise<string>
  createEntry: (draft: EntryDraft) => Promise<CreateEntryResult>
  updateEntry: (id: string, patch: EntryPatch) => Promise<UpdateEntryResult>
  deleteEntry: (id: string) => Promise<DeleteEntryResult>
  restoreEntry: (id: string) => Promise<RestoreEntryResult>
  generateTemplate: (request: GenerateRequest) => Promise<GenerateResponse>
  saveTemplateFile: (request: SaveFileRequest) => Promise<SaveFileResponse>
  recordTemplateReuse: (entryId: string) => Promise<ReuseResponse>
  openDirectory: (targetPath: string) => Promise<{ ok: boolean }>
  getInboxState: () => Promise<InboxState>
  acceptInboxDraft: (fileName: string) => Promise<AcceptInboxResult>
  purgeInboxDraft: (fileName: string) => Promise<PurgeResult>
  addQueueFiles: (sourcePaths: string[]) => Promise<QueueAddResult>
  pickQueueFiles: () => Promise<PickQueueResult>
  purgeQueueFile: (fileName: string) => Promise<PurgeResult>
  getEntryVersion: (entryId: string, ver: string) => Promise<EntryVersionResult>
  rollbackEntry: (entryId: string, ver: string) => Promise<RollbackResult>
  getSkillsState: () => Promise<SkillsState>
  getSkill: (slug: string) => Promise<SkillDetail>
  condenseTopicSkill: (topic: string) => Promise<CondenseSkillResult>
  deleteSkill: (slug: string) => Promise<DeleteSkillResult>
  restoreCoreSkill: () => Promise<RestoreCoreSkillResult>
  getAgentsState: () => Promise<AgentsState>
  syncAgentSkills: (id: AgentId) => Promise<SyncAgentResult>
  exportAgentSkills: (id: AgentId) => Promise<ExportAgentResult>
  chooseAgentDir: (id: AgentId) => Promise<ChooseAgentDirResult>
  resetAgentDir: (id: AgentId) => Promise<ResetAgentDirResult>
  openAgentDir: (id: AgentId) => Promise<{ ok: boolean }>
  /** Pack the picked entries and skills into one `.forgepack` file the user chooses where to save. */
  exportPack: (request: PackExportRequest) => Promise<ExportPackResult>
  /** Open the native picker for a `.forgepack` file a friend sent. */
  pickPackFile: () => Promise<PickPackResult>
  /** Look at a pack without changing anything. */
  previewPack: (filePath: string) => Promise<PackPreview>
  /** Merge a pack into the vault; colliding items follow the chosen policy and never overwrite. */
  importPack: (filePath: string, policy: PackConflictPolicy) => Promise<ImportPackResult>
  /** Change the backup reminder, the update source or the mirror. */
  updateSettings: (patch: SettingsPatch) => Promise<VaultSnapshot>
  /** Back up the whole vault into one `.zip` file the user chooses where to save. */
  createBackup: () => Promise<CreateBackupResult>
  /** Open the native picker for a backup file to restore. */
  pickBackupFile: () => Promise<PickBackupResult>
  /** Look at a backup without changing anything. */
  inspectBackup: (filePath: string) => Promise<BackupPreview>
  /** Replace the vault with the backup, after automatically backing up the current vault. */
  restoreBackup: (filePath: string) => Promise<RestoreBackupResult>
  /** Ask the update source for the newest release; never throws. */
  checkForUpdate: () => Promise<UpdateCheck>
  /** Open a GitHub (or mirrored) download address in the browser. */
  openUpdateUrl: (url: string) => Promise<{ ok: boolean }>
  /** Real paths of files the user dropped onto the window. */
  getDroppedPaths: (files: File[]) => string[]
  /** Subscribe to "the inbox or queue folder changed on disk"; returns an unsubscribe function. */
  onVaultChanged: (listener: () => void) => () => void
  /** Synchronously finish pending discards while the window is closing. */
  purgeFilesNow: (request: PurgeRequest) => PurgeCount
}

declare global {
  interface Window {
    forgeApi: ForgeApi
  }
}
