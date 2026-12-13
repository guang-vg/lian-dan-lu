import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { extractTopics } from '@core/format'
import type { EntryKind, NavView, VaultSnapshot, VaultSubDir } from '@core/types'
import { CommandPalette } from './components/CommandPalette'
import { BrandMarkIcon } from './components/Icons'
import { LibraryView } from './components/LibraryView'
import { PlaceholderView } from './components/PlaceholderView'
import { Sidebar } from './components/Sidebar'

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
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = useCallback((message: string) => {
    setToastMsg(message)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2400)
  }, [])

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
              <button
                type="button"
                className="btn"
                onClick={() => handleOpenVaultDir('root')}
              >
                打开经验目录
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
                cmdOpen={cmdOpen}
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
        onOpenVaultDir={() => handleOpenVaultDir('root')}
      />

      <div className={`toast ${toastMsg ? 'show' : ''}`} role="status">
        <span>{toastMsg ?? ''}</span>
      </div>
    </div>
  )
}
