import test from 'node:test'
import assert from 'node:assert/strict'
import { compileStyleBatch } from '../src/desktop/batch-styles.mjs'
import { openDesktop, validatedValue } from '../desktop.mjs'

const ref = (i) => 'ui1.same.' + i + '.' + 'b'.repeat(32)
test('all nodes and all declarations validated together, no hidden extra declarations or aliased writes', () => {
  const samples = [0, 1].map((i) => ({
    id: ref(i),
    row: { name: 'PageCount' },
    kind: 'unknown',
    props: { fill: 'FFFFFF', opacity: '100%', paddingY: '8', paddingX: '7', borderRadius: '24' },
  }))
  const all = {
    nodeIds: samples.map((s) => s.id),
    styles: { backgroundColor: '#fd1', padding: '8px 12px', opacity: 0.45 },
  }
  const one = (styles) => ({ nodeIds: [ref(1)], styles })
  const plan = compileStyleBatch([all, one({ borderRadius: 18 })], samples, validatedValue)
  assert.equal(plan.length, 2)
  assert.deepEqual(
    plan[0].fields.map((f) => f.desired),
    ['FFDD11', '12', '8', '45'],
  )
  assert.equal(plan[0].fields[2].unchanged, true)
  assert.equal(plan[1].fields.at(-1).desired, '18')
  for (const after of [
    { nodeIds: [ref(3)], styles: { borderRadius: 8 } },
    one({ paddingInline: '0px' }),
    one({ color: '#FFF' }),
    one({ borderRadius: -1 }),
    one({ width: 20 }),
    one({ borderRadius: '24px;opacity:0' }),
    one({ borderRadius: '24px&#59;opacity:0' }),
    one({ unknown: '1px' }),
    one({}),
  ])
    assert.throws(() => compileStyleBatch([all, after], samples, validatedValue))
})

