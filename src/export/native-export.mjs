import { readdir, readFile, lstat } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { z } from 'zod'
import { pdfJsx } from './pdf-text.mjs'
import { idSchema } from '../design/node-id.mjs'
import { batchResult } from '../desktop/desktop-batch.mjs'
import { checkRaster, cropSchema, renderRaster, scaleSchema } from './node-raster.mjs'
import { registerNodeExports } from './node-export.mjs'

const formats = ['PNG', 'JPG', 'WebP', 'AVIF', 'PDF']
const fileName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\\/:*?"<>|\x00-\x1f]+$/)
const idx = (l) => Number(l.match(/^\d+/)[0])
export function exportPanel(lines) {
  const start = lines.findIndex((l) => /^\d+ text (?:\([^)]*\) )?Export$/.test(l))
  if (start < 0) return null
  const rows = lines.slice(start + 1).filter((l) => !/^\d+ image /.test(l))
  const buttons = rows.filter((l) => /^\d+ button .* Export Ctrl \+ Shift \+ E$/.test(l))
  const formatRows = rows.filter(
    (l) => /^\d+ button /.test(l) && formats.some((f) => l.includes(' ' + f + ' ID:')),
  )
  const sizes = rows.filter((l) => /^\d+ text field .* Value: [\d.]+x$/.test(l))
  if (
    !buttons.length &&
    !formatRows.length &&
    /^\d+ button .* ID:/.test(rows[0]) &&
    /^\d+ button \([^)]*\)$/.test(rows[1])
  )
    return { add: idx(rows[1]) }
  if (buttons.length !== 1 || formatRows.length !== 1 || sizes.length !== 1) return null
  const choices = rows.flatMap((l) => {
    const format = formats.find((f) => l.includes(' ' + f + ' ID:'))
    return format && /^\d+ radio button /.test(l) ? [{ format, index: idx(l) }] : []
  })
  return {
    button: idx(buttons[0]),
    formatButton: idx(formatRows[0]),
    format: formats.find((f) => formatRows[0].includes(' ' + f + ' ID:')),
    scale: parseFloat(sizes[0].split(' Value: ')[1]),
    choices,
  }
}

export async function pageFromBytes(data, format, scale, out) {
  if (format === 'PDF') {
    const input = await PDFDocument.load(data)
    if (input.getPageCount() !== 1) throw Error('Expected a single exported PDF page')
    const [source] = await out.copyPages(input, input.getPageIndices())
    out.addPage(source)
    return source.getSize()
  }
  const img = format === 'PNG' ? await out.embedPng(data) : await out.embedJpg(data)
  // Convert CSS px (96 dpi) to PDF points (72 dpi).
  const size = { width: (img.width * 0.75) / scale, height: (img.height * 0.75) / scale }
  const page = out.addPage()
  page.setSize(size.width, size.height)
  page.drawImage(img, { x: 0, y: 0, ...size })
  return size
}

