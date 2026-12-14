import { inflateRawSync, deflateRaw } from 'zlib'
import { promisify } from 'util'
import { WINDOWS_RESERVED } from './fileNames'

/**
 * A small, strict ZIP reader and writer for whole-vault backups, built only on Node built-ins.
 *
 * Writing always produces a standard archive (UTF-8 names, deflate or store) that Windows
 * Explorer can open. Reading trusts nothing: every path is checked, sizes are capped, and a
 * file only comes out when its length and CRC both match, so a damaged or hostile archive is
 * rejected as a whole instead of half-written into the vault.
 */

const deflateRawAsync = promisify(deflateRaw)

export interface ZipSourceFile {
  /** Path inside the archive, for example `entries/lib-1.json`. */
  name: string
  data: Buffer
  mtime: Date
}

export interface ZipEntry {
  name: string
  data: Buffer
  mtime: Date
}

export const ZIP_MAX_ENTRIES = 50_000
export const ZIP_MAX_FILE_BYTES = 256 * 1024 * 1024
export const ZIP_MAX_TOTAL_BYTES = 1024 * 1024 * 1024
export const ZIP_MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024

const LOCAL_HEADER_SIG = 0x04034b50
const CENTRAL_HEADER_SIG = 0x02014b50
const EOCD_SIG = 0x06054b50
const LOCAL_HEADER_LEN = 30
const CENTRAL_HEADER_LEN = 46
const EOCD_LEN = 22
const FLAG_UTF8 = 0x0800
const FLAG_ENCRYPTED = 0x0001
const METHOD_STORE = 0
const METHOD_DEFLATE = 8
const UINT32_MAX = 0xffffffff

