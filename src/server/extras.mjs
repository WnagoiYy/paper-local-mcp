import { glob, matchNode, searchShape } from '../design/node-search.mjs'
import { z } from 'zod'
import { PDFDocument } from 'pdf-lib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
const name = z
  .string()
  .regex(/^(?:--)?[a-zA-Z][a-zA-Z0-9_-]{0,80}$/)
  .transform((v) => (v.startsWith('--') ? v : '--' + v))
const type = z.enum([
  'breakpoint',
  'color',
  'container',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'opacity',
  'radius',
  'spacing',
])
const value = z.union([
  z.number().finite(),
  z
    .string()
    .min(1)
    .max(500)
    .refine((s) => !/[;{}<>\\]|url\s*\(|@import|\/\*/i.test(s)),
])
export function tokenCSS(tokens = []) {
  return tokens
    .map(
      (t) =>
        t.name +
        ':' +
        t.value +
        (typeof t.value === 'number' && !['opacity', 'fontWeight', 'lineHeight'].includes(t.type)
          ? 'px'
          : ''),
    )
    .join(';')
}
function save(bytes, ext) {
  const dir =
    process.env.PAPER_EXPORT_DIR || fileURLToPath(new URL('../../.local/exports/', import.meta.url))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, randomUUID() + '.' + ext)
  writeFileSync(path, bytes, { flag: 'wx' })
  return { path, bytes: bytes.length, format: ext }
}
export function extraTools({ register, preview, elements, summary }) {
  register(
    'get_tokens',
    {
      format: z.enum(['json', 'css']).default('json'),
      types: z.array(type).optional(),
      namePattern: z.string().max(120).default('*'),
    },
    'List local CSS variables.',
    (a, r) => {
      const tokens = (r.tokens || []).filter(
        (t) => (!a.types || a.types.includes(t.type)) && glob(a.namePattern, t.name),
      )
      return a.format === 'css' ? { css: ':root{' + tokenCSS(tokens) + '}' } : { tokens }
    },
  )
  register(
    'create_tokens',
    { tokens: z.array(z.object({ name, type, value, description: z.string().optional() })).min(1) },
    'Create named local CSS variables used by var(--name).',
    (a, r) => {
      r.tokens ??= []
      for (const t of a.tokens) {
        if (r.tokens.some((x) => x.name === t.name)) throw Error('Duplicate token ' + t.name)
        r.tokens.push(t)
      }
      return { tokens: r.tokens }
    },
    true,
  )
  register(
    'set_tokens',
    {
      tokens: z
        .array(
          z.object({
            name,
            newName: name.optional(),
            description: z.string().optional(),
            delete: z.boolean().optional(),
            value: value.optional(),
          }),
        )
        .min(1),
    },
    'Edit local CSS variables. Deleting a variable removes its definition.',
    (a, r) => {
      for (const patch of a.tokens) {
        const t = r.tokens?.find((x) => x.name === patch.name)
        if (!t) throw Error('Unknown token ' + patch.name)
        if (patch.delete) {
          r.tokens.splice(r.tokens.indexOf(t), 1)
          continue
        }
        if (patch.newName && patch.newName !== t.name) {
          if (r.tokens.some((x) => x.name === patch.newName)) throw Error('Duplicate token')
          const rename = (s) =>
            s.replace(/var\(\s*(--[\w-]+)(?=\s*[,\)])/g, (m, n) =>
              n === t.name ? 'var(' + patch.newName : m,
            )
          function walk(n) {
            if (n.attrs?.style) n.attrs.style = rename(n.attrs.style)
            elements(n).forEach(walk)
          }
          walk(r)
          for (const other of r.tokens)
            if (typeof other.value === 'string') other.value = rename(other.value)
          t.name = patch.newName
        }
        if (patch.value !== undefined) t.value = patch.value
        if (patch.description !== undefined) t.description = patch.description
      }
      return { tokens: r.tokens }
    },
    true,
  )
  register(
    'find_nodes',
    {
      nodeId: z.string().optional(),
      ...searchShape,
      componentId: z.string().optional(),
      pageId: z.string().optional(),
    },
    'Search drafts by namePattern, direct textValue and AND-combined style filters with * wildcards. Styles use offline Edge. nodeId narrows to a subtree.',
    async (a, r, get) => {
      if (a.componentId !== undefined || (a.pageId !== undefined && !a.nodeId))
        throw Error('Drafts do not expose component or page IDs')
      if (a.nodeId) get(a.nodeId)
      const nodes = [],
        counts = new Map()
      let total = 0
      for (const root of elements(r)) {
        const order = [],
          candidates = []
        function walk(n, parentId, inside, location) {
          const info = summary(n)
          const active = inside || n.id === a.nodeId
          const text = n.children.some((c) => typeof c === 'string') ? info.text : undefined
          const include =
            active && matchNode({ ...a, filters: [] }, { name: info.name, text }) !== undefined
          order.push(include ? n.id : null)
          if (include) candidates.push({ info, parentId, text, location })
          const path = [...location, info.name]
          for (const child of elements(n)) walk(child, n.id, active, path)
        }
        walk(root, null, !a.nodeId, [])
        if (!candidates.length) continue
        const values = a.filters?.length
          ? await preview({ tokens: r.tokens, measure: order, search: true }, root)
          : {}
        for (const { info, parentId, text, location } of candidates) {
          const matched = matchNode(a, { name: info.name, text, ...values[info.id] })
          if (!matched) continue
          total++
          counts.set(root.id, (counts.get(root.id) ?? 0) + 1)
          if (nodes.length < 300)
            nodes.push({ ...info, parentId, artboardId: root.id, location, matched })
        }
      }
      return {
        nodes,
        total,
        truncated: total > nodes.length,
        byArtboard: Object.fromEntries(counts),
      }
    },
  )
  const spec = z.object({
    format: z.enum(['png', 'jpg', 'pdf']),
    scale: z
      .string()
      .regex(/^(?:0\.5|1|2)x?$/)
      .default('1x'),
  })
  register(
    'export',
    { nodes: z.record(z.array(spec).min(1)), type: z.literal('image').optional() },
    'Export local PNG, JPG or PDF files. Filenames are generated under exports.',
    async (a, r, get) => {
      const tasks = Object.entries(a.nodes).flatMap(([id, formats]) =>
        formats.map((f) => ({ id, node: get(id), ...f })),
      )
      if (tasks.length < 1 || tasks.length > 12) throw Error('Choose 1–12 output files')
      const files = []
      for (const t of tasks) {
        const bytes = await preview(
          { tokens: r.tokens, output: t.format, scale: parseFloat(t.scale) },
          t.node,
        )
        files.push({ nodeId: t.id, ...save(bytes, t.format) })
      }
      return { files }
    },
  )
  register(
    'export_combined_pdf',
    { nodeIds: z.array(z.string()).min(1).max(20) },
    'Combine local frames in the given order, preserving frame sizes.',
    async (a, r, get) => {
      const pdf = await PDFDocument.create()
      for (const node of a.nodeIds.map(get)) {
        const input = await PDFDocument.load(
          await preview({ tokens: r.tokens, output: 'pdf', scale: 1 }, node),
        )
        const [page] = await pdf.copyPages(input, [0])
        pdf.addPage(page)
      }
      return save(await pdf.save(), 'pdf')
    },
  )
}
