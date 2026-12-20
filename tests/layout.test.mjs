import test from 'node:test'
import assert from 'node:assert/strict'
import { visibleTree } from '../src/desktop/observed-layers.mjs'
import { inspectorPlan } from '../src/desktop/inspector.mjs'
import { openDesktop } from '../desktop.mjs'

test('the same HTML and JSX patches produce equivalent values and reject lossy edits', () => {
  const plan = inspectorPlan(
    '<div style="padding:10px 20px;background-color:#d8ebbd;border-radius:22px"></div>',
    'html',
    false,
  )
  assert.deepEqual(plan, [
    { property: 'paddingX', value: '20' },
    { property: 'paddingY', value: '10' },
    { property: 'fill', value: 'D8EBBD' },
    { property: 'borderRadius', value: '22' },
  ])
  assert.deepEqual(
    inspectorPlan(
      '<div style={{padding:"10px 20px",backgroundColor:"#d8ebbd",borderRadius:22}} />',
      'jsx',
      false,
    ),
    plan,
  )
  for (const markup of [
    '<div style="gap:10px">hello</div>',
    '<div style="padding: 1em"></div>',
    '<div style="background-color:url(test)"></div>',
    '<div style="padding:2px;padding-inline:3px"></div>',
    '<div style="gap:1px" data-x="a"></div>',
  ]) {
    assert.throws(() => inspectorPlan(markup, 'html', false))
  }
  assert.throws(() => inspectorPlan('<span style={{color:compute()}} />', 'jsx', true))
})

test('same-name parents are matched by the editor position, never inferred from adjacent rows', () => {
  const tree = visibleTree()
  const page = {
    file: 'a',
    page: 'p',
    node: {},
    fields: {},
    layers: ['Frame', 'Frame', 'A', 'B'].map((name, index) => ({
      name,
      index,
      type: index < 2 ? 'unknown' : 'text',
    })),
  }
  const discover = (pos, base) => {
    const open = {
      ...page,
      layers: page.layers.slice(1),
      editingLayerOffset: 0,
      fields: { name: { value: 'Frame' } },
    }
    tree.observe('select_layer', { name: page.layers[pos].name, index: pos }, page, {
      ...page,
      revision: base,
    })
    tree.observe('select_parent', { revision: base }, page, { ...page, revision: base + 1 })
    tree.observe('begin_rename', { revision: base + 1 }, page, { ...open, revision: base + 2 })
    tree.observe('cancel_field', { revision: base + 2 }, open, { ...page, revision: base + 3 })
  }
  assert.deepEqual(tree.relations(page), [])
  discover(3, 1)
  discover(2, 5)
  assert.deepEqual(
    tree.relations(page).map((e) => [e.parent.index, e.child.index]),
    [
      [0, 2],
      [0, 3],
    ],
  )
  assert.equal(tree.relations({ ...page, page: 'p2' }).length, 0)
  assert.equal(tree.relations(page).length, 0)
  discover(2, 9)
  assert.equal(tree.relations({ ...page, layers: page.layers.slice(0, 3) }).length, 0)
})

test('native text placement uses a reviewed toolbar click and allows the first digit in an empty layer', async () => {
  const win = { app: 'process:C:\\Paper\\Paper.exe', id: 555 }
  const head =
    '1 document (文档) Paper Value: https://app.paper.design/file/test/p1 ID: RootWebArea\n2 group (组) ID: root\n'
  const inspector = [
    '6 button (按钮) Text ID: text',
    '7 combo box (组合框) (settable, string) Width Value: Fit ID: width',
    '8 button (按钮) Font style ID: style',
    ...[18, 24, 0].map(
      (v, i) => i + 9 + ' combo box (组合框) (settable, string) Value: ' + v + ' ID: font' + i,
    ),
  ].join('\n')
  const clicks = []
  let body = ''
  const d = await openDesktop(
    {
      get_window_state: async ({ include_screenshot }) => ({
        window: win,
        screenshots: include_screenshot ? [{ id: 'canvas' }] : [],
        accessibility: {
          tree:
            head +
            (clicks.length === 2
              ? '3 text (文本) ' +
                (body || '\u200d') +
                '\n4 group (组)\n5 text (文本) ' +
                body +
                '\n'
              : '') +
            inspector,
        },
      }),
      click: async (a) => clicks.push(a),
      press_key: async (a) => {
        body = a.key
      },
    },
    win,
  )
  const guard = (o) => ({ file: o.file, page: o.page, revision: o.revision })
  try {
    const first = await d.call('get_selection')
    await assert.rejects(d.call('create_text', { ...guard(first), x: 100, y: 100 }))
    const pick = await d.call('choose_tool', {
      ...guard(await d.call('get_selection')),
      mode: 'text',
    })
    assert.equal(clicks[0].element_index, 6)
    const layer = await d.call('create_text', { ...guard(pick.after), x: 100, y: 100 })
    assert.equal(clicks[1].screenshotId, 'canvas')
    assert.equal(layer.after.node.textInEditor, '')
    const result = await d.call('set_text_content', {
      ...guard(layer.after),
      expected: '',
      expectedEditor: '',
      offset: 0,
      literal: '0',
    })
    assert.equal(result.editorMatches, true)
  } finally {
    await d.close()
  }
})
