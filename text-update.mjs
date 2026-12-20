import { parseFragment } from 'parse5'
import { z } from 'zod'
import { idSchema } from './node-id.mjs'
import { textChords } from './text-key.mjs'
import { selected, candidateLines, ambiguousLines, checkLines } from './line-review.mjs'
import { locateParts, inlineContent, formatRuns, readRuns } from './rich-text.mjs'

const clean = (s) => s.replace(/\r\n/g, '\n')
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const requireState = (ok, msg) => {
  if (!ok) throw Error(msg)
}
export function editorInfo(canvas, lines, selected) {
  const groups = canvas.split(/(?:^|\n)[ \t]*\d+ group [^\n]*\n/)
  if (groups.length !== 2) return {}
  const parts = groups[1].split('\n').flatMap((line) => {
    const m = line.match(/^[ \t]*\d+ text (?:\([^)]*\) ?)?(.*)$/)
    return m ? [m[1].replace(/\r$/, '')] : []
  })
  if (!parts.length) return {}
  // Adjacent text fragments can be inline runs. A full selection is the
  // authority for line breaks. Never invent a newline for every style run.
  const full = selected == null ? null : clean(selected)
  const visible = parts.map((s) => s.trimEnd()).join('')
  const matches =
    (parts.length > 1 && !!locateParts(full, parts)) ||
    (full != null &&
      full
        .split('\n')
        .map((s) => s.trimEnd())
        .join('') === visible &&
      (parts.length === 1
        ? full.trimEnd() === parts[0].trimEnd()
        : full.replaceAll('\n', '').trimEnd() === parts.join('').trimEnd()))
  const textInEditor = matches ? full : parts.length === 1 ? parts[0] : null
  const start = lines.findLastIndex((l) => /^\d+ button .* Font style ID:/.test(l))
  const at = lines.findIndex((l, i) => i > start && /^\d+ text \([^)]*\) Underline$/.test(l))
  const stop = lines.findIndex((l, i) => i > at && /^\d+ text \([^)]*\) Stroke$/.test(l))
  const controls = lines.slice(at + 1, stop)
  const underline =
    start < 0 || at < 0 || stop <= at
      ? undefined
      : controls.some((l) => /^\d+ text field .* \(settable, string\) Value: [\d.]+/.test(l))
        ? true
        : controls.length === 2 && /^\d+ button \([^)]*\)$/.test(controls[0])
          ? false
          : undefined
  return { editorParts: parts, textInEditor, fullTextSelected: matches, underline }
}
export function parseBody(html, parseStyles) {
  const errors = []
  const children = parseFragment(html, { onParseError: (e) => errors.push(e) }).childNodes
  let formatting,
    underline = false,
    parts = children
  if (
    children.length === 1 &&
    ['span', 'u'].includes(children[0].tagName) &&
    (!children[0].attrs.length ||
      (parseStyles && children[0].attrs.length === 1 && children[0].attrs[0].name === 'style'))
  ) {
    underline = children[0].tagName === 'u'
    if (children[0].attrs.length) {
      formatting = parseStyles(children[0].attrs[0].value)
      underline ||= formatting.underline
    }
    parts = children[0].childNodes
  }
  const inline =
    parseStyles &&
    parts === children &&
    parts.length > 1 &&
    parts.some((n) => ['u', 'span'].includes(n.tagName))
      ? inlineContent(parts, parseStyles)
      : undefined
  const text =
    inline?.text ??
    parts
      .map((n) => {
        if (n.nodeName === '#text') return n.value
        if (n.tagName === 'br' && !n.attrs.length) return '\n'
        throw Error(
          'Use plain text, br and at most one enclosing span or u. No attributes or nested formatting.',
        )
      })
      .join('')
  requireState(
    !errors.length &&
      text.length > 0 &&
      text.length <= 1024 &&
      !text.startsWith(' ') &&
      text.split('\n').every((s) => s.length && s.trimEnd() === s) &&
      (!/\n /.test(text) ||
        (!inline?.runs.length && /^[ -~\n]+$/.test(text) && text.split('\n').length <= 128)) &&
      !/[\x00-\x09\x0b-\x1f\x7f]/.test(text),
    'Use nonempty lines up to 1024 characters total. Indents require plain ASCII without inline runs. No initial or trailing spaces.',
  )
  return {
    text,
    underline,
    ...(formatting ? { styles: formatting.styles } : {}),
    ...(inline?.runs.length ? { runs: inline.runs } : {}),
  }
}

