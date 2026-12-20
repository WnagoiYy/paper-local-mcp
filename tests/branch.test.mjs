import test from 'node:test'
import assert from 'node:assert/strict'
import { branchRanges, branchDelta, levelDelta, registerBranches } from '../src/desktop/branch.mjs'
const state = (...ids) => ({
  file: 'f',
  page: 'p',
  layers: ids.map((index) => ({ index, name: 'Frame', type: 'unknown' })),
})
const command = (index, expand = true) => ({ index, name: 'Frame', expand })
test('bulk disclosure keeps disjoint runs separate and expands the ranges of previously observed ancestors', () => {
  const roots = state(1, 5, 9, 12),
    first = state(1, 2, 4, 5, 6, 8, 9, 12, 13),
    second = state(1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13)
  const ranges = branchRanges()
  assert.deepEqual(
    ranges.level(roots, first).map((g) => [g.parent.index, g.rows.map((r) => r.index)]),
    [
      [1, [2, 4]],
      [5, [6, 8]],
      [12, [13]],
    ],
  )
  assert.deepEqual(
    ranges.level(first, second).map((g) => g.parent.index),
    [2, 6],
  )
  assert.deepEqual(
    ranges.current(second).map((g) => g.visibleDescendants.map((r) => r.index)),
    [[2, 3, 4], [6, 7, 8], [13], [3], [7]],
  )
  assert.deepEqual(ranges.level(second, second), [])
  assert.equal(ranges.level(second, roots), undefined)
  assert.deepEqual(ranges.current(roots), [])
})
test('bulk disclosure rejects reordered siblings, page drift, duplicate indices, changed text and impossible parents', () => {
  const p = state(1, 5)
  for (const q of [
    state(2, 1, 5),
    state(1, 2, 5, 5),
    state(5, 2, 1),
    state(1, 2, 6),
    { ...state(1, 2, 5), page: 'q' },
    { ...state(1, 2, 5), text: ['changed'] },
  ])
    assert.equal(levelDelta(p, q), undefined)
  const q = state(1, 2, 5)
  p.layers[0].type = q.layers[0].type = 'text'
  assert.equal(levelDelta(p, q), undefined)
})
test('a page survey needs a focused, closed canvas, the reviewed row count and uninterrupted revisions', async () => {
  const handlers = {},
    keys = []
  const p = (revision, ...ids) => ({
    ...state(...ids),
    fields: {},
    components: {},
    props: { width: 'Fit' },
    revision,
  })
  let prior = p(1, 1, 5)
  const states = [
    p(2, 1, 5),
    p(3, 1, 2, 5, 6),
    { ...p(4, 1, 2, 5, 6), node: { editorParts: ['Text'] } },
  ]
  registerBranches({
    guard: {},
    tool: (n, d, s, f) => (handlers[n] = f),
    sky: { press_key: async ({ key }) => keys.push(key) },
    ranges: branchRanges(),
    act: async (a, run) => {
      await run({}, prior, { accessibility: {} })
      prior = states.shift()
      return { after: prior }
    },
  })
  const call = (name, extra = {}) =>
    handlers[name]({
      file: prior.file,
      page: prior.page,
      revision: prior.revision,
      expectedRows: prior.layers.length,
      ...extra,
    })
  await assert.rejects(call('reveal_next_level'))
  await assert.rejects(call('select_page_layers', { expectedRows: 5 }))
  assert.equal((await call('select_page_layers', { canvasFocused: true })).canContinue, true)
  assert.equal((await call('reveal_next_level')).revealed, 2)
  assert.equal((await call('reveal_next_level')).canContinue, false)
  await assert.rejects(call('reveal_next_level'))
  assert.deepEqual(keys, ['Control_L+a', 'Return', 'Return'])
})
test('disclosure deltas preserve repeated names, nested ranges, sibling rows and expiry', () => {
  let time = 0
  const r = branchRanges(() => time)
  const a = state(1, 5),
    b = state(1, 2, 4, 5),
    c = state(1, 2, 3, 4, 5)
  assert.deepEqual(
    r.update(a, b, command(1)).rows.map((l) => l.index),
    [2, 4],
  )
  assert.deepEqual(
    r.update(b, c, command(2)).rows.map((l) => l.index),
    [3],
  )
  assert.deepEqual(
    r.current(c).map((n) => n.visibleDescendants.map((l) => l.index)),
    [[2, 3, 4], [3]],
  )
  assert.equal(r.update(c, b, command(2, false)).expanded, false)
  assert.deepEqual(
    r.current(b).map((n) => n.visibleDescendants.length),
    [2],
  )
  time += 120001
  assert.deepEqual(r.current(b), [])
  r.update(a, b, command(1))
  assert.deepEqual(r.current(state(1, 4, 2, 5)), [])
  assert.deepEqual(r.current(b), [])
})
test('wrong parent, reindexed sibling, wrong direction, no change and page navigation do not prove a branch', () => {
  const a = state(1, 2, 4),
    b = state(1, 2, 3, 4)
  for (const after of [{ ...b, page: 'other' }, { ...b, file: 'g' }, state(1, 2, 3, 5), a])
    assert.equal(branchDelta(a, after, command(2)), undefined)
  assert.equal(branchDelta(a, b, command(1)), undefined)
  assert.equal(branchDelta(a, b, command(2, false)), undefined)
})
