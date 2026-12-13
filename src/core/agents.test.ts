import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildGuide,
  classifySkillOutcomes,
  defaultAgentDir,
  exportSkillPackage,
  inspectSync,
  isForgeSkill,
  syncSkillsToDir
} from './agents'
import { CORE_SKILL_SLUG, buildCoreSkill, buildTopicSkill } from './skills'
import type { SyncResult, VaultEntry } from './types'
import {
  ensureVaultInitialized,
  exportAgentSkills,
  readAgentsState,
  resetAgentDir,
  resolveVaultPaths,
  restoreCoreSkill,
  setAgentDir,
  syncAgentSkills
} from './vault'

const TOPIC = 'Windows 发给朋友'
const TOPIC_SLUG = 'windows-eb4b49'
const createdDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'liandanlu-agents-'))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    createdDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

function makeEntry(overrides: Partial<VaultEntry> & { id: string; title: string }): VaultEntry {
  return {
    kind: 'pitfall',
    topic: TOPIC,
    version: 'v1',
    hits: 0,
    updated: '12-13',
    outdated: false,
    summary: '',
    privateNote: '',
    history: [],
    body: '正文',
    ...overrides
  }
}

async function writeSkill(skillsDir: string, slug: string, content: string): Promise<void> {
  await mkdir(join(skillsDir, slug), { recursive: true })
  await writeFile(join(skillsDir, slug, 'SKILL.md'), content, 'utf-8')
}

