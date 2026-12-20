import { parseFragment } from 'parse5'

export function normalizedStyles(styles) {
  return Object.fromEntries(
    Object.entries(styles).map(([key, input]) => {
      const v = String(input)
      if (key === 'color' && /^#[0-9a-f]{6}$/i.test(v))
        return [
          key,
          'rgb(' +
            v
              .slice(1)
              .match(/../g)
              .map((s) => parseInt(s, 16))
              .join(', ') +
            ')',
        ]
      if (key === 'fontWeight' && ['400', '700', 'bold', 'normal'].includes(v))
        return [key, { bold: '700', normal: '400' }[v] ?? v]
      if (key === 'fontStyle' && ['normal', 'italic'].includes(v)) return [key, v]
      if (key === 'textDecoration' && ['none', 'underline', 'line-through'].includes(v))
        return [key, v]
      throw Error('Unsupported inline text style')
    }),
  )
}
const tags = new Map([
  ['span', {}],
  ['b', { fontWeight: '700' }],
  ['strong', { fontWeight: '700' }],
  ['em', { fontStyle: 'italic' }],
  ['i', { fontStyle: 'italic' }],
  ['u', { textDecoration: 'underline' }],
  ['s', { textDecoration: 'line-through' }],
])
const keys = new Map([
  ['font-weight', 'fontWeight'],
  ['font-style', 'fontStyle'],
  ['text-decoration', 'textDecoration'],
  ['color', 'color'],
])
export function inlineText(html) {
  const invalid = () => {
    throw Error('Use literal text, br and supported inline formatting only')
  }
  const root = parseFragment(html, { onParseError: invalid, sourceCodeLocationInfo: true })
  const parts = []
  let rich = false
  function walk(node, styles, depth) {
    if (depth > 12 || parts.length >= 64) invalid()
    if (node.nodeName === '#text' || (node.tagName === 'br' && !node.attrs.length)) {
      parts.push({ text: node.nodeName === '#text' ? node.value : '\n', styles })
      return
    }
    if (!tags.has(node.tagName) || !node.sourceCodeLocation?.endTag || node.attrs.length > 1)
      invalid()
    const own = { ...tags.get(node.tagName) }
    if (node.attrs.length) {
      const [{ name, value }] = node.attrs
      if (name !== 'style') invalid()
      for (const item of value.split(';')) {
        if (!item.trim()) continue
        const [key, v, ...rest] = item.split(':')
        const prop = keys.get(key.trim().toLowerCase())
        if (!prop || !v || rest.length || Object.hasOwn(own, prop)) invalid()
        own[prop] = v.trim().toLowerCase()
      }
    }
    if (Object.keys(own).length) rich = true
    const next = { ...styles, ...normalizedStyles(own) }
    for (const child of node.childNodes) walk(child, next, depth + 1)
  }
  for (const child of root.childNodes) walk(child, {}, 0)
  const text = parts.map((p) => p.text).join('')
  if (
    !text ||
    text.length > 4096 ||
    /[\x00-\x09\x0b-\x1f\x7f]/.test(text) ||
    text.split('\n').some((s) => !s.trim())
  )
    invalid()
  return { text, parts: rich ? parts : undefined }
}
