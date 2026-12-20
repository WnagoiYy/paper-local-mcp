import { nodeReferences, nodeId } from '../design/node-id.mjs'
import { applyFont, sendFontInput } from './font-edit.mjs'
const check = (ok, msg) => {
  if (!ok) throw Error(msg)
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const step = (op, label) => ({ op, args: {}, label })
const matches = (p, t) => {
  const pos = Number(t.nodeId.split('.')[2])
  check(
    p.addressHint &&
      nodeId(p, pos, p.addressHint) === t.nodeId &&
      p.node?.kind === 'text' &&
      !p.fields.name &&
      !p.fields.pageName &&
      !p.node.editorParts &&
      !p.components?.menuOpen &&
      equal(p.props, t.props) &&
      equal(p.text, t.canvas),
    'Text layer, layout or contents changed in the font picker',
  )
}
function* identify(p, pos, id, reviewFont) {
  const refs = nodeReferences()
  refs.expectRow(p, pos, id)
  const opened = yield {
    ...step('begin_rename', 'Check the font screenshot and text layer position.'),
    ...(reviewFont && { reviewFont }),
  }
  const start = refs.observe('begin_rename', { revision: p.revision }, p, opened)
  check(start?.next === 'cancel_field', 'Unexpected text row before font check')
  const after = yield step('cancel_field', 'Close the name field without typing.')
  const proof = refs.observe('cancel_field', { revision: opened.revision }, opened, after)
  check(proof?.matched && after.node?.kind === 'text', 'Font target changed during confirmation')
  return { p: after, id: proof.reference.nodeId }
}
export function* insertFont(p, n, pos, confirmed) {
  check(
    p.layers[pos]?.type === 'text' && p.node?.kind === 'text',
    'Choose the intended text layer before formatting',
  )
  const verified = confirmed ? { p, id: nodeId(p, pos, p.addressHint) } : yield* identify(p, pos)
  const target = {
    nodeId: verified.id,
    font: n.font,
    props: verified.p.props,
    canvas: verified.p.text,
  }
  const editing = yield step('begin_text', 'Check the exact text before choosing a typeface.')
  check(
    editing.node?.fullTextSelected &&
      editing.node.textInEditor === n.text &&
      editing.selectedText?.replaceAll('\r\n', '\n') === n.text &&
      editing.addressHint === verified.p.addressHint &&
      equal(editing.layers, verified.p.layers),
    'Unexpected text before choosing a font',
  )
  p = yield step('end_text', 'Close the verified body without changes.')
  matches(p, target)
  const it = applyFont(target, matches)
  let cursor = it.next()
  while (!cursor.done) {
    const { op: action, nodeId: ignored, ...detail } = cursor.value
    const capture =
      action === 'search_font_family' ||
      action === 'choose_font_style' ||
      (action === 'choose_font_family' && !n.font.fontWeight)
    p = yield {
      op: 'insert_font',
      args: { action, ...detail },
      label: 'Inspect the font menu and current layer before continuing.',
      fontInput: { step: cursor.value, target, capture },
    }
    cursor = it.next({ after: p })
  }
  check(p.screenshot, 'Missing inspector screenshot for the font choice')
  const final = yield* identify(p, pos, target.nodeId, cursor.value)
  matches(final.p, target)
  return final.p
}
export function insertFontInput(input, sky, window, p, state, a) {
  return sendFontInput({
    step: input.step,
    t: input.target,
    sky,
    window,
    p: { ...p, screenshot: !!state.screenshots?.[0]?.id },
    a,
    checkTarget: matches,
  })
}

// Paper remounts the entire layer list after closing Fonts. Only remap a
// fully matching sequence, and only when the font target was reconfirmed.
export function remapFontRows(before, after) {
  const unique = (rows) => new Set(rows.map((r) => r.index)).size === rows.length
  check(
    before.length === after.length &&
      unique(before) &&
      unique(after) &&
      before.every((r, i) => r.name === after[i].name && r.type === after[i].type),
    'Layer order changed during font selection',
  )
  const lookup = new Map(before.map((r, i) => [r.index, after[i]]))
  return (index) => {
    const row = lookup.get(index)
    check(row, 'Lost a previously observed layer during font selection')
    return row
  }
}
