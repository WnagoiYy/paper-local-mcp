import { z } from 'zod'
import { PNG } from 'pngjs'
import { cropSchema, scaleSchema } from '../export/node-raster.mjs'
import { editorOperation } from '../../browser/editor.js'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'

const id = z.string().regex(/^[\w.@%\[\]-]{1,256}$/)
const size = z
  .string()
  .max(16)
  .regex(/^(?:\d+(?:\.\d+)?x|[1-9]\d*[whp])$/)
function geometry(css, scale, region) {
  const { width, height } = css
  const r = region ? cropSchema.parse(region) : { x: 0, y: 0, width, height }
  if (r.x < 0 || r.y < 0 || r.x + r.width > width + 0.001 || r.y + r.height > height + 0.001)
    throw Error('Region outside node bounds')
  const factor =
    typeof scale === 'string'
      ? parseFloat(size.parse(scale)) /
        { x: 1, w: width, h: height, p: Math.min(width, height) }[scale.at(-1)]
      : scaleSchema.parse(scale ?? 1)
  const w = Math.round(r.width * factor),
    h = Math.round(r.height * factor)
  if (!(factor > 0 && factor <= 8 && w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 12000000))
    throw Error('Choose a smaller render or adjust the scale')
  return { x: r.x, y: r.y, width: w, height: h, scale: factor }
}

