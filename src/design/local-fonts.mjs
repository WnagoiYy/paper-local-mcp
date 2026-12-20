import { readdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir, platform } from 'node:os'
import { z } from 'zod'

export const familyNames = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\p{Cc}]+$/u),
  )
  .min(1)
  .max(50)
const normalize = (s) => s.normalize('NFC').toLowerCase()
const tag = (b, n) => b.toString('latin1', n, n + 4)
const u16 = (b, n) => b.readUInt16BE(n)
const u32 = (b, n) => b.readUInt32BE(n)
const utf16 = new TextDecoder('utf-16be', { fatal: true })
const check = (ok) => {
  if (!ok) throw Error('Invalid OpenType metadata')
}

// Read only SFNT metadata. TTC table offsets are relative to the collection.
// https://learn.microsoft.com/en-us/typography/opentype/spec/otff
function names(b) {
  const n = u16(b, 2),
    base = u16(b, 4),
    records = new Map()
  check(n <= 4096 && base >= 6 + 12 * n && base <= b.length)
  for (let i = 0; i < n; i++) {
    const r = 6 + 12 * i,
      platform = u16(b, r),
      lang = u16(b, r + 4),
      id = u16(b, r + 6)
    if (
      (id < 256 && ![1, 2, 4, 6, 16, 17].includes(id)) ||
      !(platform === 0 || (platform === 3 && [0, 1, 10].includes(u16(b, r + 2))))
    )
      continue
    const length = u16(b, r + 8),
      start = base + u16(b, r + 10)
    if (!length || length % 2 || length > 512 || start + length > b.length) continue
    let text
    try {
      text = utf16.decode(b.subarray(start, start + length)).trim()
    } catch {
      continue
    }
    if (!text || /\p{Cc}/u.test(text)) continue
    if (!records.has(id)) records.set(id, [])
    const list = records.get(id)
    if (lang === 0x409) list.unshift(text)
    else list.push(text)
  }
  const best = (id) => records.get(id)?.[0]
  const family = best(16) ?? best(1)
  check(family)
  return {
    best,
    family,
    aliases: [...new Set([...(records.get(16) ?? []), ...(records.get(1) ?? [])])],
    name: best(17) ?? best(2),
    fullName: best(4),
    postscriptName: best(6),
  }
}
function variations(b, best) {
  if (!b) return { axes: [] }
  const count = u16(b, 8),
    stride = u16(b, 10),
    start = u16(b, 4)
  check(
    u16(b, 0) === 1 &&
      start >= 16 &&
      count <= 64 &&
      stride >= 20 &&
      start + count * stride <= b.length,
  )
  const axes = Array.from({ length: count }, (_, i) => {
    const r = start + i * stride
    const [min, def, max] = [4, 8, 12].map((off) => b.readInt32BE(r + off) / 65536)
    check(min <= def && def <= max)
    return { tag: tag(b, r), min, default: def, max, hidden: !!(u16(b, r + 16) & 1) }
  })
  const instanceCount = u16(b, 12),
    size = u16(b, 14),
    base = start + count * stride,
    required = 4 + count * 4
  if (!instanceCount) return { axes }
  check(
    instanceCount <= 1024 &&
      [required, required + 2].includes(size) &&
      base + size * instanceCount <= b.length,
  )
  const instances = Array.from({ length: instanceCount }, (_, i) => {
    const r = base + i * size
    const coordinates = Object.fromEntries(
      axes.map((axis, j) => {
        const value = b.readInt32BE(r + 4 + j * 4) / 65536
        check(value >= axis.min && value <= axis.max)
        return [axis.tag, value]
      }),
    )
    return {
      name: best(u16(b, r)),
      coordinates,
      postscriptName: size > required ? best(u16(b, r + required)) : undefined,
    }
  })
  return { axes, instances }
}