const MAX_PATH_LEN = 400
const MAX_SEGMENT_LEN = 180
const ILLEGAL_CHARS = /[<>:"|?*\u0000-\u001f]/

/**
 * A path that can be written inside a vault folder without ever leaving it: relative, forward
 * slashes only, plain Windows-safe segments, no parent-directory jumps.
 */
export function isSafeArchivePath(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > MAX_PATH_LEN) return false
  if (name.includes('\\') || ILLEGAL_CHARS.test(name)) return false
  const path = name.endsWith('/') ? name.slice(0, -1) : name
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false
  for (const segment of path.split('/')) {
    if (!segment || segment === '.' || segment === '..') return false
    if (segment.length > MAX_SEGMENT_LEN || /[. ]$/.test(segment)) return false
    if (WINDOWS_RESERVED.test(segment)) return false
  }
  return true
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/** Standard CRC-32 (the one ZIP uses); `crc32('123456789')` is `0xCBF43926`. */
export function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { time: number; date: number } {
  const stamp = Number.isNaN(date.getTime()) ? new Date(1980, 0, 1) : date
  const year = Math.max(1980, Math.min(2107, stamp.getFullYear()))
  return {
    time: (stamp.getHours() << 11) | (stamp.getMinutes() << 5) | (stamp.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((stamp.getMonth() + 1) << 5) | stamp.getDate()
  }
}

function dosToDate(time: number, date: number): Date {
  return new Date(
    ((date >> 9) & 0x7f) + 1980,
    ((date >> 5) & 0x0f) - 1,
    date & 0x1f,
    (time >> 11) & 0x1f,
    (time >> 5) & 0x3f,
    (time & 0x1f) * 2
  )
}

/** Build a standard ZIP archive from the given files. Throws before writing anything odd. */
export async function createZip(files: ZipSourceFile[]): Promise<Buffer> {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  let total = 0

  for (const file of files) {
    if (!isSafeArchivePath(file.name) || file.name.endsWith('/')) {
      throw new Error(`备份里有不安全的文件路径：${String(file.name)}`)
    }
    const size = file.data.length
    total += size
    if (size > ZIP_MAX_FILE_BYTES || total > ZIP_MAX_TOTAL_BYTES) {
      throw new Error('经验库超过 1 GB，无法一键备份；请直接复制经验库文件夹')
    }

    const nameBytes = Buffer.from(file.name, 'utf-8')
    const crc = crc32(file.data)
    const { time, date } = dosDateTime(file.mtime)

    // Incompressible data is stored as it is; anything else is deflated.
    let method = METHOD_DEFLATE
    let payload: Buffer = await deflateRawAsync(file.data, { level: 6 })
    if (payload.length >= size) {
      method = METHOD_STORE
      payload = file.data
    }

    if (offset + LOCAL_HEADER_LEN + nameBytes.length + payload.length > UINT32_MAX) {
      throw new Error('经验库超过 4 GB，无法一键备份；请直接复制经验库文件夹')
    }

    const local = Buffer.alloc(LOCAL_HEADER_LEN)
    local.writeUInt32LE(LOCAL_HEADER_SIG, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(FLAG_UTF8, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, nameBytes, payload)

    const header = Buffer.alloc(CENTRAL_HEADER_LEN)
    header.writeUInt32LE(CENTRAL_HEADER_SIG, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(FLAG_UTF8, 8)
    header.writeUInt16LE(method, 10)
    header.writeUInt16LE(time, 12)
    header.writeUInt16LE(date, 14)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(payload.length, 20)
    header.writeUInt32LE(size, 24)
    header.writeUInt16LE(nameBytes.length, 28)
    header.writeUInt16LE(0, 30)
    header.writeUInt16LE(0, 32)
    header.writeUInt16LE(0, 34)
    header.writeUInt16LE(0, 36)
    header.writeUInt32LE(0, 38)
    header.writeUInt32LE(offset, 42)
    central.push(header, nameBytes)

    offset += LOCAL_HEADER_LEN + nameBytes.length + payload.length
  }

  if (files.length > 0xffff) throw new Error('经验库里的文件过多，无法一键备份')

  const centralBuffer = Buffer.concat(central)
  const eocd = Buffer.alloc(EOCD_LEN)
  eocd.writeUInt32LE(EOCD_SIG, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuffer.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...parts, centralBuffer, eocd])
}

/** Decode a name that was not flagged as UTF-8: strict UTF-8 first, then GBK (old Chinese tools). */
function decodeName(bytes: Buffer, utf8: boolean): string {
  if (utf8) return bytes.toString('utf-8')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gbk').decode(bytes)
    } catch {
      return bytes.toString('latin1')
    }
  }
}

/**
 * Read every file of a ZIP archive into memory. Anything that is not a plain, safe, intact
 * file makes the whole read fail with a plain-language reason.
 */
export function readZip(buffer: Buffer): ZipEntry[] {
  if (buffer.length < EOCD_LEN) throw new Error('这不是一个有效的压缩包')
  if (buffer.length > ZIP_MAX_ARCHIVE_BYTES) throw new Error('备份文件超过 1 GB，无法读取')

  let eocd = -1
  const lowest = Math.max(0, buffer.length - EOCD_LEN - 0xffff)
  for (let pos = buffer.length - EOCD_LEN; pos >= lowest; pos -= 1) {
    if (
      buffer.readUInt32LE(pos) === EOCD_SIG &&
      buffer.readUInt16LE(pos + 20) === buffer.length - pos - EOCD_LEN
    ) {
      eocd = pos
      break
    }
  }
  if (eocd < 0) throw new Error('这不是一个有效的压缩包')

  const total = buffer.readUInt16LE(eocd + 10)
  const centralSize = buffer.readUInt32LE(eocd + 12)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  if (total === 0xffff || centralSize === UINT32_MAX || centralOffset === UINT32_MAX) {
    throw new Error('暂不支持超过 4 GB 的压缩包')
  }
  if (total > ZIP_MAX_ENTRIES) throw new Error('备份里的文件过多，无法读取')
  if (centralOffset + centralSize > eocd) throw new Error('压缩包已损坏（目录区越界）')

  const files: ZipEntry[] = []
  const centralEnd = centralOffset + centralSize
  let pos = centralOffset
  let sum = 0

  for (let index = 0; index < total; index += 1) {
    if (pos + CENTRAL_HEADER_LEN > centralEnd || buffer.readUInt32LE(pos) !== CENTRAL_HEADER_SIG) {
      throw new Error('压缩包已损坏（目录区读不懂）')
    }
    const flags = buffer.readUInt16LE(pos + 8)
    const method = buffer.readUInt16LE(pos + 10)
    const time = buffer.readUInt16LE(pos + 12)
    const date = buffer.readUInt16LE(pos + 14)
    const crc = buffer.readUInt32LE(pos + 16)
    const packedSize = buffer.readUInt32LE(pos + 20)
    const size = buffer.readUInt32LE(pos + 24)
    const nameLen = buffer.readUInt16LE(pos + 28)
    const extraLen = buffer.readUInt16LE(pos + 30)
    const commentLen = buffer.readUInt16LE(pos + 32)
    const localOffset = buffer.readUInt32LE(pos + 42)

    const nameStart = pos + CENTRAL_HEADER_LEN
    const next = nameStart + nameLen + extraLen + commentLen
    if (next > centralEnd) throw new Error('压缩包已损坏（目录区读不懂）')
    // Some Windows tools (PowerShell's Compress-Archive) separate folders with `\`; read it as `/`
    // and judge the result by the same rules.
    const name = decodeName(buffer.subarray(nameStart, nameStart + nameLen), (flags & FLAG_UTF8) !== 0).replace(/\\/g, '/')
    pos = next

    if (!isSafeArchivePath(name)) throw new Error(`备份里有不安全的文件路径：${name}`)
    if (name.endsWith('/')) continue // a folder entry carries no data
    if ((flags & FLAG_ENCRYPTED) !== 0) throw new Error('暂不支持加密的压缩包')
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new Error('暂不支持这种压缩方式')
    }
    if (packedSize === UINT32_MAX || size === UINT32_MAX || localOffset === UINT32_MAX) {
      throw new Error('暂不支持超过 4 GB 的压缩包')
    }
    if (size > ZIP_MAX_FILE_BYTES) throw new Error('备份里有文件过大，无法读取')
    sum += size
    if (sum > ZIP_MAX_TOTAL_BYTES) throw new Error('备份内容超过 1 GB，无法读取')

    if (
      localOffset + LOCAL_HEADER_LEN > buffer.length ||
      buffer.readUInt32LE(localOffset) !== LOCAL_HEADER_SIG
    ) {
      throw new Error('压缩包已损坏（文件头读不懂）')
    }
    // Sizes are taken from the directory; the local header only says where the data starts,
    // which also covers archives that stream their sizes after the data.
    const dataStart =
      localOffset + LOCAL_HEADER_LEN + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28)
    if (dataStart + packedSize > buffer.length) throw new Error('压缩包已损坏（文件内容越界）')
    const packed = buffer.subarray(dataStart, dataStart + packedSize)

    let data: Buffer
    if (method === METHOD_STORE) {
      data = Buffer.from(packed)
    } else {
      try {
        data = inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) })
      } catch {
        throw new Error('压缩包已损坏（解压失败）')
      }
    }
    if (data.length !== size) throw new Error('压缩包已损坏（大小不符）')
    if (crc32(data) !== crc) throw new Error('压缩包已损坏（校验不通过）')

    files.push({ name, data, mtime: dosToDate(time, date) })
  }

  return files
}
