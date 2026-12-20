import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'
import { z } from 'zod'
import { idSchema } from '../design/node-id.mjs'
import { checkRaster, exportRaster } from './node-raster.mjs'

const ensure = (ok, why) => {
  if (!ok) throw Error(why)
}
const fileId = z.string().min(1).max(240)
const settings = z
  .object({
    format: z.enum(['png', 'jpg', 'pdf', 'avif', 'webp']),
    scale: z
      .string()
      .max(16)
      .regex(/^(?:\d+(?:\.\d+)?x|[1-9]\d*[whp])$/)
      .refine((s) => parseFloat(s) > 0),
  })
  .strict()
const imageRequest = z
  .object({
    fileId,
    pageId: fileId.optional(),
    type: z.literal('image').optional(),
    nodes: z.union([
      z.literal('nodes-with-exports-only'),
      z.record(idSchema, z.array(settings).min(1).max(8)),
    ]),
  })
  .strict()
const pdfRequest = z.object({ fileId, nodeIds: z.array(idSchema).min(1).max(12) }).strict()
const stableRows = (p) => JSON.stringify(p.layers.map((r) => [r.name, r.type]))
function idle(p) {
  ensure(
    p?.page &&
      !p.fields.name &&
      !p.fields.pageName &&
      !p.comments &&
      !p.resourceTitle?.editing &&
      !p.components.menuOpen &&
      !p.pageMenu &&
      !p.panels?.theme &&
      !p.node?.editorParts &&
      p.node?.textInEditor == null &&
      !p.exportSettings?.choices?.length,
    'Check the Design panel, file and page and close any editors or menus',
  )
}
function position(p) {
  const n = (v) => (/^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : undefined)
  const x = n(p.props.x),
    y = n(p.props.y)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined
}
const isRaster = (f) => ['PNG', 'JPG'].includes(f)
function checkPreset(p, target, combined, many) {
  idle(p)
  const e = p.exportSettings
  ensure(
    Number.isInteger(e?.button) && e.scale > 0 && e.scale <= 16,
    'Inspect a single existing export preset. No preset is added or changed automatically.',
  )
  if (combined) {
    ensure(
      isRaster(e.format) || e.format === 'PDF',
      'A combined PDF requires PNG, JPG or PDF presets',
    )
    ensure(
      !many || position(p),
      'Canvas position unavailable. Use individually verified export IDs for explicit ordering.',
    )
  }
  for (const s of target.settings ?? []) {
    const format = s.format.toUpperCase()
    const multiplier = s.scale.endsWith('x') ? parseFloat(s.scale) : undefined
    if (format === e.format && multiplier === e.scale) continue
    ensure(
      isRaster(e.format) && isRaster(format),
      'Choose a matching native preset for PDF, WebP or AVIF',
    )
    ensure(!multiplier || multiplier <= e.scale, 'Requested resolution exceeds the native preset')
  }
  return e
}
export function outputSize(meta, scale) {
  const { pixelWidth: w, pixelHeight: h } = meta
  const divisor = { x: meta.scale, w, h, p: Math.min(w, h) }[scale.at(-1)]
  const factor = parseFloat(scale) / divisor
  ensure(factor > 0 && factor <= 1, 'Requested resolution exceeds the exported image')
  return {
    width: Math.max(1, Math.round(w * factor)),
    height: Math.max(1, Math.round(h * factor)),
    scale: meta.scale * factor,
  }
}
async function variants(dir, source, item, requested, outputs) {
  if (!requested) {
    outputs.push(source)
    return
  }
  const sizes = requested.map((s) => (isRaster(source.format) ? outputSize(source, s.scale) : null))
  for (const [i, s] of requested.entries()) {
    const format = s.format.toUpperCase(),
      size = sizes[i]
    if (
      format === source.format &&
      (!size || (size.width === source.pixelWidth && size.height === source.pixelHeight))
    ) {
      outputs.push({ ...source, requestedScale: s.scale })
      continue
    }
    const bytes = exportRaster(item, format, size.width, size.height)
    const path = join(dir, 'Paper-' + randomUUID() + '.' + s.format)
    await writeFile(path, bytes, { flag: 'wx' })
    const actual = await readFile(path)
    const { width, height } = checkRaster(actual, format)
    ensure(
      actual.equals(bytes) && width === size.width && height === size.height,
      'Derived image could not be verified',
    )
    outputs.push({
      path,
      format,
      scale: size.scale,
      requestedScale: s.scale,
      bytes: bytes.length,
      pixelWidth: width,
      pixelHeight: height,
      nodeId: source.nodeId,
      fileId: source.fileId,
      pageId: source.pageId,
      sourceExportId: source.exportId,
      derived: true,
      ...(format === 'JPG' && { background: 'white' }),
    })
  }
}
export async function combinePages(dir, items, pageFromBytes) {
  const pdf = await PDFDocument.create(),
    pages = []
  for (const item of items) {
    ensure(
      item?.data,
      'Export absent or evicted. Use verified PDF, PNG or JPG exports from this session.',
    )
    pages.push(await pageFromBytes(item.data, item.meta.format, item.meta.scale, pdf))
  }
  const path = join(dir, 'Paper-' + randomUUID() + '.pdf')
  const data = await pdf.save()
  await writeFile(path, data, { flag: 'wx' })
  const bytes = await readFile(path),
    check = await PDFDocument.load(bytes)
  const verified =
    bytes.equals(Buffer.from(data)) &&
    check.getPageCount() === items.length &&
    check.getPages().every((page, i) => {
      const s = page.getSize()
      return (
        Math.abs(s.width - pages[i].width) < 0.01 && Math.abs(s.height - pages[i].height) < 0.01
      )
    })
  return { verified, path, pages }
}
function review(j) {
  const t = j.targets[j.index]
  return {
    finished: false,
    jobId: j.id,
    operation: j.op,
    target: { name: t.name, nodeId: t.nodeId, settings: t.settings },
    index: j.index,
    total: j.targets.length,
    outputs: j.outputs,
    skipped: j.skipped,
    continueWith: {
      jobId: j.id,
      operation: j.op,
      file: j.file,
      page: j.page,
      revision: j.revision,
    },
  }
}

