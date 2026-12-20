import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { idSchema, nodeReferences } from '../design/node-id.mjs'
import { inspectRows } from './inspection.mjs'
import { describeReplacement } from './replace-children.mjs'
import { insertTarget, buildChildren } from './child-insert.mjs'
import { compileChildren } from './insert.mjs'

export function insertionPreview(method, payload, samples, validate) {
  const format = method === 'write_jsx' ? 'jsx' : 'html'
  const { targetNodeId, mode } = z
    .object({
      targetNodeId: idSchema,
      mode: z.enum(['insert-children', 'replace']),
      [format]: z.string().max(16384),
    })
    .strict()
    .parse(payload)
  const plan = compileChildren(payload[format], format, validate, true)
  const byId = new Map(samples.map((s) => [s.id, s]))
  const original = byId.get(targetNodeId)
  if (!original) throw Error('Target outside this inspection')
  const links = samples
    .filter((s) => s.parentId)
    .map((s) => ({ child: s.row, parent: byId.get(s.parentId).row }))
  const replacement =
    mode === 'replace'
      ? describeReplacement(
          samples.map((s) => s.row),
          targetNodeId,
          samples,
          links,
        )
      : undefined
  const parent = byId.get(replacement?.parentId ?? targetNodeId)
  if (parent.kind !== 'unknown' || parent.instance || parent.imageFill || parent.shader)
    throw Error('Use an inspected regular frame')
  if (plan.roots && parent.props.gap == null) throw Error('Multiple roots require a Flex frame')
  return {
    mode,
    targetNodeId,
    targetName: original.row.name,
    parentNodeId: parent.id,
    parentName: parent.row.name,
    plannedNodes: plan.count,
    rootCount: plan.roots?.length ?? 1,
    replacement,
    atomic: false,
    requiresPlacement: true,
    ...(plan.requiresWindowsText && {
      requiresWindowsText: true,
      temporaryText: plan.temporaryText,
    }),
    requiresConfirmation: !!replacement,
  }
}

// A portable preview supplies no editor handles. The desktop requires its
// original inspection and repeats the checks before the first edit.
export function bindInsertion(p, a, format, history, refs, validate) {
  const packet = history.packet(a.inspectionId)
  if (a.fileId !== p.file || packet.fileId !== p.file || packet.pageId !== p.page)
    throw Error('Open the inspected file and page')
  const old = history.targets(
    a.inspectionId,
    p,
    packet.rows.map((r) => r.id),
    refs,
  )
  const samples = old.map((s, i) => ({ ...s, parentId: packet.rows[i].parentId }))
  const { inspectionId, fileId, ...payload } = a
  const preview = insertionPreview('write_' + format, payload, samples, validate)
  if (preview.replacement) {
    const byId = new Map(samples.map((s) => [s.id, s.row]))
    const edges = samples
      .filter((s) => s.parentId)
      .map((s) => ({ parent: byId.get(s.parentId), child: s.row }))
    describeReplacement(p.layers, a.targetNodeId, samples, edges)
  }
  const first = p.layers.indexOf(old[0].row)
  const range = {
    first,
    last: first + old.length - 1,
    source: old[0].expandedEnd ? 'expanded rows' : 'explicit rows',
  }
  return { preview, range, samples }
}
const comparable = (sample, parentId) => ({
  id: sample.id,
  parentId,
  kind: sample.kind,
  name: sample.row.name,
  props: sample.props,
  instance: sample.instance,
  hasOverrides: sample.hasOverrides,
  imageFill: !!sample.imageFill,
  shader: sample.shader?.props,
  text: sample.text,
  underline: sample.underline,
  textRuns: sample.textRuns?.map(({ observedAt, ...run }) => run),
})
export function* recheckInsertion(p, a, bound, plan, context) {
  const { search, hierarchy } = context
  const { samples, range, preview } = bound
  const checked = nodeReferences()
  const scan = inspectRows(
    p,
    range,
    {
      nodeId: samples[0].id,
      expandInstances: true,
      readTextStyles: samples.some((s) => s.textRuns?.length),
    },
    checked,
  )
  let cursor = scan.next()
  while (!cursor.done) {
    const { key, ...args } = cursor.value
    p = yield {
      op: 'recheck_' + args.op,
      key,
      args,
      label: 'Check the original inspection before writing',
    }
    cursor = scan.next(p)
  }
  const { entries, samples: fresh, report } = cursor.value
  const parent = new Map(report.snapshot.relations.map((r) => [r.childId, r.parentId]))
  if (
    fresh.length !== samples.length ||
    fresh.some(
      (s, i) =>
        !isDeepStrictEqual(
          comparable(s, parent.get(s.id)),
          comparable(samples[i], samples[i].parentId),
        ),
    )
  )
    throw Error('Inspected content, hierarchy or properties changed. No insertion was started.')
  search.clear()
  hierarchy.rememberCopies(p, entries)
  for (const [i, s] of fresh.entries()) search.rememberChecked(p, range.first + i, s)
  // Reuse only the still-selected, fully identified row from this pass.
  const target = insertTarget(p, { fileId: a.fileId, targetNodeId: preview.parentNodeId }, checked)
  if (preview.replacement) target.replace = preview.replacement
  return yield* buildChildren(plan, target, p, context)
}
