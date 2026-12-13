import type { NavView, VaultPaths, VaultSubDir } from '@core/types'

interface PlaceholderViewProps {
  view: Exclude<NavView, 'library'>
  paths: VaultPaths | null
  onOpenDir: (subDir: VaultSubDir) => void
  onBackToLibrary: () => void
}

const VIEW_COPY: Record<
  Exclude<NavView, 'library'>,
  { title: string; desc: string; subDir: VaultSubDir; buttonLabel: string }
> = {
  inbox: {
    title: 'AI 收件箱已准备就绪',
    desc: '本机 inbox 与 queue 开放目录已自动创建。后续批次将接入 Agent 草稿审核、一键转正与待消化资料队列。',
    subDir: 'inbox',
    buttonLabel: '打开收件箱目录'
  },
  skills: {
    title: '专属 Skill 目录已准备就绪',
    desc: '本机 skills 标准目录已自动创建。后续批次将上线内置「经验管家」核心 Skill 与同专题一键凝练功能。',
    subDir: 'skills',
    buttonLabel: '打开 Skill 目录'
  },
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
  const targetPath =
    paths === null
      ? ''
      : copy.subDir === 'inbox'
        ? paths.inboxDir
        : copy.subDir === 'skills'
          ? paths.skillsDir
          : paths.root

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
