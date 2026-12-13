export type EntryKind = 'pitfall' | 'template' | 'doc'

export type NavView = 'library' | 'inbox' | 'skills' | 'agents'

export interface TemplateVar {
  key: string
  value: string
}

export interface TemplateFile {
  name: string
  content: string
}

export interface EntryVersionDiff {
  ver: string
  date: string
  note: string
  del: string
  add: string
}

export interface VaultEntry {
  id: string
  kind: EntryKind
  topic: string
  version: string
  hits: number
  updated: string
  outdated: boolean
  title: string
  summary: string
  privateNote: string
  history: EntryVersionDiff[]
  vars?: TemplateVar[]
  files?: TemplateFile[]
  body?: string
}

export interface VaultSettings {
  backupReminderInterval: number
  mirrorPrefix: string
}

export interface VaultMeta {
  schemaVersion: number
  seeded: boolean
  createdAt: string
  updatedAt: string
  settings: VaultSettings
}

export interface VaultPaths {
  root: string
  metaFile: string
  entriesDir: string
  markdownDir: string
  historyDir: string
  inboxDir: string
  queueDir: string
  trashDir: string
  skillsDir: string
}

export interface VaultSnapshot {
  paths: VaultPaths
  meta: VaultMeta
  entries: VaultEntry[]
  inboxCount: number
  skillCount: number
}

export type VaultSubDir = 'root' | 'inbox' | 'skills' | 'markdown'
