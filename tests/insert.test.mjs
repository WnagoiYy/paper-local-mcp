import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileInsert, buildTree } from '../src/desktop/insert.mjs'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { observedJSX } from '../src/export/observed-markup.mjs'
import { visibleTree } from '../src/desktop/observed-layers.mjs'

const compile = (s, format = 'html', reuse) => compileInsert(s, format, validatedValue, reuse)
const example = (name) =>
  readFileSync(new URL('../examples/' + name + '.jsx', import.meta.url), 'utf8')
const source = example('pagination')
test('native input and independent observed JSX describe the same five rows and authored styles', () => {
  const plan = compile(source, 'jsx'),
    read = compile(example('pagination-readback'), 'jsx')
  assert.equal(plan.count, 5)
  assert.equal(read.count, 5)
  function compare(a, b) {
    assert.equal(a.kind, b.kind)
    if (a.name) assert.equal(a.name, b.name)
    if (a.kind === 'text') assert.equal(a.text, b.text)
    for (const { property, value } of a.styles)
      assert.equal(b.styles.find((e) => e.property === property).value, value)
    a.children?.forEach((v, i) => compare(v, b.children[i]))
  }
  compare(plan.tree, read.tree)
  assert.equal(compile('<div><span>中文</span><span>3</span></div>', 'html', '中文').count, 3)
  for (const invalid of [
    '<div></div>',
    '<span>中文</span>',
    '<div><span>1</span><span>中文</span></div>',
    '<div style="width:99999px"><span>x</span></div>',
    '<span style="left:1px">1</span>',
    '<div><img src="a"></div>',
    '<div><span>1</span><div style="display:grid"><span>2</span></div></div>',
    '<span>a</span><span>b</span>',
    '<div>' + '<span>x</span>'.repeat(48) + '</div>',
  ])
    assert.throws(() => compile(invalid))
  assert.throws(() => compile('<div><span>1</span></div>', 'html', '其他'))
  assert.throws(() => compile('<div><span>{run()}</span></div>', 'jsx'))
})
const row = (index, name, type = 'text') => ({ index, name, type })
const other = row(10, 'keep'),
  original = row(11, '1'),
  wrap = row(12, 'Frame', 'unknown'),
  seed = row(13, '1')
