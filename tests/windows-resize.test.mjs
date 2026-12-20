import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resizeEvidence, positionEvidence } from '../src/windows/canvas-resize.mjs'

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
test('signed movement evidence rejects camera shifts, ambiguous roots and orthogonal movement', () => {
  const a = snapshot(100, 50)
  a.cameraBounds = { x: 200, y: 100 }
  Object.assign(a.data.props, { x: '0', y: '-20' })
  Object.assign(a.canvas[0].screenBounds, { x: 200, y: 90 })
  const b = structuredClone(a)
  b.data.props.y = '-30'
  b.canvas[0].screenBounds.y = 85
  const read = () => positionEvidence(a, b, 'y')
  assert.equal(read().observation, 'single-match')
  assert.equal(read().observedDeltaPx, -5)
  assert.equal(read().identityVerified, false)
  b.cameraBounds.y -= 5
  assert.equal(read().observation, 'camera-changed')
  b.cameraBounds.y += 5
  b.canvas[0].screenBounds.x++
  assert.equal(read().observation, 'other-geometry-changed')
  b.canvas[0].screenBounds.x--
  for (const s of [a, b]) s.canvas.push({ ...s.canvas[0], key: 'duplicate' })
  assert.equal(read().observation, 'no-unique-root')
})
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
