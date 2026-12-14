import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { rmdirSync, unlinkSync, watch } from 'fs'
import { readFile, stat } from 'fs/promises'
import { dirname, isAbsolute, join } from 'path'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { isSafeEntryId } from '../core/entryEdit'
import { isSafeVersionLabel } from '../core/history'
import { isDraftFileName } from '../core/inbox'
import { isSafeQueueFileName } from '../core/queue'
import { isAgentId } from '../core/agents'
import { PACK_FILE_EXTENSION, isPackFileName, suggestPackFileName } from '../core/pack'
import { checkForUpdate, isAllowedUpdateUrl } from '../core/update'
import { CORE_SKILL_SLUG, isSafeSkillSlug } from '../core/skills'
import { suggestSaveFileName } from '../core/template'
import {
  acceptInboxDraft,
  addQueueFiles,
  condenseTopicSkill,
  createBackup,
  createEntry,
  deleteSkill,
  ensureVaultInitialized,
  exportAgentSkills,
  exportPack,
  generateEntryFiles,
  getVaultSubDirPath,
  importPack,
  moveEntryToTrash,
  previewPack,
  purgeInboxDraft,
  purgeQueueFile,
  readAgentsState,
  readEntry,
  readEntryVersion,
  inspectBackup,
  readInboxState,
  readSettings,
  readSkill,
  readSkillsState,
  recordEntryReuse,
  resetAgentDir,
  resolveVaultPaths,
  restoreBackup,
  restoreCoreSkill,
  restoreEntryFromTrash,
  rollbackEntryVersion,
  saveEntryFile,
  setAgentDir,
  suggestBackupFileName,
  syncAgentSkills,
  updateEntry,
  updateSettings
} from '../core/vault'
import type { AgentEnv } from '../core/vault'
import type { AgentId, VaultSubDir } from '../core/types'
import icon from '../../resources/icon.png?asset'

const ALLOWED_SUBDIRS = new Set<VaultSubDir>([
  'root',
  'inbox',
  'queue',
  'skills',
  'markdown',
  'trash'
])

/** Test-only seam: when set, the native pickers are answered with paths inside this directory. */
const E2E_OUTPUT_DIR = process.env['LIANDANLU_E2E_OUTPUT_DIR']?.trim() || ''
/** Test-only seam: when set, the queue file picker is answered with these paths (separated by `;`). */
const E2E_QUEUE_FILES = (process.env['LIANDANLU_E2E_QUEUE_FILES']?.trim() || '')
  .split(';')
  .map((item) => item.trim())
  .filter(Boolean)
/**
 * Test-only seams for Agent sync, so an automated run never touches the real Agent folders:
 * the home directory Agent folders are resolved from, and the answers of the two directory pickers.
 */
const E2E_AGENT_HOME = process.env['LIANDANLU_E2E_AGENT_HOME']?.trim() || ''
const E2E_AGENT_PICK_DIR = process.env['LIANDANLU_E2E_AGENT_PICK_DIR']?.trim() || ''
const E2E_AGENT_EXPORT_DIR = process.env['LIANDANLU_E2E_AGENT_EXPORT_DIR']?.trim() || ''
/**
 * Test-only seams for packs: where the save dialog "saves" the pack, and which file the
 * "choose a pack" dialog "returns", so an automated run never depends on native dialogs.
 */
const E2E_PACK_SAVE_PATH = process.env['LIANDANLU_E2E_PACK_SAVE_PATH']?.trim() || ''
const E2E_PACK_OPEN_FILE = process.env['LIANDANLU_E2E_PACK_OPEN_FILE']?.trim() || ''
/**
 * Test-only seams for backups and the update check: where the backup save dialog "saves", which
 * file the restore dialog "returns", and a JSON file `{ "status": 200, "body": {...} }` that
 * stands in for GitHub's answer, so an automated run never depends on dialogs or the network.
 */
const E2E_BACKUP_SAVE_PATH = process.env['LIANDANLU_E2E_BACKUP_SAVE_PATH']?.trim() || ''
const E2E_BACKUP_OPEN_FILE = process.env['LIANDANLU_E2E_BACKUP_OPEN_FILE']?.trim() || ''
const E2E_UPDATE_FIXTURE = process.env['LIANDANLU_E2E_UPDATE_FIXTURE']?.trim() || ''
const E2E_UPDATE_OFFLINE = process.env['LIANDANLU_E2E_UPDATE_OFFLINE']?.trim() === '1'
let lastOutputDir = ''

