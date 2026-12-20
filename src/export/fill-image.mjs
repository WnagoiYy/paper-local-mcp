import { imageSize } from 'image-size'
import { z } from 'zod'

// Only a direct, unsigned image URL from the Paper inspector. Never send
// account data, follow a redirect or accept a URL from an arbitrary host.
const assetUrl =
  /^https:\/\/app\.paper\.design\/file-assets\/[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9_-]{1,192}\.(?:png|jpe?g|webp)$/i
const maxInput = 24 * 1024 * 1024
const maxOutput = 4 * 1024 * 1024
const formats = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }
const dim = z.number().int().positive().max(32768)
const assetSchema = { originalUrl: z.string().max(400).regex(assetUrl), width: dim, height: dim }
export const inspectorImage = Symbol('image link from visible inspector')

export function imagePanel(lines) {
  const start = lines.findLastIndex((l) => /^\d+ text \([^)]*\) Fill$/.test(l))
  if (start < 0) return
  const section = lines.slice(start + 1, start + 100)
  const end = section.findIndex((l) =>
    /^\d+ text \([^)]*\) (Outline|Border|Selection colors|Shadow|Export|Text)$/.test(l),
  )
  if (end < 0) return
  const rows = section.slice(0, end)
  const links = rows.flatMap((l, i) =>
    /^\d+ hyperlink \([^)]*\) Image Value: /.test(l) ? [i] : [],
  )
  if (!links.length) return
  const i = links[0]
  const url = rows[i].split(' Image Value: ')[1]
  const size = rows[i + 1]?.match(/^\d+ button \([^)]*\) (\d{1,5})×(\d{1,5})$/)
  if (links.length !== 1 || !size || !assetUrl.test(url)) return { unsupported: true }
  return {
    index: parseInt(rows[i]),
    originalUrl: url,
    width: Number(size[1]),
    height: Number(size[2]),
  }
}

export async function readAsset(input, request = fetch) {
  const { originalUrl, width, height } = z.object(assetSchema).parse(input)
  if (width * height > 48e6) throw Error('Image exceeds the pixel limit')
  return fetchImage(originalUrl, request, { width, height })
}
export async function readWebAsset(url, fileId, request = fetch) {
  return fetchImage(webAssetUrl(url, fileId), request)
}
export function webAssetUrl(url, fileId) {
  const originalUrl = assetSchema.originalUrl.parse(url)
  if (new URL(originalUrl).pathname.split('/')[2] !== fileId)
    throw Error('Image belongs to a different file')
  return originalUrl
}
async function fetchImage(originalUrl, request, expected) {
  const response = await request(originalUrl, {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(15000),
    headers: { Accept: 'image/png,image/jpeg,image/webp' },
  })
  const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (
    response.status !== 200 ||
    !response.body ||
    !Object.values(formats).includes(mimeType) ||
    Number(response.headers.get('content-length')) > maxInput
  ) {
    await response.body?.cancel()
    throw Error(
      'Expected a public PNG, JPEG or WebP up to 24 MiB. No login or redirect is supported.',
    )
  }
  const chunks = []
  let total = 0
  for await (const chunk of response.body) {
    total += chunk.byteLength
    if (total > maxInput) throw Error('Image exceeds the 24 MiB download limit')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks, total)
  const info = imageSize(bytes)
  if (
    !Object.hasOwn(formats, info.type) ||
    formats[info.type] !== mimeType ||
    (expected && (info.width !== expected.width || info.height !== expected.height))
  )
    throw Error(
      'Image format or dimensions differ from the inspector. Select a solid layer, then reselect the image.',
    )
  const width = dim.parse(info.width),
    height = dim.parse(info.height)
  if (width * height > 48e6) throw Error('Image exceeds the pixel limit')
  return { bytes, mimeType, originalUrl, width, height }
}
const content = (bytes, mimeType) => ({ type: 'image', mimeType, data: bytes.toString('base64') })
export const originalImage = (asset) => {
  const { bytes, ...meta } = asset
  const output = { ...meta, originalBytes: bytes.length }
  return bytes.length <= maxOutput
    ? { ...output, image: content(bytes, meta.mimeType) }
    : {
        ...output,
        previewOmitted: true,
        reason:
          'Use the stdio get_fill_image with originalUrl, width and height for a bounded JPEG preview.',
      }
}

