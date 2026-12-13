import type { NavView, VaultSubDir } from '@core/types'
import { BookIcon, InboxIcon, SearchIcon, ShareIcon, SparkleIcon } from './Icons'

interface TopicItem {
  name: string
  count: number
}

interface SidebarProps {
  view: NavView
  onSelectView: (view: NavView) => void
  onOpenCmd: () => void
  topics: TopicItem[]
  topicFilter: string
  onSelectTopic: (topic: string) => void
  totalEntries: number
  inboxCount: number
  skillCount: number
  appVersion: string
  onOpenVaultDir: (subDir?: VaultSubDir) => void
}

const NAV_ITEMS: Array<{ key: NavView; label: string }> = [
  { key: 'inbox', label: 'AI 收件箱' },
  { key: 'library', label: '经验库' },
  { key: 'skills', label: '专属 Skill' },
  { key: 'agents', label: 'Agent 与分享' }
]

export function Sidebar({
  view,
  onSelectView,
  onOpenCmd,
  topics,
  topicFilter,
  onSelectTopic,
  totalEntries,
  inboxCount,
  skillCount,
  appVersion,
  onOpenVaultDir
}: SidebarProps) {
  const activeIdx = Math.max(
    0,
    NAV_ITEMS.findIndex((item) => item.key === view)
  )

  return (
    <aside className="sidebar">
      <button type="button" className="cmd-trigger" onClick={onOpenCmd}>
        <SearchIcon />
        <span>搜索或执行命令…</span>
        <span className="kbd">Ctrl K</span>
      </button>

      <nav className="nav-group" aria-label="主导航">
        <div
          className="nav-slider"
          style={{ transform: `translateY(${activeIdx * 31}px)` }}
        />
        {NAV_ITEMS.map((item) => {
          const isActive = item.key === view
          return (
            <button
              key={item.key}
              type="button"
              className={`nav-row ${isActive ? 'active' : ''}`}
              onClick={() => onSelectView(item.key)}
            >
              {item.key === 'inbox' && <InboxIcon />}
              {item.key === 'library' && <BookIcon />}
              {item.key === 'skills' && <SparkleIcon />}
              {item.key === 'agents' && <ShareIcon />}
              <span>{item.label}</span>
              {item.key === 'inbox' && (
                <span className="nav-meta num">
                  {inboxCount > 0 && <i className="nav-dot-hot" />}
                  {inboxCount}
                </span>
              )}
              {item.key === 'library' && <span className="nav-meta num">{totalEntries}</span>}
              {item.key === 'skills' && <span className="nav-meta num">{skillCount}</span>}
            </button>
          )
        })}
      </nav>

      <div>
        <div className="nav-caption">专题目录</div>
        <div className="topic-list">
          <button
            type="button"
            className={`topic-btn ${view === 'library' && topicFilter === 'all' ? 'active' : ''}`}
            onClick={() => onSelectTopic('all')}
          >
            <span className="hash-mark">#</span>
            <span className="topic-label">全部专题</span>
            <span className="nav-meta num">{totalEntries}</span>
          </button>
          {topics.map((topic) => (
            <button
              key={topic.name}
              type="button"
              className={`topic-btn ${view === 'library' && topicFilter === topic.name ? 'active' : ''}`}
              onClick={() => onSelectTopic(topic.name)}
            >
              <span className="hash-mark">#</span>
              <span className="topic-label">{topic.name}</span>
              <span className="nav-meta num">{topic.count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="sidebar-foot">
        <div className="agent-line">
          <span>
            <i className="live-dot off" />
            DeepSeek Harness
          </span>
          <span className="mono agent-status">待接入</span>
        </div>
        <div className="agent-line">
          <span>
            <i className="live-dot off" />
            WorkBuddy
          </span>
          <span className="mono agent-status">待接入</span>
        </div>
        <div className="foot-actions">
          <button type="button" className="subtle-btn" onClick={() => onOpenVaultDir('root')}>
            打开经验目录
          </button>
          <span className="mono agent-status">v{appVersion}</span>
        </div>
      </div>
    </aside>
  )
}
