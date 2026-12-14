import { describe, expect, it } from 'vitest'
import {
  acceleratedUrl,
  checkForUpdate,
  compareVersions,
  isAllowedUpdateUrl,
  normalizeMirror,
  parseRelease,
  parseRepo,
  parseVersion
} from './update'

interface FakeResult {
  status?: number
  json?: unknown
  /** Answer with a body that is not JSON. */
  brokenBody?: boolean
  /** Fail the request itself, like an unreachable network. */
  offline?: boolean
}

function fakeFetch(result: FakeResult): {
  impl: typeof fetch
  calls: Array<{ url: string; init: RequestInit | undefined }>
} {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  const impl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), init })
    if (result.offline) throw new TypeError('fetch failed')
    const status = result.status ?? 200
    const body = result.brokenBody ? 'not json' : JSON.stringify(result.json ?? {})
    return new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return { impl, calls }
}

const RELEASE = {
  tag_name: 'v0.2.0',
  name: '炼丹炉 0.2.0',
  html_url: 'https://github.com/someone/liandanlu/releases/tag/v0.2.0',
  published_at: '2026-12-20T08:00:00Z',
  assets: [
    { name: 'liandanlu-setup-0.2.0.exe', size: 82_000_000, browser_download_url: 'https://github.com/someone/liandanlu/releases/download/v0.2.0/liandanlu-setup-0.2.0.exe' },
    { name: 'liandanlu-portable-0.2.0.exe', size: 80_000_000, browser_download_url: 'https://github.com/someone/liandanlu/releases/download/v0.2.0/liandanlu-portable-0.2.0.exe' },
    { name: 'latest.yml', size: 300, browser_download_url: 'https://github.com/someone/liandanlu/releases/download/v0.2.0/latest.yml' },
    { name: 'evil.exe', size: 1, browser_download_url: 'http://example.com/evil.exe' }
  ]
}

describe('the update source', () => {
  it('accepts a repository name or any GitHub address of it', () => {
    for (const value of [
      'someone/liandanlu',
      ' someone/liandanlu ',
      'https://github.com/someone/liandanlu',
      'https://github.com/someone/liandanlu/',
      'https://github.com/someone/liandanlu/releases',
      'https://github.com/someone/liandanlu/releases/latest',
      'https://www.github.com/someone/liandanlu.git',
      'github.com/someone/liandanlu',
      'http://github.com/someone/liandanlu'
    ]) {
      expect(parseRepo(value)).toEqual({ ok: true, owner: 'someone', repo: 'liandanlu' })
    }
  })

  it('says so when nothing is set, and refuses anything that is not a GitHub repository', () => {
    const empty = parseRepo('   ')
    expect(empty.ok).toBe(false)
    expect(empty.ok || empty.reason).toContain('还没有设置更新来源')
    for (const value of [
      'someone',
      'someone/liandanlu/extra',
      'https://github.com/someone',
      'https://gitlab.com/someone/liandanlu',
      'https://example.com/someone/liandanlu',
      'some one/liandanlu',
      '../x',
      `someone/${'x'.repeat(220)}`,
      42
    ]) {
      expect(parseRepo(value).ok, String(value)).toBe(false)
    }
  })
})

describe('versions', () => {
  it('reads the usual shapes and rejects the rest', () => {
    expect(parseVersion('v1.2.3')?.label).toBe('1.2.3')
    expect(parseVersion('1.2')?.label).toBe('1.2.0')
    expect(parseVersion('1')?.label).toBe('1.0.0')
    expect(parseVersion('1.2.3-beta.1')?.pre).toBe('beta.1')
    expect(parseVersion('v1.2.3+build.5')?.label).toBe('1.2.3')
    for (const value of ['', 'v', 'abc', '1.2.3.4', '1.2.x', '1.2.3-', 'latest', null, 42]) {
      expect(parseVersion(value), String(value)).toBeNull()
    }
  })

  it('orders releases the way people expect', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBe(1)
    expect(compareVersions('0.1.0', '0.2.0')).toBe(-1)
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1', '1.0.0')).toBe(0)
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1)
    expect(compareVersions('2.0.0', '10.0.0')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0-beta')).toBe(1)
    expect(compareVersions('1.0.0-beta', '1.0.0')).toBe(-1)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.1')).toBe(1)
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1)
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBe(-1)
    expect(compareVersions('1.0.0-beta', '1.0.0-beta.1')).toBe(-1)
    expect(compareVersions('1.0.0-rc.1', '1.0.0-rc.1')).toBe(0)
  })

  it('gives up instead of guessing when a version cannot be read', () => {
    expect(compareVersions('latest', '1.0.0')).toBeNull()
    expect(compareVersions('1.0.0', undefined)).toBeNull()
  })
})

