import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AgentId,
  EntryDraft,
  EntryPatch,
  GenerateRequest,
  PackConflictPolicy,
  PackExportRequest,
  SaveFileRequest,
  SettingsPatch,
  VaultSubDir
} from '../core/types'
import type { ForgeApi, PurgeCount, PurgeRequest } from './api'

/** The preload side has no DOM types, so the dropped file type is taken from Electron itself. */
type DroppedFile = Parameters<typeof webUtils.getPathForFile>[0]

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
  openDirectory: (targetPath: string) => ipcRenderer.invoke('app:openDirectory', targetPath),
  getInboxState: () => ipcRenderer.invoke('inbox:state'),
  acceptInboxDraft: (fileName: string) => ipcRenderer.invoke('inbox:accept', fileName),
  purgeInboxDraft: (fileName: string) => ipcRenderer.invoke('inbox:purge', fileName),
  addQueueFiles: (sourcePaths: string[]) => ipcRenderer.invoke('queue:add', sourcePaths),
  pickQueueFiles: () => ipcRenderer.invoke('queue:pick'),
  purgeQueueFile: (fileName: string) => ipcRenderer.invoke('queue:purge', fileName),
  getEntryVersion: (entryId: string, ver: string) =>
    ipcRenderer.invoke('vault:readVersion', entryId, ver),
  rollbackEntry: (entryId: string, ver: string) =>
    ipcRenderer.invoke('vault:rollback', entryId, ver),
  getSkillsState: () => ipcRenderer.invoke('skills:state'),
  getSkill: (slug: string) => ipcRenderer.invoke('skills:read', slug),
  condenseTopicSkill: (topic: string) => ipcRenderer.invoke('skills:condense', topic),
  deleteSkill: (slug: string) => ipcRenderer.invoke('skills:delete', slug),
  restoreCoreSkill: () => ipcRenderer.invoke('skills:restoreCore'),
  getAgentsState: () => ipcRenderer.invoke('agents:state'),
  syncAgentSkills: (id: AgentId) => ipcRenderer.invoke('agents:sync', id),
  exportAgentSkills: (id: AgentId) => ipcRenderer.invoke('agents:export', id),
  chooseAgentDir: (id: AgentId) => ipcRenderer.invoke('agents:chooseDir', id),
  resetAgentDir: (id: AgentId) => ipcRenderer.invoke('agents:resetDir', id),
  openAgentDir: (id: AgentId) => ipcRenderer.invoke('agents:openDir', id),
  exportPack: (request: PackExportRequest) => ipcRenderer.invoke('pack:export', request),
  pickPackFile: () => ipcRenderer.invoke('pack:pick'),
  previewPack: (filePath: string) => ipcRenderer.invoke('pack:preview', filePath),
  importPack: (filePath: string, policy: PackConflictPolicy) =>
    ipcRenderer.invoke('pack:import', filePath, policy),
  updateSettings: (patch: SettingsPatch) => ipcRenderer.invoke('settings:update', patch),
  createBackup: () => ipcRenderer.invoke('backup:create'),
  pickBackupFile: () => ipcRenderer.invoke('backup:pick'),
  inspectBackup: (filePath: string) => ipcRenderer.invoke('backup:inspect', filePath),
  restoreBackup: (filePath: string) => ipcRenderer.invoke('backup:restore', filePath),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  openUpdateUrl: (url: string) => ipcRenderer.invoke('update:open', url),
  getDroppedPaths: (files: DroppedFile[]) =>
    files
      .map((file) => {
        try {
          return webUtils.getPathForFile(file)
        } catch {
          return ''
        }
      })
      .filter((path) => path.length > 0),
  onVaultChanged: (listener: () => void) => {
    const handler = (): void => listener()
    ipcRenderer.on('vault:changed', handler)
    return () => ipcRenderer.removeListener('vault:changed', handler)
  },
  purgeFilesNow: (request: PurgeRequest): PurgeCount =>
    ipcRenderer.sendSync('vault:purgeSync', request) as PurgeCount
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('forgeApi', forgeApi)
} else {
  // Fallback only when contextIsolation is unavailable in non-standard runners.
  ;(window as unknown as { forgeApi: ForgeApi }).forgeApi = forgeApi
}
