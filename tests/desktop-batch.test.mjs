import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { batchResult } from '../src/desktop/desktop-batch.mjs'
import { searchObservations } from '../src/desktop/desktop-search.mjs'
import { compileInsert } from '../src/desktop/insert.mjs'

const ref = (i) => 'ui1.shared.' + i + '.' + 'a'.repeat(32)
const state = { file: 'f', page: 'p', revision: 17 }
function pair() {
  const root = {
    id: ref(0),
    at: 10,
    row: { name: 'PageCount', index: 9 },
    instance: 'PageCount',
    props: {
      x: '373',
      y: '-87',
      width: 'Fit',
      height: 'Fit',
      gap: '8',
      borderRadius: '24',
      paddingX: '14',
      paddingY: '6',
      fill: 'D8EBBD',
    },
  }
  const child = {
    id: ref(1),
    at: 12,
    row: { name: '7', index: 10 },
    kind: 'text',
    text: '7',
    props: { fontSize: '20', lineHeight: '28', fill: '000000' },
  }
  return {
    root,
    child,
    read: (name, args = {}) =>
      batchResult(
        name,
        state,
        { nodeIds: [ref(0)], ...args },
        [root, child],
        [{ parent: root.row, child: child.row }],
      ),
  }
}
test('same-address instance and label have separate styles and inline JSX survives insert preflight', () => {
  const { read, child } = pair()
  const args = { nodeIds: [ref(1), ref(0), ref(1), ref(3)] }
  const data = read('get_node_info', args)
  assert.deepEqual(data.notFound, [ref(3)])
  assert.equal(data.nodes.length, 2)
  assert.equal(data.nodes[0].parentId, ref(0))
  assert.equal(data.nodes[1].width, null)
  assert.equal(data.nodes[1].componentType, 'Instance')
  const css = read('get_computed_styles', args)
  assert.equal(css.styles[ref(0)].padding, '6px 14px')
  assert.equal(css.styles[ref(1)].color, '#000000')
  assert.equal(css.observedAt[ref(1)], 12)
  assert.throws(() => read('get_jsx'), /expandInstances/)
  const result = read('get_jsx', { expandInstances: true })
  const plan = compileInsert(result.jsx, 'jsx', validatedValue)
  assert.equal(plan.count, 2)
  assert.equal(plan.tree.children[0].text, '7')
  assert.doesNotMatch(JSON.stringify(plan), /ui1\./)
  assert.throws(() =>
    compileInsert(result.jsx.replace(ref(0), 'not-a-local-id'), 'jsx', validatedValue),
  )
  assert.throws(() => compileInsert('<span id="' + ref(0) + '">7</span>', 'html', validatedValue))
  const tail = read('get_jsx', {
    expandInstances: true,
    styles: 'tailwind',
    includeRootPositioning: true,
  })
  assert.match(tail.jsx, /\[left:373px\] \[top:-87px\]/)
  assert.match(tail.jsx, /\[line-height:28px\]/)
  child.text = '🎨'.repeat(61)
  assert.match(read('get_tree_summary', { depth: 0 }).summaries[0].summary, /1 observed children/)
  const summary = read('get_tree_summary', { depth: 1 })
  assert.equal(summary.count, 2)
  assert.equal(summary.summaries[0].summary.match(/🎨/gu).length, 60)
  delete child.text
  assert.throws(() => read('get_jsx', { nodeIds: [child.id] }), /full text/)
})
test('truncation reflects the number of actual known children and only confirmed edges', () => {
  const { root, child } = pair()
  const children = Array.from({ length: 1001 }, (_, i) => ({
    ...child,
    id: ref(i + 1),
    row: { name: '7', index: i + 10 },
  }))
  const links = children.map((c) => ({ parent: root.row, child: c.row }))
  const read = (name) =>
    batchResult(name, state, { nodeIds: [root.id] }, [root, ...children], links)
  const data = read('get_children')
  assert.equal(data.parents[0].children.length, 500)
  assert.equal(data.parents[0].observedChildCount, 1001)
  assert.equal(data.truncated, true)
  assert.equal(read('get_tree_summary').count, 1000)
  assert.throws(() => batchResult('get_children', state, { nodeIds: [ref(5000)] }, [], []), /fresh/)
})
test('a different canvas, shader, index or failed confirmation invalidates observation, reads never extend TTL', () => {
  let time = 1
  const cache = searchObservations(() => time)
  const p = {
    ...state,
    fields: {},
    text: ['7'],
    props: { width: '88' },
    layers: [{ name: 'PageCount', index: 8 }],
    node: { kind: 'shader', shader: { props: { scale: 2 } } },
  }
  const confirm = () =>
    cache.observe('cancel_field', {}, p, p, { matched: true, reference: { nodeId: ref(0) } })
  for (const diff of [
    { text: ['8'] },
    { node: { kind: 'shader', shader: { props: { scale: 1 } } } },
    { layers: [{ name: 'PageCount', index: 9 }] },
  ]) {
    confirm()
    assert.equal(cache.samples(p).length, 1)
    assert.equal(cache.samples({ ...p, ...diff }).length, 0)
  }
  confirm()
  cache.observe('cancel_field', {}, p, p, { matched: false })
  assert.equal(cache.samples(p).length, 0)
  confirm()
  time += 44999
  assert.equal(cache.samples(p).length, 1)
  time += 2
  assert.equal(cache.samples(p).length, 0)
})
test('desktop MCP reads both verified rows in one snapshot without changing selection or granting write access', async () => {
  let current = 1,
    rename = false,
    editing = false,
    actions = 0,
    reads = 0
  const indexes = [15, 16],
    names = ['PageCount', '7']
  const window = { app: 'C:\\Paper.exe' }
  function tree() {
    return [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/shared ID: RootWebArea',
      '2 group (组) ID: root',
      '3 text (文本) 7',
      ...(editing ? ['6 group (组)', '7 text (文本) 7'] : []),
      '9 button (按钮) File',
      '10 text (文本) Pages',
      '11 button (按钮)',
      '12 group (组)',
      '13 text (文本) Test',
      '14 group (组)',
      ...names.map(
        (n, i) =>
          indexes[i] +
          (rename && i === current
            ? ' text field (编辑) (settable, string) Value: ' + n + ' ID: name'
            : ' text (文本) ' + n),
      ),
      '17 button (按钮) What’s new ID: test',
      '18 combo box (组合框) (settable, string) Width Value: 80 ID: w',
      ...(current === 1
        ? [
            '19 button (按钮) Font style ID: f',
            ...[20, 28, '0%'].map(
              (v, i) =>
                20 + i + ' combo box (组合框) (settable, string) Value: ' + v + ' ID: f' + i,
            ),
          ]
        : []),
    ].join('\n')
  }
  const sky = {
    get_window_state: async () => {
      reads++
      return { window, accessibility: { tree: tree(), selected_text: editing ? '7' : undefined } }
    },
    click: async ({ element_index }) => {
      actions++
      assert.equal(element_index, 16)
    },
    press_key: async ({ key }) => {
      actions++
      if (key === 'Control_L+r') rename = true
      else if (key === 'Return') editing = true
      else if (key === 'Escape') {
        if (rename) {
          rename = false
          indexes[current] += 50
        } else if (editing) editing = false
        else current = 0
      } else assert.fail(key)
    },
  }
  const d = await openDesktop(sky, window)
  try {
    let s = await d.call('get_selection', { fileId: 'f', pageId: 'p' })
    const act = async (name, args = {}) => {
      const r = await d.call(name, { revision: s.revision, file: s.file, page: s.page, ...args })
      s = r.after
      return r
    }
    await act('select_layer', { name: '7', index: 16 })
    await act('begin_rename')
    const child = (await act('cancel_field')).nodeCheck.reference.nodeId
    await act('begin_text')
    await act('end_text')
    await act('select_parent')
    await act('begin_rename')
    const parent = (await act('cancel_field')).nodeCheck.reference.nodeId
    assert.notEqual(child, parent)
    const initial = actions,
      baseline = reads
    const args = { fileId: 'f', nodeIds: [parent, child] }
    const info = await d.call('get_node_info', args)
    assert.equal(reads, baseline + 1)
    assert.equal(info.nodes[1].textContent, '7')
    assert.equal(info.nodes[1].parentId, parent)
    assert.equal((await d.call('get_children', args)).parents[0].children[0].id, child)
    assert.equal((await d.call('get_computed_styles', args)).styles[child].fontSize, '20px')
    assert.equal((await d.call('get_tree_summary', { nodeIds: [parent], depth: 1 })).count, 2)
    assert.match((await d.call('get_jsx', { nodeId: child })).jsx, /\{"7"\}/)
    s = await d.call('get_selection')
    assert.equal(s.nodeReference.nodeId, parent)
    indexes[1]++
    const next = await d.call('get_node_info', args)
    assert.deepEqual(next.notFound, [child])
    s = await d.call('get_selection')
    await assert.rejects(
      act('update_styles', { nodeId: child, property: 'width', expected: '80', value: '90' }),
      /confirm/,
    )
    await assert.rejects(d.call('get_node_info', { ...args, fileId: 'other' }), /not active/)
    assert.equal(actions, initial)
  } finally {
    await d.close()
  }
})
