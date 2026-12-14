import { useState } from 'react'
import type {
  AgentConnection,
  AgentId,
  AgentsState,
  PackExportRequest,
  PackExportResult,
  SkillSummary,
  SyncFileOutcome,
  SyncResult,
  VaultEntry,
  VaultSubDir
} from '@core/types'
import { FolderIcon } from './Icons'
import { PackPanel } from './PackPanel'

interface AgentsViewProps {
  state: AgentsState
  entries: VaultEntry[]
  skills: SkillSummary[]
  /** Name remembered from the last pack. */
  sender: string
  onRefresh: () => void
  onOpenVaultDir: (subDir: VaultSubDir) => void
  onSync: (id: AgentId) => Promise<SyncResult | null>
  onExport: (id: AgentId) => Promise<SyncResult | null>
  onChooseDir: (id: AgentId) => Promise<void>
  onResetDir: (id: AgentId) => Promise<void>
  onOpenDir: (id: AgentId) => Promise<void>
  onExportPack: (request: PackExportRequest) => Promise<PackExportResult | null>
  onPickPack: () => Promise<void>
  onOpenDirectory: (dir: string) => void
}

const CONNECTION_LABEL: Record<AgentConnection, string> = {
  ready: '已连通',
  installed: '已安装 · 技能目录待创建',
  missing: '未检测到'
}

const CONNECTION_HINT: Record<AgentConnection, string> = {
  ready: '',
  installed: '同步时会自动建好它的技能目录。',
  missing: '没有找到这个工具的目录；同步会新建一个，或点「更改目录」选它实际用的位置。'
}

const STATUS_LABEL: Record<SyncFileOutcome['status'], string> = {
  created: '已写入',
  updated: '已更新 · 旧版已备份',
  unchanged: '已是最新',
  skipped: '未覆盖',
  failed: '失败'
}

function syncStateText(total: number, inPlace: number, outdated: number, blocked: number): string {
  if (total === 0) return '本机还没有可同步的 Skill'
  const parts = [inPlace === 0 ? `尚未同步 · 共 ${total} 个技能` : `已同步 ${inPlace}/${total}`]
  if (inPlace > 0 && outdated > 0) parts.push(`${outdated} 个待更新`)
  if (blocked > 0) parts.push(`${blocked} 个同名技能不是炼丹炉生成的，不会覆盖`)
  return parts.join(' · ')
}

function countText(result: SyncResult): string {
  return [
    `新增 ${result.created}`,
    `更新 ${result.updated}`,
    `已是最新 ${result.unchanged}`,
    `未覆盖 ${result.skipped}`,
    `失败 ${result.failed}`
  ].join(' · ')
}

export function AgentsView({
  state,
  entries,
  skills,
  sender,
  onRefresh,
  onOpenVaultDir,
  onSync,
  onExport,
  onChooseDir,
  onResetDir,
  onOpenDir,
  onExportPack,
  onPickPack,
  onOpenDirectory
}: AgentsViewProps) {
  const [busy, setBusy] = useState<AgentId | null>(null)
  const [results, setResults] = useState<Partial<Record<AgentId, SyncResult>>>({})

  const run = async (id: AgentId, action: () => Promise<SyncResult | null>): Promise<void> => {
    if (busy) return
    setBusy(id)
    try {
      const result = await action()
      if (result) setResults((prev) => ({ ...prev, [id]: result }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="page-canvas view-fade">
      <div className="page-inner">
        <div className="section-bar">
          <div>
            <h1 className="section-h1">Agent 与分享</h1>
            <p className="section-sub">
              把「经验管家」和全部专属 Skill 一键同步给 DeepSeek Harness、WorkBuddy 等 Agent；同一份经验，换工具不失忆。
            </p>
          </div>
          <div className="section-actions">
            <button type="button" className="btn" onClick={() => onOpenVaultDir('skills')}>
              <FolderIcon />
              <span>打开 Skill 目录</span>
            </button>
            <button type="button" className="btn" onClick={onRefresh}>
              刷新
            </button>
          </div>
        </div>

        <div className="agent-table">
          {state.agents.map((agent) => {
            const result = results[agent.id]
            const isBusy = busy === agent.id
            return (
              <div className="agent-item" key={agent.id}>
                <div className="agent-row">
                  <div className="agent-id">
                    <div className="agent-name">
                      <i className={`live-dot ${agent.connection === 'ready' ? '' : 'off'}`} />
                      {agent.name}
                      <span className="skill-tag">{CONNECTION_LABEL[agent.connection]}</span>
                      {agent.custom && <span className="skill-tag">自选目录</span>}
                    </div>
                    <div className="mono agent-dir">{agent.dir}</div>
                    <div className="agent-desc">{agent.blurb}</div>
                    <div className="agent-state num">
                      {syncStateText(agent.total, agent.inPlace, agent.outdated, agent.blocked)}
                    </div>
                    {CONNECTION_HINT[agent.connection] && (
                      <div className="agent-hint">{CONNECTION_HINT[agent.connection]}</div>
                    )}
                  </div>

                  <div className="agent-actions">
                    <button
                      type="button"
                      className="btn btn-md btn-primary"
                      disabled={isBusy || agent.total === 0}
                      onClick={() => {
                        void run(agent.id, () => onSync(agent.id))
                      }}
                    >
                      {isBusy ? '正在处理…' : '一键同步'}
                    </button>
                    <div className="agent-actions-row">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy || agent.total === 0}
                        onClick={() => {
                          void run(agent.id, () => onExport(agent.id))
                        }}
                      >
                        导出到文件夹
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy || agent.connection !== 'ready'}
                        onClick={() => {
                          void onOpenDir(agent.id)
                        }}
                      >
                        打开目录
                      </button>
                    </div>
                    <div className="agent-actions-row">
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={isBusy}
                        onClick={() => {
                          void onChooseDir(agent.id)
                        }}
                      >
                        更改目录
                      </button>
                      {agent.custom && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={isBusy}
                          onClick={() => {
                            void onResetDir(agent.id)
                          }}
                        >
                          恢复默认
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {result && (
                  <div className="agent-result">
                    <div className="agent-result-head">
                      <span>{result.mode === 'sync' ? `已同步到 ${agent.name}` : '已导出技能包'}</span>
                      <span className="mono agent-result-path">{result.targetDir}</span>
                    </div>
                    <div className="agent-counts num">{countText(result)}</div>
                    <ul className="output-list">
                      {result.outcomes.map((outcome) => (
                        <li
                          className={`output-row ${outcome.status}`}
                          key={`${outcome.skill}/${outcome.file}`}
                        >
                          <i className={`out-dot ${outcome.status}`} />
                          <span className="mono output-name">
                            {outcome.skill}/{outcome.file}
                          </span>
                          <span className="output-reason">
                            {STATUS_LABEL[outcome.status]}
                            {outcome.reason ? ` · ${outcome.reason}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <ol className="agent-guide">
                      {result.guide.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <p className="agent-note">
          默认目录按公开资料设置；如果你的 Agent 版本用的不是这个位置，点「更改目录」选它实际用的目录即可。同步只更新炼丹炉自己生成的技能，目录里别的同名技能一律不碰。
        </p>

        <PackPanel
          entries={entries}
          skills={skills}
          sender={sender}
          onExport={onExportPack}
          onPickPack={onPickPack}
          onOpenDirectory={onOpenDirectory}
        />
      </div>
    </div>
  )
}
