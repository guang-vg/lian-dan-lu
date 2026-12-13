import type {
  EntryDraft,
  EntryPatch,
  GenerateRequest,
  GenerateResponse,
  RestoreResult,
  ReuseResponse,
  SaveFileRequest,
  SaveFileResponse,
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
}

declare global {
  interface Window {
    forgeApi: ForgeApi
  }
}
