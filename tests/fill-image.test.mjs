import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {
  imagePanel,
  readAsset,
  readWebAsset,
  originalImage,
  registerPreview,
  imageSelection,
  inspectorImage,
} from '../src/export/fill-image.mjs'
import { openDesktop } from '../desktop.mjs'

const originalUrl = 'https://app.paper.design/file-assets/example/picture.png'
const source = { originalUrl, width: 240, height: 120 }
const png = await sharp({
  create: { width: 240, height: 120, channels: 4, background: '#ffffff00' },
})
  .png()
  .toBuffer()
const response = (data = png, mime = 'image/png', headers = {}) =>
  new Response(data, { headers: { 'content-type': mime, ...headers } })
const section = [
  '21 text (文本) Fill',
  '22 button (按钮) Edit',
  '23 hyperlink (链接) Image Value: ' + originalUrl,
  '24 button (按钮) 240×120',
  '25 text (文本) Outline',
]
test('web image reads require the same Paper file and recover the asset dimensions from bytes', async () => {
  let calls = 0
  const request = async (url, options) => {
    calls++
    assert.equal(url, originalUrl)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    return response()
  }
  await assert.rejects(readWebAsset(originalUrl, 'another', request), /different file/)
  await assert.rejects(readWebAsset(originalUrl + '?signed=yes', 'example', request))
  assert.equal(calls, 0)
  const result = await readWebAsset(originalUrl, 'example', request)
  assert.deepEqual([result.width, result.height], [240, 120])
  assert.deepEqual(result.bytes, png)
  assert.equal(calls, 1)
})
test('the inspector exposes dimensions and identifies only a single image in Fill', () => {
  assert.deepEqual(imagePanel(section), { ...source, index: 23 })
  assert.equal(imagePanel(section.slice(1)), undefined)
  assert.equal(imagePanel([...section.slice(0, 2), section[4], section[2], section[3]]), undefined)
  assert.equal(imagePanel([...section.slice(0, 4), ...section.slice(2)]).unsupported, true)
  assert.equal(imagePanel(section.filter((l) => !l.includes('240×120'))).unsupported, true)
})
test('only direct Paper files are fetched, with bounded bytes, matching MIME and validated dimensions', async () => {
  let calls = 0
  const request = async (url, o) => {
    calls++
    assert.equal(url, originalUrl)
    assert.equal(o.credentials, 'omit')
    assert.equal(o.redirect, 'error')
    assert.equal(o.referrerPolicy, 'no-referrer')
    return response()
  }
  for (const url of [
    'http://example.org/a.png',
    originalUrl + '?x=1',
    originalUrl.replace('/example/', '/../'),
    originalUrl.replace('app.paper.design', 'app.paper.design.other.org'),
    originalUrl.replace('.png', '.svg'),
  ])
    await assert.rejects(readAsset({ ...source, originalUrl: url }, request))
  await assert.rejects(readAsset({ ...source, width: 10000, height: 10000 }, request))
  assert.equal(calls, 0)
  const got = await readAsset(source, request)
  assert.deepEqual(Buffer.from(originalImage(got).image.data, 'base64'), png)
  assert.equal(
    originalImage({ ...got, bytes: Buffer.alloc(4 * 1024 * 1024 + 1) }).previewOmitted,
    true,
  )
  await assert.rejects(readAsset({ ...source, height: 121 }, request), /dimensions/)
  await assert.rejects(
    readAsset(source, async () => response(png, 'image/webp')),
    /format/,
  )
  await assert.rejects(
    readAsset(source, async () => response(png, 'image/png', { 'content-length': '50000000' })),
    /24 MiB/,
  )
  await assert.rejects(
    readAsset(source, async () => response(Buffer.alloc(24 * 1024 * 1024 + 1))),
    /24 MiB/,
  )
  await assert.rejects(readAsset(source, async () => response(png, 'text/html')))
  await assert.rejects(readAsset(source, async () => new Response(null, { status: 302 })))
})
test('JPEG preview has its own bounded geometry, original URL and correct response type', async () => {
  let call
  const count = registerPreview(
    {
      registerTool(name, info, callback) {
        assert.equal(name, 'get_fill_image')
        call = callback
      },
    },
    async () => response(),
  )
  const r = await call({ ...source, maxEdge: 128 })
  const meta = JSON.parse(r.content[0].text)
  assert.equal(meta.originalUrl, source.originalUrl)
  assert.equal(meta.width, 240)
  const check = await sharp(Buffer.from(r.content[1].data, 'base64')).metadata()
  assert.deepEqual([check.format, check.width, check.height], ['jpeg', 128, 64])
  assert.equal(count(), 1)
})
test('stale equal-size image links, page drift and expired confirmations do not authorize reads', () => {
  let t = 0
  const guard = imageSelection(() => t)
  const row = { index: 1, name: 'Example' }
  const text = {
    file: 'f',
    page: 'p',
    node: {},
    layers: [row],
    fields: {},
    props: {},
    components: {},
  }
  const image = { ...text, [inspectorImage]: source }
  guard.observe('select_layer', row, image, image)
  assert.throws(() => guard.check(image))
  guard.observe('select_layer', row, text, image)
  assert.equal(guard.check(image), source)
  assert.throws(() => guard.check({ ...image, page: 'other' }))
  guard.observe('select_layer', row, text, image)
  t = 45001
  assert.throws(() => guard.check(image))
})
test('desktop MCP checks an exact selected row before fetching and rechecks after reading', async () => {
  let image = false,
    editing = false,
    hits = 0,
    drift = false
  const window = { app: 'C:\\Paper.exe' }
  const tree = () =>
    [
      '1 document (文档) File · Paper Value: https://app.paper.design/file/f/p/a ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) File',
      '4 text (文本) Pages',
      '5 button (按钮)',
      '6 group (组)',
      '7 text (文本) Page',
      '8 group (组)',
      '9 text (文本) Other',
      editing
        ? '10 text field (编辑) (settable, string) Value: Photo ID: name'
        : '10 text (文本) Photo',
      '11 button (按钮) What’s new ID: test',
      '12 combo box (组合框) (settable, string) Width Value: 80 ID: w',
      ...(image ? section : []),
    ].join('\n')
  const d = await openDesktop(
    {
      get_window_state: async ({ include_screenshot }) => ({
        window,
        accessibility: { tree: tree() },
        screenshots: include_screenshot ? [{ id: 'current' }] : [],
      }),
      click: async (a) => {
        assert.equal(a.screenshotId, 'current')
        image = true
      },
      press_key: async (a) => {
        editing = a.key !== 'Escape'
      },
    },
    window,
    {
      assetRequest: async () => {
        hits++
        if (drift) image = false
        return response()
      },
    },
  )
  try {
    let s = await d.call('get_selection')
    assert.equal((await d.call('get_fill_image')).available, false)
    const act = async (name, args = {}) => {
      const r = await d.call(name, { file: s.file, page: s.page, revision: s.revision, ...args })
      s = r.after
      return r
    }
    const row = { index: 10, name: 'Photo', labelPoint: { x: 80, y: 421 } }
    s = await d.call('get_selection')
    await assert.rejects(act('select_layer', row), /screenshot/)
    assert.equal(hits, 0)
    s = await d.call('get_screenshot')
    await act('select_layer', row)
    assert.deepEqual(s.node.imageFill, { width: 240, height: 120 })
    assert.ok(!JSON.stringify(s).includes(originalUrl))
    await act('begin_rename')
    const closed = await act('cancel_field')
    assert.equal(closed.nodeCheck.matched, true)
    const nodeId = s.nodeReference.nodeId
    const result = await d.call('get_fill_image', { fileId: s.file, nodeId })
    assert.equal(result.fileId, s.file)
    assert.equal(result.nodeId, nodeId)
    assert.equal(result.available, true)
    assert.equal(result.originalUrl, originalUrl)
    assert.deepEqual(Buffer.from(result.image.data, 'base64'), png)
    assert.equal(hits, 1)
    drift = true
    await assert.rejects(d.call('get_fill_image', { nodeId }), /not confirmed/)
    await assert.rejects(d.call('get_fill_image', { fileId: 'wrong', nodeId }), /active fileId/)
    assert.equal(hits, 2)
  } finally {
    await d.close()
  }
})
