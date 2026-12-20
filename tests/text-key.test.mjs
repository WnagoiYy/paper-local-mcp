import { test } from 'node:test'
import assert from 'node:assert/strict'
import { literalKey, canTypeBody } from '../src/design/text-key.mjs'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { compileInsert, buildTree } from '../src/desktop/insert.mjs'

test('all 95 printable US keys map to different literal strokes with no control shortcuts', () => {
  const strokes = Array.from({ length: 95 }, (_, i) => literalKey(String.fromCharCode(i + 32)))
  assert.equal(new Set(strokes).size, 95)
  for (const key of strokes) assert.match(key, /^(Shift_L\+)?[a-z0-9]+$/)
  assert.equal(literalKey('H'), 'Shift_L+h')
  assert.equal(literalKey('!'), 'Shift_L+1')
  assert.equal(literalKey('+'), 'Shift_L+equal')
  for (const c of ['Control_L+v', 'Enter', '\n', '\r', '\t', '文', '', null])
    assert.throws(() => literalKey(c))
  for (const s of [' 7', '7 ', '7  A', '\n', '测试', 'A'.repeat(65)])
    assert.equal(canTypeBody(s), false)
})
test('mixed text plans require the exact prefix after a hidden space', () => {
  const plan = compileInsert('<span>7 Hi!</span>', 'jsx', validatedValue)
  const it = buildTree(plan)
  const s = {
    layers: [{ name: 'Text', type: 'text', index: 1 }],
    node: { kind: 'text', textInEditor: '' },
  }
  assert.equal(it.next().value.op, 'choose_tool')
  assert.equal(it.next({ layers: [] }).value.op, 'create_text')
  assert.equal(it.next(s).value.args.literal, '7')
  s.node.textInEditor = '7'
  assert.equal(it.next(s).value.args.literal, ' ')
  const next = it.next({ ...s, pendingSpace: '7 ' }).value
  assert.deepEqual(next.args, { expected: '', expectedEditor: '7 ', offset: 2, literal: 'H' })
  s.node.textInEditor = '7H'
  assert.throws(() => it.next(s), /differs/)
})
test('desktop MCP checks the next keystroke after a space and detects IME replacement', async () => {
  const window = { app: 'C:\\Paper.exe' }
  let text = '7',
    selection
  const keys = []
  const sky = {
    get_window_state: async () => ({
      window,
      accessibility: {
        selected_text: selection,
        tree: [
          '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/n ID: RootWebArea',
          '2 group (组) ID: root',
          '3 group (组)',
          '4 text (文本) ' + text.trimEnd(),
          '5 button (按钮) File',
          '6 combo box (组合框) (settable, string) Width Value: 80 ID: w',
          '7 button (按钮) Font style ID: f',
          ...[20, 28, 0].map(
            (v, i) => i + 8 + ' combo box (组合框) (settable, string) Value: ' + v + ' ID: f' + i,
          ),
        ].join('\n'),
      },
    }),
    press_key: async ({ key }) => {
      keys.push(key)
      text =
        key === 'space' && text === 'Hi'
          ? 'HIGH '
          : (selection ? '' : text) + { space: ' ', 'Shift_L+h': 'H', 7: '7' }[key]
      selection = undefined
    },
  }
  const d = await openDesktop(sky, window)
  try {
    let s = await d.call('get_selection')
    const send = async (literal, expectedEditor, expected = '') => {
      const r = await d.call('set_text_content', {
        file: s.file,
        page: s.page,
        revision: s.revision,
        literal,
        expectedEditor,
        expected,
        offset: expected ? 0 : expectedEditor.length,
      })
      s = r.after
      return r
    }
    assert.equal((await send(' ', '7')).editorMatches, false)
    assert.equal(s.pendingSpace, '7 ')
    assert.equal((await send('H', '7 ')).editorMatches, true)
    assert.equal(text, '7 H')
    text = 'Hi'
    s = await d.call('get_selection')
    assert.equal((await send(' ', 'Hi')).editorMatches, false)
    assert.equal(s.pendingSpace, undefined)
    selection = 'HIGH '
    s = await d.call('get_selection')
    assert.equal((await send('7', selection, selection)).editorMatches, true)
    assert.deepEqual(keys, ['space', 'Shift_L+h', 'space', '7'])
  } finally {
    await d.close()
  }
})