function* writeRuns(before, from, to, insert) {
  let expected = before
  let cursor = from
  for (const { text, key } of textChords(insert)) {
    expected = expected.slice(0, cursor) + text + expected.slice(to)
    cursor += text.length
    to = cursor
    yield { op: 'input', key, expected, text }
  }
  return expected
}

// Each non-ASCII grapheme is an anchor. Plan all changes before moving the
// caret. Working from right to left keeps offsets into the old text valid.
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
const graphemes = (s) => Array.from(segmenter.segment(s), (r) => r.segment)
function spans(text) {
  const anchors = [],
    gaps = [{ at: 0, value: '' }]
  for (const { segment, index } of segmenter.segment(text)) {
    if (/^[ -~]$/.test(segment)) gaps.at(-1).value += segment
    else {
      anchors.push(segment)
      gaps.push({ at: index + segment.length, value: '' })
    }
  }
  return { anchors, gaps }
}
function selectSteps(body, chars, reverse = false) {
  const result = []
  const direction = reverse ? 'Left' : 'Right'
  for (let i = 0; i < chars.length; i += 20) {
    const n = Math.min(chars.length, i + 20)
    result.push({
      op: 'select',
      key:
        'Shift_L+' +
        Array(n - i)
          .fill(direction)
          .join('+'),
      expected: body,
      selection: (reverse ? chars.slice(-n) : chars.slice(0, n)).join(''),
    })
  }
  return result
}
function changeSpan(before, start, old, target) {
  let left = 0,
    right = 0
  while (left < Math.min(old.length, target.length) && old[left] === target[left]) left++
  while (
    right < Math.min(old.length, target.length) - left &&
    old.at(-1 - right) === target.at(-1 - right)
  )
    right++
  // If a shortened value is requested, retype one unchanged neighbour so
  // this operation still replaces a selection without using a delete key.
  if (left + right === target.length) {
    if (right) right--
    else if (left) left--
  }
  const next = target.slice(left, target.length - right)
  requireState(next.length > 0, 'An entire run cannot be removed without replacing text')
  const from = start + left,
    to = start + old.length - right
  const selection = before.slice(from, to)
  const result = []
  if (to === before.length) {
    result.push(
      { op: 'end', key: 'Control_L+End', expected: before },
      ...selectSteps(before, graphemes(selection), true),
    )
  } else {
    result.push({ op: 'home', key: 'Control_L+Home', expected: before })
    if (from) {
      result.push(...selectSteps(before, graphemes(before.slice(0, from))), {
        op: 'collapse',
        key: 'Right',
        expected: before,
      })
    }
    result.push(...selectSteps(before, graphemes(selection)))
  }
  result.push(...writeRuns(before, from, to, next))
  return result
}
export function textPlan(before, target, windowsUnicode = false) {
  if (before === target) return []
  if (/^[\x20-\x7e\n]+$/.test(target)) return [...writeRuns(before, 0, before.length, target)]
  requireState(
    before.length <= 16384 && target.length <= 1024,
    'Split a long edit into smaller text layers',
  )
  const a = spans(before),
    b = spans(target)
  if (windowsUnicode && !eq(a.anchors, b.anchors)) {
    requireState(
      [before, target].every(
        (s) => s.trim() && s.length <= 512 && s.isWellFormed() && !/[\p{Cc}\u2028\u2029]/u.test(s),
      ),
      'Windows Unicode replacement requires two nonempty single lines up to 512 UTF-16 units',
    )
    return [{ op: 'input_unicode', before, expected: target }]
  }
  requireState(
    eq(a.anchors, b.anchors),
    'Cannot enter new Unicode characters. Retain the existing non-ASCII text and line breaks.',
  )
  const result = []
  let current = before
  for (let i = a.gaps.length - 1; i >= 0; i--) {
    const { at, value } = a.gaps[i]
    if (value === b.gaps[i].value) continue
    const steps = changeSpan(current, at, value, b.gaps[i].value)
    requireState(result.length + steps.length <= 512, 'Split long text changes into fewer runs')
    result.push(...steps)
    current = steps.at(-1).expected
  }
  requireState(current === target, 'Text reconstruction mismatch')
  return result
}

