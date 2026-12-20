import { z } from 'zod'

const pattern = z.string().max(300)
export const searchShape = {
  textValue: pattern.optional(),
  namePattern: pattern.optional(),
  filters: z
    .array(z.object({ styleName: pattern.optional(), styleValue: pattern.optional() }).strict())
    .max(32)
    .optional(),
}

export function glob(pattern, s) {
  const segments = pattern.toLowerCase().split('*')
  let text = String(s).toLowerCase()
  if (segments.length === 1) return segments[0] === text
  const first = segments.shift(),
    last = segments.pop()
  if (!text.startsWith(first) || !text.endsWith(last) || first.length + last.length > text.length)
    return false
  text = text.slice(first.length, text.length - last.length)
  for (const part of segments) {
    const i = text.indexOf(part)
    if (i < 0) return false
    text = text.slice(i + part.length)
  }
  return true
}

function rgba(raw) {
  const s = raw.trim().toLowerCase()
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(s)) {
    const hex = s.length < 6 ? [...s.slice(1)].map((c) => c + c).join('') : s.slice(1)
    return hex.padEnd(8, 'f')
  }
  if (s === 'transparent') return '00000000'
  const m = s.match(
    /^rgba?\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*[,/]\s*(\d*\.?\d+%?))?\s*\)$/,
  )
  if (!m) return
  const rgb = m.slice(1, 4).map(Number)
  const a = m[4] == null ? 1 : parseFloat(m[4]) / (m[4].endsWith('%') ? 100 : 1)
  if (rgb.some((c) => c > 255) || a > 1) return
  return [...rgb, Math.round(a * 255)].map((c) => c.toString(16).padStart(2, '0')).join('')
}
const property = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
const token = (s) =>
  s
    .trim()
    .match(/^(?:var\(\s*(--[\w-]+)\s*\)|(--[\w-]+))$/)
    ?.slice(1)
    .find(Boolean)
const fragments = /rgba?\([^)]*\)|#[\da-f]{3,8}\b|var\(\s*--[\w-]+\s*\)/gi

export function matchNode(a, { name, text, styles = {}, declared = {} }) {
  if (
    (a.name !== undefined && a.name !== name) ||
    (a.namePattern !== undefined && !glob(a.namePattern, name))
  )
    return
  const matched = []
  if (a.textValue !== undefined) {
    if (text == null || !glob(a.textValue, text)) return
    matched.push({ textValue: text })
  }
  const entries = new Map(Object.entries(styles).map(([k, v]) => [property(k), String(v)]))
  for (const f of a.filters ?? []) {
    const key = property(f.styleName ?? '*'),
      query = f.styleValue ?? '*'
    const color = rgba(query),
      ref = token(query)
    const hits = []
    for (const [styleName, value] of entries) {
      if (!glob(key, styleName)) continue
      const source = declared[styleName] ?? value
      const binding = token(source)
      if (ref) {
        if (binding === ref || source.match(fragments)?.some((v) => token(v) === ref))
          hits.push({ styleName, styleValue: 'var(' + ref + ')' })
        continue
      }
      const fragment = color && value.match(fragments)?.find((v) => rgba(v) === color)
      if (
        fragment ||
        glob(query, value) ||
        (color && color === rgba(value)) ||
        (binding && glob(query, source))
      )
        hits.push({ styleName, styleValue: binding ? 'var(' + binding + ')' : (fragment ?? value) })
    }
    if (!hits.length) return
    for (const h of hits)
      if (!matched.some((m) => m.styleName === h.styleName && m.styleValue === h.styleValue))
        matched.push(h)
  }
  return matched
}

// Test the full conjunction against each phrase. A red word next to an
// underlined blue word must not match "red AND underlined".
export function matchObserved(a, node) {
  const ordinary = matchNode(a, node)
  if (!a.filters?.length || !node.textRuns?.length) return ordinary && { matched: ordinary }
  const matchedRuns = []
  const all = new Map()
  for (const run of node.textRuns) {
    const evidence = matchNode(a, { ...node, styles: { ...node.styles, ...run.style } })
    if (!evidence) continue
    for (const hit of evidence) all.set(JSON.stringify(hit), hit)
    const { start, end, text, observedAt } = run
    matchedRuns.push({ start, end, text, observedAt, matched: evidence })
  }
  if (matchedRuns.length) return { matched: [...all.values()], matchedRuns }
  return ordinary && { matched: ordinary }
}
