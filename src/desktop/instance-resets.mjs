import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { idSchema } from '../design/node-id.mjs'
import { inspectedRow } from './desktop-search.mjs'

export const resetIds = z.array(idSchema).min(1).max(100)
const reason =
  'Reset instance removes all overrides on the instance and its descendants, including changed text, style and size.'
const ensure = (ok, message) => {
  if (!ok) throw Error(message)
}
export function resetPlan(ids, samples) {
  resetIds.parse(ids)
  ensure(new Set(ids).size === ids.length, 'Use distinct instance IDs')
  const anchors = new Set()
  return ids.map((nodeId) => {
    const sample = samples.find((s) => s.id === nodeId)
    ensure(
      sample?.instance && sample.kind === 'unknown' && typeof sample.hasOverrides === 'boolean',
      'Confirm the full instance row first. Child-only resets are unavailable.',
    )
    const anchor = nodeId.split('.')[1]
    ensure(!anchors.has(anchor), 'Shared instance addresses require separate checks')
    anchors.add(anchor)
    return {
      nodeId,
      name: sample.row.name,
      instanceOf: sample.instance,
      hasOverrides: sample.hasOverrides,
      ...(sample.hasOverrides && { warning: reason }),
    }
  })
}
function idle(p) {
  ensure(
    p.file &&
      p.page &&
      p.layers.length &&
      !p.components.menuOpen &&
      !p.fields.name &&
      !p.fields.pageName &&
      p.node?.textInEditor == null &&
      !p.node?.editorParts &&
      !p.comments &&
      !p.resourceTitle?.editing,
    'Open Design with layers visible and finish editing first',
  )
}
function targetMatches(p, t, afterReset = false) {
  ensure(
    p.components.instance?.name === t.instanceOf &&
      p.node?.kind === 'unknown' &&
      p.node.textInEditor == null &&
      !p.fields.pageName &&
      !p.fields.name,
    'Selection is not the inspected instance',
  )
  ensure(p.addressHint === t.nodeId.split('.')[1], 'Instance address changed')
  ensure(
    !!p.components.instance.reset === (afterReset ? false : t.hasOverrides),
    'Override state changed',
  )
  if (!afterReset) ensure(same(t.props, p.props), 'Instance properties changed')
  else ensure(p.props.x === t.props.x && p.props.y === t.props.y, 'Instance position changed')
}
function report(job) {
  const t = job.targets[job.results.length]
  const step = job.op
  return {
    resetId: job.id,
    atomic: false,
    finished: !t,
    verified: !t,
    results: [...job.results],
    ...(t && {
      next: {
        operation: step,
        nodeId: t.nodeId,
        name: t.name,
        instanceOf: t.instanceOf,
        ...(step === 'commit_reset' && { requiresConfirmation: true, warning: reason }),
      },
      continueWith: {
        file: job.file,
        page: job.page,
        revision: job.revision,
        resetId: job.id,
        operation: step,
      },
    }),
  }
}
export function registerResets(
  { tool, guard, plain, act, sky, read, refs, history, search },
  legacy,
  commit,
) {
  let current
  const batch = z
    .object({ fileId: plain, nodeIds: resetIds, inspectionId: z.string().uuid().optional() })
    .strict()
  const options = { ...legacy.partial().shape, ...batch.partial().shape }
  tool(
    'reset_overrides',
    'With fileId and nodeIds, plan scoped whole-instance resets from confirmed rows or inspectionId. Review each continue_overrides step. ' +
      reason +
      ' Individual child resets are not available. Legacy selected-menu arguments submit immediately.',
    options,
    async (a) => {
      current = undefined
      if (!a.nodeIds) return commit(legacy.parse(a))
      const { fileId, nodeIds, inspectionId } = batch.parse(a)
      const p = await read()
      idle(p)
      ensure(p.file === fileId, 'Open the requested file')
      const samples = inspectionId
        ? history.targets(inspectionId, p, nodeIds, refs)
        : search.samples(p)
      const plan = resetPlan(nodeIds, samples)
      const targets = plan.map((t) => {
        refs.resolve(p, t)
        return { ...t, props: samples.find((s) => s.id === t.nodeId).props }
      })
      current = {
        id: randomUUID(),
        file: p.file,
        page: p.page,
        revision: p.revision,
        targets,
        op: 'select_node',
        results: [],
        readbacks: [],
        afterReset: false,
      }
      return { ...p, prepared: true, applied: false, plan, ...report(current) }
    },
  )
  tool(
    'continue_overrides',
    'One reviewed step. The commit_reset operation requires explicit confirmation for that node via confirmNodeId and discardAllOverrides=true. ' +
      reason +
      ' After input, recheck the same instance. Stop on any mismatch.',
    {
      ...guard,
      resetId: z.string().uuid(),
      operation: z.enum([
        'select_node',
        'begin_rename',
        'cancel_field',
        'open_reset_menu',
        'commit_reset',
      ]),
      confirmNodeId: idSchema.optional(),
      discardAllOverrides: z.literal(true).optional(),
    },
    async (a) => {
      const j = current
      ensure(
        j &&
          a.resetId === j.id &&
          a.file === j.file &&
          a.page === j.page &&
          a.revision === j.revision &&
          j.op === a.operation,
        'Review the current reset step and page',
      )
      const t = j.targets[j.results.length],
        op = j.op
      if (op === 'commit_reset')
        ensure(
          a.confirmNodeId === t.nodeId && a.discardAllOverrides === true,
          'Confirm this exact instance and all descendant overrides',
        )
      else
        ensure(
          a.confirmNodeId === undefined && a.discardAllOverrides === undefined,
          'Confirmation is valid only for commit_reset',
        )
      current = undefined
      let before, candidate
      const result = await act(a, (window, p) => {
        before = p
        if (op === 'select_node') {
          idle(p)
          candidate = refs.resolve(p, t)
          return sky.click({ window, element_index: candidate.index })
        }
        if (op === 'begin_rename') {
          idle(p)
          ensure(
            p.components.instance?.name === t.instanceOf && p.node,
            'Select the inspected instance',
          )
          return sky.press_key({ window, key: 'Control_L+r' })
        }
        if (op === 'cancel_field') {
          ensure(
            p.fields.name?.value === t.name &&
              p.editingLayerOffset === Number(t.nodeId.split('.')[2]),
            'The name editor is on a different layer',
          )
          return sky.press_key({ window, key: 'Escape' })
        }
        targetMatches(p, t)
        if (op === 'open_reset_menu') {
          idle(p)
          refs.requireNode(p, t.nodeId)
          return sky.click({ window, element_index: p.components.instance.reset })
        }
        ensure(
          p.components.menuOpen &&
            p.components.instance.reset === j.button &&
            p.components.commands.resetInstance === j.command &&
            j.command,
          'Reset instance command changed',
        )
        return sky.click({ window, element_index: j.command })
      })
      const p = result.after
      try {
        ensure(p.file === j.file && p.page === j.page, 'File or page changed')
        const check = refs.observe(op, { ...a, nodeId: t.nodeId }, before, p, candidate)
        if (op === 'select_node' || op === 'begin_rename') {
          ensure(
            check?.next === (op === 'select_node' ? 'begin_rename' : 'cancel_field'),
            'Cannot verify the target layer row',
          )
          j.op = check.next
        } else if (op === 'cancel_field') {
          ensure(check?.matched, 'Instance identity mismatch')
          targetMatches(p, t, j.afterReset)
          if (t.hasOverrides && !j.afterReset) j.op = 'open_reset_menu'
          else {
            const pos = Number(t.nodeId.split('.')[2])
            j.readbacks.push([pos, { id: t.nodeId, ...inspectedRow(p, pos) }])
            j.results.push({
              nodeId: t.nodeId,
              instanceOf: t.instanceOf,
              ...(j.afterReset ? { override: 'cleared' } : { unchanged: true }),
            })
            j.afterReset = false
            j.op = 'select_node'
          }
        } else if (op === 'open_reset_menu') {
          targetMatches(p, t)
          j.button = before.components.instance.reset
          j.command = p.components.commands.resetInstance
          ensure(
            p.components.menuOpen && j.command && p.components.instance.reset === j.button,
            'Inspect the Reset instance menu',
          )
          j.op = 'commit_reset'
        } else {
          idle(p)
          targetMatches(p, t, true)
          refs.resolve(p, t)
          j.afterReset = true
          j.op = 'select_node'
        }
        j.revision = p.revision
        const status = report(j)
        if (!status.finished) current = j
        else
          for (const [pos, s] of j.readbacks) search.rememberChecked(p, pos, s, s.id === t.nodeId)
        return { ...result, ...status, nodeCheck: check }
      } catch (error) {
        refs.clear()
        return {
          ...result,
          atomic: false,
          finished: false,
          verified: false,
          stopped: true,
          reason: error.message,
          results: j.results,
          inspectTarget: t.nodeId,
          mayHaveApplied: j.afterReset || op === 'commit_reset',
        }
      }
    },
  )
}
