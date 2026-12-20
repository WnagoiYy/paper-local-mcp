import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transformSync } from '@babel/core'
import jsxTransform from '@babel/plugin-transform-react-jsx'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'
import { format } from 'prettier'
import { batchResult, exportLibraryComponent } from '../src/desktop/desktop-batch.mjs'
import { searchObservations } from '../src/desktop/desktop-search.mjs'

const id = (i) => 'ui1.shared.' + i + '.' + 'a'.repeat(32)
test('component export binds to its checked library row across renamed instances and rejects overrides and ambiguity', () => {
  const { add, nodes, links } = table()
  const component = { name: 'PageCount', componentId: 'local' }
  const entry = { instance: 'PageCount', hasOverrides: false, libraryEntry: component }
  const req = { fileId: 'f', componentId: 'local' }
  const run = (a = req) => exportLibraryComponent({ file: 'f', page: 'p' }, a, nodes, links)
  add(null, 'Counter 1', box, entry)
  add(0, '7', text, { kind: 'text', text: '7' })
  assert.match(run().code, /default function PageCount/)
  assert.equal(run().definitionAvailable, false)
  assert.throws(() => run({ ...req, fileId: 'other' }))
  assert.throws(() => run({ ...req, componentId: 'PageCount' }))
  nodes[0].hasOverrides = true
  assert.throws(() => run())
  nodes[0].hasOverrides = false
  add(null, 'Counter 2', box, entry)
  add(2, '8', text, { kind: 'text', text: '8' })
  assert.throws(() => run(), /observedRoot/)
  assert.match(run({ ...req, observedRoot: nodes[2].row }).code, /\{"8"\}/)
})
function table() {
  const nodes = [],
    links = []
  function add(parent, name, props, extra = {}) {
    const i = nodes.length
    const row = { name, index: 100 + i }
    nodes.push({ id: id(i), row, props, at: 29, ...extra })
    if (parent != null) links.push({ parent: nodes[parent].row, child: row })
    return i
  }
  const exportRoot = (styles = 'inline') =>
    batchResult('export_jsx', { file: 'f', page: 'p' }, { nodeIds: [id(0)], styles }, nodes, links)
  return { add, exportRoot, nodes, links }
}
const box = { width: 'Fit', height: 'Fit', opacity: '100%', gap: '8' }
const text = {
  width: 'Fit',
  height: 'Fit',
  opacity: '100%',
  fontSize: '20',
  lineHeight: '28',
  fill: '000000',
}
const compiled = (source) =>
  transformSync(source, {
    babelrc: false,
    configFile: false,
    plugins: [[jsxTransform, { runtime: 'classic' }]],
  }).code

