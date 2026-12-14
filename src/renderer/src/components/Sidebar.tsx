import type { AgentConnection, AgentId, AgentStatus, NavView, VaultSubDir } from '@core/types'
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
  /** Connection state of every Agent tool; empty until the first read is done. */
  agents: AgentStatus[]
  appVersion: string
  onOpenVaultDir: (subDir?: VaultSubDir) => void
  onBackup: () => void
  onRestore: () => void
  onCheckUpdate: () => void
  onOpenSettings: () => void
}

const NAV_ITEMS: Array<{ key: NavView; label: string }> = [
  { key: 'inbox', label: 'AI 收件箱' },
  { key: 'library', label: '经验库' },
  { key: 'skills', label: '专属 Skill' },
  { key: 'agents', label: 'Agent 与分享' }
]

/** The two tools shown in the footer; the shared directory has no single tool to name. */
const FOOT_AGENTS: Array<{ id: AgentId; name: string }> = [
  { id: 'dsh', name: 'DeepSeek Harness' },
  { id: 'workbuddy', name: 'WorkBuddy' }
]

const FOOT_STATUS: Record<AgentConnection, string> = {
  ready: '已连通',
  installed: '已安装',
  missing: '未检测到'
}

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
  agents,
  appVersion,
  onOpenVaultDir,
  onBackup,
  onRestore,
  onCheckUpdate,
  onOpenSettings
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
        {FOOT_AGENTS.map((foot) => {
          const agent = agents.find((item) => item.id === foot.id)
          return (
            <div className="agent-line" key={foot.id}>
              <span>
                <i className={`live-dot ${agent?.connection === 'ready' ? '' : 'off'}`} />
                {foot.name}
              </span>
              <span className="mono agent-status">
                {agent ? FOOT_STATUS[agent.connection] : '待检测'}
              </span>
            </div>
          )
        })}
        <div className="foot-tools">
          <button type="button" className="subtle-btn" onClick={onBackup}>
            备份
          </button>
          <button type="button" className="subtle-btn" onClick={onRestore}>
            恢复
          </button>
          <button type="button" className="subtle-btn" onClick={onCheckUpdate}>
            检查更新
          </button>
          <button type="button" className="subtle-btn" onClick={onOpenSettings}>
            设置
          </button>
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
