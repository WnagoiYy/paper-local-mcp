import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBody, editorInfo, textPlan, textFlow } from '../src/design/text-update.mjs'
import { textChords } from '../src/design/text-key.mjs'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { buildTree, compileInsert } from '../src/desktop/insert.mjs'

const before = '日出 06:53 · 云海',
  after = '日出 06:42 · 云海'
const editor = (text, selectedText, underline = false) => ({
  node: {
    kind: 'text',
    editorParts: text.split('\n'),
    textInEditor: text,
    fullTextSelected: selectedText === text,
    underline,
  },
  selectedText,
})
test('HTML content preserves line breaks and entities without accepting other formatting, shortcuts or scripts', () => {
  assert.deepEqual(parseBody('<u>paper &amp; ink<br>DESIGN!</u>'), {
    text: 'paper & ink\nDESIGN!',
    underline: true,
  })
  for (const html of [
    '',
    'x<br><br>y',
    'x<br>',
    '<span onclick="x">Text</span>',
    '<u>x</u>y',
    '<script>x</script>',
    '<img src="x">',
    '<b>x</b>',
    'a\tb',
    ' a',
  ])
    assert.throws(() => parseBody(html))
  const runs = textChords('paper local 2026\nDESIGN!')
  assert.deepEqual(
    runs.map((r) => r.key),
    ['p+a+p+e+r+space+l+o+c+a+l+space+2+0+2+6', 'Return', 'Shift_L+d+e+s+i+g+n+1'],
  )
  const keys = textChords('Ctrl+V Shift_L+Delete')
    .map((r) => r.key)
    .join('+')
  assert.doesNotMatch(keys, /Control|Delete|Alt|Escape|Meta/)
  assert.equal(textChords('a'.repeat(41)).length, 3)
  assert.throws(() => textChords('日出'))
})
test('multiline selection is authoritative, separate inline runs never imply a line break', () => {
  const canvas = '1 group (组)\n 2 text (文本) first\n 3 text (文本) last\n'
  assert.equal(editorInfo(canvas, [], 'first\r\nlast').textInEditor, 'first\nlast')
  assert.equal(editorInfo(canvas, [], 'firstlast').textInEditor, 'firstlast')
  assert.equal(editorInfo(canvas, [], 'first').textInEditor, null)
  assert.equal(editorInfo(canvas, [], undefined).fullTextSelected, false)
  assert.equal(editorInfo(canvas, [], 'last').fullTextSelected, false)
})
test('mixed Chinese edit extends only a matching prefix, checks the old substring and reopens after input', () => {
  const it = textFlow(editor(before, before), parseBody(after))
  assert.equal(it.next().value.op, 'home')
  assert.equal(it.next(editor(before)).value.selection, '日出 06:')
  assert.equal(it.next(editor(before, '日出 0')).value.key, 'Shift_L+Right')
  assert.equal(it.next(editor(before, '日出 06')).value.extendFrom, '日出 06')
  assert.equal(it.next(editor(before, '日出 06:')).value.op, 'collapse')
  assert.equal(it.next(editor(before)).value.selection, '53')
  assert.equal(it.next(editor(before, '5')).value.key, 'Shift_L+Right')
  assert.equal(it.next(editor(before, '53')).value.key, '4+2')
  assert.equal(it.next(editor(after)).value.op, 'select_all')
  assert.equal(it.next(editor(after, after)).value.op, 'finish')
  assert.equal(it.next({ node: {} }).value.op, 'reopen')
  assert.equal(it.next(editor(after, after)).value.op, 'exit')
  assert.equal(it.next({ node: {} }).value.verified, true)
  assert.throws(() => textPlan('云南', '云海'))
  assert.equal(textPlan('风景', '2026 风景 v2').at(-1).expected, '2026 风景 v2')
  assert.equal(textPlan('👩🏽‍💻 01 🌊', '👩🏽‍💻 42 🌊').find((s) => s.op === 'select').selection, '👩🏽‍💻 ')
})
test('disjoint edits preserve Chinese and emoji, validate the entire request and move right to left', () => {
  const target = '1 日出 06:42 · 云海 2'
  const steps = textPlan(before, target)
  assert.deepEqual(
    steps.filter((s) => s.op === 'input').map((s) => s.text),
    [' 2', '42', '1 '],
  )
  assert.deepEqual(
    steps.filter((s) => s.op === 'select').map((s) => s.selection),
    ['日出 06:', '53'],
  )
  assert.equal(steps.at(-1).expected, target)
  for (const [source, wanted] of [
    ['春 2025 秋 2026', '春 35 秋 2027'],
    ['🌞 06:00\n🌊 18:00', '🌞 07:30\n🌊 19:30'],
    ['👩🏽‍💻7号2', '👩🏽‍💻17号32'],
    ['日出 08:00 云海', '日出 8:00 云海'],
    ['云海 ' + '0'.repeat(39) + ' 里', '云海 ' + '2'.repeat(41) + ' 里'],
    ['1 个标题 42', '10 个标题 40'],
  ]) {
    const it = textFlow(editor(source, source), { text: wanted })
    const planned = textPlan(source, wanted)
    let next = it.next()
    for (const step of planned) {
      assert.deepEqual(next.value, step)
      next = it.next(editor(step.expected, step.selection))
    }
    assert.equal(next.value.op, 'select_all')
    assert.equal(planned.at(-1).expected, wanted)
  }
  assert.throws(() => textPlan('01 海 02', '02 山 09'), /Unicode/)
  assert.throws(() => textPlan('01 海 02', '海 09'), /entire run/)
  assert.throws(() => textPlan('日出 01\n云海', '日出 02 云海'), /line breaks/)
})
test('wrong, stalled or overshot selection, IME replacement and false verification stop editing', () => {
  for (const selected of ['日落', '日出 06:5', '', '日出']) {
    const it = textFlow(editor(before, before), parseBody(after))
    it.next()
    it.next(editor(before))
    it.next(editor(before, '日出'))
    assert.throws(() => it.next(editor(before, selected)), /Selection/)
  }
  const typing = textFlow(editor('x', 'x'), parseBody('hi'))
  assert.equal(typing.next().value.op, 'input')
  assert.throws(() => typing.next(editor('HIGH')), /Unexpected/)
  const proof = textFlow(editor(before, before), parseBody(before))
  proof.next()
  proof.next({ node: {} })
  assert.throws(() => proof.next(editor(after, after)), /Reopened/)
})
test('new JSX leaves batch runs into reviewed key chords and retain exact prefixes', () => {
  const it = buildTree(compileInsert('<span>paper local 2026</span>', 'jsx', validatedValue))
  it.next()
  it.next({ layers: [] })
  const step = it.next({
    layers: [{ index: 1, type: 'text', name: 'Text' }],
    node: { kind: 'text', textInEditor: '' },
  }).value
  assert.equal(step.op, 'set_text_content')
  assert.deepEqual(step.args, {
    run: 'paper local 2026',
    expected: '',
    expectedEditor: '',
    offset: 0,
  })
  assert.throws(() => it.next({ node: { kind: 'text', textInEditor: 'paper' } }), /differs/)
})

