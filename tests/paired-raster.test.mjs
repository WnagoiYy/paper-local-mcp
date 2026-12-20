import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { PNG } from 'pngjs'
import { publicReader } from '../src/web/public-page.mjs'
import { editorOperation } from '../browser/editor.js'
import { pairedRaster } from '../src/web/paired-raster.mjs'

const fileId = '01M9XS72MBY0PWN3VYW0WG7GQT',
  pageId = 'Pa1'
const path = '/file/' + fileId + '/' + pageId
test('paired raster rejects foreign data and invalid hierarchy before starting Chromium', async () => {
  const args = { fileId, pageId, nodeId: 'a' }
  const reader = (packet) =>
    pairedRaster({ documentId: () => 'doc', send: async () => packet }).send('get_screenshot', args)
  const root = { parent: null, br: false, style: { display: 'block' } }
  await assert.rejects(reader({ ...args, fileId: 'wrong', rows: [root] }), /target changed/)
  await assert.rejects(reader({ ...args, rows: [root, { parent: 1, text: 'a' }] }), /hierarchy/)
  await assert.rejects(
    reader({
      ...args,
      rows: [{ ...root, style: { 'background-image': 'url(https://example.com)' } }],
    }),
  )
})

test(
  'compare offline reconstruction to the live public node in isolation',
  { skip: process.env.PAPER_PUBLIC_TEST !== '1', timeout: 90000 },
  async (t) => {
    let browser
    const live = publicReader(
      'https://app.paper.design' + path,
      async () =>
        (browser = await chromium.launch({
          channel: process.platform === 'win32' ? 'msedge' : 'chrome',
          headless: true,
        })),
    )
    t.after(() => live.close())
    const found = await live.send('find_nodes', { fileId, pageId, textValue: '*library*' })
    const leaf = found.nodes.find((n) => n.parentId && n.id.includes('.'))
    assert.ok(leaf)
    const page = browser.contexts()[0].pages()[0]
    const offline = pairedRaster({
      documentId: () => 'test',
      send: (method, args) => page.evaluate(editorOperation, { path, method, args }),
    })
    for (const nodeId of [leaf.id, leaf.parentId]) {
      const args = { fileId, pageId, nodeId }
      const original = PNG.sync.read((await live.send('get_screenshot', args)).png)
      const reconstructed = PNG.sync.read((await offline.send('get_screenshot', args)).png)
      assert.deepEqual(
        [reconstructed.width, reconstructed.height],
        [original.width, original.height],
      )
      let diff = 0,
        ink = 0
      for (let i = 0; i < original.data.length; i += 4) {
        if (original.data[i + 3]) ink++
        if (original.data.readUInt32BE(i) !== reconstructed.data.readUInt32BE(i)) diff++
      }
      console.log({ nodeId, width: original.width, height: original.height, ink, diff })
      assert.ok(ink > 0)
      assert.equal(diff, 0)
      assert.ok(reconstructed.data.some((v, i) => i % 4 === 3 && v))
    }
  },
)
