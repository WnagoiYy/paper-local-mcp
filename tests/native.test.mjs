import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, PDFName } from 'pdf-lib'
import { parse } from '@babel/parser'
import { openDesktop, parseDesktop } from '../desktop.mjs'
import { unicodeMap, pdfText } from '../src/export/pdf-text.mjs'
import { collectExport } from '../src/export/native-export.mjs'
const head =
  '1 document (文档) Paper Value: https://app.paper.design/file/demo/p1/n1 ID: RootWebArea\n2 group (组) ID: root\n'
const win = { app: 'process:C:\\Paper\\Paper.exe', id: 234 }
test('page and layer name editors are never interchangeable', () => {
  const tree =
    head +
    [
      '3 text (文本) Pages',
      '4 button (按钮)',
      '5 image (图形)',
      '6 group (组)',
      '7 text (文本) Page 1',
      '8 text field (编辑) (settable, string) Value: 纸张',
      '9 group (组)',
      '10 text (文本) 标题',
      '11 button (按钮) What’s new ID: bottom',
    ].join('\n')
  const p = parseDesktop(tree)
  assert.equal(p.addPage, 4)
  assert.equal(p.fields.pageName.value, '纸张')
  assert.equal(p.fields.name, undefined)
  const layer = parseDesktop(
    tree
      .replace('8 text field (编辑) (settable, string) Value: 纸张', '8 text (文本) 纸张')
      .replace('10 text (文本) 标题', '10 text field (编辑) (settable, string) Value: 标题'),
  )
  assert.equal(layer.fields.pageName, undefined)
  assert.equal(layer.fields.name.value, '标题')
})
const theme =
  head +
  [
    '3 pane (选项卡面板) Theme ID: tab',
    '4 text (文本) 1 token',
    '5 button (按钮) ID: search',
    '6 image (图形)',
    '7 button (按钮) ID: add',
    '8 image (图形)',
    '9 group (组)',
    '10 group (组) ID: theme-token-t:1-0',
    '11 text (文本) color-day',
  ].join('\n')
const color =
  theme +
  '\n' +
  [
    '12 window (对话框) Secondary Actions: Raise',
    '13 text (文本) Color',
    '14 text field (编辑) (settable, string) Name Description: color-red Value: color-day',
    '15 combo box (组合框) (settable, string) Value Value: FF00AA',
    '16 combo box (组合框) (settable, string) Color opacity Value: 100% ID: opacity',
  ].join('\n')
const args = (o) => ({ revision: o.revision, file: o.file, page: o.page })
test('text input requires a reviewed selection or a confirmed caret and compares the observed result', async () => {
  let body = '云海',
    selected = '海',
    sent = []
  const d = await openDesktop(
    {
      get_window_state: async () => ({
        window: win,
        accessibility: {
          selected_text: selected,
          tree:
            head +
            [
              '3 text (文本) ' + body,
              '4 group (组)',
              '5 text (文本) ' + body,
              '6 button (按钮) Toolbar',
              '7 combo box (组合框) (settable, string) Width Value: 100 ID: w',
              '8 button (按钮) Font style ID: f',
              '9 combo box (组合框) (settable, string) Value: 18 ID: size',
              '10 combo box (组合框) (settable, string) Value: 24 ID: height',
              '11 combo box (组合框) (settable, string) Value: 0% ID: spacing',
            ].join('\n'),
        },
      }),
      press_key: async ({ key }) => {
        sent.push(key)
        body = body.slice(0, body.length - selected.length) + key
        selected = ''
      },
    },
    win,
  )
  try {
    const before = await d.call('get_node_info')
    const first = await d.call('set_text_content', {
      ...args(before),
      expected: '海',
      literal: 'a',
    })
    assert.equal(first.editorMatches, true)
    await assert.rejects(
      d.call('set_text_content', { ...args(first.after), expected: '', literal: 'b' }),
    )
    const second = await d.call('set_text_content', {
      ...args(await d.call('get_selection')),
      expected: '',
      expectedEditor: '云a',
      offset: 2,
      literal: 'b',
    })
    assert.equal(second.editorMatches, true)
    assert.equal(second.after.node.textInEditor, '云ab')
    assert.deepEqual(sent, ['a', 'b'])
  } finally {
    await d.close()
  }
})
test('get_tokens checks file and visible values with full variable globs, alpha and Tailwind names', async (t) => {
  let tree = theme
  const d = await openDesktop(
    { get_window_state: async () => ({ window: win, accessibility: { tree } }) },
    win,
  )
  t.after(() => d.close())
  const read = (args = {}) => d.call('get_tokens', { fileId: 'demo', ...args })
  await assert.rejects(read({ fileId: 'other' }), /fileId/)
  const closed = await read({ inspectAll: false })
  assert.equal(closed.unresolved.length, 1)
  assert.deepEqual(closed.tokens, [])
  tree = color
  const r = await read({ namePattern: '--COLOR-d*', format: 'css', types: ['color'] })
  assert.equal(r.tokens[0].value, '#FF00AA')
  assert.match(r.css, /--color-day: #FF00AA;/)
  assert.equal(r.complete, false)
  assert.deepEqual((await read({ types: ['radius'] })).tokens, [])
  assert.deepEqual((await read({ namePattern: 'day' })).tokens, [])
  tree = color.replace('100%', '50%').replaceAll('color-day', 'brand')
  assert.match(
    (await read({ format: 'tailwind' })).tailwind,
    /@theme \{\s+--color-brand: #FF00AA80;/,
  )
  tree = tree.replace('50%', 'unknown')
  assert.equal((await read()).unresolved.length, 1)
  tree = color.replaceAll('color-day', 'bad; name')
  assert.equal((await read({ format: 'css' })).css.includes('bad'), false)
})
test('Theme panel distinguishes a native token dialog from the Fill inspector', async () => {
  assert.equal(parseDesktop(theme).panels.createButton, 7)
  const c = parseDesktop(color)
  assert.equal(c.panels.tokens[0].rowKey, 't:1-0')
  assert.equal(c.panels.colorEditor.name.value, 'color-day')
  assert.equal(c.props.fill, undefined)
  assert.equal(c.fields.fill, undefined)
  const calls = []
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window: win, accessibility: { tree: color } }),
      set_value: async (a) => calls.push(a),
    },
    win,
  )
  try {
    const request = {
      ...args(await d.call('get_tokens')),
      expectedName: 'color-day',
      expectedHex: 'FF00AA',
      field: 'color',
      value: '#ABCDEF',
    }
    await assert.rejects(d.call('set_tokens', { ...request, expectedHex: '123456' }))
    await assert.rejects(d.call('set_tokens', request))
    await d.call('set_tokens', { ...request, ...args(await d.call('get_tokens')) })
    assert.deepEqual(calls, [{ window: win, element_index: 15, value: 'ABCDEF' }])
  } finally {
    await d.close()
  }
})
test('Font style lists do not become layer names or family metadata', () => {
  const state = parseDesktop(
    head +
      '3 combo box (组合框) (settable, string) Search font styles Description: Search font styles ID: f\n4 list item (选项) (selectable) Thin Italic ID: item',
  )
  assert.deepEqual(state.panels.fontStyles, [{ index: 4, name: 'Thin Italic' }])
  assert.equal(state.node, null)
  assert.deepEqual(state.layers, [])
})
const exportTree =
  head +
  [
    '3 combo box (组合框) (settable, string) Width Value: 540 ID: w',
    '4 combo box (组合框) (settable, string) Height Value: 190 ID: h',
    '5 text (文本) Export',
    '6 button (按钮) ID: menu',
    '7 button (按钮)',
    '8 text field (编辑) (disabled) Value: 1x',
    '9 button (按钮) PDF ID: format',
    '10 button (按钮) Export Ctrl + Shift + E',
  ].join('\n')
