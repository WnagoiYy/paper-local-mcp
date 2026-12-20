import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { nodeScreenshot, captureOptions } from '../src/windows/node-screenshot.mjs'
import { z } from 'zod'

const view = { canvasStamp: 'snapshot' }
const target = { index: 2, box: { width: 12, height: 8 }, unit: 2 }
const request = { fileId: 'test', scale: 1 }
const pixels = Buffer.from(
  Array.from({ length: 96 }, (_, i) => [i % 12, Math.floor(i / 12), 100]).flat(),
)
const png = (
  await sharp(pixels, { raw: { width: 12, height: 8, channels: 3 } })
    .png()
    .toBuffer()
).toString('base64')
test('node pixels use logical region coordinates, clip overflow and return MCP PNG', async () => {
  const messages = []
  const result = await nodeScreenshot(
    async (m) => {
      messages.push(m)
      return { status: 'captured', png }
    },
    view,
    target,
    { ...request, scale: 2, region: { x: 2, y: 1, width: 50, height: 2 } },
  )
  assert.deepEqual(messages, [
    { fileId: 'test', op: 'captureVisible', canvasStamp: 'snapshot', index: 2 },
  ])
  const image = result.content[1]
  assert.equal(image.mimeType, 'image/png')
  const { data, info } = await sharp(Buffer.from(image.data, 'base64'))
    .raw()
    .toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height], [8, 4])
  assert.deepEqual([...data.subarray(0, 3)], [4, 2, 100])
  assert.deepEqual([...data.subarray(-3)], [11, 5, 100])
})
test('invalid regions, missing stamp, minimized window and stale dimensions never produce images', async () => {
  const options = z.object(captureOptions)
  assert.equal(options.parse({}).scale, 1)
  assert.throws(() => options.parse({ scale: 3 }))
  assert.throws(() => options.parse({ region: { x: -1, y: 0, width: 1, height: 2 } }))
  const never = () => assert.fail('unexpected capture')
  await assert.rejects(nodeScreenshot(never, {}, target, request), /measurable/)
  await assert.rejects(
    nodeScreenshot(never, view, target, {
      ...request,
      region: { x: 6, y: 0, width: 1, height: 1 },
    }),
    /outside/,
  )
  await assert.rejects(
    nodeScreenshot(async () => ({ status: 'minimized' }), view, target, request),
    /minimized/,
  )
  await assert.rejects(
    nodeScreenshot(
      async () => ({ status: 'captured', png }),
      view,
      { ...target, box: { width: 11, height: 8 } },
      request,
    ),
    /dimensions/,
  )
})
