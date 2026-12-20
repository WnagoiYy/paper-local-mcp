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
export function stylePlan(s, ref, input, previewTargets) {
  const props = s.data.props
  const fields = completePaint(toFields(input, !!props.fontSize), props.fillOpacity)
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
  check(
    new Set(changes.map((c) => s.fields[c.property].key)).size === changes.length,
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
      const field = stage.fields[property]
      check(
        field?.writable && field.key === s.fields[property].key && field.value === change.before,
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
        after.identity === s.identity && after.fields[property]?.key === field.key,
        'Inspector changed',
      )
      const observed = after.data.props[property]
      check(
        typeof observed === 'string' &&
          matches(property, observed) &&
          same(property, observed, desired),
        'Value not confirmed',
      )
      const expected = stage.rows.map((r) => (r.key === field.key ? { ...r, value: observed } : r))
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
      ...(plan.property && { observed: stage.data.props[plan.property] }),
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
