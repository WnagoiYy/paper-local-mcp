import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { insertionAt } from './layer-ops.mjs'
import { nodeId } from '../design/node-id.mjs'
import { same, toFields } from './batch-styles.mjs'
import { blendInput, blendModes, blendOps, checkBlend } from '../design/paint.mjs'

const pixels = z.string().regex(/^[1-9]\d{0,3}px$/)
const length = z.union([z.number().finite(), z.string().min(1).max(40)])
const styles = z
  .object({
    width: pixels,
    height: pixels,
    display: z.literal('flex').optional(),
    flexDirection: z.enum(['row', 'column']).optional(),
    backgroundColor: z.string().max(80).optional(),
    borderRadius: length.optional(),
    opacity: length.optional(),
    mixBlendMode: z.enum(blendModes).optional(),
    gap: length.optional(),
    padding: length.optional(),
    paddingInline: length.optional(),
    paddingBlock: length.optional(),
  })
  .strict()
function ensure(ok, reason) {
  if (!ok) throw Error(reason)
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const ready = (p) =>
  p.pages?.length > 0 &&
  !p.panels?.theme &&
  !p.components?.visible &&
  !p.fields.name &&
  !p.fields.pageName &&
  p.node?.textInEditor == null &&
  !p.node?.editorParts &&
  !p.components?.menuOpen &&
  !p.resourceTitle?.editing

export function artboardPlan(input, validate) {
  const { display, flexDirection = 'column', ...css } = styles.parse(input)
  const fields = toFields(css, false).map(({ property, value }) => ({
    property,
    desired: validate(property, value),
  }))
  // Paper's Add flex resets fixed dimensions to Fit and supplies 16px insets.
  for (const property of ['gap', 'paddingX', 'paddingY']) {
    if (!fields.some((f) => f.property === property)) fields.push({ property, desired: '0' })
  }
  return { direction: flexDirection, fields }
}
function* build(j, refs) {
  const { name, plan } = j
  const initial = j.p
  const { after: armed } = yield { op: 'choose_tool', mode: 'frame' }
  ensure(
    armed.screenshot && equal(initial.layers, armed.layers) && ready(armed),
    'Check the Frame tool and layer list',
  )
  const { after: drawn } = yield {
    op: 'draw',
    width: plan.fields[0].desired,
    height: plan.fields[1].desired,
    review: 'Use an empty top-level canvas area with room for the full size and 80px clearance.',
  }
  const { pos, added } = insertionAt(initial.layers, drawn.layers)
  ensure(
    added.length === 1 &&
      ready(drawn) &&
      drawn.controls.addFlex &&
      drawn.fields.x &&
      drawn.fields.y &&
      !drawn.components?.instance &&
      drawn.node?.kind === 'unknown',
    'Expected one new freely positioned frame. Inspect the current drawing.',
  )
  const row = added[0]
  const rest = (rows) => rows.filter((_, i) => i !== pos)
  refs.expectRow(drawn, pos)
  const open = yield { op: 'begin_rename', name: row.name }
  const anchor = open.after.addressHint
  ensure(
    open.check?.next === 'cancel_field' && open.after.fields.name?.value === row.name,
    'Could not identify the new frame',
  )
  if (row.name !== name) {
    const { after: s } = yield { op: 'stage_name', expected: row.name, name }
    ensure(
      s.editingLayerOffset === pos &&
        s.fields.name?.value === name &&
        s.addressHint === anchor &&
        equal(s.props, drawn.props) &&
        equal(s.layers, initial.layers),
      'Unexpected frame name or selection. Do not commit.',
    )
    yield { op: 'commit_field', property: 'name', desired: name }
  } else {
    const closed = yield { op: 'cancel_field' }
    ensure(closed.check?.matched, 'Could not confirm the original name')
  }
  function check(p, expected) {
    ensure(
      ready(p) &&
        p.addressHint === anchor &&
        p.layers[pos]?.name === name &&
        p.layers[pos]?.type === row.type &&
        equal(rest(p.layers), initial.layers) &&
        !p.components?.instance &&
        p.node?.kind === 'unknown',
      'Selection, frame or surrounding rows changed',
    )
    for (const [k, v] of Object.entries(expected)) {
      if (v != null)
        ensure(
          same(k, p.props[k], v) && same(k, p.fields[k]?.value, v),
          'Unexpected frame field: ' + k,
        )
    }
  }
  check(j.p, drawn.props)
  const { after: flex } = yield { op: 'layout_control', control: 'addFlex' }
  check(flex, { x: drawn.props.x, y: drawn.props.y })
  ensure(
    flex.controls[plan.direction] &&
      !flex.controls.addFlex &&
      plan.fields.every((f) => flex.fields[f.property]),
    'Missing flex or style controls',
  )
  const expected = { ...flex.props }
  yield { op: 'layout_control', control: plan.direction }
  check(j.p, expected)
  for (const { property, desired } of plan.fields) {
    const old = expected[property]
    if (same(property, old, desired)) continue
    ensure(old != null && old !== '' && old !== '－', 'Missing inspector value: ' + property)
    if (property === 'mixBlendMode') {
      const before = j.p
      yield { op: 'open_blend', expected: old, desired }
      checkBlend(before, j.p, desired, true)
      yield { op: 'choose_blend', expected: old, desired }
      checkBlend(before, j.p, desired, false)
      expected[property] = desired
      check(j.p, expected)
      continue
    }
    yield { op: 'stage', property, expected: old, desired }
    expected[property] = desired
    check(j.p, expected)
    yield { op: 'commit_field', property, desired }
    check(j.p, expected)
  }
  refs.expectRow(j.p, pos, nodeId(j.p, pos, anchor))
  const final = yield { op: 'begin_rename', name }
  ensure(
    final.check?.next === 'cancel_field' && final.after.addressHint === anchor,
    'Recheck the resulting layer name',
  )
  const { check: proof } = yield { op: 'cancel_field', reviewDirection: plan.direction }
  ensure(proof?.matched, 'The resulting layer could not be verified')
  check(j.p, expected)
  return {
    nodeCheck: proof,
    nodeId: proof.reference.nodeId,
    name,
    properties: j.p.props,
    direction: {
      requested: plan.direction,
      verified: false,
      review: 'Check the selected direction in the final screenshot.',
    },
  }
}

export function registerArtboard(
  { tool, guard, point, plain, read, refs, handlers, act, sky, validate },
  draw,
) {
  const placement = z.object({ fromX: point, fromY: point, toX: point, toY: point }).strict()
  const legacy = z.object({ ...guard, ...placement.shape }).strict()
  const modern = z
    .object({
      fileId: plain,
      pageId: plain.optional(),
      name: plain.refine(
        (n) => n.trim() === n && [...n].length <= 50,
        'Use 1–50 characters without outer spaces',
      ),
      styles,
    })
    .strict()
  let pending
  function report(j) {
    const base = { artboardId: j.id, atomic: false, finished: j.step.done, verified: false }
    if (j.step.done) return { ...base, ...j.step.value, verifiedNameAndFields: true }
    pending = j
    return { ...base, next: j.step.value }
  }
  tool(
    'create_artboard',
    'Pass fileId, optional active pageId, name and styles with integer px width/height. Plan a flex frame without input. Review continue_artboard steps, supply an empty placement for draw, inspect direction on completion. Legacy coordinates after choose_tool are also supported.',
    { ...legacy.partial().shape, ...modern.partial().shape },
    async (a) => {
      pending = undefined
      if (!Object.keys(modern.shape).some((k) => k in a)) return draw(legacy.parse(a))
      const { fileId, pageId, name, styles: css } = modern.parse(a)
      const plan = artboardPlan(css, validate)
      const p = await read(true)
      ensure(
        p.file === fileId &&
          p.page &&
          (!pageId || p.page === pageId) &&
          p.screenshot &&
          p.controls.frame &&
          ready(p),
        'Open the requested page in Design and close editors',
      )
      const j = { id: randomUUID(), p, name, plan }
      j.iterator = build(j, refs)
      j.step = j.iterator.next()
      return { ...p, ...report(j), name, plan }
    },
  )
  tool(
    'continue_artboard',
    'Review next and perform one input. Only draw takes placement in screen coordinates. If stopped, check prior edits before retrying.',
    {
      ...guard,
      artboardId: z.string().uuid(),
      operation: z.enum([
        'choose_tool',
        'draw',
        'begin_rename',
        'stage_name',
        'commit_field',
        'cancel_field',
        'layout_control',
        'stage',
        ...blendOps,
      ]),
      placement: placement.optional(),
    },
    async (a) => {
      const j = pending
      pending = undefined
      ensure(
        j &&
          a.artboardId === j.id &&
          a.revision === j.p.revision &&
          a.file === j.p.file &&
          a.page === j.p.page &&
          a.operation === j.step.value.op,
        'Check the pending artboard operation and page',
      )
      const { op, mode, control, name, expected, desired, property, reviewDirection } = j.step.value
      ensure((op === 'draw') === !!a.placement, 'Only draw requires a reviewed placement')
      const before = j.p
      const g = { file: a.file, page: a.page, revision: a.revision }
      const invoke = (key, args) => handlers.get(key)({ ...g, ...args })
      let result
      if (op === 'draw') result = await draw({ ...g, ...a.placement })
      else if (op === 'choose_tool') result = await invoke(op, { mode })
      else if (op === 'stage_name') result = await invoke('rename_nodes', { expected, name })
      else if (op === 'layout_control') result = await invoke(op, { control })
      else if (blendOps.includes(op))
        result = await act(g, (window, p) => blendInput(sky, window, p, j.step.value))
      else if (op === 'stage')
        result = await invoke('update_styles', { property, expected, value: desired })
      else if (reviewDirection)
        result = await act(
          g,
          (window, p) => {
            ensure(p.fields.name?.value === j.name, 'Check the name editor')
            return sky.press_key({ window, key: 'Escape' })
          },
          true,
        )
      else result = await invoke(op)
      try {
        const after = (j.p = result.after)
        ensure(after.file === a.file && after.page === a.page, 'Page or file changed')
        const check = refs.observe(op, a, before, after)
        j.step = j.iterator.next({ after, check })
        return { ...result, ...report(j) }
      } catch (error) {
        refs.clear()
        return { ...result, stopped: true, finished: false, atomic: false, reason: error.message }
      }
    },
  )
}
