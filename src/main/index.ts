import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { isSafeEntryId } from '../core/entryEdit'
import {
  createEntry,
  ensureVaultInitialized,
  getVaultSubDirPath,
  moveEntryToTrash,
  restoreEntryFromTrash,
  updateEntry
} from '../core/vault'
import type { VaultSubDir } from '../core/types'
import icon from '../../resources/icon.png?asset'

const ALLOWED_SUBDIRS = new Set<VaultSubDir>(['root', 'inbox', 'skills', 'markdown', 'trash'])

function requireEntryId(id: unknown): string {
  if (!isSafeEntryId(id)) throw new Error('条目编号无效')
  return id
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
