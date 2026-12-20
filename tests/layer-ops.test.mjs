import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'
import { nodeId } from '../src/design/node-id.mjs'
import { insertionAt } from '../src/desktop/layer-ops.mjs'

test('duplicate rows need one contiguous insertion and stable surrounding rows', () => {
  const rows = [
    { name: 'Frame', index: 3 },
    { name: 'Frame', index: 8 },
  ]
  const fresh = { name: 'Frame', index: 11 },
    other = { name: 'Title', index: 20 }
  assert.deepEqual(insertionAt(rows, [rows[0], fresh, other, rows[1]]), {
    pos: 1,
    added: [fresh, other],
  })
  for (const bad of [
    rows,
    [rows[1], fresh, rows[0]],
    [fresh, rows[0], other, rows[1]],
    [...rows, rows[0]],
    [{ ...rows[0], index: 32 }, fresh, rows[1]],
  ])
    assert.throws(() => insertionAt(rows, bad))
})

async function setup(t, withChild = false) {
  let serial = 40,
    editing,
    active
  const layers = [{ name: 'Frame', anchor: 'source', index: 25 }]
  active = layers[0]
  if (withChild) layers.push({ name: '7', anchor: 'source', index: 26, parent: active })
  const faults = {},
    events = []
  const window = { app: 'C:\\Paper.exe' }
  const tree = () =>
    [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/' +
        active.anchor +
        ' ID: RootWebArea',
      '2 group (组) ID: root',
      '3 text (文本) 7',
      '4 button (按钮) File',
      '5 text (文本) Pages',
      '6 button (按钮)',
      '7 group (组)',
      '8 text (文本) Test',
      '9 group (组)',
      ...layers.map(
        (r) =>
          r.index +
          (editing !== undefined && active === r
            ? ' text field (编辑) (settable, string) Value: ' + editing + ' ID: name'
            : ' text (文本) ' + r.name),
      ),
      '10 button (按钮) What’s new ID: test',
      '11 combo box (组合框) (settable, string) Width Value: Fit ID: w',
      ...(active.parent
        ? [
            '12 button (按钮) Font style ID: f',
            ...[20, 28, '0%'].map(
              (v, i) =>
                13 + i + ' combo box (组合框) (settable, string) Value: ' + v + ' ID: f' + i,
            ),
          ]
        : []),
    ].join('\n')
  const sky = {
    get_window_state: async () => ({
      window,
      accessibility: { tree: tree(), focused_element: faults.focus },
    }),
    click: async ({ element_index }) => {
      events.push('click')
      active = layers.find((r) => r.index === element_index)
      assert.ok(active)
    },
    set_value: async ({ element_index, value }) => {
      assert.equal(element_index, active.index)
      assert.equal(editing, active.name)
      events.push('stage')
      editing = faults.drift ? 'incorrect' : value
    },
    press_key: async ({ key }) => {
      events.push(key)
      const pos = layers.indexOf(active)
      if (key === 'Control_L+r') editing = active.name
      else if ((key === 'Escape' || key === 'Return') && editing !== undefined) {
        if (key === 'Return') active.name = editing
        editing = undefined
        active.index = ++serial
      } else if (key === 'Delete') {
        if (!faults.keep) {
          layers.splice(pos, 1 + layers.filter((r) => r.parent === active).length)
          active = layers[0] ?? { anchor: 'none' }
        }
      } else if (key === 'Control_L+d') {
        const copy = { name: active.name, index: ++serial, anchor: 'copy' + serial }
        layers.splice(pos + (withChild ? 2 : 1), 0, copy)
        if (!faults.wrongCopy) active = copy
      } else if (key === 'Return' && withChild) {
        const child = { name: '7', anchor: active.anchor, index: ++serial, parent: active }
        layers.splice(pos + 1, 0, child)
        active = child
      } else if (key === 'Escape' && active.parent) active = active.parent
      else if (['Control_L+bracketleft', 'Control_L+bracketright'].includes(key)) {
        const i = pos + (key.endsWith('left') ? -1 : 1)
        layers[i].index = ++serial
        layers.splice(i, 0, ...layers.splice(pos, 1))
      } else assert.fail(key)
    },
  }
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  let state = await d.call('get_selection'),
    res
  const id = (i) => nodeId(state, i, layers[i].anchor)
  const act = async (name, args = {}) => {
    const n = events.length
    res = await d.call(name, {
      revision: state.revision,
      file: state.file,
      page: state.page,
      ...args,
    })
    state = res.after
    assert.equal(events.length, n + 1)
    return res
  }
  const start = async (name, args) => {
    const n = events.length
    res = await d.call(name, { fileId: state.file, ...args })
    state = res
    assert.equal(events.length, n)
    return res
  }
  const step = async (op = res.next.op, confirmDelete) =>
    act('continue_layers', { layerJobId: res.layerJobId, operation: op, confirmDelete })
  const finish = async () => {
    for (let i = 0; i < 60 && !res.finished && !res.stopped; i++) await step()
    assert.equal(res.finished, true, res.reason)
    assert.equal(res.verified, true)
    return res
  }
  const select = async (i) => {
    await act('select_node', { nodeId: id(i) })
    await act('begin_rename')
    await act('cancel_field')
    return state.nodeReference.nodeId
  }
  return { d, layers, events, faults, act, id, start, step, select, finish }
}

