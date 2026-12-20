import test from 'node:test'
import assert from 'node:assert/strict'
import { canvasScale, relativeBox } from '../src/windows/canvas-layout.mjs'
import { canvasTree } from '../src/windows/canvas-tree.mjs'
const rows = [
  { role: 'Button', name: '50%' },
  { role: 'Text', name: '50%' },
  { role: 'Image' },
  { role: 'Button', name: 'Share' },
]
const windowDpi = 144
const parent = {
  role: 'Group',
  text: null,
  offscreen: false,
  key: 'parent',
  parent: null,
  screenBounds: { x: -210, y: 30, width: 300, height: 150 },
}
const child = {
  ...parent,
  key: 'child',
  parent: 0,
  screenBounds: { x: -225, y: 45, width: 75, height: 30 },
}
test('verify zoom label and DPI before estimating relative boxes', () => {
  const scale = canvasScale({ rows, windowDpi })
  assert.equal(scale.screenPixelsPerCssPixel, 0.75)
  assert.deepEqual(relativeBox(child, parent, scale), {
    left: -20,
    top: 20,
    width: 100,
    height: 40,
  })
  assert.deepEqual(relativeBox(parent, null, scale), { width: 400, height: 200 })
  assert.equal(relativeBox({ ...child, offscreen: true }, parent, scale), undefined)
  for (const bad of [
    { rows },
    { rows: [...rows, ...rows], windowDpi },
    { rows: rows.slice(0, 3), windowDpi },
    { rows, windowDpi: 0 },
  ])
    assert.equal(canvasScale(bad), undefined)
})
test('JSX export can omit estimates and zoom changes invalidate cached references', () => {
  const s = {
    view: { session: 'one' },
    data: { fileId: 'file', pageId: 'p' },
    rows,
    windowDpi,
    canvas: [parent, child],
  }
  const tree = canvasTree(() => 1)
  const nodeId = tree.info(s).canvasRoots[0].id
  const args = { fileId: 'file', nodeId }
  const jsx = tree.read(s, args, 'get_jsx')
  assert.equal(jsx.layout.measured, 2)
  assert.match(jsx.jsx, /"left":"-20px"/)
  assert.doesNotMatch(jsx.jsx, /-225px/)
  const simple = tree.read(s, { ...args, estimateLayout: false }, 'export_jsx')
  assert.equal(simple.layout.mode, 'structure')
  assert.doesNotMatch(simple.code, /absolute|400px/)
  assert.throws(() => tree.read({ ...s, windowDpi: 96 }, args, 'get_jsx'), /changed/)
})
