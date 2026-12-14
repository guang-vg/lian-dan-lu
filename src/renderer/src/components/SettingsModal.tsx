import { useEffect, useState } from 'react'
import type { SettingsPatch, VaultSettings } from '@core/types'

interface SettingsModalProps {
  open: boolean
  settings: VaultSettings
  /** Resolves to an error message when the settings were refused, or to null when they were saved. */
  onSave: (patch: SettingsPatch) => Promise<string | null>
  onClose: () => void
}

const REMINDER_OPTIONS = [
  { value: 0, label: '关闭' },
  { value: 5, label: '每新攒 5 条' },
  { value: 10, label: '每新攒 10 条' },
  { value: 20, label: '每新攒 20 条' },
  { value: 50, label: '每新攒 50 条' }
]

export function SettingsModal({ open, settings, onSave, onClose }: SettingsModalProps) {
  const [interval, setIntervalValue] = useState(settings.backupReminderInterval)
  const [repo, setRepo] = useState(settings.updateRepo)
  const [mirror, setMirror] = useState(settings.mirrorPrefix)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setIntervalValue(settings.backupReminderInterval)
    setRepo(settings.updateRepo)
    setMirror(settings.mirrorPrefix)
    setError('')
  }, [open, settings])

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

  if (!open) return null

  // A value stored by an older version is shown as it is instead of silently jumping to another.
  const options = REMINDER_OPTIONS.some((option) => option.value === interval)
    ? REMINDER_OPTIONS
    : [...REMINDER_OPTIONS, { value: interval, label: `每新攒 ${interval} 条` }].sort(
        (a, b) => a.value - b.value
      )

  const handleSave = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    const message = await onSave({
      backupReminderInterval: interval,
      updateRepo: repo,
      mirrorPrefix: mirror
    })
    setBusy(false)
    if (message === null) onClose()
    else setError(message)
  }

  return (
    <div
      className="overlay open"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="设置">
        <div className="modal-head">
          <strong>设置</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            关闭
          </button>
        </div>

        <div className="form-stack">
          <label className="f-field">
            <span className="f-label">备份提醒</span>
            <select
              className="f-select"
              value={interval}
              onChange={(event) => {
                setIntervalValue(Number(event.target.value))
                setError('')
              }}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <span className="f-help">新攒够这么多条经验后，轻声提醒你备份一次。</span>
          </label>

          <label className="f-field">
            <span className="f-label">更新来源（你的 GitHub 发布页）</span>
            <input
              className="f-input"
              value={repo}
              placeholder="例如：https://github.com/你的用户名/炼丹炉/releases"
              onChange={(event) => {
                setRepo(event.target.value)
                setError('')
              }}
            />
            <span className="f-help">
              「检查更新」会去这里看有没有新版本；留空就不检查。
            </span>
          </label>

          <label className="f-field">
            <span className="f-label">国内加速地址（可不填）</span>
            <input
              className="f-input"
              value={mirror}
              placeholder="https://…（服务商给的网址前缀）"
              onChange={(event) => {
                setMirror(event.target.value)
                setError('')
              }}
            />
            <span className="f-help">
              填了以后，下载新版会先走这个地址；不填就直接从 GitHub 下载。
            </span>
          </label>

          {error && <div className="f-err">{error}</div>}
        </div>

        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              void handleSave()
            }}
          >
            {busy ? '正在保存…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
