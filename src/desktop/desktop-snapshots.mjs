import { z } from 'zod'
import { inspectionHistory } from './inspection.mjs'
import { batchResult } from './desktop-batch.mjs'
import { idSchema } from '../design/node-id.mjs'
import { searchShape } from '../design/node-search.mjs'
import { validatedValue } from '../../desktop.mjs'
import { compileStyleBatch } from './batch-styles.mjs'
import { parseTextStyle } from './batch-text.mjs'
import { parseBody, textPlan } from '../design/text-update.mjs'
import { inspectedShader } from '../design/shader.mjs'
import { previewLayers } from './layer-ops.mjs'
import { insertionPreview } from './inspection-insert.mjs'
import { resetPlan, resetIds } from './instance-resets.mjs'
import { shaderPlan, shaderUpdates } from './shader-batch.mjs'

export const paperFile = /^[0-9A-HJKMNP-TV-Z]{26}$/
const stamp = z.number().int().positive().safe()
const plain = z.string().min(1).max(512)
const id = z.string().uuid()
const props = z.object(
  Object.fromEntries(
    'x y width height opacity fill fillOpacity mixBlendMode fontSize lineHeight tracking gap paddingX paddingY borderRadius'
      .split(' ')
      .map((k) => [k, z.string().max(128).optional()]),
  ),
)
const run = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  text: z.string(),
  observedAt: stamp,
  style: z.object(
    Object.fromEntries(
      ['color', 'fontSize', 'lineHeight', 'letterSpacing', 'textDecoration'].map((k) => [
        k,
        z.string().max(128).optional(),
      ]),
    ),
  ),
})
const packet = z
  .object({
    version: z.literal(1),
    inspectionId: id,
    fileId: plain,
    pageId: plain,
    finishedAt: stamp,
    rows: z
      .array(
        z
          .object({
            id: idSchema,
            parentId: idSchema.optional(),
            expandedEnd: z.literal(true).optional(),
            name: z.string().max(4096),
            at: stamp,
            props,
            kind: z.enum(['unknown', 'text', 'shader']),
            shader: inspectedShader.optional(),
            text: z.string().optional(),
            textRuns: z.array(run).max(512).optional(),
            lineSelectionVerified: z.boolean().optional(),
            underline: z.boolean().optional(),
            instance: plain.optional(),
            hasOverrides: z.boolean().optional(),
            componentId: plain.optional(),
            imageFill: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict()
const target = { fileId: plain, pageId: plain.optional(), inspectionId: id.optional() }
const markup = {
  nodeId: idSchema,
  styles: z.enum(['inline', 'tailwind']).optional(),
  expandInstances: z.boolean().optional(),
}
export const reads = new Map(
  Object.entries({
    get_basic_info: {},
    get_node_info: { nodeIds: z.array(idSchema).min(1).max(100) },
    get_children: { nodeIds: z.array(idSchema).min(1).max(50) },
    get_computed_styles: { nodeIds: z.array(idSchema).min(1).max(100) },
    get_tree_summary: {
      nodeIds: z.array(idSchema).min(1).max(20),
      depth: z.number().int().min(0).max(10).optional(),
    },
    get_jsx: { ...markup, includeRootPositioning: z.boolean().optional() },
    export_jsx: { ...markup, componentName: plain.optional() },
    find_nodes: {
      ...searchShape,
      name: plain.optional(),
      componentId: plain.optional(),
      nodeId: idSchema.optional(),
    },
  }).map(([name, shape]) => [name, z.object({ ...target, ...shape }).strict()]),
)

export function rebuild(input) {
  if (JSON.stringify(input).length > 1_000_000) throw Error('Inspect a smaller branch')
  const { fileId: file, pageId: page, inspectionId, finishedAt, rows } = packet.parse(input)
  const samples = [],
    links = [],
    path = []
  const [, , start, signature] = rows[0].id.split('.')
  for (const [i, s] of rows.entries()) {
    const [, , pos, hash] = s.id.split('.')
    if (
      hash !== signature ||
      Number(pos) !== Number(start) + i ||
      s.at > finishedAt ||
      (!i && s.parentId) ||
      (s.kind === 'text') !== (s.text != null)
    )
      throw Error('Inconsistent inspection rows')
    if ((s.kind === 'shader') !== !!s.shader) throw Error('Missing or unexpected shader parameters')
    const row = { index: i, name: s.name, type: s.kind === 'text' ? 'text' : 'unknown' }
    if (i) {
      while (path.length && path.at(-1).id !== s.parentId) path.pop()
      const parent = path.at(-1)
      if (!parent || parent.kind !== 'unknown') throw Error('Missing or inconsistent parent')
      links.push({ parent: parent.row, child: row })
    }
    let cursor = 0
    for (const r of s.textRuns ?? []) {
      if (
        s.text == null ||
        r.start < cursor ||
        r.end <= r.start ||
        r.end > s.text.length ||
        s.text.slice(r.start, r.end) !== r.text
      )
        throw Error('Invalid text run')
      cursor = r.end
    }
    const sample = {
      ...s,
      row,
      libraryEntry: s.componentId ? { componentId: s.componentId } : undefined,
    }
    samples.push(sample)
    path.push(sample)
  }
  const state = { file, page },
    args = { nodeIds: samples.map((s) => s.id) }
  const { nodes } = batchResult('get_node_info', state, args, samples, links)
  const { styles } = batchResult('get_computed_styles', state, args, samples, links)
  const snapshot = {
    nodes,
    styles,
    finishedAt,
    scope:
      'Imported visible branch only. Hidden children, image bytes and original component source are unavailable.',
  }
  const history = inspectionHistory()
  history.save(inspectionId, state, { samples, links, report: { snapshot } })
  const summary = {
    fileId: file,
    pageId: page,
    inspectionId,
    finishedAt,
    rootNodeId: nodes[0].id,
    nodeCount: nodes.length,
    historical: true,
    complete: false,
    source: 'Imported Paper Desktop inspection',
    scope: snapshot.scope,
  }
  return { summary, history, samples }
}

const layerEdits = new Set(['rename_nodes', 'duplicate_nodes', 'move_nodes', 'delete_nodes'])
const writes = new Set(['write_jsx', 'write_html'])
const edits = new Set([
  ...writes,
  'update_styles',
  'set_text_content',
  'reset_overrides',
  'update_props',
  ...layerEdits,
])
function prepare(method, args, active) {
  const { fileId, inspectionId, prepareOnly, ...payload } = args
  z.object({
    fileId: plain,
    inspectionId: id,
    prepareOnly: z.literal(true),
  }).parse(args)
  if (!active || active.summary.fileId !== fileId || active.summary.inspectionId !== inspectionId)
    throw Error('No matching desktop snapshot')
  const updates =
    layerEdits.has(method) || writes.has(method) || method === 'reset_overrides'
      ? undefined
      : z
          .object({ updates: z.array(z.unknown()).min(1).max(100) })
          .strict()
          .parse(payload).updates
  let plan
  if (writes.has(method)) plan = insertionPreview(method, payload, active.samples, validatedValue)
  else if (method === 'reset_overrides') {
    plan = resetPlan(
      z.object({ nodeIds: resetIds }).strict().parse(payload).nodeIds,
      active.samples,
    )
  } else if (method === 'update_props') {
    plan = shaderPlan(updates, active.samples)
  } else if (layerEdits.has(method)) {
    plan = previewLayers(method, payload, active.samples)
  } else if (method === 'update_styles') {
    plan = compileStyleBatch(updates, active.samples, validatedValue).map(
      ({ nodeId, name, fields, font }) => ({ nodeId, name, fields, font }),
    )
  } else {
    const seen = new Set()
    plan = updates.map((update) => {
      const { nodeId, html } = z
        .object({ nodeId: idSchema, html: z.string().min(1).max(4096) })
        .strict()
        .parse(update)
      const sample = active.samples.find((s) => s.id === nodeId)
      if (!sample || sample.kind !== 'text' || seen.has(nodeId))
        throw Error('Use distinct inspected text nodes')
      seen.add(nodeId)
      const body = parseBody(html, (css) => parseTextStyle(css, validatedValue))
      const steps = textPlan(sample.text, body.text, true)
      const native = steps.some((step) => step.op === 'input_unicode')
      if (native && sample.textRuns?.length > 1)
        throw Error('Unicode replacement requires a single original text run')
      return {
        nodeId,
        name: sample.row.name,
        before: sample.text,
        ...body,
        ...(native && { requiresWindowsText: true }),
      }
    })
  }
  return {
    prepared: true,
    applied: false,
    historical: true,
    finishedAt: active.summary.finishedAt,
    plan,
    ...((method === 'delete_nodes' ||
      (writes.has(method) && plan.requiresConfirmation) ||
      (method === 'reset_overrides' && plan.some((t) => t.hasOverrides))) && {
      requiresConfirmation: true,
    }),
    desktopCall: { name: method, arguments: { fileId, inspectionId, ...payload } },
    next:
      plan.requiresWindowsText ||
      (method === 'set_text_content' && plan.some((t) => t.requiresWindowsText))
        ? 'Preview only. Requires an opt-in Windows text adapter in the original desktop session and a single fully selected text run. No edit has been made.'
        : 'Review the proposed changes. Start this batch in the original desktop session and review each step. No edit has been made.',
  }
}

export function desktopSnapshots(server) {
  let active
  const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })
  server.registerTool(
    'update_props',
    {
      description:
        'Preview ordered Static Mesh Gradient updates from an imported inspection. No desktop input.',
      inputSchema: {
        fileId: plain,
        inspectionId: id,
        updates: shaderUpdates,
        prepareOnly: z.literal(true),
      },
    },
    async (args) => text(prepare('update_props', args, active)),
  )
  server.registerTool(
    'reset_overrides',
    {
      description:
        'Preview whole-instance resets only. No desktop inputs. Clearing overrides can discard nested edits.',
      inputSchema: {
        fileId: plain,
        inspectionId: id,
        nodeIds: resetIds,
        prepareOnly: z.literal(true),
      },
    },
    async (args) => text(prepare('reset_overrides', args, active)),
  )
  server.registerTool(
    'desktop_import',
    {
      description:
        'Load one read-only inspectionPacket from the desktop host into this session. Replaces the previous snapshot. No network, live connection or draft writes.',
      inputSchema: { packet: z.record(z.unknown()) },
    },
    async ({ packet }) => {
      active = rebuild(packet)
      return text(active.summary)
    },
  )
  server.registerTool(
    'desktop_forget',
    {
      description: 'Release an imported desktop snapshot from this session.',
      inputSchema: { inspectionId: id },
    },
    async ({ inspectionId }) => {
      if (active?.summary.inspectionId !== inspectionId) throw Error('No matching desktop snapshot')
      active = undefined
      return text({ forgotten: true })
    },
  )
  return {
    status: () => active?.summary ?? null,
    describe(tool) {
      if (edits.has(tool.name))
        return {
          ...tool,
          description:
            tool.description +
            ' With an imported desktop inspection, pass fileId, inspectionId and prepareOnly=true for a preview and desktop call. Does not apply desktop changes.',
          inputSchema: {
            ...tool.inputSchema,
            properties: {
              ...tool.inputSchema.properties,
              inspectionId: { type: 'string', format: 'uuid' },
              prepareOnly: { type: 'boolean', enum: [true] },
            },
          },
        }
      if (!reads.has(tool.name)) return tool
      const properties = {
        ...tool.inputSchema.properties,
        inspectionId: { type: 'string', format: 'uuid' },
        pageId: { type: 'string' },
      }
      if (['export_jsx', 'get_jsx'].includes(tool.name))
        properties.styles = {
          type: 'string',
          enum: ['inline', 'tailwind'],
          description: 'Tailwind only for desktop inspections.',
        }
      if (tool.name === 'export_jsx')
        properties.componentName = { type: 'string', description: 'Desktop inspection only.' }
      if (tool.name === 'find_nodes')
        properties.name = { type: 'string', description: 'Exact name, desktop inspection only.' }
      return {
        ...tool,
        inputSchema: { ...tool.inputSchema, properties },
        description:
          tool.description +
          ' Or read desktop_import data by fileId and inspectionId. Historical, partial, read-only.',
      }
    },
    route(method, args) {
      const info = active?.summary
      const byFile = paperFile.test(args.fileId) && args.fileId === info?.fileId
      if (Object.hasOwn(args, 'prepareOnly')) {
        if (!edits.has(method)) throw Error('Unsupported desktop preparation')
        return text(prepare(method, args, active))
      }
      if (!byFile && !Object.hasOwn(args, 'inspectionId')) return
      if (!reads.has(method))
        throw Error('Desktop snapshots are read-only. Use the reviewed desktop session for edits.')
      const a = reads.get(method).parse(args)
      if (
        !info ||
        a.fileId !== info.fileId ||
        (a.pageId != null && a.pageId !== info.pageId) ||
        (a.inspectionId != null && a.inspectionId !== info.inspectionId)
      )
        throw Error('No matching desktop snapshot')
      if (method === 'get_basic_info') return text(info)
      const result = active.history.query(method, { ...a, inspectionId: info.inspectionId })
      return text({ ...result, source: info.source })
    },
  }
}
