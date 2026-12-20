import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'
import { renderNode, exportPublic } from '../src/web/public-raster.mjs'

test(
  'isolated node pixels, tile seams, scale, crop, formats and PDF order',
  { timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'paper-raster-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : 'chrome',
      headless: true,
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 160, height: 100 } })
    const path = '/file/test/page'
    await page.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<style>body{background:magenta}#root{transform:scale(.25);overflow:hidden;width:60px;height:30px}</style>
 <div id="root"><div style="transform:translate(400px,600px);overflow:hidden">
 <div data-node-id="a.b@[1]" style="position:absolute;left:43px;top:60px;width:241px;height:147px;background:#f00;display:flex">
 <div data-node-id="blue" style="margin-left:auto;width:100px;height:147px;background:#00f"></div></div></div>
 <div style="position:fixed;background:magenta;inset:0;z-index:10000"></div></div>`,
      }),
    )
    await page.goto('https://app.paper.design' + path)
    const args = { fileId: 'test', pageId: 'page', nodeId: 'a.b@[1]' }
    const render = (changes) => renderNode(page, path, { ...args, ...changes })
    const before = await page.content()
    const png = PNG.sync.read((await render({})).png)
    assert.deepEqual([png.width, png.height], [241, 147])
    for (let y = 0; y < 147; y++)
      for (let x = 0; x < 241; x++) {
        assert.equal(png.data.readUInt32BE((y * 241 + x) * 4), x < 141 ? 0xff0000ff : 0x0000ffff)
      }
    const cropped = PNG.sync.read(
      (await render({ region: { x: 130, y: 90, width: 25, height: 22 }, scale: 2 })).png,
    )
    assert.deepEqual([cropped.width, cropped.height], [50, 44])
    assert.equal(cropped.data.readUInt32BE(21 * 4), 0xff0000ff)
    assert.equal(cropped.data.readUInt32BE(22 * 4), 0x0000ffff)
    assert.equal(await page.content(), before)
    await assert.rejects(render({ nodeId: 'missing' }), /not rendered/)
    await assert.rejects(render({ region: { x: 222, y: 0, width: 30, height: 10 } }), /outside/)
    await assert.rejects(render({ scale: '99999w' }), /scale/)
    const reader = { send: (_, a) => render(a) }
    const nodes = {
      [args.nodeId]: ['png', 'jpg', 'webp', 'avif', 'pdf'].map((format) => ({
        format,
        scale: '120w',
      })),
    }
    const result = await exportPublic(reader, { ...args, nodes }, false, dir)
    for (const file of result.files) {
      const data = await readFile(file.path)
      assert.equal(data.length, file.bytes)
      if (file.format === 'pdf') assert.equal((await PDFDocument.load(data)).getPageCount(), 1)
      else {
        const meta = await sharp(data).metadata()
        assert.deepEqual([meta.width, meta.height], [120, 73])
        assert.equal(meta.format, { jpg: 'jpeg', avif: 'heif' }[file.format] ?? file.format)
      }
    }
    const combined = await exportPublic(
      reader,
      { ...args, nodeIds: ['blue', args.nodeId] },
      true,
      dir,
    )
    const pdf = await PDFDocument.load(await readFile(combined.files[0].path))
    assert.deepEqual(
      pdf.getPages().map((p) => p.getWidth()),
      [75, 180.75],
    )
    await assert.rejects(
      exportPublic(reader, { ...args, nodeIds: ['blue', 'missing'] }, true, dir),
      /not rendered/,
    )
    assert.equal((await readdir(dir)).length, 6)
    const changing = {
      evaluate: page.evaluate.bind(page),
      viewportSize: page.viewportSize.bind(page),
      async screenshot(options) {
        const data = await page.screenshot(options)
        await page.evaluate(
          () => (document.querySelector('[data-node-id=blue]').style.background = 'green'),
        )
        return data
      },
    }
    await assert.rejects(
      renderNode(changing, path, { ...args, region: { x: 0, y: 0, width: 20, height: 10 } }),
      /changed during capture/,
    )
  },
)
