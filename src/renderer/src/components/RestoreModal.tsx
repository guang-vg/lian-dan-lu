import { useEffect } from 'react'
import { formatDateTime } from '@core/entryEdit'
import type { BackupPreview, BackupRestoreResult } from '@core/types'

interface RestoreModalProps {
  open: boolean
  preview: BackupPreview | null
  /** Set once the vault was replaced; the dialog then shows what was restored. */
  result: BackupRestoreResult | null
  busy: boolean
  onConfirm: () => void
  onClose: () => void
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function counts(entries: number, skills: number, inbox: number, queue: number, trash?: number): string {
  const parts = [`${entries} 条经验`, `${skills} 个 Skill`, `收件箱草稿 ${inbox}`, `待消化 ${queue}`]
  if (trash !== undefined) parts.push(`回收站 ${trash}`)
  return parts.join(' · ')
}

export function RestoreModal({
  open,
  preview,
  result,
  busy,
  onConfirm,
  onClose
}: RestoreModalProps) {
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
  const created = formatDateTime(preview.createdAt)

  return (
    <div
      className="overlay open"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className="modal-card restore-modal" role="dialog" aria-modal="true" aria-label="从备份恢复">
        <div className="modal-head">
          <strong>{result ? '已从备份恢复' : '从备份恢复'}</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            关闭
          </button>
        </div>

        {result ? (
          <>
            <div className="pack-counts num">
              经验库里现在是备份里的 {result.entries} 条经验、{result.skills} 个 Skill。
            </div>
            <div className="output-note">
              恢复前的经验库没有丢，已自动另存一份：<span className="mono">{result.safetyPath}</span>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                完成
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="pack-meta">
              <span className="mono">{preview.fileName}</span>
              <span>
                {created ? `备份于 ${created} · ` : ''}
                {formatSize(preview.bytes)}
              </span>
            </div>

            <div className="restore-compare">
              <div className="restore-col">
                <div className="skill-section-title">备份里有</div>
                <div className="num">
                  {counts(
                    preview.entries,
                    preview.skills,
                    preview.inbox,
                    preview.queue,
                    preview.trash
                  )}
                </div>
              </div>
              <div className="restore-col">
                <div className="skill-section-title">现在的经验库</div>
                <div className="num">
                  {counts(
                    preview.currentEntries,
                    preview.currentSkills,
                    preview.currentInbox,
                    preview.currentQueue
                  )}
                </div>
              </div>
            </div>

            <div className="output-note">
              恢复会用备份里的内容替换现在的经验库。替换之前，会先把现在的经验库自动另存一份备份，所以不会丢东西。
            </div>

            <div className="form-actions">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy}>
                {busy ? '正在恢复…' : '恢复（先自动备份）'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