const approve = ({ nodeId, name }) => ({ nodeId, name, includingDescendants: true })
async function deletionStep(step) {
  await step('select_node')
  await step('begin_rename')
  const r = await step('cancel_field')
  assert.equal(r.next?.op, 'delete', r.reason)
  assert.equal(r.next.requiresConfirmation, true)
  return r
}
test('deleting same-named copies checks every selection, removes from the end and keeps the original', async (t) => {
  const { d, id, start, step, layers, select, finish, events } = await setup(t)
  const source = await select(0)
  await start('duplicate_nodes', { nodes: [{ id: source }, { id: source }] })
  await finish()
  const ids = [id(1), id(2)]
  const preview = await start('delete_nodes', { nodeIds: [...ids, ids[0]] })
  assert.equal(preview.plan.length, 2)
  assert.equal(preview.plan[0].nodeId, ids[1])
  const first = await deletionStep(step)
  assert.equal(first.next.nodeId, ids[1])
  const firstDone = await step('delete', approve(first.next))
  assert.equal(firstDone.completed, 1, firstDone.reason)
  const second = await deletionStep(step)
  assert.notEqual(second.next.nodeId, ids[0])
  assert.equal(second.next.originalNodeId, ids[0])
  const final = await step('delete', approve(second.next))
  assert.equal(final.verified, true, final.reason)
  assert.deepEqual(final.deletedNodeIds, [ids[1], ids[0]])
  assert.deepEqual(
    layers.map((r) => r.anchor),
    ['source'],
  )
  assert.equal(events.filter((e) => e === 'Delete').length, 2)
  await assert.rejects(
    d.call('continue_layers', {
      layerJobId: first.layerJobId,
      file: 'f',
      page: 'p',
      revision: first.after.revision,
      operation: 'delete',
      confirmDelete: approve(first.next),
    }),
  )
  assert.equal(events.filter((e) => e === 'Delete').length, 2)
})
test('delete has no default confirmation and refuses changed selection, focus and incorrect target', async (t) => {
  const { d, id, start, step, layers, events, faults } = await setup(t)
  const plan = () => start('delete_nodes', { nodeIds: [id(0)] })
  const first = await plan()
  const cancelled = await d.call('cancel_layers', { layerJobId: first.layerJobId })
  assert.equal(cancelled.cancelled, true)
  await assert.rejects(step(), /revision/)
  await plan()
  await deletionStep(step)
  await assert.rejects(step('delete'), /Confirm the exact/)
  await plan()
  const wrong = await deletionStep(step)
  await assert.rejects(
    step('delete', { ...approve(wrong.next), name: 'Other' }),
    /Confirm the exact/,
  )
  await plan()
  const focus = await deletionStep(step)
  faults.focus = '999 text field (编辑) Some other control'
  await assert.rejects(step('delete', approve(focus.next)), /focus/)
  faults.focus = undefined
  await plan()
  const changed = await deletionStep(step)
  layers[0].anchor = 'another'
  await assert.rejects(step('delete', approve(changed.next)), /changed/)
  assert.equal(events.includes('Delete'), false)
})
test('unchanged rows after Delete stop the batch without claiming a hidden override or retrying', async (t) => {
  const { start, step, id, faults, events } = await setup(t)
  await start('delete_nodes', { nodeIds: [id(0)] })
  const r = await deletionStep(step)
  faults.keep = true
  const result = await step('delete', approve(r.next))
  assert.ok(result.stopped && result.unverifiedInput)
  assert.equal(result.verified, false)
  assert.deepEqual(result.deletedNodeIds, [])
  assert.equal(events.filter((e) => e === 'Delete').length, 1)
})
test('parent and known descendant cannot be submitted twice and parent deletion reports visible loss', async (t) => {
  const { id, start, step, select, act, events } = await setup(t, true)
  await select(1)
  await act('select_parent')
  await act('begin_rename')
  await act('cancel_field')
  const plan = await start('delete_nodes', { nodeIds: [id(0)] })
  assert.deepEqual(plan.plan[0].observedDescendants, ['7'])
  const r = await deletionStep(step)
  assert.deepEqual(r.next.observedDescendants, ['7'])
  const done = await step('delete', approve(r.next))
  assert.equal(done.verified, true, done.reason)
  assert.equal(done.removed[0].visibleRowsRemoved, 2)
  assert.equal(events.filter((e) => e === 'Delete').length, 1)
})
test('reject a request containing both a parent and its verified child', async (t) => {
  const { id, start, select, act, events } = await setup(t, true)
  await select(1)
  await act('select_parent')
  await act('begin_rename')
  await act('cancel_field')
  await assert.rejects(start('delete_nodes', { nodeIds: [id(0), id(1)] }), /only the parent/)
  assert.ok(!events.includes('Delete'))
})

