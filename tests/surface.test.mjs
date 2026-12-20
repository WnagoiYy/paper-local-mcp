import test from 'node:test'
import assert from 'node:assert/strict'
import { snapshot, changes, observe } from '../src/desktop/surface.mjs'
const fixture = (size = 16, page = 'P1') =>
  [
    '42 document (文档) Paper Value: https://app.paper.design/file/example/' +
      page +
      '/A ID: RootWebArea',
    '50 group (组) ID: root',
    '51 text (文本) 同名',
    '52 text (文本) 同名',
    '53 button (按钮) Canvas',
    '54 text (文本) X',
    '55 text field (编辑) (settable, string) Value: 350',
    '56 combo box (组合框) (settable, string) Width Value: 540 ID: example',
    '57 button (按钮) Font style ID: example',
    '58 combo box (组合框) (settable, string) Value: ' + size + ' ID: example',
    '59 combo box (组合框) (settable, string) Value: 24 ID: example',
    '60 combo box (组合框) (settable, string) Value: 0% ID: example',
  ].join('\n')
test('surface properties are hints, not persistent text identities', () => {
  const before = snapshot(fixture())
  assert.deepEqual(before.text, ['同名', '同名'])
  assert.equal(before.props.x, '350')
  assert.equal(before.props.width, '540')
  assert.deepEqual(changes(before, snapshot(fixture(17))), [
    { field: 'fontSize', from: '16', to: '17' },
  ])
  assert.throws(() => changes(before, snapshot(fixture(16, 'P2'))), /page changed/)
  assert.throws(() => snapshot('unrelated window'), /unavailable/)
})
test('surface observation emits a changed property and stops on cancellation', async () => {
  const controller = new AbortController()
  let size = 16
  const result = await observe(async () => fixture(size++), {
    signal: controller.signal,
    interval: 200,
    duration: 3000,
    onChange: () => controller.abort(),
  })
  assert.equal(result.samples, 2)
  assert.equal(result.events, 1)
})
