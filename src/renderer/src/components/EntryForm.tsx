import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { applyEntryPatch, validateEntryDraft } from '@core/entryEdit'
import type { EntryDraft, EntryKind, EntryPatch, VaultEntry } from '@core/types'
import { LockIcon } from './Icons'

export interface EntryFormValues {
  title: string
  kind: EntryKind
  topic: string
  summary: string
  content: string
  privateNote: string
}

export type EntryFormResult =
  | { mode: 'create'; draft: EntryDraft }
  | { mode: 'edit'; patch: EntryPatch }

interface EntryFormProps {
  mode: 'create' | 'edit'
  initial: EntryFormValues
  /** The entry being edited; required in edit mode so the patch is validated against real data. */
  entry?: VaultEntry
  fileIndex?: number
  contentLabel?: string
  topics: string[]
  onSubmit: (result: EntryFormResult) => Promise<boolean>
  onCancel: () => void
}

const KIND_OPTIONS: Array<{ value: EntryKind; label: string }> = [
  { value: 'pitfall', label: '踩坑法则' },
  { value: 'template', label: '代码 / 多文件模板' },
  { value: 'doc', label: '文档 / 学习模板' }
]

export function EntryForm({
  mode,
  initial,
  entry,
  fileIndex,
  contentLabel,
  topics,
  onSubmit,
  onCancel
}: EntryFormProps) {
  const [values, setValues] = useState<EntryFormValues>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const formId = useId()
  const topicListId = `${formId}-topics`

  const hasFiles = (entry?.files?.length ?? 0) > 0

  const setField = <K extends keyof EntryFormValues>(key: K, value: EntryFormValues[K]) => {
    setValues((prev) => ({ ...prev, [key]: value }))
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return

    const validation = validateEntryDraft({
      title: values.title,
      kind: values.kind,
      topic: values.topic,
      summary: values.summary,
      body: hasFiles ? (values.content.trim() ? values.content : '') : values.content,
      privateNote: values.privateNote
    })
    const nextErrors: Record<string, string> = {}
    if (validation.errors.title) nextErrors.title = validation.errors.title
    if (validation.errors.topic) nextErrors.topic = validation.errors.topic
    if (validation.errors.summary) nextErrors.summary = validation.errors.summary
    if (validation.errors.body) nextErrors.body = validation.errors.body
    setErrors(nextErrors)
    setFormError(null)
    if (Object.keys(nextErrors).length > 0) return

    let result: EntryFormResult | null = null
    if (mode === 'create') {
      result = { mode: 'create', draft: validation.draft }
    } else if (entry) {
      const patch: EntryPatch = {
        title: values.title,
        kind: values.kind,
        topic: values.topic,
        summary: values.summary,
        privateNote: values.privateNote,
        ...(hasFiles
          ? { fileIndex: fileIndex ?? 0, fileContent: values.content }
          : { body: values.content })
      }
      const applied = applyEntryPatch(entry, patch)
      if (applied.ok) {
        result = { mode: 'edit', patch }
      } else {
        setFormError(applied.error ?? '修改内容无效')
        return
      }
    }

    if (!result) return
    setSaving(true)
    try {
      await onSubmit(result)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="form-stack" onSubmit={handleSubmit} noValidate>
      <div className="f-field">
        <label className="f-label" htmlFor={`${formId}-title`}>
          标题
        </label>
        <input
          id={`${formId}-title`}
          className="f-input"
          value={values.title}
          onChange={(event) => setField('title', event.target.value)}
          placeholder="一句话写清踩坑点或模板名称"
          autoFocus
        />
        {errors.title && <div className="f-err">{errors.title}</div>}
      </div>

      <div className="f-row">
        <div className="f-field">
          <label className="f-label" htmlFor={`${formId}-kind`}>
            类型
          </label>
          <select
            id={`${formId}-kind`}
            className="f-select"
            value={values.kind}
            onChange={(event) => setField('kind', event.target.value as EntryKind)}
          >
            {KIND_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="f-field">
          <label className="f-label" htmlFor={`${formId}-topic`}>
            专题
          </label>
          <input
            id={`${formId}-topic`}
            className="f-input"
            list={topicListId}
            value={values.topic}
            onChange={(event) => setField('topic', event.target.value)}
            placeholder="选择已有专题或直接新建"
          />
          <datalist id={topicListId}>
            {topics.map((topic) => (
              <option key={topic} value={topic} />
            ))}
          </datalist>
          {errors.topic && <div className="f-err">{errors.topic}</div>}
        </div>
      </div>

      <div className="f-field">
        <label className="f-label" htmlFor={`${formId}-summary`}>
          一句话摘要（可选）
        </label>
        <input
          id={`${formId}-summary`}
          className="f-input"
          value={values.summary}
          onChange={(event) => setField('summary', event.target.value)}
          placeholder="留空则自动取内容的第一行"
        />
        {errors.summary && <div className="f-err">{errors.summary}</div>}
      </div>

      <div className="f-field">
        <label className="f-label" htmlFor={`${formId}-content`}>
          {contentLabel ?? '内容'}
        </label>
        <textarea
          id={`${formId}-content`}
          className="f-area"
          rows={mode === 'create' ? 8 : 10}
          value={values.content}
          onChange={(event) => setField('content', event.target.value)}
          placeholder="写下你和 Agent 下次都应直接遵守或套用的做法"
        />
        {errors.body && <div className="f-err">{errors.body}</div>}
      </div>

      <div className="f-field">
        <label className="f-label" htmlFor={`${formId}-note`}>
          <LockIcon />
          私密备注（仅自己看）
        </label>
        <textarea
          id={`${formId}-note`}
          className="f-area f-area-sm"
          rows={2}
          value={values.privateNote}
          onChange={(event) => setField('privateNote', event.target.value)}
          placeholder="只存在你的电脑里；打包发给朋友时会自动隐藏"
        />
      </div>

      {formError && <div className="f-err">{formError}</div>}

      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={saving}>
          取消
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? '保存中…' : mode === 'create' ? '存入经验库' : '保存修改'}
        </button>
      </div>
    </form>
  )
}
