import { describe, expect, it } from 'vitest'
import { buildDigestPrompt, isSafeQueueFileName } from './queue'

describe('queue file names', () => {
  it('accepts any plain file name and rejects folders, hidden files and reserved names', () => {
    expect(isSafeQueueFileName('旧项目交接备忘_12月.txt')).toBe(true)
    expect(isSafeQueueFileName('report 2026.final.pdf')).toBe(true)
    expect(isSafeQueueFileName('a/b.txt')).toBe(false)
    expect(isSafeQueueFileName('..')).toBe(false)
    expect(isSafeQueueFileName('.tmp')).toBe(false)
    expect(isSafeQueueFileName('NUL.txt')).toBe(false)
    expect(isSafeQueueFileName('bad?.txt')).toBe(false)
    expect(isSafeQueueFileName('')).toBe(false)
    expect(isSafeQueueFileName(undefined)).toBe(false)
  })
})

describe('buildDigestPrompt', () => {
  it('names both folders, lists the files and explains the JSON fields', () => {
    const prompt = buildDigestPrompt('C:\\Vault\\queue', 'C:\\Vault\\inbox', ['a.md', 'b.txt'])

    expect(prompt).toContain('C:\\Vault\\queue')
    expect(prompt).toContain('C:\\Vault\\inbox')
    expect(prompt).toContain('1. a.md')
    expect(prompt).toContain('2. b.txt')
    for (const field of ['title', 'kind', 'topic', 'summary', 'body', 'agent']) {
      expect(prompt).toContain(`"${field}"`)
    }
    expect(prompt).toContain('不要覆盖已有文件')
    expect(prompt).toContain('把它从待消化文件夹里删掉')
  })

  it('only ever points the Agent at the queue and the inbox', () => {
    const prompt = buildDigestPrompt('/q', '/i', ['a.md'])
    expect(prompt).toContain('不要读取或改动经验库里其他文件夹的任何文件')
    expect(prompt).not.toMatch(/entries|trash|skills|history/)
  })

  it('caps a very long list and says how many were left out', () => {
    const names = Array.from({ length: 205 }, (_, idx) => `f${idx}.md`)
    const prompt = buildDigestPrompt('/q', '/i', names)

    expect(prompt).toContain('200. f199.md')
    expect(prompt).not.toContain('f200.md')
    expect(prompt).toContain('… 另有 5 份，请直接看目录')
  })
})
