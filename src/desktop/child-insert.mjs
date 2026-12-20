import { nodeId, idSchema } from '../design/node-id.mjs'
import { needsLines } from './lines-insert.mjs'
import { checkLines } from '../design/line-review.mjs'
import { inspectedRow } from './desktop-search.mjs'
import { same } from './batch-styles.mjs'
import { buildTree } from './insert.mjs'
import { batchResult } from './desktop-batch.mjs'
import { inspectInline, overridden } from './inline-insert.mjs'
import { settleReplacement } from './replace-children.mjs'

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function ensure(ok, msg) {
  if (!ok) throw Error(msg)
}
const step = (op, label, args = {}) => ({ op, label, args })
const editable = (p) =>
  p.pages?.length &&
  !p.panels?.theme &&
  !p.components?.visible &&
  !p.components?.menuOpen &&
  !p.resourceTitle?.editing &&
  !p.fields.name &&
  !p.fields.pageName &&
  p.node?.textInEditor == null &&
  !p.node?.editorParts
const frame = (p) =>
  editable(p) &&
  p.node?.kind === 'unknown' &&
  !p.components?.instance &&
  (p.fields.gap || p.controls.addFlex)

// Fast identity is confined to a readback. It cannot create a selection
// capability. A duplicate label or body always needs the full name check.
function uniqueText(p, i, text, anchor, previousAddress) {
  return (
    editable(p) &&
    p.node?.kind === 'text' &&
    !p.components?.instance &&
    (p.addressHint === anchor || (!!previousAddress && p.addressHint === previousAddress)) &&
    !!anchor &&
    idSchema.safeParse(nodeId(p, i, anchor)).success &&
    p.layers[i]?.type === 'text' &&
    p.layers[i].name === text &&
    p.layers.filter((r) => r.name === text).length === 1 &&
    p.text?.filter((t) => t === text).length === 1
  )
}

export function insertTarget(p, { fileId, targetNodeId }, refs) {
  ensure(
    fileId === p.file && p.page && editable(p),
    'Open the requested page in Design and close editors',
  )
  const row = refs.resolve(p, { nodeId: targetNodeId })
  ensure(row.type !== 'text', 'Choose a frame as the insert target')
  const current = refs.current(p)?.nodeId === targetNodeId
  if (current) ensure(frame(p), 'Choose a regular frame outside component instances')
  return {
    id: targetNodeId,
    pos: p.layers.indexOf(row),
    name: row.name,
    anchor: targetNodeId.split('.')[1],
    current,
  }
}

// A layer click can leave the previous address visible until the next input.
// Only the editor and its closed state can confirm the actual text address.