async function matching(dir, name, format) {
  const prefix = name.toLowerCase(),
    ext = '.' + format.toLowerCase()
  return (await readdir(dir)).filter((f) => {
    const lower = f.toLowerCase()
    return (
      lower.startsWith(prefix) &&
      lower.endsWith(ext) &&
      /^(?:@[\d.]+x)?(?: ?\(\d+\))?$/.test(lower.slice(prefix.length, -ext.length))
    )
  })
}
export async function collectExport(dir, name, format, before, scale) {
  for (let i = 0; i < 12; i++) {
    const files = (await matching(dir, name, format)).filter((f) => !before.includes(f))
    if (files.length > 1) return null
    if (files.length === 1) {
      const path = join(dir, files[0]),
        stat = await lstat(path)
      if (!stat.isFile() || stat.size > 24 * 1024 * 1024) return null
      if (stat.size > 0) {
        const data = await readFile(path)
        const meta = { path, format, bytes: data.length, scale }
        if (['PDF', 'JPG', 'PNG'].includes(format)) {
          try {
            if (format !== 'PDF') checkRaster(data, format)
            const size = await pageFromBytes(data, format, scale, await PDFDocument.create())
            return {
              meta: {
                ...meta,
                pagePoints: size,
                ...(format === 'PDF'
                  ? {}
                  : {
                      pixelWidth: Math.round((size.width * scale) / 0.75),
                      pixelHeight: Math.round((size.height * scale) / 0.75),
                    }),
              },
              data,
            }
          } catch {
            /* Still being written or not a readable image. */
          }
        } else if (
          (format === 'WebP' && data.toString('ascii', 8, 12) === 'WEBP') ||
          (format === 'AVIF' && data.toString('ascii', 4, 12) === 'ftypavif')
        )
          return { meta }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return null
}

export function registerExport({
  componentLinks,
  history,
  tool,
  guard,
  act,
  sky,
  downloads,
  read,
  search,
  hierarchy,
  refs,
  reviewed,
}) {
  const cache = new Map()
  tool(
    'export_jsx',
    'Export checked nodes as React. With a configured componentProject, verified local source links are included. Set reuseLinkedComponents to import exact matches and outputFilePath for relative imports. Or pass exportId alone for a flat PDF text reconstruction.',
    {
      fileId: z.string().min(1).max(240).optional(),
      ...history.shape,
      nodeId: idSchema.optional(),
      styles: z.enum(['inline', 'tailwind']).optional(),
      outputFilePath: z.string().max(300).optional(),
      reuseLinkedComponents: z.boolean().optional(),
      exportId: z.string().uuid().optional(),
    },
    async ({
      exportId,
      fileId,
      nodeId,
      styles,
      inspectionId,
      outputFilePath,
      reuseLinkedComponents,
    }) => {
      if (
        (outputFilePath !== undefined || reuseLinkedComponents) &&
        (!componentLinks || exportId || inspectionId)
      )
        throw Error(
          'Component imports require a live observation and a configured componentProject',
        )
      if (inspectionId)
        return history.query('export_jsx', { exportId, fileId, nodeId, styles, inspectionId })
      if (!exportId) {
        if (!fileId || !nodeId) throw Error('Pass fileId and nodeId or one PDF exportId')
        const p = await read()
        if (fileId !== p.file) throw Error('Open the requested file first')
        return batchResult(
          'export_jsx',
          p,
          {
            nodeIds: [nodeId],
            styles,
            resolveLink: componentLinks?.forExport(fileId, {
              outputFilePath,
              reuseLinkedComponents,
            }),
          },
          search.samples(p, { forExport: true }),
          hierarchy.relations(p),
        )
      }
      if (fileId || nodeId || styles) throw Error('Do not mix PDF and node export options')
      const item = cache.get(exportId)
      if (item?.meta.format !== 'PDF') throw Error('Use a verified PDF export from this session')
      return pdfJsx(item.data, item.props)
    },
  )
  tool(
    'get_screenshot',
    'With fileId and a freshly confirmed selected nodeId, click its existing PNG/JPG export preset once. A file remains in Downloads. Or pass an existing exportId to reuse a cached raster with no input. Optional region uses 1x coordinates, scale 0.5–2. No arguments displays the Paper window.',
    {
      fileId: z.string().min(1).max(240).optional(),
      nodeId: idSchema.optional(),
      exportId: z.string().uuid().optional(),
      scale: scaleSchema.optional(),
      region: cropSchema.optional(),
    },
    async (a) => {
      const { nodeId, fileId, exportId, region, scale } = a
      if (!nodeId && !fileId && !exportId) {
        if (region || scale !== undefined)
          throw Error('Supply a node or an exportId for a scaled screenshot')
        return read(true)
      }
      if (exportId) {
        if (nodeId || fileId) throw Error('Choose either exportId or a selected node')
        const item = cache.get(exportId)
        if (!item || !['PNG', 'JPG'].includes(item.meta.format))
          throw Error('Use a verified raster export from this session')
        if (region || scale !== undefined) return { output: item.meta, ...renderRaster(item, a) }
        return {
          output: item.meta,
          image: {
            type: 'image',
            mimeType: item.meta.format === 'PNG' ? 'image/png' : 'image/jpeg',
            data: item.data.toString('base64'),
          },
        }
      }
      const previous = reviewed(),
        p = previous?.parsed,
        e = p?.exportSettings
      if (
        !fileId ||
        !nodeId ||
        !p?.page ||
        fileId !== p.file ||
        !downloads ||
        !isAbsolute(downloads)
      )
        throw Error('Check fileId, selected nodeId and the local Downloads directory')
      refs.requireNode(p, nodeId)
      if (
        !e ||
        !['PNG', 'JPG'].includes(e.format) ||
        !(e.scale > 0 && e.scale <= 16) ||
        e.choices?.length ||
        p.comments ||
        p.resourceTitle?.editing
      )
        throw Error('Inspect one existing PNG or JPG export preset on the selected node first')
      const name = fileName.parse(refs.current(p).name)
      const result = await exportNow(
        {
          revision: previous.revision,
          page: p.page,
          file: p.file,
          name,
          format: e.format,
          scale: e.scale,
        },
        nodeId,
      )
      if (!result.verified) return result
      try {
        return { ...result, ...renderRaster(cache.get(result.output.exportId), a) }
      } catch (error) {
        return {
          ...result,
          verified: false,
          warning: error.message + '. Reuse the exportId to retry without creating another file.',
        }
      }
    },
  )
  const format = z.enum(formats)
  const click = (a, choose) =>
    act(a, (window, p) => {
      const index = choose(p.exportSettings)
      if (!p.node || p.fields.name || !Number.isInteger(index))
        throw Error('Inspect a selection with a single export preset')
      return sky.click({ window, element_index: index })
    })
  tool(
    'add_export_preset',
    'Add the default export preset to the selected layer. Changes its export settings.',
    guard,
    (a) => click(a, (e) => e?.add),
  )
  tool('open_export_formats', 'Inspect the available native export formats.', guard, (a) =>
    click(a, (e) => e?.choices?.length === 0 && e.formatButton),
  )
  tool(
    'choose_export_format',
    'Change the export preset to a displayed format.',
    { ...guard, format },
    (a) => click(a, (e) => e?.choices?.find((c) => c.format === a.format)?.index),
  )
  async function exportNow(a, nodeId) {
    const canRead = downloads && isAbsolute(downloads)
    const before = canRead ? await matching(downloads, a.name, a.format) : []
    if (nodeId) refs.requireNode(reviewed()?.parsed, nodeId)
    const result = await click(
      a,
      (e) => e?.format === a.format && e.scale === a.scale && e.choices.length === 0 && e.button,
    )
    const found = canRead
      ? await collectExport(downloads, a.name, a.format, before, a.scale).catch(() => null)
      : null
    if (nodeId && refs.current(result.after)?.nodeId !== nodeId)
      return {
        ...result,
        warning: 'Selection changed during export. Check Downloads before retrying.',
      }
    if (!found)
      return {
        ...result,
        warning: 'No unique new output confirmed. Check Downloads before retrying.',
      }
    const meta = found.meta
    if (nodeId) Object.assign(meta, { nodeId, fileId: a.file, pageId: a.page, name: a.name })
    if (found.data) {
      found.props = result.after.props
      meta.exportId = randomUUID()
      while (
        cache.size >= 12 ||
        [...cache.values()].reduce((n, x) => n + x.data.length, 0) + found.data.length >
          64 * 1024 * 1024
      )
        cache.delete(cache.keys().next().value)
      cache.set(meta.exportId, found)
    }
    return { ...result, verified: true, output: meta }
  }
  registerNodeExports({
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
  })
}
