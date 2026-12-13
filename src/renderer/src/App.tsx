import { useCallback, useEffect, useMemo, useState } from 'react'
import { DEFAULT_TOPIC } from '@core/entryEdit'
import { extractTopics } from '@core/format'
import type {
  EntryDraft,
  EntryKind,
  EntryPatch,
  GenerateResponse,
  NavView,
  SaveFileResponse,
  TemplateVar,
  VaultEntry,
  VaultSnapshot,
  VaultSubDir
} from '@core/types'
import { CommandPalette } from './components/CommandPalette'
import { BrandMarkIcon } from './components/Icons'
import { LibraryView } from './components/LibraryView'
import { NewEntryModal } from './components/NewEntryModal'
import { PlaceholderView } from './components/PlaceholderView'
import { Sidebar } from './components/Sidebar'
import { TrashModal } from './components/TrashModal'

interface ToastState {
  id: number
  message: string
  undo?: () => void
}

const UNDO_TOAST_MS = 5000
const INFO_TOAST_MS = 2400
let toastSeq = 0

function toUserMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback
  const cleaned = err.message
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim()
  return cleaned || fallback
}

export function App() {
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null)
  const [appVersion, setAppVersion] = useState('0.1.0')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [view, setView] = useState<NavView>('library')
  const [topicFilter, setTopicFilter] = useState('all')
  const [kindFilter, setKindFilter] = useState<'all' | EntryKind>('all')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)

  const showToast = useCallback((message: string, undo?: () => void) => {
    toastSeq += 1
    setToast({ id: toastSeq, message, undo })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.undo ? UNDO_TOAST_MS : INFO_TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    let active = true
    Promise.all([window.forgeApi.getVaultSnapshot(), window.forgeApi.getAppVersion()])
      .then(([data, ver]) => {
        if (!active) return
        setSnapshot(data)
        setAppVersion(ver)
        setSelectedId((prev) => prev ?? data.entries[0]?.id ?? null)
      })
      .catch((err: unknown) => {
        if (!active) return
        const msg = err instanceof Error ? err.message : '读取本机经验库失败'
        setLoadError(msg)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCmdOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const handleOpenVaultDir = useCallback(
    async (subDir: VaultSubDir = 'root') => {
      try {
        const res = await window.forgeApi.openVaultDirectory(subDir)
        if (!res.ok) {
          showToast('未能打开目录，请确认文件夹权限')
        }
      } catch {
        showToast('未能打开本机目录')
      }
    },
    [showToast]
  )

  const entries = snapshot?.entries ?? []
  const topics = useMemo(() => extractTopics(entries), [entries])
  const totalHits = useMemo(
    () => entries.reduce((sum, entry) => sum + (entry.hits || 0), 0),
    [entries]
  )

  const handleSelectTopic = useCallback((topic: string) => {
    setTopicFilter(topic)
    setView('library')
  }, [])

  const handleJumpToEntry = useCallback((entryId: string) => {
    setView('library')
    setTopicFilter('all')
    setKindFilter('all')
    setSearch('')
    setSelectedId(entryId)
  }, [])

  const topicNames = useMemo(() => topics.map((topic) => topic.name), [topics])
  const trashCount = snapshot?.trash.length ?? 0

  /** Make sure the entry is visible and selected after it is created, restored or edited. */
  const revealEntry = useCallback((entry: VaultEntry) => {
    setView('library')
    setTopicFilter((prev) => (prev === 'all' ? 'all' : entry.topic))
    setKindFilter((prev) => (prev === 'all' || prev === entry.kind ? prev : 'all'))
    setSearch('')
    setSelectedId(entry.id)
  }, [])

  const handleCreate = useCallback(
    async (draft: EntryDraft): Promise<boolean> => {
      try {
        const { entry, snapshot: next } = await window.forgeApi.createEntry(draft)
        setSnapshot(next)
        revealEntry(entry)
        showToast('已存入经验库')
        return true
      } catch (err) {
        showToast(toUserMessage(err, '保存失败，请重试'))
        return false
      }
    },
    [revealEntry, showToast]
  )

  const handleUpdate = useCallback(
    async (id: string, patch: EntryPatch): Promise<boolean> => {
      try {
        const { entry, changed, snapshot: next } = await window.forgeApi.updateEntry(id, patch)
        setSnapshot(next)
        revealEntry(entry)
        showToast(changed ? '已保存修改' : '没有改动')
        return true
      } catch (err) {
        showToast(toUserMessage(err, '保存失败，请重试'))
        return false
      }
    },
    [revealEntry, showToast]
  )

  const handleSaveVars = useCallback(
    async (id: string, vars: TemplateVar[]): Promise<boolean> => {
      try {
        const { snapshot: next } = await window.forgeApi.updateEntry(id, { vars })
        setSnapshot(next)
        return true
      } catch (err) {
        showToast(toUserMessage(err, '填空保存失败，请重试'))
        return false
      }
    },
    [showToast]
  )

  const handleRecordReuse = useCallback(async (id: string) => {
    try {
      const { snapshot: next } = await window.forgeApi.recordTemplateReuse(id)
      setSnapshot(next)
    } catch {
      // Counting a reuse is best effort; it must never interrupt what the user is doing.
    }
  }, [])

  const handleGenerate = useCallback(
    async (id: string, vars: TemplateVar[]): Promise<GenerateResponse> => {
      try {
        const res = await window.forgeApi.generateTemplate({ entryId: id, vars })
        if (!res.cancelled && res.snapshot) setSnapshot(res.snapshot)
        return res
      } catch (err) {
        showToast(toUserMessage(err, '生成失败，请重试'))
        return { cancelled: true }
      }
    },
    [showToast]
  )

  const handleSaveFile = useCallback(
    async (
      id: string,
      fileIndex: number | undefined,
      vars: TemplateVar[]
    ): Promise<SaveFileResponse> => {
      try {
        const res = await window.forgeApi.saveTemplateFile({ entryId: id, fileIndex, vars })
        if (!res.cancelled && res.snapshot) setSnapshot(res.snapshot)
        return res
      } catch (err) {
        showToast(toUserMessage(err, '保存失败，请重试'))
        return { cancelled: true }
      }
    },
    [showToast]
  )

  const handleOpenDirectory = useCallback(
    async (targetPath: string) => {
      try {
        const res = await window.forgeApi.openDirectory(targetPath)
        if (!res.ok) showToast('未能打开文件夹，请确认它还在原位置')
      } catch {
        showToast('未能打开文件夹')
      }
    },
    [showToast]
  )

  const handleToggleOutdated = useCallback(
    async (entry: VaultEntry) => {
      try {
        const { entry: updated, snapshot: next } = await window.forgeApi.updateEntry(entry.id, {
          outdated: !entry.outdated
        })
        setSnapshot(next)
        showToast(updated.outdated ? '已标为失效，Agent 将自动跳过此条' : '已恢复生效')
      } catch (err) {
        showToast(toUserMessage(err, '操作失败，请重试'))
      }
    },
    [showToast]
  )

  const handleRestore = useCallback(
    async (id: string) => {
      try {
        const { result, snapshot: next } = await window.forgeApi.restoreEntry(id)
        setSnapshot(next)
        if (result.ok) {
          revealEntry(result.entry)
          showToast(`已恢复「${result.entry.title}」`)
        } else if (result.reason === 'conflict') {
          showToast('经验库中已存在同名条目，未覆盖；回收站里的副本已保留')
        } else {
          showToast('回收站里已找不到这条经验')
        }
      } catch (err) {
        showToast(toUserMessage(err, '恢复失败，请重试'))
      }
    },
    [revealEntry, showToast]
  )

  const handleDelete = useCallback(
    async (entry: VaultEntry) => {
      try {
        const { snapshot: next } = await window.forgeApi.deleteEntry(entry.id)
        setSnapshot(next)
        setSelectedId((prev) => (prev === entry.id ? null : prev))
        showToast(`已删除「${entry.title}」· 回收站可找回`, () => {
          void handleRestore(entry.id)
        })
      } catch (err) {
        showToast(toUserMessage(err, '删除失败，请重试'))
      }
    },
    [handleRestore, showToast]
  )

  return (
    <div className="desktop-app">
      <header className="win-titlebar">
        <div className="win-brand">
          <span className="win-mark">
            <BrandMarkIcon />
          </span>
          <span>炼丹炉</span>
          {snapshot && (
            <button
              type="button"
              className="win-vault-pill mono"
              title={`点击打开本机开放经验目录：${snapshot.paths.root}`}
              onClick={() => handleOpenVaultDir('root')}
            >
              <span>开放库 · {snapshot.paths.root}</span>
            </button>
          )}
        </div>
        <span className="win-title-hint">Ctrl+K 命令面板</span>
      </header>

      <div className="shell-body">
        <Sidebar
          view={view}
          onSelectView={setView}
          onOpenCmd={() => setCmdOpen(true)}
          topics={topics}
          topicFilter={topicFilter}
          onSelectTopic={handleSelectTopic}
          totalEntries={entries.length}
          inboxCount={snapshot?.inboxCount ?? 0}
          skillCount={snapshot?.skillCount ?? 0}
          appVersion={appVersion}
          onOpenVaultDir={handleOpenVaultDir}
        />

        <main className="main-stage">
          <div className="view-toolbar">
            <div className="breadcrumb">
              {view === 'library' && (
                <>
                  <strong>经验库</strong>
                  {topicFilter !== 'all' && (
                    <>
                      <span>/</span>
                      <span>{topicFilter}</span>
                    </>
                  )}
                </>
              )}
              {view === 'inbox' && (
                <>
                  <strong>AI 收件箱</strong>
                  <span>/</span>
                  <span>本机投递区</span>
                </>
              )}
              {view === 'skills' && (
                <>
                  <strong>专属 Skill</strong>
                  <span>/</span>
                  <span>技能目录</span>
                </>
              )}
              {view === 'agents' && (
                <>
                  <strong>Agent 与分享</strong>
                  <span>/</span>
                  <span>同步与能力包</span>
                </>
              )}
            </div>

            <div className="toolbar-right">
              <span className="num hit-metric">
                {entries.length === 0 ? '尚未沉淀' : `累计避坑 ${totalHits} 次`}
              </span>
              <button type="button" className="btn" onClick={() => setTrashOpen(true)}>
                回收站{trashCount > 0 ? ` · ${trashCount}` : ''}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => handleOpenVaultDir('root')}
              >
                打开经验目录
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
                新建经验
              </button>
            </div>
          </div>

          <div className="workspace-content">
            {loadError ? (
              <div className="empty-view">
                <h2>本机经验库加载失败</h2>
                <p>{loadError}</p>
              </div>
            ) : !snapshot ? (
              <div className="empty-view">
                <h2>正在读取本机经验库…</h2>
              </div>
            ) : view === 'library' ? (
              <LibraryView
                entries={entries}
                topicFilter={topicFilter}
                kindFilter={kindFilter}
                onChangeKindFilter={setKindFilter}
                search={search}
                onChangeSearch={setSearch}
                selectedId={selectedId}
                onSelectEntry={setSelectedId}
                modalOpen={cmdOpen || newOpen || trashOpen}
                topics={topicNames}
                onNewEntry={() => setNewOpen(true)}
                onUpdateEntry={handleUpdate}
                onSaveVars={handleSaveVars}
                onToggleOutdated={(entry) => {
                  void handleToggleOutdated(entry)
                }}
                onDeleteEntry={(entry) => {
                  void handleDelete(entry)
                }}
                onRecordReuse={(entryId) => {
                  void handleRecordReuse(entryId)
                }}
                onGenerate={handleGenerate}
                onSaveFile={handleSaveFile}
                onOpenDirectory={(targetPath) => {
                  void handleOpenDirectory(targetPath)
                }}
                onOpenVaultDir={() => handleOpenVaultDir('root')}
                onNotify={showToast}
              />
            ) : (
              <PlaceholderView
                view={view}
                paths={snapshot.paths}
                onOpenDir={handleOpenVaultDir}
                onBackToLibrary={() => setView('library')}
              />
            )}
          </div>
        </main>
      </div>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        entries={entries}
        onSelectView={setView}
        onJumpToEntry={handleJumpToEntry}
        onNewEntry={() => setNewOpen(true)}
        onOpenVaultDir={() => handleOpenVaultDir('root')}
      />

      <NewEntryModal
        open={newOpen}
        topics={topicNames}
        defaultTopic={topicFilter === 'all' ? DEFAULT_TOPIC : topicFilter}
        onClose={() => setNewOpen(false)}
        onCreate={handleCreate}
      />

      <TrashModal
        open={trashOpen}
        records={snapshot?.trash ?? []}
        onClose={() => setTrashOpen(false)}
        onRestore={(id) => {
          void handleRestore(id)
        }}
        onOpenTrashDir={() => handleOpenVaultDir('trash')}
      />

      <div
        className={`toast ${toast ? 'show' : ''} ${toast?.undo ? 'counting' : ''}`}
        role="status"
      >
        <span>{toast?.message ?? ''}</span>
        {toast?.undo && (
          <button type="button" className="btn btn-sm" onClick={toast.undo}>
            撤销
          </button>
        )}
        {toast?.undo && <div className="toast-line" key={toast.id} />}
      </div>
    </div>
  )
}
