import { useEffect } from 'react'
import type { EntryDraft } from '@core/types'
import { EntryForm } from './EntryForm'

interface NewEntryModalProps {
  open: boolean
  topics: string[]
  defaultTopic: string
  onClose: () => void
  onCreate: (draft: EntryDraft) => Promise<boolean>
}

export function NewEntryModal({
  open,
  topics,
  defaultTopic,
  onClose,
  onCreate
}: NewEntryModalProps) {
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
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="新建经验条目">
        <div className="modal-head">
          <strong>新建经验条目</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        <EntryForm
          mode="create"
          topics={topics}
          initial={{
            title: '',
            kind: 'pitfall',
            topic: defaultTopic,
            summary: '',
            content: '',
            privateNote: ''
          }}
          onSubmit={async (result) => {
            if (result.mode !== 'create') return false
            const ok = await onCreate(result.draft)
            if (ok) onClose()
            return ok
          }}
          onCancel={onClose}
        />
      </div>
    </div>
  )
}
