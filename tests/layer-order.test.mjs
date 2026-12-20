import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planMove, applyExchange, verifyMove } from '../src/desktop/layer-order.mjs'
import { previewLayers } from '../src/desktop/layer-ops.mjs'

function tree(end = true) {
  const rows = ['parent', '1', 'Frame', '2', '3', 'tail'].map((name, i) => ({
    name,
    original: 'ui1.ref.' + (i + 5) + '.' + '0'.repeat(32),
  }))
  const [root, a, b, inner, c, tail] = rows
  root.expandedEnd = end
  a.parent = b.parent = c.parent = root
  inner.parent = b
  const byId = new Map(rows.map((r) => [r.original, r]))
  const resolve = (id) => byId.get(id)
  return { rows, root, a, b, c, inner, tail, resolve }
}
test('indexed and relative requests move complete visible branches and use the preceding result', () => {
  const { rows, root, a, b, c, resolve } = tree()
  const live = rows.slice()
  const steps = [
    [a, { parentId: root.original, index: 1 }, ['parent', 'Frame', '2', '1', '3', 'tail']],
    [c, { parentId: root.original, index: -9 }, ['parent', '3', 'Frame', '2', '1', 'tail']],
    [b, { parentId: root.original }, ['parent', '3', '1', 'Frame', '2', 'tail']],
    [b, { before: c.original }, ['parent', 'Frame', '2', '3', '1', 'tail']],
    [c, { parentId: root.original, index: 123 }, ['parent', 'Frame', '2', '1', '3', 'tail']],
    [c, { parentId: root.original, index: 2 }, ['parent', 'Frame', '2', '1', '3', 'tail']],
  ]
  for (const [row, request, names] of steps) {
    const plan = planMove(rows, row, request, resolve)
    for (const delta of plan.exchanges) applyExchange(live, delta)
    verifyMove(live, plan)
    assert.deepEqual(
      live.map((r) => r.name),
      names,
    )
    assert.deepEqual(live, rows)
  }
})
test('reject unverified tails, cross-parent requests and unknown rows between siblings', () => {
  const { rows, root, a, b, c, inner, resolve } = tree(false)
  assert.throws(() => planMove(rows, a, { parentId: root.original }, resolve), /end of the branch/)
  assert.throws(
    () => planMove(rows, a, { parentId: root.original, index: 8 }, resolve),
    /end of the branch/,
  )
  assert.throws(
    () => planMove(rows, a, { parentId: b.original, index: 0 }, resolve),
    /Cross-parent/,
  )
  assert.throws(() => planMove(rows, a, { after: inner.original }, resolve), /parent links/)
  delete inner.parent
  assert.throws(() => planMove(rows, c, { parentId: root.original, index: 0 }, resolve), /prefix/)
  assert.throws(() => planMove(rows, c, { before: b.original }, resolve), /intervening/)
})
test('snapshot preview supports non-zero row offsets, nested siblings and sequential moves', () => {
  const { rows, root, a, c } = tree()
  const samples = rows.slice(0, -1).map((r) => ({
    id: r.original,
    row: { name: r.name, type: 'unknown' },
    parentId: r.parent?.original,
    expandedEnd: r.expandedEnd,
  }))
  const moves = [
    { nodeId: a.original, parentId: root.original, index: 2 },
    { nodeId: c.original, parentId: root.original, index: 0 },
  ]
  const plans = previewLayers('move_nodes', { moves }, samples)
  assert.deepEqual(
    plans.map((r) => [r.name, r.index, r.steps, r.sibling]),
    [
      ['1', 2, 2, '3'],
      ['3', 0, -1, 'Frame'],
    ],
  )
})
