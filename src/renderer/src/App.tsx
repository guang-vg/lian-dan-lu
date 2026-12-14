import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_TOPIC } from '@core/entryEdit'
import { extractTopics } from '@core/format'
import { isPackFileName } from '@core/pack'
import type {
  AgentId,
  AgentsState,
  EntryDraft,
  EntryKind,
  EntryPatch,
  GenerateResponse,
  InboxItem,
  InboxState,
  NavView,
  PackConflictPolicy,
  PackExportRequest,
  PackExportResult,
  PackImportResult,
  PackPreview,
  QueueAddOutcome,
  QueueItem,
  SaveFileResponse,
  SkillDetail,
  SkillSummary,
  SkillsState,
  SyncResult,
  TemplateVar,
  VaultEntry,
  VaultSnapshot,
  VaultSubDir
} from '@core/types'
import { AgentsView } from './components/AgentsView'
import { CommandPalette } from './components/CommandPalette'
import { BrandMarkIcon } from './components/Icons'
import { InboxView } from './components/InboxView'
import { LibraryView } from './components/LibraryView'
import { NewEntryModal } from './components/NewEntryModal'
import { PackImportModal } from './components/PackImportModal'
import { Sidebar } from './components/Sidebar'
import { SkillsView } from './components/SkillsView'
import { TrashModal } from './components/TrashModal'

interface ToastState {
  id: number
  message: string
  undo?: () => void
}

/** Files or skills that are hidden right away and deleted for good once the undo time runs out. */
type PendingKind = 'inbox' | 'queue' | 'skill'

const UNDO_TOAST_MS = 5000
const INFO_TOAST_MS = 2400
/** Safety net next to the folder watcher: re-read the inbox while the user is looking at it. */
const INBOX_POLL_MS = 3000
const EMPTY_SKILLS: SkillsState = { skills: [], topics: [], minEntries: 2 }
let toastSeq = 0

function toUserMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback
  const cleaned = err.message
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim()
  return cleaned || fallback
}

function summarizeQueueAdd(outcomes: QueueAddOutcome[]): string {
  const count = (status: QueueAddOutcome['status']): number =>
    outcomes.filter((outcome) => outcome.status === status).length
  const parts = [count('added') > 0 ? `已加入 ${count('added')} 份资料` : '没有加入新文件']
  if (count('skipped') > 0) parts.push(`${count('skipped')} 份未加入`)
  if (count('failed') > 0) parts.push(`${count('failed')} 份失败`)
  return parts.join(' · ')
}

function summarizeSync(name: string, result: SyncResult): string {
  const parts = [
    result.created + result.updated > 0
      ? `已同步到 ${name} · 新增 ${result.created} · 更新 ${result.updated}`
      : `${name} 已是最新（${result.unchanged} 个技能）`
  ]
  if (result.skipped > 0) parts.push(`${result.skipped} 个未覆盖`)
  if (result.failed > 0) parts.push(`${result.failed} 个失败`)
  return parts.join(' · ')
}

