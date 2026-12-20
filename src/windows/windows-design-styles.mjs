import { isDeepStrictEqual } from 'node:util'
import { resizeEvidence, positionEvidence } from './canvas-resize.mjs'
import { z } from 'zod'
import { same, toFields } from '../desktop/batch-styles.mjs'
import { completePaint } from '../design/paint.mjs'
import { validatedValue } from '../../desktop.mjs'

const scalar = z.union([z.number().finite(), z.string().min(1).max(64)])
export const styles = z
  .object(
    Object.fromEntries(
      [
        'width',
        'height',
        'left',
        'top',
        'opacity',
        'backgroundColor',
        'color',
        'fontSize',
        'lineHeight',
        'borderRadius',
        'gap',
        'paddingBlock',
        'paddingInline',
        'padding',
      ].map((k) => [k, scalar.optional()]),
    ),
  )
  .extend({
    flexDirection: z.enum(['row', 'column']).optional(),
    overflow: z.enum(['hidden', 'visible']).optional(),
  })
  .strict()
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const matches = (property, raw) =>
  property === 'x' || property === 'y'
    ? /^-?\d+(?:\.\d+)?$/.test(raw)
    : property === 'fill'
      ? /^[a-f0-9]{6}$/i.test(raw)
      : /^\d+(\.\d+)?%?$/.test(raw) &&
        (!raw.endsWith('%') || ['opacity', 'fillOpacity'].includes(property))
const controlName = (property, desired) =>
  property === 'flexDirection' ? (desired === 'row' ? 'flexRow' : 'flexColumn') : property
function observedValue(s, property) {
  if (property === 'overflow')
    return s.data.props.clipContent === undefined
      ? undefined
      : s.data.props.clipContent
        ? 'hidden'
        : 'visible'
  return s.data.props[property]
}
function expectedRows(stage, property, field, observed) {
  return stage.rows.map((r) => {
    if (property === 'flexDirection') {
      if (r.key === stage.fields.flexRow.key) return { ...r, toggled: observed === 'row' }
      if (r.key === stage.fields.flexColumn.key) return { ...r, toggled: observed === 'column' }
    }
    if (r.key !== field.key) return r
    return property === 'overflow'
      ? { ...r, toggled: observed === 'hidden' }
      : { ...r, value: observed }
  })
}
export function stylePlan(s, ref, input, previewTargets) {
  const props = s.data.props
  const { flexDirection, overflow, ...ordinary } = input
  const fields = Object.keys(ordinary).length
    ? completePaint(toFields(ordinary, !!props.fontSize), props.fillOpacity)
    : []
  const changes = fields.map(({ property, value }) => {
    const field = s.fields[property]
    check(
      field &&
        (previewTargets
          ? previewTargets[property[0].toUpperCase() + property.slice(1)] === field.key
          : field.writable) &&
        matches(property, field.value),
      'Unavailable editable Design field: ' + property,
    )
    const desired = validatedValue(property, value)
    if (property === 'x' || property === 'y')
      check(/^-?\d{1,6}(?:\.\d{1,6})?$/.test(desired), 'Unsupported precision')
    else if (property !== 'fill')
      check(/^\d{1,4}(?:\.\d{1,6})?$/.test(desired), 'Unsupported precision')
    return {
      property,
      before: field.value,
      desired,
      unchanged: same(property, field.value, desired),
    }
  })
  for (const [property, desired] of Object.entries({ overflow, flexDirection })) {
    if (desired === undefined) continue
    const key = controlName(property, desired)
    const field = s.fields[key]
    const before = observedValue(s, property)
    check(
      field &&
        before !== undefined &&
        (previewTargets
          ? previewTargets[key[0].toUpperCase() + key.slice(1)] === field.key
          : field.writable),
      'Unavailable editable Design field: ' + property,
    )
    changes.push({ property, before, desired, unchanged: before === desired })
  }
  check(changes.length > 0, 'Provide at least one style')
  check(
    new Set(changes.map((c) => s.fields[controlName(c.property, c.desired)].key)).size ===
      changes.length,
    'Ambiguous inspector controls',
  )
  return {
    fileId: s.data.fileId,
    pageId: s.data.pageId,
    nodeId: ref.id,
    changes,
    ...(changes.length === 1 ? changes[0] : {}),
    atomic: false,
    persisted: false,
  }
}
export async function applyStyles({ s, ref, plan, send, inspect, now, refreshed }) {
  const completed = []
  const changes = plan.changes.filter((c) => !c.unchanged)
  let stage = s,
    inputSent = null,
    pending
  try {
    for (const change of changes) {
      const { property, desired } = change
      pending = property
      check(now() < ref.deadline, 'Review expired')
      const key = controlName(property, desired)
      const field = stage.fields[key]
      const toggle = property === 'overflow' || property === 'flexDirection'
      check(
        field?.writable &&
          field.key === s.fields[key].key &&
          observedValue(stage, property) === change.before,
        'Inspector changed',
      )
      const response = await send({
        op: 'set',
        field: property[0].toUpperCase() + property.slice(1),
        value: desired,
        stamp: stage.stamp,
        deadline: ref.deadline,
      })
      check(response.status === 'sent', 'No acknowledgement')
      inputSent = true
      const after = await inspect()
      check(
        after.identity === s.identity && after.fields[key]?.key === field.key,
        'Inspector changed',
      )
      const observed = observedValue(after, property)
      check(
        typeof observed === 'string' &&
          (toggle || matches(property, observed)) &&
          same(property, observed, desired),
        'Value not confirmed',
      )
      const expected = expectedRows(stage, property, field, observed)
      check(isDeepStrictEqual(expected, after.rows), 'Other controls changed')
      completed.push({
        ...change,
        observed,
        ...(['width', 'height'].includes(property) && {
          resizeEvidence: resizeEvidence(stage, after, property),
        }),
        ...(['x', 'y'].includes(property) && {
          positionEvidence: positionEvidence(stage, after, property),
        }),
      })
      stage = after
      pending = undefined
      if (completed.length < changes.length)
        check(stage.eligible && stage.focus === s.focus, 'Focus changed before the next field')
    }
    return {
      ...plan,
      completed,
      inputSent,
      verified: true,
      ...(stage.eligible && stage.focus === s.focus && { selection: refreshed(stage) }),
      ...(plan.property && { observed: observedValue(stage, plan.property) }),
    }
  } catch (e) {
    return {
      ...plan,
      completed,
      inputSent,
      verified: false,
      stopped: true,
      pending,
      warning: 'Check Paper before retrying. Earlier changes may remain.',
      reason: e.message,
    }
  }
}
