import type { TemplateVar, VaultEntry } from './types'

/** `{{变量名}}` 占位符；变量名本身不允许再含花括号。 */
const TOKEN_PATTERN = /\{\{([^{}]+)\}\}/g

export const MAX_TEMPLATE_VARS = 40
const MAX_VAR_KEY_LEN = 40
const MAX_VAR_VALUE_LEN = 500
const MAX_FILE_NAME_LEN = 180
const MAX_SEGMENT_LEN = 100
const MAX_PATH_SEGMENTS = 8
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const ILLEGAL_CHARS = /[<>:"|?*\u0000-\u001f]/

export type VarsValidation = { ok: true; vars: TemplateVar[] } | { ok: false; error: string }

export type TemplateFileName =
  | { ok: true; segments: string[]; name: string }
  | { ok: false; reason: string }

/** A variable counts as filled only when it has non-whitespace content. */
export function isVarFilled(variable: TemplateVar): boolean {
  return variable.value.trim().length > 0
}

/** Validate and normalize template variables coming from the UI or an Agent. */
export function validateTemplateVars(input: unknown): VarsValidation {
  if (!Array.isArray(input)) return { ok: false, error: '填空变量格式无效' }
  if (input.length > MAX_TEMPLATE_VARS) {
    return { ok: false, error: `填空变量最多 ${MAX_TEMPLATE_VARS} 个` }
  }

  const vars: TemplateVar[] = []
  const seen = new Set<string>()

  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: '填空变量格式无效' }
    }
    const { key, value } = item as Partial<TemplateVar>
    if (typeof key !== 'string' || typeof value !== 'string') {
      return { ok: false, error: '填空变量格式无效' }
    }

    const trimmedKey = key.trim()
    if (!trimmedKey) return { ok: false, error: '填空变量名不能为空' }
    if (trimmedKey.length > MAX_VAR_KEY_LEN) {
      return { ok: false, error: `填空变量名请控制在 ${MAX_VAR_KEY_LEN} 字以内` }
    }
    if (/[{}]/.test(trimmedKey) || /[\r\n]/.test(trimmedKey)) {
      return { ok: false, error: '填空变量名不能包含花括号或换行' }
    }
    if (value.length > MAX_VAR_VALUE_LEN) {
      return { ok: false, error: `「${trimmedKey}」的填写内容请控制在 ${MAX_VAR_VALUE_LEN} 字以内` }
    }
    if (seen.has(trimmedKey)) return { ok: false, error: `填空变量「${trimmedKey}」重复` }

    seen.add(trimmedKey)
    vars.push({ key: trimmedKey, value: value.replace(/\r\n?/g, '\n') })
  }

  return { ok: true, vars }
}

/**
 * Replace every `{{变量名}}` with its current value. Unfilled variables keep their original
 * placeholder so the preview, the clipboard copy and the generated files are always identical.
 * Replacement is single-pass: text typed into a value is never expanded again.
 */
export function renderTemplateText(template: string, vars?: TemplateVar[]): string {
  const source = String(template ?? '')
  if (!vars || vars.length === 0) return source

  const filled = new Map<string, string>()
  for (const variable of vars) {
    if (variable.key && isVarFilled(variable)) filled.set(variable.key, variable.value)
  }
  if (filled.size === 0) return source

  return source.replace(TOKEN_PATTERN, (token: string, key: string) => filled.get(key) ?? token)
}

/** List the unfilled variables that are actually referenced by the given template texts. */
export function collectUnfilledVars(texts: string[], vars?: TemplateVar[]): string[] {
  if (!vars || vars.length === 0) return []

  const emptyKeys = new Set(vars.filter((v) => v.key && !isVarFilled(v)).map((v) => v.key))
  if (emptyKeys.size === 0) return []

  const used = new Set<string>()
  for (const text of texts) {
    for (const match of String(text ?? '').matchAll(TOKEN_PATTERN)) {
      if (emptyKeys.has(match[1])) used.add(match[1])
    }
  }

  return vars.filter((v) => used.has(v.key)).map((v) => v.key)
}

/**
 * Check a template file name before it is joined to a user-chosen directory. Only relative
 * paths made of plain Windows-safe segments are accepted, so generation can never escape the
 * chosen folder or fail on a reserved device name.
 */
export function resolveTemplateFileName(input: unknown): TemplateFileName {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return { ok: false, reason: '文件名为空' }

  const slashed = raw.replace(/\\/g, '/')
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) {
    return { ok: false, reason: '文件名不能是绝对路径或盘符路径' }
  }
  if (slashed.length > MAX_FILE_NAME_LEN) return { ok: false, reason: '文件名过长' }

  const segments = slashed.split('/')
  if (segments.length > MAX_PATH_SEGMENTS) return { ok: false, reason: '文件夹层级过深' }

  for (const segment of segments) {
    if (!segment) return { ok: false, reason: '文件名不能包含空的文件夹名' }
    if (segment === '.' || segment === '..') {
      return { ok: false, reason: '文件名不能包含上级目录（..）' }
    }
    if (segment.length > MAX_SEGMENT_LEN) return { ok: false, reason: '文件名过长' }
    if (ILLEGAL_CHARS.test(segment)) {
      return { ok: false, reason: '文件名包含 Windows 不允许的字符（< > : " | ? *）' }
    }
    if (/[. ]$/.test(segment)) return { ok: false, reason: '文件名不能以点或空格结尾' }
    if (WINDOWS_RESERVED.test(segment)) {
      return { ok: false, reason: '文件名不能使用系统保留名称（如 CON、NUL）' }
    }
  }

  return { ok: true, segments, name: segments.join('/') }
}

/** Build a Windows-safe default file name for saving a single-segment entry as Markdown. */
export function suggestBodyFileName(title: string): string {
  const cleaned = String(title ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 60)
  return `${cleaned || '未命名经验'}.md`
}

/** Default file name offered by the save dialog for the active file of an entry. */
export function suggestSaveFileName(entry: VaultEntry, fileIndex?: number): string {
  const files = entry.files ?? []
  if (files.length > 0) {
    const file = files[fileIndex ?? 0]
    const check = file ? resolveTemplateFileName(file.name) : null
    if (check?.ok) return check.segments[check.segments.length - 1]
  }
  return suggestBodyFileName(entry.title)
}
