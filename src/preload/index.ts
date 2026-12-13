import { contextBridge, ipcRenderer } from 'electron'
import type { EntryDraft, EntryPatch, VaultSubDir } from '../core/types'
import type { ForgeApi } from './api'

const forgeApi: ForgeApi = {
  getVaultSnapshot: () => ipcRenderer.invoke('vault:snapshot'),
  openVaultDirectory: (subDir?: VaultSubDir) => ipcRenderer.invoke('vault:openDir', subDir),
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  createEntry: (draft: EntryDraft) => ipcRenderer.invoke('vault:createEntry', draft),
  updateEntry: (id: string, patch: EntryPatch) => ipcRenderer.invoke('vault:updateEntry', id, patch),
  deleteEntry: (id: string) => ipcRenderer.invoke('vault:deleteEntry', id),
  restoreEntry: (id: string) => ipcRenderer.invoke('vault:restoreEntry', id)
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('forgeApi', forgeApi)
} else {
  // Fallback only when contextIsolation is unavailable in non-standard runners.
  ;(window as unknown as { forgeApi: ForgeApi }).forgeApi = forgeApi
}
