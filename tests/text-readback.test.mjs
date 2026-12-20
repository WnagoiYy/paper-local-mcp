import test from 'node:test'
import assert from 'node:assert/strict'
import { textReadback } from '../src/web/text-readback.mjs'

test('readback isolates documents, expires and excludes truncated observations', () => {
  let now = 0
  const tracker = textReadback(() => now)
  const page = { fileId: 'f', pageId: 'p' }
  const record = (nodeId) => tracker.record('doc', { ...page, nodeId, text: 'a\r\nb c' })
  function check(id, target = {}, flags = {}) {
    const node = { id, textContent: 'a\nb\u00a0c', editing: false, textTruncated: false, ...flags }
    tracker.compare('new', { ...page, ...target, nodes: [node] })
    return node.writeReadback
  }
  for (let i = 0; i <= 50; i++) record(String(i))
  assert.equal(check('0'), undefined)
  assert.equal(check('1', { pageId: 'q' }), undefined)
  assert.equal(check('1', { fileId: 'g' }), undefined)
  assert.equal(check('1', {}, { textTruncated: true }).matches, null)
  assert.equal(check('1', {}, { editing: undefined }).matches, null)
  assert.equal(check('1').matches, true)
  now = 900000
  assert.equal(check('1'), undefined)
})
