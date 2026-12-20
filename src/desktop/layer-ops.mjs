import { randomUUID } from 'node:crypto'
import { inspectedRow } from './desktop-search.mjs'
import { z } from 'zod'
import { idSchema, nodeId } from '../design/node-id.mjs'
import { planMove, applyExchange, verifyMove } from './layer-order.mjs'
import {
  deletion,
  confirmation,
  effect,
  planRemoval,
  removalItems,
  removeRow,
  removalReport,
  recheckRemoval,
} from './delete-nodes.mjs'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function ensure(condition, reason) {
  if (!condition) throw Error(reason)
}
const labels = (rows) => rows.map((r) => [r.name, r.type])
const shape = (p) => JSON.stringify([p.file, p.page, p.layers])
const keys = {
  delete: 'Delete',
  duplicate: 'Control_L+d',
  select_children: 'Return',
  select_parent: 'Escape',
  begin_rename: 'Control_L+r',
  cancel_field: 'Escape',
  commit_field: 'Return',
  backward: 'Control_L+bracketleft',
  forward: 'Control_L+bracketright',
}
const operations = ['select_node', 'stage_name', ...Object.keys(keys)]
const editable = (p) =>
  p.page &&
  p.file &&
  p.layers.length &&
  !p.comments &&
  !p.components?.menuOpen &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.resourceTitle?.editing &&
  !p.node?.editorParts &&
  p.node?.textInEditor == null
const layerName = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\x00-\x1f]+$/)
  .refine((s) => s.trim() === s)
