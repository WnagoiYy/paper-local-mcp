import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'
import {
  bindLibrary,
  compileInstance,
  buildInstance,
  instanceJSX,
} from '../src/desktop/instance.mjs'
const library = (file = 'file', names = ['PageCount', '分页']) =>
  bindLibrary(file, {
    count: names.length,
    menuOpen: false,
    visible: names.map((name, index) => ({ index: index + 30, name })),
  })
const [entry, other] = library().visible
const state = {
  file: 'file',
  page: 'page',
  fields: {},
  components: library(),
  node: {},
  props: { width: 'Fit' },
}
const placed = {
  ...state,
  components: { ...state.components, instance: { name: 'PageCount', reset: null } },
}
const start = { ...state, addPage: 11, layers: [{ name: 'Keep', type: 'unknown' }] }
test('component references bind to the file and distinct visible names, not changing row indexes', () => {
  assert.equal(library('file', ['分页', 'PageCount']).visible[1].componentId, entry.componentId)
  assert.notEqual(library('second').visible[0].componentId, entry.componentId)
  assert.equal(compileInstance(other.jsx).alias, 'Component')
  assert.equal(compileInstance(entry.jsx).componentId, entry.componentId)
  assert.equal(instanceJSX(placed).jsx, entry.jsx)
  for (const panel of [
    library('file', ['PageCount', 'PageCount']),
    bindLibrary('file', { count: 3, visible: [{ name: 'PageCount' }] }),
    bindLibrary('file', { count: 1, visible: [{ name: 'PageCount' }], filtered: true }),
  ])
    assert.equal(panel.visible[0].componentId, undefined)
  assert.throws(() =>
    instanceJSX({
      ...placed,
      components: { ...placed.components, instance: { name: 'PageCount', reset: 42 } },
    }),
  )
})
test('component imports reject arbitrary code, properties, unknown identifiers, slots, multiple tags and non-local paths', () => {
  for (const bad of [
    'alert(1);' + entry.jsx,
    entry.jsx + ';alert(1)',
    entry.jsx.replace(' />', ' value="x" />'),
    entry.jsx.replace(' />', ' {...props} />'),
    entry.jsx.replace(' />', '>ok</PageCount>'),
    entry.jsx.replace('<PageCount', '<Other'),
    entry.jsx + '; <PageCount />',
    entry.jsx.replace('paper:components/', 'https://example.com/'),
    entry.jsx.replace(entry.componentId, 'Ca1'),
    entry.jsx.replace('import PageCount', 'import {PageCount}'),
  ])
    assert.throws(() => compileInstance(bad))
})
test('instance placement checks both the newly selected instance and preservation of existing rows', () => {
  const plan = compileInstance(entry.jsx)
  const begin = () => {
    const g = buildInstance(plan, start)
    assert.equal(g.next().value.op, 'select_panel')
    return g
  }
  assert.throws(() => begin().next({ ...state, components: library('other') }), /unfiltered/)
  const opened = () => {
    const g = begin()
    assert.equal(g.next(state).value.op, 'place_instance')
    return g
  }
  assert.throws(() => opened().next(state), /confirm/)
  const added = () => {
    const g = opened()
    assert.equal(g.next(placed).value.op, 'select_panel')
    return g
  }
  const extra = { name: 'PageCount', type: 'unknown' }
  for (const layers of [[extra], start.layers, [extra, extra, ...start.layers]])
    assert.throws(() => added().next({ ...placed, addPage: 1, layers }), /Layer list/)
  assert.equal(
    added().next({ ...placed, addPage: 1, layers: [extra, ...start.layers] }).value.verified,
    true,
  )
})

test('desktop MCP round-trips the actual component import using one input per inspected step', async () => {
  const win = { app: 'C:\\Paper.exe' }
  const clicks = []
  let tab = 'Components',
    copies = 1
  const tree = () =>
    [
      '1 document (文档) File · Paper Value: https://app.paper.design/file/file/page/instance ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) File',
      '4 tab item (选项卡项目) (selectable) Design ID: ds',
      '5 tab item (选项卡项目) (selectable) Components ID: cs',
      ...(tab === 'Components'
        ? [
            '20 pane (选项卡面板) Components ID: c',
            '21 text (文本) 1 component',
            '30 list item (选项) (selectable) PageCount ID: row',
          ]
        : [
            '6 text (文本) Pages',
            '7 button (按钮)',
            '8 group (组)',
            '9 text (文本) Page',
            '10 group (组)',
            ...Array.from({ length: copies }, (_, i) => 11 + i + ' text (文本) PageCount'),
          ]),
      '40 button (按钮) What’s new ID: end',
      '41 text (文本) PageCount',
      '42 button (按钮) Detach instance ID: detach',
      '43 combo box (组合框) (settable, string) Width Value: Fit ID: width',
    ].join('\n')
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window: win, accessibility: { tree: tree() } }),
      click: async ({ element_index: i }) => {
        clicks.push(i)
        if (i === 30) copies++
        else tab = i === 4 ? 'Design' : 'Components'
      },
    },
    win,
  )
  try {
    let s = await d.call('get_jsx', { asInstance: true })
    const jsx = s.jsx
    assert.equal(jsx, entry.jsx)
    const act = async (op, args) => {
      const r = await d.call(op, { file: s.file, page: s.page, revision: s.revision, ...args })
      s = r.after
      return r
    }
    await assert.rejects(
      act('place_instance', { name: entry.name, index: 31, componentId: entry.componentId }),
      /changed/,
    )
    assert.deepEqual(clicks, [])
    s = await d.call('list_components')
    await act('select_panel', { tab: 'Design' })
    const open = await act('write_jsx', { mode: 'insert', jsx })
    assert.equal(open.next.op, 'place_instance')
    assert.deepEqual(clicks, [4, 5])
    const insert = await act('continue_insert', {
      insertId: open.insertId,
      operation: open.next.op,
    })
    assert.equal(insert.next.op, 'select_panel')
    assert.deepEqual(clicks, [4, 5, 30])
    const result = await act('continue_insert', {
      insertId: open.insertId,
      operation: insert.next.op,
    })
    assert.equal(result.verified, true)
    assert.deepEqual(clicks, [4, 5, 30, 4])
    assert.equal(s.layers.length, 2)
  } finally {
    await d.close()
  }
})
