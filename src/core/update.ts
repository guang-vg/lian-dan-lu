/**
 * 检查更新：ask GitHub for the newest release of the user's own repository and compare it with
 * the running version. Everything here is plain logic; the single request takes its `fetch`
 * as an argument, so tests never touch the network and a failed check never throws.
 */
import type { UpdateAsset, UpdateCheck, UpdateRelease } from './types'

export type { UpdateAsset, UpdateCheck, UpdateRelease }

export const MAX_REPO_LEN = 200
export const MAX_MIRROR_LEN = 300
export const DEFAULT_TIMEOUT_MS = 10_000

const GITHUB_HOSTS = ['github.com', 'githubusercontent.com']
const REPO_PART = /^[A-Za-z0-9._-]+$/
const GITHUB_URL = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)/i
const VERSION = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export type RepoRef = { ok: true; owner: string; repo: string } | { ok: false; reason: string }

/** Accepts `用户名/仓库名` or any GitHub address of that repository, such as its releases page. */
export function parseRepo(value: unknown): RepoRef {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) {
    return { ok: false, reason: '还没有设置更新来源，请先在「设置」里填上你的 GitHub 发布页地址' }
  }
  if (raw.length > MAX_REPO_LEN) return { ok: false, reason: '更新来源太长了' }

  let text = raw
  const asUrl = GITHUB_URL.exec(raw)
  if (asUrl) {
    text = `${asUrl[1]}/${asUrl[2]}`
  } else if (raw.includes('://') || /(^|\.)github\.com(\/|$)/i.test(raw)) {
    return { ok: false, reason: '更新来源只认 github.com 的仓库地址' }
  }

  text = text.replace(/\.git$/i, '').replace(/\/+$/, '')
  const parts = text.split('/')
  if (parts.length !== 2 || !REPO_PART.test(parts[0]) || !REPO_PART.test(parts[1])) {
    return { ok: false, reason: '更新来源看不懂，请填「用户名/仓库名」或 GitHub 发布页地址' }
  }
  if (parts[0] === '.' || parts[0] === '..' || parts[1] === '.' || parts[1] === '..') {
    return { ok: false, reason: '更新来源看不懂，请填「用户名/仓库名」或 GitHub 发布页地址' }
  }
  return { ok: true, owner: parts[0], repo: parts[1] }
}

interface ParsedVersion {
  /** Three numbers, missing ones filled with zero. */
  parts: [number, number, number]
  /** Prerelease part without the leading `-`; empty for a final release. */
  pre: string
  /** Version without the leading `v`, for example `1.2.0-beta.1`. */
  label: string
}

/** Understands `v1.2.3`, `1.2`, `1` and prereleases such as `1.2.3-beta.1`; anything else is null. */
export function parseVersion(value: unknown): ParsedVersion | null {
  if (typeof value !== 'string') return null
  const match = VERSION.exec(value.trim())
  if (!match) return null
  const parts: [number, number, number] = [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
  if (parts.some((part) => !Number.isSafeInteger(part))) return null
  const pre = match[4] ?? ''
  const label = `${parts.join('.')}${pre ? `-${pre}` : ''}`
  return { parts, pre, label }
}

function comparePrerelease(a: string, b: string): number {
  if (a === b) return 0
  if (!a) return 1 // a final release outranks its prereleases
  if (!b) return -1
  const left = a.split('.')
  const right = b.split('.')
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i]
    const y = right[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) {
      const diff = Number(x) - Number(y)
      if (diff !== 0) return diff < 0 ? -1 : 1
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1 // numeric identifiers come before word ones
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** `-1`, `0` or `1`; `null` when either version cannot be read. */
export function compareVersions(a: unknown, b: unknown): number | null {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return null
  for (let i = 0; i < 3; i += 1) {
    if (left.parts[i] !== right.parts[i]) return left.parts[i] < right.parts[i] ? -1 : 1
  }
  return comparePrerelease(left.pre, right.pre)
}

export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

export type MirrorCheck = { ok: true; prefix: string } | { ok: false; reason: string }

/** The optional domestic mirror: an `https://` address the GitHub download address is appended to. */
export function normalizeMirror(value: unknown): MirrorCheck {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return { ok: true, prefix: '' }
  if (raw.length > MAX_MIRROR_LEN) return { ok: false, reason: '国内加速地址太长了' }
  if (!isHttpsUrl(raw)) return { ok: false, reason: '国内加速地址看不懂，请填完整的 https:// 地址' }
  return { ok: true, prefix: raw.endsWith('/') ? raw : `${raw}/` }
}

/** Put a GitHub address behind the mirror, when one is set. */
export function acceleratedUrl(url: string, prefix: string): string {
  return prefix && isHttpsUrl(url) ? `${prefix}${url}` : url
}

function assetOf(raw: unknown): UpdateAsset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { name, size, browser_download_url: url } = raw as Record<string, unknown>
  if (typeof name !== 'string' || !name || !isHttpsUrl(url)) return null
  const bytes = typeof size === 'number' && Number.isFinite(size) && size >= 0 ? Math.floor(size) : 0
  return { name, size: bytes, url }
}

/** Read one GitHub release; `null` when it has no usable version tag. */
export function parseRelease(json: unknown): UpdateRelease | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const src = json as Record<string, unknown>
  const tag = typeof src.tag_name === 'string' ? src.tag_name.trim() : ''
  const version = parseVersion(tag)
  if (!version) return null

  const assets: UpdateAsset[] = []
  if (Array.isArray(src.assets)) {
    for (const item of src.assets) {
      const asset = assetOf(item)
      if (asset) assets.push(asset)
    }
  }
  const exe = assets.filter((asset) => /\.exe$/i.test(asset.name))
  const installer = exe.find((asset) => /setup|install/i.test(asset.name)) ?? exe[0]
  const portable = exe.find((asset) => asset !== installer && /portable/i.test(asset.name))

  const release: UpdateRelease = {
    version: version.label,
    tag,
    name: typeof src.name === 'string' ? src.name.trim().slice(0, 120) : '',
    publishedAt: typeof src.published_at === 'string' ? src.published_at.slice(0, 40) : '',
    pageUrl: isHttpsUrl(src.html_url) ? src.html_url : ''
  }
  if (installer) release.installer = installer
  if (portable) release.portable = portable
  return release
}

