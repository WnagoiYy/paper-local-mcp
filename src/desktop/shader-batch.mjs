import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { idSchema } from '../design/node-id.mjs'
import { planShader, shaderRunner, expected } from '../design/shader.mjs'
import { inspectedRow } from './desktop-search.mjs'

// Host structuredClone can produce arrays and objects from another JS realm.
// Compare only the actual data in these validated, acyclic parameter records.
export function equal(a, b) {
  if (a === b) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  if (Array.isArray(a) && a.length !== b.length) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  )
}

const update = z
  .object({
    nodeIds: z.array(idSchema).min(1).max(100),
    props: z.record(z.union([z.number().finite(), z.array(z.string()).max(10)])),
    resetProps: z.array(z.string()).max(0).optional(),
  })
  .strict()
export const shaderUpdates = z.array(update).min(1).max(100)
const check = (v, why) => {
  if (!v) throw Error(why)
}

// Apply earlier proposed changes to the next request's baseline. Never mutate
// an inspected value or carry UI handles in an exported plan.
export function shaderPlan(updates, samples) {
  const values = new Map(),
    targets = []
  for (const [index, u] of shaderUpdates.parse(updates).entries()) {
    check(Object.keys(u.props).length, 'Specify one or more shader properties')
    check(new Set(u.nodeIds).size === u.nodeIds.length, 'Duplicate node in one shader update')
    for (const nodeId of u.nodeIds) {
      check(targets.length < 100, 'Limit a batch to 100 shader targets')
      const s = samples.find((r) => r.id === nodeId)
      check(
        s?.kind === 'shader' && s.shader?.type === 'StaticMeshGradient' && !s.instance,
        'Inspect each Static Mesh Gradient first',
      )
      const before = values.get(nodeId) ?? s.shader.props
      const ops = planShader({ ...s.shader, props: before }, u.props)
      const after = ops.reduce(expected, before)
      values.set(nodeId, after)
      targets.push({ nodeId, updateIndex: index, name: s.row.name, before, after, ops })
    }
  }
  return targets
}
const ready = (p) => {
  check(
    p.file &&
      p.page &&
      p.layers.length &&
      !p.comments &&
      !p.fields.name &&
      !p.fields.pageName &&
      !p.components.menuOpen &&
      p.node?.textInEditor == null &&
      !p.resourceTitle?.editing &&
      !p.node?.shader?.editing?.length,
    'Check the page, close menus and finish active edits',
  )
}
function progress(j) {
  const t = j.targets[j.results.length]
  return {
    atomic: false,
    verified: !t,
    finished: !t,
    results: [...j.results],
    ...(t && {
      next: {
        nodeId: t.nodeId,
        updateIndex: t.updateIndex,
        operation: j.op,
        readback: j.readback,
        ...(['stage', 'commit'].includes(j.op) && { change: t.ops[j.committed.length] }),
      },
      continueWith: {
        shaderId: j.id,
        operation: j.op,
        revision: j.revision,
        file: j.file,
        page: j.page,
      },
    }),
  }
}
export function registerShader(context) {
  const { tool, guard, refs, act, sky, search, history, read } = context
  const legacy = z
    .object({
      ...guard,
      fileId: z.string().optional(),
      updates: z.array(update.extend({ nodeIds: z.array(idSchema).length(1) })).length(1),
    })
    .strict()
  const batch = z
    .object({
      fileId: z.string().min(1),
      inspectionId: z.string().uuid().optional(),
      updates: shaderUpdates,
    })
    .strict()
  const single = shaderRunner(context)
  let job
  tool(
    'update_props',
    'Use fileId and updates to plan ordered Static Mesh Gradient changes for checked nodes. Numeric values use shader units, e.g. 0.55 means 55%. Keep the colors array length and change only opaque colors. Continue via continue_shader_batch. No resets or ordinary component props. Legacy file/page/revision stages one field immediately.',
    { ...legacy.partial().shape, ...batch.shape, fileId: z.string().optional() },
    async (a) => {
      job = undefined
      if (a.revision != null || a.page != null || a.file != null)
        return single(legacy.parse(a), true)
      const { fileId, updates, inspectionId } = batch.parse(a)
      const p = await read()
      ready(p)
      check(fileId === p.file, 'Open the requested file')
      const ids = updates.flatMap((u) => u.nodeIds)
      check(ids.length <= 100, 'Limit a batch to 100 shader targets')
      const samples = inspectionId ? history.targets(inspectionId, p, ids, refs) : search.samples(p)
      const targets = shaderPlan(updates, samples)
      for (const t of targets) refs.resolve(p, t)
      job = {
        file: fileId,
        page: p.page,
        revision: p.revision,
        id: randomUUID(),
        targets,
        updates,
        observations: new Map(),
        results: [],
        readback: false,
        op: 'select_node',
        committed: [],
        run: shaderRunner(context),
      }
      return { ...p, plan: targets, prepared: true, applied: false, ...progress(job) }
    },
  )
  tool(
    'continue_props',
    'Legacy one-node shader input. Check the inspector before each field.',
    { ...guard, phase: z.enum(['commit', 'stage']) },
    (a) => single(a, false),
  )
  tool(
    'continue_shader_batch',
    'Apply one reviewed action from continueWith. A post-edit selection and name check verify every edited node. Inspect results before continuing. Interrupted writes are not rolled back.',
    {
      ...guard,
      shaderId: z.string().uuid(),
      operation: z.enum(['select_node', 'begin_rename', 'cancel_field', 'stage', 'commit']),
    },
    async (a) => {
      const j = job
      check(
        j &&
          a.shaderId === j.id &&
          a.page === j.page &&
          a.file === j.file &&
          a.revision === j.revision &&
          a.operation === j.op,
        'Review the latest shader batch step',
      )
      job = undefined
      const t = j.targets[j.results.length],
        op = j.op,
        edit = op === 'stage' || op === 'commit'
      let before, candidate, r
      if (edit) {
        const patch = j.updates[t.updateIndex].props
        r = await j.run(
          { ...a, phase: op, updates: [{ nodeIds: [t.nodeId], props: patch }] },
          op === 'stage' && !j.committed.length,
        )
      } else {
        r = await act(a, (window, p) => {
          before = p
          if (op === 'select_node') {
            ready(p)
            candidate = refs.resolve(p, t)
            return sky.click({ window, element_index: candidate.index })
          }
          if (op === 'begin_rename') {
            ready(p)
            check(p.node?.shader?.type === 'StaticMeshGradient', 'Unexpected layer type')
            return sky.press_key({ window, key: 'Control_L+r' })
          }
          check(
            p.fields.name?.value === t.name &&
              p.editingLayerOffset === Number(t.nodeId.split('.')[2]),
            'Wrong layer editor',
          )
          return sky.press_key({ window, key: 'Escape' })
        })
      }
      const p = r.after
      try {
        check(p.file === j.file && p.page === j.page, 'Page changed')
        let proof
        if (edit) {
          refs.clear()
          j.committed = r.committed
          check(!r.warning && (r.verified || r.next), r.warning ?? 'Unexpected shader input')
          check(
            equal(j.committed, t.ops.slice(0, j.committed.length)),
            'Different shader changes were staged',
          )
          if (r.verified) {
            check(
              equal(j.committed, t.ops) && equal(p.node?.shader?.props, t.after),
              'Shader commit mismatch',
            )
            j.readback = true
            j.op = 'select_node'
          } else j.op = r.next.phase
        } else {
          proof = refs.observe(op, { ...a, nodeId: t.nodeId }, before, p, candidate)
          if (op !== 'cancel_field') {
            check(
              proof?.next === (op === 'select_node' ? 'begin_rename' : 'cancel_field'),
              'Cannot confirm shader row',
            )
            j.op = proof.next
          } else {
            ready(p)
            check(
              proof?.matched &&
                p.node?.shader?.type === 'StaticMeshGradient' &&
                equal(p.node.shader.props, j.readback ? t.after : t.before),
              'Shader identity or inspected values changed',
            )
            if (!j.readback && t.ops.length) j.op = 'stage'
            else {
              const pos = Number(t.nodeId.split('.')[2])
              j.observations.set(pos, { id: t.nodeId, ...inspectedRow(p, pos) })
              j.results.push({
                nodeId: t.nodeId,
                updateIndex: t.updateIndex,
                committed: j.committed,
                unchanged: !t.ops.length,
              })
              j.committed = []
              j.readback = false
              j.op = 'select_node'
            }
          }
        }
        j.revision = p.revision
        const status = progress(j)
        if (!status.finished) job = j
        else
          for (const [pos, s] of j.observations)
            search.rememberChecked(p, pos, s, s.id === t.nodeId)
        return { inputSent: r.inputSent, after: p, ...status, nodeCheck: proof }
      } catch (error) {
        refs.clear()
        return {
          inputSent: r.inputSent,
          after: p,
          stopped: true,
          finished: false,
          verified: false,
          atomic: false,
          reason: error.message,
          results: j.results,
          inspectTarget: t.nodeId,
          committed: j.committed,
          mayHaveApplied: edit || j.readback || j.committed.length > 0,
        }
      }
    },
  )
}
