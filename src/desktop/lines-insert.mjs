import { textPlan, editorMatches } from '../design/text-update.mjs'
import { textChords } from '../design/text-key.mjs'
import {
  editor,
  fullText,
  selected,
  candidateLines,
  checkLines,
  movements,
} from '../design/line-review.mjs'
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const others = (p, at) => p.layers.filter((_, i) => i !== at)
export const needsLines = (s) => s.includes('\n') || s.includes('  ') || s.length > 64
export const writableLines = (s) =>
  s.length <= 256 &&
  /^[ -~\n]+$/.test(s) &&
  s.split('\n').every((line) => line.trim() && line.trimEnd() === line) &&
  !s.startsWith(' ')

// UIA can split one line into multiple runs or hide the space at the caret.
// Only a full selection and a later reopen can prove the exact whitespace.
export function* enterLines(start, at, before, body, native = false) {
  check(
    (native || writableLines(body)) &&
      editor(start) &&
      (before
        ? candidateLines(start, before)
        : start.node.textInEditor === '' && !start.selectedText),
    'Confirm a new empty editor or a fully selected duplicate',
  )
  let p = start,
    expected = fullText(start),
    selection = expected
  // The optional native adapter can replace a selected line, never an empty caret.
  // Use one visible, reviewed keystroke only for a newly created empty layer.
  const commands = native ? (before ? [] : textPlan('', '0')) : textPlan(before, body)
  check(
    (native || commands.length) && commands.every((c) => c.op === 'input'),
    'Use plain keyboard text for new lines',
  )
  // A new placeholder may briefly show the previous selection's address.
  // An already-open duplicate must keep its existing address throughout.
  let anchor = before ? start.addressHint : undefined
  const checkRow = () =>
    check(
      editor(p) &&
        p.layers[at]?.type === 'text' &&
        p.layers[at].index === start.layers[at]?.index &&
        p.file === start.file &&
        p.page === start.page &&
        same(others(start, at), others(p, at)) &&
        (!anchor || p.addressHint === anchor),
      'Editor or surrounding layers changed during text entry',
    )
  for (const command of commands) {
    const { key, text } = command
    p = yield {
      op: 'insert_body',
      args: { action: 'input', text, expected, selection },
      key,
      label: native
        ? 'Enter a temporary 0 in the new layer. An interruption can leave it on the canvas.'
        : text === '\n'
          ? 'Check the current line before adding a line break.'
          : 'Check the editor before typing the next part.',
    }
    checkRow()
    if (!anchor && p.addressHint && p.addressHint !== start.addressHint) anchor = p.addressHint
    expected = command.expected
    selection = ''
    check(
      !p.selectedText && editorMatches(p, expected),
      'Unexpected text after input. Check the current editor.',
    )
  }
  if (native) {
    if (!before) {
      p = yield {
        op: 'insert_body',
        args: { action: 'select_all', expected, selection },
        key: 'Control_L+a',
        label: 'Select the temporary 0 in the new layer.',
      }
      checkRow()
    }
    check(
      p.addressHint && selected(p, expected) && p.node.editorParts.length === 1,
      'Confirm one selected line before Unicode input',
    )
    anchor = p.addressHint
    p = yield {
      op: 'insert_unicode',
      args: { before: expected, text: body },
      anchor,
      label: 'Replace the selected line once and check the Unicode body.',
    }
    checkRow()
    check(
      !p.selectedText && p.node.textInEditor === body,
      'Unicode readback failed. Inspect the new layer before retrying.',
    )
    expected = body
    selection = ''
  }
  p = yield {
    op: 'insert_body',
    args: { action: 'select_all', expected, selection },
    key: 'Control_L+a',
    label: 'Select the complete body to verify line breaks and spaces.',
  }
  checkRow()
  check(candidateLines(p, body), 'The full selection differs from the requested lines or spaces')
  const entered = p
  p = yield { op: 'end_text', args: {}, label: 'Close the checked text editor.' }
  check(
    p.node?.kind === 'text' &&
      !p.node.editorParts &&
      !p.fields.name &&
      p.layers[at]?.type === 'text' &&
      p.layers[at].index === start.layers[at]?.index &&
      same(others(start, at), others(p, at)) &&
      p.addressHint === entered.addressHint,
    'Layer changed while closing the multiline editor',
  )
  return p
}
export function lineInput({ sky, window, p, state, step }) {
  const { action, text, expected, selection } = step.args
  const active = { ...p, selectedText: state.accessibility?.selected_text }
  if (Object.hasOwn(movements, action)) {
    check(
      editor(active) && fullText(active) === selection && step.key === movements[action],
      'Recheck the current line',
    )
    return sky.press_key({ window, key: step.key })
  }
  check(
    editor(active) &&
      (active.selectedText ?? '').replaceAll('\r\n', '\n') === selection &&
      (selection ? selected(active, selection) : editorMatches(active, expected)),
    'Recheck the active text and selection',
  )
  if (action === 'select_all') {
    check(expected && !selection && step.key === 'Control_L+a', 'Cannot verify an empty body')
  } else {
    const chords = textChords(text)
    check(
      action === 'input' &&
        chords.length === 1 &&
        chords[0].key === step.key &&
        (text !== '\n' || (expected && !selection)),
      'Unexpected text input',
    )
  }
  return sky.press_key({ window, key: step.key })
}
export function* readLines(p, at, text) {
  const opened = yield {
    op: 'begin_text',
    args: {},
    label: 'Reopen the new layer and verify all lines.',
  }
  check(
    same(p.layers, opened.layers) &&
      opened.addressHint &&
      opened.addressHint === p.addressHint &&
      p.layers[at]?.type === 'text',
    'Unexpected reopened multiline body',
  )
  yield* checkLines(opened, text)
  const after = yield { op: 'end_text', args: {}, label: 'Close the verified multiline editor.' }
  check(
    !after.node?.editorParts &&
      after.node?.kind === 'text' &&
      same(after.layers, p.layers) &&
      after.addressHint === p.addressHint &&
      same(after.props, p.props),
    'Multiline selection changed during readback',
  )
  return { after, underline: opened.node.underline }
}
