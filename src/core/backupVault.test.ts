import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CORE_SKILL_SLUG } from './skills'
import type { VaultEntry, VaultSnapshot } from './types'
import {
  condenseTopicSkill,
  createBackup,
  createEntry,
  ensureVaultInitialized,
  inspectBackup,
  moveEntryToTrash,
  readSettings,
  resolveVaultPaths,
  restoreBackup,
  suggestBackupFileName,
  updateSettings
} from './vault'
import { createZip, readZip } from './zip'

const TOPIC = 'Windows 发给朋友'
const TOPIC_SLUG = 'windows-eb4b49'
const createdDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'liandanlu-backup-'))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    createdDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

async function makeVault(): Promise<string> {
  const root = join(await makeTempDir(), 'vault')
  await ensureVaultInitialized(root)
  return root
}

/** A vault with more than the starter entries: a draft, a queued document, a trashed entry, a skill. */
async function makeBusyVault(): Promise<{ root: string; snapshot: VaultSnapshot }> {
  const root = await makeVault()
  const paths = resolveVaultPaths(root)
  await createEntry(root, {
    title: '自己新建的一条',
    kind: 'pitfall',
    topic: TOPIC,
    summary: '摘要',
    body: '正文',
    privateNote: '只给自己看'
  })
  await writeFile(join(paths.inboxDir, '20261214-草稿.json'), '{"title":"草稿","body":"x"}', 'utf-8')
  await writeFile(join(paths.queueDir, '资料.txt'), '待消化的资料', 'utf-8')
  await moveEntryToTrash(root, 'lib-3')
  await condenseTopicSkill(root, TOPIC)
  return { root, snapshot: await ensureVaultInitialized(root) }
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (current: string, prefix: string): Promise<void> => {
    for (const item of await readdir(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${item.name}` : item.name
      if (item.isDirectory()) await walk(join(current, item.name), rel)
      else out.push(rel)
    }
  }
  await walk(dir, '')
  return out.sort()
}

function entrySummary(snapshot: VaultSnapshot): string[] {
  return snapshot.entries
    .map((entry: VaultEntry) => `${entry.id}|${entry.title}|${entry.privateNote}|${entry.version}`)
    .sort()
}

describe('backing up the whole vault', () => {
  it('writes one zip with every file of the vault, byte for byte', async () => {
    const { root, snapshot } = await makeBusyVault()
    const out = await makeTempDir()
    const target = join(out, 'backup.zip')

    const result = await createBackup(root, target)

    expect(result.path).toBe(target)
    expect(result.dir).toBe(out)
    expect(result.fileName).toBe('backup.zip')
    expect(result.entries).toBe(3)
    expect(result.skills).toBe(2)
    expect(result.skipped).toEqual([])
    expect(result.bytes).toBe((await stat(target)).size)

    const onDisk = await listFiles(root)
    const inZip = readZip(await readFile(target)).map((file) => file.name).sort()
    // The zip was written before the reminder baseline was stored, so vault.json is the one file
    // that differs afterwards; everything else must be identical.
    expect(inZip.filter((name) => name !== 'vault.json')).toEqual(onDisk.filter((name) => name !== 'vault.json'))
    for (const name of ['vault.json', 'entries/lib-1.json', 'markdown/lib-1.md', 'skills/' + TOPIC_SLUG + '/SKILL.md', 'inbox/20261214-草稿.json', 'queue/资料.txt', 'trash/lib-3.json']) {
      expect(inZip).toContain(name)
    }
    const packed = readZip(await readFile(target)).find((file) => file.name === 'entries/lib-1.json')
    expect(packed?.data.equals(await readFile(join(root, 'entries', 'lib-1.json')))).toBe(true)

    // A finished backup is where the reminder counts from.
    expect(snapshot.entries).toHaveLength(3)
    expect((await readSettings(root)).entriesAtLastBackup).toBe(3)
  })

  it('adds the .zip extension, and refuses a place inside the vault or a relative path', async () => {
    const root = await makeVault()
    const out = await makeTempDir()

    const result = await createBackup(root, join(out, 'no-extension'))
    expect(result.fileName).toBe('no-extension.zip')
    expect(await stat(join(out, 'no-extension.zip'))).toBeTruthy()

    await expect(createBackup(root, join(root, 'inside.zip'))).rejects.toThrow('备份不能存进经验库文件夹里')
    await expect(createBackup(root, 'relative\\backup.zip')).rejects.toThrow('请选择有效的保存位置')
    expect(await listFiles(root)).not.toContain('inside.zip')
  })

  it('suggests a dated file name', () => {
    expect(suggestBackupFileName(new Date(2026, 11, 14, 9, 5, 7))).toBe('炼丹炉备份-20261214-090507.zip')
  })
})

describe('restoring a backup', () => {
  it('brings everything back after the vault was emptied', async () => {
    const { root, snapshot } = await makeBusyVault()
    const out = await makeTempDir()
    const target = join(out, 'backup.zip')
    await createBackup(root, target)
    const before = entrySummary(snapshot)
    const skillBefore = await readFile(join(root, 'skills', TOPIC_SLUG, 'SKILL.md'), 'utf-8')

    for (const name of await readdir(root)) {
      await rm(join(root, name), { recursive: true, force: true })
    }
    expect((await ensureVaultInitialized(root)).entries).toHaveLength(3)

    const result = await restoreBackup(root, target)

    expect(result.safetyPath.startsWith(out)).toBe(true)
    expect(result.safetyPath).toContain('炼丹炉恢复前自动备份-')
    expect(result.entries).toBe(3)
    expect(result.skills).toBe(2)
    const after = await ensureVaultInitialized(root)
    expect(entrySummary(after)).toEqual(before)
    expect(after.trash.map((record) => record.entry.id)).toEqual(['lib-3'])
    expect(await readFile(join(root, 'skills', TOPIC_SLUG, 'SKILL.md'), 'utf-8')).toBe(skillBefore)
    expect(await readFile(join(root, 'inbox', '20261214-草稿.json'), 'utf-8')).toContain('草稿')
    expect(await readFile(join(root, 'queue', '资料.txt'), 'utf-8')).toBe('待消化的资料')
    expect((await readSettings(root)).entriesAtLastBackup).toBe(3)
  })

  it('replaces what is there now and keeps the replaced state in an automatic backup', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const target = join(out, 'backup.zip')
    await createBackup(root, target)

    const later = await createEntry(root, {
      title: '备份之后才新增的',
      kind: 'doc',
      topic: '后来',
      summary: '',
      body: '后来写的',
      privateNote: ''
    })
    await condenseTopicSkill(root, TOPIC)
    expect((await ensureVaultInitialized(root)).entries).toHaveLength(4)

    const result = await restoreBackup(root, target)

    const after = await ensureVaultInitialized(root)
    expect(after.entries).toHaveLength(3)
    expect(after.entries.some((entry) => entry.id === later.id)).toBe(false)
    expect(after.skillCount).toBe(1)

    // What was replaced is not lost: the automatic backup next to the file holds it.
    expect(result.safetyPath.startsWith(out)).toBe(true)
    expect(result.safetyPath).not.toBe(target)
    const safety = readZip(await readFile(result.safetyPath)).map((file) => file.name)
    expect(safety).toContain(`entries/${later.id}.json`)
    expect(safety).toContain(`skills/${TOPIC_SLUG}/SKILL.md`)
  })

  it('refuses anything that is not a 炼丹炉 backup, and changes nothing', async () => {
    const root = await makeVault()
    const out = await makeTempDir()
    const before = await listFiles(root)

    const plainZip = join(out, 'plain.zip')
    await writeFile(plainZip, await createZip([{ name: 'a.txt', data: Buffer.from('x'), mtime: new Date() }]))
    const text = join(out, 'notes.zip')
    await writeFile(text, 'just some text', 'utf-8')
    // A vault.json next to a file that tries to climb out of the folder.
    const safe = await createZip([
      { name: 'vault.json', data: Buffer.from('{}'), mtime: new Date() },
      { name: 'a/evil.txt', data: Buffer.from('x'), mtime: new Date() }
    ])
    const evil = Buffer.from(safe)
    const central = 30 + 10 + 2 + 30 + 10 + 1
    evil.write('../evil.tx', 30 + 30 + 10 + 2, 'latin1')
    evil.write('../evil.tx', central + 46 + 10 + 46, 'latin1')
    const unsafe = join(out, 'unsafe.zip')
    await writeFile(unsafe, evil)

    await expect(restoreBackup(root, plainZip)).rejects.toThrow('这不是炼丹炉的备份文件')
    await expect(restoreBackup(root, text)).rejects.toThrow('这不是一个有效的压缩包')
    await expect(restoreBackup(root, unsafe)).rejects.toThrow('不安全的文件路径')
    await expect(restoreBackup(root, join(out, 'missing.zip'))).rejects.toThrow('找不到这个备份文件')
    await expect(restoreBackup(root, out)).rejects.toThrow('这不是一个文件')
    await expect(restoreBackup(root, 'relative.zip')).rejects.toThrow('请选择有效的备份文件')

    // A real backup that sits inside the vault is refused: restoring would delete it.
    const target = join(out, 'backup.zip')
    await createBackup(root, target)
    const inside = join(root, 'inside.zip')
    await writeFile(inside, await readFile(target))
    await expect(restoreBackup(root, inside)).rejects.toThrow('请先把它挪到别处')

    expect(await listFiles(root)).toEqual([...before, 'inside.zip'].sort())
    expect((await readdir(out)).filter((name) => name.includes('自动备份'))).toEqual([])
  })

  it('accepts a backup whose files sit inside one top-level folder', async () => {
    const { root, snapshot } = await makeBusyVault()
    const out = await makeTempDir()
    const target = join(out, 'backup.zip')
    await createBackup(root, target)
    // Wrap every file in a folder, the way zipping the vault folder itself would.
    const wrapped = await createZip(
      readZip(await readFile(target)).map((file) => ({
        name: `CompoundVault/${file.name}`,
        data: file.data,
        mtime: file.mtime
      }))
    )
    const wrappedPath = join(out, 'wrapped.zip')
    await writeFile(wrappedPath, wrapped)

    const preview = await inspectBackup(root, wrappedPath)
    expect(preview.entries).toBe(3)
    expect(preview.skills).toBe(2)
    const result = await restoreBackup(root, wrappedPath)
    expect(result.entries).toBe(3)
    expect(entrySummary(await ensureVaultInitialized(root))).toEqual(entrySummary(snapshot))
  })
})

describe('looking at a backup before restoring', () => {
  it('shows what the backup holds next to what the vault holds now, and changes nothing', async () => {
    const { root } = await makeBusyVault()
    const out = await makeTempDir()
    const target = join(out, 'backup.zip')
    await createBackup(root, target)
    await createEntry(root, {
      title: '备份之后才新增的',
      kind: 'doc',
      topic: '后来',
      summary: '',
      body: 'x',
      privateNote: ''
    })

    const preview = await inspectBackup(root, target)

    expect(preview.filePath).toBe(target)
    expect(preview.fileName).toBe('backup.zip')
    expect(preview.entries).toBe(3)
    expect(preview.skills).toBe(2)
    expect(preview.inbox).toBe(1)
    expect(preview.queue).toBe(1)
    expect(preview.trash).toBe(1)
    expect(preview.currentEntries).toBe(4)
    expect(preview.currentSkills).toBe(2)
    expect(preview.currentInbox).toBe(1)
    expect(preview.currentQueue).toBe(1)
    expect(Number.isNaN(Date.parse(preview.createdAt))).toBe(false)
    expect((await ensureVaultInitialized(root)).entries).toHaveLength(4)
  })
})

describe('settings', () => {
  it('stores a reminder interval, a mirror and an update source, and normalizes what it stores', async () => {
    const root = await makeVault()
    const snapshot = await updateSettings(root, {
      backupReminderInterval: 0,
      mirrorPrefix: ' https://m.example.com ',
      updateRepo: 'https://github.com/someone/liandanlu/releases'
    })
    expect(snapshot.meta.settings.backupReminderInterval).toBe(0)
    expect(snapshot.meta.settings.mirrorPrefix).toBe('https://m.example.com')
    expect(snapshot.meta.settings.updateRepo).toBe('someone/liandanlu')
    const stored = JSON.parse(await readFile(join(root, 'vault.json'), 'utf-8'))
    expect(stored.settings.updateRepo).toBe('someone/liandanlu')
    expect(await readSettings(root)).toMatchObject({
      backupReminderInterval: 0,
      mirrorPrefix: 'https://m.example.com',
      updateRepo: 'someone/liandanlu'
    })

    const cleared = await updateSettings(root, { updateRepo: '', mirrorPrefix: '' })
    expect(cleared.meta.settings.updateRepo).toBe('')
    expect(cleared.meta.settings.mirrorPrefix).toBe('')
    // Untouched settings stay as they are.
    expect(cleared.meta.settings.backupReminderInterval).toBe(0)
  })

  it('refuses values that make no sense and keeps the old settings', async () => {
    const root = await makeVault()
    for (const patch of [
      { backupReminderInterval: -1 },
      { backupReminderInterval: 1.5 },
      { backupReminderInterval: 1001 },
      { backupReminderInterval: '10' },
      { mirrorPrefix: 'http://m.example.com' },
      { mirrorPrefix: 'm.example.com' },
      { updateRepo: 'not a repo' },
      { updateRepo: 'https://gitlab.com/a/b' },
      { entriesAtLastBackup: -1 },
      { entriesAtLastBackup: 2.5 }
    ]) {
      await expect(updateSettings(root, patch), JSON.stringify(patch)).rejects.toThrow()
    }
    await expect(updateSettings(root, null)).rejects.toThrow('设置内容无效')
    await expect(updateSettings(root, [])).rejects.toThrow('设置内容无效')
    expect(await readSettings(root)).toMatchObject({
      backupReminderInterval: 10,
      mirrorPrefix: '',
      updateRepo: '',
      entriesAtLastBackup: 0
    })
  })

  it('falls back to the defaults when a stored vault.json holds nonsense', async () => {
    const root = await makeVault()
    await writeFile(
      join(root, 'vault.json'),
      JSON.stringify({
        settings: { backupReminderInterval: -5, mirrorPrefix: 7, updateRepo: 42, entriesAtLastBackup: 'x' }
      }),
      'utf-8'
    )
    expect(await readSettings(root)).toMatchObject({
      backupReminderInterval: 10,
      mirrorPrefix: '',
      updateRepo: '',
      entriesAtLastBackup: 0
    })
  })

  it('keeps the built-in skill and the starter entries out of harm when only settings change', async () => {
    const root = await makeVault()
    await updateSettings(root, { backupReminderInterval: 5 })
    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries).toHaveLength(3)
    expect(snapshot.skillCount).toBe(1)
    expect(await readFile(join(root, 'skills', CORE_SKILL_SLUG, 'SKILL.md'), 'utf-8')).toContain('经验管家')
  })
})
