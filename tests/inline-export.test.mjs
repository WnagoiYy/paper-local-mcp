import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '@babel/parser'
import { renderedJSX } from '../src/web/rendered-jsx.mjs'
import { inlineText } from '../src/web/inline-text.mjs'
const render = (text, spans, react = false, extra = {}) =>
  renderedJSX(
    {
      fileId: 'sample',
      pageId: 'one',
      rows: [
        { id: 'a', name: 'Hero', parentId: null, style: {}, asset: false, text, spans, ...extra },
      ],
    },
    { fileId: 'sample', nodeId: 'a', styles: 'inline' },
    react,
  )
test('inline text exports preserve Unicode, escaped characters, line breaks and exact style boundaries', () => {
  const text = '🌄\nA & <b>\n九'
  const spans = [
    { length: 2, style: {} },
    { length: 7, style: { fontWeight: '700', color: 'rgb(2, 16, 255)' } },
    { length: 1, style: { fontStyle: 'italic' } },
  ]
  const { innerHtml, jsx } = render(text, spans)
  assert.equal(inlineText(innerHtml).text, text)
  assert.match(innerHtml, /color:#0210ff/)
  assert.match(innerHtml, /A &amp; &lt;b&gt;/)
  assert.match(jsx, /fontWeight/)
  parse(render(text, spans, true).code, { sourceType: 'module', plugins: ['jsx'] })
})
test('layout-independent type styles are exported without promising unsupported text writes', () => {
  const data = render('X', [{ length: 1, style: { fontSize: '22px', letterSpacing: '-1px' } }])
  assert.match(data.jsx, /22px/)
  assert.equal(data.innerHtml, undefined)
  assert.equal(
    render('X', [{ length: 1, style: { fontWeight: '700' } }], false, {
      style: { fontWeight: '500' },
    }).innerHtml,
    undefined,
  )
  assert.match(
    render('A\nB', undefined, false, { style: { whiteSpace: 'normal' } }).jsx,
    /pre-wrap/,
  )
  assert.deepEqual(render('X', undefined, false, { inlineOmitted: true }).omittedInlineStyleNodes, [
    'a',
  ])
})
test('reject invalid ranges, split emoji, unexpected properties and unsafe style values', () => {
  for (const spans of [
    [
      { length: 1, style: {} },
      { length: 1, style: {} },
    ],
    [{ length: 3, style: {} }],
    [{ length: 2, style: { position: 'absolute' } }],
    [{ length: 2, style: { color: 'url(x)' } }],
  ])
    assert.throws(() => render('🌄', spans))
  assert.throws(() => render('abc', [{ length: 2, style: {} }]), /Incomplete/)
})
