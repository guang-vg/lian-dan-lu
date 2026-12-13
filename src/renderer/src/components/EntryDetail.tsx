import { useEffect, useRef, useState } from 'react'
import { getKindInfo, parseTemplateSegments } from '@core/format'
import { buildEntryDiff } from '@core/history'
import { isVarFilled, renderTemplateText } from '@core/template'
import type {
  EntryDiff,
  EntryPatch,
  EntryVersionDiff,
  GenerateResponse,
  GenerateResult,
  SaveFileResponse,
  TemplateVar,
  VaultEntry
} from '@core/types'
import { EntryForm } from './EntryForm'
import { CheckIcon, CopyIcon, FolderIcon, LockIcon, SaveIcon } from './Icons'

interface EntryDetailProps {
  entry: VaultEntry | null
  topics: string[]
  onNotify: (msg: string) => void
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
  onLoadVersion: (entryId: string, ver: string) => Promise<{ found: boolean; entry?: VaultEntry }>
  onRollback: (entryId: string, ver: string) => Promise<boolean>
}

type OutputState =
  | { kind: 'generate'; result: GenerateResult }
  | { kind: 'save'; dir: string; path: string; fileName: string; unfilled: string[] }

type CompareState =
  | { ver: string; status: 'loading' }
  | { ver: string; status: 'ready'; diff: EntryDiff }
  | { ver: string; status: 'missing' }
  | { ver: string; status: 'error'; message: string }

function userMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback
  const cleaned = err.message
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim()
  return cleaned || fallback
}

interface VersionCompareProps {
  compare: CompareState
  isCurrent: boolean
  currentVersion: string
  record?: EntryVersionDiff
  rolling: string | null
  onRollback: (ver: string) => void
  onClose: () => void
}