describe('the optional domestic mirror', () => {
  it('is empty by default and must be a complete https address otherwise', () => {
    expect(normalizeMirror('')).toEqual({ ok: true, prefix: '' })
    expect(normalizeMirror(undefined)).toEqual({ ok: true, prefix: '' })
    expect(normalizeMirror('https://m.example.com')).toEqual({ ok: true, prefix: 'https://m.example.com/' })
    expect(normalizeMirror(' https://m.example.com/gh/ ')).toEqual({ ok: true, prefix: 'https://m.example.com/gh/' })
    for (const value of ['http://m.example.com', 'm.example.com', 'not a url', `https://m.example.com/${'x'.repeat(320)}`]) {
      expect(normalizeMirror(value).ok, value).toBe(false)
    }
  })

  it('puts the GitHub address behind the mirror only when there is one', () => {
    const url = 'https://github.com/o/r/releases/download/v1/a.exe'
    expect(acceleratedUrl(url, '')).toBe(url)
    expect(acceleratedUrl(url, 'https://m.example.com/')).toBe(`https://m.example.com/${url}`)
    expect(acceleratedUrl('http://example.com/a.exe', 'https://m.example.com/')).toBe('http://example.com/a.exe')
  })
})

describe('reading a GitHub release', () => {
  it('finds the installer and the portable build among the assets', () => {
    const release = parseRelease(RELEASE)
    expect(release?.version).toBe('0.2.0')
    expect(release?.tag).toBe('v0.2.0')
    expect(release?.name).toBe('炼丹炉 0.2.0')
    expect(release?.installer?.name).toBe('liandanlu-setup-0.2.0.exe')
    expect(release?.installer?.size).toBe(82_000_000)
    expect(release?.portable?.name).toBe('liandanlu-portable-0.2.0.exe')
    expect(release?.pageUrl).toBe(RELEASE.html_url)
  })

  it('falls back to the only .exe, and never keeps an address that is not https', () => {
    const only = parseRelease({
      tag_name: 'v1.0.0',
      html_url: 'http://example.com/page',
      assets: [
        { name: 'notes.txt', browser_download_url: 'https://github.com/o/r/notes.txt' },
        { name: 'app.exe', browser_download_url: 'https://github.com/o/r/app.exe' },
        { name: 'bad.exe', browser_download_url: 'ftp://example.com/bad.exe' },
        'nonsense'
      ]
    })
    expect(only?.installer?.name).toBe('app.exe')
    expect(only?.portable).toBeUndefined()
    expect(only?.pageUrl).toBe('')
  })

  it('returns nothing when there is no usable version tag', () => {
    for (const value of [null, 'text', [], {}, { tag_name: 'nightly' }, { tag_name: 42 }]) {
      expect(parseRelease(value)).toBeNull()
    }
  })
})

