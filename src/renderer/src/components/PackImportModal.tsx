import { useEffect, useState } from 'react'
import { formatDateTime } from '@core/entryEdit'
import type {
  PackConflictPolicy,
  PackImportOutcome,
  PackImportResult,
  PackItemStatus,
  PackPreview
} from '@core/types'

interface PackImportModalProps {
  open: boolean
  preview: PackPreview | null
  /** Set once the pack was merged; the modal then shows what happened to every item. */
  result: PackImportResult | null
  busy: boolean
  onImport: (policy: PackConflictPolicy) => void
  onClose: () => void
}

/** Dot and text color of one preview row; `new` uses the plain green dot. */
const STATUS_CLASS: Record<PackItemStatus, string> = {
  new: '',
  same: 'unchanged',
  conflict: 'skipped',
  invalid: 'failed'
}

const STATUS_LABEL: Record<PackItemStatus, string> = {
  new: '新增',
  same: '本地已有',
  conflict: '与本地重名',
  invalid: '无法识别'
}

const OUTCOME_LABEL: Record<PackImportOutcome['status'], string> = {
  imported: '已导入',
  skipped: '未导入',
  failed: '失败'
}

function previewNote(status: PackItemStatus, reason?: string): string {
  if (status === 'invalid') return `${STATUS_LABEL.invalid}：${reason ?? '内容读不懂'}`
  return reason ? `${STATUS_LABEL[status]} · ${reason}` : STATUS_LABEL[status]
}

export function PackImportModal({
  open,
  preview,
  result,
  busy,
  onImport,
  onClose
}: PackImportModalProps) {
  const [policy, setPolicy] = useState<PackConflictPolicy>('skip')

  // Every pack starts from the cautious choice; the user sees both options before importing.
  useEffect(() => {
    setPolicy('skip')
  }, [preview?.filePath])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose, open])

  if (!open || !preview) return null

  const conflicts = preview.conflictEntries + preview.conflictSkills
  const alreadyHere = preview.sameEntries + preview.sameSkills
  const unreadable = preview.invalidEntries + preview.invalidSkills
  const importable = preview.newEntries + preview.newSkills + conflicts
  const created = formatDateTime(preview.createdAt)

  return (
    <div
      className="overlay open"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="modal-card pack-modal"
        role="dialog"
        aria-modal="true"
        aria-label="拆开能力包"
      >
        <div className="modal-head">
          <strong>{result ? '能力包已拆开' : '拆开能力包'}</strong>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            disabled={busy}
          >
            关闭
          </button>
        </div>

        {result ? (
          <>
            <div className="pack-modal-body">
              <div className="pack-counts num">
                已导入 {result.importedEntries} 条经验 · {result.importedSkills} 个 Skill · 未导入{' '}
                {result.skipped} · 失败 {result.failed}
              </div>
              <ul className="output-list pack-items pack-items-tall">
                {result.outcomes.map((outcome, idx) => (
                  <li className={`output-row ${outcome.status}`} key={`${outcome.kind}-${idx}`}>
                    <i className={`out-dot ${outcome.status}`} />
                    <span className="pack-item-name">{outcome.name}</span>
                    <span className="output-reason">
                      {OUTCOME_LABEL[outcome.status]}
                      {outcome.reason ? ` · ${outcome.reason}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                完成
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="pack-modal-body">
              <div className="pack-meta">
                <span className="mono">{preview.fileName}</span>
                <span>
                  {preview.sender ? `来自 ${preview.sender}` : '没有署名'}
                  {created ? ` · 打包于 ${created}` : ''}
                </span>
              </div>
              {preview.message && <div className="pack-message">「{preview.message}」</div>}

              <div className="pack-counts num">
                新增 {preview.newEntries} 条经验 · 附带 {preview.newSkills} 个 Skill
                {alreadyHere > 0 ? ` · 本地已有 ${alreadyHere}` : ''}
                {conflicts > 0 ? ` · 重名 ${conflicts}` : ''}
                {unreadable > 0 ? ` · 无法识别 ${unreadable}` : ''}
              </div>

              {preview.strippedNotes > 0 && (
                <div className="output-note">
                  包里有 {preview.strippedNotes} 条「仅自己看」的私密备注，已自动丢弃，不会导入。
                </div>
              )}

              {conflicts > 0 ? (
                <fieldset className="pack-policy">
                  <legend>有 {conflicts} 项和本地重名，怎么处理？</legend>
                  <label className={`pack-policy-option ${policy === 'skip' ? 'on' : ''}`}>
                    <input
                      type="radio"
                      name="pack-policy"
                      value="skip"
                      checked={policy === 'skip'}
                      onChange={() => setPolicy('skip')}
                    />
                    <span>
                      <strong>跳过</strong>本地那条原样不动，包里这条不导入
                    </span>
                  </label>
                  <label className={`pack-policy-option ${policy === 'keep-both' ? 'on' : ''}`}>
                    <input
                      type="radio"
                      name="pack-policy"
                      value="keep-both"
                      checked={policy === 'keep-both'}
                      onChange={() => setPolicy('keep-both')}
                    />
                    <span>
                      <strong>都保留</strong>本地那条不动，包里这条另存为新的一条 / 新技能名
                    </span>
                  </label>
                  <div className="pack-policy-note">
                    两种做法都不会覆盖或删除你本地的任何内容；下面标着「与本地重名」的就是这{' '}
                    {conflicts} 项。
                  </div>
                </fieldset>
              ) : (
                <div className="pack-policy-note">
                  包里没有和本地重名的内容，可以直接导入。
                </div>
              )}

              {preview.entries.length === 0 && preview.skills.length === 0 ? (
                <div className="trash-empty">这个能力包是空的，里面没有可导入的内容。</div>
              ) : (
                <div className="pack-preview-lists">
                  {preview.entries.length > 0 && (
                    <div>
                      <div className="skill-section-title">
                        经验（{preview.entries.length} 条）
                      </div>
                      <ul className="output-list pack-items">
                        {preview.entries.map((entry, idx) => (
                          <li
                            className={`output-row pack-item ${STATUS_CLASS[entry.status]}`}
                            key={`${entry.id}-${idx}`}
                          >
                            <i className={`out-dot ${STATUS_CLASS[entry.status]}`} />
                            <span className="pack-item-name">{entry.title}</span>
                            {entry.topic && <span className="pack-item-meta">{entry.topic}</span>}
                            <span className="output-reason">
                              {previewNote(entry.status, entry.reason)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {preview.skills.length > 0 && (
                    <div>
                      <div className="skill-section-title">
                        Skill（{preview.skills.length} 个）
                      </div>
                      <ul className="output-list pack-items">
                        {preview.skills.map((skill, idx) => (
                          <li
                            className={`output-row pack-item ${STATUS_CLASS[skill.status]}`}
                            key={`${skill.slug}-${idx}`}
                          >
                            <i className={`out-dot ${STATUS_CLASS[skill.status]}`} />
                            <span className="pack-item-name">{skill.name}</span>
                            {skill.files > 0 && (
                              <span className="pack-item-meta num">{skill.files} 个文件</span>
                            )}
                            <span className="output-reason">
                              {previewNote(skill.status, skill.reason)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="form-actions">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || importable === 0}
                onClick={() => onImport(policy)}
              >
                {busy
                  ? '正在导入…'
                  : importable > 0
                    ? `导入（${importable} 项）`
                    : '没有可导入的内容'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