export function App() {
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null)
  const [appVersion, setAppVersion] = useState('0.1.0')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [view, setView] = useState<NavView>('library')
  const [topicFilter, setTopicFilter] = useState('all')
  const [kindFilter, setKindFilter] = useState<'all' | EntryKind>('all')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [inboxState, setInboxState] = useState<InboxState>({ inbox: [], queue: [] })
  const [skillsState, setSkillsState] = useState<SkillsState>(EMPTY_SKILLS)
  /** Connection and sync state of every Agent tool; null until the first read is done. */
  const [agentsState, setAgentsState] = useState<AgentsState | null>(null)
  /** Files hidden by a pending discard; they are deleted for good once the 5 seconds run out. */
  const [hiddenInbox, setHiddenInbox] = useState<string[]>([])
  const [hiddenQueue, setHiddenQueue] = useState<string[]>([])
  const [hiddenSkills, setHiddenSkills] = useState<string[]>([])
  /** The friend's pack being looked at before import; null while the unpack dialog is closed. */
  const [packPreview, setPackPreview] = useState<PackPreview | null>(null)
  /** What the import did to every item; set once the pack was merged. */
  const [packResult, setPackResult] = useState<PackImportResult | null>(null)
  const [packBusy, setPackBusy] = useState(false)
  const pendingInboxRef = useRef<Map<string, number>>(new Map())
  const pendingQueueRef = useRef<Map<string, number>>(new Map())
  const pendingSkillsRef = useRef<Map<string, number>>(new Map())

  const showToast = useCallback((message: string, undo?: () => void) => {
    toastSeq += 1
    setToast({ id: toastSeq, message, undo })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.undo ? UNDO_TOAST_MS : INFO_TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    let active = true
    Promise.all([window.forgeApi.getVaultSnapshot(), window.forgeApi.getAppVersion()])
      .then(([data, ver]) => {
        if (!active) return
        setSnapshot(data)
        setAppVersion(ver)
        setSelectedId((prev) => prev ?? data.entries[0]?.id ?? null)
      })
      .catch((err: unknown) => {
        if (!active) return
        const msg = err instanceof Error ? err.message : '读取本机经验库失败'
        setLoadError(msg)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCmdOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const refreshInbox = useCallback(async () => {
    try {
      const next = await window.forgeApi.getInboxState()
      setInboxState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    } catch {
      // Keep the last known state; the next refresh or the manual button will retry.
    }
  }, [])

  useEffect(() => {
    void refreshInbox()
    return window.forgeApi.onVaultChanged(() => {
      void refreshInbox()
    })
  }, [refreshInbox])

  useEffect(() => {
    if (view !== 'inbox') return
    void refreshInbox()
    const timer = setInterval(() => {
      void refreshInbox()
    }, INBOX_POLL_MS)
    return () => clearInterval(timer)
  }, [refreshInbox, view])

  const refreshSkills = useCallback(async () => {
    try {
      const next = await window.forgeApi.getSkillsState()
      setSkillsState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    } catch {
      // Keep the last known state; the next refresh or the manual button will retry.
    }
  }, [])

  const refreshVault = useCallback(async () => {
    try {
      setSnapshot(await window.forgeApi.getVaultSnapshot())
    } catch {
      // Keep the last known library; the next action will retry.
    }
  }, [])

  useEffect(() => {
    void refreshSkills()
  }, [refreshSkills])

  useEffect(() => {
    if (view !== 'skills') return
    void refreshSkills()
  }, [refreshSkills, view])

  const refreshAgents = useCallback(async () => {
    try {
      const next = await window.forgeApi.getAgentsState()
      setAgentsState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    } catch {
      // Keep the last known state; the next refresh or the manual button will retry.
    }
  }, [])

  useEffect(() => {
    void refreshAgents()
  }, [refreshAgents])

  useEffect(() => {
    if (view !== 'agents') return
    void refreshAgents()
  }, [refreshAgents, view])

  useEffect(() => {
    // Dropping a file anywhere on the window must never navigate the app to that file.
    const prevent = (event: Event): void => event.preventDefault()
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  useEffect(() => {
    // Closing the window must not bring back a draft or a skill the user already threw away.
    const flush = (): void => {
      const inbox = [...pendingInboxRef.current.keys()]
      const queue = [...pendingQueueRef.current.keys()]
      const skills = [...pendingSkillsRef.current.keys()]
      if (inbox.length === 0 && queue.length === 0 && skills.length === 0) return
      window.forgeApi.purgeFilesNow({ inbox, queue, skills })
    }
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [])

  useEffect(() => {
    // A hidden name that is no longer on disk must not hide a later draft with the same name.
    setHiddenInbox((prev) => {
      const next = prev.filter((name) => inboxState.inbox.some((item) => item.fileName === name))
      return next.length === prev.length ? prev : next
    })
    setHiddenQueue((prev) => {
      const next = prev.filter((name) => inboxState.queue.some((item) => item.fileName === name))
      return next.length === prev.length ? prev : next
    })
    setHiddenSkills((prev) => {
      const next = prev.filter((slug) => skillsState.skills.some((skill) => skill.slug === slug))
      return next.length === prev.length ? prev : next
    })
  }, [inboxState, skillsState])

  /** Look at a friend's pack first; nothing is written until the user confirms the import. */
  const openPackPreview = useCallback(
    async (filePath: string): Promise<void> => {
      try {
        const preview = await window.forgeApi.previewPack(filePath)
        setPackResult(null)
        setPackPreview(preview)
        setView('agents')
      } catch (err) {
        showToast(toUserMessage(err, '这个能力包读不了'))
      }
    },
    [showToast]
  )

  useEffect(() => {
    // A pack dropped anywhere on the window opens the unpack preview; other files are left
    // to the drop zones that want them.
    const onDrop = (event: DragEvent): void => {
      const packs = Array.from(event.dataTransfer?.files ?? []).filter((file) =>
        isPackFileName(file.name)
      )
      if (packs.length === 0) return
      event.preventDefault()
      const paths = window.forgeApi.getDroppedPaths(packs)
      if (paths.length === 0) {
        showToast('没有识别到文件，请改用「选择文件…」')
        return
      }
      if (paths.length > 1) showToast('一次拆一个能力包，已打开第一个')
      void openPackPreview(paths[0])
    }
    window.addEventListener('drop', onDrop)
    return () => window.removeEventListener('drop', onDrop)
  }, [openPackPreview, showToast])

  const handlePickPack = useCallback(async (): Promise<void> => {
    try {
      const res = await window.forgeApi.pickPackFile()
      if (res.path) await openPackPreview(res.path)
    } catch {
      showToast('没有打开文件选择窗口，请稍后重试')
    }
  }, [openPackPreview, showToast])

  const handleExportPack = useCallback(
    async (request: PackExportRequest): Promise<PackExportResult | null> => {
      try {
        const res = await window.forgeApi.exportPack(request)
        if (res.cancelled || !res.result) return null
        if (res.snapshot) setSnapshot(res.snapshot)
        showToast(`能力包已保存（${res.result.entries} 条经验 · ${res.result.skills} 个 Skill）`)
        return res.result
      } catch (err) {
        showToast(toUserMessage(err, '打包失败，请重试'))
        return null
      }
    },
    [showToast]
  )

  const handleImportPack = useCallback(
    async (policy: PackConflictPolicy): Promise<void> => {
      if (!packPreview || packBusy) return
      setPackBusy(true)
      try {
        const res = await window.forgeApi.importPack(packPreview.filePath, policy)
        setSnapshot(res.snapshot)
        setSkillsState(res.skills)
        setPackResult(res.result)
        void refreshAgents()
        showToast(
          `已导入 ${res.result.importedEntries} 条经验、${res.result.importedSkills} 个 Skill`
        )
      } catch (err) {
        showToast(toUserMessage(err, '导入失败，请重试'))
      } finally {
        setPackBusy(false)
      }
    },
    [packBusy, packPreview, refreshAgents, showToast]
  )

  const handleClosePack = useCallback((): void => {
    if (packBusy) return
    setPackPreview(null)
    setPackResult(null)
  }, [packBusy])

  const handleOpenVaultDir = useCallback(
    async (subDir: VaultSubDir = 'root') => {
      try {
        const res = await window.forgeApi.openVaultDirectory(subDir)
        if (!res.ok) {
          showToast('未能打开目录，请确认文件夹权限')
        }
      } catch {
        showToast('未能打开本机目录')
      }
    },
    [showToast]
  )

  const entries = snapshot?.entries ?? []
  const topics = useMemo(() => extractTopics(entries), [entries])
  const totalHits = useMemo(
    () => entries.reduce((sum, entry) => sum + (entry.hits || 0), 0),
    [entries]
  )

  const handleSelectTopic = useCallback((topic: string) => {
    setTopicFilter(topic)
    setView('library')
  }, [])

  const handleJumpToEntry = useCallback((entryId: string) => {
    setView('library')
    setTopicFilter('all')
    setKindFilter('all')
    setSearch('')
    setSelectedId(entryId)
  }, [])

  const topicNames = useMemo(() => topics.map((topic) => topic.name), [topics])
  const trashCount = snapshot?.trash.length ?? 0

  /** Make sure the entry is visible and selected after it is created, restored or edited. */
  const revealEntry = useCallback((entry: VaultEntry) => {
    setView('library')
    setTopicFilter((prev) => (prev === 'all' ? 'all' : entry.topic))
    setKindFilter((prev) => (prev === 'all' || prev === entry.kind ? prev : 'all'))
    setSearch('')
    setSelectedId(entry.id)
  }, [])

  const handleCreate = useCallback(
    async (draft: EntryDraft): Promise<boolean> => {
      try {
        const { entry, snapshot: next } = await window.forgeApi.createEntry(draft)
        setSnapshot(next)
        revealEntry(entry)
        showToast('已存入经验库')
        return true
      } catch (err) {
        showToast(toUserMessage(err, '保存失败，请重试'))
        return false
      }
    },
    [revealEntry, showToast]
  )

  const handleUpdate = useCallback(
    async (id: string, patch: EntryPatch): Promise<boolean> => {
      try {
        const { entry, changed, snapshot: next } = await window.forgeApi.updateEntry(id, patch)
        setSnapshot(next)
        revealEntry(entry)
        showToast(changed ? '已保存修改' : '没有改动')
        return true
      } catch (err) {
        showToast(toUserMessage(err, '保存失败，请重试'))
        return false
      }
    },
    [revealEntry, showToast]
  )

  const handleSaveVars = useCallback(
    async (id: string, vars: TemplateVar[]): Promise<boolean> => {
      try {
        const { snapshot: next } = await window.forgeApi.updateEntry(id, { vars })
        setSnapshot(next)
        return true
      } catch (err) {
        showToast(toUserMessage(err, '填空保存失败，请重试'))
        return false
      }
    },
    [showToast]
  )

  const handleRecordReuse = useCallback(async (id: string) => {
    try {
      const { snapshot: next } = await window.forgeApi.recordTemplateReuse(id)
      setSnapshot(next)
    } catch {
      // Counting a reuse is best effort; it must never interrupt what the user is doing.
    }
  }, [])

  const handleGenerate = useCallback(
    async (id: string, vars: TemplateVar[]): Promise<GenerateResponse> => {
      try {
        const res = await window.forgeApi.generateTemplate({ entryId: id, vars })
        if (!res.cancelled && res.snapshot) setSnapshot(res.snapshot)
        return res
      } catch (err) {
        showToast(toUserMessage(err, '生成失败，请重试'))
        return { cancelled: true }
      }
    },
    [showToast]
  )

  const handleSaveFile = useCallback(
    async (
      id: string,
      fileIndex: number | undefined,
      vars: TemplateVar[]
    ): Promise<SaveFileResponse> => {
      try {
        const res = await window.forgeApi.saveTemplateFile({ entryId: id, fileIndex, vars })
        if (!res.cancelled && res.snapshot) setSnapshot(res.snapshot)
        return res
      } catch (err) {
        showToast(toUserMessage(err, '保存失败，请重试'))
        return { cancelled: true }
      }
    },
    [showToast]
  )

  const handleOpenDirectory = useCallback(
    async (targetPath: string) => {
      try {
        const res = await window.forgeApi.openDirectory(targetPath)
        if (!res.ok) showToast('未能打开文件夹，请确认它还在原位置')
      } catch {
        showToast('未能打开文件夹')
      }
    },
    [showToast]
  )

  const handleToggleOutdated = useCallback(
    async (entry: VaultEntry) => {
      try {
        const { entry: updated, snapshot: next } = await window.forgeApi.updateEntry(entry.id, {
          outdated: !entry.outdated
        })
        setSnapshot(next)
        showToast(updated.outdated ? '已标为失效，Agent 将自动跳过此条' : '已恢复生效')
      } catch (err) {
        showToast(toUserMessage(err, '操作失败，请重试'))
      }
    },
    [showToast]
  )

  const handleRestore = useCallback(
    async (id: string) => {
      try {
        const { result, snapshot: next } = await window.forgeApi.restoreEntry(id)
        setSnapshot(next)
        if (result.ok) {
          revealEntry(result.entry)
          showToast(`已恢复「${result.entry.title}」`)
        } else if (result.reason === 'conflict') {
          showToast('经验库中已存在同名条目，未覆盖；回收站里的副本已保留')
        } else {
          showToast('回收站里已找不到这条经验')
        }
      } catch (err) {
        showToast(toUserMessage(err, '恢复失败，请重试'))
      }
    },
    [revealEntry, showToast]
  )

  const handleDelete = useCallback(
    async (entry: VaultEntry) => {
      try {
        const { snapshot: next } = await window.forgeApi.deleteEntry(entry.id)
        setSnapshot(next)
        setSelectedId((prev) => (prev === entry.id ? null : prev))
        showToast(`已删除「${entry.title}」· 回收站可找回`, () => {
          void handleRestore(entry.id)
        })
      } catch (err) {
        showToast(toUserMessage(err, '删除失败，请重试'))
      }
    },
    [handleRestore, showToast]
  )

  const visibleInbox = useMemo(
    () => inboxState.inbox.filter((item) => !hiddenInbox.includes(item.fileName)),
    [hiddenInbox, inboxState.inbox]
  )
  const visibleQueue = useMemo(
    () => inboxState.queue.filter((item) => !hiddenQueue.includes(item.fileName)),
    [hiddenQueue, inboxState.queue]
  )

  /**
   * Hide a file or a skill right away and delete it for good when the 5-second undo runs out.
   * Undo simply stops the deletion, so nothing has to be restored and a half-finished discard
   * cannot lose data.
   */
  const hideForUndo = useCallback(
    (kind: PendingKind, name: string, label: string, expire: () => Promise<void>): void => {
      const timers =
        kind === 'inbox'
          ? pendingInboxRef.current
          : kind === 'queue'
            ? pendingQueueRef.current
            : pendingSkillsRef.current
      const setHidden =
        kind === 'inbox' ? setHiddenInbox : kind === 'queue' ? setHiddenQueue : setHiddenSkills

      const previous = timers.get(name)
      if (previous !== undefined) window.clearTimeout(previous)
      const timer = window.setTimeout(() => {
        timers.delete(name)
        void expire()
      }, UNDO_TOAST_MS)
      timers.set(name, timer)
      setHidden((prev) => (prev.includes(name) ? prev : [...prev, name]))

      showToast(label, () => {
        const pending = timers.get(name)
        if (pending !== undefined) {
          window.clearTimeout(pending)
          timers.delete(name)
        }
        setHidden((prev) => prev.filter((item) => item !== name))
      })
    },
    [showToast]
  )

  const handleAcceptDraft = useCallback(
    async (fileName: string): Promise<void> => {
      try {
        const res = await window.forgeApi.acceptInboxDraft(fileName)
        setInboxState(res.state)
        setSnapshot(res.snapshot)
        revealEntry(res.entry)
        showToast(
          res.removed
            ? `已收入经验库「${res.entry.title}」`
            : '已收入经验库；收件箱里的草稿文件暂时删不掉，可稍后丢弃'
        )
      } catch (err) {
        await refreshInbox()
        showToast(toUserMessage(err, '收入失败，请重试'))
      }
    },
    [refreshInbox, revealEntry, showToast]
  )

  const handleDiscardDraft = useCallback(
    (item: InboxItem): void => {
      const title = item.draft?.title ?? item.fileName
      hideForUndo('inbox', item.fileName, `已丢弃「${title}」`, async () => {
        try {
          const res = await window.forgeApi.purgeInboxDraft(item.fileName)
          setInboxState(res.state)
        } catch (err) {
          setHiddenInbox((prev) => prev.filter((name) => name !== item.fileName))
          await refreshInbox()
          showToast(toUserMessage(err, '草稿文件暂时删不掉，请稍后再试'))
        }
      })
    },
    [hideForUndo, refreshInbox, showToast]
  )

  const handleAddQueueFiles = useCallback(
    async (sourcePaths: string[]): Promise<QueueAddOutcome[]> => {
      try {
        const res = await window.forgeApi.addQueueFiles(sourcePaths)
        setInboxState(res.state)
        showToast(summarizeQueueAdd(res.outcomes))
        return res.outcomes
      } catch (err) {
        showToast(toUserMessage(err, '加入队列失败，请重试'))
        return []
      }
    },
    [showToast]
  )

  const handlePickQueueFiles = useCallback(async (): Promise<QueueAddOutcome[]> => {
    try {
      const res = await window.forgeApi.pickQueueFiles()
      if (res.cancelled || !res.outcomes || !res.state) return []
      setInboxState(res.state)
      showToast(summarizeQueueAdd(res.outcomes))
      return res.outcomes
    } catch (err) {
      showToast(toUserMessage(err, '加入队列失败，请重试'))
      return []
    }
  }, [showToast])

  const handleRemoveQueueFile = useCallback(
    (item: QueueItem): void => {
      hideForUndo('queue', item.fileName, `已移出队列「${item.fileName}」`, async () => {
        try {
          const res = await window.forgeApi.purgeQueueFile(item.fileName)
          setInboxState(res.state)
        } catch (err) {
          setHiddenQueue((prev) => prev.filter((name) => name !== item.fileName))
          await refreshInbox()
          showToast(toUserMessage(err, '文件暂时删不掉，请稍后再试'))
        }
      })
    },
    [hideForUndo, refreshInbox, showToast]
  )

  const handleCondenseSkill = useCallback(
    async (topic: string): Promise<{ skill: SkillDetail; created: boolean } | null> => {
      try {
        const res = await window.forgeApi.condenseTopicSkill(topic)
        // Re-condensing a skill that was just deleted must cancel that pending deletion.
        const pending = pendingSkillsRef.current.get(res.skill.slug)
        if (pending !== undefined) {
          window.clearTimeout(pending)
          pendingSkillsRef.current.delete(res.skill.slug)
        }
        setHiddenSkills((prev) => prev.filter((slug) => slug !== res.skill.slug))
        setSkillsState(res.state)
        setSnapshot(res.snapshot)
        showToast(
          res.created
            ? `已生成 skills/${res.skill.slug}/SKILL.md`
            : `已按最新经验重新凝练 skills/${res.skill.slug}/SKILL.md`
        )
        return { skill: res.skill, created: res.created }
      } catch (err) {
        await refreshSkills()
        showToast(toUserMessage(err, '凝练失败，请重试'))
        return null
      }
    },
    [refreshSkills, showToast]
  )

  const handleDeleteSkill = useCallback(
    (skill: SkillSummary): void => {
      hideForUndo('skill', skill.slug, `已删除「${skill.name}」`, async () => {
        try {
          const res = await window.forgeApi.deleteSkill(skill.slug)
          setSkillsState(res.state)
          setSnapshot(res.snapshot)
        } catch (err) {
          setHiddenSkills((prev) => prev.filter((slug) => slug !== skill.slug))
          await refreshSkills()
          showToast(toUserMessage(err, 'Skill 暂时删不掉，请稍后再试'))
        }
      })
    },
    [hideForUndo, refreshSkills, showToast]
  )

  const handleRestoreCoreSkill = useCallback(async (): Promise<void> => {
    try {
      const res = await window.forgeApi.restoreCoreSkill()
      setSkillsState(res.state)
      setSnapshot(res.snapshot)
      showToast('已恢复内置「经验管家」的默认内容')
    } catch (err) {
      showToast(toUserMessage(err, '恢复失败，请重试'))
    }
  }, [showToast])

  const handleSyncAgent = useCallback(
    async (id: AgentId): Promise<SyncResult | null> => {
      try {
        const res = await window.forgeApi.syncAgentSkills(id)
        setAgentsState(res.state)
        const name = res.state.agents.find((agent) => agent.id === id)?.name ?? 'Agent'
        showToast(summarizeSync(name, res.result))
        return res.result
      } catch (err) {
        await refreshAgents()
        showToast(toUserMessage(err, '同步失败，请重试'))
        return null
      }
    },
    [refreshAgents, showToast]
  )

  const handleExportAgent = useCallback(
    async (id: AgentId): Promise<SyncResult | null> => {
      try {
        const res = await window.forgeApi.exportAgentSkills(id)
        if (res.cancelled || !res.result || !res.state) return null
        setAgentsState(res.state)
        showToast(`已导出技能包（${res.result.created} 个技能）`)
        return res.result
      } catch (err) {
        showToast(toUserMessage(err, '导出失败，请重试'))
        return null
      }
    },
    [showToast]
  )

  const handleChooseAgentDir = useCallback(
    async (id: AgentId): Promise<void> => {
      try {
        const res = await window.forgeApi.chooseAgentDir(id)
        if (res.cancelled || !res.state) return
        setAgentsState(res.state)
        showToast('已改用你选的目录')
      } catch (err) {
        showToast(toUserMessage(err, '更改目录失败，请重试'))
      }
    },
    [showToast]
  )

  const handleResetAgentDir = useCallback(
    async (id: AgentId): Promise<void> => {
      try {
        const res = await window.forgeApi.resetAgentDir(id)
        setAgentsState(res.state)
        showToast('已恢复默认目录')
      } catch (err) {
        showToast(toUserMessage(err, '恢复默认目录失败，请重试'))
      }
    },
    [showToast]
  )

  const handleOpenAgentDir = useCallback(
    async (id: AgentId): Promise<void> => {
      try {
        const res = await window.forgeApi.openAgentDir(id)
        if (!res.ok) showToast('这个目录还不存在，同步一次就会建好')
      } catch {
        showToast('未能打开文件夹')
      }
    },
    [showToast]
  )

  const handleLoadVersion = useCallback(
    (entryId: string, ver: string): Promise<{ found: boolean; entry?: VaultEntry }> =>
      window.forgeApi.getEntryVersion(entryId, ver),
    []
  )
  const handleRollback = useCallback(
    async (entryId: string, ver: string): Promise<boolean> => {
      try {
        const { entry, snapshot: next } = await window.forgeApi.rollbackEntry(entryId, ver)
        setSnapshot(next)
        showToast(`已退回 ${ver} 的内容（现为 ${entry.version}，原版本仍可找回）`)
        return true
      } catch (err) {
        showToast(toUserMessage(err, '退回失败，请重试'))
        return false
      }
    },
    [showToast]
  )

  return (
    <div className="desktop-app">
      <header className="win-titlebar">
        <div className="win-brand">
          <span className="win-mark">
            <BrandMarkIcon />
          </span>
          <span>炼丹炉</span>
          {snapshot && (
            <button
              type="button"
              className="win-vault-pill mono"
              title={`点击打开本机开放经验目录：${snapshot.paths.root}`}
              onClick={() => handleOpenVaultDir('root')}
            >
              <span>开放库 · {snapshot.paths.root}</span>
            </button>
          )}
        </div>
        <span className="win-title-hint">Ctrl+K 命令面板</span>
      </header>

      <div className="shell-body">
        <Sidebar
          view={view}
          onSelectView={setView}
          onOpenCmd={() => setCmdOpen(true)}
          topics={topics}
          topicFilter={topicFilter}
          onSelectTopic={handleSelectTopic}
          totalEntries={entries.length}
          inboxCount={visibleInbox.length}
          skillCount={snapshot?.skillCount ?? 0}
          agents={agentsState?.agents ?? []}
          appVersion={appVersion}
          onOpenVaultDir={handleOpenVaultDir}
        />

        <main className="main-stage">
          <div className="view-toolbar">
            <div className="breadcrumb">
              {view === 'library' && (
                <>
                  <strong>经验库</strong>
                  {topicFilter !== 'all' && (
                    <>
                      <span>/</span>
                      <span>{topicFilter}</span>
                    </>
                  )}
                </>
              )}
              {view === 'inbox' && (
                <>
                  <strong>AI 收件箱</strong>
                  <span>/</span>
                  <span>待你拍板</span>
                </>
              )}
              {view === 'skills' && (
                <>
                  <strong>专属 Skill</strong>
                  <span>/</span>
                  <span>从经验自动凝练</span>
                </>
              )}
              {view === 'agents' && (
                <>
                  <strong>Agent 与分享</strong>
                  <span>/</span>
                  <span>同步与能力包</span>
                </>
              )}
            </div>

            <div className="toolbar-right">
              <span className="num hit-metric">
                {entries.length === 0 ? '尚未沉淀' : `累计避坑 ${totalHits} 次`}
              </span>
              <button type="button" className="btn" onClick={() => setTrashOpen(true)}>
                回收站{trashCount > 0 ? ` · ${trashCount}` : ''}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => handleOpenVaultDir('root')}
              >
                打开经验目录
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
                新建经验
              </button>
            </div>
          </div>

          <div className="workspace-content">
            {loadError ? (
              <div className="empty-view">
                <h2>本机经验库加载失败</h2>
                <p>{loadError}</p>
              </div>
            ) : !snapshot ? (
              <div className="empty-view">
                <h2>正在读取本机经验库…</h2>
              </div>
            ) : view === 'library' ? (
              <LibraryView
                entries={entries}
                topicFilter={topicFilter}
                kindFilter={kindFilter}
                onChangeKindFilter={setKindFilter}
                search={search}
                onChangeSearch={setSearch}
                selectedId={selectedId}
                onSelectEntry={setSelectedId}
                modalOpen={cmdOpen || newOpen || trashOpen || packPreview !== null}
                topics={topicNames}
                onNewEntry={() => setNewOpen(true)}
                onUpdateEntry={handleUpdate}
                onSaveVars={handleSaveVars}
                onToggleOutdated={(entry) => {
                  void handleToggleOutdated(entry)
                }}
                onDeleteEntry={(entry) => {
                  void handleDelete(entry)
                }}
                onRecordReuse={(entryId) => {
                  void handleRecordReuse(entryId)
                }}
                onGenerate={handleGenerate}
                onSaveFile={handleSaveFile}
                onOpenDirectory={(targetPath) => {
                  void handleOpenDirectory(targetPath)
                }}
                onOpenVaultDir={() => handleOpenVaultDir('root')}
                onLoadVersion={handleLoadVersion}
                onRollback={handleRollback}
                onNotify={showToast}
              />
            ) : view === 'inbox' ? (
              <InboxView
                state={{ inbox: visibleInbox, queue: visibleQueue }}
                paths={snapshot.paths}
                onAccept={handleAcceptDraft}
                onDiscard={handleDiscardDraft}
                onAddQueueFiles={handleAddQueueFiles}
                onPickQueueFiles={handlePickQueueFiles}
                onRemoveQueueFile={handleRemoveQueueFile}
                onOpenDir={(subDir) => {
                  void handleOpenVaultDir(subDir)
                }}
                onRefresh={() => {
                  void refreshInbox()
                }}
                onNotify={showToast}
              />
            ) : view === 'skills' ? (
              <SkillsView
                state={skillsState}
                entries={entries}
                paths={snapshot.paths}
                hiddenSlugs={hiddenSkills}
                onCondense={handleCondenseSkill}
                onDelete={handleDeleteSkill}
                onRestoreCore={handleRestoreCoreSkill}
                onOpenDir={(subDir) => {
                  void handleOpenVaultDir(subDir)
                }}
                onRefresh={() => {
                  void refreshSkills()
                  void refreshVault()
                }}
                onNotify={showToast}
              />
            ) : (
              <AgentsView
                state={agentsState ?? { agents: [], skillCount: 0 }}
                entries={entries}
                skills={skillsState.skills}
                sender={snapshot.meta.settings.packSender}
                onRefresh={() => {
                  void refreshAgents()
                }}
                onOpenVaultDir={(subDir) => {
                  void handleOpenVaultDir(subDir)
                }}
                onSync={handleSyncAgent}
                onExport={handleExportAgent}
                onChooseDir={handleChooseAgentDir}
                onResetDir={handleResetAgentDir}
                onOpenDir={handleOpenAgentDir}
                onExportPack={handleExportPack}
                onPickPack={handlePickPack}
                onOpenDirectory={(dir) => {
                  void handleOpenDirectory(dir)
                }}
              />
            )}
          </div>
        </main>
      </div>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        entries={entries}
        onSelectView={setView}
        onJumpToEntry={handleJumpToEntry}
        onNewEntry={() => setNewOpen(true)}
        onOpenVaultDir={() => handleOpenVaultDir('root')}
      />

      <NewEntryModal
        open={newOpen}
        topics={topicNames}
        defaultTopic={topicFilter === 'all' ? DEFAULT_TOPIC : topicFilter}
        onClose={() => setNewOpen(false)}
        onCreate={handleCreate}
      />

      <TrashModal
        open={trashOpen}
        records={snapshot?.trash ?? []}
        onClose={() => setTrashOpen(false)}
        onRestore={(id) => {
          void handleRestore(id)
        }}
        onOpenTrashDir={() => handleOpenVaultDir('trash')}
      />

      <PackImportModal
        open={packPreview !== null}
        preview={packPreview}
        result={packResult}
        busy={packBusy}
        onImport={(policy) => {
          void handleImportPack(policy)
        }}
        onClose={handleClosePack}
      />

      <div
        className={`toast ${toast ? 'show' : ''} ${toast?.undo ? 'counting' : ''}`}
        role="status"
      >
        <span>{toast?.message ?? ''}</span>
        {toast?.undo && (
          <button type="button" className="btn btn-sm" onClick={toast.undo}>
            撤销
          </button>
        )}
        {toast?.undo && <div className="toast-line" key={toast.id} />}
      </div>
    </div>
  )
}