const reuse = { index: 11, name: '1', text: '1' }
const obs = (layers, kind = 'text', body = null) => ({
  layers,
  node: { kind, textInEditor: body },
  selectedText: body,
  text: ['1', '2', '3'],
  fields: { gap: { value: '0' } },
})
function toWrap() {
  const it = buildTree(
    compile('<div><span>1</span><div><span>2</span></div><span>3</span></div>', 'html', '1'),
    reuse,
  )
  const layers = [other, original]
  assert.equal(it.next().value.op, 'select_layer')
  assert.equal(it.next(obs(layers)).value.op, 'begin_text')
  assert.equal(it.next(obs(layers, 'text', '1')).value.op, 'end_text')
  assert.equal(it.next(obs(layers)).value.args.control, 'wrapInFlex')
  return it
}
test('wrap may reindex the wrapped row only and nested siblings retain order', () => {
  assert.throws(() => toWrap().next(obs([row(29, 'keep'), wrap, seed], 'unknown')), /order/)
  assert.throws(() => toWrap().next(obs([other, wrap, row(13, 'oops')], 'unknown')), /order/)
  const it = toWrap()
  let rows = [other, wrap, seed]
  const send = (next, kind, body) => {
    const r = it.next(obs(rows, kind, body))
    assert.equal(r.value.op, next)
    return r.value.args
  }
  assert.equal(send('layout_control', 'unknown').control, 'row')
  send('select_layer', 'unknown')
  send('duplicate_nodes')
  rows = [...rows, row(14, '1')]
  send('duplicate_nodes')
  rows = [...rows, row(15, '1')]
  assert.equal(send('select_layer').index, 15)
  send('begin_text')
  assert.equal(send('set_text_content', 'text', '1').literal, '3')
  rows = [...rows.slice(0, -1), row(15, '3')]
  send('end_text', 'text', '3')
  assert.equal(send('select_layer').index, 14)
  assert.equal(send('layout_control').control, 'wrapInFlex')
  rows = [other, wrap, seed, row(16, 'Frame', 'unknown'), row(17, '1'), row(15, '3')]
  send('layout_control', 'unknown')
  assert.equal(send('select_layer', 'unknown').index, 17)
  send('begin_text')
  assert.equal(send('set_text_content', 'text', '1').literal, '2')
  rows = rows.map((l) => (l.index === 17 ? row(17, '2') : l))
  send('end_text', 'text', '2')
  assert.equal(send('select_layer').index, 13)
  assert.equal(send('select_layer').index, 12)
  const result = it.next(obs(rows, 'unknown'))
  assert.ok(result.done)
  assert.equal(result.value.insertedCount, 4)
  assert.deepEqual(result.value.resultRows, rows.slice(1))
})
test('MCP refuses out of order insert steps, refreshes, stops on change, and cancels without deletion', async () => {
  const win = { app: 'C:\\Paper\\Paper.exe' }
  let page = 'p1',
    inputs = 0
  const d = await openDesktop(
    {
      get_window_state: async () => ({
        window: win,
        screenshots: [{ id: 'canvas' }],
        accessibility: {
          tree:
            '1 document (文档) Paper Value: https://app.paper.design/file/demo/' +
            page +
            ' ID: RootWebArea\n2 group (组) ID: root\n3 button (按钮) Text ID: text',
        },
      }),
      click: async () => {
        inputs++
      },
    },
    win,
  )
  const guard = (o) => ({ file: o.file, page: o.page, revision: o.revision })
  try {
    const start = async () =>
      d.call('write_jsx', { ...guard(await d.call('get_selection')), mode: 'insert', jsx: source })
    const a = await start()
    assert.equal(a.next.op, 'create_text')
    const id = { insertId: a.insertId }
    await assert.rejects(
      d.call('continue_insert', { ...guard(a.after), ...id, operation: 'duplicate_nodes' }),
    )
    const b = await d.call('refresh_insert', id)
    assert.ok(b.after.revision > a.after.revision)
    await assert.rejects(
      d.call('continue_insert', {
        ...guard(a.after),
        ...id,
        operation: 'create_text',
        x: 10,
        y: 20,
      }),
    )
    await assert.rejects(
      d.call('continue_insert', { ...guard(b.after), ...id, operation: 'create_text' }),
    )
    assert.equal((await d.call('cancel_insert', id)).existingLayersRetained, true)
    const c = await start()
    page = 'p2'
    assert.ok((await d.call('refresh_insert', { insertId: c.insertId })).stopped)
    assert.equal(inputs, 2)
  } finally {
    await d.close()
  }
})
test('observed JSX uses the editor body rather than a label and invalidates on mutation', () => {
  const h = visibleTree()
  const s = {
    file: 'test',
    page: 'p',
    layers: [wrap, row(33, 'Label')],
    node: { kind: 'text' },
    fields: {},
    props: { fontSize: '32', x: '11' },
    text: ['2'],
  }
  const parent = {
    ...s,
    node: { kind: 'unknown' },
    props: { gap: '0', paddingX: '11', paddingY: '0' },
  }
  const open = {
    ...parent,
    editingLayerOffset: 0,
    fields: { name: { value: 'Frame' } },
    layers: s.layers.slice(1),
  }
  let prev = s,
    revision = 0
  function act(name, next, args = {}) {
    const after = { ...next, revision: revision + 1 }
    h.observe(name, { revision, ...args }, prev, after)
    prev = after
    revision++
  }
  act('select_layer', s, s.layers[1])
  act('begin_text', { ...s, node: { kind: 'text', textInEditor: '2' }, selectedText: '2' })
  act('end_text', s)
  act('select_parent', parent)
  act('begin_rename', open)
  act('cancel_field', parent)
  const out = observedJSX(h.subtree(parent, wrap))
  assert.equal(compile(out.jsx, 'jsx').tree.children[0].text, '2')
  assert.equal(out.unknownDirections.length, 1)
  assert.equal(out.missingText.length, 0)
  act('update_styles', parent)
  assert.throws(() => h.subtree(parent, wrap))
})
