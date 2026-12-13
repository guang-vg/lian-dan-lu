import { useState } from 'react'
import { formatDateTime } from '@core/entryEdit'
import { CORE_SKILL_TITLE } from '@core/skills'
import type {
  SkillDetail,
  SkillSummary,
  SkillsState,
  VaultEntry,
  VaultPaths,
  VaultSubDir
} from '@core/types'
import { CheckIcon, CopyIcon, FolderIcon } from './Icons'

interface SkillsViewProps {
  state: SkillsState
  entries: VaultEntry[]
  paths: VaultPaths
  /** Skills hidden by a pending delete; they are removed for good once the 5 seconds run out. */
  hiddenSlugs: string[]
  onCondense: (topic: string) => Promise<{ skill: SkillDetail; created: boolean } | null>
  onDelete: (skill: SkillSummary) => void
  onRestoreCore: () => Promise<void>
  onOpenDir: (subDir: VaultSubDir) => void
  onRefresh: () => void
  onNotify: (msg: string) => void
}

interface CondenseResult {
  topic: string
  slug: string
  content: string
}

interface PreviewState {
  slug: string
  content: string
  error: string
}

const MAX_SOURCE_NODES = 6
const SVG_HEIGHT = 124
/** The progress animation needs a moment to be seen, even though writing the file is instant. */
const MIN_SYNTH_MS = 700

function hitsOf(entry: VaultEntry): number {
  return Number.isFinite(entry.hits) ? Math.max(0, Math.floor(entry.hits)) : 0
}

function byReuse(a: VaultEntry, b: VaultEntry): number {
  return hitsOf(b) - hitsOf(a) || a.title.localeCompare(b.title, 'zh-Hans-CN')
}

