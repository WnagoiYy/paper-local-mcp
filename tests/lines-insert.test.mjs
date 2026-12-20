import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validatedValue } from '../desktop.mjs'
import { compileInsert } from '../src/desktop/insert.mjs'
import { parseBody, textFlow, editorInfo } from '../src/design/text-update.mjs'
import { enterLines, lineInput } from '../src/desktop/lines-insert.mjs'
import { checkLines, physicalLines, ambiguousLines } from '../src/design/line-review.mjs'
import { observedJSX } from '../src/export/observed-markup.mjs'
import { toJsx } from '../src/server/jsx.mjs'
import { transformSync } from '@babel/core'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseFragment } from 'parse5'
const plain = '12\n  34\n56'
const raw = '12  \n34\n56'
const compile = (s, format = 'jsx') => compileInsert(s, format, validatedValue)
test('Paper layer-name works in React and both input spellings round-trip with visible spaces', () => {
  for (const text of [plain, '1  2']) {
    const { jsx } = observedJSX({
      row: { type: 'text', name: 'Steps' },
      props: { fontSize: '18' },
      text,
      children: [],
    })
    assert.match(jsx, / layer-name=/)
    assert.equal(compile(jsx).tree.name, 'Steps')
    assert.equal(compile(jsx.replace('layer-name', 'layerName')).tree.name, 'Steps')
    const { code } = transformSync(jsx, {
      plugins: ['@babel/plugin-transform-react-jsx'],
      configFile: false,
      babelrc: false,
      comments: false,
    })
    const markup = renderToStaticMarkup(Function('React', 'return ' + code)(React))
    const span = parseFragment(markup).childNodes[0]
    assert.equal(span.childNodes[0].value, text)
    assert.ok(span.attrs.some((a) => a.name === 'layer-name' && a.value === 'Steps'))
    assert.match(span.attrs.find((a) => a.name === 'style').value, /white-space:pre-wrap/)
  }
  const draft = toJsx({ tag: 'span', attrs: { 'layer-name': 'Steps' }, children: ['x'] })
  assert.match(draft, / layer-name=/)
  assert.equal(compile(draft).tree.name, 'Steps')
  assert.throws(() => compile('<p layerName="A" layer-name="B">1</p>'), /duplicate/)
})
test('pre, br, explicit newlines, escaped strings and the native readback all preserve one node', () => {
  const sample = readFileSync(
    new URL('../examples/Multiline.readback.jsx', import.meta.url),
    'utf8',
  )
  for (const plan of [
    compile('<pre>12<br />{"  34"}<br />56</pre>'),
    compile('<span style={{whiteSpace:"pre"}}>{"12\\n  34\\n56"}</span>'),
    compile('<pre>12\n  34\n56</pre>', 'html'),
    compile(sample),
  ]) {
    assert.equal(plan.tree.text, plain)
    assert.equal(plan.count, 1)
  }
  assert.equal(parseBody('12<br>  34<br>56').text, plain)
  assert.equal(compile('<p>' + 'A'.repeat(256) + '</p>').characters, 256)
  for (const html of [
    '<pre>1\n\n2</pre>',
    '<pre> 1</pre>',
    '<pre>1 \n2</pre>',
    '<p>a<br>中文</p>',
    '<p>1<br>  <u>2</u></p>',
    '<p>' + 'a'.repeat(257) + '</p>',
    '<p>1<br data-x="1">2</p>',
  ])
    assert.throws(() => compile(html, 'html'))
})
const full = (selectedText = raw, parts = ['12', '34', '56']) => ({
  file: 'f',
  page: 'p',
  addressHint: 'a',
  layers: [{ type: 'text', name: '12 34 56', index: 20 }],
  fields: { fontSize: { value: '18' } },
  selectedText,
  node: {
    kind: 'text',
    ...editorInfo(
      '1 group (组)\n' + parts.map((x, i) => i + 2 + ' text (文本) ' + x + '\n').join(''),
      [],
      selectedText,
    ),
  },
})
const start = full(raw.replaceAll('\n', '\r\n'))
function read(it, lines, drift) {
  let result = it.next()
  for (let count = 0; !result.done && count < 20; count++) {
    const {
      args: { action, line },
      op,
    } = result.value
    assert.equal(op, 'review_line')
    const s =
      action === 'line_end' ? lines[line - 1] : action === 'extend_break' ? lines[line - 2] : ''
    const p = full(s)
    if (drift) drift(p)
    result = it.next(p)
  }
  assert.ok(result.done)
  return result.value
}
test('a full selection alone cannot distinguish trailing spaces from an indent', () => {
  assert.equal(ambiguousLines(start), true)
  assert.equal(read(physicalLines(start), plain.split('\n')), plain)
  assert.equal(read(physicalLines(start), raw.split('\n')), raw)
  assert.throws(() => read(checkLines(start, plain), raw.split('\n')), /indentation/)
  assert.throws(() => read(physicalLines(start), ['12', ' 34', '56']), /disagree/)
  assert.throws(() => read(physicalLines(start), ['12', '  3', '56']), /wrapped/)
  assert.throws(
    () => read(physicalLines(start), plain.split('\n'), (p) => (p.addressHint = 'new')),
    /changed/,
  )
  assert.throws(
    () => read(physicalLines(start), plain.split('\n'), (p) => (p.node.editorParts[1] = 'x')),
    /changed/,
  )
})
test('entering a line requires a verified editor and does not accept arbitrary keys', () => {
  const p = full('', [''])
  const it = enterLines(p, 0, '', plain)
  const step = it.next().value
  assert.equal(step.key, '1+2')
  const keys = []
  const send = (step, selected_text) =>
    lineInput({
      step,
      p,
      sky: { press_key: ({ key }) => keys.push(key) },
      state: { accessibility: { selected_text } },
    })
  assert.throws(() => send({ ...step, key: 'Control_L+v' }), /Unexpected/)
  assert.throws(() => send(step, 'changed'), /selection/)
  send(step)
  assert.deepEqual(keys, ['1+2'])
  const typed = full('', ['12'])
  assert.equal(it.next(typed).value.key, 'Return')
  assert.throws(() => it.next({ ...full('', ['12', '']), layers: [] }), /surrounding/)
})
test('set_text_content reopens and checks actual indents before reporting success', () => {
  const it = textFlow(full('99', ['99']), parseBody('12<br>  34<br>56'))
  let r = it.next()
  const actions = []
  while (!r.done && actions.length < 28) {
    const { op, args, expected } = r.value
    actions.push(op)
    if (op === 'input')
      r = it.next(
        full(
          '',
          expected.split('\n').map((line) => line.trim()),
        ),
      )
    else if (op === 'select_all' || op === 'reopen') r = it.next(start)
    else if (op === 'review_line') {
      const lines = plain.split('\n')
      r = it.next(
        full(
          args.action === 'line_end'
            ? lines[args.line - 1]
            : args.action === 'extend_break'
              ? lines[args.line - 2]
              : '',
        ),
      )
    } else if (op === 'finish' || op === 'exit') r = it.next({ node: {} })
    else assert.fail(op)
  }
  assert.equal(actions.filter((x) => x === 'review_line').length, 8)
  assert.equal(r.value.verified, true)
  assert.equal(r.value.text, plain)
})
