import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { projectLinks } from '../src/export/component-links.mjs'
import { batchResult, exportLibraryComponent } from '../src/desktop/desktop-batch.mjs'
import { openDesktop } from '../desktop.mjs'
import { transformSync } from '@babel/core'
import jsxTransform from '@babel/plugin-transform-react-jsx'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'

const filePath = 'src/PageCount.export.jsx',
  usagePath = 'src/LinkedPagination.jsx'
const impl = readFileSync(new URL('../examples/PageCount.export.jsx', import.meta.url), 'utf8')
const usage = readFileSync(new URL('../examples/LinkedPagination.jsx', import.meta.url), 'utf8')
const link = { filePath, exportName: 'default' }
const row = { name: 'PageCount', componentId: 'lc1.test' }
const state = { file: 'demo', page: 'p' }
const req = { fileId: state.file, componentId: row.componentId }

function setup(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'paper-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'src'))
  const save = (name, source) => writeFileSync(path.join(root, name), source)
  save(filePath, impl)
  save(usagePath, usage)
  const config = { root, components: [{ filePath, usagePath }], persist: true }
  const lib = projectLinks(config)
  const samples = [],
    edges = []
  const box = { width: 'Fit', height: 'Fit', opacity: '100%', gap: '8' }
  function add(name, parent, props, extras = {}) {
    const i = samples.length,
      id = 'ui1.shared.' + i + '.' + 'a'.repeat(32)
    const node = { row: { name, index: 10 + i }, id, at: Date.now(), props, ...extras }
    samples.push(node)
    if (parent != null) edges.push({ parent: samples[parent].row, child: node.row })
    return node
  }
  const page = add('Pagination', null, { ...box })
  const instance = () => {
    const n = add(
      'PageCount',
      0,
      {
        ...box,
        x: '373',
        y: '-87',
        paddingX: '14',
        paddingY: '6',
        fill: 'D8EBBD',
        borderRadius: '24',
      },
      { instance: row.name, libraryEntry: row, hasOverrides: false },
    )
    add(
      '7',
      samples.length - 1,
      {
        width: 'Fit',
        height: 'Fit',
        opacity: '100%',
        fontSize: '20',
        lineHeight: '28',
        fill: '000000',
      },
      { kind: 'text', text: '7' },
    )
    return n
  }
  const first = instance()
  const observed = exportLibraryComponent(state, req, samples, edges)
  const run = (
    repo = lib,
    options = { reuseLinkedComponents: true, outputFilePath: 'pages/Screen.jsx' },
    root = page,
  ) =>
    batchResult(
      'export_jsx',
      state,
      { nodeIds: [root.id], resolveLink: repo.forExport(state.file, options) },
      samples,
      edges,
    )
  const set = (value = link) => lib.set(state.file, row, value, observed)
  const component = (repo) =>
    exportLibraryComponent(state, req, samples, edges, repo.forExport(state.file))
  return { config, lib, save, set, run, instance, samples, first, page, observed, component }
}
test('verified static links persist across sessions, export imports once and unlink only locally', async (t) => {
  const { lib, set, run, config, instance } = setup(t)
  assert.equal(run().sourceLinks, null)
  assert.equal(set().paperUpdated, false)
  const second = projectLinks(config)
  assert.equal(second.get('other', row), undefined)
  assert.equal(second.get('demo', { ...row, name: 'Other' }), undefined)
  assert.equal(second.get('demo', row).sourceVerified, true)
  instance()
  const plain = run(second, {})
  assert.equal(plain.sourceLinks.length, 2)
  assert.equal(plain.sourceLinks[0].renderVerified, true)
  assert.doesNotMatch(plain.code, /import /)
  const result = run(second)
  assert.equal(result.sourceLinks.filter((v) => v.reused).length, 2)
  assert.equal(result.helpers.length, 0)
  assert.equal(result.code.match(/import /g).length, 1)
  assert.match(result.code, /import PageCountSource from "\.\.\/src\/PageCount.export.jsx"/)
  // Compile only fixed repository fixtures and their generated, deterministic test export.
  const toModule = (src) => {
    const compiled = transformSync(src, {
      babelrc: false,
      configFile: false,
      plugins: [[jsxTransform, { runtime: 'classic' }]],
    }).code
    return (
      'data:text/javascript;base64,' +
      Buffer.from(
        'import React from ' + JSON.stringify(import.meta.resolve('react')) + ';\n' + compiled,
      ).toString('base64')
    )
  }
  const render = async (src) =>
    renderToStaticMarkup(React.createElement((await import(toModule(src))).default))
  const html = await render(result.code.replace('../src/PageCount.export.jsx', toModule(impl)))
  assert.equal(html, await render(plain.code))
  assert.equal((html.match(/>7<\/span>/g) ?? []).length, 2)
  set(null)
  assert.equal(second.get('demo', row), undefined)
  assert.equal(run(lib).sourceLinks, null)
})
test('documented linked export reproduces the desktop example and clearing restores plain code', (t) => {
  const { run, lib, first, set, observed } = setup(t)
  const options = { reuseLinkedComponents: true, outputFilePath: 'src/PageCount.linked.jsx' }
  const expected = readFileSync(
    new URL('../examples/PageCount.linked.jsx', import.meta.url),
    'utf8',
  )
  set()
  assert.equal(run(lib, options, first).code.trim(), expected.trim())
  set(null)
  assert.equal(run(lib, options, first).code, observed.code)
})
test('keep rendered layers for overrides, changed text, expired evidence or absolute positioning', (t) => {
  const { set, run, samples, first, page, save } = setup(t)
  set()
  const skip = (reason) => {
    const result = run()
    assert.doesNotMatch(result.code, /import /)
    assert.equal(result.sourceLinks[0].reason, reason)
  }
  first.hasOverrides = true
  skip('unconfirmed-or-overridden')
  first.hasOverrides = false
  samples[2].text = '9'
  skip('render-mismatch')
  samples[2].text = '7'
  delete page.props.gap
  skip('requires-parent-positioning')
  page.props.gap = '8'
  save(usagePath, usage + '\n')
  skip('source-or-example-changed')
  save(usagePath, usage)
  save(filePath, impl.replace('#D8EBBD', '#FFFFFF'))
  skip('source-or-example-changed')
  assert.throws(() => set(), /differs/)
})
test('verify named imports, package aliases, call sites and no-props signatures statically', (t) => {
  const { config, save, run, observed, first, set, component } = setup(t)
  assert.throws(() => set({ ...link, exportName: 'PageCount' }), /requested function/)
  save(usagePath, usage.replace('<PageCount />', '<PageCount value={3} />'))
  assert.throws(() => set(), /direct JSX/)
  save(usagePath, usage.replace('PageCount.export.jsx', 'Other.jsx'))
  assert.throws(() => set(), /import/)
  save(usagePath, usage)
  save(filePath, impl.replace('PageCount()', 'PageCount(props)'))
  assert.throws(() => set(), /no inputs/)
  save(
    filePath,
    impl.replace('export default', 'export').replace("'24px'", '24').replace("'20px'", '20'),
  )
  save(
    usagePath,
    usage.replace(
      "PageCount from './PageCount.export.jsx'",
      "{PageCount as PageCount} from '@/counter'",
    ),
  )
  const alias = projectLinks({
    ...config,
    components: [{ ...config.components[0], importSource: '@/counter' }],
  })
  alias.set('demo', row, { filePath, exportName: 'PageCount', importSource: '@/counter' }, observed)
  assert.equal(component(alias).exportKind, 'named')
  assert.match(component(alias).code, /^export function PageCount\(/)
  assert.match(run(alias).code, /import \{ PageCount as PageCountSource \} from "@\/counter"/)
  assert.match(run(alias, { reuseLinkedComponents: true }, first).code, /<PageCountSource \/>/)
  assert.throws(
    () => run(alias, { reuseLinkedComponents: true, outputFilePath: filePath }),
    /itself/,
  )
  save(usagePath, usage)
  assert.equal(component(alias).exportKind, 'default')
})
test('restrict component paths to the configured project and keep mappings in memory by default', (t) => {
  const { config, lib, set, observed } = setup(t)
  for (const name of [
    '../a.jsx',
    'C:/a.jsx',
    'src/../a.jsx',
    'src//a.jsx',
    '.env.jsx',
    'node_modules/a.jsx',
    'src/a.jsx:stream.jsx',
    'src/aux.jsx',
  ])
    assert.throws(() => set({ ...link, filePath: name }))
  assert.throws(() => set({ ...link, filePath: 'other.jsx' }), /Configure/)
  assert.throws(() => set({ ...link, importSource: 'https://example.org/a' }))
  const session = projectLinks({ ...config, persist: false })
  assert.equal(session.set('demo', row, link, observed).persistent, false)
  assert.equal(lib.get('demo', row), undefined)
  symlinkSync(path.join(config.root, 'src'), path.join(config.root, 'other'), 'junction')
  const viaLink = projectLinks({
    ...config,
    components: [{ filePath: 'other/PageCount.export.jsx', usagePath }],
  })
  assert.throws(
    () => viaLink.set('demo', row, { ...link, filePath: 'other/PageCount.export.jsx' }, observed),
    /Symlinks/,
  )
})
test('desktop refuses unconfigured links before touching a window', async (t) => {
  const d = await openDesktop({}, { app: 'C:\\Fixture\\Paper.exe' })
  t.after(() => d.close())
  await assert.rejects(d.call('set_component_link', { ...req, link }), /componentProject/)
})
