import { useState } from 'react'
import type { DragEvent } from 'react'
import { formatDateTime } from '@core/entryEdit'
import { getKindInfo } from '@core/format'
import { isPackFileName } from '@core/pack'
import { buildDigestPrompt } from '@core/queue'
import type {
  InboxItem,
  InboxState,
  QueueAddOutcome,
  QueueItem,
  VaultPaths,
  VaultSubDir
} from '@core/types'
import { CopyIcon, FolderIcon, LockIcon } from './Icons'

interface InboxViewProps {
  state: InboxState
  paths: VaultPaths
  onAccept: (fileName: string) => Promise<void>
  onDiscard: (item: InboxItem) => void
  onAddQueueFiles: (sourcePaths: string[]) => Promise<QueueAddOutcome[]>
  onPickQueueFiles: () => Promise<QueueAddOutcome[]>
  onRemoveQueueFile: (item: QueueItem) => void
  onOpenDir: (subDir: VaultSubDir) => void
  onRefresh: () => void
  onNotify: (msg: string) => void
}

const STATUS_CLASS: Record<QueueAddOutcome['status'], string> = {
  added: 'created',
  skipped: 'skipped',
  failed: 'failed'
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

interface DraftCardProps {
  item: InboxItem
  busy: boolean
  onAccept: (fileName: string) => void
  onDiscard: (item: InboxItem) => void
}

function DraftCard({ item, busy, onAccept, onDiscard }: DraftCardProps) {
  const received = formatDateTime(item.receivedAt)

  if (!item.ok || !item.draft) {
    return (
      <article className="inbox-item">
        <div className="inbox-meta">
          <span className="inbox-meta-left">
            <i className="live-dot off" />
            <span>无法识别的草稿</span>
          </span>
          <span className="inbox-meta-right">
            <span className="mono">{item.fileName}</span>
            {received && <span className="num">{received}</span>}
          </span>
        </div>
        <div className="inbox-bad">这份草稿读不了：{item.reason}</div>
        <div className="inbox-actions">
          <button type="button" className="btn btn-danger" onClick={() => onDiscard(item)} disabled={busy}>
            丢弃
          </button>
        </div>
      </article>
    )
  }

  const { draft } = item
  const kindInfo = getKindInfo(draft.kind)
  const files = item.files ?? []
  const vars = item.vars ?? []

  return (
    <article className="inbox-item">
      <div className="inbox-meta">
        <span className="inbox-meta-left">
          <i className="live-dot" />
          <span>{item.meta?.agent || 'Agent'}</span>
          <span>/</span>
          <span className="kind-tag">
            <i className={`k-dot ${kindInfo.dotClass}`} />
            {kindInfo.label}
          </span>
          <span>/</span>
          <span>专题：{draft.topic}</span>
        </span>
        <span className="inbox-meta-right">
          <span className="mono">{item.fileName}</span>
          {received && <span className="num">{received}</span>}
        </span>
      </div>

      <strong className="inbox-title">{draft.title}</strong>
      <div className="inbox-summary">{draft.summary}</div>

      {files.length > 0 ? (
        files.map((file) => (
          <div className="inbox-file" key={file.name}>
            <div className="inbox-file-label">{file.name}</div>
            <pre className="inbox-pre">{file.content}</pre>
          </div>
        ))
      ) : (
        <pre className="inbox-pre">{draft.body}</pre>
      )}

      {vars.length > 0 && (
        <div className="inbox-vars">
          {vars.map((variable) => (
            <span className="inbox-var" key={variable.key}>
              <span className="var-chip-k">{variable.key}</span>
              <span className={variable.value ? '' : 'inbox-var-empty'}>{variable.value || '未填'}</span>
            </span>
          ))}
        </div>
      )}

      {draft.privateNote && (
        <div className="private-note">
          <LockIcon />
          <span>
            <strong>仅自己看：</strong>
            {draft.privateNote}
          </span>
        </div>
      )}

      <div className="inbox-actions">
        <button type="button" className="btn btn-danger" onClick={() => onDiscard(item)} disabled={busy}>
          丢弃
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onAccept(item.fileName)}
          disabled={busy}
        >
          {busy ? '处理中…' : '收入经验库'}
        </button>
      </div>
    </article>
  )
}

