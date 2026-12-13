import { useEffect } from 'react'
import { formatDateTime } from '@core/entryEdit'
import { getKindInfo } from '@core/format'
import type { TrashRecord } from '@core/types'

interface TrashModalProps {
  open: boolean
  records: TrashRecord[]
  onClose: () => void
  onRestore: (id: string) => void
  onOpenTrashDir: () => void
}

export function TrashModal({
  open,
  records,
  onClose,
  onRestore,
  onOpenTrashDir
}: TrashModalProps) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="overlay open"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="回收站">
        <div className="modal-head">
          <strong>回收站</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        {records.length === 0 ? (
          <div className="trash-empty">回收站是空的。删除的经验会先放在这里，随时可以恢复。</div>
        ) : (
          <div className="trash-list">
            {records.map((record) => {
              const info = getKindInfo(record.entry.kind)
              const deletedAt = formatDateTime(record.deletedAt)
              return (
                <div className="trash-row" key={record.entry.id}>
                  <div className="trash-main">
                    <div className="trash-title">
                      <span className="kind-tag">
                        <i className={`k-dot ${info.dotClass}`} />
                        {info.label}
                      </span>
                      <span>{record.entry.title}</span>
                    </div>
                    <div className="trash-meta">
                      {record.entry.topic}
                      {deletedAt ? ` · 删除于 ${deletedAt}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onRestore(record.entry.id)}
                  >
                    恢复
                  </button>
                </div>
              )
            })}
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="btn" onClick={onOpenTrashDir}>
            打开回收站目录
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  )
}
