/**
 * Shared rules for plain file names that are read from or written into the open vault folders.
 * A name that passes these checks can be joined to a vault folder without ever escaping it.
 */

const MAX_FILE_NAME_LEN = 180
const ILLEGAL_CHARS = /[<>:"|?*\u0000-\u001f]/
/** Names Windows reserves for devices; they cannot be used as a file name, with or without extension. */
export const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * Accept only a single plain file name: no folders, no drive letters, no parent-directory jumps,
 * no hidden dot-files and nothing Windows refuses to store.
 */
export function isSafePlainFileName(name: unknown): name is string {
  if (typeof name !== 'string') return false
  if (name.length === 0 || name.length > MAX_FILE_NAME_LEN) return false
  if (name === '.' || name === '..') return false
  if (name.startsWith('.') || name.startsWith(' ')) return false
  if (/[\\/]/.test(name) || ILLEGAL_CHARS.test(name)) return false
  if (/[. ]$/.test(name)) return false
  if (WINDOWS_RESERVED.test(name)) return false
  return true
}

/** Lowercase extension including the dot, or an empty string when the name has none. */
export function fileExtension(name: string): string {
  const index = name.lastIndexOf('.')
  return index > 0 ? name.slice(index).toLowerCase() : ''
}