test('native PageCount module snapshots compile and render as a default React component in both styles', async () => {
  const { add, exportRoot } = table()
  add(
    null,
    'PageCount',
    {
      ...box,
      x: '373',
      y: '-87',
      paddingX: '14',
      paddingY: '6',
      fill: 'D8EBBD',
      borderRadius: '24',
    },
    { instance: 'PageCount' },
  )
  add(0, '7', text, { kind: 'text', text: '7' })
  for (const mode of ['inline', 'tailwind']) {
    const result = exportRoot(mode)
    const name = mode === 'inline' ? 'PageCount.export' : 'PageCount.tailwind'
    const snapshot = readFileSync(new URL('../examples/' + name + '.jsx', import.meta.url), 'utf8')
    const normalize = (source) => format(source, { parser: 'babel' })
    assert.equal(await normalize(result.code), await normalize(snapshot))
    assert.doesNotMatch(result.code, /ui1\.| id=|layerName|373px/)
    assert.equal(result.count, 2)
    assert.equal(result.originalSource, false)
    assert.equal(result.maxAgeMs, 120000)
    // Only execute fixed repository fixtures, never application input.
    const code =
      'import React from ' +
      JSON.stringify(import.meta.resolve('react')) +
      ';\n' +
      compiled(snapshot)
    const mod = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
    const html = renderToStaticMarkup(React.createElement(mod.default))
    assert.match(html, />7<\/span>/)
    assert.match(html, /background-color:#D8EBBD/)
    assert.match(html, /line-height:28px/)
    assert.equal(html.includes('class='), mode === 'tailwind')
  }
})
test('matching helpers deduplicate by actual code, changed nested instances stay expanded in document order', () => {
  const { add, exportRoot } = table()
  add(null, 'React', box)
  for (const label of ['1', '1', '2']) {
    const row = add(0, 'Badge', box, { instance: 'Badge' })
    add(row, 'digit', text, { kind: 'text', text: label })
  }
  const shell = add(0, 'card', box, { instance: 'Container' })
  const custom = add(shell, 'highlight', box, { instance: 'Badge', hasOverrides: true })
  add(custom, 'digit', text, { kind: 'text', text: 'changed' })
  const { code, helpers, renderedInstances } = exportRoot()
  assert.deepEqual(
    helpers.map((h) => [h.name, h.uses]),
    [
      ['Badge', 2],
      ['Badge2', 1],
    ],
  )
  assert.match(code, /default function React2/)
  assert.equal(code.match(/<Badge \/>/g).length, 2)
  assert.match(code, /\{"changed"\}/)
  assert.deepEqual(
    renderedInstances.map((n) => n.component),
    ['Container', 'Badge'],
  )
  assert.equal(renderedInstances[0].nestedOverrides, true)
  assert.equal(renderedInstances[1].overrides, null)
  compiled(code)
})
test('preserve known free offsets, flag omitted assets and emit a single import for multiple shaders', () => {
  const { add, exportRoot } = table()
  add(null, '9 中文', { width: '90', height: '100' })
  add(0, 'Photo', { x: '0', y: '0' }, { imageFill: { width: 80, height: 80 } })
  for (const x of ['-4', '12'])
    add(
      0,
      'StaticMeshGradient',
      { x, y: '3', width: '100', height: '40' },
      {
        kind: 'shader',
        shader: {
          type: 'StaticMeshGradient',
          editing: [],
          props: { colors: ['#123456'], mixing: 0.45 },
        },
      },
    )
  const r = exportRoot('tailwind')
  assert.equal(r.code.match(/import \{ StaticMeshGradient \}/g).length, 1)
  assert.equal(r.code.match(/<StaticMeshGradient /g).length, 2)
  assert.match(r.code, /default function Layer9/)
  assert.match(r.code, /"left":"-4px"/)
  assert.equal(r.missingAssets.length, 1)
  assert.equal(r.freeLayouts.length, 1)
  compiled(r.code)
})
test('known missing children stop module export, and quotes in labels and text are not executable source', () => {
  const { add, exportRoot, nodes } = table()
  add(null, '99); throw new Error("unsafe")', box)
  add(0, 'X', text, { kind: 'text', text: '你好\n</span>{globalThis.x=1}"' })
  add(0, 'Y', text, { kind: 'text', text: '7' })
  const r = exportRoot()
  assert.doesNotMatch(r.code, /throw new Error/)
  assert.match(r.code, /你好\\n/)
  compiled(r.code)
  nodes.pop()
  assert.throws(() => exportRoot(), /expired or uninspected.*"Y"/)
})
test('longer module TTL never extends search or update access and is cleared by an actual change', () => {
  let now = 0
  const s = searchObservations(() => now)
  const p = {
    file: 'f',
    page: 'p',
    props: { width: '30' },
    layers: [{ name: 'A', index: 9 }],
    fields: {},
    node: { kind: 'unknown' },
    text: ['abc'],
  }
  const confirm = () =>
    s.observe('cancel_field', {}, p, p, { matched: true, reference: { nodeId: id(0) } })
  confirm()
  now = 50000
  assert.equal(s.samples(p).length, 0)
  assert.equal(s.find(p, { name: 'A' }, [], []).coverage.inspected, 0)
  assert.throws(() => s.find(p, { nodeId: id(0) }, [], []))
  assert.equal(s.samples(p, { forExport: true }).length, 1)
  now = 120001
  assert.equal(s.samples(p, { forExport: true }).length, 0)
  confirm()
  now += 60000
  s.refresh({ ...p, text: ['changed'] })
  assert.equal(s.samples(p, { forExport: true }).length, 0)
})
