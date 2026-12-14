import { useEffect, useMemo, useState } from 'react'
import type { DragEvent } from 'react'
import { extractTopics, getKindInfo } from '@core/format'
import type {
  PackExportRequest,
  PackExportResult,
  SkillSummary,
  VaultEntry
} from '@core/types'
import { FolderIcon, LockIcon } from './Icons'

interface PackPanelProps {
  entries: VaultEntry[]
  skills: SkillSummary[]
  /** Name remembered from the last pack; the user can change it. */
  sender: string
  onExport: (request: PackExportRequest) => Promise<PackExportResult | null>
  onPickPack: () => Promise<void>
  onOpenDirectory: (dir: string) => void
}

const MAX_SENDER_LEN = 40
const MAX_MESSAGE_LEN = 200

function toggle(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id]
}

export function PackPanel({
  entries,
  skills,
  sender: rememberedSender,
  onExport,
  onPickPack,
  onOpenDirectory
}: PackPanelProps) {
  const [pickedEntries, setPickedEntries] = useState<string[]>([])
  const [pickedSkills, setPickedSkills] = useState<string[]>([])
  const [sender, setSender] = useState(rememberedSender)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<PackExportResult | null>(null)
  const [dragOver, setDragOver] = useState(false)

  useEffect(() => {
    setSender(rememberedSender)
  }, [rememberedSender])

  // Something that was deleted while it was ticked must not travel in a pack.
  const entryIds = useMemo(() => new Set(entries.map((entry) => entry.id)), [entries])
  const ownSkills = useMemo(() => skills.filter((skill) => !skill.builtin), [skills])
  const skillSlugs = useMemo(() => new Set(ownSkills.map((skill) => skill.slug)), [ownSkills])
  const selectedEntries = useMemo(
    () => pickedEntries.filter((id) => entryIds.has(id)),
    [entryIds, pickedEntries]
  )
  const selectedSkills = useMemo(
    () => pickedSkills.filter((slug) => skillSlugs.has(slug)),
    [pickedSkills, skillSlugs]
  )
  const selectedEntrySet = useMemo(() => new Set(selectedEntries), [selectedEntries])
  const selectedSkillSet = useMemo(() => new Set(selectedSkills), [selectedSkills])

  const groups = useMemo(() => {
    const byTopic = new Map<string, VaultEntry[]>()
    for (const topic of extractTopics(entries)) byTopic.set(topic.name, [])
    for (const entry of entries) byTopic.get(entry.topic)?.push(entry)
    return Array.from(byTopic.entries()).filter(([, items]) => items.length > 0)
  }, [entries])

  const toggleGroup = (items: VaultEntry[]): void => {
    const ids = items.map((entry) => entry.id)
    const allPicked = ids.every((id) => selectedEntrySet.has(id))
    setPickedEntries((prev) =>
      allPicked
        ? prev.filter((id) => !ids.includes(id))
        : [...prev, ...ids.filter((id) => !prev.includes(id))]
    )
  }

  const handleExport = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const exported = await onExport({
        entryIds: selectedEntries,
        skillSlugs: selectedSkills,
        sender,
        message
      })
      setResult(exported)
    } finally {
      setBusy(false)
    }
  }

  const handleDragOver = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragOver) setDragOver(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false)
  }

  const nothingPicked = selectedEntries.length === 0 && selectedSkills.length === 0

  return (
    <section className="pack-section" aria-label="朋友能力包">
      <div>
        <h2 className="pack-h2">朋友「能力包」</h2>
        <p className="pack-sub">
          勾选经验、模板和专属 Skill，附一句留言，打包成一个 <span className="mono">.forgepack</span>{' '}
          文件发给朋友；收到朋友的能力包，拖进这个窗口任意位置就能拆。
        </p>
      </div>

      <div className="pack-grid">
        <div className="pack-panel">
          <div className="pack-panel-head">
            <span className="pack-panel-title">打包发给朋友</span>
            <div className="pack-panel-tools">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={entries.length === 0 && ownSkills.length === 0}
                onClick={() => {
                  setPickedEntries(entries.map((entry) => entry.id))
                  setPickedSkills(ownSkills.map((skill) => skill.slug))
                }}
              >
                全选
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={nothingPicked}
                onClick={() => {
                  setPickedEntries([])
                  setPickedSkills([])
                }}
              >
                清空
              </button>
            </div>
          </div>

          <div className="pack-panel-body">
            {groups.length === 0 && ownSkills.length === 0 ? (
              <div className="pack-hint">经验库还是空的，先去沉淀几条再回来打包。</div>
            ) : (
              <>
                {groups.length > 0 && (
                  <div className="pack-list" role="group" aria-label="要分享的经验">
                    {groups.map(([topic, items]) => {
                      const allPicked = items.every((entry) => selectedEntrySet.has(entry.id))
                      const somePicked = items.some((entry) => selectedEntrySet.has(entry.id))
                      return (
                        <div className="pack-group" key={topic}>
                          <label className="pack-row pack-group-row">
                            <input
                              type="checkbox"
                              checked={allPicked}
                              ref={(el) => {
                                if (el) el.indeterminate = !allPicked && somePicked
                              }}
                              onChange={() => toggleGroup(items)}
                            />
                            <span className="hash-mark">#</span>
                            <span className="pack-name">{topic}</span>
                            <span className="nav-meta num">{items.length}</span>
                          </label>
                          {items.map((entry) => (
                            <label className="pack-row" key={entry.id}>
                              <input
                                type="checkbox"
                                checked={selectedEntrySet.has(entry.id)}
                                onChange={() =>
                                  setPickedEntries((prev) => toggle(prev, entry.id))
                                }
                              />
                              <i className={`k-dot ${getKindInfo(entry.kind).dotClass}`} />
                              <span className="pack-name" title={entry.title}>
                                {entry.title}
                              </span>
                              {entry.privateNote && (
                                <span className="skill-tag">
                                  <LockIcon /> 私密备注不进包
                                </span>
                              )}
                              {entry.outdated && <span className="skill-tag">已失效</span>}
                            </label>
                          ))}
                        </div>
                      )
                    })}
                  </div>
                )}

                {ownSkills.length > 0 && (
                  <div className="pack-list" role="group" aria-label="要附带的专属 Skill">
                    {ownSkills.map((skill) => (
                      <label className="pack-row" key={skill.slug}>
                        <input
                          type="checkbox"
                          checked={selectedSkillSet.has(skill.slug)}
                          onChange={() => setPickedSkills((prev) => toggle(prev, skill.slug))}
                        />
                        <span className="pack-name" title={skill.description || skill.name}>
                          {skill.name}
                        </span>
                        <span className="pack-slug">{skill.slug}</span>
                        {skill.ok ? (
                          <span className="nav-meta num">{skill.entryCount} 条经验</span>
                        ) : (
                          <span className="skill-tag">读不了，不会打包</span>
                        )}
                      </label>
                    ))}
                  </div>
                )}

                <div className="pack-hint">
                  内置「经验管家」每台电脑自带，不用打包。「仅自己看」的私密备注不会进包；正文、模板文件和填空位里已填的内容会原样发出。
                </div>
              </>
            )}

            <div className="pack-fields">
              <label className="f-field">
                <span className="f-label">你的名字（可不填）</span>
                <input
                  className="f-input"
                  value={sender}
                  maxLength={MAX_SENDER_LEN}
                  placeholder="朋友看到是谁发的"
                  onChange={(event) => setSender(event.target.value)}
                />
              </label>
              <label className="f-field">
                <span className="f-label">附一句留言（可不填）</span>
                <input
                  className="f-input"
                  value={message}
                  maxLength={MAX_MESSAGE_LEN}
                  placeholder="例如：这几条我踩过坑，送你"
                  onChange={(event) => setMessage(event.target.value)}
                />
              </label>
            </div>

            <div className="pack-foot">
              <span className="num pack-count">
                已选 {selectedEntries.length} 条经验 · {selectedSkills.length} 个 Skill
              </span>
              <button
                type="button"
                className="btn btn-md btn-primary"
                disabled={busy || nothingPicked}
                onClick={() => {
                  void handleExport()
                }}
              >
                {busy ? '正在打包…' : '打包并保存…'}
              </button>
            </div>

            {result && (
              <div className="pack-result">
                <div className="agent-result-head">
                  <span>能力包已保存</span>
                  <span className="mono agent-result-path">{result.path}</span>
                </div>
                <div className="agent-counts num">
                  {result.entries} 条经验 · {result.skills} 个 Skill · 剥离{' '}
                  {result.strippedNotes} 条私密备注
                </div>
                {result.warnings.map((warning) => (
                  <div className="output-note" key={warning}>
                    {warning}
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenDirectory(result.dir)}
                  >
                    <FolderIcon />
                    <span>打开所在文件夹</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <section
          className={`pack-drop ${dragOver ? 'drag-over' : ''}`}
          aria-label="拆开朋友的能力包"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={(event) => {
            // The window itself opens the preview for a dropped pack; this only ends the highlight.
            event.preventDefault()
            setDragOver(false)
          }}
        >
          <div className="queue-title">拆开朋友的能力包</div>
          <div className="queue-hint">
            把朋友发来的 <span className="mono">.forgepack</span> 文件拖进这个窗口任意位置，或
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                void onPickPack()
              }}
            >
              选择文件…
            </button>
          </div>
          <ul className="pack-tips">
            <li>先预览：哪些是新增、哪些和本地重名，一目了然。</li>
            <li>重名可选「都保留」或「跳过」，你本地的内容绝不会被覆盖。</li>
            <li>导入的 Skill 在「专属 Skill」页，再点「一键同步」就能给你的 Agent 用。</li>
          </ul>
        </section>
      </div>
    </section>
  )
}
