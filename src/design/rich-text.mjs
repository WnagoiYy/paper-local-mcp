import { same } from '../desktop/batch-styles.mjs'
import { observedStyle } from '../export/observed-markup.mjs'
import { completePaint } from './paint.mjs'
const check = (v, msg) => {
  if (!v) throw Error(msg)
}
const clean = (s) => (s ?? '').replaceAll('\r\n', '\n')
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
const chars = (s) => Array.from(segmenter.segment(s), (g) => g.segment)

// UIA omits whitespace around inline runs. Restore it only from an actual
// full selection (or the already confirmed body), never from layer labels.
export function locateParts(text, parts) {
  if (!Array.isArray(parts) || !parts.length || typeof text !== 'string') return
  let cursor = 0
  const spans = []
  for (const part of parts) {
    const value = part.trim()
    if (!value) return
    while (cursor < text.length && /[ \n]/.test(text[cursor])) cursor++
    if (!text.startsWith(value, cursor)) return
    spans.push({ start: cursor, end: cursor + value.length, text: value })
    cursor += value.length
  }
  if (!/^[ \n]*$/.test(text.slice(cursor))) return
  return spans
}

export function inlineContent(nodes, parseStyle) {
  let text = ''
  const runs = []
  for (const n of nodes) {
    if (n.nodeName === '#text') {
      text += n.value
      continue
    }
    if (n.tagName === 'br' && !n.attrs.length) {
      text += '\n'
      continue
    }
    check(
      ['span', 'u'].includes(n.tagName) &&
        n.childNodes.length === 1 &&
        n.childNodes[0].nodeName === '#text' &&
        (!n.attrs.length || (n.attrs.length === 1 && n.attrs[0].name === 'style')),
      'Use sibling span or u elements with plain text and an optional style',
    )
    const value = n.childNodes[0].value
    const style = n.attrs.length ? parseStyle(n.attrs[0].value) : { styles: [] }
    const underline = n.tagName === 'u' || !!style.underline
    if (underline || style.styles.length) {
      check(
        value.length && !value.includes('\n') && value.trim() === value,
        'Keep spaces and line breaks outside a styled phrase',
      )
      runs.push({
        start: text.length,
        end: text.length + value.length,
        text: value,
        styles: style.styles,
        underline,
      })
    }
    text += value
  }
  check(runs.length <= 32, 'Use at most 32 styled phrases')
  const boundaries = new Set(Array.from(segmenter.segment(text), (s) => s.index))
  boundaries.add(text.length)
  for (const r of runs)
    check(boundaries.has(r.start) && boundaries.has(r.end), 'Style complete graphemes only')
  return { text, runs }
}