// Run only in the separate public renderer. Never change the paired browser tab.
async function measure({ nodeId }) {
  const ready = async (promise) => {
    let timer
    try {
      await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Timed out waiting for rendered assets')), 8000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  await ready(document.fonts.ready)
  const target = [...document.querySelectorAll('[data-node-id],[data-paper-node-id]')].filter(
    (el) => el.dataset.nodeId === nodeId || el.dataset.paperNodeId === nodeId,
  )
  if (target.length !== 1) throw Error('Ambiguous or missing render target')
  const el = target[0],
    style = getComputedStyle(el)
  if (
    !(el instanceof HTMLElement) ||
    !el.getClientRects().length ||
    style.visibility !== 'visible' ||
    el.querySelector('iframe,object,embed,dialog')
  )
    throw Error('Unsupported or hidden node')
  const number = (k) => parseFloat(style[k]) || 0
  const dimension = (k, a, b) =>
    number(k) +
    (style.boxSizing === 'border-box'
      ? 0
      : number('padding' + a) +
        number('padding' + b) +
        number('border' + a + 'Width') +
        number('border' + b + 'Width'))
  const images = [...el.querySelectorAll('img')]
  if (el instanceof HTMLImageElement) images.push(el)
  await ready(Promise.all(images.map((image) => image.decode())))
  const marked = [el, ...el.querySelectorAll('[data-node-id],[data-paper-node-id]')]
  const fonts = new Map()
  for (const item of marked) {
    if (!item.matches('[data-text-color-fill],[data-paper-text-block]') || !item.textContent)
      continue
    const css = getComputedStyle(item)
    const face = css.fontStyle + ' ' + css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily
    fonts.set(face, (fonts.get(face) ?? '') + item.textContent)
  }
  await ready(Promise.all([...fonts].map(([face, text]) => document.fonts.load(face, text))))
  await ready(document.fonts.ready)
  const signature = JSON.stringify([
    el.textContent,
    images.map((i) => i.currentSrc),
    marked.map((item) => {
      const css = getComputedStyle(item)
      return [
        item.dataset.nodeId,
        item.dataset.paperNodeId,
        css.display,
        css.width,
        css.height,
        css.left,
        css.top,
        css.color,
        css.background,
        css.opacity,
        css.font,
        css.transform,
        css.visibility,
      ]
    }),
  ])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature))
  return {
    width: dimension('width', 'Left', 'Right'),
    height: dimension('height', 'Top', 'Bottom'),
    digest: Array.from(new Uint8Array(digest)),
  }
}
export async function renderNode(page, path, args) {
  const nodeId = id.parse(args.nodeId)
  const view = () =>
    page.evaluate(editorOperation, {
      method: 'get_node_info',
      path,
      args: { fileId: args.fileId, pageId: args.pageId, nodeIds: [nodeId] },
    })
  const first = await view()
  const before = await page.evaluate(measure, { nodeId })
  const { width, height, scale, x, y } = geometry(before, args.scale, args.region)
  const tile = page.viewportSize()
  // Keep glyph rasterization on the same tile grid for full images and crops.
  const x0 = Math.round(x * scale),
    y0 = Math.round(y * scale)
  if (
    !tile ||
    Math.ceil(((x0 % tile.width) + width) / tile.width) *
      Math.ceil(((y0 % tile.height) + height) / tile.height) >
      24
  )
    throw Error('Choose a smaller region')
  const target = ':is([data-node-id="' + nodeId + '"],[data-paper-node-id="' + nodeId + '"])'
  const out = new PNG({ width, height })
  for (let top = y0 - (y0 % tile.height); top < y0 + height; top += tile.height) {
    for (let left = x0 - (x0 % tile.width); left < x0 + width; left += tile.width) {
      const w = Math.min(tile.width, Math.ceil(before.width * scale) - left),
        h = Math.min(tile.height, Math.ceil(before.height * scale) - top)
      // Temporary screenshot stylesheet, removed by Playwright after each frame.
      const style = `
    html, body, body *:has(${target}) {
      visibility:hidden!important;transform:none!important;translate:none!important;scale:none!important;
      filter:none!important;perspective:none!important;overflow:visible!important;
      clip-path:none!important;contain:none!important;opacity:1!important;
      background:transparent!important;will-change:auto!important;zoom:1!important;
    }
    body *:not(${target}):not(${target} *):not(:has(${target})){display:none!important}
    ${target}{
      visibility:visible!important;position:fixed!important;inset:auto!important;
      top:${-top}px!important;left:${-left}px!important;
      margin:0!important;box-sizing:border-box!important;width:${before.width}px!important;height:${before.height}px!important;
      max-width:none!important;max-height:none!important;transform-origin:0 0!important;
      transform:scale(${scale})!important;translate:none!important;scale:none!important;rotate:none!important;
    }`
      const data = await page.screenshot({
        type: 'png',
        clip: { x: 0, y: 0, width: w, height: h },
        omitBackground: true,
        scale: 'css',
        style,
        timeout: 12000,
      })
      const part = PNG.sync.read(data)
      if (part.width !== w || part.height !== h) throw Error('Unexpected render size')
      const sx = Math.max(0, x0 - left),
        sy = Math.max(0, y0 - top)
      const dx = Math.max(0, left - x0),
        dy = Math.max(0, top - y0)
      PNG.bitblt(
        part,
        out,
        sx,
        sy,
        Math.min(w - sx, width - dx),
        Math.min(h - sy, height - dy),
        dx,
        dy,
      )
    }
  }
  if (
    JSON.stringify(first) !== JSON.stringify(await view()) ||
    JSON.stringify(before) !== JSON.stringify(await page.evaluate(measure, { nodeId }))
  )
    throw Error('Rendered node changed during capture')
  return {
    fileId: first.fileId,
    pageId: first.pageId,
    nodeId,
    width,
    height,
    scale,
    sourceWidth: before.width,
    sourceHeight: before.height,
    png: PNG.sync.write(out),
  }
}
const settings = z
  .object({ format: z.enum(['png', 'jpg', 'webp', 'avif', 'pdf']), scale: size })
  .strict()