// Accessibility can retain the old hyperlink when moving between two
// different image layers, even when the displayed dimensions have changed.
// Require the image controls to have appeared on an explicit selection.
export function imageSelection(now = Date.now) {
  let fresh
  function observe(op, a, before, after, row) {
    const old = fresh
    fresh = undefined
    if (
      !after?.[inspectorImage]?.originalUrl ||
      before?.file !== after.file ||
      before?.page !== after.page
    )
      return
    if (op === 'select_layer' || op === 'select_node') {
      const target = row ?? a
      if (
        !before.node ||
        before[inspectorImage] ||
        before.fields.name ||
        before.node.textInEditor != null ||
        !after.layers.some((l) => l.index === target.index && l.name === target.name)
      )
        return
      fresh = {
        file: after.file,
        page: after.page,
        asset: after[inspectorImage],
        at: now(),
        props: JSON.stringify(after.props),
        revision: after.revision,
      }
    } else if (
      old &&
      ['begin_rename', 'cancel_field'].includes(op) &&
      old.revision === a.revision &&
      JSON.stringify(old.asset) === JSON.stringify(after[inspectorImage]) &&
      old.props === JSON.stringify(after.props)
    ) {
      fresh = { ...old, revision: after.revision }
    }
  }
  function check(p) {
    if (
      !fresh ||
      now() - fresh.at > 45000 ||
      fresh.file !== p.file ||
      fresh.page !== p.page ||
      p.fields.name ||
      p.fields.pageName ||
      !p.node ||
      p.node.textInEditor != null ||
      p.components.menuOpen ||
      JSON.stringify(p[inspectorImage]) !== JSON.stringify(fresh.asset) ||
      fresh.props !== JSON.stringify(p.props)
    ) {
      fresh = undefined
      throw Error(
        'Image link not confirmed. Select a text or solid layer, then select the desired image by row.',
      )
    }
    return fresh.asset
  }
  return {
    observe,
    check,
    clear() {
      fresh = undefined
    },
  }
}

export function registerDesktopImage({ tool, read, refs, selection, idSchema, request }) {
  tool(
    'get_fill_image',
    'Read one visible image fill from its public Paper asset link. Select a non-image layer then the target image to refresh the inspector. Confirm with begin_rename and cancel_field. Returns original bytes up to 4 MiB and verified dimensions. No clipboard, cookies or MCP relay.',
    { fileId: z.string().min(1).max(256).optional(), nodeId: idSchema.optional() },
    async (a) => {
      const s = await read()
      if (a.fileId !== undefined && (s.file !== a.fileId || !a.nodeId))
        throw Error('Check the active fileId and pass a verified nodeId')
      refs.requireNode(s, a.nodeId)
      if (!s.node) throw Error('Select one layer first')
      if (!s[inspectorImage])
        return { ...s, available: false, reason: 'No image link in the visible Fill inspector' }
      if (s[inspectorImage].unsupported)
        throw Error('A single public PNG, JPEG or WebP fill with dimensions is required')
      const source = selection.check(s)
      const confirmed = refs.current(s)
      if (!confirmed)
        throw Error(
          'Confirm the target row with begin_rename and cancel_field before reading its fill',
        )
      const asset = await readAsset(source, request)
      const next = await read()
      if (next.file !== s.file || next.page !== s.page)
        throw Error('File or page changed during image read')
      refs.requireNode(next, confirmed.nodeId)
      selection.check(next)
      if (s.addressHint !== next.addressHint)
        throw Error('Selection address changed. Check the layer and read again.')
      return {
        ...next,
        fileId: next.file,
        nodeId: confirmed.nodeId,
        available: true,
        ...originalImage(asset),
      }
    },
  )
}

// The standalone Node service can encode previews with sharp. The desktop
// host does not load native extensions and returns original image data.
export function registerPreview(server, request = fetch) {
  let requests = 0
  server.registerTool(
    'get_fill_image',
    {
      description:
        'Fetch a verified public Paper Fill link as a JPEG preview. Supply originalUrl, width and height from the desktop get_fill_image result. Network access only to app.paper.design/file-assets/.',
      inputSchema: { ...assetSchema, maxEdge: z.number().int().min(64).max(4096).default(2048) },
    },
    async (a) => {
      const asset = await readAsset(a, (...args) => {
        requests++
        return request(...args)
      })
      return jpegPreview(asset, a.maxEdge)
    },
  )
  return () => requests
}
export async function jpegPreview(asset, size = 2048) {
  const { default: sharp } = await import('sharp')
  const { bytes, ...meta } = asset
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, info } = await sharp(bytes, { limitInputPixels: 48e6, failOn: 'error' })
      .rotate()
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 88 })
      .toBuffer({ resolveWithObject: true })
    if (data.length <= maxOutput)
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ...meta,
              originalBytes: bytes.length,
              preview: {
                width: info.width,
                height: info.height,
                mimeType: 'image/jpeg',
                bytes: data.length,
              },
            }),
          },
          content(data, 'image/jpeg'),
        ],
      }
    size = Math.floor(size * 0.7)
  }
  throw Error('Preview exceeds the response budget')
}
