import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { nodeId } from '../src/design/node-id.mjs'
import { openDesktop } from '../desktop.mjs'
import { outputSize } from '../src/export/node-export.mjs'

async function setup(t, { noPreset = [], drift = false, coords = true } = {}) {
  const downloads = await mkdtemp(join(tmpdir(), 'paper-e2e-'))
  const window = { app: 'C:\\Paper.exe' }
  const events = [],
    names = ['Bottom', 'Right', 'Left'],
    positions = [
      [0, 30],
      [20, -30],
      [-20, -30],
    ]
  let i = 0,
    editing = false,
    outputs = 0,
    changed = false
  const tree = () =>
    [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/' +
        (changed ? 'drift' : 'a' + i) +
        ' ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) File',
      '4 text (文本) Pages',
      '5 button (按钮)',
      '6 group (组)',
      '7 text (文本) Test',
      '8 group (组)',
      ...names.map(
        (n, k) =>
          k +
          9 +
          (editing && i === k
            ? ' text field (编辑) (settable, string) Value: ' + n + ' ID: name'
            : ' text (文本) ' + n),
      ),
      '12 button (按钮) What’s new ID: next',
      '13 combo box (组合框) (settable, string) Width Value: ' + (4 + i) + ' ID: w',
      '14 combo box (组合框) (settable, string) Height Value: 3 ID: h',
      ...(coords
        ? [
            '21 text (文本) X',
            '22 text field (编辑) (settable, string) Value: ' + positions[i][0] + ' ID: x',
            '23 text (文本) Y',
            '24 text field (编辑) (settable, string) Value: ' + positions[i][1] + ' ID: y',
          ]
        : []),
      '25 text (文本) Export',
      '26 button (按钮) ID: menu',
      '27 button (按钮)',
      ...(noPreset.includes(i)
        ? []
        : [
            '28 text field (编辑) (disabled) Value: 2x',
            '29 button (按钮) PNG ID: format',
            '30 button (按钮) Export Ctrl + Shift + E',
          ]),
    ].join('\n')
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window, accessibility: { tree: tree() } }),
      click: async ({ element_index: k }) => {
        events.push(k)
        if (k >= 9 && k <= 11) {
          i = k - 9
          return
        }
        assert.equal(k, 30)
        const width = 8 + 2 * i,
          height = 6
        const data = Buffer.alloc(width * height * 4, 0)
        await writeFile(
          join(downloads, names[i] + '@2x (' + ++outputs + ').png'),
          PNG.sync.write({ data, width, height }),
        )
        changed = drift
      },
      press_key: async ({ key }) => {
        events.push(key)
        assert.ok(['Escape', 'Control_L+r'].includes(key))
        editing = key !== 'Escape'
      },
    },
    window,
    { downloads },
  )
  t.after(async () => {
    await d.close()
    await rm(downloads, { recursive: true, force: true })
  })
  const call = (name, a) => d.call(name, a)
  const p = await call('get_selection')
  const ids = names.map((name, k) => nodeId(p, k, 'a' + k))
  async function confirm() {
    let s = await call('get_selection')
    for (const method of ['select_node', 'begin_rename', 'cancel_field']) {
      s = (
        await call(method, {
          revision: s.revision,
          file: s.file,
          page: s.page,
          ...(method === 'select_node' && { nodeId: ids[0] }),
        })
      ).after
    }
    assert.equal(s.nodeReference.nodeId, ids[0])
  }
  async function finish(r) {
    for (let k = 0; k < 14 && r.continueWith; k++) {
      const n = events.length
      r = await call('continue_export', r.continueWith)
      assert.equal(events.length, n + 1)
    }
    return r
  }
  return { ids, events, downloads, confirm, call, finish }
}
test('export multipliers, width, height and short-side aliases never enlarge a source', () => {
  const m = { pixelWidth: 800, pixelHeight: 400, scale: 2 }
  for (const s of ['1x', '400w', '200h', '200p'])
    assert.deepEqual(outputSize(m, s), { width: 400, height: 200, scale: 1 })
  assert.throws(() => outputSize(m, '900w'))
})
test('one confirmed node yields native PNG plus exact PNG and white matte JPEG files with one click', async (t) => {
  const { confirm, call, ids, events, downloads } = await setup(t)
  await confirm()
  const r = await call('export', {
    fileId: 'f',
    pageId: 'p',
    type: 'image',
    nodes: {
      [ids[0]]: [
        { format: 'png', scale: '2x' },
        { format: 'png', scale: '4w' },
        { format: 'jpg', scale: '3p' },
      ],
    },
  })
  assert.equal(r.finished, true)
  assert.equal(r.verified, true)
  assert.equal(events.filter((e) => e === 30).length, 1)
  assert.equal((await readdir(downloads)).length, 3)
  assert.deepEqual(
    r.outputs.map((x) => x.pixelWidth),
    [8, 4, 4],
  )
  assert.equal(r.outputs[0].nodeId, ids[0])
  assert.equal(r.outputs[1].sourceExportId, r.outputs[0].exportId)
  assert.equal(PNG.sync.read(await readFile(r.outputs[1].path)).height, 3)
  assert.ok(jpeg.decode(await readFile(r.outputs[2].path)).data[0] >= 253)
})
test('fresh exports form one PDF ordered by Y then X, verified by page widths', async (t) => {
  const { call, ids, finish, events } = await setup(t)
  const plan = await call('export_combined_pdf', { fileId: 'f', nodeIds: ids })
  assert.deepEqual(events, [])
  assert.equal(plan.prepared, true)
  const r = await finish(plan)
  assert.equal(r.verified, true, r.reason)
  assert.equal(r.rasterized, true)
  assert.deepEqual(
    r.order.map((x) => x.name),
    ['Left', 'Right', 'Bottom'],
  )
  const pdf = await PDFDocument.load(await readFile(r.path))
  assert.deepEqual(
    pdf.getPages().map((p) => p.getWidth()),
    [4.5, 3.75, 3],
  )
  assert.equal(events.length, 12)
  await assert.rejects(call('continue_export', plan.continueWith))
})
test('visible preset scan skips explicit no-preset rows and does not claim full file coverage', async (t) => {
  const { call, events, finish } = await setup(t, { noPreset: [0, 2] })
  const r = await finish(await call('export', { fileId: 'f', nodes: 'nodes-with-exports-only' }))
  assert.equal(r.verified, true, r.reason)
  assert.equal(r.complete, false)
  assert.deepEqual(
    r.outputs.map((x) => x.name),
    ['Right'],
  )
  assert.deepEqual(
    r.skipped.map((x) => x.name),
    ['Bottom', 'Left'],
  )
  assert.equal(events.filter((e) => e === 30).length, 1)
})
test('wrong file, invalid scales, video, mixed arguments, duplicated and stale references send no input', async (t) => {
  const { ids, call, events } = await setup(t)
  const a = { fileId: 'f', nodes: { [ids[0]]: [{ format: 'png', scale: '1x' }] } }
  for (const extra of [
    { fileId: 'bad' },
    { pageId: 'elsewhere' },
    { type: 'video' },
    { format: 'PNG' },
    { nodes: {} },
    { nodes: { [ids[0]]: [{ format: 'png', scale: '0x' }] } },
    { nodes: { [ids[0]]: [{ format: 'pdf', scale: '1x', pdfQuality: 'low' }] } },
  ])
    await assert.rejects(call('export', { ...a, ...extra }))
  await assert.rejects(call('export_combined_pdf', { fileId: 'f', nodeIds: [ids[0], ids[0]] }))
  await assert.rejects(
    call('export_combined_pdf', { fileId: 'f', nodeIds: [ids[0].slice(0, -2) + 'zz'] }),
  )
  const p = await call('export', a)
  await call('cancel_export', { jobId: p.jobId })
  await assert.rejects(call('continue_export', p.continueWith))
  assert.deepEqual(events, [])
})
test('changing selection aborts a batch with no attributed output, no automatic retry', async (t) => {
  const { call, ids, events, finish } = await setup(t, { drift: true })
  const r = await finish(await call('export_combined_pdf', { fileId: 'f', nodeIds: ids }))
  assert.equal(r.stopped, true)
  assert.match(r.reason, /Selection changed/)
  assert.equal(r.sources.length, 0)
  assert.equal(events.length, 4)
})
test('missing position stops a combined job before the first download', async (t) => {
  const { call, ids, events, finish } = await setup(t, { coords: false })
  const r = await finish(await call('export_combined_pdf', { fileId: 'f', nodeIds: ids }))
  assert.match(r.reason, /position/)
  assert.equal(events.includes(30), false)
})
