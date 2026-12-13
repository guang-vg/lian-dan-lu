import { useEffect, useMemo, useRef, useState } from 'react'
import { buildSearchHaystack } from '@core/format'
import type { NavView, VaultEntry } from '@core/types'
import { SearchIcon } from './Icons'

export interface CommandItem {
  id: string
  label: string
  hint: string
  /** Hidden full-text keywords so Ctrl+K can find an entry by what is written inside it. */
  keywords?: string
  run: () => void
}

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  entries: VaultEntry[]
  onSelectView: (view: NavView) => void
  onJumpToEntry: (entryId: string) => void
  onNewEntry: () => void
  onOpenVaultDir: () => void
}

export function CommandPalette({
  open,
  onClose,
  entries,
  onSelectView,
  onJumpToEntry,
  onNewEntry,
  onOpenVaultDir
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const commands = useMemo<CommandItem[]>(() => {
    const base: CommandItem[] = [
      {
        id: 'nav-library',
        label: '前往：经验库',
        hint: '浏览全部经验与模板',
        run: () => onSelectView('library')
      },
      {
        id: 'nav-inbox',
        label: '前往：AI 收件箱',
        hint: '查看 Agent 投递目录',
        run: () => onSelectView('inbox')
      },
      {
        id: 'nav-skills',
        label: '前往：专属 Skill',
        hint: '把成熟专题一键凝练成 Skill',
        run: () => onSelectView('skills')
      },
      {
        id: 'nav-agents',
        label: '前往：Agent 与分享',
        hint: '多 Agent 同步与能力包入口',
        run: () => onSelectView('agents')
      },
      {
        id: 'new-entry',
        label: '新建经验条目',
        hint: '手动补记一条经验',
        run: onNewEntry
      },
      {
        id: 'open-vault',
        label: '打开本机开放经验目录',
        hint: '在文件资源管理器中查看',
        run: onOpenVaultDir
      },
      ...entries.map((entry) => ({
        id: `entry-${entry.id}`,
        label: `打开：${entry.title}`,
        hint: `${entry.topic} · ${entry.version}`,
        keywords: buildSearchHaystack(entry),
        run: () => onJumpToEntry(entry.id)
      }))
    ]

    const q = query.trim().toLowerCase()
    if (!q) return base
    return base.filter((cmd) =>
      `${cmd.label} ${cmd.hint} ${cmd.keywords ?? ''}`.toLowerCase().includes(q)
    )
  }, [entries, onJumpToEntry, onNewEntry, onOpenVaultDir, onSelectView, query])

  useEffect(() => {
    if (!open) {
      inputRef.current?.blur()
      return
    }
    setQuery('')
    setActiveIndex(0)
    const timer = setTimeout(() => inputRef.current?.focus(), 30)
    return () => clearTimeout(timer)
  }, [open])

  useEffect(() => {
    setActiveIndex((idx) => Math.min(idx, Math.max(0, commands.length - 1)))
  }, [commands.length])

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowDown' && commands.length > 0) {
        event.preventDefault()
        setActiveIndex((idx) => (idx + 1) % commands.length)
      } else if (event.key === 'ArrowUp' && commands.length > 0) {
        event.preventDefault()
        setActiveIndex((idx) => (idx - 1 + commands.length) % commands.length)
      } else if (event.key === 'Enter' && commands[activeIndex]) {
        event.preventDefault()
        onClose()
        commands[activeIndex].run()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeIndex, commands, onClose, open])

  return (
    <div
      className={`overlay ${open ? 'open' : ''}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="cmd-dialog" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="cmd-input-row">
          <SearchIcon size={15} stroke="var(--ink-3)" />
          <input
            ref={inputRef}
            className="cmd-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            placeholder="输入关键词跳转经验、切换视图或打开本机目录…"
          />
          <span className="kbd">ESC</span>
        </div>

        <div className="cmd-results">
          {commands.length === 0 ? (
            <div className="cmd-empty">无匹配命令</div>
          ) : (
            commands.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                className={`cmd-item ${idx === activeIndex ? 'active' : ''}`}
                onClick={() => {
                  onClose()
                  cmd.run()
                }}
              >
                <span>{cmd.label}</span>
                <span className="cmd-hint">{cmd.hint}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
