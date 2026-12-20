import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transformSync } from '@babel/core'
import jsxTransform from '@babel/plugin-transform-react-jsx'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseFragment } from 'parse5'
import { validatedValue, openDesktop } from '../desktop.mjs'
import {
  compileComponent,
  componentExport,
  componentReadback,
} from '../src/export/component-code.mjs'
import { searchObservations } from '../src/desktop/desktop-search.mjs'
import { visibleTree } from '../src/desktop/observed-layers.mjs'
const fixture = (name) =>
  readFileSync(new URL('../examples/' + name + '.jsx', import.meta.url), 'utf8')
const compile = (source) => compileComponent(source, validatedValue)
test('component creation with fileId and jsx prepares without input and cannot silently replace a definition', async (t) => {
  const window = { app: 'C:\\Paper\\Paper.exe' }
  const tree = [
    '1 document (文档) Paper Value: https://app.paper.design/file/demo/p1 ID: RootWebArea',
    '2 group (组) ID: root',
    '3 button (按钮) Text ID: text',
  ].join('\n')
  const d = await openDesktop(
    { get_window_state: async () => ({ window, accessibility: { tree } }) },
    window,
  )
  t.after(() => d.close())
  const start = (extras = {}) =>
    d.call('write_jsx_component', { fileId: 'demo', jsx: fixture('PageCount.input'), ...extras })
  await assert.rejects(start({ fileId: 'wrong' }), /fileId/)
  await assert.rejects(start({ componentId: 'existing' }), /updates/)
  await assert.rejects(start({ module: 'mixed' }))
  await assert.rejects(start({ keepInstance: false }), /requires Design/)
  const p = await start()
  assert.equal(p.keepInstance, true)
  assert.equal(p.requiresRemovalConfirmation, false)
  assert.equal(p.prepared, true)
  assert.equal(p.applied, false)
  assert.equal(p.next.op, 'choose_tool')
  assert.equal(p.plannedNodes, 2)
  assert.equal(p.name, 'PageCount')
  await assert.rejects(start(), /pending/)
  assert.equal((await d.call('cancel_insert', { insertId: p.insertId })).cancelled, true)
})
test('component ID readback preserves layer names, makes no claim about definitions and preflights creation', () => {
  const row = { name: 'PageCount', index: 42, componentId: 'local-test' }
  const request = { fileId: 'example', componentId: row.componentId }
  const instance = { name: 'PageCount', reset: null }
  const props = {
    gap: '8',
    width: 'Fit',
    height: 'Fit',
    paddingX: '14',
    paddingY: '6',
    borderRadius: '24',
    fill: 'D8EBBD',
  }
  const state = { file: 'example', page: 'Pa4', components: { instance }, props }
  const root = {
    row,
    props,
    instance,
    children: [
      {
        row: { name: 'Count', type: 'text' },
        text: '7',
        props: { fontSize: '20', lineHeight: '28' },
        children: [],
      },
    ],
  }
  let parents = [row],
    now = 0
  const hierarchy = { relations: () => parents.map((parent) => ({ parent })), subtree: () => root }
  const library = searchObservations(() => now)
  const inspect = (args = request, windowsUnicode = false) =>
    componentReadback(
      state,
      args,
      library.componentRow(args.fileId, args.componentId),
      hierarchy,
      validatedValue,
      windowsUnicode,
    )
  assert.throws(() => inspect())
  library.observeLibrary({ ...state, components: { count: 1, visible: [row] } })
  const result = inspect()
  assert.equal(result.definitionAvailable, false)
  assert.equal(result.originalSource, false)
  assert.equal(result.partial, true)
  assert.equal(result.source, 'observed-instance')
  assert.deepEqual(result.preflight, { accepted: true, count: 2 })
  assert.equal(compile(result.code).tree.children[0].name, 'Count')
  assert.throws(() => inspect({ ...request, fileId: 'other' }))
  assert.throws(() => inspect({ ...request, componentId: 'other' }))
  parents = [row, { ...row, index: 43 }]
  assert.throws(() => inspect(), /observedRoot/)
  assert.equal(inspect({ ...request, observedRoot: row }).count, 2)
  parents = [row]
  instance.reset = 36
  assert.throws(() => inspect(), /overrides/)
  instance.reset = null
  root.children[0].text = '文字'
  assert.equal(inspect().preflight.accepted, false)
  assert.deepEqual(inspect(request, true).preflight, {
    accepted: true,
    count: 2,
    requiresWindowsText: true,
    temporaryText: '0',
  })
  now = 120001
  assert.throws(() => inspect())
})
test('PageCount module, native readback and exported LocalPagination all compile into the planned structures', () => {
  const initial = compile(fixture('PageCount.input')),
    got = compile(fixture('PageCount')),
    pages = compile(fixture('LocalPagination'))
  assert.equal(initial.name, got.name)
  assert.equal(got.count, 2)
  assert.equal(pages.count, 5)
  assert.equal(got.tree.children[0].text, '7')
  assert.deepEqual(got.tree.fit, ['width', 'height'])
  assert.deepEqual(
    pages.tree.children.map((n) => (n.kind === 'text' ? n.text : n.children[0].text)),
    ['1', '2', '3'],
  )
  for (const part of ['parent', 'child']) {
    const node = (p) => (part === 'parent' ? p.tree : p.tree.children[0])
    for (const style of node(initial).styles)
      assert.deepEqual(
        node(got).styles.find((s) => s.property === style.property),
        style,
      )
  }
})
test('React server rendering works for the two captured exports', async () => {
  for (const name of ['PageCount', 'LocalPagination']) {
    // Only exercise the two fixed repository fixtures. The MCP never executes JSX.
    const source = fixture(name)
    compile(source)
    const { code } = transformSync(source, {
      babelrc: false,
      configFile: false,
      plugins: [[jsxTransform, { runtime: 'classic' }]],
    })
    const localModule =
      'import React from ' + JSON.stringify(import.meta.resolve('react')) + ';\n' + code
    const output = await import(
      'data:text/javascript;base64,' + Buffer.from(localModule).toString('base64')
    )
    const markup = renderToStaticMarkup(React.createElement(output[name] ?? output.default))
    const root = parseFragment(markup).childNodes[0]
    assert.equal(root.tagName, 'div')
    assert.ok(!markup.includes('layerName'))
    assert.match(markup, /display:flex/)
    assert.match(markup, /background-color:#D8EBBD/)
    assert.equal(root.childNodes.length, name === 'PageCount' ? 1 : 3)
    assert.match(
      markup,
      name === 'PageCount' ? /font-size:20px.*>7<\/span>/ : />1<\/span>.*>2<\/span>.*>3<\/span>/,
    )
  }
})
test('static module parser rejects arbitrary behavior, unexpected elements or unsupported styles before input', async () => {
  const valid = fixture('PageCount.input')
  const bad = [
    'import x from "react";' + valid,
    'export function PageCount(p){return <span>{p}</span>}',
    'export function PageCount(){throw 1;return <div><span>1</span></div>}',
    'export function PageCount(){return <div><span>{exec()}</span></div>}',
    'export function PageCount(){return <div><span onClick={alert}>1</span></div>}',
    'export function PageCount(){return <div style={{boxSizing:"content-box"}}><span>1</span></div>}',
    'export function PageCount(){return <span>1</span>}',
    'export function PageCount(){return <div layerName="Other"><span>1</span></div>}',
    'export async function PageCount(){return <div><span>1</span></div>}',
  ]
  for (const s of bad) assert.throws(() => compile(s))
  let calls = 0
  const d = await openDesktop(
    {
      get_window_state: async () => {
        calls++
      },
      click: async () => {
        calls++
      },
    },
    { app: 'C:\\Paper\\Paper.exe' },
  )
  try {
    const args = {
      file: 'a',
      page: 'p',
      revision: 1,
      module: valid,
      mode: 'create',
      keepInstance: true,
    }
    assert.equal((await d.call('plan_component', { module: valid })).count, 2)
    await assert.rejects(d.call('write_jsx_component', { ...args, mode: 'update' }))
    await assert.rejects(d.call('write_jsx_component', { ...args, keepInstance: false }))
    await assert.rejects(d.call('write_jsx_component', { ...args, module: bad[0] }))
    assert.equal(calls, 0)
  } finally {
    await d.close()
  }
})
test('component rows without an Aa marker carry exact selected text, including trailing space', () => {
  const tree = visibleTree()
  const layers = [
    { name: 'Title', index: 6, type: 'unknown' },
    { name: 'Label', index: 8, type: 'unknown' },
  ]
  const child = {
    file: 'file',
    page: 'page',
    layers,
    node: { kind: 'text' },
    fields: {},
    props: { fontSize: '18', lineHeight: '24' },
    text: ['文字'],
  }
  const parent = {
    ...child,
    node: { kind: 'unknown' },
    props: { gap: '12' },
    components: { instance: { name: 'Title', reset: null } },
  }
  let state = child,
    revision = 0
  function step(name, next, args = {}) {
    const after = { ...next, revision: revision + 1 }
    tree.observe(name, { ...args, revision }, state, after)
    state = after
    revision++
  }
  step('select_layer', child, layers[1])
  step('begin_text', {
    ...child,
    node: { kind: 'text', textInEditor: '文字' },
    selectedText: '文字 ',
  })
  step('end_text', child)
  step('select_parent', parent)
  step('begin_rename', {
    ...parent,
    layers: layers.slice(1),
    fields: { name: { value: 'Title' } },
    editingLayerOffset: 0,
  })
  step('cancel_field', parent)
  const data = tree.subtree(parent, layers[0])
  const output = componentExport(data, parent, {})
  assert.equal(output.originalSource, false)
  assert.match(output.code, />\{"文字 "\}<\/span>/)
  assert.throws(() => componentExport(data, parent, { exportName: 'X() {alert(1)}' }))
  assert.throws(() =>
    componentExport(
      data,
      { ...parent, components: { instance: { name: 'Title', reset: 33 } } },
      {},
    ),
  )
  assert.throws(() => componentExport(data, { ...parent, props: { gap: '17' } }, {}))
  data.children[0].text = undefined
  assert.throws(() => componentExport(data, parent, {}))
})