function mockWindow() {
  const window = { app: 'C:\\Paper.exe' }
  let rename = false,
    editing = false,
    text = 'paper local 2026\nDESIGN!',
    selection,
    underlined = false
  const keys = []
  const tree = () => {
    const parts = text.split('\n')
    const label = text.replace('\n', ' ').slice(0, 20) + (text.length > 20 ? '…' : '')
    const name = label.replace(' DESIGN', 'DESIGN').replace(' DES…', 'DES…')
    return [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/t ID: RootWebArea',
      '2 group (组) ID: root',
      '3 text (文本) ' + parts[0],
      ...(parts.length > 1 ? ['4 text (文本) ', '5 text (文本) ' + parts[1]] : []),
      ...(editing ? ['6 group (组)', ...parts.map((s, i) => 7 + i + ' text (文本) ' + s)] : []),
      '9 button (按钮) File',
      '10 text (文本) Pages',
      '11 button (按钮)',
      '12 group (组)',
      '13 text (文本) Test',
      '14 group (组)',
      '15 text (文本) Aa',
      rename
        ? '16 text field (编辑) (settable, string) Value: ' + name + ' ID: name'
        : '16 text (文本) ' + label,
      '17 button (按钮) What’s new ID: test',
      '18 combo box (组合框) (settable, string) Width Value: Fit ID: w',
      '19 button (按钮) Font style ID: f',
      ...[32, 42, '0%'].map(
        (v, i) => 20 + i + ' combo box (组合框) (settable, string) Value: ' + v + ' ID: f' + i,
      ),
      '23 text (文本) Underline',
      '24 button (按钮)',
      '25 image (图形)',
      ...(underlined ? ['26 text field (编辑) (settable, string) Value: 1'] : []),
      '27 text (文本) Stroke',
    ].join('\n')
  }
  const sky = {
    get_window_state: async () => ({
      window,
      accessibility: { tree: tree(), selected_text: selection },
    }),
    click: async ({ element_index }) => assert.equal(element_index, 16),
    press_key: async ({ key }) => {
      keys.push(key)
      if (key === 'Control_L+r') {
        rename = true
        return
      }
      if (key === 'Escape') {
        rename = false
        editing = false
        selection = undefined
        return
      }
      if (key === 'Return' && !editing) {
        editing = true
        selection = text
        return
      }
      if (key === 'Control_L+a') {
        selection = text
        return
      }
      if (key === 'Control_L+u') {
        underlined = !underlined
        return
      }
      const chars = {
        'l+o+c+a+l+space+p+a+p+e+r+space+2+0+2+6': 'local paper 2026',
        Return: '\n',
        'Shift_L+d+e+s+i+g+n+1': 'DESIGN!',
      }
      if (!(key in chars)) throw Error('Unexpected key')
      text = (selection ? '' : text) + chars[key]
      selection = undefined
    },
  }
  return { sky, window, keys }
}
test('desktop MCP confirms an automatic multiline name and checks underline, text and JSX after reopening', async () => {
  const { sky, window } = mockWindow(),
    d = await openDesktop(sky, window)
  try {
    let p = await d.call('get_selection')
    const act = async (op, args = {}) => {
      const r = await d.call(op, { file: p.file, page: p.page, revision: p.revision, ...args })
      p = r.after
      return r
    }
    await act('select_layer', p.layers[0])
    await act('begin_rename')
    const proof = await act('cancel_field')
    assert.equal(proof.nodeCheck?.matched, true)
    const updates = [{ nodeId: p.nodeReference.nodeId, html: '<u>local paper 2026<br>DESIGN!</u>' }]
    let r = await act('set_text_content', { fileId: p.file, updates })
    for (const operation of [
      'input',
      'input',
      'input',
      'select_all',
      'underline',
      'finish',
      'reopen',
      'exit',
    ]) {
      assert.equal(r.next?.op, operation, r.warning)
      r = await act('continue_text_content', { operation })
    }
    assert.equal(r.verified, true)
    await act('begin_text')
    const { jsx } = await d.call('get_jsx')
    assert.match(jsx, /local paper 2026\\nDESIGN!/)
    assert.match(jsx, /textDecoration":"underline/)
  } finally {
    await d.close()
  }
})
