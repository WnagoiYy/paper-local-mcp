import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageDrag, pageMoves, registerPageOrder } from '../src/desktop/page-order.mjs'
import { z } from 'zod'

const expected = ['A', 'B', 'C', 'D']
const page = (names) => ({
  file: 'file',
  page: 'p',
  addPage: 1,
  pages: names.map((name) => ({ name })),
  fields: {},
  components: {},
})
const request = {
  revision: 1,
  file: 'file',
  page: 'p',
  expected,
  move: 'D',
  order: ['A', 'B', 'D', 'C'],
  x: 72,
  firstY: 165,
  rowHeight: 28,
}
test('page reordering goes in both directions and checks the full permutation', () => {
  const p = page(expected)
  assert.deepEqual(pageDrag(p, request), { from_x: 72, from_y: 249, to_x: 72, to_y: 214 })
  assert.deepEqual(
    pageDrag(page(request.order), { ...request, expected: request.order, order: expected }),
    { from_x: 72, from_y: 221, to_x: 72, to_y: 256 },
  )
  for (const diff of [
    { expected: ['A', 'B'] },
    { order: ['A', 'B', 'C'] },
    { order: ['A', 'B', 'D', 'D'] },
    { order: ['B', 'A', 'D', 'C'] },
    { order: expected },
    { order: ['A', 'B', 'D', 'X'] },
    { move: 'A' },
  ])
    assert.throws(() => pageDrag(p, { ...request, ...diff }))
  assert.throws(() => pageDrag({ ...p, fields: { pageName: {} } }, request))
  assert.throws(() =>
    pageDrag(page(['A', 'B', 'B', 'D']), { ...request, expected: ['A', 'B', 'B', 'D'] }),
  )
})
test('a page drag needs a screenshot and verifies the active page and returned order', async () => {
  let run,
    screenshotId,
    after = page(expected),
    inputs = 0
  registerPageOrder({
    guard: { file: z.string(), page: z.string(), revision: z.number().int().positive() },
    tool: (name, desc, schema, fn) => {
      run = fn
    },
    plain: z.string(),
    act: async (a, fn) => {
      await fn({}, page(expected), { screenshots: [{ id: screenshotId }] })
      return { after }
    },
    sky: {
      drag: async (opts) => {
        assert.equal(opts.screenshotId, 's')
        inputs++
      },
    },
  })
  await assert.rejects(run(request), /screenshot/)
  assert.equal(inputs, 0)
  screenshotId = 's'
  assert.equal((await run(request)).verified, false)
  after = { ...page(request.order), page: 'different' }
  assert.equal((await run(request)).verified, false)
  after = page(request.order)
  assert.equal((await run(request)).verified, true)
  assert.equal(inputs, 3)
})