async function fixture() {
  const doc = await PDFDocument.create(),
    page = doc.addPage([405, 142.5]),
    ctx = doc.context
  const cmap = ctx.register(
    ctx.flateStream('2 beginbfchar\n<0001> <65E5>\n<0002> <51FA>\nendbfchar'),
  )
  const font = ctx.register(
    ctx.obj({
      Type: 'Font',
      Subtype: 'Type0',
      Encoding: 'Identity-H',
      BaseFont: 'AAAAAA+Example',
      ToUnicode: cmap,
    }),
  )
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font } }))
  page.node.set(
    PDFName.of('Contents'),
    ctx.register(
      ctx.flateStream(
        'q .75 0 0 -.75 0 142.5 cm 1 .7725 .4471 rg BT /F1 18 Tf 1 0 0 -1 32 148 Tm <00010002> Tj ET Q',
      ),
    ),
  )
  return doc.save()
}
test('PDF text reconstruction handles Chinese, skips unsupported input, and decodes ranges', async () => {
  assert.equal(unicodeMap('1 beginbfrange <002A> <002C> <0044> endbfrange').get(44), 'F')
  await assert.rejects(pdfText(Buffer.from('not pdf')))
  const doc = await PDFDocument.create()
  doc.addPage()
  await assert.rejects(pdfText(await doc.save()))
  const { runs } = await pdfText(await fixture())
  assert.deepEqual(runs, [
    { text: '日出', x: 32, baselineY: 148, fontSize: 18, pdfFont: 'Example', color: '#FFC572' },
  ])
})
test('native export verifies a unique new file, returns scoped JSX and copies PDF pages', async () => {
  const downloads = await mkdtemp(join(tmpdir(), 'paper-export-'))
  const data = await fixture()
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window: win, accessibility: { tree: exportTree } }),
      click: async (a) => {
        assert.equal(a.element_index, 10)
        await writeFile(join(downloads, 'Test (1).pdf'), data)
      },
    },
    win,
    { downloads },
  )
  try {
    await writeFile(join(downloads, 'Test.pdf'), data)
    const o = await d.call('get_selection')
    assert.equal(o.exportSettings.format, 'PDF')
    await assert.rejects(d.call('export', { ...args(o), name: '../Test', format: 'PDF', scale: 1 }))
    const result = await d.call('export', { ...args(o), name: 'Test', format: 'PDF', scale: 1 })
    assert.equal(result.verified, true)
    assert.match(result.output.path, /Test \(1\).pdf$/)
    const exportId = result.output.exportId
    const partial = await d.call('export_jsx', { exportId })
    assert.equal(partial.partial, true)
    assert.equal(partial.runs[0].text, '日出')
    parse(partial.jsx, { plugins: ['jsx'] })
    await assert.rejects(d.call('get_screenshot', { exportId }))
    const combined = await d.call('export_combined_pdf', { ids: [exportId, exportId] })
    assert.equal((await PDFDocument.load(await readFile(combined.path))).getPageCount(), 2)
    assert.equal(await collectExport(downloads, 'Test', 'PDF', [], 1), null)
  } finally {
    await d.close()
    await rm(downloads, { recursive: true, force: true })
  }
})
