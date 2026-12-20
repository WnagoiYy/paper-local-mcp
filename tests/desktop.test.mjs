import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, parseDesktop, validatedValue } from '../desktop.mjs'
import { inspectorPatch } from '../src/server/jsx.mjs'
const tree = [
  '1 document (文档) Paper Value: https://app.paper.design/file/demo/p1/node ID: RootWebArea',
  '2 group (组) ID: root',
  '3 text (文本) 示例',
  '4 button (按钮) File',
  '5 text (文本) Pages',
  '6 button (按钮)',
  '7 group (组)',
  '8 text (文本) Page 1',
  '9 group (组)',
  '10 text (文本) Aa',
  '11 text (文本) 示例',
  '12 text (文本) Aa',
  '13 text (文本) 示例',
  '14 button (按钮) What’s new ID: test',
  '15 combo box (组合框) (settable, string) Width Value: 100 ID: w',
  '16 text (文本) Fill',
  '17 combo box (组合框) (settable, string) Value: 123456 ID: c',
  '18 text (文本) Selection colors',
  '19 combo box (组合框) (settable, string) Value: 654321 ID: d',
].join('\n')
test('inspect only visible rows, separate duplicates and ignore palette swatches', () => {
  const p = parseDesktop(tree)
  assert.deepEqual(
    p.layers.map((l) => l.index),
    [11, 13],
  )
  assert.equal(p.fields.fill.index, 17)
  assert.equal(p.pages[0].name, 'Page 1')
  assert.ok(!parseDesktop(tree.replace('16 text (文本) Fill', '16 text (文本) None')).fields.fill)
  assert.throws(() => validatedValue('width', '-1'))
  assert.throws(() => validatedValue('name', 'x\ny'))
  assert.throws(() => inspectorPatch('<div style={{width:run()}} />', false))
  assert.throws(() => inspectorPatch('<div>not a style</div>', false))
  assert.throws(() => inspectorPatch('<div style={{width:3,height:2}}/>', false))
  assert.deepEqual(inspectorPatch('<span style={{fontSize:18}} />', true), {
    property: 'fontSize',
    value: '18',
  })
})
test('desktop MCP requires a fresh page-bound observation for each action', async () => {
  const sent = []
  const win = { app: 'process:C:\\Program Files\\Paper\\Paper.exe', id: 123 }
  const sky = {
    get_window_state: async () => ({ window: win, accessibility: { tree } }),
    set_value: async (x) => sent.push(x),
  }
  const d = await openDesktop(sky, win)
  try {
    const obs = await d.call('get_selection')
    const a = {
      revision: obs.revision,
      file: obs.file,
      page: obs.page,
      property: 'fill',
      expected: '123456',
      value: 'ABCDEF',
    }
    await assert.rejects(d.call('update_styles', { ...a, page: 'wrong' }))
    assert.equal(sent.length, 0)
    const result = await d.call('update_styles', a)
    assert.equal(result.verified, false)
    assert.equal(sent[0].element_index, 17)
    await assert.rejects(d.call('update_styles', a))
    await assert.rejects(
      d.call('update_styles', { ...a, revision: result.after.revision, expected: 'changed' }),
    )
    assert.equal(sent.length, 1)
    const { tools } = await d.client.listTools()
    assert.ok(!tools.some((t) => /paste|clipboard|redo/.test(t.name)))
    const removal = tools.filter((t) => t.name.includes('delete'))
    assert.deepEqual(
      removal.map((t) => t.name),
      ['delete_nodes'],
    )
    assert.deepEqual(removal[0].inputSchema.required, ['fileId', 'nodeIds'])
    assert.equal(removal[0].inputSchema.properties.confirmDelete, undefined)
    const next = tools.find((t) => t.name === 'continue_layers')
    assert.deepEqual(next.inputSchema.properties.confirmDelete.required, [
      'nodeId',
      'name',
      'includingDescendants',
    ])
    await assert.rejects(d.call('delete_nodes', { fileId: obs.file, nodeIds: [] }))
    assert.equal(sent.length, 1)
  } finally {
    await d.close()
  }
})
