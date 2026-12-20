import { z } from 'zod'
import { idSchema } from '../design/node-id.mjs'
import { batchResult } from './desktop-batch.mjs'

export const deletion = {
  nodeIds: z.array(idSchema).min(1).max(50),
}
export const confirmation = z
  .object({
    nodeId: idSchema,
    name: z.string().min(1),
    includingDescendants: z.literal(true),
  })
  .strict()

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function ensure(condition, message) {
  if (!condition) throw Error(message)
}
const clear = (p) =>
  p.file &&
  p.page &&
  p.pages?.length &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.resourceTitle?.editing &&
  !p.comments &&
  !p.components?.menuOpen &&
  !p.components?.visible &&
  !p.panels?.theme &&
  !p.shaderGallery &&
  !p.node?.editorParts &&
  p.node?.textInEditor == null

// A visible run is useful for validating what disappeared. It is not a proof
// of the number of collapsed descendants or of the direct parent of each row.
export function planRemoval(p, ids, rows, lookup, branches) {
  ensure(clear(p), 'Open the design and close other panels and editors')
  ensure(new Set(p.layers.map((r) => r.index)).size === p.layers.length, 'Ambiguous visible rows')
  return removalItems(
    ids,
    rows,
    lookup,
    (pos) =>
      branches.find((b) => b.parent.index === p.layers[pos].index)?.visibleDescendants.length ?? 0,
  )
}
export function removalItems(ids, rows, lookup, expandedCount = () => 0) {
  const requested = new Set([...new Set(ids)].map(lookup))
  const items = []
  for (const row of requested) {
    const pos = rows.indexOf(row)
    const descendants = new Set([row])
    for (let i = pos + 1; i < rows.length; i++) {
      if (descendants.has(rows[i].parent)) descendants.add(rows[i])
    }
    const count = Math.max(descendants.size - 1, expandedCount(pos))
    const children = rows.slice(pos + 1, pos + 1 + count)
    ensure(
      [...descendants].every((r) => r === row || children.includes(r)),
      'Inspect the whole visible branch first',
    )
    ensure(
      !children.some((r) => requested.has(r)),
      'Choose only the parent when also deleting its descendants',
    )
    items.push({ row, children })
  }
  // Remove later rows first. Earlier local addresses then keep their offsets.
  return items.sort((a, b) => rows.indexOf(b.row) - rows.indexOf(a.row))
}

export const effect =
  'Removes the selected layer and all descendants, including collapsed content. On component-rendered layers Paper may instead hide an override. This batch is not atomic.'
export function* removeRow(j, item, local) {
  const { row, children } = item
  const before = j.p,
    pos = j.rows.indexOf(row)
  const id = local(j, row)
  const target = before.layers[pos]
  ensure(
    clear(before) &&
      before.node &&
      j.refs.current(before)?.nodeId === id &&
      row.observation.index === target.index &&
      target.name === row.name,
    'Confirm the selected layer again',
  )
  ensure(
    children.every((child, i) => j.rows[pos + 1 + i] === child),
    'The branch has changed',
  )
  const { nodes } = batchResult(
    'get_node_info',
    before,
    { nodeIds: [id] },
    [{ ...row.observation, row: target, id }],
    [],
  )
  const checked = nodes[0]
  const { after } = yield {
    op: 'delete',
    nodeId: id,
    originalNodeId: row.original,
    name: row.name,
    position: pos,
    kind: checked.componentType,
    instanceOf: checked.instanceOf,
    width: checked.width,
    height: checked.height,
    observedDescendants: children.map((c) => c.name),
    descendantCountComplete: false,
    requiresConfirmation: true,
    consequence: effect,
  }
  const expected = before.layers.slice()
  expected.splice(pos, 1 + children.length)
  ensure(
    clear(after) && same(after.layers, expected),
    'Delete input sent. The expected visible rows did not disappear in isolation. Inspect the document before any retry. A hidden override cannot be confirmed.',
  )
  j.rows.splice(pos, 1 + children.length)
  j.done.push({ id: row.original, name: row.name, visibleRowsRemoved: 1 + children.length })
}
export function removalReport(j) {
  return {
    deletedNodeIds: j.done.map((n) => n.id),
    removed: j.done,
    complete: false,
    verification:
      'Visible layer list only. Collapsed descendants and component overrides cannot be counted.',
  }
}

const evidence = (p) => [
  p.file,
  p.page,
  p.pages,
  p.layers,
  p.addressHint,
  p.node,
  p.props,
  p.fields,
  p.text,
  p.components,
  p.panels,
  p.resourceTitle,
  p.tabs,
]
export async function recheckRemoval({ step, a, p, state, refs, read, reviewed }) {
  ensure(
    a.confirmDelete?.nodeId === step.nodeId &&
      a.confirmDelete.name === step.name &&
      a.confirmDelete.includingDescendants,
    'Confirm the exact layer and deletion of all descendants first',
  )
  refs.requireNode(p, step.nodeId)
  const focus = state.accessibility?.focused_element
  ensure(
    !state.accessibility?.selected_text &&
      !/text field|combo box|search box|editable text/i.test(focus ?? ''),
    'Finish text or property editing before deleting layers',
  )
  const fresh = await read()
  const latest = reviewed()
  ensure(
    clear(fresh) &&
      !latest.state.accessibility?.selected_text &&
      latest.state.accessibility?.focused_element === focus &&
      same(evidence(fresh), evidence(p)),
    'Selection, page, focus or inspector changed. Nothing deleted.',
  )
  refs.requireNode(fresh, step.nodeId)
}
