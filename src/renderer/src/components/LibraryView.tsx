import { useEffect, useRef, useState } from 'react'
import { filterEntries, getKindInfo } from '@core/format'
import type {
  EntryKind,
  EntryPatch,
  GenerateResponse,
  SaveFileResponse,
  TemplateVar,
  VaultEntry
} from '@core/types'
import { EntryDetail } from './EntryDetail'
import { SearchIcon } from './Icons'

interface LibraryViewProps {
  entries: VaultEntry[]
  topicFilter: string
  kindFilter: 'all' | EntryKind
  onChangeKindFilter: (kind: 'all' | EntryKind) => void
  search: string
  onChangeSearch: (query: string) => void
  selectedId: string | null
  onSelectEntry: (id: string) => void
  modalOpen: boolean
  topics: string[]
  onNewEntry: () => void
  onUpdateEntry: (id: string, patch: EntryPatch) => Promise<boolean>
  onSaveVars: (id: string, vars: TemplateVar[]) => Promise<boolean>
  onToggleOutdated: (entry: VaultEntry) => void
  onDeleteEntry: (entry: VaultEntry) => void
  onRecordReuse: (entryId: string) => void
  onGenerate: (entryId: string, vars: TemplateVar[]) => Promise<GenerateResponse>
  onSaveFile: (
    entryId: string,
    fileIndex: number | undefined,
    vars: TemplateVar[]
  ) => Promise<SaveFileResponse>
  onOpenDirectory: (targetPath: string) => void
  onOpenVaultDir: () => void
  onLoadVersion: (entryId: string, ver: string) => Promise<{ found: boolean; entry?: VaultEntry }>
  onRollback: (entryId: string, ver: string) => Promise<boolean>
  onNotify: (msg: string) => void
}

const KIND_TABS: Array<{ key: 'all' | EntryKind; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'pitfall', label: '踩坑' },
  { key: 'template', label: '代码' },
  { key: 'doc', label: '文档' }
]

export function LibraryView({
  entries,
  topicFilter,
  kindFilter,
  onChangeKindFilter,
  search,
  onChangeSearch,
  selectedId,
  onSelectEntry,
  modalOpen,
  topics,
  onNewEntry,
  onUpdateEntry,
  onSaveVars,
  onToggleOutdated,
  onDeleteEntry,
  onRecordReuse,
  onGenerate,
  onSaveFile,
  onOpenDirectory,
  onOpenVaultDir,
  onLoadVersion,
  onRollback,
  onNotify
}: LibraryViewProps) {
  const [masterWidth, setMasterWidth] = useState(304)
  const [dragging, setDragging] = useState(false)
  const cleanupDragRef = useRef<(() => void) | null>(null)

  const filtered = filterEntries(entries, topicFilter, kindFilter, search)
  const activeEntry = filtered.find((item) => item.id === selectedId) ?? filtered[0] ?? null

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.()
    }
  }, [])

  const handleResizeStart = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    cleanupDragRef.current?.()
    const startX = event.clientX
    const startW = masterWidth
    setDragging(true)

    const onMouseMove = (moveEvent: MouseEvent) => {
      const nextWidth = Math.min(440, Math.max(220, startW + (moveEvent.clientX - startX)))
      setMasterWidth(nextWidth)
    }

    const cleanup = () => {
      setDragging(false)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', cleanup)
      cleanupDragRef.current = null
    }

    cleanupDragRef.current = cleanup
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', cleanup)
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (modalOpen || filtered.length === 0) return
      const activeTag = document.activeElement?.tagName
      if (activeTag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag)) return

      const currentIdx = filtered.findIndex((item) => item.id === activeEntry?.id)
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % filtered.length : 0
        onSelectEntry(filtered[nextIdx].id)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        const prevIdx =
          currentIdx >= 0
            ? (currentIdx - 1 + filtered.length) % filtered.length
            : filtered.length - 1
        onSelectEntry(filtered[prevIdx].id)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeEntry?.id, modalOpen, filtered, onSelectEntry])

  if (entries.length === 0) {
    return (
      <div className="empty-view view-fade">
        <h2>经验库当前为空</h2>
        <p>
          本机开放经验目录已就绪。可以先手动记一条；之后 DeepSeek Harness 或 WorkBuddy 也能自动投递草稿。
        </p>
        <div className="empty-actions">
          <button type="button" className="btn btn-md btn-primary" onClick={onNewEntry}>
            新建第一条经验
          </button>
          <button type="button" className="btn btn-md" onClick={onOpenVaultDir}>
            打开本机经验目录
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="split-view view-fade">
      <section className="master-pane" style={{ width: masterWidth }}>
        <div className="list-controls">
          <SearchIcon stroke="var(--ink-3)" />
          <input
            className="inline-search"
            value={search}
            onChange={(event) => onChangeSearch(event.target.value)}
            placeholder="筛选当前列表… (↑↓ 切换)"
          />
        </div>

        <div className="tab-strip">
          {KIND_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`tab-item ${kindFilter === tab.key ? 'active' : ''}`}
              onClick={() => onChangeKindFilter(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="entry-list">
          {filtered.length === 0 ? (
            <div className="entry-empty-hint">没有匹配条目</div>
          ) : (
            filtered.map((item) => {
              const info = getKindInfo(item.kind)
              const isSelected = activeEntry?.id === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`entry-item ${isSelected ? 'selected' : ''} ${item.outdated ? 'outdated' : ''}`}
                  onClick={() => onSelectEntry(item.id)}
                >
                  <div className="entry-head">
                    <span className="kind-tag">
                      <i className={`k-dot ${info.dotClass}`} />
                      {info.label}
                      {item.outdated && <span className="entry-flag">已失效</span>}
                    </span>
                    <span className="mono num">
                      {item.version} · {item.hits ?? 0}次
                    </span>
                  </div>
                  <div className="entry-name">{item.title}</div>
                  <div className="entry-desc">{item.summary}</div>
                </button>
              )
            })
          )}
        </div>
      </section>

      <div
        className={`split-resizer ${dragging ? 'dragging' : ''}`}
        title="拖动调整分栏宽度"
        onMouseDown={handleResizeStart}
      />

      <EntryDetail
        entry={activeEntry}
        topics={topics}
        onNotify={onNotify}
        onUpdateEntry={onUpdateEntry}
        onSaveVars={onSaveVars}
        onToggleOutdated={onToggleOutdated}
        onDeleteEntry={onDeleteEntry}
        onRecordReuse={onRecordReuse}
        onGenerate={onGenerate}
        onSaveFile={onSaveFile}
        onOpenDirectory={onOpenDirectory}
        onLoadVersion={onLoadVersion}
        onRollback={onRollback}
      />
    </div>
  )
}
