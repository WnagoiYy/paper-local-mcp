import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resizeEvidence } from '../src/windows/canvas-resize.mjs'

function snapshot(height, pixels, count = 1) {
  return {
    windowDpi: 144,
    rows: [
      { role: 'Button', name: '33%' },
      { role: 'Text', name: '33%' },
      { role: 'Image' },
      { role: 'Button', name: 'Share' },
    ],
    data: { props: { width: '100', height: String(height) } },
    canvas: Array.from({ length: count }, (_, i) => ({
      key: String(i),
      role: 'Group',
      parent: null,
      screenBounds: { width: 50, height: pixels },
    })),
  }
}
test('rounded zoom, subpixel change and matching siblings', () => {
  const check = (h, px) => resizeEvidence(snapshot(100, 50, 2), snapshot(h, px, 2), 'height')
  assert.equal(check(101, 50).observation, 'no-measurable-change')
  assert.equal(check(98, 49).observation, 'ambiguous')
  assert.equal(check(101, 49).observation, 'no-match')
})
test('discard stale geometry, missing data, text and offscreen elements', () => {
  const a = snapshot(100, 50)
  const b = snapshot(102, 51)
  const read = (overrides) => resizeEvidence(a, { ...b, ...overrides }, 'height').observation
  assert.equal(read({ windowDpi: 96 }), 'scale-changed')
  assert.equal(read({ canvas: null }), 'unavailable')
  assert.equal(read({ canvas: [{ ...b.canvas[0], key: 'other' }] }), 'tree-changed')
  assert.equal(read({ canvas: [{ ...b.canvas[0], offscreen: true }] }), 'no-match')
  a.canvas[0].role = b.canvas[0].role = 'Text'
  assert.equal(read({}), 'no-match')
})
