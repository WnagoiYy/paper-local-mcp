import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileInsert, compileChildren } from '../src/desktop/insert.mjs'
import { inlineInput } from '../src/desktop/inline-insert.mjs'
import { validatedValue } from '../desktop.mjs'

const compile = (src, format = 'html', reuse) => compileInsert(src, format, validatedValue, reuse)
test('inline JSX and HTML preserve offset, case and spacing in a single leaf', () => {
  const html = '<p>Today <u>6</u>/<span style="color:#F00">8</span></p>'
  const jsx = '<p>Today <u>6</u>/<span style={{color:"#F00"}}>8</span></p>'
  const plan = compile(html)
  assert.deepEqual(compile(jsx, 'jsx'), plan)
  assert.equal(plan.count, 1)
  assert.equal(plan.tree.text, 'Today 6/8')
  assert.deepEqual(
    plan.tree.runs.map((r) => [r.start, r.end, r.text]),
    [
      [6, 7, '6'],
      [8, 9, '8'],
    ],
  )
  assert.equal(compileChildren(html + html, 'html', validatedValue).count, 2)
  const read = compile(
    readFileSync(new URL('../examples/RichText.readback.jsx', import.meta.url), 'utf8'),
    'jsx',
  )
  assert.equal(read.count, 1)
  assert.equal(read.tree.text, '45')
  assert.equal(read.tree.runs[1].underline, true)
  assert.deepEqual(
    read.tree.runs.map((r) => r.styles.find((s) => s.property === 'fill').desired),
    ['48BCAF', '000000'],
  )
  const wrap = compile('<div><p><u>山</u>海</p></div>', 'html', '山海')
  assert.equal(wrap.tree.children[0].runs[0].text, '山')
  assert.equal(compile('<p>a<br>b</p>').tree.text, 'a\nb')
  assert.equal(compile('<p>' + 'a'.repeat(65) + '</p>').characters, 65)
})
test('invalid inline creation fails in preflight', () => {
  for (const content of [
    '<u>中文</u>',
    '<u>a </u>b',
    '<u><u>a</u></u>',
    'a<br><br>b',
    '<span onclick="x">a</span>',
    '<u style="width:1px">a</u>',
    '<u>a</u>'.repeat(33),
    'a'.repeat(257),
  ])
    assert.throws(() => compile('<p>' + content + '</p>'), content)
})
test('inline dispatch rejects unknown keys, other rows, stale selection, mismatched stage and read-mode writes', () => {
  const calls = []
  const base = {
    sky: { press_key: (a) => calls.push(a), set_value: (a) => calls.push(a) },
    window: {},
    validate: validatedValue,
    state: { accessibility: { selected_text: '4' } },
    p: {
      node: { kind: 'text', editorParts: ['45'], underline: false },
      addressHint: 'a',
      fields: { fill: { index: 5, value: '000000' } },
    },
  }
  const input = (action, extra = {}, key, anchor = 'a') =>
    inlineInput({
      ...base,
      step: {
        args: { action, mode: 'write', phrase: '4', property: 'fill', desired: '48BCAF', ...extra },
        key,
        anchor,
      },
    })
  assert.throws(() => input('home', {}, 'Control_L+End'))
  assert.throws(() => input('select', {}, 'Shift_L+Left+Return'))
  assert.throws(() => input('home', {}, 'Control_L+Home', 'b'))
  assert.throws(() => input('constructor'))
  assert.throws(() => input('underline', { mode: 'read' }))
  assert.throws(() => input('underline', { phrase: '5' }))
  assert.throws(() => input('commit_inline'))
  assert.throws(() => input('stage_inline', { expected: '000000', property: 'width' }))
  assert.throws(() => input('stage_inline', { expected: '000000', phrase: '5' }))
  assert.throws(() => input('stage_inline', { expected: '000000', mode: 'read' }))
  assert.deepEqual(calls, [])
  input('stage_inline', { expected: '000000' })
  assert.deepEqual(calls, [{ window: {}, element_index: 5, value: '48BCAF' }])
})