describe('checking for an update', () => {
  it('reports a newer release with its download addresses, asking the right address', async () => {
    const { impl, calls } = fakeFetch({ json: RELEASE })
    const result = await checkForUpdate({
      repo: 'https://github.com/someone/liandanlu/releases',
      currentVersion: '0.1.0',
      fetchImpl: impl
    })

    expect(result.status).toBe('available')
    if (result.status !== 'available') return
    expect(result.current).toBe('0.1.0')
    expect(result.latest.version).toBe('0.2.0')
    expect(result.mirrored).toBe(false)
    expect(result.latest.installer?.url).toBe(RELEASE.assets[0].browser_download_url)
    expect(result.latest.portable?.url).toBe(RELEASE.assets[1].browser_download_url)
    expect(result.latest.pageUrl).toBe(RELEASE.html_url)

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/repos/someone/liandanlu/releases/latest')
    const headers = calls[0].init?.headers as Record<string, string>
    expect(headers.Accept).toBe('application/vnd.github+json')
    expect(headers['User-Agent']).toBe('liandanlu-update-check')
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('says the app is up to date when the release is the same or older', async () => {
    const same = await checkForUpdate({ repo: 'o/r', currentVersion: '0.2.0', fetchImpl: fakeFetch({ json: RELEASE }).impl })
    expect(same.status).toBe('up-to-date')
    const older = await checkForUpdate({ repo: 'o/r', currentVersion: '1.0.0', fetchImpl: fakeFetch({ json: RELEASE }).impl })
    expect(older.status).toBe('up-to-date')
  })

  it('routes every address through the mirror when one is set', async () => {
    const { impl } = fakeFetch({ json: RELEASE })
    const result = await checkForUpdate({
      repo: 'o/r',
      currentVersion: '0.1.0',
      mirrorPrefix: 'https://m.example.com',
      fetchImpl: impl
    })
    expect(result.status).toBe('available')
    if (result.status !== 'available') return
    expect(result.mirrored).toBe(true)
    expect(result.latest.installer?.url.startsWith('https://m.example.com/https://github.com/')).toBe(true)
    expect(result.latest.portable?.url.startsWith('https://m.example.com/https://github.com/')).toBe(true)
    expect(result.latest.pageUrl.startsWith('https://m.example.com/https://github.com/')).toBe(true)
  })

  it('never throws and always explains a failure in plain words', async () => {
    const cases: Array<[FakeResult, string]> = [
      [{ offline: true }, '连不上 GitHub'],
      [{ status: 404 }, '找不到这个仓库的发布页'],
      [{ status: 403 }, 'GitHub 暂时不让查'],
      [{ status: 429 }, 'GitHub 暂时不让查'],
      [{ status: 500 }, 'GitHub 返回了 500'],
      [{ brokenBody: true }, 'GitHub 的回复看不懂'],
      [{ json: { tag_name: 'nightly' } }, '版本号看不懂']
    ]
    for (const [answer, expected] of cases) {
      const result = await checkForUpdate({ repo: 'o/r', currentVersion: '0.1.0', fetchImpl: fakeFetch(answer).impl })
      expect(result.status).toBe('failed')
      expect(result.status === 'failed' && result.reason).toContain(expected)
    }

    const noRepo = await checkForUpdate({ repo: '', currentVersion: '0.1.0', fetchImpl: fakeFetch({ json: RELEASE }).impl })
    expect(noRepo.status === 'failed' && noRepo.reason).toContain('还没有设置更新来源')
    const badMirror = await checkForUpdate({ repo: 'o/r', currentVersion: '0.1.0', mirrorPrefix: 'http://m', fetchImpl: fakeFetch({ json: RELEASE }).impl })
    expect(badMirror.status === 'failed' && badMirror.reason).toContain('https://')
  })

  it('does not even ask when the source or the mirror is unusable', async () => {
    const { impl, calls } = fakeFetch({ json: RELEASE })
    await checkForUpdate({ repo: 'nope', currentVersion: '0.1.0', fetchImpl: impl })
    await checkForUpdate({ repo: 'o/r', currentVersion: '0.1.0', mirrorPrefix: 'ftp://x', fetchImpl: impl })
    expect(calls).toHaveLength(0)
  })
})

describe('what may be opened in the browser', () => {
  it('allows GitHub and the mirror the user set, and nothing else', () => {
    for (const url of [
      'https://github.com/o/r/releases/download/v1/a.exe',
      'https://objects.githubusercontent.com/x',
      'https://release-assets.githubusercontent.com/x',
      'https://user-images.githubusercontent.com/x'
    ]) {
      expect(isAllowedUpdateUrl(url)).toBe(true)
    }
    expect(isAllowedUpdateUrl('https://m.example.com/https://github.com/o/r/a.exe', 'https://m.example.com')).toBe(true)
    for (const url of [
      'http://github.com/o/r',
      'https://example.com/a.exe',
      'https://github.com.evil.example/a.exe',
      'file:///C:/Windows/system32/cmd.exe',
      '',
      'not a url',
      null
    ]) {
      expect(isAllowedUpdateUrl(url, 'https://m.example.com')).toBe(false)
    }
  })
})
