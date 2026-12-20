import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { renderRaster, checkRaster } from '../src/export/node-raster.mjs'
import { openDesktop } from '../desktop.mjs'

const decode = (r) => PNG.sync.read(Buffer.from(r.image.data, 'base64'))
function raster(width = 8, height = 6) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([x * 20, y * 30, 100, 255], (y * width + x) * 4)
  return { data: PNG.sync.write({ width, height, data }), meta: { format: 'PNG', scale: 2 } }
}
test('1x coordinates clip to native bounds and 2x crop keeps the exact original pixels', () => {
  const input = raster()
  const r = renderRaster(input, { region: { x: 2, y: 1, width: 10, height: 10 }, scale: 2 })
  assert.deepEqual(r.capture.sourceRect, { left: 4, top: 2, width: 4, height: 4 })
  const pixels = decode(r)
  assert.deepEqual([...pixels.data.subarray(0, 4)], [80, 60, 100, 255])
  assert.deepEqual([...pixels.data.subarray(-4)], [140, 150, 100, 255])
  const v = renderRaster(input, { scale: 0.5, region: { x: -1, y: -1, width: 3, height: 3 } })
  assert.equal(v.capture.width, 1)
  assert.deepEqual([...decode(v).data], [30, 45, 100, 255])
  assert.throws(
    () => renderRaster(input, { region: { x: 4, y: 0, width: 2, height: 2 } }),
    /intersect/,
  )
  assert.throws(() => renderRaster(input, { scale: 3 }))
  assert.throws(() => checkRaster(input.data, 'JPG'))
})
test('scaled transparency is alpha weighted, source pixel limits apply and JPEG converts to PNG', () => {
  const rgba = { width: 2, height: 1, data: Buffer.from([255, 60, 30, 255, 0, 0, 200, 0]) }
  const r = renderRaster({ data: PNG.sync.write(rgba), meta: { format: 'PNG', scale: 2 } })
  assert.deepEqual([...decode(r).data], [255, 60, 30, 128])
  const j = renderRaster(
    { data: jpeg.encode(rgba).data, meta: { format: 'JPG', scale: 1 } },
    { scale: 2 },
  )
  assert.equal(j.image.mimeType, 'image/png')
  assert.equal(j.capture.upscaled, true)
  assert.equal(decode(j).width, 4)
  const large = raster(4500, 2)
  assert.equal(renderRaster(large, { scale: 2 }).capture.width, 4096)
  const malformed = Buffer.from(large.data)
  malformed.writeUInt32BE(50000, 16)
  assert.throws(() => checkRaster(malformed, 'PNG'))
})
async function fixture(t, { drift = false } = {}) {
  const downloads = await mkdtemp(join(tmpdir(), 'paper-node-export-'))
  const window = { app: 'C:\\Paper.exe' }
  const data = raster().data
  let editing = false,
    anchor = 'paper',
    clicks = 0
  const tree = () =>
    [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/' +
        anchor +
        ' ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) File',
      '4 text (文本) Pages',
      '5 button (按钮)',
      '6 group (组)',
      '7 text (文本) Test',
      '8 group (组)',
      editing
        ? '9 text field (编辑) (settable, string) Value: Chip ID: name'
        : '9 text (文本) Chip',
      '12 button (按钮) What’s new ID: test',
      '13 combo box (组合框) (settable, string) Width Value: 4 ID: w',
      '14 combo box (组合框) (settable, string) Height Value: 3 ID: h',
      '15 text (文本) Export',
      '16 button (按钮) ID: menu',
      '17 button (按钮)',
      '18 text field (编辑) (disabled) Value: 2x',
      '19 button (按钮) PNG ID: format',
      '20 button (按钮) Export Ctrl + Shift + E',
    ].join('\n')
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window, accessibility: { tree: tree() } }),
      click: async ({ element_index }) => {
        if (element_index === 9) return
        assert.equal(element_index, 20)
        clicks++
        await writeFile(join(downloads, 'Chip@2x (' + clicks + ').png'), data)
        if (drift) anchor = 'other'
      },
      press_key: async ({ key }) => {
        editing = key === 'Control_L+r'
      },
    },
    window,
    { downloads },
  )
  t.after(async () => {
    await d.close()
    await rm(downloads, { recursive: true, force: true })
  })
  let p = await d.call('get_selection')
  async function confirm() {
    p = await d.call('get_selection')
    for (const name of ['select_layer', 'begin_rename', 'cancel_field']) {
      const r = await d.call(name, {
        file: p.file,
        page: p.page,
        revision: p.revision,
        ...(name === 'select_layer' ? { index: 9, name: 'Chip' } : {}),
      })
      p = r.after
    }
    return { fileId: p.file, nodeId: p.nodeReference.nodeId }
  }
  return { d, confirm, clicks: () => clicks }
}
test('real MCP session checks file and node, reuses one raster and never authorizes a second input', async (t) => {
  const { d, confirm, clicks } = await fixture(t)
  const a = await confirm()
  await assert.rejects(d.call('get_screenshot', { ...a, fileId: 'bad' }), /fileId/)
  assert.equal(clicks(), 0)
  await confirm()
  const result = await d.call('get_screenshot', a)
  assert.equal(result.verified, true)
  assert.equal(result.capture.width, 4)
  assert.equal(decode(result).height, 3)
  assert.equal(clicks(), 1)
  const exportId = result.output.exportId
  const cropped = await d.call('get_screenshot', {
    exportId,
    scale: 2,
    region: { x: 1, y: 0, width: 3, height: 1 },
  })
  assert.equal(decode(cropped).width, 6)
  assert.equal(decode(await d.call('get_screenshot', { exportId })).width, 8)
  const mod = await d.call('export_jsx', a)
  assert.match(mod.code, /default function Chip/)
  await assert.rejects(d.call('get_screenshot', a), /confirm/)
  assert.equal(clicks(), 1)
})
test('a changed selection after export does not return bytes or cache a screenshot', async (t) => {
  const { d, confirm, clicks } = await fixture(t, { drift: true })
  const r = await d.call('get_screenshot', await confirm())
  assert.equal(clicks(), 1)
  assert.equal(r.verified, false)
  assert.equal(r.image, undefined)
  assert.equal(r.output, undefined)
  assert.match(r.warning, /Selection changed/)
})