/** A skills folder that looks like a real vault: the built-in skill, one topic skill, one extra file. */
async function makeSkillsDir(): Promise<string> {
  const root = await makeTempDir()
  const skillsDir = join(root, 'skills')
  const entries = [
    makeEntry({ id: 'lib-1', title: '第一条', hits: 3 }),
    makeEntry({ id: 'lib-2', title: '第二条', hits: 2 })
  ]
  await writeSkill(skillsDir, CORE_SKILL_SLUG, buildCoreSkill(resolveVaultPaths(join(root, 'vault'))))
  await writeSkill(skillsDir, TOPIC_SLUG, buildTopicSkill(TOPIC, entries))
  await mkdir(join(skillsDir, TOPIC_SLUG, 'references'), { recursive: true })
  await writeFile(join(skillsDir, TOPIC_SLUG, 'references', 'note.md'), '附带的参考资料', 'utf-8')
  return skillsDir
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

describe('default Agent skill directories', () => {
  const home = 'C:\\Users\\test'

  it('resolves the user-level skill directory of every supported Agent', () => {
    expect(defaultAgentDir('dsh', home)).toBe(join(home, '.dsh', 'skills'))
    expect(defaultAgentDir('workbuddy', home)).toBe(join(home, '.workbuddy', 'skills'))
    expect(defaultAgentDir('shared', home)).toBe(join(home, '.agents', 'skills'))
  })

  it('honours DSH_HOME only when it is an absolute path, and never for another Agent', () => {
    expect(defaultAgentDir('dsh', home, { DSH_HOME: 'D:\\dsh' })).toBe(join('D:\\dsh', 'skills'))
    expect(defaultAgentDir('dsh', home, { DSH_HOME: '   ' })).toBe(join(home, '.dsh', 'skills'))
    expect(defaultAgentDir('dsh', home, { DSH_HOME: 'relative' })).toBe(join(home, '.dsh', 'skills'))
    expect(defaultAgentDir('workbuddy', home, { DSH_HOME: 'D:\\dsh' })).toBe(
      join(home, '.workbuddy', 'skills')
    )
  })
})

describe('telling our own skills from someone else’s', () => {
  it('recognises the built-in and condensed skills, with or without a BOM', () => {
    const core = buildCoreSkill(resolveVaultPaths('C:\\VaultTest'))
    const topic = buildTopicSkill(TOPIC, [makeEntry({ id: 'a', title: 'A' }), makeEntry({ id: 'b', title: 'B' })])

    expect(isForgeSkill(core)).toBe(true)
    expect(isForgeSkill(`\uFEFF${core}`)).toBe(true)
    expect(isForgeSkill(topic)).toBe(true)
    expect(isForgeSkill(topic.replace(/\n/g, '\r\n'))).toBe(true)
  })

  it('never claims a hand-written skill, an empty file or a missing one', () => {
    expect(isForgeSkill('---\nname: my-skill\ndescription: 我自己写的\n---\n\n# 我的技能')).toBe(false)
    expect(isForgeSkill('---\nname: compound-vault-manager\ndescription: 同名但不是它的\n---\n')).toBe(false)
    expect(isForgeSkill('')).toBe(false)
    expect(isForgeSkill(undefined)).toBe(false)
  })
})

describe('syncing skills into an Agent directory', () => {
  it('writes every skill with its whole folder and creates no backup', async () => {
    const skillsDir = await makeSkillsDir()
    const target = join(await makeTempDir(), 'agent-skills')
    const backupRoot = join(await makeTempDir(), 'backup')

    const result = await syncSkillsToDir(skillsDir, target, { backupRoot })

    expect(result.mode).toBe('sync')
    expect(result.targetDir).toBe(target)
    expect(result.skills).toBe(2)
    expect(result.created).toBe(3)
    expect(result.updated).toBe(0)
    expect(result.unchanged).toBe(0)
    expect(result.skipped).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.outcomes.map((o) => `${o.status}:${o.skill}/${o.file}`)).toEqual([
      `created:${CORE_SKILL_SLUG}/SKILL.md`,
      `created:${TOPIC_SLUG}/SKILL.md`,
      `created:${TOPIC_SLUG}/references/note.md`
    ])

    expect(await readFile(join(target, CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')).toBe(
      await readFile(join(skillsDir, CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')
    )
    expect(await readFile(join(target, TOPIC_SLUG, 'SKILL.md'), 'utf-8')).toBe(
      await readFile(join(skillsDir, TOPIC_SLUG, 'SKILL.md'), 'utf-8')
    )
    expect(await readFile(join(target, TOPIC_SLUG, 'references', 'note.md'), 'utf-8')).toBe(
      '附带的参考资料'
    )
    expect(await exists(backupRoot)).toBe(false)
  })

  it('leaves identical files alone, even when only the line endings differ', async () => {
    const skillsDir = await makeSkillsDir()
    const target = join(await makeTempDir(), 'agent-skills')
    const backupRoot = join(await makeTempDir(), 'backup')
    await syncSkillsToDir(skillsDir, target, { backupRoot })

    const corePath = join(target, CORE_SKILL_SLUG, 'SKILL.md')
    const crlf = (await readFile(corePath, 'utf-8')).replace(/\n/g, '\r\n')
    await writeFile(corePath, crlf, 'utf-8')

    const second = await syncSkillsToDir(skillsDir, target, { backupRoot })

    expect(second.created).toBe(0)
    expect(second.updated).toBe(0)
    expect(second.unchanged).toBe(3)
    expect(await readFile(corePath, 'utf-8')).toBe(crlf)
    expect(await exists(backupRoot)).toBe(false)
  })

  it('refreshes our own outdated skill after parking the old copy, and never overwrites anything else', async () => {
    const skillsDir = await makeSkillsDir()
    const target = join(await makeTempDir(), 'agent-skills')
    const backupRoot = join(await makeTempDir(), 'backup')
    const now = new Date('2026-12-14T08:00:00')

    // An older copy of our topic skill, someone else's skill with the built-in name, and an edited extra file.
    const old = buildTopicSkill(TOPIC, [makeEntry({ id: 'lib-1', title: '第一条' })])
    await writeSkill(target, TOPIC_SLUG, old)
    const foreign = '---\nname: compound-vault-manager\ndescription: 我自己写的\n---\n\n# 我的技能'
    await writeSkill(target, CORE_SKILL_SLUG, foreign)
    await mkdir(join(target, TOPIC_SLUG, 'references'), { recursive: true })
    await writeFile(join(target, TOPIC_SLUG, 'references', 'note.md'), '我改过的资料', 'utf-8')

    const result = await syncSkillsToDir(skillsDir, target, { backupRoot, now })

    expect(result.created).toBe(0)
    expect(result.updated).toBe(1)
    expect(result.skipped).toBe(2)
    expect(result.failed).toBe(0)
    expect(result.outcomes.find((o) => o.file === 'SKILL.md' && o.skill === TOPIC_SLUG)).toMatchObject({
      status: 'updated',
      backupPath: join(backupRoot, '20261214-080000', TOPIC_SLUG, 'SKILL.md')
    })

    expect(await readFile(join(target, TOPIC_SLUG, 'SKILL.md'), 'utf-8')).toBe(
      await readFile(join(skillsDir, TOPIC_SLUG, 'SKILL.md'), 'utf-8')
    )
    expect(await readFile(join(backupRoot, '20261214-080000', TOPIC_SLUG, 'SKILL.md'), 'utf-8')).toBe(old)
    expect(await readFile(join(target, CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')).toBe(foreign)
    expect(await readFile(join(target, TOPIC_SLUG, 'references', 'note.md'), 'utf-8')).toBe('我改过的资料')
  })

  it('gives a second backup of the same minute its own folder instead of overwriting', async () => {
    const skillsDir = await makeSkillsDir()
    const target = join(await makeTempDir(), 'agent-skills')
    const backupRoot = join(await makeTempDir(), 'backup')
    const now = new Date('2026-12-14T08:00:00')

    await writeSkill(target, TOPIC_SLUG, buildTopicSkill(TOPIC, [makeEntry({ id: 'lib-1', title: '第一条' })]))
    const first = await syncSkillsToDir(skillsDir, target, { backupRoot, now })
    // The first sync brought the directory up to date; make it outdated again before the second run.
    await writeSkill(target, TOPIC_SLUG, buildTopicSkill(TOPIC, [makeEntry({ id: 'lib-2', title: '第二条' })]))
    const second = await syncSkillsToDir(skillsDir, target, { backupRoot, now })

    expect(first.updated).toBe(1)
    expect(second.updated).toBe(1)
    expect((await readdir(backupRoot)).sort()).toEqual(['20261214-080000', '20261214-080000-2'])
    expect(await readFile(join(target, TOPIC_SLUG, 'SKILL.md'), 'utf-8')).toBe(
      await readFile(join(skillsDir, TOPIC_SLUG, 'SKILL.md'), 'utf-8')
    )
  })

  it('reports a blocked path instead of failing the whole sync', async () => {
    const skillsDir = await makeSkillsDir()
    const target = await makeTempDir()
    const backupRoot = join(await makeTempDir(), 'backup')
    // A plain file where the built-in skill folder should be.
    await writeFile(join(target, CORE_SKILL_SLUG), '我是一个文件', 'utf-8')

    const result = await syncSkillsToDir(skillsDir, target, { backupRoot })

    expect(result.created).toBe(2)
    expect(result.failed).toBe(1)
    expect(result.outcomes[0]).toMatchObject({
      skill: CORE_SKILL_SLUG,
      status: 'failed',
      reason: '上级路径被同名文件占用'
    })
    expect(await readFile(join(target, CORE_SKILL_SLUG), 'utf-8')).toBe('我是一个文件')
  })

  it('only syncs real skill folders, and skips hidden or oversized files with a reason', async () => {
    const skillsDir = await makeSkillsDir()
    const target = join(await makeTempDir(), 'agent-skills')
    const backupRoot = join(await makeTempDir(), 'backup')

    await mkdir(join(skillsDir, 'Not A Slug'), { recursive: true })
    await writeFile(join(skillsDir, 'Not A Slug', 'SKILL.md'), 'x', 'utf-8')
    await mkdir(join(skillsDir, 'no-skill-file'), { recursive: true })
    await writeFile(join(skillsDir, TOPIC_SLUG, '.hidden'), 'x', 'utf-8')
    await writeFile(join(skillsDir, TOPIC_SLUG, 'big.bin'), Buffer.alloc(5 * 1024 * 1024 + 1, 1))

    const result = await syncSkillsToDir(skillsDir, target, { backupRoot })

    expect(result.skills).toBe(2)
    expect(result.created).toBe(3)
    expect(result.skipped).toBe(1)
    expect(result.outcomes.find((o) => o.file === 'big.bin')).toMatchObject({
      status: 'skipped',
      reason: '文件超过 5 MB，未同步'
    })
    expect((await readdir(target)).sort()).toEqual([CORE_SKILL_SLUG, TOPIC_SLUG])
    expect(await exists(join(target, TOPIC_SLUG, '.hidden'))).toBe(false)
    expect(await exists(join(target, TOPIC_SLUG, 'big.bin'))).toBe(false)
  })

  it('refuses a target that is not an absolute path', async () => {
    const skillsDir = await makeSkillsDir()
    await expect(
      syncSkillsToDir(skillsDir, 'relative\\skills', { backupRoot: join(skillsDir, 'backup') })
    ).rejects.toThrow('请选择有效的目标目录')
  })
})

describe('inspecting a target directory without touching it', () => {
  it('says what a sync would do and creates nothing', async () => {
    const skillsDir = await makeSkillsDir()
    const target = join(await makeTempDir(), 'agent-skills')

    const outcomes = await inspectSync(skillsDir, target)

    expect(outcomes.map((o) => o.status)).toEqual(['created', 'created', 'created'])
    expect(classifySkillOutcomes(outcomes)).toEqual({ inPlace: 0, outdated: 2, blocked: 0 })
    expect(await exists(target)).toBe(false)
  })

  it('separates skills that are in place, outdated and blocked', async () => {
    const skillsDir = await makeSkillsDir()
    const target = join(await makeTempDir(), 'agent-skills')

    await syncSkillsToDir(skillsDir, target, { backupRoot: join(await makeTempDir(), 'backup') })
    await writeSkill(target, CORE_SKILL_SLUG, '---\nname: compound-vault-manager\ndescription: 别人的\n---\n')
    await writeSkill(target, TOPIC_SLUG, buildTopicSkill(TOPIC, [makeEntry({ id: 'lib-1', title: '第一条' })]))

    const counts = classifySkillOutcomes(await inspectSync(skillsDir, target))

    expect(counts).toEqual({ inPlace: 0, outdated: 1, blocked: 1 })
  })
})

describe('exporting a local skill package', () => {
  it('writes every skill plus a readme into a brand-new folder', async () => {
    const skillsDir = await makeSkillsDir()
    const parent = await makeTempDir()

    const result = await exportSkillPackage(skillsDir, parent, new Date('2026-12-14T08:00:00'))

    expect(result.mode).toBe('export')
    expect(result.targetDir).toBe(join(parent, 'liandanlu-skills-20261214-080000'))
    expect(result.created).toBe(3)
    expect(result.skipped).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.guide.length).toBeGreaterThan(0)
    expect(await readFile(join(result.targetDir, TOPIC_SLUG, 'SKILL.md'), 'utf-8')).toBe(
      await readFile(join(skillsDir, TOPIC_SLUG, 'SKILL.md'), 'utf-8')
    )

    const readme = await readFile(join(result.targetDir, 'README.txt'), 'utf-8')
    expect(readme).toContain('炼丹炉 · 技能包')
    expect(readme).toContain('导入技能')
    expect(readme).toContain(result.guide[0] ?? '')
  })

  it('never reuses a folder or a file that already has the package name', async () => {
    const skillsDir = await makeSkillsDir()
    const parent = await makeTempDir()
    const now = new Date('2026-12-14T08:00:00')

    const first = await exportSkillPackage(skillsDir, parent, now)
    // A plain file that already has the next package name must be stepped over, not reused.
    const taken = join(parent, 'liandanlu-skills-20261214-080000-2')
    await writeFile(taken, '我自己的文件', 'utf-8')
    const second = await exportSkillPackage(skillsDir, parent, now)
    const third = await exportSkillPackage(skillsDir, parent, now)

    expect(second.targetDir).toBe(join(parent, 'liandanlu-skills-20261214-080000-3'))
    expect(third.targetDir).toBe(join(parent, 'liandanlu-skills-20261214-080000-4'))
    expect(await readFile(taken, 'utf-8')).toBe('我自己的文件')
    expect(await readFile(join(first.targetDir, CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')).toBe(
      await readFile(join(skillsDir, CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')
    )
    expect((await readdir(third.targetDir)).sort()).toEqual([CORE_SKILL_SLUG, TOPIC_SLUG, 'README.txt'].sort())
  })

  it('refuses a relative location and an empty skills folder', async () => {
    const skillsDir = await makeSkillsDir()
    await expect(exportSkillPackage(skillsDir, 'relative')).rejects.toThrow('请选择有效的导出位置')
    await expect(exportSkillPackage(join(skillsDir, 'missing'), await makeTempDir())).rejects.toThrow(
      '本机还没有可导出的 Skill'
    )
  })
})

describe('next steps shown to the user', () => {
  const base: SyncResult = {
    mode: 'sync',
    targetDir: 'C:\\target',
    outcomes: [],
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    failed: 0,
    skills: 1,
    guide: []
  }

  it('names the Agent after a sync and explains how to import after an export', () => {
    expect(buildGuide('dsh', base).join('\n')).toContain('DeepSeek Harness')
    expect(buildGuide('workbuddy', base).join('\n')).toContain('WorkBuddy')
    expect(buildGuide('shared', base).join('\n')).toContain('共享目录')
    expect(buildGuide('dsh', { ...base, mode: 'export' }).join('\n')).toContain('导入技能')
  })
})

describe('Agent sync in the open vault', () => {
  async function makeVault(): Promise<{ root: string; home: string }> {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    return { root, home: join(await makeTempDir(), 'home') }
  }

  it('reports how each Agent is connected and what a sync would still do', async () => {
    const { root, home } = await makeVault()
    await mkdir(join(home, '.dsh'), { recursive: true })
    await mkdir(join(home, '.workbuddy', 'skills'), { recursive: true })

    const state = await readAgentsState(root, { home })

    expect(state.skillCount).toBe(1)
    expect(state.agents.map((a) => [a.id, a.connection, a.total, a.inPlace, a.outdated, a.blocked])).toEqual([
      ['dsh', 'installed', 1, 0, 1, 0],
      ['workbuddy', 'ready', 1, 0, 1, 0],
      ['shared', 'missing', 1, 0, 1, 0]
    ])
    expect(state.agents[0]?.dir).toBe(join(home, '.dsh', 'skills'))
    expect(state.agents[0]?.custom).toBe(false)
  })

  it('syncs into the Agent directory, then refreshes it with a backup after the skill changes', async () => {
    const { root, home } = await makeVault()
    const paths = resolveVaultPaths(root)
    const skillPath = join(paths.skillsDir, CORE_SKILL_SLUG, 'SKILL.md')
    const original = await readFile(skillPath, 'utf-8')

    const first = await syncAgentSkills(root, 'dsh', { home })
    expect(first.result.created).toBe(1)
    expect(first.result.guide.join('\n')).toContain('DeepSeek Harness')
    expect(await readFile(join(home, '.dsh', 'skills', CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')).toBe(
      original
    )
    expect(first.state.agents[0]).toMatchObject({ connection: 'ready', inPlace: 1, outdated: 0 })

    // Change the skill in the vault the way a re-condense would, then sync again.
    const changed = `${original}\n<!-- forge-skill topic=t entries=1 generated=x -->\n`
    await writeFile(skillPath, changed, 'utf-8')
    expect((await readAgentsState(root, { home })).agents[0]).toMatchObject({ inPlace: 0, outdated: 1 })

    const second = await syncAgentSkills(root, 'dsh', { home })
    expect(second.result.updated).toBe(1)
    expect(second.result.created).toBe(0)
    expect(await readFile(join(home, '.dsh', 'skills', CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')).toBe(changed)

    const backups = await readdir(join(paths.syncBackupDir, 'dsh'))
    expect(backups).toHaveLength(1)
    expect(
      await readFile(join(paths.syncBackupDir, 'dsh', backups[0] ?? '', CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')
    ).toBe(original)
  })

  it('keeps a directory the user picked across reads and forgets it on reset', async () => {
    const { root, home } = await makeVault()
    const custom = join(await makeTempDir(), 'my-skills')

    const chosen = await setAgentDir(root, 'workbuddy', custom, { home })
    expect(chosen.agents[1]).toMatchObject({ dir: custom, custom: true, connection: 'missing' })
    expect((await readAgentsState(root, { home })).agents[1]?.dir).toBe(custom)

    const synced = await syncAgentSkills(root, 'workbuddy', { home })
    expect(synced.result.targetDir).toBe(custom)
    expect(synced.state.agents[1]).toMatchObject({ connection: 'ready', inPlace: 1 })

    const reset = await resetAgentDir(root, 'workbuddy', { home })
    expect(reset.agents[1]).toMatchObject({
      dir: join(home, '.workbuddy', 'skills'),
      custom: false,
      connection: 'missing'
    })
  })

  it('exports a package into a chosen directory without touching the Agent directories', async () => {
    const { root, home } = await makeVault()
    const parent = await makeTempDir()

    const { result, state } = await exportAgentSkills(root, 'workbuddy', parent, { home })

    expect(result.mode).toBe('export')
    expect(result.created).toBe(1)
    expect(result.targetDir.startsWith(parent)).toBe(true)
    expect(result.guide.join('\n')).toContain('导入技能')
    expect(await exists(join(home, '.workbuddy'))).toBe(false)
    expect(state.agents[1]).toMatchObject({ connection: 'missing', outdated: 1 })
  })

  it('rejects unknown Agents, relative directories and keeps the stored metadata clean', async () => {
    const { root, home } = await makeVault()
    const paths = resolveVaultPaths(root)

    await expect(syncAgentSkills(root, 'other', { home })).rejects.toThrow('未知的 Agent')
    await expect(exportAgentSkills(root, 'dsh', 'relative', { home })).rejects.toThrow('请选择有效的导出位置')
    await expect(setAgentDir(root, 'dsh', 'relative', { home })).rejects.toThrow('请选择有效的目录')
    await expect(setAgentDir(root, '../x', join(home, 'x'), { home })).rejects.toThrow('未知的 Agent')

    await writeFile(paths.metaFile, JSON.stringify({ settings: { agentDirs: { dsh: 'relative', nope: 'C:\\x' } } }), 'utf-8')
    const state = await readAgentsState(root, { home })
    expect(state.agents[0]).toMatchObject({ dir: join(home, '.dsh', 'skills'), custom: false })
  })

  it('restores the built-in skill text without losing the chosen directories', async () => {
    const { root, home } = await makeVault()
    const custom = join(await makeTempDir(), 'my-skills')
    await setAgentDir(root, 'dsh', custom, { home })
    const skillPath = join(resolveVaultPaths(root).skillsDir, CORE_SKILL_SLUG, 'SKILL.md')
    await writeFile(skillPath, '我自己改坏的', 'utf-8')

    const restored = await restoreCoreSkill(root)
    expect(restored.content).toContain('经验管家')
    expect((await readAgentsState(root, { home })).agents[0]?.dir).toBe(custom)
  })
})