export const editorMatches = (p, expected) => {
  if (!p.node?.editorParts) return false
  if (p.node.textInEditor === expected) return true
  const parts = p.node.editorParts
  if (parts.length > 1 && locateParts(expected, parts)) return true
  if (
    expected.endsWith('\n') &&
    eq(
      parts,
      expected.split('\n').map((s) => s.trim()),
    )
  )
    return true
  return eq(
    parts,
    expected.split('\n').map((s) => s.trimEnd()),
  )
}
export function* textFlow(p, plan, { deferReadback = false, windowsUnicode = false } = {}) {
  const before = p.node?.textInEditor
  requireState(
    typeof before === 'string' && selected(p, before),
    'Reopen one text layer and verify that its whole body is selected',
  )
  if (plan.underline) requireState(p.node.underline !== undefined, 'Underline controls not visible')
  const commands = textPlan(before, plan.text, windowsUnicode)
  for (const step of commands) {
    let previous = clean(p.selectedText ?? '')
    p = yield step
    if (step.op === 'select') {
      // Chromium may coalesce repeated arrow events. Continue only from an
      // exact shorter prefix/suffix, one reviewed grapheme at a time.
      const left = step.key.endsWith('+Left')
      let actual = clean(p.selectedText ?? '')
      while (actual !== step.selection) {
        const extendsSelection = left
          ? actual.endsWith(previous) && step.selection.endsWith(actual)
          : actual.startsWith(previous) && step.selection.startsWith(actual)
        requireState(
          editorMatches(p, step.expected) && actual.length > previous.length && extendsSelection,
          'Selection stopped advancing or did not match the intended text',
        )
        previous = actual
        p = yield { ...step, key: left ? 'Shift_L+Left' : 'Shift_L+Right', extendFrom: actual }
        actual = clean(p.selectedText ?? '')
      }
    }
    requireState(
      editorMatches(p, step.expected) && clean(p.selectedText ?? '') === (step.selection ?? ''),
      'Unexpected body or selection. Inspect the text and input method before continuing.',
    )
  }
  if (commands.length) {
    p = yield { op: 'select_all', key: 'Control_L+a' }
    requireState(candidateLines(p, plan.text), 'The full text differs from the requested value')
  }
  if (plan.underline && p.node.underline !== true) {
    requireState(p.node.underline === false, 'Check underline state before formatting')
    p = yield { op: 'underline', key: 'Control_L+u' }
    requireState(
      candidateLines(p, plan.text) && p.node.underline === true,
      'Could not confirm underline',
    )
  }
  if (plan.runs) p = yield* formatRuns(p, plan)
  p = yield { op: 'finish', key: 'Escape' }
  requireState(!p.node.editorParts, 'Editor is still open')
  if (deferReadback) return
  return yield* verifyText(p, plan)
}
export function* verifyText(p, plan, uniform) {
  p = yield { op: 'reopen', key: 'Return' }
  requireState(
    candidateLines(p, plan.text) && (!plan.underline || p.node.underline === true),
    'Reopened text or underline does not match',
  )
  let textRuns
  if (ambiguousLines(p)) yield* checkLines(p, plan.text)
  if (plan.runs) {
    const result = yield* readRuns(p, plan.text, plan.runs, uniform)
    p = result.p
    textRuns = result.styles
  }
  p = yield { op: 'exit', key: 'Escape' }
  requireState(!p.node.editorParts, 'Unable to exit the editor')
  return {
    verified: true,
    text: plan.text,
    underlineRequested: plan.underline,
    ...(textRuns ? { textRuns } : {}),
  }
}