export function InboxView({
  state,
  paths,
  onAccept,
  onDiscard,
  onAddQueueFiles,
  onPickQueueFiles,
  onRemoveQueueFile,
  onOpenDir,
  onRefresh,
  onNotify
}: InboxViewProps) {
  const [busyFile, setBusyFile] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [report, setReport] = useState<QueueAddOutcome[] | null>(null)
  const [copied, setCopied] = useState(false)

  const handleAccept = async (fileName: string): Promise<void> => {
    if (busyFile) return
    setBusyFile(fileName)
    try {
      await onAccept(fileName)
    } finally {
      setBusyFile(null)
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

  const handleDrop = async (event: DragEvent<HTMLElement>): Promise<void> => {
    event.preventDefault()
    setDragOver(false)
    // A friend's pack is not raw material to digest; the window itself opens its unpack preview.
    const files = Array.from(event.dataTransfer.files).filter(
      (file) => !isPackFileName(file.name)
    )
    if (files.length === 0) return

    const sourcePaths = window.forgeApi.getDroppedPaths(files)
    if (sourcePaths.length === 0) {
      onNotify('没有识别到文件，请改用「选择文件…」')
      return
    }
    setReport(await onAddQueueFiles(sourcePaths))
  }

  const handlePick = async (): Promise<void> => {
    setReport(await onPickQueueFiles())
  }

  const handleCopyPrompt = async (): Promise<void> => {
    const prompt = buildDigestPrompt(
      paths.queueDir,
      paths.inboxDir,
      state.queue.map((item) => item.fileName)
    )
    try {
      await navigator.clipboard.writeText(prompt)
    } catch {
      onNotify('复制失败，请稍后重试')
      return
    }
    setCopied(true)
    onNotify('已复制整理指令，粘贴到 DeepSeek Harness 或 WorkBuddy 即可')
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="page-canvas view-fade">
      <div className="page-inner">
        <div className="section-bar">
          <div>
            <h1 className="section-h1">AI 收件箱</h1>
            <p className="section-sub">
              DeepSeek Harness、WorkBuddy 等 Agent 干完活自动交上来的经验草稿，扫一眼决定收留还是丢弃。
            </p>
          </div>
          <div className="section-actions">
            <button type="button" className="btn" onClick={() => onOpenDir('inbox')}>
              <FolderIcon />
              <span>打开收件箱目录</span>
            </button>
            <button type="button" className="btn" onClick={onRefresh}>
              刷新
            </button>
          </div>
        </div>

        {state.inbox.length === 0 ? (
          <div className="inbox-empty">
            <h2>收件箱已全部处理完</h2>
            <p>Agent 投递的草稿会落到本机 inbox 目录，一放到那里就会自动出现在这里。</p>
          </div>
        ) : (
          <div className="inbox-table">
            {state.inbox.map((item) => (
              <DraftCard
                key={item.fileName}
                item={item}
                busy={busyFile !== null}
                onAccept={(fileName) => {
                  void handleAccept(fileName)
                }}
                onDiscard={onDiscard}
              />
            ))}
          </div>
        )}

        <section
          className={`queue-bar ${dragOver ? 'drag-over' : ''}`}
          aria-label="待消化资料队列"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={(event) => {
            void handleDrop(event)
          }}
        >
          <div className="queue-main">
            <div className="queue-title">待消化资料队列（{state.queue.length} 份）</div>
            <div className="queue-hint">
              把零散文档拖到这里，或
              <button type="button" className="link-btn" onClick={() => void handlePick()}>
                选择文件…
              </button>
              。文件会复制一份到本机队列目录，同名文件不会覆盖。
            </div>

            {state.queue.length > 0 && (
              <ul className="queue-list">
                {state.queue.map((item) => (
                  <li className="queue-row" key={item.fileName}>
                    <span className="mono queue-name" title={item.fileName}>
                      {item.fileName}
                    </span>
                    <span className="queue-meta num">
                      {formatSize(item.size)}
                      {formatDateTime(item.addedAt) ? ` · ${formatDateTime(item.addedAt)}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => onRemoveQueueFile(item)}
                    >
                      移出
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {report && report.length > 0 && (
              <ul className="output-list queue-report">
                {report.map((outcome, idx) => (
                  <li
                    className={`output-row ${STATUS_CLASS[outcome.status]}`}
                    key={`${outcome.name}-${idx}`}
                  >
                    <i className={`out-dot ${STATUS_CLASS[outcome.status]}`} />
                    <span className="mono output-name">{outcome.name}</span>
                    <span className="output-reason">
                      {outcome.status === 'added' ? '已加入' : outcome.reason}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="queue-actions">
            <button type="button" className="btn" onClick={() => onOpenDir('queue')}>
              <FolderIcon />
              <span>打开队列目录</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleCopyPrompt()}
              disabled={state.queue.length === 0}
            >
              <CopyIcon />
              <span>{copied ? '已复制' : '复制给 Agent 的整理指令'}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
