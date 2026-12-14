import { useEffect } from 'react'
import { formatDateTime } from '@core/entryEdit'
import type { UpdateCheck } from '@core/types'

interface UpdateModalProps {
  open: boolean
  checking: boolean
  result: UpdateCheck | null
  onRetry: () => void
  /** Open a download address in the browser. */
  onOpenUrl: (url: string) => void
  onClose: () => void
}

function formatSize(bytes: number): string {
  if (bytes <= 0) return ''
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function UpdateModal({
  open,
  checking,
  result,
  onRetry,
  onOpenUrl,
  onClose
}: UpdateModalProps) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !checking) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [checking, onClose, open])

  if (!open) return null

  return (
    <div
      className="overlay open"
      onClick={(event) => {
        if (event.target === event.currentTarget && !checking) onClose()
      }}
    >
      <div className="modal-card update-modal" role="dialog" aria-modal="true" aria-label="检查更新">
        <div className="modal-head">
          <strong>检查更新</strong>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            disabled={checking}
          >
            关闭
          </button>
        </div>

        {checking || !result ? (
          <div className="update-status">正在查看有没有新版本…</div>
        ) : result.status === 'failed' ? (
          <>
            <div className="update-status">没查成：{result.reason}</div>
            <div className="form-actions">
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" onClick={onRetry}>
                再试一次
              </button>
            </div>
          </>
        ) : result.status === 'up-to-date' ? (
          <>
            <div className="update-status">已经是最新版本（v{result.current}）。</div>
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                完成
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="update-status">
              <strong>发现新版本 v{result.latest.version}</strong>
              <span>你现在用的是 v{result.current}。</span>
            </div>
            {(result.latest.name || formatDateTime(result.latest.publishedAt)) && (
              <div className="pack-meta">
                {result.latest.name && <span>{result.latest.name}</span>}
                {formatDateTime(result.latest.publishedAt) && (
                  <span>发布于 {formatDateTime(result.latest.publishedAt)}</span>
                )}
              </div>
            )}
            <div className="update-note">
              {result.mirrored
                ? '下载会在浏览器里打开，走你设置的国内加速地址。'
                : '下载会在浏览器里打开，从 GitHub 下载。'}
              {result.latest.installer &&
                ' 第一次运行安装包时，Windows 可能提示「已保护你的电脑」，点「更多信息」再点「仍要运行」。'}
            </div>
            <div className="form-actions update-actions">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                以后再说
              </button>
              {result.latest.pageUrl && (
                <button type="button" className="btn" onClick={() => onOpenUrl(result.latest.pageUrl)}>
                  打开发布页
                </button>
              )}
              {result.latest.portable && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => onOpenUrl(result.latest.portable!.url)}
                >
                  下载便携版{formatSize(result.latest.portable.size) && `（${formatSize(result.latest.portable.size)}）`}
                </button>
              )}
              {result.latest.installer && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onOpenUrl(result.latest.installer!.url)}
                >
                  下载安装包{formatSize(result.latest.installer.size) && `（${formatSize(result.latest.installer.size)}）`}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
