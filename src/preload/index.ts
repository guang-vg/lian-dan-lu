import { contextBridge, ipcRenderer } from 'electron'
import type {
  EntryDraft,
  EntryPatch,
  GenerateRequest,
  SaveFileRequest,
  VaultSubDir
} from '../core/types'
import type { ForgeApi } from './api'

const forgeApi: ForgeApi = {
  getVaultSnapshot: () => ipcRenderer.invoke('vault:snapshot'),
  openVaultDirectory: (subDir?: VaultSubDir) => ipcRenderer.invoke('vault:openDir', subDir),
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  createEntry: (draft: EntryDraft) => ipcRenderer.invoke('vault:createEntry', draft),
  updateEntry: (id: string, patch: EntryPatch) => ipcRenderer.invoke('vault:updateEntry', id, patch),
  deleteEntry: (id: string) => ipcRenderer.invoke('vault:deleteEntry', id),
  restoreEntry: (id: string) => ipcRenderer.invoke('vault:restoreEntry', id),
  generateTemplate: (request: GenerateRequest) => ipcRenderer.invoke('template:generate', request),
  saveTemplateFile: (request: SaveFileRequest) => ipcRenderer.invoke('template:saveFile', request),
  recordTemplateReuse: (entryId: string) => ipcRenderer.invoke('template:recordReuse', entryId),
  openDirectory: (targetPath: string) => ipcRenderer.invoke('app:openDirectory', targetPath)
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('forgeApi', forgeApi)
} else {
  // Fallback only when contextIsolation is unavailable in non-standard runners.
  ;(window as unknown as { forgeApi: ForgeApi }).forgeApi = forgeApi
}