export function SkillsView({
  state,
  entries,
  paths,
  hiddenSlugs,
  onCondense,
  onDelete,
  onRestoreCore,
  onOpenDir,
  onRefresh,
  onNotify
}: SkillsViewProps) {
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null)
  const [runningTopic, setRunningTopic] = useState<string | null>(null)
  const [result, setResult] = useState<CondenseResult | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [copied, setCopied] = useState(false)

  const topics = state.topics
  const selected = topics.find((topic) => topic.topic === selectedTopic) ?? topics[0] ?? null
  // The "已生成" preview only stays while the skill it shows is still there.
  const activeResult =
    result && selected && result.topic === selected.topic && selected.condensed ? result : null
  const isRunning = selected !== null && runningTopic === selected.topic

  const sources = selected
    ? entries
        .filter((entry) => entry.topic === selected.topic && !entry.outdated)
        .sort(byReuse)
    : []
  const nodes = sources.slice(0, MAX_SOURCE_NODES)
  const hiddenSourceCount = sources.length - nodes.length

  const visibleSkills = state.skills.filter((skill) => !hiddenSlugs.includes(skill.slug))
  const canCondense =
    selected !== null && selected.valid > 0 && (selected.ready || selected.condensed)

  const handleSelectTopic = (topic: string): void => {
    setSelectedTopic(topic)
    setCopied(false)
  }

  const handleCondense = async (): Promise<void> => {
    if (!selected || !canCondense || runningTopic) return
    const topic = selected.topic
    setRunningTopic(topic)
    const startedAt = Date.now()
    const outcome = await onCondense(topic)
    const wait = Math.max(0, MIN_SYNTH_MS - (Date.now() - startedAt))
    window.setTimeout(() => {
      setRunningTopic((current) => (current === topic ? null : current))
      if (outcome) setResult({ topic, slug: outcome.skill.slug, content: outcome.skill.content })
    }, wait)
  }

  const handleCopy = async (content: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(content)
    } catch {
      onNotify('复制失败，请稍后重试')
      return
    }
    setCopied(true)
    onNotify('已复制 SKILL.md 全文，可直接粘贴给 Agent')
    setTimeout(() => setCopied(false), 1500)
  }

  const handleTogglePreview = async (skill: SkillSummary): Promise<void> => {
    if (preview?.slug === skill.slug) {
      setPreview(null)
      return
    }
    setPreview({ slug: skill.slug, content: '', error: '' })
    try {
      const detail = await window.forgeApi.getSkill(skill.slug)
      setPreview((current) =>
        current?.slug === skill.slug ? { slug: skill.slug, content: detail.content, error: '' } : current
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : '读取失败，请重试'
      setPreview((current) =>
        current?.slug === skill.slug ? { slug: skill.slug, content: '', error: message } : current
      )
    }
  }

  const nodeYs = Array.from(
    { length: Math.max(1, nodes.length) },
    (_, idx) => ((idx + 0.5) / Math.max(1, nodes.length)) * SVG_HEIGHT
  )

  const headTitle = !selected
    ? ''
    : selected.condensed && selected.valid === 0
      ? `专题「${selected.topic}」已经没有有效经验（旧 Skill 仍在，可在下方删除）`
      : selected.condensed
        ? `专题「${selected.topic}」已凝练成专属 Skill（${selected.valid} 条有效经验）`
        : selected.ready
          ? `专题「${selected.topic}」已满足凝练条件（${selected.valid} 条有效经验）`
          : `专题「${selected.topic}」还差 ${selected.missing} 条有效经验`

  const headSub = !selected
    ? ''
    : [
        `累计复用 ${selected.hits} 次`,
        selected.outdated > 0 ? `${selected.outdated} 条已标失效，不纳入` : '',
        selected.condensed ? `文件：skills/${selected.slug}/SKILL.md` : ''
      ]
        .filter(Boolean)
        .join(' · ')

  const buttonLabel = !selected
    ? ''
    : isRunning
      ? '正在凝练…'
      : selected.valid === 0
        ? '没有有效经验'
        : !selected.ready && !selected.condensed
          ? `还差 ${selected.missing} 条`
          : selected.condensed
            ? '重新凝练'
            : '一键凝练为 Skill'

  return (
    <div className="page-canvas view-fade">
      <div className="page-inner">
        <div className="section-bar">
          <div>
            <h1 className="section-h1">专属 Skill</h1>
            <p className="section-sub">
              同一个专题攒够 {state.minEntries} 条有效经验，就能一键凝练成标准 Skill；内置「经验管家」让
              Agent 开工先查库、完工自动交草稿。
            </p>
          </div>
          <div className="section-actions">
            <button type="button" className="btn" onClick={() => onOpenDir('skills')}>
              <FolderIcon />
              <span>打开 Skill 目录</span>
            </button>
            <button type="button" className="btn" onClick={onRefresh}>
              刷新
            </button>
          </div>
        </div>

        {selected === null ? (
          <div className="inbox-empty">
            <h2>还没有可凝练的专题</h2>
            <p>先在经验库里攒几条同一专题的经验，再回来一键凝练。</p>
          </div>
        ) : (
          <>
            {topics.length > 1 && (
              <div className="tab-strip topic-strip" role="tablist" aria-label="选择专题">
                {topics.map((topic) => (
                  <button
                    key={topic.topic}
                    type="button"
                    role="tab"
                    aria-selected={topic.topic === selected.topic}
                    className={`tab-item ${topic.topic === selected.topic ? 'active' : ''}`}
                    onClick={() => handleSelectTopic(topic.topic)}
                  >
                    {topic.topic}
                    <span className="num topic-strip-count">{topic.valid}</span>
                  </button>
                ))}
              </div>
            )}

            <div
              className={`synth-panel ${isRunning ? 'running' : activeResult ? 'done' : ''}`}
            >
              <div className="synth-head">
                <div>
                  <div className="synth-title">{headTitle}</div>
                  <div className="synth-sub">{headSub}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-md btn-primary"
                  onClick={() => {
                    void handleCondense()
                  }}
                  disabled={!canCondense || isRunning}
                >
                  {buttonLabel}
                </button>
              </div>
              <div className="progress-rail">
                <div className="progress-fill" />
              </div>

              <div className="synth-grid">
                <div className="synth-src-list">
                  {nodes.length === 0 ? (
                    <div className="synth-node synth-node-empty">这个专题还没有有效经验</div>
                  ) : (
                    nodes.map((entry) => (
                      <div className="synth-node" key={entry.id}>
                        <div className="synth-node-title">{entry.title}</div>
                        <div className="mono num synth-node-meta">
                          {entry.version} · {hitsOf(entry)} 次复用
                        </div>
                      </div>
                    ))
                  )}
                  {hiddenSourceCount > 0 && (
                    <div className="synth-node synth-node-empty">
                      … 另有 {hiddenSourceCount} 条
                    </div>
                  )}
                </div>

                <svg className="synth-svg" viewBox={`0 0 64 ${SVG_HEIGHT}`} aria-hidden="true">
                  {nodeYs.map((y, idx) => (
                    <path
                      className="s-line"
                      d={`M0 ${y} C30 ${y}, 34 62, 64 62`}
                      key={`line-${idx}`}
                    />
                  ))}
                  {nodeYs.map((y, idx) => (
                    <path
                      className="s-trace"
                      style={{ animationDelay: `${idx * 0.1}s` }}
                      d={`M0 ${y} C30 ${y}, 34 62, 64 62`}
                      key={`trace-${idx}`}
                    />
                  ))}
                </svg>

                <div className="synth-target">
                  <div className="mono synth-target-path">skills/{selected.slug}/SKILL.md</div>
                  <div className="synth-target-name">{selected.topic} · 专属技能</div>
                  <div className="synth-target-desc">
                    {activeResult
                      ? '已按最新经验生成，可同步给 DeepSeek Harness、WorkBuddy 等 Agent 直接调用。'
                      : '凝练后生成一份可独立调用的标准 SKILL.md，私密备注不会写进去。'}
                  </div>
                  {activeResult && (
                    <div className="synth-ok">
                      <CheckIcon />
                      <span>已生成</span>
                    </div>
                  )}
                </div>
              </div>

              {activeResult && (
                <div className="synth-preview">
                  <div className="synth-preview-head">
                    <span className="mono">
                      skills/{activeResult.slug}/SKILL.md · {activeResult.content.length} 字
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        void handleCopy(activeResult.content)
                      }}
                    >
                      <CopyIcon />
                      <span>{copied ? '已复制' : '复制全文'}</span>
                    </button>
                  </div>
                  <pre className="inbox-pre skill-preview">{activeResult.content}</pre>
                </div>
              )}
            </div>
          </>
        )}

        <section>
          <div className="skill-section-title">已拥有的 Skills（{visibleSkills.length}）</div>
          {visibleSkills.length === 0 ? (
            <div className="skill-empty">本机 skills 目录里还没有 Skill。</div>
          ) : (
            <div className="skill-table">
              {visibleSkills.map((skill) => {
                const expanded = preview?.slug === skill.slug
                // People read a topic name; the folder name stays visible underneath for Agents.
                const displayName = skill.builtin
                  ? CORE_SKILL_TITLE
                  : skill.topic
                    ? `${skill.topic} · 专属技能`
                    : skill.name
                return (
                  <div className="skill-item" key={skill.slug}>
                    <div className="skill-row">
                      <div className="skill-id">
                        <div className="skill-name">
                          {displayName}
                          {skill.builtin && <span className="skill-tag">内置</span>}
                          {skill.topic && <span className="skill-tag">专题</span>}
                        </div>
                        <div className="mono skill-slug">{skill.slug}/SKILL.md</div>
                      </div>
                      <div className="skill-desc">
                        {skill.ok ? (
                          skill.description || '（没有写说明）'
                        ) : (
                          <span className="skill-bad">{skill.reason}</span>
                        )}
                        <div className="skill-meta num">
                          {[
                            formatDateTime(skill.updatedAt),
                            `${Math.max(1, Math.round(skill.size / 1024))} KB`,
                            skill.entryCount > 0 ? `含 ${skill.entryCount} 条经验` : ''
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                      <div className="skill-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void handleTogglePreview(skill)
                          }}
                          disabled={!skill.ok}
                        >
                          {expanded ? '收起' : '预览全文'}
                        </button>
                        {skill.builtin ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => {
                              void onRestoreCore()
                            }}
                          >
                            恢复内置内容
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => onDelete(skill)}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    </div>

                    {expanded && (
                      <div className="skill-preview-box">
                        {preview.error ? (
                          <div className="inbox-bad">{preview.error}</div>
                        ) : preview.content === '' ? (
                          <div className="skill-loading">正在读取…</div>
                        ) : (
                          <>
                            <div className="synth-preview-head">
                              <span className="mono">
                                {paths.skillsDir}/{skill.slug}/SKILL.md
                              </span>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  void handleCopy(preview.content)
                                }}
                              >
                                <CopyIcon />
                                <span>{copied ? '已复制' : '复制全文'}</span>
                              </button>
                            </div>
                            <pre className="inbox-pre skill-preview">{preview.content}</pre>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