export function wholeTextActions({ act, sky, refs, tool, guard, batch }) {
  let pending
  const update = z.object({ nodeId: idSchema, html: z.string().min(1).max(4096) }).strict()
  const schema = {
    updates: z.array(update).min(1).max(100).optional(),
    fileId: z.string().optional(),
  }
  function signature(p, pos) {
    return JSON.stringify([
      p.file,
      p.page,
      p.addressHint,
      p.node?.kind,
      p.layers.map((r, i) => (i === pos ? [r.type, r.index] : r)),
    ])
  }
  async function run(a, first) {
    const previous = pending
    pending = undefined
    let job, step
    const result = await act(a, (window, p) => {
      if (first) {
        const { nodeId, html } = a.updates[0]
        requireState(a.fileId === undefined || p.file === a.fileId, 'File mismatch')
        refs.requireNode(p, nodeId)
        const pos = Number(nodeId.split('.')[2])
        requireState(
          p.node?.kind === 'text' && !p.node.editorParts,
          'Select and confirm a closed text layer first',
        )
        job = { pos, base: signature(p, pos), plan: parseBody(html), count: 0 }
        step = { op: 'open', key: 'Return' }
      } else {
        requireState(
          previous && previous.revision === a.revision && previous.step.op === a.operation,
          'Recheck the pending text action and revision',
        )
        job = previous
        step = job.step
      }
      requireState(
        signature(p, job.pos) === job.base &&
          !p.fields.name &&
          !p.fields.pageName &&
          !p.components.menuOpen &&
          !p.comments,
        'Text node changed',
      )
      if (!['open', 'reopen'].includes(step.op))
        requireState(p.node.editorParts, 'Editor is closed')
      else requireState(!p.node.editorParts, 'Editor already open')
      return sky.press_key({ window, key: step.key })
    })
    const p = result.after
    try {
      requireState(
        signature(p, job.pos) === job.base &&
          !p.fields.name &&
          !p.fields.pageName &&
          !p.components.menuOpen &&
          !p.comments,
        'Selection, address or layer list changed',
      )
      if (first) job.iterator = textFlow(p, job.plan)
      const next = job.iterator.next(p)
      const steps = ++job.count
      if (next.done) return { ...result, steps, finished: true, ...next.value }
      job.step = next.value
      job.revision = p.revision
      pending = job
      const { key, ...review } = next.value
      return { ...result, steps, finished: false, next: review }
    } catch (e) {
      return { ...result, finished: false, stopped: true, warning: e.message }
    }
  }
  tool(
    'continue_text_content',
    'Perform one reviewed text step. For a planned batch include textId, revision, file, page and the next operation. Check each result. Full text is reopened after edits.',
    {
      ...guard,
      textId: z.string().uuid().optional(),
      operation: z.enum([
        'select_node',
        'begin_rename',
        'cancel_field',
        'open',
        'preview',
        'close_preview',
        'stage_style',
        'commit_style',
        'stage_inline',
        'commit_inline',
        'input',
        'input_unicode',
        'home',
        'end',
        'select',
        'collapse',
        'select_all',
        'review_line',
        'underline',
        'finish',
        'reopen',
        'exit',
      ]),
    },
    (a) => (a.textId ? batch.advance(a) : run(a, false)),
  )
  return {
    schema,
    begin: (a) => {
      if (a.revision == null && a.page == null && a.file == null) {
        pending = undefined
        return batch.begin(a)
      }
      z.object(guard).parse(a)
      requireState(a.updates.length === 1, 'For a batch pass only fileId and updates')
      return run(a, true)
    },
  }
}