test('same-name duplicates keep their own references across Chinese batch rename and sibling moves', async (t) => {
  const { id, start, finish, select, layers, d, events } = await setup(t)
  const root = await select(0)
  await start('duplicate_nodes', { nodes: [{ id: root }, { id: root }] })
  const cloned = await finish()
  assert.deepEqual(
    cloned.nodes.map((r) => r.id),
    [id(2), id(1)],
  )
  assert.equal(cloned.nodes[0].sourceCurrentId, id(0))
  assert.notEqual(cloned.nodes[0].sourceCurrentId, root)
  const long = '甲'.repeat(49) + '🟡末尾'
  await start('rename_nodes', {
    updates: [
      { nodeId: id(1), name: '乙' },
      { nodeId: id(2), name: long },
    ],
  })
  const renamed = await finish()
  assert.equal(renamed.nodes[1].truncated, true)
  assert.equal(renamed.updatedIdMap[cloned.nodes[0].id], id(2))
  assert.deepEqual(
    layers.map((r) => r.name),
    ['Frame', '乙', '甲'.repeat(49) + '🟡'],
  )
  const a = id(2),
    b = id(1)
  await start('move_nodes', {
    moves: [
      { nodeId: a, before: b },
      { nodeId: a, after: b },
    ],
  })
  const moved = await finish()
  assert.equal(moved.updatedIdMap[a], id(2))
  assert.equal(layers[1].name, '乙')
  assert.deepEqual(
    events.filter((k) => k.includes('bracket')),
    ['Control_L+bracketleft', 'Control_L+bracketright'],
  )
  assert.equal((await d.call('get_node_info', { nodeIds: [id(2)] })).nodes[0].name, layers[2].name)
})
test('known child maps to a separately checked copied child and parent even if they share an address', async (t) => {
  const { id, start, finish, act, select, d } = await setup(t, true)
  const child = await select(1)
  await act('select_parent')
  await act('begin_rename')
  await act('cancel_field')
  await start('duplicate_nodes', { nodes: [{ id: id(0) }] })
  const {
    nodes: [copy],
  } = await finish()
  assert.equal(copy.id, id(2))
  assert.equal(copy.descendantIdMap[child], id(3))
  assert.equal(copy.descendantMapComplete, false)
  const info = await d.call('get_node_info', { nodeIds: [id(3), id(2)] })
  assert.equal(info.nodes[0].parentId, id(2))
  assert.equal(info.nodes[0].componentType, 'Text')
  assert.equal(
    (await d.call('get_children', { nodeIds: [id(2)] })).parents[0].children[0].id,
    id(3),
  )
})
test('different page, unsupported parent, invalid mixed requests and stale steps cause no input', async (t) => {
  const { d, start, id, events, step } = await setup(t, true)
  const nodeId = id(0)
  await assert.rejects(d.call('duplicate_nodes', { fileId: 'other', nodes: [{ id: nodeId }] }))
  await assert.rejects(start('duplicate_nodes', { nodes: [{ id: nodeId, parentId: id(1) }] }))
  await assert.rejects(
    start('rename_nodes', {
      updates: [
        { nodeId, name: 'A' },
        { nodeId, name: 'B' },
      ],
    }),
  )
  await assert.rejects(start('move_nodes', { moves: [{ nodeId, before: id(1) }] }))
  await assert.rejects(start('rename_nodes', { updates: [{ nodeId, name: 'X' }], name: 'Y' }))
  await start('duplicate_nodes', { nodes: [{ id: nodeId }] })
  await assert.rejects(step('duplicate'), /latest revision/)
  assert.equal(events.length, 0)
})
test('a wrong selected copy stops before editing an unexpected row', async (t) => {
  const { select, start, step, faults, events } = await setup(t)
  const id = await select(0)
  faults.wrongCopy = true
  await start('duplicate_nodes', { nodes: [{ id }] })
  await step('duplicate')
  const r = await step('begin_rename')
  assert.equal(r.stopped, true)
  assert.equal(r.verified, false)
  assert.equal(events.includes('stage'), false)
})
test('a drifted name field is never committed', async (t) => {
  const { select, start, step, faults, events, layers } = await setup(t)
  const nodeId = await select(0)
  faults.drift = true
  await start('rename_nodes', { updates: [{ nodeId, name: 'Only this layer' }] })
  await step('begin_rename')
  const r = await step('stage_name')
  assert.equal(r.stopped, true)
  assert.equal(events.includes('Return'), false)
  assert.equal(layers[0].name, 'Frame')
})
