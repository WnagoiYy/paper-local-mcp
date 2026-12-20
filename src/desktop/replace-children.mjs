import { nodeId } from '../design/node-id.mjs'
import { applyExchange, planMove, verifyMove } from './layer-order.mjs'
import { effect, recheckRemoval } from './delete-nodes.mjs'

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function check(condition, message) {
  if (!condition) throw Error(message)
}
const ordinary = (s) =>
  s &&
  !s.instance &&
  !s.shader &&
  !s.imageFill &&
  (s.kind === 'text' ? typeof s.text === 'string' && !!s.text : s.props.gap != null)

// Only a checked parent command establishes ancestry. Adjacent labels alone
// cannot identify the destination frame or the extent of a removable subtree.
export function replacementTarget(p, a, { refs, search, hierarchy }) {
  check(a.fileId === p.file && p.page && !p.comments, 'Open the target Design page first')
  refs.resolve(p, { nodeId: a.targetNodeId })
  const samples = search.samples(p)
  const result = describeReplacement(p.layers, a.targetNodeId, samples, hierarchy.relations(p))
  for (const id of result.ids) refs.resolve(p, { nodeId: id })
  return result
}
export function describeReplacement(layers, targetNodeId, samples, edges) {
  const row = samples.find((s) => s.id === targetNodeId)?.row
  check(row, 'Inspect the original target first')
  const seen = new Map(samples.map((s) => [s.row.index, s]))
  const target = seen.get(row.index)
  const relation = edges.filter((e) => e.child.index === row.index)
  check(
    target?.id === targetNodeId && ordinary(target) && relation.length === 1,
    'Inspect the ordinary target, its text and its direct parent before replacement',
  )
  const parent = seen.get(relation[0].parent.index)
  check(
    ordinary(parent) && parent.kind !== 'text' && parent.props.gap != null,
    'Replacement requires a confirmed ordinary Flex parent',
  )
  const members = new Set([row.index])
  for (const edge of edges) if (members.has(edge.parent.index)) members.add(edge.child.index)
  const start = layers.findIndex((l) => l.index === row.index)
  check(start >= 0, 'Original row is unavailable')
  const branch = layers.slice(start, start + members.size)
  check(
    branch.length === members.size &&
      branch.every((r) => members.has(r.index) && ordinary(seen.get(r.index))),
    'Inspect every visible child and expand all nested frames before replacement',
  )
  if (target.kind === 'text') check(members.size === 1, 'Unexpected children on a text row')
  for (const r of branch)
    if (seen.get(r.index).kind !== 'text')
      check(
        edges.some((e) => e.parent.index === r.index),
        'Expand each frame before replacing it',
      )
  const next = layers[start + members.size]
  if (target.kind !== 'text' && next && !target.expandedEnd)
    check(
      edges.some((e) => e.child.index === next.index && e.parent.index === parent.row.index),
      'Check the end of the current branch and the following sibling first',
    )
  const ids = branch.map((r) => seen.get(r.index).id)
  check(
    new Set([parent, ...branch.map((r) => seen.get(r.index))].map((s) => s.id.split('.')[1]))
      .size ===
      ids.length + 1,
    'Cannot replace rows sharing an address',
  )
  return {
    parentId: parent.id,
    originalId: target.id,
    name: row.name,
    ids,
    descendants: branch.slice(1).map((r) => r.name),
    consequence: effect,
  }
}

const labels = (layers) => layers.map((r) => [r.name, r.type])
const currentId = (p, rows, r) => nodeId(p, rows.indexOf(r), r.observation.anchor)
const rowAt = (p, rows, r) => p.layers[rows.indexOf(r)]
const movable = (p) =>
  p.page &&
  p.file &&
  p.node &&
  !p.comments &&
  !p.components?.menuOpen &&
  !p.components?.instance &&
  !p.fields.name &&
  !p.fields.pageName &&
  p.node.textInEditor == null &&
  !p.node.editorParts
const movedFields = ({ x, y, ...props }) => props

