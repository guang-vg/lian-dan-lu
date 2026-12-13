import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateTemplateFiles } from './generate'
import { createStarterEntries } from './seed'

const createdDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'liandanlu-gen-'))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(createdDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('generateTemplateFiles', () => {
  it('creates every file in an empty directory with all variables replaced', async () => {
    const target = await makeTempDir()
    const [template] = createStarterEntries()
    const vars = [
      { key: '项目名', value: '报销整理' },
      { key: '作者', value: '小周' },
      { key: '输出目录', value: 'out' }
    ]

    const result = await generateTemplateFiles(target, template.files ?? [], vars)

    expect(result.targetDir).toBe(target)
    expect(result.created).toBe(3)
    expect(result.skipped).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.unfilled).toEqual([])
    expect(result.outcomes.map((o) => `${o.status}:${o.name}`)).toEqual([
      'created:main.py',
      'created:启动.bat',
      'created:README.md'
    ])
    expect((await readdir(target)).sort()).toEqual(['README.md', 'main.py', '启动.bat'].sort())

    const main = await readFile(join(target, 'main.py'), 'utf-8')
    expect(main).toContain('OUT = BASE / "out"')
    expect(main).toContain('【报销整理】运行完成 · 维护人：小周')
    expect(main).not.toContain('{{')

    const readme = await readFile(join(target, 'README.md'), 'utf-8')
    expect(readme).toContain('# 报销整理')
    expect(readme).toContain('维护人：小周')
  })

  it('never overwrites an existing file and reports it as skipped', async () => {
    const target = await makeTempDir()
    const [template] = createStarterEntries()
    await writeFile(join(target, 'main.py'), '我自己的 main.py，不能被覆盖', 'utf-8')
    await writeFile(join(target, 'README.md'), '我自己的说明', 'utf-8')

    const result = await generateTemplateFiles(target, template.files ?? [], template.vars ?? [])

    expect(result.created).toBe(1)
    expect(result.skipped).toBe(2)
    expect(result.failed).toBe(0)
    expect(result.outcomes.find((o) => o.name === 'main.py')).toMatchObject({
      status: 'skipped',
      reason: '已存在同名文件，未覆盖'
    })
    expect(await readFile(join(target, 'main.py'), 'utf-8')).toBe('我自己的 main.py，不能被覆盖')
    expect(await readFile(join(target, 'README.md'), 'utf-8')).toBe('我自己的说明')
    expect(await readFile(join(target, '启动.bat'), 'utf-8')).toContain('chcp 65001')
  })

  it('skips a name that is already taken by a folder', async () => {
    const target = await makeTempDir()
    await mkdir(join(target, 'main.py'))
    const [template] = createStarterEntries()

    const result = await generateTemplateFiles(target, template.files ?? [], template.vars ?? [])

    expect(result.outcomes[0]).toMatchObject({ name: 'main.py', status: 'skipped', reason: '已存在同名文件夹，未覆盖' })
    expect(result.created).toBe(2)
    expect((await readdir(join(target, 'main.py')))).toEqual([])
  })

  it('creates subfolders for nested template files', async () => {
    const target = await makeTempDir()
    const files = [
      { name: 'src/app/main.py', content: 'print("{{项目名}}")' },
      { name: 'docs\\说明.md', content: '# {{项目名}}' }
    ]

    const result = await generateTemplateFiles(target, files, [{ key: '项目名', value: 'A' }])

    expect(result.created).toBe(2)
    expect(await readFile(join(target, 'src', 'app', 'main.py'), 'utf-8')).toBe('print("A")')
    expect(await readFile(join(target, 'docs', '说明.md'), 'utf-8')).toBe('# A')
  })

  it('refuses unsafe names without writing anything outside the target directory', async () => {
    const parent = await makeTempDir()
    const target = join(parent, 'out')
    await mkdir(target)
    const files = [
      { name: '../evil.txt', content: 'x' },
      { name: 'C:\\evil2.txt', content: 'x' },
      { name: 'ok.txt', content: 'x' },
      { name: 'ok.txt', content: 'duplicate' }
    ]

    const result = await generateTemplateFiles(target, files, [])

    expect(result.created).toBe(1)
    expect(result.skipped).toBe(1)
    expect(result.failed).toBe(2)
    expect(result.outcomes[0]).toMatchObject({ status: 'failed', reason: '文件名不能包含上级目录（..）' })
    expect(result.outcomes[1]).toMatchObject({ status: 'failed', reason: '文件名不能是绝对路径或盘符路径' })
    expect(result.outcomes[3]).toMatchObject({ status: 'skipped', reason: '已存在同名文件，未覆盖' })
    expect(await readdir(parent)).toEqual(['out'])
    expect(await readdir(target)).toEqual(['ok.txt'])
    expect(await readFile(join(target, 'ok.txt'), 'utf-8')).toBe('x')
  })

  it('keeps the placeholder and reports variables that were left unfilled', async () => {
    const target = await makeTempDir()
    const files = [{ name: 'a.txt', content: '{{项目名}} by {{作者}}' }]

    const result = await generateTemplateFiles(target, files, [
      { key: '项目名', value: 'A' },
      { key: '作者', value: '' }
    ])

    expect(result.created).toBe(1)
    expect(result.unfilled).toEqual(['作者'])
    expect(await readFile(join(target, 'a.txt'), 'utf-8')).toBe('A by {{作者}}')
  })

  it('reports a failure when a parent path is blocked by an existing file', async () => {
    const target = await makeTempDir()
    await writeFile(join(target, 'src'), 'I am a file', 'utf-8')

    const result = await generateTemplateFiles(target, [{ name: 'src/main.py', content: 'x' }], [])

    expect(result.failed).toBe(1)
    expect(result.outcomes[0]).toMatchObject({ status: 'failed', reason: '上级路径被同名文件占用' })
    expect(await readFile(join(target, 'src'), 'utf-8')).toBe('I am a file')
  })
})
