import { z } from 'zod'
import { inlineText } from './inline-text.mjs'

const properties = new Set([
  'color',
  'fontWeight',
  'fontStyle',
  'textDecoration',
  'fontSize',
  'fontFamily',
  'lineHeight',
  'letterSpacing',
  'textTransform',
])
export const spansSchema = z
  .array(
    z
      .object({
        length: z.number().int().positive().max(16384),
        style: z.record(z.string().max(512)),
      })
      .strict(),
  )
  .min(1)
  .max(64)

// The browser counts UTF-16 units, excluding line separators from br and blocks.
// JSX offsets must also account for the separators in the visible string.
export function exportRuns(text, spans) {
  if (typeof text !== 'string') throw Error('Inline styles require a text layer')
  let pos = 0
  const runs = []
  for (const { length, style } of spans) {
    for (const [key, v] of Object.entries(style)) {
      if (
        !properties.has(key) ||
        !v ||
        /[;{}<>\\\x00-\x1f]|(?:url|image-set|expression)\s*\(/i.test(v)
      )
        throw Error('Unsupported inline style')
    }
    while (text[pos] === '\n') pos++
    const start = pos
    let units = 0
    while (pos < text.length && units < length) {
      if (text[pos++] !== '\n') units++
    }
    if (
      units !== length ||
      (/[\uD800-\uDBFF]/.test(text[pos - 1]) && /[\uDC00-\uDFFF]/.test(text[pos] ?? ''))
    )
      throw Error('Invalid inline range')
    if (Object.keys(style).length)
      runs.push({ start, end: pos, text: text.slice(start, pos), style })
  }
  if (text.slice(pos).replaceAll('\n', '')) throw Error('Incomplete inline ranges')
  return runs
}

const escapeText = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '<br>')
// Only provide a write-back body for the exact subset accepted by set_text_content.
export function inlineBody(text, runs, base = {}) {
  if (!runs?.length) return
  let cursor = 0,
    html = ''
  for (const run of runs) {
    const css = []
    for (const [key, value] of Object.entries(run.style)) {
      if (key === 'color') {
        const match = /^rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\)$/.exec(value)
        if (!match || match.slice(1).some((n) => Number(n) > 255)) return
        css.push(
          'color:#' +
            match
              .slice(1)
              .map((n) => Number(n).toString(16).padStart(2, '0'))
              .join(''),
        )
      } else if (
        key === 'fontWeight' &&
        value === '700' &&
        (!base.fontWeight || base.fontWeight === '400')
      )
        css.push('font-weight:700')
      else if (
        key === 'fontStyle' &&
        value === 'italic' &&
        (!base.fontStyle || base.fontStyle === 'normal')
      )
        css.push('font-style:italic')
      else if (
        key === 'textDecoration' &&
        ['underline', 'line-through'].includes(value) &&
        (!base.textDecoration || /^none\b/.test(base.textDecoration))
      )
        css.push('text-decoration:' + value)
      else return
    }
    html +=
      escapeText(text.slice(cursor, run.start)) +
      '<span style="' +
      css.join(';') +
      '">' +
      escapeText(run.text) +
      '</span>'
    cursor = run.end
  }
  html += escapeText(text.slice(cursor))
  if (html.length > 4096) return
  try {
    if (inlineText(html).text === text) return html
  } catch {}
}