// No generator step dispatches an input. The desktop adapter consumes one
// reviewed instruction per call and owns the currently confirmed selection.
export function* settleReplacement({
  replacement,
  rows,
  nodes,
  priorNodes,
  parentPos,
  current,
  identify,
  send,
}) {
  const canvas = () => current().text?.slice().sort()
  const originalText = canvas()
  const ref = (entry) => rows[entry.i]
  const byOldId = new Map(priorNodes.map((e) => [e.previous, ref(e)]))
  const removed = replacement.ids.map((id) => byOldId.get(id))
  const old = removed[0],
    parent = rows[parentPos]
  const added = nodes.map(ref)
  const roots = added.filter((r) => r.parent === parent)
  const oldStart = rows.indexOf(old)
  check(
    oldStart > parentPos &&
      old.parent === parent &&
      old.observation &&
      removed.every((r, i) => r?.observation && rows[oldStart + i] === r) &&
      roots.length > 0 &&
      added.every((r) => r.observation && !removed.includes(r)),
    'The old branch or new roots were not confirmed. Nothing was removed.',
  )
  const known = rows.filter((r) => r.observation)
  check(
    new Set(known.map((r) => r.observation.anchor)).size === known.length,
    'Different rows share an address. Retaining the original.',
  )
  const entries = [...nodes, ...priorNodes].map((entry) => [entry, ref(entry)])
  const before = rows.indexOf(roots[0]) < oldStart
  const order = rows.slice()
  let adjacent = old
  const moves = (before ? roots.slice().reverse() : roots.slice()).map((row) => {
    const move = planMove(
      order,
      row,
      before ? { before: 'sibling' } : { after: 'sibling' },
      () => adjacent,
    )
    adjacent = row
    return move
  })
  const checkOrder = (order) => {
    const i = order.indexOf(old)
    const start = before ? i - added.length : i + removed.length
    check(
      removed.every((r, j) => order[i + j] === r) && added.every((r, j) => order[start + j] === r),
      'Cannot place the new branches together at the original position',
    )
  }
  checkOrder(order)
  function* confirm(row, alreadySelected = false) {
    const i = rows.indexOf(row)
    yield* identify(i, currentId(current(), rows, row), alreadySelected)
    const p = current()
    check(
      movable(p) &&
        p.addressHint === row.observation.anchor &&
        equal(movedFields(p.props), movedFields(row.observation.props)) &&
        p.node.kind === row.observation.kind,
      'Selected layer changed during replacement. Keep both branches and inspect.',
    )
  }
  for (const item of moves) {
    if (!item.exchanges.length) continue
    const row = item.row
    yield* confirm(row)
    for (const delta of item.exchanges) {
      const p = current(),
        expected = p.layers.slice()
      applyExchange(expected, delta)
      yield* send({
        op: item.shift < 0 ? 'replace_backward' : 'replace_forward',
        nodeId: currentId(p, rows, row),
        label: 'Move the new branch one sibling toward the original',
        name: rowAt(p, rows, row).name,
        past: rowAt(p, rows, delta.past).name,
      })
      const after = current()
      check(
        movable(after) &&
          equal(labels(after.layers), labels(expected)) &&
          expected.every(
            (r, k) => (k >= delta.start && k < delta.end) || r.index === after.layers[k].index,
          ) &&
          after.addressHint === row.observation.anchor,
        'Unexpected sibling order. Keep both branches and inspect.',
      )
      applyExchange(rows, delta)
      yield* confirm(row, true)
    }
    verifyMove(rows, item)
  }
  checkOrder(rows)
  yield* confirm(old)
  check(
    equal(canvas(), originalText),
    'Canvas text changed during placement. Keep both branches and inspect.',
  )
  const p = current(),
    pos = rows.indexOf(old),
    id = currentId(p, rows, old)
  check(p.layers[pos].name === replacement.name, 'Original layer name changed')
  const rootsBeforeRemoval = roots.map((r) => ({
    name: rowAt(p, rows, r).name,
    nodeId: currentId(p, rows, r),
  }))
  yield* send({
    op: 'delete_replaced',
    label: 'Remove the original branch after checking its replacement',
    requiresConfirmation: true,
    consequence: effect,
    nodeId: id,
    originalNodeId: replacement.originalId,
    name: replacement.name,
    position: pos,
    observedDescendants: replacement.descendants,
    descendantCountComplete: false,
    newRoots: rootsBeforeRemoval,
  })
  const expected = p.layers.slice()
  expected.splice(pos, removed.length)
  const after = current()
  check(
    after.file === p.file &&
      after.page === p.page &&
      equal(expected, after.layers) &&
      !after.comments &&
      !after.fields.name &&
      !after.fields.pageName &&
      !after.components?.menuOpen,
    'Removal input sent. Visible rows differ. Inspect the document before any retry.',
  )
  rows.splice(pos, removed.length)
  for (const [entry, r] of entries) {
    if (removed.includes(r)) {
      priorNodes.splice(priorNodes.indexOf(entry), 1)
      continue
    }
    entry.i = rows.indexOf(r)
    entry.parentPos = rows.indexOf(r.parent)
    check(entry.parentPos >= parentPos && entry.i > entry.parentPos, 'Invalid parent after removal')
  }
  for (const [i, r] of rows.entries())
    if (r.observation) {
      r.expected = nodeId(after, i, r.observation.anchor)
      delete r.observation
      delete r.parentCheckedAt
    }
  return {
    replacedNodeId: replacement.originalId,
    removedVisibleIds: replacement.ids,
    removalVerified: 'visible-rows',
    placementVerified: true,
  }
}

export async function replacementInput({
  instruction,
  request,
  window,
  p,
  state,
  refs,
  read,
  reviewed,
  sky,
}) {
  check(movable(p), 'Check the selected layer before continuing')
  refs.requireNode(p, instruction.nodeId)
  if (instruction.op === 'delete_replaced') {
    await recheckRemoval({ step: instruction, a: request, p, state, refs, read, reviewed })
    return sky.press_key({ window: reviewed().state.window, key: 'Delete' })
  }
  check(
    ['replace_backward', 'replace_forward'].includes(instruction.op),
    'Unexpected replacement step',
  )
  return sky.press_key({
    window,
    key: instruction.op === 'replace_backward' ? 'Control_L+bracketleft' : 'Control_L+bracketright',
  })
}