export interface UpdateCheckOptions {
  /** `用户名/仓库名` or a GitHub address of the repository. */
  repo: unknown
  currentVersion: string
  /** Optional domestic mirror prefix. */
  mirrorPrefix?: unknown
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

/**
 * Ask GitHub for the latest release and compare it with the running version. Every failure
 * (no repository set, no network, rate limit, unreadable answer) comes back as a plain reason.
 */
export async function checkForUpdate(options: UpdateCheckOptions): Promise<UpdateCheck> {
  const current = parseVersion(options.currentVersion)?.label ?? String(options.currentVersion)
  const failed = (reason: string): UpdateCheck => ({ status: 'failed', current, reason })

  const repo = parseRepo(options.repo)
  if (!repo.ok) return failed(repo.reason)
  const mirror = normalizeMirror(options.mirrorPrefix)
  if (!mirror.ok) return failed(mirror.reason)

  const doFetch = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'liandanlu-update-check'
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    })
  } catch {
    return failed('连不上 GitHub，请检查网络后重试')
  }

  if (response.status === 404) {
    return failed('找不到这个仓库的发布页；仓库名对吗，或者它还没有发布过版本')
  }
  if (response.status === 403 || response.status === 429) {
    return failed('GitHub 暂时不让查（可能查得太频繁），稍后再试')
  }
  if (!response.ok) return failed(`GitHub 返回了 ${response.status}，稍后再试`)

  let json: unknown
  try {
    json = await response.json()
  } catch {
    return failed('GitHub 的回复看不懂')
  }
  const parsed = parseRelease(json)
  if (!parsed) return failed('GitHub 上的版本号看不懂，没法比较')

  const order = compareVersions(parsed.version, current)
  if (order === null) return failed('版本号没法比较')

  const open = (url: string): string => acceleratedUrl(url, mirror.prefix)
  const latest: UpdateRelease = { ...parsed, pageUrl: parsed.pageUrl ? open(parsed.pageUrl) : '' }
  if (parsed.installer) latest.installer = { ...parsed.installer, url: open(parsed.installer.url) }
  if (parsed.portable) latest.portable = { ...parsed.portable, url: open(parsed.portable.url) }

  return order > 0
    ? { status: 'available', current, latest, mirrored: mirror.prefix !== '' }
    : { status: 'up-to-date', current, latest, mirrored: mirror.prefix !== '' }
}

/**
 * Only GitHub's own download hosts, or the mirror the user set, are ever opened in the browser.
 */
export function isAllowedUpdateUrl(value: unknown, mirrorPrefix?: unknown): boolean {
  if (!isHttpsUrl(value)) return false
  const host = new URL(value).hostname.toLowerCase()
  if (GITHUB_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) return true
  const mirror = normalizeMirror(mirrorPrefix)
  if (!mirror.ok || !mirror.prefix) return false
  try {
    return new URL(mirror.prefix).hostname.toLowerCase() === host
  } catch {
    return false
  }
}