async function pdf(images) {
  const doc = await PDFDocument.create()
  for (const { png, sourceWidth, sourceHeight } of images) {
    const width = sourceWidth * 0.75,
      height = sourceHeight * 0.75
    const image = await doc.embedPng(png)
    doc.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height })
  }
  return Buffer.from(await doc.save())
}
async function encode(image, format) {
  if (format === 'png') return image.png
  if (format === 'pdf') return pdf([image])
  const sharp = (await import('sharp')).default
  const pipeline = sharp(image.png)
  if (format === 'jpg')
    return pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: 94 }).toBuffer()
  if (format === 'webp') return pipeline.webp({ lossless: true }).toBuffer()
  return pipeline.avif({ quality: 85 }).toBuffer()
}
export async function exportPublic(
  reader,
  args,
  combined,
  dir = process.env.PAPER_EXPORT_DIR || join(homedir(), '.paper-local-mcp', 'exports'),
) {
  const requests = combined
    ? args.nodeIds.map((nodeId) => ({ nodeId, format: 'pdf', scale: '1x' }))
    : Object.entries(args.nodes).flatMap(([nodeId, specs]) =>
        specs.map((item) => ({ nodeId, ...item })),
      )
  if (!requests.length || requests.length > 12) throw Error('Request 1–12 output variants')
  const images = new Map(),
    outputs = []
  let pixels = 0,
    bytes = 0
  const pages = []
  for (const { nodeId, format, scale } of requests) {
    const key = JSON.stringify([nodeId, scale])
    if (!images.has(key)) {
      const image = await reader.send('get_screenshot', {
        fileId: args.fileId,
        pageId: args.pageId,
        nodeId,
        scale,
      })
      pixels += image.width * image.height
      if (pixels > 24000000) throw Error('Request fewer pixels in one batch')
      images.set(key, image)
    }
    const image = images.get(key)
    if (combined) {
      pages.push(image)
      continue
    }
    const data = await encode(image, format)
    bytes += data.length
    if (bytes > 64000000) throw Error('Request fewer output files')
    outputs.push({ nodeId, format, scale, width: image.width, height: image.height, data })
  }
  if (combined)
    outputs.push({
      format: 'pdf',
      nodeIds: args.nodeIds,
      pages: pages.length,
      data: await pdf(pages),
    })
  const destination = resolve(dir)
  await mkdir(destination, { recursive: true, mode: 0o700 })
  const files = []
  for (const { data, ...meta } of outputs) {
    const path = join(destination, 'paper-' + randomUUID() + '.' + meta.format)
    await writeFile(path, data, { flag: 'wx', mode: 0o600 })
    files.push({ ...meta, path, bytes: data.length })
  }
  return {
    fileId: args.fileId,
    files,
    scope: reader.paired
      ? 'Offline reconstruction of paired nodes using local fonts. PDF pages are raster images in request order.'
      : 'Rendered public nodes. PDF pages are raster images in request order.',
  }
}
export function registerPublicRaster(server, reader, scope, prefix = '') {
  const source = reader.paired
    ? 'Reconstruct paired layers offline with local fonts. External images, embedded media and active editors are unsupported. '
    : ''
  for (const name of ['export', 'export_combined_pdf']) {
    const combined = name === 'export_combined_pdf'
    server.registerTool(
      prefix + name,
      {
        description:
          source +
          (combined
            ? 'Save a raster PDF in nodeIds order under PAPER_EXPORT_DIR or the user export directory.'
            : 'Save node images under PAPER_EXPORT_DIR or the user export directory. Pass nodes keyed by ID, each with an array of format and scale settings. Scales include 2x, 300w, 200h, 100p (short edge). PDF uses raster pages.'),
        inputSchema: combined
          ? { ...scope, nodeIds: z.array(id).min(1).max(12) }
          : {
              ...scope,
              type: z.literal('image').optional(),
              nodes: z.record(id, z.array(settings).min(1).max(8)),
            },
      },
      async (args) => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              await (reader.withBatch
                ? reader.withBatch((batch) => exportPublic(batch, args, combined))
                : exportPublic(reader, args, combined)),
            ),
          },
        ],
      }),
    )
  }
  server.registerTool(
    prefix + 'get_screenshot',
    {
      description:
        source +
        'Render one node as a transparent PNG isolated from the editor. Region uses local 1x coordinates. Root rotation and canvas zoom are removed.',
      inputSchema: {
        ...scope,
        nodeId: id,
        scale: scaleSchema.optional(),
        region: cropSchema.optional(),
      },
    },
    async (a) => {
      const { png, ...info } = await reader.send('get_screenshot', a)
      return {
        content: [
          { type: 'text', text: JSON.stringify(info) },
          { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
        ],
      }
    },
  )
}
