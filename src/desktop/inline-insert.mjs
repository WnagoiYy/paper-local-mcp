import { formatRuns, readRuns } from '../design/rich-text.mjs'
import { same } from './batch-styles.mjs'
import { editorNameMatches } from '../design/node-id.mjs'
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const check = (ok, msg) => {
  if (!ok) throw Error(msg)
}
const text = (p) => p.selectedText?.replaceAll('\r\n', '\n')
const full = (p, n) =>
  p.node?.kind === 'text' &&
  p.node.fullTextSelected &&
  p.node.textInEditor === n.text &&
  text(p) === n.text
const context = (p) =>
  p.node?.kind === 'text' &&
  p.node.editorParts &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.components?.menuOpen &&
  !p.components?.visible &&
  !p.resourceTitle?.editing &&
  !p.panels?.theme &&
  !p.comments
const step = (op, label) => ({ op, label, args: {} })
export const overridden = (n, key) => n.runs?.some((r) => r.styles.some((s) => s.property === key))

// Keep the executable instruction in the generator. continue_insert only accepts
// the job, revision and operation, never a keyboard chord or arbitrary field.
function* drive(p, iterator, mode) {
  const start = p
  let cursor = iterator.next()
  while (!cursor.done) {
    const { key, op: action, ...detail } = cursor.value
    const instruction = {
      op: 'insert_inline',
      args: { action, mode, ...detail },
      key,
      anchor: start.addressHint,
      label:
        mode === 'read'
          ? 'Check the selected phrase and its native style.'
          : 'Review the selected phrase before continuing.',
    }
    p = yield instruction
    check(
      context(p) &&
        p.addressHint === start.addressHint &&
        equal(p.layers, start.layers) &&
        p.file === start.file &&
        p.page === start.page,
      'Text row, editor or address changed during inline operation',
    )
    if (mode === 'read')
      check(
        equal(p.node.editorParts, start.node.editorParts),
        'Text fragments changed during inline readback',
      )
    cursor = iterator.next(p)
  }
  return { p, value: cursor.value }
}
export function* inspectInline(p, n, uniform) {
  check(full(p, n), 'Reopen the expected full text before inspecting styles')
  const result = yield* drive(p, readRuns(p, n.text, n.runs ?? [], uniform), 'read')
  return { p: result.p, textRuns: result.value.styles }
}

export function* insertInline(p, n, at, defer, alreadyChecked = false) {
  const original = p.layers
  check(original[at]?.type === 'text' && p.node?.kind === 'text', 'Select the new text layer first')
  // Unlike a newly typed row, a duplicate can have exactly the same label
  // and contents as a sibling. Confirm the offset before changing its runs.
  if (!alreadyChecked) {
    const base = p
    const opened = yield step(
      'begin_rename',
      'Check the new text layer position without renaming it.',
    )
    check(opened.fields.name, 'The text layer name editor did not open')
    p = yield step('cancel_field', 'Close the name editor without typing.')
    const others = (rows) => rows.filter((_, i) => i !== at)
    check(
      opened.editingLayerOffset === at &&
        editorNameMatches(base, original[at], opened.fields.name.value) &&
        opened.addressHint &&
        opened.addressHint === p.addressHint &&
        p.layers[at]?.name === original[at].name &&
        p.layers[at]?.type === 'text' &&
        equal(others(original), opened.layers) &&
        equal(others(original), others(p.layers)) &&
        !p.fields.name &&
        p.node?.kind === 'text' &&
        equal(opened.props, p.props),
      'Wrong text layer selected for inline formatting',
    )
  }
  const base = p
  p = yield step('begin_text', 'Confirm the full body before applying inline styles.')
  check(
    full(p, n) && context(p) && equal(p.layers, base.layers) && p.addressHint === base.addressHint,
    'The new body or selected layer differs from the plan',
  )
  const properties = new Set(n.runs.flatMap((r) => r.styles.map((s) => s.property)))
  const uniform =
    p.node.editorParts.length === 1
      ? {
          values: Object.fromEntries([...properties].map((k) => [k, p.fields[k]?.value])),
          underline: n.runs.some((r) => r.underline) ? p.node.underline : undefined,
        }
      : undefined
  for (const s of n.styles)
    if (properties.has(s.property))
      check(
        same(s.property, p.fields[s.property]?.value, s.value),
        'Incorrect base text style: ' + s.property,
      )
  p = (yield* drive(p, formatRuns(p, n), 'write')).p
  const close = function* (label) {
    p = yield step('end_text', label)
    check(
      !p.node?.editorParts &&
        p.node?.kind === 'text' &&
        equal(p.layers, base.layers) &&
        p.addressHint === base.addressHint,
      'Text layer changed when closing the inline editor',
    )
  }
  yield* close('Close the formatted body and inspect the layer.')
  if (defer) return { p, uniform }
  p = yield step('begin_text', 'Reopen to verify each formatted phrase.')
  check(
    p.addressHint === base.addressHint && equal(p.layers, base.layers),
    'Reopened a different text layer',
  )
  const verified = yield* inspectInline(p, n, uniform)
  yield* close('Finish checking the formatted text layer.')
  return { p, textRuns: verified.textRuns }
}

export function inlineInput({ sky, window, p, state, step, validate }) {
  const {
    key,
    anchor,
    args: { action, phrase, property, desired, expected, mode },
  } = step
  check(context(p) && anchor && p.addressHint === anchor, 'Inspect the selected text editor again')
  const selected = state.accessibility.selected_text?.replaceAll('\r\n', '\n')
  if (action === 'stage_inline' || action === 'commit_inline') {
    const field = p.fields[property]
    check(
      mode === 'write' &&
        ['fill', 'fillOpacity', 'fontSize', 'lineHeight', 'tracking'].includes(property) &&
        field &&
        same(property, field.value, expected ?? desired),
      'Inline property changed before input',
    )
    if (action === 'stage_inline') {
      check(phrase && selected === phrase, 'Inline selection changed before staging')
      return sky.set_value({
        window,
        element_index: field.index,
        value: validate(property, desired),
      })
    }
    check(!selected || selected === phrase, 'Selection changed while staging the style')
    return sky.press_key({ window, key: 'Return' })
  }
  if (action === 'underline') {
    check(
      mode === 'write' && phrase && selected === phrase && p.node.underline === false,
      'Check underline state and selected phrase',
    )
    return sky.press_key({ window, key: 'Control_L+u' })
  }
  const navigation = {
    home: 'Control_L+Home',
    end: 'Control_L+End',
    collapse: 'Right',
    select_all: 'Control_L+a',
  }
  check(
    action === 'select'
      ? /^Shift_L(?:\+Left){1,20}$|^Shift_L(?:\+Right){1,20}$/.test(key)
      : Object.hasOwn(navigation, action) && navigation[action] === key,
    'Unknown inline selection step',
  )
  return sky.press_key({ window, key })
}