function bodyOK(p, text) {
  const parts = p.node?.editorParts
  return parts && (p.node.textInEditor === text || !!locateParts(text, parts))
}
function* select(p, text, r) {
  check(
    r.start >= 0 && r.end > r.start && text.slice(r.start, r.end) === r.text && bodyOK(p, text),
    'Recheck the inline text and offsets',
  )
  const left = r.end === text.length
  const scope = { start: r.start, end: r.end, phrase: r.text }
  function* send(step) {
    p = yield { ...scope, ...step }
    check(bodyOK(p, text), 'Editor or body changed while selecting a phrase')
  }
  function* extend(piece, reverse = false) {
    const units = chars(piece)
    const direction = reverse ? 'Left' : 'Right'
    let n = 0,
      slow = false
    while (n < units.length) {
      const goal = Math.min(n + (slow ? 1 : 20), units.length)
      const target = reverse ? units.slice(-goal).join('') : units.slice(0, goal).join('')
      yield* send({
        op: 'select',
        key:
          'Shift_L+' +
          Array(goal - n)
            .fill(direction)
            .join('+'),
        selection: target,
      })
      const actual = clean(p.selectedText),
        count = chars(actual).length
      check(
        count > n &&
          count <= goal &&
          actual === (reverse ? units.slice(-count) : units.slice(0, count)).join(''),
        'Inline selection stopped or selected a different phrase',
      )
      slow = count !== goal
      n = count
    }
  }
  yield* send(left ? { op: 'end', key: 'Control_L+End' } : { op: 'home', key: 'Control_L+Home' })
  check(!p.selectedText, 'Could not position text caret')
  if (!left && r.start) {
    yield* extend(text.slice(0, r.start))
    yield* send({ op: 'collapse', key: 'Right' })
    check(!p.selectedText, 'Prefix selection is still active')
  }
  yield* extend(r.text, left)
  return p
}
function matches(p, text, r) {
  check(bodyOK(p, text) && clean(p.selectedText) === r.text, 'Inline text selection changed')
}
function verify(p, r) {
  if (r.underline) check(p.node.underline === true, 'Inline underline did not persist')
  for (const { property, desired } of r.styles ?? [])
    check(
      same(property, p.fields[property]?.value, desired),
      'Unexpected inline ' + property + ' after formatting',
    )
}
export function* formatRuns(p, plan) {
  for (const r of plan.runs) {
    p = yield* select(p, plan.text, r)
    const meta = { phrase: r.text, start: r.start, end: r.end }
    r.styles = completePaint(r.styles, p.props.fillOpacity, 'desired')
    for (const { property, desired } of r.styles) {
      matches(p, plan.text, r)
      const expected = p.fields[property]?.value
      check(
        expected != null && expected !== '' && expected !== '－',
        'Mixed or missing property on phrase: ' + property,
      )
      if (same(property, expected, desired)) continue
      const before = p.node.editorParts,
        index = p.fields[property].index
      p = yield { ...meta, op: 'stage_inline', property, desired, expected }
      check(
        p.fields[property]?.index === index &&
          same(property, p.fields[property]?.value, desired) &&
          JSON.stringify(before) === JSON.stringify(p.node?.editorParts) &&
          (!p.selectedText || clean(p.selectedText) === r.text),
        'Inline field or body changed before commit',
      )
      p = yield { ...meta, op: 'commit_inline', property, desired, key: 'Return' }
      matches(p, plan.text, r)
      check(same(property, p.fields[property]?.value, desired), 'Inline property not applied')
    }
    if (r.underline && p.node.underline !== true) {
      check(p.node.underline === false, 'No clear underline state for phrase')
      p = yield { ...meta, op: 'underline', key: 'Control_L+u' }
      matches(p, plan.text, r)
    }
    verify(p, r)
  }
  p = yield { op: 'select_all', key: 'Control_L+a' }
  check(
    p.node?.fullTextSelected &&
      p.node.textInEditor === plan.text &&
      clean(p.selectedText) === plan.text,
    'Formatted text differs from the requested body',
  )
  return p
}

// Recheck every requested range after reopening. Include the unaffected
// visible runs too so an exported span does not silently lose its base color.
export function* readRuns(p, text, requested = [], uniform) {
  const parts = locateParts(text, p.node?.editorParts)
  check(
    parts && p.node.fullTextSelected && clean(p.selectedText) === text,
    'Select the full text before reading styles',
  )
  const edges = new Set([0, text.length])
  for (const r of [...parts, ...requested]) {
    edges.add(r.start)
    edges.add(r.end)
  }
  const positions = [...edges].sort((a, b) => a - b)
  check(positions.length <= 194, 'Too many distinct inline ranges')
  const styles = []
  for (let i = 1; i < positions.length; i++) {
    const start = positions[i - 1],
      end = positions[i],
      value = text.slice(start, end)
    if (!value.trim()) continue
    const r = { start, end, text: value }
    const expected = requested.find((a) => a.start <= start && end <= a.end)
    p = yield* select(p, text, r)
    matches(p, text, r)
    if (expected) verify(p, expected)
    // On an originally uniform body, reject a change that leaked beyond
    // the requested range, even if the requested phrase itself looks right.
    if (uniform) {
      for (const [k, v] of Object.entries(uniform.values)) {
        if (v == null || v === '－' || expected?.styles.some((s) => s.property === k)) continue
        check(same(k, v, p.fields[k]?.value), 'Inline ' + k + ' changed outside its target phrase')
      }
      if (!expected?.underline && uniform.underline != null)
        check(p.node.underline === uniform.underline, 'Underline changed outside its target phrase')
    }
    const { fill, fillOpacity, fontSize, lineHeight, tracking } = p.props
    const style = observedStyle({ fill, fillOpacity, fontSize, lineHeight, tracking })
    if (p.node.underline === true) style.textDecoration = 'underline'
    styles.push({ ...r, style, observedAt: Date.now() })
  }
  p = yield { op: 'select_all', key: 'Control_L+a' }
  check(
    p.node?.fullTextSelected && p.node.textInEditor === text && clean(p.selectedText) === text,
    'Text changed while reading inline styles',
  )
  return { p, styles }
}
