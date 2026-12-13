import { contextBridge, ipcRenderer } from 'electron'
import type { VaultSubDir } from '../core/types'
import type { ForgeApi } from './api'

const forgeApi: ForgeApi = {
  getVaultSnapshot: () => ipcRenderer.invoke('vault:snapshot'),
  openVaultDirectory: (subDir?: VaultSubDir) => ipcRenderer.invoke('vault:openDir', subDir),
  getAppVersion: () => ipcRenderer.invoke('app:version')
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('forgeApi', forgeApi)
} else {
  // Fallback only when contextIsolation is unavailable in non-standard runners.
  ;(window as unknown as { forgeApi: ForgeApi }).forgeApi = forgeApi
}
