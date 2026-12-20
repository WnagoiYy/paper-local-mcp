const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export const editor = (p) =>
  p.node?.kind === 'text' &&
  p.node.editorParts?.length &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.components?.menuOpen &&
  !p.components?.visible &&
  !p.panels?.theme &&
  !p.comments &&
  !p.resourceTitle?.editing
export const fullText = (p) => (p.selectedText ?? '').replaceAll('\r\n', '\n')
const folded = (text) => text.replace(/\n( +)/g, '$1\n')
export const candidateLines = (p, text) => selected(p, text) || selected(p, folded(text))
export const ambiguousLines = (p) => p.node?.fullTextSelected && / +\n/.test(fullText(p))
export const movements = {
  line_home: 'Control_L+Home',
  line_end: 'Shift_L+End',
  extend_break: 'Shift_L+Right',
  collapse_break: 'Right',
}
// On Windows a complete selection can move all indentation before its
// newline. Inspect each line in isolation. Never repair by guessing how
// many of the spaces really belong to the previous line.
export function* physicalLines(start) {
  const raw = fullText(start),
    labels = raw.split('\n'),
    lines = []
  check(
    editor(start) &&
      selected(start, raw) &&
      labels.length > 1 &&
      labels.length <= 128 &&
      labels.every((line) => line.trim()),
    'Check the full selection before reading indents',
  )
  let p = start
  function* move(action, i) {
    p = yield {
      op: 'review_line',
      args: { action, line: i + 1, selection: fullText(p) },
      key: movements[action],
      label: 'Check the selected line and its leading spaces.',
    }
    check(
      editor(p) &&
        p.addressHint === start.addressHint &&
        p.file === start.file &&
        p.page === start.page &&
        same(p.layers, start.layers) &&
        same(p.node.editorParts, start.node.editorParts),
      'Editor contents or row changed during line review',
    )
  }
  for (let i = 0; i < labels.length; i++) {
    if (!i) yield* move('line_home', i)
    else {
      yield* move('extend_break', i)
      check(
        [lines[i - 1], lines[i - 1] + '\n'].includes(fullText(p)),
        'Unexpected line break selection',
      )
      yield* move('collapse_break', i)
    }
    check(!p.selectedText, 'Expected the caret at the beginning of a line')
    yield* move('line_end', i)
    const line = fullText(p)
    check(!line.includes('\n') && line.trim() === labels[i].trim(), 'Unexpected or wrapped line')
    lines.push(line)
  }
  const text = lines.join('\n')
  check(text === raw || folded(text) === raw, 'The lines disagree with the full selection')
  return text
}
export function* checkLines(p, text) {
  check(candidateLines(p, text), 'The complete selection differs from the requested body')
  if (ambiguousLines(p))
    check((yield* physicalLines(p)) === text, 'Incorrect indentation after reopening')
}

export const selected = (p, text) =>
  p.node?.fullTextSelected && p.node.textInEditor === text && fullText(p) === text