/** What one clicked version looks like next to the current content, plus the one-click rollback. */
function VersionCompare({
  compare,
  isCurrent,
  currentVersion,
  record,
  rolling,
  onRollback,
  onClose
}: VersionCompareProps) {
  const canRollback =
    !isCurrent && compare.status === 'ready' && compare.diff.sections.length > 0
  const subtitle = isCurrent
    ? ' · 当前版本'
    : compare.status === 'missing'
      ? ' · 改动摘要'
      : ` · 与当前 ${currentVersion} 的差异`

  return (
    <div className="evo-compare view-fade" key={compare.ver}>
      <div className="evo-compare-head">
        <span className="evo-compare-title">
          <span className="mono">{compare.ver}</span>
          <span>{subtitle}</span>
        </span>
        <div className="evo-compare-actions">
          {canRollback && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={rolling !== null}
              onClick={() => onRollback(compare.ver)}
            >
              {rolling === compare.ver ? '退回中…' : `退回 ${compare.ver}`}
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            收起
          </button>
        </div>
      </div>

      {compare.status === 'loading' && (
        <div className="evo-compare-note">正在读取这个版本的内容…</div>
      )}
      {compare.status === 'error' && (
        <div className="evo-compare-note error">{compare.message}</div>
      )}
      {compare.status === 'missing' && (
        <>
          {record && (record.del || record.add) && (
            <div className="evo-diff-box">
              <span className="diff-del">{record.del}</span>
              <span className="diff-add">{record.add}</span>
            </div>
          )}
          <div className="evo-compare-note">
            这个版本只留有改动摘要，没有完整内容快照，所以无法退回。
          </div>
        </>
      )}
      {compare.status === 'ready' &&
        (isCurrent ? (
          <div className="evo-compare-note">这就是当前正在用的版本，没有可退回的差异。</div>
        ) : compare.diff.sections.length === 0 ? (
          <div className="evo-compare-note">与当前版本内容完全一致，无需退回。</div>
        ) : (
          <>
            <div className="evo-compare-note">
              退回 {compare.ver} 会把当前内容改成下面这样（− 删除，+ 恢复）：
            </div>
            <div className="diff-view">
              {compare.diff.sections.map((section) => (
                <div className="diff-section" key={section.label}>
                  <div className="diff-section-label">
                    <span>{section.label}</span>
                    <span className="num">
                      −{section.removed} +{section.added}
                    </span>
                  </div>
                  {section.rows.map((row, idx) => (
                    <div className={`diff-row ${row.type}`} key={idx}>
                      <span className="diff-mark">
                        {row.type === 'del' ? '−' : row.type === 'add' ? '+' : row.type === 'gap' ? '⋯' : ''}
                      </span>
                      <span className="diff-text">{row.text}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </>
        ))}
    </div>
  )
}

function summarizeGenerate(result: GenerateResult): string {
  const parts: string[] = []
  if (result.created > 0) parts.push(`已生成 ${result.created} 个文件`)
  else if (result.outcomes.length > 0) parts.push('没有生成新文件')
  if (result.skipped > 0) parts.push(`${result.skipped} 个同名文件未覆盖`)
  if (result.failed > 0) parts.push(`${result.failed} 个文件未能生成`)
  if (parts.length === 0) parts.push('模板里没有可生成的文件')
  if (result.created > 0) parts.push('复用 +1')
  return parts.join(' · ')
}

function placeholderNote(unfilled: string[]): string {
  const tokens = unfilled.map((key) => `{{${key}}}`).join('、')
  return `有 ${unfilled.length} 个填空未填，文件里保留了 ${tokens} 占位，记得补上。`
}

export function EntryDetail({
  entry,
  topics,
  onNotify,
  onUpdateEntry,
  onSaveVars,
  onToggleOutdated,
  onDeleteEntry,
  onRecordReuse,
  onGenerate,
  onSaveFile,
  onOpenDirectory,
  onLoadVersion,
  onRollback
}: EntryDetailProps) {
  const [fileIdx, setFileIdx] = useState(0)
  const [diffIdx, setDiffIdx] = useState(0)
  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)
  const [vars, setVars] = useState<TemplateVar[]>(entry?.vars ?? [])
  const [varsDirty, setVarsDirty] = useState(false)
  const [varsStatus, setVarsStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [activeVar, setActiveVar] = useState<string | null>(null)
  const [flashTick, setFlashTick] = useState(0)
  const [busy, setBusy] = useState<'generate' | 'save' | null>(null)
  const [output, setOutput] = useState<OutputState | null>(null)
  const [compare, setCompare] = useState<CompareState | null>(null)
  const [rolling, setRolling] = useState<string | null>(null)
  const compareSeq = useRef(0)

  // Switching entries resets the whole detail view. Values typed into the fill-in fields are kept
  // while the same entry is re-read from disk, so a background save can never overwrite typing.
  useEffect(() => {
    setFileIdx(0)
    setDiffIdx(0)
    setCopied(false)
    setEditing(false)
    setVars(entry?.vars ?? [])
    setVarsDirty(false)
    setVarsStatus('idle')
    setActiveVar(null)
    setBusy(null)
    setOutput(null)
  }, [entry?.id])

  // A new version (an edit, a rollback or another entry) closes an open version comparison.
  useEffect(() => {
    compareSeq.current += 1
    setDiffIdx(0)
    setCompare(null)
    setRolling(null)
  }, [entry?.id, entry?.version])

  if (!entry) {
    return (
      <section className="detail-pane">
        <div className="empty-view">
          <h2>选择一条经验查看</h2>
          <p>使用键盘 ↑ / ↓ 键也可在列表中快速切换浏览。</p>
        </div>
      </section>
    )
  }

  const kindInfo = getKindInfo(entry.kind)
  const files = entry.files ?? []
  const hasFiles = files.length > 0
  const activeFile = hasFiles ? files[fileIdx] ?? files[0] : null

  if (editing) {
    return (
      <section className="detail-pane">
        <div className="doc-container view-fade" key={`edit-${entry.id}`}>
          <div className="doc-top">
            <div>
              <h1 className="doc-h1">编辑经验</h1>
              <p className="doc-sub">
                保存后立即写回本机经验库；「仅自己看」备注不会出现在可分享的内容里。
              </p>
            </div>
          </div>

          <EntryForm
            key={`form-${entry.id}-${fileIdx}`}
            mode="edit"
            entry={entry}
            fileIndex={fileIdx}
            contentLabel={activeFile ? `内容 · ${activeFile.name}` : undefined}
            initial={{
              title: entry.title,
              kind: entry.kind,
              topic: entry.topic,
              summary: entry.summary ?? '',
              content: activeFile ? activeFile.content : entry.body ?? '',
              privateNote: entry.privateNote ?? ''
            }}
            topics={topics}
            onSubmit={async (result) => {
              if (result.mode !== 'edit') return false
              const ok = await onUpdateEntry(entry.id, result.patch)
              if (ok) setEditing(false)
              return ok
            }}
            onCancel={() => setEditing(false)}
          />
        </div>
      </section>
    )
  }

  const rawContent = activeFile ? activeFile.content : entry.body ?? ''
  const renderedContent = renderTemplateText(rawContent, vars)
  const lineCount = Math.max(1, renderedContent.split('\n').length)
  const lineNumbers = Array.from({ length: lineCount }, (_, idx) => idx + 1).join('\n')
  const segments = parseTemplateSegments(rawContent, vars)
  const history = entry.history ?? []
  const activeDiff = history[diffIdx] ?? history[0]

  const handleVarChange = (index: number, value: string) => {
    setVars((prev) => prev.map((item, idx) => (idx === index ? { ...item, value } : item)))
    setVarsDirty(true)
    setVarsStatus('idle')
    setFlashTick((tick) => tick + 1)
  }

  const commitVars = async () => {
    if (!varsDirty) return
    setVarsStatus('saving')
    const ok = await onSaveVars(entry.id, vars)
    if (ok) {
      setVarsDirty(false)
      setVarsStatus('saved')
    } else {
      setVarsStatus('error')
    }
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(renderedContent)
    } catch {
      onNotify('复制失败，请手动选中文本复制')
      return
    }
    setCopied(true)
    onNotify(vars.length > 0 ? '已复制（填空已替换）· 复用 +1' : '已复制 · 复用 +1')
    onRecordReuse(entry.id)
    setTimeout(() => setCopied(false), 1100)
  }

  const handleSaveFile = async () => {
    if (busy) return
    setBusy('save')
    try {
      const res = await onSaveFile(entry.id, hasFiles ? fileIdx : undefined, vars)
      if (res.cancelled || !res.path) return
      setOutput({
        kind: 'save',
        dir: res.dir ?? '',
        path: res.path,
        fileName: res.fileName ?? '',
        unfilled: res.unfilled ?? []
      })
      onNotify(`已保存「${res.fileName}」· 复用 +1`)
    } finally {
      setBusy(null)
    }
  }

  const handleGenerate = async () => {
    if (busy) return
    setBusy('generate')
    try {
      const res = await onGenerate(entry.id, vars)
      if (res.cancelled || !res.result) return
      setOutput({ kind: 'generate', result: res.result })
      onNotify(summarizeGenerate(res.result))
    } finally {
      setBusy(null)
    }
  }

  /** Click a version to see what it looks like next to the current content; click again to close. */
  const openCompare = async (idx: number): Promise<void> => {
    const record = history[idx]
    if (!record) return
    setDiffIdx(idx)
    if (compare?.ver === record.ver) {
      compareSeq.current += 1
      setCompare(null)
      return
    }

    const seq = ++compareSeq.current
    setCompare({ ver: record.ver, status: 'loading' })
    try {
      const res = await onLoadVersion(entry.id, record.ver)
      if (seq !== compareSeq.current) return
      setCompare(
        res.found && res.entry
          ? { ver: record.ver, status: 'ready', diff: buildEntryDiff(entry, res.entry) }
          : { ver: record.ver, status: 'missing' }
      )
    } catch (err) {
      if (seq !== compareSeq.current) return
      setCompare({
        ver: record.ver,
        status: 'error',
        message: userMessage(err, '读取这个版本失败')
      })
    }
  }

  const handleRollback = async (ver: string): Promise<void> => {
    if (rolling) return
    setRolling(ver)
    try {
      await onRollback(entry.id, ver)
    } finally {
      setRolling(null)
    }
  }

  const outputTitle =
    output?.kind === 'generate' ? summarizeGenerate(output.result) : output ? `已保存 ${output.fileName}` : ''
  const outputDir = output?.kind === 'generate' ? output.result.targetDir : output?.dir ?? ''
  const outputUnfilled =
    output?.kind === 'generate' ? output.result.unfilled : output?.unfilled ?? []

  return (
    <section className="detail-pane">
      <div className="doc-container view-fade" key={entry.id}>
        <div className="doc-top">
          <div>
            <h1 className="doc-h1">{entry.title}</h1>
            <p className="doc-sub">{entry.summary}</p>
          </div>
          <div className="doc-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(true)}>
              编辑
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => onToggleOutdated(entry)}>
              {entry.outdated ? '恢复生效' : '标为失效'}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => onDeleteEntry(entry)}>
              删除
            </button>
          </div>
        </div>

        <div className="prop-table">
          <div className="prop-key">分类与专题</div>
          <div className="prop-val">
            <span className="kind-tag">
              <i className={`k-dot ${kindInfo.dotClass}`} />
              {kindInfo.label}
            </span>
            <span style={{ color: 'var(--border-strong)' }}>/</span>
            <span>{entry.topic}</span>
            {entry.outdated && (
              <span style={{ color: 'var(--signal-danger)', fontWeight: 500 }}>
                · 已失效（Agent 将自动跳过）
              </span>
            )}
          </div>

          <div className="prop-key">复利记录</div>
          <div className="prop-val num">
            <span className="mono">{entry.version}</span>
            <span style={{ color: 'var(--ink-3)' }}>·</span>
            <span>避坑复用 {entry.hits} 次</span>
            <span style={{ color: 'var(--ink-3)' }}>·</span>
            <span style={{ color: 'var(--ink-3)' }}>更新于 {entry.updated}</span>
          </div>

          {vars.length > 0 && (
            <>
              <div className="prop-key">填空变量</div>
              <div className="prop-val">
                <div className="var-inline-grid">
                  {vars.map((v, idx) => (
                    <label
                      className={`var-chip ${isVarFilled(v) ? '' : 'empty'}`}
                      key={`${v.key}-${idx}`}
                    >
                      <span className="var-chip-k">{v.key}</span>
                      <input
                        className="var-chip-in"
                        value={v.value}
                        placeholder="未填"
                        aria-label={`填空变量：${v.key}`}
                        onChange={(event) => handleVarChange(idx, event.target.value)}
                        onFocus={() => setActiveVar(v.key)}
                        onBlur={() => {
                          setActiveVar(null)
                          void commitVars()
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur()
                        }}
                      />
                    </label>
                  ))}
                  {varsStatus !== 'idle' && (
                    <span className={`var-status ${varsStatus === 'error' ? 'error' : ''}`}>
                      {varsStatus === 'saving'
                        ? '保存中…'
                        : varsStatus === 'saved'
                          ? '已自动保存'
                          : '保存失败，请重试'}
                    </span>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="editor-surface">
          <div className="editor-tabs">
            <div className="editor-tab-list">
              {hasFiles ? (
                files.map((file, idx) => (
                  <button
                    key={file.name}
                    type="button"
                    className={`ed-tab ${idx === fileIdx ? 'active' : ''}`}
                    onClick={() => setFileIdx(idx)}
                  >
                    {file.name}
                  </button>
                ))
              ) : (
                <button type="button" className="ed-tab active">
                  {entry.kind === 'doc' ? 'template.md' : 'rule.md'}
                </button>
              )}
            </div>
            <div className="ed-actions">
              <button type="button" className="btn btn-sm" onClick={handleCopy}>
                {copied ? <CheckIcon /> : <CopyIcon />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
              <button type="button" className="btn btn-sm" onClick={handleSaveFile} disabled={busy !== null}>
                <SaveIcon />
                <span>{busy === 'save' ? '保存中…' : hasFiles ? '保存此文件' : '保存文件'}</span>
              </button>
              {hasFiles && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={handleGenerate}
                  disabled={busy !== null}
                >
                  <span>{busy === 'generate' ? '生成中…' : '生成到目录'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="code-viewport">
            <div className="line-nums num">{lineNumbers}</div>
            <div className="code-lines">
              {segments.map((seg, idx) =>
                seg.isVar ? (
                  <span
                    key={`${seg.key ?? 'var'}-${idx}-${seg.key === activeVar ? flashTick : 0}`}
                    className={`v-hl ${seg.unfilled ? 'unfilled' : ''} ${
                      seg.key === activeVar ? 'pulse' : ''
                    }`}
                  >
                    {seg.text}
                  </span>
                ) : (
                  <span key={`txt-${idx}`}>{seg.text}</span>
                )
              )}
            </div>
          </div>
        </div>

        {output && (
          <div className="output-panel view-fade" role="status">
            <div className="output-head">
              <strong>{outputTitle}</strong>
              <div className="output-actions">
                {outputDir && (
                  <button type="button" className="btn btn-sm" onClick={() => onOpenDirectory(outputDir)}>
                    <FolderIcon />
                    <span>打开文件夹</span>
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOutput(null)}>
                  知道了
                </button>
              </div>
            </div>
            {outputDir && (
              <div className="output-path mono" title={outputDir}>
                {outputDir}
              </div>
            )}
            {output.kind === 'generate' && (
              <ul className="output-list">
                {output.result.outcomes.map((outcome, idx) => (
                  <li className={`output-row ${outcome.status}`} key={`${outcome.name}-${idx}`}>
                    <i className={`out-dot ${outcome.status}`} />
                    <span className="mono output-name">{outcome.name}</span>
                    <span className="output-reason">
                      {outcome.status === 'created' ? '已生成' : outcome.reason}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {outputUnfilled.length > 0 && (
              <div className="output-note">{placeholderNote(outputUnfilled)}</div>
            )}
          </div>
        )}

        {entry.privateNote && (
          <div className="private-note">
            <LockIcon />
            <span>
              <strong>仅自己看：</strong>
              {entry.privateNote}
            </span>
          </div>
        )}

        {history.length > 0 && (
          <div className="evo-section">
            <div className="evo-head">
              <span className="evo-title">版本演进记录（点击任意版本对比改动，可一键退回）</span>
            </div>
            <div className="evo-rows">
              {history.map((item, idx) => (
                <button
                  key={`${item.ver}-${idx}`}
                  type="button"
                  className={`evo-row ${idx === diffIdx ? 'active' : ''}`}
                  onClick={() => void openCompare(idx)}
                >
                  <span className="mono" style={{ fontWeight: 600 }}>
                    {item.ver}
                  </span>
                  <span className="mono num" style={{ color: 'var(--ink-3)' }}>
                    {item.date}
                  </span>
                  <span style={{ color: 'var(--ink-2)' }}>{item.note}</span>
                  <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                    {item.ver === entry.version
                      ? '当前版本'
                      : compare?.ver === item.ver
                        ? '收起'
                        : '对比'}
                  </span>
                </button>
              ))}
            </div>
            {compare ? (
              <VersionCompare
                compare={compare}
                isCurrent={compare.ver === entry.version}
                currentVersion={entry.version}
                record={history.find((item) => item.ver === compare.ver)}
                rolling={rolling}
                onRollback={(ver) => {
                  void handleRollback(ver)
                }}
                onClose={() => {
                  compareSeq.current += 1
                  setCompare(null)
                }}
              />
            ) : (
              activeDiff &&
              activeDiff.add && (
                <div className="evo-diff-box">
                  <span className="diff-del">{activeDiff.del}</span>
                  <span className="diff-add">{activeDiff.add}</span>
                </div>
              )
            )}
          </div>
        )}
      </div>
    </section>
  )
}