function mock() {
  const window = { app: 'C:\\Paper.exe' }
  const widths = ['70', '80']
  const actions = []
  let index = 0,
    renaming = false,
    staged,
    drift = false
  function tree() {
    return [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/shared ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) File',
      '4 text (文本) Pages',
      '5 button (按钮)',
      '6 group (组)',
      '7 text (文本) Test',
      '8 group (组)',
      ...widths.map(
        (_, i) =>
          9 +
          i +
          (renaming && index === i
            ? ' text field (编辑) (settable, string) Value: Frame ID: name'
            : ' text (文本) Frame'),
      ),
      '12 button (按钮) What’s new ID: test',
      '13 combo box (组合框) (settable, string) Width Value: ' +
        (staged ?? widths[index]) +
        ' ID: w',
    ].join('\n')
  }
  const sky = {
    get_window_state: async () => ({ window, accessibility: { tree: tree() } }),
    click: async ({ element_index }) => {
      actions.push('click')
      index = element_index - 9
      assert.ok(index === 0 || index === 1)
    },
    press_key: async ({ key }) => {
      actions.push(key)
      if (key === 'Control_L+r') renaming = true
      else if (key === 'Escape') renaming = false
      else if (key === 'Return' && staged) {
        widths[index] = staged
        staged = undefined
      } else assert.fail(key)
    },
    set_value: async ({ element_index, value }) => {
      assert.equal(element_index, 13)
      actions.push('set ' + index)
      staged = drift ? '201' : value
    },
  }
  return {
    sky,
    window,
    actions,
    widths,
    drift: () => {
      drift = true
    },
  }
}
async function start(t, both, initialWidth = 110) {
  const m = mock()
  const d = await openDesktop(m.sky, m.window)
  t.after(() => d.close())
  let p = await d.call('get_selection')
  const act = async (name, args = {}) => {
    const r = await d.call(name, { revision: p.revision, file: p.file, page: p.page, ...args })
    p = r.after
    return r
  }
  async function confirm(i) {
    await act('select_layer', { index: 9 + i, name: 'Frame' })
    await act('begin_rename')
    return (await act('cancel_field')).nodeCheck.reference.nodeId
  }
  const a = await confirm(0)
  const b = both ? await confirm(1) : undefined
  const updates = both
    ? [
        { nodeIds: [b], styles: { width: initialWidth } },
        { nodeIds: [a], styles: { width: '93px' } },
      ]
    : [{ nodeIds: [a], styles: { width: 120 } }]
  const before = m.actions.length
  let r = await d.call('update_styles', { fileId: 'f', updates })
  p = r
  assert.equal(m.actions.length, before)
  assert.equal(r.next.op, initialWidth === 80 ? 'select_node' : 'stage')
  const step = async (operation = r.next.op) => {
    const last = m.actions.length
    r = await act('continue_styles', { styleId: r.styleId, operation })
    assert.equal(m.actions.length, last + 1)
    return r
  }
  return { ...m, step, d }
}
test('batch updates two identical rows in order and verifies both after re-selection', async (t) => {
  const { step, widths, actions, d } = await start(t, true)
  let r
  for (const op of [
    'stage',
    'commit_field',
    'select_node',
    'begin_rename',
    'cancel_field',
    'select_node',
    'begin_rename',
    'cancel_field',
    'stage',
    'commit_field',
    'select_node',
    'begin_rename',
    'cancel_field',
  ])
    r = await step(op)
  assert.equal(r.finished, true)
  assert.equal(r.verified, true)
  assert.deepEqual(
    r.verifiedNodes.map((v) => v.values.width),
    ['110', '93'],
  )
  assert.deepEqual(widths, ['93', '110'])
  const nodeIds = r.verifiedNodes.map((v) => v.nodeId)
  assert.equal(r.after.nodeReference.nodeId, nodeIds[1])
  const active = async () => (await d.call('get_basic_info', { fileId: 'f' })).workingNodes.rows
  assert.deepEqual(
    (await active()).map((r) => r.nodeId),
    nodeIds,
  )
  const count = actions.length
  const finish = await d.call('finish_working_on_nodes', { fileId: 'f', nodeIds: [nodeIds[0]] })
  assert.deepEqual(finish.released, [nodeIds[0]])
  assert.deepEqual(finish.remaining, [nodeIds[1]])
  assert.equal(finish.paperUpdated, false)
  assert.deepEqual(
    (await active()).map((r) => r.nodeId),
    [nodeIds[1]],
  )
  assert.deepEqual((await d.call('finish_working_on_nodes', { fileId: 'f' })).released, [
    nodeIds[1],
  ])
  assert.equal(actions.length, count)
  const readback = await d.call('get_computed_styles', { fileId: 'f', nodeIds })
  assert.deepEqual(
    nodeIds.map((id) => readback.styles[id].width),
    ['110px', '93px'],
  )
  const noop = await d.call('update_styles', {
    fileId: 'f',
    updates: [{ nodeIds: [nodeIds[1]], styles: { width: 93 } }],
  })
  assert.equal(noop.finished, true)
  assert.deepEqual(noop.verifiedNodes[0].changes, [])
  assert.deepEqual(await active(), [])
  assert.deepEqual(
    actions.filter((a) => a.startsWith('set')),
    ['set 1', 'set 0'],
  )
})
test('an unchanged first target remains readable after the second target is edited', async (t) => {
  const { step, d, actions } = await start(t, true, 80)
  let result
  for (let i = 0; i < 8; i++) result = await step()
  assert.equal(result.verified, true)
  const nodeIds = result.verifiedNodes.map((n) => n.nodeId)
  const readback = await d.call('get_computed_styles', { fileId: 'f', nodeIds })
  assert.deepEqual(
    nodeIds.map((id) => readback.styles[id].width),
    ['80px', '93px'],
  )
  assert.deepEqual(
    actions.filter((a) => a.startsWith('set')),
    ['set 0'],
  )
})
test('drift in staged value stops before Return and leaves edits unverified', async (t) => {
  const { step, drift, actions, widths } = await start(t, false)
  drift()
  const r = await step()
  assert.equal(r.stopped, true)
  assert.equal(r.verified, false)
  assert.equal(r.verifiedNodes.length, 0)
  assert.match(r.reason, /Inspector changed/)
  assert.equal(actions.includes('Return'), false)
  assert.deepEqual(widths, ['70', '80'])
})
test('unreviewed commit invalidates the batch without input', async (t) => {
  const { step, actions } = await start(t, false)
  const count = actions.length
  await assert.rejects(step('commit_field'), /latest style step/)
  await assert.rejects(step('stage'), /latest style step/)
  assert.equal(actions.length, count)
})
test('when second row changes, keep first verified result and do not write second', async (t) => {
  const { step, widths, actions } = await start(t, true)
  widths[0] = '88'
  let r
  for (const op of [
    'stage',
    'commit_field',
    'select_node',
    'begin_rename',
    'cancel_field',
    'select_node',
    'begin_rename',
    'cancel_field',
  ])
    r = await step(op)
  assert.equal(r.stopped, true)
  assert.equal(r.verifiedNodes.length, 1)
  assert.match(r.reason, /Inspector changed/)
  assert.deepEqual(widths, ['88', '110'])
  assert.deepEqual(
    actions.filter((a) => a.startsWith('set')),
    ['set 1'],
  )
})