const requests = {
  delete_nodes: deletion,
  duplicate_nodes: {
    nodes: z
      .array(z.object({ id: idSchema, parentId: idSchema.optional() }).strict())
      .min(1)
      .max(50),
  },
  rename_nodes: {
    updates: z
      .array(z.object({ nodeId: idSchema, name: layerName }).strict())
      .min(1)
      .max(50),
  },
  move_nodes: {
    moves: z
      .array(
        z.union([
          z.object({ nodeId: idSchema, before: idSchema }).strict(),
          z.object({ nodeId: idSchema, after: idSchema }).strict(),
          z
            .object({
              nodeId: idSchema,
              parentId: idSchema,
              index: z.number().int().safe().optional(),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(50),
  },
}
const descriptions = {
  delete_nodes:
    'Use fileId and nodeIds. Check get_node_info and parentage first. Plan only. Each layer is reselected and checked before continue_layers asks for explicit deletion confirmation. ' +
    effect,
  duplicate_nodes:
    'Pass fileId and nodes [{id}] to plan native same-parent duplicates. No cross-parent placement. Confirm each step with continue_layers. Returns refreshed roots and a partial map of inspected descendants.',
  rename_nodes:
    'Pass fileId and updates [{nodeId,name}] to plan checked layer renames. Truncates at 50 characters. Review each step via continue_layers.',
  move_nodes:
    'Pass fileId and moves with nodeId and either before, after, or parentId and a final zero-based index. Confirm sibling trees via inspect_subtree. Omitting index appends only with a checked branch end. Same parent only. Review each step via continue_layers.',
}

// The layout portion of a local reference changes after any structural edit.
// Track rows as objects for the duration of the reviewed plan. Rebased IDs
// can locate candidates only and never replace a name-editor confirmation.
const local = (j, row) => nodeId(j.p, j.rows.indexOf(row), row.anchor)
const desc = (row) => ({ name: row.name, type: row.type })
export function insertionAt(before, after) {
  const ids = new Set(before.map((r) => r.index))
  ensure(
    ids.size === before.length && new Set(after.map((r) => r.index)).size === after.length,
    'Ambiguous layer rows',
  )
  const added = after.filter((r) => !ids.has(r.index))
  const pos = after.indexOf(added[0])
  ensure(
    pos >= 0 &&
      same(after.slice(pos, pos + added.length), added) &&
      same([...after.slice(0, pos), ...after.slice(pos + added.length)], before),
    'Unable to isolate a single new layer block',
  )
  return { pos, added }
}
function plan(p, method, a, refs, links, cohort, samples, branches) {
  ensure(editable(p) && p.file === a.fileId, 'Open the requested page and exit all editors')
  const rows = p.layers.map((r, i) => ({ ...desc(r), group: cohort?.[i] }))
  for (const { parent, child } of links) {
    const i = p.layers.findIndex((r) => r.index === child.index && r.name === child.name)
    const par = p.layers.findIndex((r) => r.index === parent.index && r.name === parent.name)
    if (i > par && par >= 0) rows[i].parent = rows[par]
  }
  const lookup = (id) => {
    refs.resolve(p, { nodeId: id })
    const [, anchor, index] = id.split('.')
    const row = rows[Number(index)]
    ensure(!row.anchor || row.anchor === anchor, 'Conflicting references for a row')
    row.anchor = anchor
    row.original = id
    return row
  }
  if (method === 'delete_nodes') {
    const items = planRemoval(p, a.nodeIds, rows, lookup, branches)
    return { id: randomUUID(), p, method, items, rows, done: [], refs }
  }
  if (method === 'duplicate_nodes' || method === 'move_nodes')
    for (const sample of samples) {
      const row = rows[Number(sample.id.split('.')[2])]
      if (sample.expandedEnd && row) row.expandedEnd = true
      if (row?.parent) {
        lookup(sample.id)
        row.checkedKind = sample.kind
      }
    }
  const items = layerItems(method, a, rows, lookup)
  return { id: randomUUID(), p, method, items, rows, done: [], refs }
}
function layerItems(method, a, rows, lookup) {
  const items = []
  const order = rows.slice()
  for (const request of a.nodes ?? a.updates ?? a.moves) {
    const row = lookup(request.id ?? request.nodeId)
    if (method === 'duplicate_nodes') {
      if (request.parentId)
        ensure(
          row.parent === lookup(request.parentId),
          'Inspect the current parent. Cross-parent duplication is unsupported.',
        )
      items.push({ row })
    } else if (method === 'rename_nodes') {
      ensure(!items.some((i) => i.row === row), 'Use one name per target')
      const name = Array.from(request.name).slice(0, 50).join('').trimEnd()
      items.push({ row, name, truncated: name !== request.name })
    } else {
      items.push(planMove(order, row, request, lookup))
    }
  }
  return items
}
function describeItems(items) {
  return items.map((i) => ({
    name: i.row.name,
    nodeId: i.row.original,
    ...(i.children && {
      observedDescendants: i.children.map((c) => c.name),
      descendantCountComplete: false,
      consequence: effect,
    }),
    newName: i.name,
    truncated: i.truncated,
    side: i.side,
    sibling: i.sibling?.name,
    parentId: i.parent?.original,
    index: i.index,
    steps: i.shift,
  }))
}
// Use only the branch's own ID map here. Its rows can start anywhere in
// the page, and a portable inspection never contains desktop control indexes.
export function previewLayers(method, payload, samples) {
  ensure(Object.hasOwn(requests, method), 'Unsupported layer operation')
  const request = z.object(requests[method]).strict().parse(payload)
  const rows = samples.map((s) => ({ ...desc(s.row), original: s.id, expandedEnd: s.expandedEnd }))
  const byId = new Map(rows.map((r) => [r.original, r]))
  const lookup = (id) => {
    ensure(byId.has(id), 'Target outside this inspection')
    return byId.get(id)
  }
  for (const [i, s] of samples.entries()) if (s.parentId) rows[i].parent = lookup(s.parentId)
  const items =
    method === 'delete_nodes'
      ? removalItems(request.nodeIds, rows, lookup)
      : layerItems(method, request, rows, lookup)
  return describeItems(items)
}
function* checkRow(j, row, alreadySelected = false) {
  const expected = row.anchor ? local(j, row) : undefined
  if (!alreadySelected) {
    const { check } = yield {
      op: 'select_node',
      nodeId: expected,
      name: row.name,
      index: j.p.layers[j.rows.indexOf(row)].index,
    }
    ensure(check?.next === 'begin_rename', 'Selection could not be checked')
  } else j.refs.expectRow(j.p, j.rows.indexOf(row), expected)
  const { check, after } = yield { op: 'begin_rename', name: row.name }
  ensure(
    check?.next === 'cancel_field' && (!row.anchor || after.addressHint === row.anchor),
    'Unexpected row or address in the name editor. Close it and inspect the page.',
  )
  const closed = yield { op: 'cancel_field', name: row.name }
  ensure(closed.check?.matched, 'The selected layer did not match the expected row')
  row.anchor = closed.check.reference.addressHint
  row.observation = inspectedRow(j.p, j.rows.indexOf(row))
  ensure(
    local(j, row) === closed.check.reference.nodeId,
    'The checked layer is in another position',
  )
}
// A disclosure run may contain grandchildren. Verify the selected parent
// after each candidate. Never derive an ID from a label or child ordinal.
function* mapChildren(j, source, copy, provided, mapped, depth = 0) {
  const known = j.rows.filter((r) => r.parent === source && r.original)
  if (!known.length || depth >= 12 || mapped.size >= 100 || j.p.node?.kind === 'text') return
  let children = provided
  if (!children.length) {
    const before = j.p
    const { after } = yield { op: 'select_children', name: copy.name, nodeId: local(j, copy) }
    ensure(editable(after), 'Review the duplicate before inspecting children')
    const { pos, added } = insertionAt(before.layers, after.layers)
    ensure(pos === j.rows.indexOf(copy) + 1, 'Expansion did not belong to the duplicate')
    children = added.map(desc)
    j.rows.splice(pos, 0, ...children)
  }
  for (const original of known) {
    const matches = children.filter((c) => c.name === original.name && c.type === original.type)
    if (
      matches.length !== 1 ||
      known.filter((r) => r.name === original.name && r.type === original.type).length !== 1 ||
      mapped.size >= 100
    )
      continue
    const child = matches[0]
    yield* checkRow(j, child)
    ensure(j.p.node?.kind === original.checkedKind, 'Child kind differs from the source')
    const next = children[children.indexOf(child) + 1]
    if (
      j.rows.some((r) => r.parent === original && r.original) &&
      (!next || known.some((r) => r.name === next.name && r.type === next.type))
    )
      yield* mapChildren(j, original, child, [], mapped, depth + 1)
    const before = j.p
    const { after } = yield { op: 'select_parent', nodeId: local(j, child), name: copy.name }
    ensure(same(before.layers, after.layers), 'Layer list changed while checking the copied parent')
    yield* checkRow(j, copy, true)
    child.parent = copy
    child.parentCheckedAt = Date.now()
    mapped.set(original.original, child)
  }
  if (j.refs.current(j.p)?.nodeId !== local(j, copy)) yield* checkRow(j, copy)
}
function* duplicate(j, row) {
  const before = j.p
  const { after } = yield { op: 'duplicate', name: row.name, nodeId: local(j, row) }
  ensure(
    editable(after) &&
      after.node?.kind === before.node?.kind &&
      after.components?.instance?.name === before.components?.instance?.name,
    'Check the selected duplicate',
  )
  const { pos, added } = insertionAt(before.layers, after.layers)
  const [copy, ...other] = added.map(desc)
  ensure(copy.type === row.type, 'Unexpected duplicate type')
  copy.group = row.group ??= randomUUID()
  copy.parent = row.parent
  j.rows.splice(pos, 0, copy, ...other)
  yield* checkRow(j, copy, true)
  ensure(
    copy.anchor !== row.anchor || copy.type === 'text',
    'The copy and original share an ambiguous address',
  )
  const mapped = new Map()
  yield* mapChildren(j, row, copy, other, mapped)
  j.done.push({ row, copy, visibleAdded: j.p.layers.length - before.layers.length, mapped })
}
function* rename(j, item) {
  const { row, name } = item
  const pos = j.rows.indexOf(row),
    before = j.p
  if (row.name !== name) {
    const original = local(j, row)
    j.refs.expectRow(before, pos, original)
    const opened = yield { op: 'begin_rename', name: row.name, nodeId: original }
    ensure(
      opened.check?.next === 'cancel_field' &&
        opened.after.addressHint === row.anchor &&
        opened.after.fields.name?.value === row.name,
      'Name editor does not match the intended layer',
    )
    const { after: staged } = yield { op: 'stage_name', name, expected: row.name }
    ensure(
      staged.fields.name?.value === name &&
        staged.editingLayerOffset === pos &&
        staged.addressHint === row.anchor &&
        same(staged.layers, opened.after.layers) &&
        same(staged.props, before.props),
      'The staged name or selection changed. Do not commit.',
    )
    const { after } = yield { op: 'commit_field', name }
    const rest = (rs) => rs.filter((_, i) => i !== pos)
    ensure(
      editable(after) &&
        after.layers[pos]?.name === name &&
        after.layers[pos].type === row.type &&
        same(rest(before.layers), rest(after.layers)) &&
        after.addressHint === row.anchor &&
        same(before.props, after.props),
      'The committed name or other rows changed unexpectedly',
    )
    row.name = name
    yield* checkRow(j, row, true)
  }
  j.done.push(item)
}
function* move(j, item) {
  const { row, shift } = item
  for (const delta of item.exchanges) {
    const before = j.p
    const { after } = yield {
      op: shift < 0 ? 'backward' : 'forward',
      name: row.name,
      nodeId: local(j, row),
      past: delta.past.name,
    }
    const expected = before.layers.slice()
    applyExchange(expected, delta)
    ensure(
      editable(after) &&
        same(labels(expected), labels(after.layers)) &&
        after.addressHint === row.anchor &&
        expected.every(
          (r, k) => (k >= delta.start && k < delta.end) || r.index === after.layers[k].index,
        ),
      'Unexpected layer order. Inspect the result before continuing.',
    )
    applyExchange(j.rows, delta)
    yield* checkRow(j, row, true)
  }
  verifyMove(j.rows, item)
  j.done.push(item)
}
function* run(j) {
  for (const item of j.items) {
    const { row, sibling } = item
    if (sibling) yield* checkRow(j, sibling)
    if (j.method === 'delete_nodes' || j.refs.current(j.p)?.nodeId !== local(j, row))
      yield* checkRow(j, row)
    if (j.method === 'delete_nodes') yield* removeRow(j, item, local)
    else if (j.method === 'duplicate_nodes') yield* duplicate(j, row)
    else if (j.method === 'rename_nodes') yield* rename(j, item)
    else yield* move(j, item)
  }
}
function report(j) {
  if (j.method === 'delete_nodes')
    return {
      layerJobId: j.id,
      operation: j.method,
      finished: j.step.done,
      verified: j.step.done,
      atomic: false,
      completed: j.done.length,
      ...removalReport(j),
      next: j.step.value,
    }
  if (!j.step.done)
    return {
      layerJobId: j.id,
      operation: j.method,
      finished: false,
      verified: false,
      completed: j.done.length,
      atomic: false,
      next: j.step.value,
    }
  const nodes = j.done.map(
    ({ row, copy, visibleAdded, truncated, side, sibling, mapped, parent, index }) => ({
      id: local(j, copy ?? row),
      name: (copy ?? row).name,
      ...(copy
        ? {
            sourceId: row.original,
            sourceCurrentId: local(j, row),
            visibleAdded,
            descendantIdMap: Object.fromEntries(
              Array.from(mapped, ([id, child]) => [id, local(j, child)]),
            ),
            descendantMapComplete: false,
          }
        : {
            originalId: row.original,
            ...(parent
              ? { parentId: local(j, parent), index }
              : side
                ? { [side]: local(j, sibling) }
                : { truncated }),
          }),
    }),
  )
  return {
    layerJobId: j.id,
    operation: j.method,
    finished: j.step.done,
    verified: j.step.done,
    atomic: false,
    completed: nodes.length,
    nodes,
    next: j.step.value,
    updatedIdMap: Object.fromEntries(
      j.rows.filter((r) => r.original).map((r) => [r.original, local(j, r)]),
    ),
  }
}
export function registerLayerOps({
  tool,
  guard,
  plain,
  read,
  act,
  refs,
  hierarchy,
  sky,
  search,
  ranges,
  history,
  reviewed,
}) {
  let job, cohort
  function keep(j) {
    if (!j.step.done) {
      job = j
      return
    }
    if (j.method === 'delete_nodes') {
      cohort = undefined
      return
    }
    cohort = { shape: shape(j.p), groups: j.rows.map((r) => r.group), at: Date.now() }
    if (j.method === 'duplicate_nodes') hierarchy.rememberCopies(j.p, j.rows)
    for (const [i, row] of j.rows.entries()) {
      if (row.observation && row.observation.index === j.p.layers[i].index)
        search.rememberChecked(j.p, i, {
          ...row.observation,
          anchor: row.anchor,
          id: local(j, row),
        })
    }
  }
  function register(method, legacyShape, legacyDescription, legacy) {
    const traditional = z.object(legacyShape)
    const modern = z.object({
      fileId: plain,
      ...requests[method],
      inspectionId: z.string().uuid().optional(),
    })
    tool(
      method,
      descriptions[method] + ' ' + legacyDescription,
      legacy ? { ...traditional.partial().shape, ...modern.partial().shape } : modern.shape,
      async (a) => {
        job = undefined
        if (
          legacy &&
          !a.fileId &&
          !a.inspectionId &&
          !Object.keys(requests[method]).some((k) => a[k] !== undefined)
        )
          return legacy(traditional.parse(a))
        ensure(
          !Object.keys(legacyShape).some((k) => a[k] !== undefined),
          'Do not mix the selected layer and batch formats',
        )
        const args = modern.parse(a)
        const p = await read()
        const links = hierarchy.relations(p)
        let inspected
        if (args.inspectionId) {
          const packet = history.packet(args.inspectionId)
          const { fileId, inspectionId, ...payload } = args
          previewLayers(
            method,
            payload,
            packet.rows.map((r) => ({ ...r, row: { name: r.name, type: r.kind } })),
          )
          inspected = history.targets(
            inspectionId,
            p,
            packet.rows.map((r) => r.id),
            refs,
          )
          for (const r of packet.rows)
            if (r.parentId)
              links.push({
                parent: refs.resolve(p, { nodeId: r.parentId }),
                child: refs.resolve(p, { nodeId: r.id }),
              })
        }
        if (cohort && (cohort.shape !== shape(p) || Date.now() - cohort.at > 120000))
          cohort = undefined
        const j = plan(
          p,
          method,
          args,
          refs,
          links,
          cohort?.groups,
          ['duplicate_nodes', 'move_nodes'].includes(method)
            ? (inspected ?? search.samples(p, { forExport: true }))
            : [],
          method === 'delete_nodes' ? ranges.current(p) : [],
        )
        j.iterator = run(j)
        j.step = j.iterator.next()
        keep(j)
        return {
          ...p,
          ...report(j),
          plan: describeItems(j.items),
        }
      },
    )
  }
  register('delete_nodes', {}, '')
  tool(
    'cancel_layers',
    'Discard the pending layer job. Previous changes remain. Close any open editor separately.',
    {
      layerJobId: z.string().uuid(),
    },
    async (a) => {
      ensure(job && job.id === a.layerJobId, 'No matching layer job')
      const result = {
        cancelled: true,
        completed: job.done.length,
        ...(job.method === 'delete_nodes' && removalReport(job)),
      }
      job = undefined
      return result
    },
  )
  tool(
    'continue_layers',
    'Review the last layer job, visible rows and next operation. Perform one native action. Stopping retains prior edits. Only on delete, obtain explicit confirmation immediately before acting, then supply confirmDelete {nodeId,name,includingDescendants:true} matching next. Never infer confirmation from the plan.',
    {
      ...guard,
      layerJobId: z.string().uuid(),
      operation: z.enum(operations),
      confirmDelete: confirmation.optional(),
    },
    async (a) => {
      const j = job
      job = undefined
      ensure(
        j &&
          j.id === a.layerJobId &&
          j.p.revision === a.revision &&
          j.p.file === a.file &&
          j.p.page === a.page &&
          j.step.value.op === a.operation,
        'Review the current layer job and its latest revision',
      )
      const step = j.step.value
      const before = j.p
      let candidate
      ensure(!a.confirmDelete || step.op === 'delete', 'Confirm only at the delete step')
      const result = await act(a, async (window, p, state) => {
        ensure(
          !p.comments &&
            !p.resourceTitle?.editing &&
            !p.fields.pageName &&
            !p.components?.menuOpen &&
            p.node?.textInEditor == null,
          'Close other editors and menus',
        )
        if (step.op === 'select_node') {
          ensure(editable(p), 'Check the visible rows')
          candidate = step.nodeId
            ? refs.resolve(p, step)
            : p.layers.find((r) => r.index === step.index && r.name === step.name)
          ensure(candidate, 'Check the copied row')
          return sky.click({ window, element_index: candidate.index })
        }
        if (step.op === 'stage_name') {
          ensure(p.fields.name?.value === step.expected, 'Name field changed')
          return sky.set_value({ window, element_index: p.fields.name.index, value: step.name })
        }
        if (step.op === 'commit_field' || step.op === 'cancel_field')
          ensure(
            p.fields.name && (step.op !== 'commit_field' || p.fields.name.value === step.name),
            'Inspect the active name editor',
          )
        else {
          ensure(editable(p) && p.node, 'Select one layer')
          if (step.op !== 'begin_rename') refs.requireNode(p, step.nodeId)
        }
        if (step.op === 'delete') {
          await recheckRemoval({ step, a, p, state, refs, read, reviewed })
          return sky.press_key({ window: reviewed().state.window, key: keys.delete })
        }
        return sky.press_key({ window, key: keys[step.op] })
      })
      try {
        const after = result.after
        ensure(after.file === a.file && after.page === a.page, 'Page or file changed')
        const check = refs.observe(step.op, { ...a, nodeId: step.nodeId }, before, after, candidate)
        j.p = after
        j.step = j.iterator.next({ after, check })
        keep(j)
        return { ...result, ...report(j), nodeCheck: check }
      } catch (error) {
        refs.clear()
        cohort = undefined
        return {
          ...result,
          stopped: true,
          finished: false,
          completed: j.done.length,
          atomic: false,
          reason: error.message,
          lastOperation: step.op,
          ...(j.method === 'delete_nodes' && {
            ...removalReport(j),
            unverifiedInput: step.op === 'delete',
          }),
        }
      }
    },
  )
  return register
}