function requireAgentId(id: unknown): AgentId {
  if (!isAgentId(id)) throw new Error('未知的 Agent')
  return id
}

/** Where the default Agent skill directories are resolved from on this machine. */
function agentEnv(): AgentEnv {
  return { home: E2E_AGENT_HOME || app.getPath('home'), env: process.env }
}

function requireEntryId(id: unknown): string {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  return id
}

function requireVersionLabel(ver: unknown): string {
  if (!isSafeVersionLabel(ver)) throw new Error('版本号无效')
  return ver
}

function requireRequestObject(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('请求内容无效')
  }
  return payload as Record<string, unknown>
}

function readOptionalFileIndex(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (!Number.isInteger(value) || Number(value) < 0) throw new Error('要保存的文件不存在')
  return Number(value)
}

function rememberOutputDir(dir: string): void {
  if (dir) lastOutputDir = dir
}

function defaultOutputDir(): string {
  return lastOutputDir || app.getPath('documents')
}

async function pickDirectory(parent: BrowserWindow | null, title: string): Promise<string | null> {
  if (E2E_OUTPUT_DIR) return E2E_OUTPUT_DIR
  const options: OpenDialogOptions = {
    title,
    buttonLabel: '生成到这里',
    defaultPath: defaultOutputDir(),
    properties: ['openDirectory', 'createDirectory']
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

async function pickSavePath(
  parent: BrowserWindow | null,
  defaultName: string
): Promise<string | null> {
  if (E2E_OUTPUT_DIR) return join(E2E_OUTPUT_DIR, defaultName)
  const options: SaveDialogOptions = {
    title: '保存文件',
    buttonLabel: '保存',
    defaultPath: join(defaultOutputDir(), defaultName)
  }
  const result = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return null
  return result.filePath
}

async function pickQueueFiles(parent: BrowserWindow | null): Promise<string[] | null> {
  if (E2E_QUEUE_FILES.length > 0) return E2E_QUEUE_FILES
  const options: OpenDialogOptions = {
    title: '选择要加入待消化队列的文件',
    buttonLabel: '加入队列',
    defaultPath: defaultOutputDir(),
    properties: ['openFile', 'multiSelections']
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths
}

async function pickAgentDir(
  parent: BrowserWindow | null,
  title: string,
  buttonLabel: string,
  e2eDir: string,
  defaultPath?: string
): Promise<string | null> {
  if (e2eDir) return e2eDir
  const options: OpenDialogOptions = {
    title,
    buttonLabel,
    defaultPath: defaultPath || app.getPath('home'),
    properties: ['openDirectory', 'createDirectory']
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/** A saved pack always keeps the `.forgepack` extension, whatever the user typed in the dialog. */
function withPackExtension(filePath: string): string {
  return isPackFileName(filePath) ? filePath : `${filePath}${PACK_FILE_EXTENSION}`
}

async function pickPackSavePath(
  parent: BrowserWindow | null,
  defaultName: string
): Promise<string | null> {
  if (E2E_PACK_SAVE_PATH) return E2E_PACK_SAVE_PATH
  const options: SaveDialogOptions = {
    title: '保存能力包',
    buttonLabel: '保存',
    defaultPath: join(defaultOutputDir(), defaultName),
    filters: [{ name: '炼丹炉能力包', extensions: ['forgepack'] }]
  }
  const result = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return null
  return withPackExtension(result.filePath)
}

async function pickPackFile(parent: BrowserWindow | null): Promise<string | null> {
  if (E2E_PACK_OPEN_FILE) return E2E_PACK_OPEN_FILE
  const options: OpenDialogOptions = {
    title: '选择朋友发来的能力包',
    buttonLabel: '打开',
    defaultPath: defaultOutputDir(),
    properties: ['openFile'],
    filters: [{ name: '炼丹炉能力包', extensions: ['forgepack'] }]
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

async function pickBackupSavePath(
  parent: BrowserWindow | null,
  defaultName: string
): Promise<string | null> {
  if (E2E_BACKUP_SAVE_PATH) return E2E_BACKUP_SAVE_PATH
  const options: SaveDialogOptions = {
    title: '保存备份',
    buttonLabel: '保存',
    defaultPath: join(defaultOutputDir(), defaultName),
    filters: [{ name: '炼丹炉备份', extensions: ['zip'] }]
  }
  const result = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return null
  return result.filePath
}

async function pickBackupFile(parent: BrowserWindow | null): Promise<string | null> {
  if (E2E_BACKUP_OPEN_FILE) return E2E_BACKUP_OPEN_FILE
  const options: OpenDialogOptions = {
    title: '选择要恢复的备份文件',
    buttonLabel: '打开',
    defaultPath: defaultOutputDir(),
    properties: ['openFile'],
    filters: [{ name: '炼丹炉备份', extensions: ['zip'] }]
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/** Stand in for GitHub's answer during an automated run. */
async function updateFixtureFetch(): Promise<Response> {
  const raw = JSON.parse(await readFile(E2E_UPDATE_FIXTURE, 'utf-8')) as { status?: unknown; body?: unknown }
  const status = typeof raw.status === 'number' ? raw.status : 200
  const body = raw.body !== undefined ? JSON.stringify(raw.body) : JSON.stringify(raw)
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
}

/**
 * Tell the window when an Agent (or the user) changes the inbox or queue folders, so new drafts
 * appear on their own. Watching is best effort; the UI also refreshes when the view is opened.
 */
function watchOpenFolders(vaultRoot: string, getWindow: () => BrowserWindow | null): () => void {
  const paths = resolveVaultPaths(vaultRoot)
  let timer: NodeJS.Timeout | null = null
  const notify = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      const target = getWindow()
      if (target && !target.isDestroyed()) target.webContents.send('vault:changed')
    }, 250)
  }

  const watchers: Array<ReturnType<typeof watch>> = []
  for (const dir of [paths.inboxDir, paths.queueDir]) {
    try {
      watchers.push(watch(dir, { persistent: false }, notify))
    } catch {
      // A folder that cannot be watched simply falls back to the manual refresh.
    }
  }
  return () => {
    for (const watcher of watchers) {
      try {
        watcher.close()
      } catch {
        // Already closed.
      }
    }
  }
}

function removeNamedFiles(
  dir: string,
  names: unknown,
  isSafe: (name: unknown) => name is string
): number {
  if (!Array.isArray(names)) return 0
  let removed = 0
  for (const name of names) {
    if (!isSafe(name)) continue
    try {
      unlinkSync(join(dir, name))
      removed += 1
    } catch {
      // Already gone or temporarily locked; nothing else to do while the window is closing.
    }
  }
  return removed
}

/**
 * Finish pending discards right before the window closes, so a draft the user threw away does
 * not come back on the next launch. Runs synchronously because the page is already unloading.
 */
function purgeDiscardedNow(vaultRoot: string, payload: unknown): {
  inbox: number
  queue: number
  skills: number
} {
  const request =
    payload && typeof payload === 'object'
      ? (payload as { inbox?: unknown; queue?: unknown; skills?: unknown })
      : {}
  const paths = resolveVaultPaths(vaultRoot)
  return {
    inbox: removeNamedFiles(paths.inboxDir, request.inbox, isDraftFileName),
    queue: removeNamedFiles(paths.queueDir, request.queue, isSafeQueueFileName),
    skills: removeSkillsNow(paths.skillsDir, request.skills)
  }
}

/** Finish a pending skill deletion while the window closes; files added by hand next to SKILL.md stay. */
function removeSkillsNow(skillsDir: string, slugs: unknown): number {
  if (!Array.isArray(slugs)) return 0
  let removed = 0
  for (const slug of slugs) {
    if (!isSafeSkillSlug(slug) || slug === CORE_SKILL_SLUG) continue
    const dir = join(skillsDir, slug)
    try {
      unlinkSync(join(dir, 'SKILL.md'))
      removed += 1
    } catch {
      continue // Already gone or locked; nothing else to do while the window is closing.
    }
    try {
      rmdirSync(dir)
    } catch {
      // The folder still holds files someone added by hand; they stay.
    }
  }
  return removed
}

function resolveVaultRoot(): string {
  const custom = process.env['LIANDANLU_VAULT_DIR']?.trim()
  if (custom) return custom
  return join(app.getPath('userData'), 'CompoundVault')
}

app.setName('炼丹炉')
app.setPath('userData', join(app.getPath('appData'), '炼丹炉'))

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 920,
    minHeight: 620,
    show: false,
    title: '炼丹炉',
    backgroundColor: '#FFFFFF',
    autoHideMenuBar: true,
    icon,
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#F7F7F8',
            symbolColor: '#111214',
            height: 36
          }
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('https://')) {
      shell.openExternal(details.url).catch(() => {})
    }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.liandanlu.app')

  const vaultRoot = resolveVaultRoot()
  await ensureVaultInitialized(vaultRoot)

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  ipcMain.handle('vault:snapshot', async () => {
    return ensureVaultInitialized(vaultRoot)
  })

  ipcMain.handle('vault:openDir', async (_, subDir?: VaultSubDir) => {
    const safeSubDir: VaultSubDir = subDir && ALLOWED_SUBDIRS.has(subDir) ? subDir : 'root'
    const snapshot = await ensureVaultInitialized(vaultRoot)
    const targetPath = getVaultSubDirPath(snapshot.paths, safeSubDir)
    const errMsg = await shell.openPath(targetPath)
    return { ok: errMsg === '', path: targetPath }
  })

  ipcMain.handle('vault:createEntry', async (_, draft: unknown) => {
    const entry = await createEntry(vaultRoot, draft)
    return { entry, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('vault:updateEntry', async (_, id: unknown, patch: unknown) => {
    const { entry, changed } = await updateEntry(vaultRoot, requireEntryId(id), patch)
    return { entry, changed, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('vault:deleteEntry', async (_, id: unknown) => {
    const record = await moveEntryToTrash(vaultRoot, requireEntryId(id))
    return { record, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('vault:restoreEntry', async (_, id: unknown) => {
    const result = await restoreEntryFromTrash(vaultRoot, requireEntryId(id))
    return { result, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('template:generate', async (event, payload: unknown) => {
    const request = requireRequestObject(payload)
    const entryId = requireEntryId(request.entryId)
    const parent = BrowserWindow.fromWebContents(event.sender)
    const targetDir = await pickDirectory(parent, '选择生成目录（已有同名文件不会被覆盖）')
    if (!targetDir) return { cancelled: true }

    const { result, entry } = await generateEntryFiles(vaultRoot, entryId, request.vars, targetDir)
    rememberOutputDir(targetDir)
    return { cancelled: false, result, entry, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('template:saveFile', async (event, payload: unknown) => {
    const request = requireRequestObject(payload)
    const entryId = requireEntryId(request.entryId)
    const fileIndex = readOptionalFileIndex(request.fileIndex)
    const entry = await readEntry(vaultRoot, entryId)
    const parent = BrowserWindow.fromWebContents(event.sender)
    const targetPath = await pickSavePath(parent, suggestSaveFileName(entry, fileIndex))
    if (!targetPath) return { cancelled: true }

    const saved = await saveEntryFile(vaultRoot, entryId, {
      fileIndex,
      vars: request.vars,
      targetPath
    })
    rememberOutputDir(dirname(targetPath))
    return {
      cancelled: false,
      path: saved.path,
      dir: dirname(targetPath),
      fileName: saved.fileName,
      unfilled: saved.unfilled,
      entry: saved.entry,
      snapshot: await ensureVaultInitialized(vaultRoot)
    }
  })

  ipcMain.handle('template:recordReuse', async (_, id: unknown) => {
    const entry = await recordEntryReuse(vaultRoot, requireEntryId(id))
    return { entry, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('app:openDirectory', async (_, targetPath: unknown) => {
    if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) return { ok: false }
    try {
      if (!(await stat(targetPath)).isDirectory()) return { ok: false }
    } catch {
      return { ok: false }
    }
    const errMsg = await shell.openPath(targetPath)
    return { ok: errMsg === '' }
  })

  ipcMain.handle('app:version', () => app.getVersion())

  ipcMain.handle('inbox:state', async () => readInboxState(vaultRoot))

  ipcMain.handle('inbox:accept', async (_, fileName: unknown) => {
    const { entry, removed } = await acceptInboxDraft(vaultRoot, fileName)
    return {
      entry,
      removed,
      state: await readInboxState(vaultRoot),
      snapshot: await ensureVaultInitialized(vaultRoot)
    }
  })

  ipcMain.handle('inbox:purge', async (_, fileName: unknown) => {
    const removed = await purgeInboxDraft(vaultRoot, fileName)
    return { removed, state: await readInboxState(vaultRoot) }
  })

  ipcMain.handle('queue:add', async (_, sourcePaths: unknown) => {
    const outcomes = await addQueueFiles(vaultRoot, sourcePaths)
    return { outcomes, state: await readInboxState(vaultRoot) }
  })

  ipcMain.handle('queue:pick', async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const sourcePaths = await pickQueueFiles(parent)
    if (!sourcePaths) return { cancelled: true }
    const outcomes = await addQueueFiles(vaultRoot, sourcePaths)
    return { cancelled: false, outcomes, state: await readInboxState(vaultRoot) }
  })

  ipcMain.handle('queue:purge', async (_, fileName: unknown) => {
    const removed = await purgeQueueFile(vaultRoot, fileName)
    return { removed, state: await readInboxState(vaultRoot) }
  })

  ipcMain.handle('vault:readVersion', async (_, id: unknown, ver: unknown) => {
    const entry = await readEntryVersion(vaultRoot, requireEntryId(id), requireVersionLabel(ver))
    return entry ? { found: true, entry } : { found: false }
  })

  ipcMain.handle('vault:rollback', async (_, id: unknown, ver: unknown) => {
    const entry = await rollbackEntryVersion(
      vaultRoot,
      requireEntryId(id),
      requireVersionLabel(ver)
    )
    return { entry, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('skills:state', async () => readSkillsState(vaultRoot))

  ipcMain.handle('skills:read', async (_, slug: unknown) => readSkill(vaultRoot, slug))

  ipcMain.handle('skills:condense', async (_, topic: unknown) => {
    const { skill, created } = await condenseTopicSkill(vaultRoot, topic)
    return {
      skill,
      created,
      state: await readSkillsState(vaultRoot),
      snapshot: await ensureVaultInitialized(vaultRoot)
    }
  })

  ipcMain.handle('skills:delete', async (_, slug: unknown) => {
    const removed = await deleteSkill(vaultRoot, slug)
    return {
      removed,
      state: await readSkillsState(vaultRoot),
      snapshot: await ensureVaultInitialized(vaultRoot)
    }
  })

  ipcMain.handle('skills:restoreCore', async () => {
    const skill = await restoreCoreSkill(vaultRoot)
    return {
      skill,
      state: await readSkillsState(vaultRoot),
      snapshot: await ensureVaultInitialized(vaultRoot)
    }
  })

  ipcMain.handle('agents:state', async () => readAgentsState(vaultRoot, agentEnv()))

  ipcMain.handle('agents:sync', async (_, id: unknown) =>
    syncAgentSkills(vaultRoot, requireAgentId(id), agentEnv())
  )

  ipcMain.handle('agents:export', async (event, id: unknown) => {
    const agentId = requireAgentId(id)
    const parent = BrowserWindow.fromWebContents(event.sender)
    const targetDir = await pickAgentDir(
      parent,
      '选择导出位置（会在里面新建一个技能包文件夹）',
      '导出到这里',
      E2E_AGENT_EXPORT_DIR
    )
    if (!targetDir) return { cancelled: true }
    const { result, state } = await exportAgentSkills(vaultRoot, agentId, targetDir, agentEnv())
    return { cancelled: false, result, state }
  })

  ipcMain.handle('agents:chooseDir', async (event, id: unknown) => {
    const agentId = requireAgentId(id)
    const parent = BrowserWindow.fromWebContents(event.sender)
    const current = (await readAgentsState(vaultRoot, agentEnv())).agents.find(
      (item) => item.id === agentId
    )
    const targetDir = await pickAgentDir(
      parent,
      `选择 ${current?.name ?? '这个 Agent'} 的技能目录`,
      '使用这个目录',
      E2E_AGENT_PICK_DIR,
      current?.dir
    )
    if (!targetDir) return { cancelled: true }
    return { cancelled: false, state: await setAgentDir(vaultRoot, agentId, targetDir, agentEnv()) }
  })

  ipcMain.handle('agents:resetDir', async (_, id: unknown) => ({
    state: await resetAgentDir(vaultRoot, requireAgentId(id), agentEnv())
  }))

  // Only a directory this app itself resolved is ever opened; the page cannot pass a path.
  ipcMain.handle('agents:openDir', async (_, id: unknown) => {
    const agentId = requireAgentId(id)
    const agent = (await readAgentsState(vaultRoot, agentEnv())).agents.find(
      (item) => item.id === agentId
    )
    if (!agent || agent.connection !== 'ready') return { ok: false }
    const errMsg = await shell.openPath(agent.dir)
    return { ok: errMsg === '' }
  })

  ipcMain.on('vault:purgeSync', (event, payload: unknown) => {
    event.returnValue = purgeDiscardedNow(vaultRoot, payload)
  })

  ipcMain.handle('pack:export', async (event, payload: unknown) => {
    const request = requireRequestObject(payload)
    const parent = BrowserWindow.fromWebContents(event.sender)
    const targetPath = await pickPackSavePath(parent, suggestPackFileName(new Date()))
    if (!targetPath) return { cancelled: true }

    const result = await exportPack(vaultRoot, {
      entryIds: request.entryIds,
      skillSlugs: request.skillSlugs,
      sender: request.sender,
      message: request.message,
      targetPath
    })
    rememberOutputDir(dirname(targetPath))
    return { cancelled: false, result, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('pack:pick', async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    return { path: await pickPackFile(parent) }
  })

  ipcMain.handle('pack:preview', async (_, filePath: unknown) => previewPack(vaultRoot, filePath))

  ipcMain.handle('pack:import', async (_, filePath: unknown, policy: unknown) => {
    const result = await importPack(vaultRoot, filePath, policy)
    return {
      result,
      snapshot: await ensureVaultInitialized(vaultRoot),
      skills: await readSkillsState(vaultRoot)
    }
  })

  ipcMain.handle('settings:update', async (_, patch: unknown) => updateSettings(vaultRoot, patch))

  ipcMain.handle('backup:create', async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const targetPath = await pickBackupSavePath(parent, suggestBackupFileName(new Date()))
    if (!targetPath) return { cancelled: true }
    const result = await createBackup(vaultRoot, targetPath)
    rememberOutputDir(dirname(targetPath))
    return { cancelled: false, result, snapshot: await ensureVaultInitialized(vaultRoot) }
  })

  ipcMain.handle('backup:pick', async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    return { path: await pickBackupFile(parent) }
  })

  ipcMain.handle('backup:inspect', async (_, filePath: unknown) => inspectBackup(vaultRoot, filePath))

  ipcMain.handle('backup:restore', async (_, filePath: unknown) => {
    const result = await restoreBackup(vaultRoot, filePath)
    // The inbox and queue folders were replaced; watch the new ones.
    rewatch()
    return {
      result,
      snapshot: await ensureVaultInitialized(vaultRoot),
      skills: await readSkillsState(vaultRoot),
      state: await readInboxState(vaultRoot)
    }
  })

  ipcMain.handle('update:check', async () => {
    const { updateRepo, mirrorPrefix } = await readSettings(vaultRoot)
    const fetchImpl = E2E_UPDATE_OFFLINE
      ? ((() => Promise.reject(new Error('offline'))) as typeof fetch)
      : E2E_UPDATE_FIXTURE
        ? (updateFixtureFetch as typeof fetch)
        : undefined
    return checkForUpdate({
      repo: updateRepo,
      currentVersion: app.getVersion(),
      mirrorPrefix,
      fetchImpl
    })
  })

  ipcMain.handle('update:open', async (_, url: unknown) => {
    const { mirrorPrefix } = await readSettings(vaultRoot)
    if (!isAllowedUpdateUrl(url, mirrorPrefix)) return { ok: false }
    try {
      await shell.openExternal(String(url))
    } catch {
      return { ok: false }
    }
    return { ok: true }
  })

  let stopWatching: (() => void) | null = null
  const rewatch = (): void => {
    stopWatching?.()
    stopWatching = watchOpenFolders(vaultRoot, () => BrowserWindow.getAllWindows()[0] ?? null)
  }

  createWindow()
  rewatch()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
