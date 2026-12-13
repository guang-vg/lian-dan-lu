import { useEffect, useState } from 'react'
import {
  getKindInfo,
  interpolatePlainText,
  parseTemplateSegments
} from '@core/format'
import type { EntryPatch, VaultEntry } from '@core/types'
import { EntryForm } from './EntryForm'
import { CheckIcon, CopyIcon, LockIcon } from './Icons'

interface EntryDetailProps {
  entry: VaultEntry | null
  topics: string[]
  onNotify: (msg: string) => void
  onUpdateEntry: (id: string, patch: EntryPatch) => Promise<boolean>
  onToggleOutdated: (entry: VaultEntry) => void
  onDeleteEntry: (entry: VaultEntry) => void
}

export function EntryDetail({
  entry,
  topics,
  onNotify,
  onUpdateEntry,
  onToggleOutdated,
  onDeleteEntry
}: EntryDetailProps) {
  const [fileIdx, setFileIdx] = useState(0)
  const [diffIdx, setDiffIdx] = useState(0)
  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    setFileIdx(0)
    setDiffIdx(0)
    setCopied(false)
    setEditing(false)
  }, [entry?.id])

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
  const lineCount = Math.max(1, rawContent.split('\n').length)
  const lineNumbers = Array.from({ length: lineCount }, (_, idx) => idx + 1).join('\n')
  const segments = parseTemplateSegments(rawContent, entry.vars)
  const history = entry.history ?? []
  const activeDiff = history[diffIdx] ?? history[0]

  const handleCopy = async () => {
    const text = interpolatePlainText(rawContent, entry.vars)
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      onNotify('已复制当前内容到剪贴板')
      setTimeout(() => setCopied(false), 1100)
    } catch {
      onNotify('复制失败，请手动选中文本复制')
    }
  }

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

          {entry.vars && entry.vars.length > 0 && (
            <>
              <div className="prop-key">填空变量</div>
              <div className="prop-val">
                <div className="var-inline-grid">
                  {entry.vars.map((v) => (
                    <span className="var-chip" key={v.key}>
                      <span className="var-chip-k">{v.key}</span>
                      <span className="var-chip-v">{v.value}</span>
                    </span>
                  ))}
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
            </div>
          </div>

          <div className="code-viewport">
            <div className="line-nums num">{lineNumbers}</div>
            <div className="code-lines">
              {segments.map((seg, idx) =>
                seg.isVar ? (
                  <span key={`${seg.key ?? 'var'}-${idx}`} className="v-hl">
                    {seg.text}
                  </span>
                ) : (
                  <span key={`txt-${idx}`}>{seg.text}</span>
                )
              )}
            </div>
          </div>
        </div>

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
              <span className="evo-title">版本演进记录（点击任意版本查看改动对比）</span>
            </div>
            <div className="evo-rows">
              {history.map((item, idx) => (
                <button
                  key={item.ver}
                  type="button"
                  className={`evo-row ${idx === diffIdx ? 'active' : ''}`}
                  onClick={() => setDiffIdx(idx)}
                >
                  <span className="mono" style={{ fontWeight: 600 }}>
                    {item.ver}
                  </span>
                  <span className="mono num" style={{ color: 'var(--ink-3)' }}>
                    {item.date}
                  </span>
                  <span style={{ color: 'var(--ink-2)' }}>{item.note}</span>
                  <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                    {idx === diffIdx ? '查看中' : '对比'}
                  </span>
                </button>
              ))}
            </div>
            {activeDiff && activeDiff.add && (
              <div className="evo-diff-box">
                <span className="diff-del">{activeDiff.del}</span>
                <span className="diff-add">{activeDiff.add}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
