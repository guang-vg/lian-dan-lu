import { randomBytes } from 'crypto'
import { deflateRawSync } from 'zlib'
import { describe, expect, it } from 'vitest'
import { crc32, createZip, isSafeArchivePath, readZip } from './zip'
import type { ZipSourceFile } from './zip'

const LOCAL_HEADER_SIG = 0x04034b50
const CENTRAL_HEADER_SIG = 0x02014b50
const EOCD_SIG = 0x06054b50

/**
 * A hand-rolled archive builder for the cases a real writer must never produce:
 * unsafe names, wrong sizes, wrong checksums, encrypted or unsupported entries.
 */
interface RawEntry {
  name: string
  data: Buffer
  method?: number
  flags?: number
  /** Declared uncompressed size; defaults to the real one. */
  size?: number
  /** Declared CRC; defaults to the real one. */
  crc?: number
}

function buildRawZip(entries: RawEntry[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'latin1')
    const method = entry.method ?? 0
    const payload = method === 8 ? deflateRawSync(entry.data) : entry.data
    const local = Buffer.alloc(30)
    local.writeUInt32LE(LOCAL_HEADER_SIG, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(entry.flags ?? 0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(entry.crc ?? crc32(entry.data), 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(entry.size ?? entry.data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    parts.push(local, nameBytes, payload)

    const header = Buffer.alloc(46)
    header.writeUInt32LE(CENTRAL_HEADER_SIG, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(entry.flags ?? 0x0800, 8)
    header.writeUInt16LE(method, 10)
    header.writeUInt32LE(entry.crc ?? crc32(entry.data), 16)
    header.writeUInt32LE(payload.length, 20)
    header.writeUInt32LE(entry.size ?? entry.data.length, 24)
    header.writeUInt16LE(nameBytes.length, 28)
    header.writeUInt32LE(offset, 42)
    central.push(header, nameBytes)
    offset += local.length + nameBytes.length + payload.length
  }
  const centralBuffer = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(EOCD_SIG, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuffer.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, centralBuffer, eocd])
}

function source(name: string, data: Buffer | string, mtime = new Date(2026, 11, 14, 9, 30, 20)): ZipSourceFile {
  return { name, data: typeof data === 'string' ? Buffer.from(data, 'utf-8') : data, mtime }
}

describe('archive paths', () => {
  it('accepts plain relative paths and refuses anything that could leave the folder', () => {
    for (const good of [
      'vault.json',
      'entries/lib-1.json',
      'skills/a-b/references/note.md',
      'a.b/c',
      'entries/' // a folder path
    ]) {
      expect(isSafeArchivePath(good)).toBe(true)
    }
    for (const bad of [
      '',
      '/etc/passwd',
      'C:/Windows/system32',
      '../evil',
      'a/../../evil',
      'a/../b',
      './a',
      'a/./b',
      'a//b',
      'a\\b',
      'con',
      'entries/nul.json',
      'name.',
      'name ',
      'a<b',
      'a|b',
      'a\u0000b',
      'x'.repeat(401),
      42
    ]) {
      expect(isSafeArchivePath(bad)).toBe(false)
    }
  })
})

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(Buffer.from('123456789', 'ascii'))).toBe(0xcbf43926)
    expect(crc32(Buffer.alloc(0))).toBe(0)
  })
})

describe('writing and reading an archive', () => {
  it('round-trips text, binary, empty, nested and non-ASCII files', async () => {
    const binary = randomBytes(64 * 1024)
    const files = [
      source('vault.json', '{"seeded":true}\n'),
      source('entries/lib-1.json', ''),
      source('entries/中文/经验.json', '专题：Windows 发给朋友'),
      source('skills/windows-eb4b49/SKILL.md', '# 技能\n'.repeat(500)),
      source('markdown/lib-1.md', Buffer.concat([binary, Buffer.from([0, 1, 2, 255])])),
      source('emoji-📦.txt', 'ok')
    ]
    const zip = await createZip(files)
    expect(zip.readUInt32LE(0)).toBe(LOCAL_HEADER_SIG)
    expect(zip.readUInt32LE(zip.length - 22)).toBe(EOCD_SIG)

    const read = readZip(zip)
    expect(read.map((file) => file.name)).toEqual(files.map((file) => file.name))
    for (const original of files) {
      const found = read.find((file) => file.name === original.name)
      expect(found?.data.equals(original.data)).toBe(true)
      expect(found?.mtime.getTime()).toBe(original.mtime.getTime())
    }
  })

  it('stores incompressible data as it is and deflates compressible data', async () => {
    const random = await createZip([source('r.bin', randomBytes(200_000))])
    const text = await createZip([source('t.txt', '炼丹炉\n'.repeat(50_000))])

    // The local header of the first entry says which method was used.
    expect(random.readUInt16LE(8)).toBe(0)
    expect(text.readUInt16LE(8)).toBe(8)
    expect(text.length).toBeLessThan(400_000)
    expect(readZip(random)[0].data.length).toBe(200_000)
    expect(readZip(text)[0].data.length).toBe(500_000)
  })

  it('handles an empty archive and many small files', async () => {
    expect(readZip(await createZip([]))).toEqual([])

    const many = Array.from({ length: 3000 }, (_, index) => source(`entries/lib-${index}.json`, `{"id":${index}}`))
    const read = readZip(await createZip(many))
    expect(read).toHaveLength(3000)
    expect(read[2999].data.toString('utf-8')).toBe('{"id":2999}')
  })

  it('reads a name that was not flagged as UTF-8, whatever the old tool used', () => {
    // "中文.txt" in GBK, the way old Chinese zip tools write it.
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x2e, 0x74, 0x78, 0x74])
    const utf8 = Buffer.from('经验.json', 'utf-8')
    const zip = buildRawZip([
      { name: gbk.toString('latin1'), data: Buffer.from('a'), flags: 0 },
      { name: utf8.toString('latin1'), data: Buffer.from('b'), flags: 0 }
    ])
    expect(readZip(zip).map((file) => file.name)).toEqual(['中文.txt', '经验.json'])
  })

  it('refuses to write an unsafe path', async () => {
    await expect(createZip([source('../evil.txt', 'x')])).rejects.toThrow('不安全的文件路径')
    await expect(createZip([source('a\\b.txt', 'x')])).rejects.toThrow('不安全的文件路径')
    await expect(createZip([source('entries/', 'x')])).rejects.toThrow('不安全的文件路径')
  })
})