export function registerNodeExports({
  tool,
  guard,
  act,
  sky,
  downloads,
  read,
  refs,
  reviewed,
  cache,
  exportNow,
  pageFromBytes,
  fileName,
  format,
}) {
  let job
  const legacy = z
    .object({ ...guard, format, scale: z.number().positive().max(16), name: fileName })
    .strict()
  const legacyPDF = z.object({ ids: z.array(z.string().uuid()).min(1).max(12) }).strict()
  async function begin(a, combined) {
    ensure(!job, 'Finish or cancel the pending export first')
    ensure(downloads && isAbsolute(downloads), 'Configure the desktop Downloads directory')
    const scan = !combined && a.nodes === 'nodes-with-exports-only'
    const ids = combined ? a.nodeIds : scan ? [] : Object.keys(a.nodes)
    ensure(
      scan || (ids.length && ids.length <= 12 && new Set(ids).size === ids.length),
      'Pass 1–12 distinct visible nodes',
    )
    const prev = reviewed()
    const single =
      ids.length === 1 &&
      prev &&
      Date.now() - prev.time <= 45000 &&
      refs.current(prev.parsed)?.nodeId === ids[0]
    const p = single ? { ...prev.parsed, revision: prev.revision } : await read()
    ensure(
      p.file === a.fileId && (!a.pageId || p.page === a.pageId),
      'Active fileId or pageId changed',
    )
    idle(p)
    const targets = scan
      ? p.layers.map((row, pos) => ({ name: row.name, pos }))
      : ids.map((nodeId) => {
          const row = refs.resolve(p, { nodeId })
          return {
            nodeId,
            name: fileName.parse(row.name),
            pos: p.layers.indexOf(row),
            settings: combined ? undefined : a.nodes[nodeId],
          }
        })
    ensure(
      targets.length && targets.length <= 100,
      'Review 1–100 visible rows before scanning presets',
    )
    ensure(new Set(targets.map((t) => t.pos)).size === targets.length, 'Repeated layer position')
    const j = {
      id: randomUUID(),
      combined,
      scan,
      file: p.file,
      page: p.page,
      revision: p.revision,
      layout: stableRows(p),
      index: 0,
      targets,
      op: single ? 'export' : 'select_node',
      outputs: [],
      sources: [],
      pages: [],
      skipped: [],
      size: 0,
    }
    if (single) return await perform(j, { file: j.file, page: j.page, revision: j.revision })
    job = j
    return {
      ...p,
      prepared: true,
      applied: false,
      ...review(j),
      scope: scan
        ? 'Visible rows only. Hidden and collapsed nodes are not scanned.'
        : 'Current page and checked row references only.',
    }
  }
  async function perform(j, a) {
    const t = j.targets[j.index],
      op = j.op
    const p = reviewed()?.parsed
    ensure(
      p?.file === j.file && p.page === j.page && reviewed().revision === a.revision,
      'Review the current page and export step',
    )
    let r, check, candidate
    const stop = (reason) => ({
      ...r,
      finished: false,
      stopped: true,
      verified: false,
      reason,
      outputs: j.outputs,
      sources: j.sources,
      skipped: j.skipped,
      warning:
        'Review the current selection and Downloads. Previous outputs have been retained. No automatic retry.',
    })
    if (op === 'export') {
      refs.requireNode(p, t.nodeId)
      const e = checkPreset(p, t, j.combined, j.targets.length > 1)
      ensure(
        stableRows(p) === j.layout && refs.current(p).name === t.name,
        'Selected layer changed',
      )
      r = await exportNow(
        { ...a, name: fileName.parse(t.name), format: e.format, scale: e.scale },
        t.nodeId,
      )
      if (!r.verified) return stop(r.warning)
      const source = r.output,
        item = cache.get(source.exportId)
      j.sources.push(source)
      try {
        if (j.combined) {
          j.size += source.bytes
          ensure(item && j.size <= 64 * 1024 * 1024, 'Combined exports exceed 64 MiB')
          j.pages.push({
            item,
            position: position(p),
            nodeId: t.nodeId,
            name: t.name,
            index: j.index,
          })
        } else await variants(downloads, source, item, t.settings, j.outputs)
      } catch (e) {
        return stop(e.message)
      }
      j.index++
      j.op = 'select_node'
    } else {
      r = await act(a, (window, b) => {
        if (op === 'cancel_field') {
          ensure(
            b.fields.name && b.editingLayerOffset === t.pos,
            'Name editor moved to a different row',
          )
          return sky.press_key({ window, key: 'Escape' })
        }
        idle(b)
        ensure(stableRows(b) === j.layout, 'Visible layer order changed')
        if (op === 'select_node') {
          candidate = t.nodeId ? refs.resolve(b, t) : b.layers[t.pos]
          ensure(candidate?.name === t.name, 'Export layer changed')
          return sky.click({ window, element_index: candidate.index })
        }
        ensure(b.node && b.props.width, 'Check the selected layer')
        return sky.press_key({ window, key: 'Control_L+r' })
      })
      try {
        const after = r.after
        ensure(after.file === j.file && after.page === j.page, 'Page changed during export')
        check = refs.observe(op, { ...a, nodeId: t.nodeId }, p, after, candidate)
        if (op === 'cancel_field') {
          ensure(check?.matched && stableRows(after) === j.layout, 'Node identity changed')
          t.nodeId = check.reference.nodeId
          if (j.scan && Number.isInteger(after.exportSettings?.add)) {
            j.skipped.push({ nodeId: t.nodeId, name: t.name, reason: 'No preset' })
            j.index++
            j.op = 'select_node'
          } else {
            fileName.parse(t.name)
            checkPreset(after, t, j.combined, j.targets.length > 1)
            j.op = 'export'
          }
        } else {
          ensure(
            check?.next === (op === 'select_node' ? 'begin_rename' : 'cancel_field'),
            'Cannot verify the target row',
          )
          j.op = check.next
        }
      } catch (err) {
        return stop(err.message)
      }
    }
    const state = {
      ...r,
      nodeCheck: check,
      outputs: j.outputs,
      sources: j.sources,
      skipped: j.skipped,
      fileId: j.file,
      pageId: j.page,
    }
    if (j.index === j.targets.length) {
      if (j.combined) {
        j.pages.sort(
          (a, b) => a.position.y - b.position.y || a.position.x - b.position.x || a.index - b.index,
        )
        try {
          const merged = await combinePages(
            downloads,
            j.pages.map((x) => x.item),
            pageFromBytes,
          )
          return {
            ...state,
            ...merged,
            finished: true,
            order: j.pages.map(({ item, ...v }) => ({ ...v, format: item.meta.format })),
            rasterized: j.pages.some((v) => v.item.meta.format !== 'PDF'),
          }
        } catch (err) {
          return stop(err.message)
        }
      }
      return {
        ...state,
        verified: true,
        finished: true,
        complete: !j.scan,
        scope: j.scan ? 'Current visible rows only' : 'Requested nodes',
      }
    }
    j.revision = r.after.revision
    job = j
    return { ...state, ...review(j), verified: false }
  }
  tool(
    'export',
    'Pass fileId and nodes keyed by local nodeId, or nodes-with-exports-only for visible rows. Uses one existing native preset per layer. Supports PNG/JPG downscaling with x, w, h or p and matching native PDF, WebP, AVIF. A confirmed single node exports immediately to Downloads. Otherwise review continue_export. No video or preset changes.',
    { ...legacy.partial().shape, ...imageRequest.partial().shape },
    (a) =>
      a.nodes !== undefined || a.fileId !== undefined
        ? begin(imageRequest.parse(a), false)
        : exportNow(legacy.parse(a)),
  )
  tool(
    'export_combined_pdf',
    'Pass fileId and 1–12 local nodeIds. Export fresh PDF, PNG or JPG pages ordered by visible Y then X, one reviewed step at a time. Raster pages retain their native resolution. Files remain in Downloads. Or combine cached export ids in the supplied order.',
    { ...legacyPDF.partial().shape, ...pdfRequest.partial().shape },
    (a) =>
      a.ids
        ? combinePages(
            downloads,
            legacyPDF.parse(a).ids.map((id) => cache.get(id)),
            pageFromBytes,
          )
        : begin(pdfRequest.parse(a), true),
  )
  tool(
    'continue_export',
    'Perform exactly the reviewed step. Check the selection and preset before export. Source files remain in Downloads.',
    {
      ...guard,
      jobId: z.string().uuid(),
      operation: z.enum(['select_node', 'begin_rename', 'cancel_field', 'export']),
    },
    async (a) => {
      const j = job
      ensure(
        j &&
          a.jobId === j.id &&
          a.revision === j.revision &&
          a.file === j.file &&
          a.page === j.page &&
          a.operation === j.op,
        'Review the pending export',
      )
      job = undefined
      return perform(j, a)
    },
  )
  tool(
    'cancel_export',
    'Forget a pending export. Does not delete downloaded files or close an open name field.',
    { jobId: z.string().uuid() },
    (a) => {
      ensure(job && job.id === a.jobId, 'Review the pending export')
      const j = job
      job = undefined
      return {
        cancelled: true,
        outputs: j.outputs,
        sources: j.sources,
        skipped: j.skipped,
        editorOpen: !!reviewed()?.parsed.fields.name,
      }
    },
  )
}