export async function readFontFaces(read) {
  const first = await read(0, 12)
  if (u32(first, 0) !== 0x10000 && !['ttcf', 'OTTO', 'true'].includes(tag(first, 0))) return []
  let offsets = [0]
  if (tag(first, 0) === 'ttcf') {
    const count = u32(first, 8)
    check(count > 0 && count <= 128)
    const positions = await read(12, 4 * count)
    offsets = Array.from({ length: count }, (_, i) => u32(positions, i * 4))
  }
  const faces = []
  for (const offset of offsets) {
    const header = offset === 0 ? first : await read(offset, 12)
    check(u32(header, 0) === 0x10000 || ['OTTO', 'true'].includes(tag(header, 0)))
    const count = u16(header, 4)
    check(count > 0 && count <= 256)
    const dir = await read(offset + 12, count * 16)
    const tables = new Map()
    for (let i = 0; i < dir.length; i += 16) {
      const key = tag(dir, i)
      if (!['name', 'OS/2', 'fvar'].includes(key)) continue
      check(!tables.has(key))
      const len = u32(dir, i + 12)
      check(len > 0 && len <= 1024 * 1024)
      tables.set(key, await read(u32(dir, i + 8), key === 'OS/2' ? Math.min(len, 64) : len))
    }
    const os = tables.get('OS/2')
    check(os?.length >= 64 && tables.has('name'))
    const weight = u16(os, 4),
      widthClass = u16(os, 6),
      flags = u16(os, 62)
    check(weight >= 1 && weight <= 1000 && widthClass >= 1 && widthClass <= 9)
    const { best, ...labels } = names(tables.get('name'))
    faces.push({
      ...labels,
      weight,
      widthClass,
      italic: !!(flags & 1),
      oblique: u16(os, 0) >= 4 && !!(flags & 512),
      ...variations(tables.get('fvar'), best),
    })
  }
  return faces
}

async function loadFile(path) {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    let budget = 8 * 1024 * 1024
    return await readFontFaces(async (offset, n) => {
      check(offset + n <= size && (budget -= n) >= 0)
      const b = Buffer.alloc(n)
      const { bytesRead } = await file.read(b, 0, n, offset)
      check(bytesRead === n)
      return b
    })
  } finally {
    await file.close()
  }
}

export function fontDirectories(
  os = platform(),
  home = homedir(),
  env = globalThis.process?.env ?? {},
) {
  if (os === 'darwin')
    return ['/System/Library/Fonts', '/Library/Fonts', join(home, 'Library', 'Fonts')]
  if (os === 'linux')
    return [
      '/usr/share/fonts',
      '/usr/local/share/fonts',
      join(home, '.fonts'),
      join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'fonts'),
    ]
  if (os === 'win32')
    return [
      join(env.WINDIR || 'C:/Windows', 'Fonts'),
      join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts'),
    ]
  return []
}
async function scan() {
  const paths = fontDirectories()
  let incomplete = false,
    unsupported = 0
  const files = []
  for (const dir of paths) {
    try {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory() && !e.isSymbolicLink()) {
          if (paths.length < 512) paths.push(join(dir, e.name))
          else incomplete = true
        }
        if (e.isFile() && /\.(otf|ttf|ttc|otc)$/i.test(e.name)) files.push(join(dir, e.name))
      }
    } catch (e) {
      if (e.code !== 'ENOENT') incomplete = true
    }
  }
  if (files.length > 4096) {
    files.length = 4096
    incomplete = true
  }
  const faces = []
  async function worker() {
    while (files.length) {
      try {
        const found = await loadFile(files.pop())
        if (!found.length) unsupported++
        faces.push(...found)
      } catch {
        incomplete = true
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  return { faces, unsupported, incomplete: incomplete || !faces.length }
}

export function matchFamilies(requested, faces) {
  return Object.fromEntries(
    requested.map((name) => {
      const key = normalize(name)
      const matches = faces.filter((f) => f.aliases.some((s) => normalize(s) === key))
      const unique = new Map()
      for (const { aliases, ...face } of matches) unique.set(JSON.stringify(face), face)
      const styles = [...unique.values()].sort(
        (a, b) =>
          a.widthClass - b.widthClass ||
          Number(a.italic) - Number(b.italic) ||
          a.weight - b.weight ||
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
      )
      const groups = new Map()
      for (const { italic, oblique, widthClass, axes, weight } of styles) {
        const descriptor = { italic, oblique, widthClass, axes }
        const id = JSON.stringify(descriptor)
        if (!groups.has(id)) groups.set(id, { ...descriptor, weights: [] })
        const group = groups.get(id)
        if (!group.weights.includes(weight)) group.weights.push(weight)
      }
      return [name, { available: styles.length > 0, styles, groups: [...groups.values()] }]
    }),
  )
}

let cached,
  expires = 0
export async function localFontInfo(requested) {
  const names = familyNames.parse(requested)
  if (!cached || Date.now() >= expires) {
    cached = scan()
    expires = Date.now() + 60000
  }
  const { faces, incomplete, unsupported } = await cached
  return {
    fontsPerFamily: matchFamilies(names, faces),
    incomplete,
    unsupported,
    scope:
      'Local OpenType files only. Availability means a local family record was found. Paper file usage, activation and remote fonts are unknown.',
  }
}
