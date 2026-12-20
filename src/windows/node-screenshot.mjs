import { z } from 'zod'
import sharp from 'sharp'

export const captureOptions = {
  scale: z.number().min(0.5).max(2).default(1),
  region: z
    .object({
      x: z.number().finite().nonnegative(),
      y: z.number().finite().nonnegative(),
      width: z.number().finite().positive(),
      height: z.number().finite().positive(),
    })
    .strict()
    .optional(),
}

export async function nodeScreenshot(send, s, target, args, candidate) {
  const { index, box, unit } = target
  if (!s.canvasStamp || !box || !unit || !Number.isInteger(index) || index < 0)
    throw Error('No measurable visible canvas node')
  const { region, scale } = args
  const left = region ? Math.floor(region.x * unit) : 0
  const top = region ? Math.floor(region.y * unit) : 0
  const width =
    (region ? Math.min(box.width, Math.ceil((region.x + region.width) * unit)) : box.width) - left
  const height =
    (region ? Math.min(box.height, Math.ceil((region.y + region.height) * unit)) : box.height) - top
  if (!(width > 0 && height > 0)) throw Error('Region outside the measured node')
  const response = await send({
    op: 'captureVisible',
    fileId: args.fileId,
    canvasStamp: s.canvasStamp,
    index,
  })
  if (response.status === 'minimized')
    throw Error('Restore the minimized Paper window to capture a node')
  if (response.status !== 'captured' || typeof response.png !== 'string')
    throw Error('No Paper window image')
  const image = sharp(Buffer.from(response.png, 'base64'), { limitInputPixels: 4000000 })
  const meta = await image.metadata()
  if (meta.format !== 'png' || meta.width !== box.width || meta.height !== box.height)
    throw Error('Node image dimensions changed')
  const ratio = Math.min(scale / unit, 2048 / width, 2048 / height)
  const result = await image
    .extract({ left, top, width, height })
    .resize(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)), {
      fit: 'fill',
    })
    .png()
    .toBuffer({ resolveWithObject: true })
  if (result.data.length > 5000000) throw Error('Request a smaller region')
  const stats = await sharp(result.data).stats()
  if (stats.channels.slice(0, 3).every((c) => c.max === 0))
    throw Error('Black window capture cannot be verified')
  const details = {
    width: result.info.width,
    height: result.info.height,
    canvasCandidate: candidate,
    source: 'Paper window crop',
    scope:
      'Visible pixels only. Paper controls, selection outlines and overlapping layers may be present. Scale is estimated from zoom and DPI.',
  }
  return {
    content: [
      { type: 'text', text: JSON.stringify(details) },
      { type: 'image', mimeType: 'image/png', data: result.data.toString('base64') },
    ],
  }
}
