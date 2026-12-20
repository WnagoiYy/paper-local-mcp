import { z } from 'zod'
import { createHash } from 'node:crypto'

// The first URL after a selection can still identify the previous row.
// Verify it while the name editor identifies the actual row and again after
// dismissal. A saved reference can propose a row, never authorize a write.
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// A component instance and its descendants can share the very same URL.
// Bind the route to a frame of reference, ignoring volatile accessibility indexes.
const layout = (p) =>
  createHash('sha256')
    .update(JSON.stringify([p.file, p.page, p.layers.map((l) => [l.name, l.type])]))
    .digest('hex')
    .slice(0, 32)
export const nodeId = (p, pos, anchor) => 'ui1.' + anchor + '.' + pos + '.' + layout(p)
const idle = (p) =>
  p?.node &&
  p.node.textInEditor == null &&
  !p.node.editorParts &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.components?.menuOpen &&
  !Object.values(p.props).includes('－')
const stable = (p, q) =>
  p.file === q.file &&
  p.page === q.page &&
  equal(p.props, q.props) &&
  p.node?.kind === q.node?.kind &&
  equal(p.node?.shader?.props, q.node?.shader?.props)
const without = (rows, i) => rows.filter((_, j) => i !== j)
// Paper shows the first line break as a space in an automatic layer label
// but omits it in the single-line name field. Require the exact split in
// the canvas text as well as the row offset and all normal identity checks.
export function editorNameMatches(p, row, value) {
  if (row.name === value) return true
  if (row.type !== 'text' || p.node?.kind !== 'text' || !value || !p.text) return false
  const clipped = row.name.endsWith('…')
  if (clipped !== value.endsWith('…')) return false
  const shown = clipped ? row.name.slice(0, -1) : row.name
  const edited = clipped ? value.slice(0, -1) : value
  return p.text.some((line, i) => {
    if (!line || p.text[i + 1] !== '' || !p.text[i + 2] || !shown.startsWith(line + ' '))
      return false
    const tail = shown.slice(line.length + 1)
    return (
      !!tail &&
      edited === line + tail &&
      (clipped ? p.text[i + 2].startsWith(tail) : p.text[i + 2] === tail)
    )
  })
}
const signature = (p) =>
  JSON.stringify([
    p.file,
    p.page,
    p.addressHint,
    p.layers,
    p.fields,
    p.props,
    p.node?.kind,
    p.node?.shader,
    p.components?.instance,
  ])

const anchorSchema = z.string().regex(/^[\w-]{1,128}$/)
export const idSchema = z.string().regex(/^ui1\.[\w-]{1,128}\.\d{1,7}\.[0-9a-f]{32}$/)
export function nodeReferences(now = Date.now) {
  let pending, proof
  const clear = () => {
    pending = proof = undefined
  }
  function current(p) {
    if (!proof || now() - proof.at > 45000 || !idle(p) || signature(p) !== proof.signature) {
      proof = undefined
      return
    }
    return proof.ref
  }
  function requireNode(p, id) {
    if (id != null && current(p)?.nodeId !== id)
      throw Error('Select and confirm this node again before using its ID')
  }
  function resolve(p, a) {
    const [, anchor, index] = idSchema.parse(a.nodeId).split('.')
    const pos = Number(index),
      row = p.layers[pos]
    if (!row || !p.page || nodeId(p, pos, anchor) !== a.nodeId)
      throw Error('Page or visible layer list changed. Inspect the desired row again.')
    return row
  }
  // A native command can leave a newly created, moved or renamed layer
  // selected. Only the next name-editor check can identify that row.
  function expectRow(p, pos, expected) {
    clear()
    if (!idle(p) || !p.layers[pos]) throw Error('Check the selected row before confirming it')
    pending = { stage: 'selected', base: p, pos, expected, revision: p.revision }
  }
  function observe(op, a, before, after, row) {
    const prev = pending
    clear()
    if (
      !before ||
      !after.file ||
      !after.page ||
      after.file !== before.file ||
      after.page !== before.page
    )
      return
    if (op === 'select_layer' || op === 'select_node') {
      const target = row ?? a
      const pos = after.layers.findIndex((l) => l.index === target.index && l.name === target.name)
      if (pos < 0 || !idle(after) || !equal(before.layers, after.layers)) return
      pending = {
        stage: 'selected',
        base: after,
        pos,
        expected: a.nodeId,
        revision: after.revision,
      }
      return { next: 'begin_rename' }
    }
    if (
      op === 'select_parent' &&
      idle(before) &&
      idle(after) &&
      equal(before.layers, after.layers)
    ) {
      // Esc only proposes a selection. The next two observations must prove
      // its row and address, exactly as for a click. This does not prove an edge.
      pending = { stage: 'parent', base: after, revision: after.revision }
      return { next: 'begin_rename' }
    }
    if (!prev || a.revision !== prev.revision) return
    if (prev.stage === 'parent') {
      if (
        op !== 'begin_rename' ||
        !Number.isInteger(after.editingLayerOffset) ||
        !prev.base.layers[after.editingLayerOffset]
      )
        return
      prev.pos = after.editingLayerOffset
      prev.stage = 'selected'
    }
    const { base, pos, expected } = prev,
      selected = base.layers[pos]
    if (
      op === 'begin_rename' &&
      prev.stage === 'selected' &&
      after.editingLayerOffset === pos &&
      editorNameMatches(base, selected, after.fields.name?.value) &&
      stable(base, after) &&
      equal(without(base.layers, pos), after.layers) &&
      anchorSchema.safeParse(after.addressHint).success
    ) {
      pending = {
        ...prev,
        stage: 'checking',
        candidate: after.addressHint,
        revision: after.revision,
      }
      return { next: 'cancel_field', candidate: after.addressHint }
    }
    if (op !== 'cancel_field' || prev.stage !== 'checking') return
    const actual = after.layers[pos]
    if (
      !idle(after) ||
      !stable(base, after) ||
      selected.name !== actual?.name ||
      selected.type !== actual.type ||
      !equal(without(base.layers, pos), without(after.layers, pos)) ||
      after.addressHint !== prev.candidate
    )
      return { matched: false, reason: 'Selection or address changed during confirmation' }
    const id = nodeId(after, pos, after.addressHint)
    if (expected && expected !== id)
      return {
        matched: false,
        expected,
        observed: id,
        reason: 'Candidate is a different node. No write was made.',
      }
    const ref = {
      file: after.file,
      page: after.page,
      nodeId: id,
      source: 'visible-row',
      addressHint: after.addressHint,
      name: actual.name,
      type: actual.type,
      occurrence: after.layers
        .slice(0, pos)
        .filter((l) => l.name === actual.name && l.type === actual.type).length,
    }
    proof = { ref, at: now(), signature: signature(after) }
    return { matched: true, reference: ref }
  }
  return { clear, current, requireNode, resolve, observe, expectRow }
}