// Every yield is one reviewed desktop input. Check every parent through the
// name editor. A flat layer list alone is insufficient.
export function* buildChildren(plan, target, start, { refs, search, hierarchy, replacementRefs }) {
  let p = start
  const { pos, anchor, name, id } = target
  const written = new Map()
  const checks = { textEditor: 0, nameEditor: 0, parents: 0 }
  // Previous edges are only candidates. Inserting into a flex container
  // can move every sibling even when the list of labels stays unchanged.
  const known = new Map(search.samples(p, { forExport: true }).map((s) => [s.row.index, s]))
  const prior = []
  const reachable = new Set([p.layers[pos].index])
  for (const edge of hierarchy.relations(p)) {
    const sample = known.get(edge.child.index)
    if (
      !reachable.has(edge.parent.index) ||
      !sample ||
      sample.instance ||
      sample.shader ||
      (sample.kind === 'text' ? !sample.text : !sample.props.gap)
    )
      continue
    reachable.add(edge.child.index)
    prior.push({ sample, parent: edge.parent.index })
  }
  function* select(i) {
    const rows = p.layers,
      row = rows[i]
    ensure(row && editable(p), 'Inspect the layer list before selecting')
    p = yield step('select_layer', 'Select ' + row.name, { index: row.index, name: row.name })
    ensure(equal(rows, p.layers) && editable(p) && p.node, 'Unexpected selection or layer list')
  }
  if (target.replace) {
    ensure(
      replacementRefs && target.replace.ids.every((id) => prior.some((r) => r.sample.id === id)),
      'Recheck the original branch and parent before replacement',
    )
  }
  function* confirm(i, expected, proofs = refs) {
    const base = p,
      row = base.layers[i]
    ensure(row && editable(base) && base.node, 'Missing selected layer')
    const opened = yield step('begin_rename', 'Identify ' + row.name + ' in the name editor.')
    ensure(
      opened.editingLayerOffset === i &&
        opened.fields.name &&
        equal(opened.props, base.props) &&
        equal(
          opened.layers,
          base.layers.filter((_, j) => j !== i),
        ) &&
        (!expected || opened.addressHint === expected.split('.')[1]),
      'Unexpected layer or address. Inspect the name editor before continuing.',
    )
    p = yield step('cancel_field', 'Close the checked name editor without changes.')
    proofs.expectRow(base, i, expected)
    const seen = proofs.observe('begin_rename', { revision: base.revision }, base, opened)
    ensure(seen?.next === 'cancel_field', 'Could not confirm the layer name')
    const proof = proofs.observe('cancel_field', { revision: opened.revision }, opened, p)
    ensure(proof?.matched, 'The checked layer changed during insertion')
    checks.nameEditor++
    return proof
  }
  if (!target.current) {
    yield* select(pos)
    yield* confirm(pos, id)
  }
  ensure(frame(p) && p.addressHint === anchor, 'Choose a regular frame outside component instances')
  if (plan.roots || target.replace)
    ensure(p.fields.gap, 'Multiple roots and replacement require a visible Flex parent')
  const original = p
  const targetId = () => nodeId(p, pos, anchor)
  function checkFrame() {
    ensure(
      frame(p) && p.layers[pos]?.name === name && p.addressHint === anchor,
      'Parent is not the requested frame',
    )
    // Sizes set to Fit may respond to new content. Fixed style fields must persist.
    for (const key of [
      'width',
      'height',
      'gap',
      'paddingX',
      'paddingY',
      'borderRadius',
      'opacity',
      'fill',
      'fillOpacity',
      'mixBlendMode',
    ]) {
      const v = original.props[key]
      if (v != null) ensure(same(key, p.props[key], v), 'Parent inspector changed: ' + key)
    }
  }
  function* parent(i, expected) {
    const rows = p.layers
    p = yield step('select_parent', 'Check the native parent of the selected layer.')
    ensure(
      equal(rows, p.layers) && frame(p),
      'Could not select a parent frame. Inspect the new layer.',
    )
    const proof = yield* confirm(i, expected)
    checks.parents++
    if (i === pos) checkFrame()
    return proof
  }
  const placement = {
    inlineDefaults: new Map(),
    fontAnchors: new Map(),
    fontApplied(n, row, anchor) {
      this.fontAnchors.set(n, anchor)
      for (const item of prior) {
        item.sample = { ...item.sample, index: row(item.sample.index).index }
        if (item.parent !== start.layers[pos].index) item.parent = row(item.parent).index
      }
    },
    pos,
    name,
    trackText(initial, entered, after, i, body) {
      // Observe the actual transition from a newly inserted or duplicated
      // row to its automatic label and canvas body. Never trust a label alone.
      const row = initial.layers[i],
        token = after.addressHint
      if (
        !row ||
        row.name === body ||
        row.type !== 'text' ||
        token === anchor ||
        initial.layers.length !== after.layers.length ||
        initial.text?.includes(body) ||
        !uniqueText(after, i, body, token) ||
        entered.addressHint !== token ||
        entered.node?.textInEditor !== body ||
        !equal(entered.layers, after.layers) ||
        !initial.layers.every((r, j) =>
          j === i ? r.index === after.layers[j].index : equal(r, after.layers[j]),
        ) ||
        [...known.values()].some((s) => s.anchor === token)
      )
        return
      written.set(body, token)
    },
    checkTool(s) {
      ensure(
        s.screenshot && equal(s.layers, original.layers) && editable(s),
        'Inspect the target before placing text',
      )
    },
    checkPlacement(s, root) {
      ensure(
        root > pos &&
          s.layers[pos]?.name === name &&
          s.layers[pos].type === original.layers[pos].type &&
          new Set(s.layers.map((r) => r.index)).size === s.layers.length &&
          !original.layers.some((r, i) => i !== pos && r.index === s.layers[pos].index),
        'New layer is outside the expected row range. Check the empty editor.',
      )
    },
    *confirmSeed(s, root) {
      p = s
      const body = p.layers[root]?.name
      const seedId = uniqueText(p, root, body, written.get(body))
        ? nodeId(p, root, p.addressHint)
        : (yield* confirm(root)).reference.nodeId
      yield* parent(pos, targetId())
      yield* select(root)
      // The layer used for any subsequent write always passes a full check.
      yield* confirm(root, seedId)
      ensure(p.node?.kind === 'text', 'Select the new text inside the requested frame')
      return p
    },
  }
  const tree = buildTree(plan, undefined, placement)
  let next = tree.next()
  while (!next.done) {
    p = yield next.value
    next = tree.next(p)
  }
  const result = next.value
  let root = p.layers.indexOf(result.root)
  ensure(root > pos, 'Missing inserted root')
  const rows = p.layers.map(() => ({}))
  const nodes = []
  function indexTree(n, parentPos) {
    const i = root + nodes.length
    if (n.font) rows[i].expected = nodeId(p, i, placement.fontAnchors.get(n))
    nodes.push({ i, n, parentPos })
    for (const child of n.children ?? []) indexTree(child, i)
  }
  for (const tree of plan.roots ?? [plan.tree]) indexTree(tree, pos)
  ensure(nodes.length === result.insertedCount, 'Unexpected inserted count')
  const priorNodes = prior.map(({ sample, parent }) => {
    const i = p.layers.findIndex((r) => r.index === sample.index)
    const parentPos =
      parent === start.layers[pos].index ? pos : p.layers.findIndex((r) => r.index === parent)
    ensure(
      parentPos >= pos && i > parentPos && (i < root || i >= root + nodes.length),
      'Existing branch changed during insertion',
    )
    rows[i].expected = nodeId(p, i, sample.anchor)
    return {
      i,
      parentPos,
      previous: sample.id,
      n: {
        name: sample.row.name,
        kind: sample.kind,
        text: sample.text,
        styles: [],
        readInline: !!sample.textRuns?.length,
      },
    }
  })
  function record(i, verifiedId, text, underline, textRuns, reviewedFont) {
    const row = rows[i]
    const sample = { ...inspectedRow(p, i), id: verifiedId }
    if (text != null) sample.text = text
    if (textRuns) sample.textRuns = textRuns
    if (reviewedFont) sample.reviewedFont = reviewedFont
    if (underline != null) sample.underline = underline
    ensure(
      !row.observation ||
        (row.observation.id === sample.id && equal(row.observation.props, sample.props)),
      'Repeated inspection identified a different layer',
    )
    row.observation = sample
  }
  // Walk leaves first. Escape often leaves the next container selected.
  let proof, replaced
  function* verifyRows(recheck = false) {
    let selected = recheck ? -1 : root
    proof = undefined
    for (const { i, n, parentPos } of [...nodes, ...priorNodes].reverse()) {
      const expected = rows[i].observation?.id ?? rows[i].expected
      const token = expected?.split('.')[1] ?? written.get(n.text)
      let previousAddress
      if (selected !== i) {
        previousAddress = p.addressHint
        yield* select(i)
        proof = undefined
      }
      const byText =
        !recheck &&
        n.kind === 'text' &&
        token &&
        token !== anchor &&
        uniqueText(p, i, n.text, token, previousAddress) &&
        ![...written].some(([body, other]) => other === token && body !== n.text) &&
        !rows.some(
          (r, j) =>
            j !== i && (r.observation?.anchor === token || r.expected?.split('.')[1] === token),
        ) &&
        ![...known.values()].some((s) => s.anchor === token && s.index !== p.layers[i].index)
      if (!proof && !byText) proof = yield* confirm(i, expected)
      ensure(
        (!n.name || n.name === p.layers[i].name) &&
          (n.kind === 'text' ? p.node?.kind === 'text' : frame(p) && p.fields.gap),
        'Result has an unexpected name or type',
      )
      for (const { property, value } of n.styles)
        if (!overridden(n, property))
          ensure(same(property, p.fields[property]?.value, value), 'Readback differs: ' + property)
      for (const key of n.fit ?? []) ensure(p.fields[key]?.value === 'Fit', 'Fit size changed')
      let underline, textRuns
      if (n.kind === 'text') {
        const before = p
        const body = yield step('begin_text', 'Check the new text body without changing it.')
        underline = body.node?.underline
        ensure(!n.underline || underline === true, 'Missing underline during text readback')
        ensure(
          (needsLines(n.text) ||
            (body.node?.textInEditor === n.text &&
              body.selectedText?.replaceAll('\r\n', '\n') === n.text)) &&
            (!byText || body.addressHint === token) &&
            equal(body.layers, before.layers),
          'Unexpected text body. Inspect the text selection.',
        )
        if (needsLines(n.text)) yield* checkLines(body, n.text)
        if (n.runs || n.readInline) {
          const result = yield* inspectInline(body, n, placement.inlineDefaults.get(n))
          textRuns = result.textRuns
        }
        p = yield step('end_text', 'Close the text editor without changes.')
        ensure(
          editable(p) &&
            p.node?.kind === 'text' &&
            equal(p.layers, before.layers) &&
            equal(p.props, before.props) &&
            p.addressHint === (byText ? token : before.addressHint),
          'Text layer changed during readback',
        )
        if (byText) {
          ensure(
            uniqueText(p, i, n.text, token) && equal(before.text, p.text),
            'Canvas text changed during readback',
          )
          checks.textEditor++
        }
      }
      record(
        i,
        byText ? nodeId(p, i, token) : proof.reference.nodeId,
        n.text,
        underline,
        textRuns,
        n.font,
      )
      proof = yield* parent(
        parentPos,
        parentPos === pos
          ? targetId()
          : (rows[parentPos].observation?.id ?? rows[parentPos].expected),
      )
      selected = parentPos
      record(parentPos, proof.reference.nodeId)
      rows[i].parent = rows[parentPos]
      rows[i].parentCheckedAt = Date.now()
    }
    ensure(
      selected === pos && proof.reference.nodeId === targetId(),
      'Expected the original parent selection',
    )
  }
  yield* verifyRows()
  if (target.replace) {
    replaced = yield* settleReplacement({
      replacement: target.replace,
      rows,
      nodes,
      priorNodes,
      parentPos: pos,
      current: () => p,
      *identify(i, expected, alreadySelected) {
        if (!alreadySelected) yield* select(i)
        yield* confirm(i, expected, replacementRefs)
      },
      *send(instruction) {
        p = yield instruction
      },
    })
    root = nodes[0].i
    yield* verifyRows(true)
  }
  hierarchy.rememberCopies(p, rows)
  const finishedAt = Date.now()
  const samples = [],
    links = []
  for (const [i, r] of rows.entries()) {
    if (!r.observation) continue
    ensure(r.observation.index === p.layers[i].index, 'Inspected rows changed during verification')
    samples.push({ ...r.observation, row: p.layers[i] })
    if (r.parent) links.push({ parent: p.layers[rows.indexOf(r.parent)], child: p.layers[i] })
    search.rememberChecked(p, i, { ...r.observation, insertFinishedAt: finishedAt })
  }
  // Never refresh observation timestamps. Keep an explicit operation
  // snapshot for trees whose verification took longer than the read TTL.
  const read = (method, nodeIds = samples.map((s) => s.id)) =>
    batchResult(method, p, { nodeIds }, samples, links)
  const rootNodeIds = nodes.filter((n) => n.parentPos === pos).map((n) => rows[n.i].observation.id)
  const rootNodeId = rootNodeIds[0]
  const snapshot = {
    scope: 'Checked rows during this operation, not a simultaneous canvas read.',
    finishedAt,
    nodes: read('get_node_info').nodes,
    styles: read('get_computed_styles').styles,
  }
  try {
    const parts = rootNodeIds.map((id) => read('get_jsx', [id]).jsx)
    snapshot.jsx = parts.length > 1 ? '<>' + parts.join('') + '</>' : parts[0]
  } catch (e) {
    snapshot.jsxUnavailable = e.message
  }
  return {
    scope:
      'Inserted rows, text, inspector fields and direct parents checked. Inspect layout direction visually.',
    verifiedStructure: true,
    ...(placement.fontAnchors.size && {
      verifiedTypography: true,
      fontReview: {
        source: 'Inspector screenshot reviewed by caller',
        nodeIds: nodes.filter(({ n }) => n.font).map(({ i }) => rows[i].observation.id),
      },
    }),
    checks,
    atomic: false,
    insertedCount: nodes.length,
    targetNodeId: targetId(),
    ...(replaced && { ...replaced, parentNodeId: targetId(), replacementNodeIds: rootNodeIds }),
    updatedIdMap: {
      [id]: targetId(),
      ...Object.fromEntries(
        priorNodes.map(({ i, previous }) => [previous, rows[i].observation.id]),
      ),
    },
    snapshot,
    nodeCheck: proof,
    rootNodeId,
    rootNodeIds,
    root: p.layers[root],
    resultRows: p.layers.slice(root, root + nodes.length),
    nodes: nodes.map(({ i, parentPos }) => ({
      nodeId: rows[i].observation.id,
      parentId: rows[parentPos].observation.id,
      name: p.layers[i].name,
      observedAt: rows[i].observation.at,
    })),
  }
}
