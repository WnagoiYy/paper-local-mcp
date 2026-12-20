import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { imageSize } from 'image-size'
import { z } from 'zod'

export const cropSchema = z
  .object({
    x: z.number().finite().min(-1e6).max(1e6),
    y: z.number().finite().min(-1e6).max(1e6),
    width: z.number().finite().positive().max(1e6),
    height: z.number().finite().positive().max(1e6),
  })
  .strict()
export const scaleSchema = z.number().min(0.5).max(2)
const maxPixels = 24e6,
  maxBytes = 4 * 1024 * 1024,
  maxEdge = 4096

export function checkRaster(data, format) {
  const { width, height, type } = imageSize(data)
  if (
    type !== format.toLowerCase() ||
    !width ||
    !height ||
    width * height > maxPixels ||
    width > 32768 ||
    height > 32768
  )
    throw Error('Unexpected or oversized raster export')
  return { width, height }
}

// Premultiply before averaging, so transparent backgrounds do not leave
// a dark fringe around small lettering or rounded corners.
function resize(input, stride, crop, width, height) {
  const out = Buffer.alloc(width * height * 4)
  const dx = crop.width / width,
    dy = crop.height / height
  if (dx === 1 && dy === 1) {
    for (let y = 0; y < height; y++) {
      const start = ((crop.top + y) * stride + crop.left) * 4
      out.set(input.subarray(start, start + width * 4), y * width * 4)
    }
    return out
  }
  for (let y = 0; y < height; y++) {
    const top = crop.top + y * dy,
      bottom = Math.min(crop.top + crop.height, crop.top + (y + 1) * dy)
    for (let x = 0; x < width; x++) {
      const left = crop.left + x * dx,
        right = Math.min(crop.left + crop.width, crop.left + (x + 1) * dx)
      let alpha = 0,
        r = 0,
        g = 0,
        b = 0
      for (let sy = Math.floor(top); sy < bottom; sy++) {
        const wy = Math.min(sy + 1, bottom) - Math.max(sy, top)
        for (let sx = Math.floor(left); sx < right; sx++) {
          const p = (sy * stride + sx) * 4
          const weight = wy * (Math.min(sx + 1, right) - Math.max(sx, left)) * input[p + 3]
          alpha += weight
          r += weight * input[p]
          g += weight * input[p + 1]
          b += weight * input[p + 2]
        }
      }
      const p = (y * width + x) * 4
      if (alpha) {
        out[p] = Math.round(r / alpha)
        out[p + 1] = Math.round(g / alpha)
        out[p + 2] = Math.round(b / alpha)
        out[p + 3] = Math.min(255, Math.round(alpha / (dx * dy)))
      }
    }
  }
  return out
}

// File exports require exact dimensions. Unlike an inline MCP preview, do
// not shrink to a message budget or invent pixels above native resolution.
export function exportRaster({ data, meta }, format, width, height) {
  const { width: w, height: h } = checkRaster(data, meta.format)
  if (
    !['PNG', 'JPG'].includes(format) ||
    ![width, height].every((n) => Number.isInteger(n) && n > 0) ||
    width > w ||
    height > h
  )
    throw Error('An exact output requires a higher resolution preset')
  const decoded =
    meta.format === 'PNG'
      ? PNG.sync.read(data)
      : jpeg.decode(data, { useTArray: true, maxResolutionInMP: 24, maxMemoryUsageInMB: 256 })
  if (decoded.width !== w || decoded.height !== h) throw Error('Raster dimensions changed')
  const pixels = resize(decoded.data, w, { left: 0, top: 0, width: w, height: h }, width, height)
  if (format === 'JPG') {
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = pixels[i + 3] / 255
      for (let c = 0; c < 3; c++)
        pixels[i + c] = Math.round(pixels[i + c] * alpha + 255 * (1 - alpha))
      pixels[i + 3] = 255
    }
    return jpeg.encode({ data: pixels, width, height }, 95).data
  }
  return PNG.sync.write({ data: pixels, width, height })
}

export function renderRaster({ data, meta }, { region, scale = 1 } = {}) {
  const { width: w, height: h } = checkRaster(data, meta.format)
  const source = meta.scale
  if (!Number.isFinite(source) || source <= 0 || source > 16) throw Error('Invalid export scale')
  scaleSchema.parse(scale)
  const r = region
    ? cropSchema.parse(region)
    : { x: 0, y: 0, width: w / source, height: h / source }
  const left = Math.max(0, Math.floor(r.x * source)),
    top = Math.max(0, Math.floor(r.y * source))
  const right = Math.min(w, Math.ceil((r.x + r.width) * source)),
    bottom = Math.min(h, Math.ceil((r.y + r.height) * source))
  if (right <= left || bottom <= top) throw Error('Region does not intersect the node')
  const crop = { left, top, width: right - left, height: bottom - top }
  const decoded =
    meta.format === 'PNG'
      ? PNG.sync.read(data)
      : jpeg.decode(data, { useTArray: true, maxResolutionInMP: 24, maxMemoryUsageInMB: 256 })
  if (decoded.width !== w || decoded.height !== h) throw Error('Raster dimensions changed')
  const factor = Math.min(
    scale / source,
    maxEdge / Math.max(crop.width, crop.height),
    Math.sqrt(6e6 / (crop.width * crop.height)),
  )
  let width = Math.max(1, Math.round(crop.width * factor)),
    height = Math.max(1, Math.round(crop.height * factor))
  for (let attempt = 0; attempt < 5; attempt++) {
    const pixels = resize(decoded.data, w, crop, width, height)
    const png = PNG.sync.write({ data: pixels, width, height })
    if (png.length <= maxBytes) {
      const actualScale = (width * source) / crop.width
      return {
        capture: {
          width,
          height,
          sourceScale: source,
          requestedScale: scale,
          actualScale,
          upscaled: width > crop.width || height > crop.height,
          capped: attempt > 0 || factor < scale / source,
          sourceRect: crop,
        },
        image: { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
      }
    }
    width = Math.max(1, Math.floor(width * 0.67))
    height = Math.max(1, Math.floor(height * 0.67))
  }
  throw Error('Request a smaller region')
}
