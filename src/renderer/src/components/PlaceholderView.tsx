import type { VaultPaths, VaultSubDir } from '@core/types'

interface PlaceholderViewProps {
  view: 'agents'
  paths: VaultPaths | null
  onOpenDir: (subDir: VaultSubDir) => void
  onBackToLibrary: () => void
}

const VIEW_COPY: Record<
  'agents',
  { title: string; desc: string; subDir: VaultSubDir; buttonLabel: string }
> = {
  agents: {
    title: 'Agent 同步与能力包入口已预留',
    desc: '后续批次将接入 DeepSeek Harness、WorkBuddy 一键同步以及自动剥离私密备注的「能力包」打包/拆包流程。',
    subDir: 'root',
    buttonLabel: '打开开放经验目录'
  }
}

export function PlaceholderView({
  view,
  paths,
  onOpenDir,
  onBackToLibrary
}: PlaceholderViewProps) {
  const copy = VIEW_COPY[view]
  const targetPath = paths === null ? '' : paths.root

  return (
    <div className="empty-view view-fade">
      <h2>{copy.title}</h2>
      <p>{copy.desc}</p>
      {targetPath && <div className="path-chip">{targetPath}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button type="button" className="btn btn-md" onClick={() => onOpenDir(copy.subDir)}>
          {copy.buttonLabel}
        </button>
        <button type="button" className="btn btn-md btn-primary" onClick={onBackToLibrary}>
          返回经验库
        </button>
      </div>
    </div>
  )
}
