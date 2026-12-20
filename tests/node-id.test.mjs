import test from 'node:test'
import assert from 'node:assert/strict'
import { nodeReferences } from '../src/design/node-id.mjs'
import { openDesktop, parseDesktop } from '../desktop.mjs'

function tree({ offset = 0, anchor = 'shared', editing = -1 } = {}) {
  return [
    '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/Pa4/' +
      anchor +
      ' ID: RootWebArea',
    '2 group (组) ID: root',
    '3 button (按钮) File',
    '4 text (文本) Pages',
    '5 button (按钮)',
    '6 group (组)',
    '7 text (文本) Test',
    '8 group (组)',
    ...['Frame', 'Other', 'Frame'].map(
      (n, i) =>
        9 +
        i +
        offset +
        (editing === i
          ? ' text field (编辑) (settable, string) Value: ' + n + ' ID: name'
          : ' text (文本) ' + n),
    ),
    '12 button (按钮) What’s new ID: test',
    '13 combo box (组合框) (settable, string) Width Value: 80 ID: w',
  ].join('\n')
}
const state = (revision, opts) => ({ ...parseDesktop(tree(opts)), revision })
function check(
  refs,
  pos = 2,
  { nodeId, offset, editor = pos, anchor = 'shared', final = anchor } = {},
) {
  const start = state(1, { offset, anchor: 'previous' })
  const row = nodeId ? refs.resolve(start, { nodeId }) : start.layers[pos]
  const opened = state(2, { offset, anchor: 'previous' })
  const typing = state(3, { offset, editing: editor, anchor })
  const after = state(4, { offset, anchor: final })
  const first = refs.observe(
    nodeId ? 'select_node' : 'select_layer',
    { ...row, nodeId, revision: 1 },
    start,
    opened,
    row,
  )
  assert.equal(first.next, 'begin_rename')
  const second = refs.observe('begin_rename', { revision: 2 }, opened, typing)
  const result = refs.observe('cancel_field', { revision: 3 }, typing, after)
  return { after, second, result, id: result?.reference?.nodeId }
}
test('two identical names can share an address and a saved ID survives accessibility reindexing', () => {
  const a = check(nodeReferences(), 0),
    b = check(nodeReferences())
  assert.notEqual(a.id, b.id)
  assert.equal(b.result.reference.occurrence, 1)
  const refs = nodeReferences(),
    next = check(refs, 2, { nodeId: b.id, offset: 300 })
  assert.equal(next.id, b.id)
  assert.equal(refs.resolve(next.after, { nodeId: b.id }).index, 311)
  assert.throws(() => refs.requireNode(next.after, a.id))
  refs.requireNode(next.after, b.id)
})
test('do not confirm a wrong row, changed route, or stale file and layer layout', () => {
  const refs = nodeReferences()
  const { after, id } = check(refs)
  for (const diff of [
    { file: 'other' },
    { page: 'Pa5' },
    { layers: after.layers.slice(1) },
    { layers: [after.layers[1], after.layers[0], after.layers[2]] },
  ]) {
    assert.throws(() => refs.resolve({ ...after, ...diff }, { nodeId: id }))
  }
  assert.throws(() => refs.resolve(after, { nodeId: 'shared' }))
  assert.equal(check(refs, 2, { editor: 0 }).second, undefined)
  assert.equal(check(refs, 2, { final: 'other' }).result.matched, false)
  assert.equal(check(refs, 2, { nodeId: id, anchor: 'other' }).result.matched, false)
  assert.equal(refs.current(after), undefined)
})
test('proof expires, is consumed by one command, and does not revive after a change', () => {
  let time = 0
  const refs = nodeReferences(() => time)
  const { after, id } = check(refs)
  time = 45001
  assert.throws(() => refs.requireNode(after, id))
  for (const diff of [
    { addressHint: 'new' },
    { fields: {} },
    { props: { width: '81' } },
    { page: 'other' },
    { layers: [] },
  ]) {
    check(refs)
    assert.equal(refs.current({ ...after, ...diff }), undefined)
    assert.throws(() => refs.requireNode(after, id))
  }
  check(refs)
  refs.observe('move_nodes', { revision: 4 }, after, after)
  assert.throws(() => refs.requireNode(after, id))
})
test('desktop MCP rejects an unconfirmed ID before input and checks it on refreshed reads', async () => {
  let editing = -1,
    anchor = 'previous',
    writes = 0
  const window = { app: 'C:\\Paper.exe' }
  const sky = {
    get_window_state: async () => ({ window, accessibility: { tree: tree({ editing, anchor }) } }),
    click: async ({ element_index }) => assert.equal(element_index, 11),
    press_key: async ({ key }) => {
      editing = key === 'Escape' ? -1 : 2
      anchor = 'shared'
    },
    set_value: async () => {
      writes++
    },
  }
  const d = await openDesktop(sky, window)
  try {
    let s = await d.call('get_selection')
    const act = async (name, args = {}) => {
      const result = await d.call(name, {
        file: s.file,
        page: s.page,
        revision: s.revision,
        ...args,
      })
      s = result.after
      return result
    }
    const { id } = check(nodeReferences())
    const style = { nodeId: id, property: 'width', expected: '80', value: '90' }
    await assert.rejects(act('update_styles', style), /confirm/)
    assert.equal(writes, 0)
    s = await d.call('get_selection')
    await act('select_node', { nodeId: id })
    await act('begin_rename')
    assert.equal((await act('cancel_field')).nodeCheck.reference.nodeId, id)
    s = await d.call('get_node_info', { nodeId: id })
    assert.equal(s.nodeReference.nodeId, id)
    anchor = 'other'
    await assert.rejects(d.call('get_computed_styles', { nodeId: id }), /confirm/)
    assert.equal(writes, 0)
  } finally {
    await d.close()
  }
})
