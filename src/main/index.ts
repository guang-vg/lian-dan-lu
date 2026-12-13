import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { stat } from 'fs/promises'
import { dirname, isAbsolute, join } from 'path'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { isSafeEntryId } from '../core/entryEdit'
import { suggestSaveFileName } from '../core/template'
import {
  createEntry,
  ensureVaultInitialized,
  generateEntryFiles,
  getVaultSubDirPath,
  moveEntryToTrash,
  readEntry,
  recordEntryReuse,
  restoreEntryFromTrash,
  saveEntryFile,
  updateEntry
} from '../core/vault'
import type { VaultSubDir } from '../core/types'
import icon from '../../resources/icon.png?asset'

const ALLOWED_SUBDIRS = new Set<VaultSubDir>(['root', 'inbox', 'skills', 'markdown', 'trash'])

/** Test-only seam: when set, the native pickers are answered with paths inside this directory. */
const E2E_OUTPUT_DIR = process.env['LIANDANLU_E2E_OUTPUT_DIR']?.trim() || ''
let lastOutputDir = ''

function requireEntryId(id: unknown): string {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  return id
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

  createWindow()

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
