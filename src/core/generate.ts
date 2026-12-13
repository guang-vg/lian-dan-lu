import { mkdir, stat, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { collectUnfilledVars, renderTemplateText, resolveTemplateFileName } from './template'
import type { GenerateFileOutcome, GenerateResult, TemplateFile, TemplateVar } from './types'

export function describeFsError(err: unknown): string {
  switch ((err as NodeJS.ErrnoException | null)?.code) {
    case 'EACCES':
    case 'EPERM':
      return '没有写入权限'
    case 'ENOSPC':
      return '磁盘空间不足'
    case 'ENOTDIR':
      return '上级路径被同名文件占用'
    case 'ENOENT':
      return '目标目录不存在'
    default:
      return '写入失败'
  }
}

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Write every template file into the chosen directory with its variables replaced.
 * Files are created exclusively (`wx`), so an existing file or folder with the same name is
 * never overwritten and is reported as skipped with a clear reason.
 */
export async function generateTemplateFiles(
  targetDir: string,
  files: TemplateFile[],
  vars: TemplateVar[]
): Promise<GenerateResult> {
  const outcomes: GenerateFileOutcome[] = []

  for (const file of files) {
    const check = resolveTemplateFileName(file.name)
    if (!check.ok) {
      outcomes.push({ name: String(file.name ?? ''), status: 'failed', reason: check.reason })
      continue
    }

    const targetPath = join(targetDir, ...check.segments)
    try {
      await mkdir(dirname(targetPath), { recursive: true })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      const reason = code === 'EEXIST' ? '上级路径被同名文件占用' : describeFsError(err)
      outcomes.push({ name: check.name, status: 'failed', reason })
      continue
    }

    try {
      await writeFile(targetPath, renderTemplateText(file.content, vars), {
        encoding: 'utf-8',
        flag: 'wx'
      })
      outcomes.push({ name: check.name, status: 'created', path: targetPath })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code === 'EEXIST' || code === 'EISDIR') {
        const reason = (await isDirectory(targetPath))
          ? '已存在同名文件夹，未覆盖'
          : '已存在同名文件，未覆盖'
        outcomes.push({ name: check.name, status: 'skipped', reason })
      } else {
        outcomes.push({ name: check.name, status: 'failed', reason: describeFsError(err) })
      }
    }
  }

  return {
    targetDir,
    outcomes,
    created: outcomes.filter((o) => o.status === 'created').length,
    skipped: outcomes.filter((o) => o.status === 'skipped').length,
    failed: outcomes.filter((o) => o.status === 'failed').length,
    unfilled: collectUnfilledVars(
      files.map((f) => f.content),
      vars
    )
  }
}

/** Write one rendered file to a path the user explicitly confirmed in the system save dialog. */
export async function writeSingleFile(targetPath: string, content: string): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true })
  await writeFile(targetPath, content, 'utf-8')
}
