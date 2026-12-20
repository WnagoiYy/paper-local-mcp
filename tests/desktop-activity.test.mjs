import test from 'node:test'
import assert from 'node:assert/strict'
import { desktopActivity } from '../src/desktop/desktop-activity.mjs'
import { nodeId } from '../src/design/node-id.mjs'
const after = { file: 'f', page: 'p', layers: [{ name: 'Title' }, { name: 'Count' }] }
const a = nodeId(after, 0, 'test'),
  b = nodeId(after, 1, 'test')
const text = {
  after,
  finished: true,
  verified: true,
  nodes: [
    { nodeId: a, changed: false },
    { nodeId: b, changed: true },
  ],
}
test('local work markers are session-owned, host-scoped and expire on demand', () => {
  let time = 0
  const host = {},
    first = desktopActivity(host, () => time),
    second = desktopActivity(host, () => time),
    third = desktopActivity({}, () => time)
  first.record('continue_text_content', text)
  assert.deepEqual(third.list(after).rows, [])
  assert.deepEqual(
    second.list(after).rows.map((x) => [x.nodeId, x.mine]),
    [[b, false]],
  )
  assert.deepEqual(second.finish({ fileId: 'f' }).released, [])
  second.record('continue_text_content', text)
  assert.deepEqual(
    first.list(after).rows.map((x) => x.mine),
    [true, false],
  )
  assert.deepEqual(first.list({ ...after, layers: [{ name: 'Other' }] }).rows, [])
  assert.deepEqual(first.list({ ...after, page: 'p2' }).rows, [])
  assert.deepEqual(first.finish({ fileId: 'other' }).released, [])
  first.close()
  assert.deepEqual(
    second.list(after).rows.map((x) => x.mine),
    [true],
  )
  time += 300001
  assert.deepEqual(second.list(after).rows, [])
})
test('markers ignore inspection, unverified work, cancellations and unchanged instances', () => {
  const client = desktopActivity({})
  for (const name of ['continue_inspection', 'continue_export', 'get_basic_info'])
    client.record(name, text)
  client.record('continue_text_content', { ...text, finished: false })
  client.record('continue_text_content', { ...text, verified: false })
  client.record('continue_text_content', { ...text, stopped: true })
  client.record('continue_overrides', { ...text, results: [{ nodeId: a, unchanged: true }] })
  assert.deepEqual(client.list(after).rows, [])
  client.record('continue_insert', {
    after,
    finished: true,
    verifiedStructure: true,
    rootNodeIds: [a, b],
  })
  assert.deepEqual(
    client.list(after).rows.map((x) => x.nodeId),
    [a, b],
  )
  assert.deepEqual(client.finish({ fileId: 'f', nodeIds: [a, a] }).released, [a])
  assert.deepEqual(client.finish({ fileId: 'f' }).released, [b])
  assert.deepEqual(client.finish({ fileId: 'f' }).released, [])
})
