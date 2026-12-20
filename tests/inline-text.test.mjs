import test from 'node:test'
import assert from 'node:assert/strict'
import { inlineText } from '../src/web/inline-text.mjs'
test('parse supported inline styles into literal Unicode text without forwarding HTML', () => {
  const out = inlineText(
    '<strong>一<em>二</em></strong><br><span style="color:#aAbBcC; text-decoration:underline">✨ &amp; &lt;i&gt;</span>',
  )
  assert.equal(out.text, '一二\n✨ & <i>')
  assert.deepEqual(out.parts[1].styles, { fontWeight: '700', fontStyle: 'italic' })
  assert.deepEqual(out.parts.at(-1).styles, {
    color: 'rgb(170, 187, 204)',
    textDecoration: 'underline',
  })
  assert.equal(inlineText('a'.repeat(4096)).text.length, 4096)
})
test('reject unsupported attributes, CSS, embedded content and ambiguous markup', () => {
  for (const html of [
    '<a href="/">x</a>',
    '<i onclick="a()">x</i>',
    '<svg/>',
    '<img src=x>',
    '<script>hi</script>',
    '<span style="background-image:url(x)">x</span>',
    '<span style="color:#abcd">x</span>',
    '<span style="font-size:13px">x</span>',
    '<b>missing end',
    '<u> </u>',
    '<b>x</b>'.repeat(65),
    '<b>'.repeat(14) + 'x' + '</b>'.repeat(14),
  ])
    assert.throws(() => inlineText(html), html)
})
