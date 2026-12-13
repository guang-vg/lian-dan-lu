import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureVaultInitialized, getVaultSubDirPath, resolveVaultPaths } from './vault'

const createdDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'liandanlu-vault-'))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    createdDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

describe('ensureVaultInitialized', () => {
  it('creates open directory layout and seeds 3 starter entries on first run', async () => {
    const root = await makeTempDir()
    const snapshot = await ensureVaultInitialized(root)

    expect(snapshot.meta.schemaVersion).toBe(1)
    expect(snapshot.meta.seeded).toBe(true)
    expect(snapshot.entries).toHaveLength(3)
    expect(snapshot.entries.map((e) => e.id)).toEqual(['lib-1', 'lib-2', 'lib-3'])
    expect(snapshot.inboxCount).toBe(0)
    expect(snapshot.skillCount).toBe(0)

    const paths = resolveVaultPaths(root)
    const entryFiles = await readdir(paths.entriesDir)
    const mdFiles = await readdir(paths.markdownDir)
    expect(entryFiles.sort()).toEqual(['lib-1.json', 'lib-2.json', 'lib-3.json'])
    expect(mdFiles.sort()).toEqual(['lib-1.md', 'lib-2.md', 'lib-3.md'])

    const mdContent = await readFile(join(paths.markdownDir, 'lib-1.md'), 'utf-8')
    expect(mdContent).toContain('# Python 自动化脚本起手模板')
    expect(mdContent).not.toContain('内网代理地址')
  })

  it('never overwrites existing entries or re-seeds after user deletes starter entries', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)

    // Modify one entry and delete another, mimicking user activity.
    const lib1Path = join(paths.entriesDir, 'lib-1.json')
    const lib1 = JSON.parse(await readFile(lib1Path, 'utf-8')) as { title: string }
    lib1.title = '自定义修改后的标题'
    await writeFile(lib1Path, JSON.stringify(lib1, null, 2), 'utf-8')
    await unlink(join(paths.entriesDir, 'lib-2.json'))
    await unlink(join(paths.entriesDir, 'lib-3.json'))

    const second = await ensureVaultInitialized(root)
    expect(second.entries).toHaveLength(1)
    expect(second.entries[0]?.title).toBe('自定义修改后的标题')

    // Even if all entries are deleted, seeded=true prevents re-creating starters.
    await unlink(lib1Path)
    const third = await ensureVaultInitialized(root)
    expect(third.entries).toHaveLength(0)
  })

  it('skips malformed JSON files gracefully without crashing initialization', async () => {
    const root = await makeTempDir()
    await ensureVaultInitialized(root)
    const paths = resolveVaultPaths(root)
    await writeFile(join(paths.entriesDir, 'broken.json'), '{not-valid-json', 'utf-8')

    const snapshot = await ensureVaultInitialized(root)
    expect(snapshot.entries).toHaveLength(3)
  })

  it('resolves whitelisted vault subdirectories safely', () => {
    const paths = resolveVaultPaths('C:\\VaultTest')
    expect(getVaultSubDirPath(paths, 'root')).toBe(paths.root)
    expect(getVaultSubDirPath(paths, 'inbox')).toBe(paths.inboxDir)
    expect(getVaultSubDirPath(paths, 'skills')).toBe(paths.skillsDir)
    expect(getVaultSubDirPath(paths, 'markdown')).toBe(paths.markdownDir)
  })
})