describe('reading an untrusted archive', () => {
  it('rejects anything that is not a zip, and a truncated one', async () => {
    expect(() => readZip(Buffer.from('not a zip at all'))).toThrow('这不是一个有效的压缩包')
    expect(() => readZip(Buffer.alloc(0))).toThrow('这不是一个有效的压缩包')
    const zip = await createZip([source('a.txt', 'hello')])
    expect(() => readZip(zip.subarray(0, zip.length - 10))).toThrow('这不是一个有效的压缩包')
    expect(() => readZip(zip.subarray(0, 40))).toThrow('这不是一个有效的压缩包')
  })

  it('rejects a path that would leave the vault', () => {
    for (const name of [
      '../evil.txt',
      'a/../../evil.txt',
      '/abs.txt',
      'C:/x.txt',
      // The same attempts written with backslashes, the way some Windows tools separate folders.
      '..\\evil.txt',
      'a\\..\\evil.txt',
      '\\abs.txt',
      'C:\\x.txt'
    ]) {
      expect(() => readZip(buildRawZip([{ name, data: Buffer.from('x') }])), name).toThrow(
        '不安全的文件路径'
      )
    }
  })

  it('reads an archive whose folders are separated by backslashes', () => {
    const zip = buildRawZip([
      { name: 'vault\\history\\', data: Buffer.alloc(0) },
      { name: 'vault\\vault.json', data: Buffer.from('{}') },
      { name: 'vault\\entries\\lib-1.json', data: Buffer.from('{"id":"lib-1"}') }
    ])
    expect(readZip(zip).map((file) => file.name)).toEqual([
      'vault/vault.json',
      'vault/entries/lib-1.json'
    ])
  })

  it('rejects a corrupted file instead of returning wrong bytes', async () => {
    const zip = await createZip([source('a.txt', 'hello world, this is the original content')])
    const flipped = Buffer.from(zip)
    const at = flipped.indexOf(Buffer.from('original'))
    expect(at).toBeGreaterThan(0)
    flipped[at] ^= 0xff
    expect(() => readZip(flipped)).toThrow('压缩包已损坏')

    expect(() =>
      readZip(buildRawZip([{ name: 'a.txt', data: Buffer.from('hello'), crc: 0x12345678 }]))
    ).toThrow('校验不通过')
    expect(() =>
      readZip(buildRawZip([{ name: 'a.txt', data: Buffer.from('hello'), size: 99 }]))
    ).toThrow('大小不符')
  })

  it('rejects an encrypted entry and an unsupported compression method', () => {
    expect(() =>
      readZip(buildRawZip([{ name: 'a.txt', data: Buffer.from('x'), flags: 0x0801 }]))
    ).toThrow('暂不支持加密的压缩包')
    expect(() =>
      readZip(buildRawZip([{ name: 'a.txt', data: Buffer.from('x'), method: 99 }]))
    ).toThrow('暂不支持这种压缩方式')
  })

  it('stops a file that claims to be small but expands without bound', () => {
    const bomb = Buffer.alloc(20 * 1024 * 1024)
    const zip = buildRawZip([{ name: 'bomb.bin', data: bomb, method: 8, size: 100 }])
    expect(zip.length).toBeLessThan(100_000)
    expect(() => readZip(zip)).toThrow('压缩包已损坏')
  })

  it('skips folder entries and reads the files around them', () => {
    const zip = buildRawZip([
      { name: 'entries/', data: Buffer.alloc(0) },
      { name: 'entries/lib-1.json', data: Buffer.from('{"id":"lib-1"}') },
      { name: 'skills/a/SKILL.md', data: Buffer.from('# a') }
    ])
    expect(readZip(zip).map((file) => file.name)).toEqual(['entries/lib-1.json', 'skills/a/SKILL.md'])
  })

  it('rejects a directory whose own path is unsafe', () => {
    expect(() => readZip(buildRawZip([{ name: '../', data: Buffer.alloc(0) }]))).toThrow('不安全的文件路径')
    expect(() => readZip(buildRawZip([{ name: '..\\', data: Buffer.alloc(0) }]))).toThrow('不安全的文件路径')
  })

  it('rejects a file whose data runs past the end of the archive', async () => {
    const zip = await createZip([source('a.txt', 'hello world')])
    expect(() => readZip(zip.subarray(0, zip.length - 30))).toThrow()
  })
})
