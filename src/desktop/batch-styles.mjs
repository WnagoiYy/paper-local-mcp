import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { idSchema } from '../design/node-id.mjs'
import { inspectedRow } from './desktop-search.mjs'
import { cssText, inspectorPlan } from './inspector.mjs'
import { blendInput, blendOps, completePaint } from '../design/paint.mjs'
import {
  applyFont,
  completeFace,
  checkFontReview,
  fontReview,
  fontRow,
  pickerOps,
  sendFontInput,
  splitFonts,
} from './font-edit.mjs'

const updatesSchema = z
  .array(
    z
      .object({
        nodeIds: z.array(idSchema).min(1).max(100),
        styles: z.record(
          z.string().regex(/^[a-z][A-Za-z0-9]*$/),
          z.union([z.number().finite(), z.string().min(1).max(100)]),
        ),
      })
      .strict(),
  )
  .min(1)
  .max(100)

const ensure = (ok, msg) => {
  if (!ok) throw Error(msg)
}
const numeric = (v) => (/^-?\d+(?:\.\d+)?%?$/.test(v) ? Number(v.replace(/%$/, '')) : NaN)
export function same(key, a, b) {
  if (a == null || b == null) return false
  if (key === 'fill') return a.toUpperCase() === b.toUpperCase()
  return a === b || numeric(a) === numeric(b)
}
export function toFields(styles, isText) {
  const tag = isText ? 'span' : 'div'
  const normalized = {}
  for (const [key, value] of Object.entries(styles)) {
    ensure(!/["'<>&;:{}]/.test(String(value)), 'Unsupported CSS value')
    normalized[key] =
      ['backgroundColor', 'color'].includes(key) && /^#[\da-f]{3}$/i.test(value)
        ? value.replace(/[\da-f]/gi, (c) => c + c)
        : value
  }
  return inspectorPlan(
    '<' + tag + ' style="' + cssText(normalized) + '"></' + tag + '>',
    'html',
    isText,
  )
}

// Compile the entire request before selecting any layer. The stored observations
// describe expected values only. Each target needs independent live confirmation.
export function compileStyleBatch(updates, samples, validate) {
  const rows = new Map(samples.map((s) => [s.id, s]))
  const targets = new Map()
  let count = 0
  for (const { nodeIds, styles } of updatesSchema.parse(updates)) {
    for (const id of new Set(nodeIds)) {
      const sample = rows.get(id)
      ensure(sample, 'Inspect all style targets within 45 seconds first')
      const target = targets.get(id) ?? {
        nodeId: id,
        name: sample.row.name,
        kind: sample.kind,
        instance: sample.instance,
        props: { ...sample.props },
        fields: [],
      }
      targets.set(id, target)
      const { font, rest, count: fontCount } = splitFonts(styles, sample.kind === 'text')
      if (fontCount) {
        target.font ??= {}
        for (const [key, value] of Object.entries(font)) {
          ensure(!Object.hasOwn(target.font, key), 'Repeated style for the same node: ' + key)
          ensure(++count <= 100, 'Split batches larger than 100 inspector fields')
          target.font[key] = value
        }
      }
      if (fontCount && !Object.keys(rest).length) continue
      for (const { property, value } of completePaint(
        toFields(rest, sample.kind === 'text'),
        sample.props.fillOpacity,
      )) {
        const desired = validate(property, value)
        const expected = sample.props[property]
        ensure(
          expected != null && expected !== '' && expected !== '－',
          'Inspector field unavailable: ' + property,
        )
        ensure(
          !target.fields.some((f) => f.property === property),
          'Repeated style for the same node: ' + property,
        )
        ensure(++count <= 100, 'Split batches larger than 100 inspector fields')
        target.fields.push({
          property,
          expected,
          desired,
          unchanged: same(property, expected, desired),
        })
      }
    }
  }
  for (const t of targets.values()) completeFace(t.font)
  return [...targets.values()]
}
function ready(p, blendOpen = false) {
  ensure(
    !p.fields.name &&
      !p.fields.pageName &&
      !p.node?.editorParts &&
      p.node?.textInEditor == null &&
      (blendOpen ? !!p.components?.menuOpen && !!p.blend?.choices : !p.components?.menuOpen) &&
      !p.resourceTitle?.editing,
    'Close editors and menus before updating styles',
  )
}
function checkTarget(p, t, refs, blendOpen = false) {
  ready(p, blendOpen)
  refs.resolve(p, t)
  ensure(
    p.addressHint === t.nodeId.split('.')[1] &&
      p.node?.kind === t.kind &&
      p.components?.instance?.name === t.instance,
    'Style target changed',
  )
  for (const [key, value] of Object.entries(t.props)) {
    if (value != null) ensure(same(key, p.props[key], value), 'Inspector changed: ' + key)
  }
  for (const { property } of t.fields)
    ensure(
      same(property, p.fields[property]?.value, t.props[property]),
      'Unavailable or changed field: ' + property,
    )
}
function* confirm(t, refs, reviewFont) {
  const click = yield {
    op: 'select_node',
    nodeId: t.nodeId,
    ...(reviewFont && { captureFont: true }),
  }
  ensure(click.check?.next === 'begin_rename', 'Cannot locate the expected row')
  if (reviewFont) ensure(click.after.screenshot, 'Missing font review screenshot')
  const open = yield { op: 'begin_rename', nodeId: t.nodeId, ...(reviewFont && { reviewFont }) }
  ensure(open.check?.next === 'cancel_field', 'Unexpected name editor. Inspect the selection')
  const close = yield { op: 'cancel_field', nodeId: t.nodeId }
  ensure(
    close.check?.matched && close.check.reference.nodeId === t.nodeId,
    'Row did not match the style target',
  )
  checkTarget(close.after, t, refs)
}
function* execute(targets, current, refs, verified) {
  for (const [i, t] of targets.entries()) {
    if (i !== 0 || current !== t.nodeId) yield* confirm(t, refs)
    const changes = t.fields.filter((f) => !f.unchanged)
    for (const { property, expected, desired } of changes) {
      if (property === 'mixBlendMode') {
        const step = { nodeId: t.nodeId, property, expected, desired }
        const opened = yield { op: 'open_blend', ...step }
        checkTarget(opened.after, t, refs, true)
        const changed = yield { op: 'choose_blend', ...step }
        t.props[property] = desired
        checkTarget(changed.after, t, refs)
        continue
      }
      const staged = yield { op: 'stage', nodeId: t.nodeId, property, expected, desired }
      t.props[property] = desired
      checkTarget(staged.after, t, refs)
      const result = yield { op: 'commit_field', nodeId: t.nodeId, property, desired }
      checkTarget(result.after, t, refs)
    }
    const review = t.font ? yield* applyFont(t, (p, item) => checkTarget(p, item, refs)) : undefined
    if (changes.length || review) yield* confirm(t, refs, review)
    verified.push({
      nodeId: t.nodeId,
      name: t.name,
      changes: [...changes.map((f) => f.property), ...Object.keys(t.font ?? {})],
      values: {
        ...Object.fromEntries(t.fields.map((f) => [f.property, t.props[f.property]])),
        ...t.font,
      },
      ...(review && {
        fontReview: { ...review, source: 'Inspector screenshot reviewed by caller' },
      }),
      observedAt: Date.now(),
    })
  }
}
export function registerStyles({
  tool,
  plain,
  guard,
  field,
  act,
  sky,
  read,
  search,
  history,
  refs,
  validate,
}) {
  let job
  const legacy = z.object({
    ...guard,
    nodeId: idSchema.optional(),
    property: field,
    expected: z.string(),
    value: plain,
  })
  const batch = z.object({
    fileId: plain,
    updates: updatesSchema,
    inspectionId: z.string().uuid().optional(),
  })
  const keys = { begin_rename: 'Control_L+r', cancel_field: 'Escape', commit_field: 'Return' }
  function report(j) {
    const r = {
      styleId: j.id,
      finished: j.step.done,
      verified: j.step.done,
      verifiedNodes: j.verified,
      atomic: false,
    }
    if (j.step.done) job = undefined
    else r.next = j.step.value
    return r
  }
  tool(
    'update_styles',
    'Pass fileId and updates [{nodeIds,styles}] for a checked plan. Use color for text, backgroundColor for a single solid fill (hex, rgb, rgba or transparent, alpha rounds to whole percent), opacity for the layer and mixBlendMode for native blending. Text accepts a single fontFamily, fontWeight (100–900) and fontStyle. Weight defaults to 400 when setting style alone, style to normal when setting weight alone. Review next and use continue_styles for each input. No input on planning. Or use revision, file, page, property, expected and value for one selected field.',
    { ...legacy.partial().shape, ...batch.partial().shape },
    async (a) => {
      job = undefined
      if (a.updates === undefined) {
        ensure(
          a.fileId === undefined && !a.inspectionId,
          'Pass updates with fileId or use the selected field format',
        )
        const single = legacy.parse(a)
        return act(single, (window, p) => {
          refs.requireNode(p, single.nodeId)
          const target = p.fields[single.property]
          ensure(
            target && target.value === single.expected,
            'Property unavailable or value changed',
          )
          return sky.set_value({
            window,
            element_index: target.index,
            value: validate(single.property, single.value),
          })
        })
      }
      ensure(
        !Object.keys(legacy.shape).some((k) => a[k] !== undefined),
        'Do not mix batch and selected field arguments',
      )
      const { fileId, updates, inspectionId } = batch.parse(a)
      const p = await read()
      ensure(fileId === p.file && p.page, 'Open the requested file and page')
      ready(p)
      const samples = inspectionId
        ? history.targets(
            inspectionId,
            p,
            updates.flatMap((u) => u.nodeIds),
            refs,
          )
        : search.samples(p)
      const targets = compileStyleBatch(updates, samples, validate)
      for (const t of targets) refs.resolve(p, t)
      const verified = []
      const current = inspectionId ? undefined : refs.current(p)?.nodeId
      if (targets[0].nodeId === current) checkTarget(p, targets[0], refs)
      const iterator = execute(targets, current, refs, verified)
      const j = (job = {
        id: randomUUID(),
        observations: new Map(),
        iterator,
        verified,
        targets,
        firstStage: targets[0].nodeId === current && targets[0].fields.some((f) => !f.unchanged),
        revision: p.revision,
        file: p.file,
        page: p.page,
        step: iterator.next(),
      })
      // A no-op on the initially confirmed target skips the re-selection
      // branch. Keep its live inspector values across subsequent targets.
      if (verified.length && !j.step.done) {
        const pos = Number(current.split('.')[2])
        j.observations.set(pos, { id: current, ...inspectedRow(p, pos) })
      }
      return {
        ...p,
        ...report(j),
        plan: targets.map(({ nodeId, name, fields, font }) => ({ nodeId, name, fields, font })),
      }
    },
  )
  tool(
    'continue_styles',
    'Perform one reviewed input. For reviewRows supply familyRow {position,name} from the latest screenshot, starting at 1. For reviewFont supply observedFont {family,style} from the inspector screenshot. Never guess hidden values. A stopped batch retains prior edits.',
    {
      ...guard,
      styleId: z.string().uuid(),
      operation: z.enum([
        'select_node',
        'begin_rename',
        'cancel_field',
        'stage',
        'commit_field',
        ...blendOps,
        ...pickerOps,
      ]),
      observedFont: fontReview.optional(),
      familyRow: fontRow.optional(),
    },
    async (a) => {
      const j = job
      job = undefined
      ensure(
        j &&
          j.id === a.styleId &&
          j.revision === a.revision &&
          j.page === a.page &&
          j.file === a.file &&
          j.step.value.op === a.operation,
        'Review the latest style step and page',
      )
      const step = j.step.value,
        t = j.targets[j.verified.length]
      let before, candidate
      const result = await act(
        a,
        (window, p, state) => {
          before = p
          const view = { ...p, screenshot: !!state.screenshots?.[0]?.id }
          checkFontReview(step, a, view)
          ensure(!a.familyRow || step.reviewRows, 'Unexpected font row')
          if (pickerOps.includes(step.op)) {
            return sendFontInput({
              step,
              t,
              a,
              sky,
              window,
              p: view,
              checkTarget: (p, item) => checkTarget(p, item, refs),
            })
          }
          if (step.op === 'select_node') {
            ready(p)
            candidate = refs.resolve(p, t)
            return sky.click({ window, element_index: candidate.index })
          }
          if (blendOps.includes(step.op)) {
            checkTarget(p, t, refs, step.op === 'choose_blend')
            if (j.firstStage) refs.requireNode(p, t.nodeId)
            j.firstStage = false
            return blendInput(sky, window, p, step)
          }
          if (step.op === 'stage' || step.op === 'commit_field') {
            checkTarget(p, t, refs)
            if (step.op === 'stage') {
              if (j.firstStage) refs.requireNode(p, t.nodeId)
              j.firstStage = false
              const target = p.fields[step.property]
              ensure(
                same(step.property, target.value, step.expected),
                'Value changed before staging',
              )
              return sky.set_value({ window, element_index: target.index, value: step.desired })
            }
          }
          if (step.op === 'begin_rename') ready(p)
          if (step.op === 'cancel_field') ensure(p.fields.name, 'Missing name editor')
          return sky.press_key({ window, key: keys[step.op] })
        },
        step.op === 'search_font_family' || !!step.captureFont,
      )
      try {
        const after = result.after
        ensure(after.file === a.file && after.page === a.page, 'File or page changed')
        const check = refs.observe(step.op, { ...a, nodeId: t.nodeId }, before, after, candidate)
        j.step = j.iterator.next({ after, check })
        if (check?.matched && j.verified.at(-1)?.nodeId === t.nodeId) {
          const pos = Number(t.nodeId.split('.')[2])
          j.observations.set(pos, {
            id: t.nodeId,
            ...inspectedRow(after, pos),
            reviewedFont: t.font,
          })
          if (j.step.done)
            for (const [i, sample] of j.observations)
              search.rememberChecked(after, i, sample, i === pos)
        }
        j.revision = after.revision
        job = j
        return { ...result, ...report(j), nodeCheck: j.step.done ? check : undefined }
      } catch (error) {
        refs.clear()
        return {
          ...result,
          stopped: true,
          finished: false,
          atomic: false,
          reason: error.message,
          verifiedNodes: j.verified,
          inspectTarget: step.nodeId,
        }
      }
    },
  )
}
