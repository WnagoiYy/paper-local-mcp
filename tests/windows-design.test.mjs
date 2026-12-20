import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { designServer } from '../src/windows/windows-design.mjs'
import { windowsText } from '../src/windows/windows-text.mjs'
import { nodeId as desktopId } from '../src/design/node-id.mjs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformSync } from '@babel/core'
import jsxTransform from '@babel/plugin-transform-react-jsx'
const fileId = 'A'.repeat(26)
function fixture() {
  let key = 0
  const row = (role, name, value = null) => ({
    role,
    name,
    key: String(++key),
    value,
    writable: !!value,
  })
  return {
    stamp: 'A'.repeat(64),
    status: 'observed',
    view: {
      session: 'B'.repeat(64),
      file: fileId,
      page: 'p',
      anchor: 'selected',
      title: 'Test',
      focus: 'document',
      rows: [
        row('Text', 'Pages'),
        row('Group', ''),
        row('Text', '测试页'),
        row('Group', ''),
        row('Text', 'Card'),
        row('Button', 'What’s new'),
        row('ComboBox', 'Width', '128'),
        row('ComboBox', 'Height', '48'),
        row('ComboBox', 'Opacity', '100%'),
      ],
    },
  }
}
const call =
  (client) =>
  async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    if (result.isError) throw Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
async function open(t, options = {}) {
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  const state = fixture(),
    sent = []
  if (options.inspector) state.view.rows.push(...options.inspector)
  let now = 100
  const server = designServer(
    async (req) => {
      if (req.op === 'inspect') return structuredClone(state)
      sent.push(req)
      if (options.lost) throw Error('lost')
      if (options.toggle) {
        options.toggle(req, state)
        state.stamp = String(sent.length).repeat(64)
      } else if (!options.noop) {
        const target =
          options.controls?.[req.field] ?? state.view.rows.find((r) => r.name === req.field)
        target.value = req.value
        state.stamp = String(sent.length).repeat(64)
        options.onChange?.(state, sent.length)
      }
      if (options.moved) state.view.anchor = 'other'
      return { status: 'sent' }
    },
    {
      writable: !options.background,
      background: !!options.background,
      now: () => now,
      textAdapter: options.textAdapter,
      textWritable: options.textWritable,
    },
  )
  await server.connect(serverSide)
  await client.connect(clientSide)
  t.after(() => client.close())
  const c = call(client)
  const selection = await c('get_selection')
  const update = (styles, prepareOnly = false) =>
    c('update_styles', { fileId, updates: [{ nodeIds: selection.nodeIds, styles }], prepareOnly })
  return { selection, c, sent, state, update, expire: () => (now += 45001) }
}
test('combined exports are opt-in and reject changed canvas contents even with the same inspector', async (t) => {
  const { state, c } = await open(t, { background: true })
  const rows = state.view.rows
  const add = (role, name, value = null) =>
    rows.push({ role, name, value, key: String(rows.length + 1), writable: false })
  add('Button', '100%')
  add('Text', '100%')
  add('Image', '')
  add('Button', 'Share')
  add('Text', 'X')
  add('Edit', '', '-5')
  add('Text', 'Y')
  add('Edit', '', '7')
  add('Text', 'Fill')
  add('ComboBox', '', 'D8EBBD')
  state.windowDpi = 96
  state.cameraBounds = { x: 100, y: 100 }
  state.canvas = [
    {
      key: 'r',
      role: 'Group',
      parent: null,
      text: null,
      offscreen: false,
      screenBounds: { x: 95, y: 107, width: 128, height: 48 },
    },
    {
      key: 't',
      role: 'Text',
      parent: 0,
      text: 'Seven',
      styles: { fontWeight: '600' },
      offscreen: false,
      screenBounds: { x: 100, y: 114, width: 42, height: 20 },
    },
  ]
  state.canvas.push({
    ...state.canvas[1],
    key: 'other',
    parent: null,
    screenBounds: { x: 400, y: 100, width: 42, height: 20 },
  })
  const s = await c('get_selection')
  const plain = { fileId, nodeId: s.nodeIds[0] }
  const query = {
    ...plain,
    textValue: 'Sev*',
    filters: [{ styleName: 'fontWeight', styleValue: '600' }],
  }
  assert.equal((await c('find_nodes', { fileId, textValue: 'Seven' })).total, 2)
  const scoped = await c('find_nodes', query)
  assert.equal(scoped.total, 1)
  assert.equal(scoped.nodes[0].parentId, s.canvasCandidate.nodeId)
  assert.equal(scoped.selectionId, plain.nodeId)
  assert.equal(scoped.canvasCandidate.identityVerified, false)
  assert.equal(
    (await c('find_nodes', { ...query, filters: [{ styleName: 'fontWeight', styleValue: '700' }] }))
      .total,
    0,
  )
  assert.equal((await c('find_nodes', { ...query, pageId: 'ignored' })).total, 1)
  assert.equal(
    (await c('find_nodes', { ...query, nodeId: s.canvasCandidate.nodeId, pageId: 'ignored' }))
      .total,
    1,
  )
  await assert.rejects(c('find_nodes', { fileId, textValue: 'Seven', pageId: 'wrong' }))
  const combined = { ...plain, includeCanvasCandidate: true }
  assert.doesNotMatch((await c('get_jsx', plain)).jsx, /Seven/)
  const markup = await c('get_jsx', { ...combined, includeRootPositioning: true })
  assert.match(markup.jsx, /"left":"-5px"/)
  assert.match(markup.jsx, /Seven/)
  assert.match(markup.jsx, /#D8EBBD/)
  assert.equal(markup.canvasCandidate.identityVerified, false)
  assert.equal(markup.count, 2)
  const module = await c('export_jsx', { ...combined, estimateLayout: false, styles: 'tailwind' })
  assert.match(module.code, /Seven/)
  assert.doesNotMatch(module.code, /absolute/)
  await assert.rejects(c('get_jsx', { ...combined, nodeId: s.canvasCandidate.nodeId }), /wd1/)
  state.canvas[1].text = 'Changed'
  await assert.rejects(c('find_nodes', query), /Canvas changed/)
  await assert.rejects(c('get_node_info', { fileId, nodeIds: s.nodeIds }), /Canvas changed/)
  await assert.rejects(c('get_computed_styles', { fileId, nodeIds: s.nodeIds }), /Canvas changed/)
  await assert.rejects(c('get_jsx', combined), /Canvas changed/)
  await assert.rejects(c('export_jsx', combined), /Canvas changed/)
  state.cameraBounds = null
  const unmatched = await c('get_selection')
  await assert.rejects(
    c('find_nodes', { ...query, nodeId: unmatched.nodeIds[0] }),
    /No matching canvas root/,
  )
})
test('instance selection preserves observed flex, clipping and fit sizing through JSX', async (t) => {
  const { state, c } = await open(t)
  const rows = state.view.rows
  for (const r of rows) if (['Width', 'Height'].includes(r.name)) r.value = 'Fit'
  const add = (role, name, toggled = null) => {
    const row = { role, name, toggled, key: String(rows.length + 1), value: null, writable: false }
    rows.push(row)
    return row
  }
  const label = add('Text', 'Card')
  add('Button', 'Detach instance')
  add('Image', '')
  add('Button', 'Layout')
  add('Text', 'Layout')
  add('Text', 'Flex')
  add('Button', 'Remove flex')
  add('Button', 'Flex row', false)
  const column = add('Button', 'Flex column', true)
  for (const value of ['8', '14', '6']) add('ComboBox', '').value = value
  add('CheckBox', 'Clip content Alt+C', true)
  add('Text', 'Blending')
  add('ComboBox', 'Opacity').value = '100%'
  add('Button', 'Soft Light')
  const selection = await c('get_selection')
  const args = { fileId, nodeIds: selection.nodeIds }
  const [node] = (await c('get_node_info', args)).nodes
  assert.equal(node.name, 'Card')
  assert.equal(node.isInstance, true)
  const [css] = (await c('get_computed_styles', args)).nodes
  assert.equal(css.styles.mixBlendMode, 'soft-light')
  assert.equal(css.styles.overflow, 'hidden')
  assert.equal(css.styles.height, 'fit-content')
  assert.equal(css.styles.flexDirection, 'column')
  const jsx = await c('get_jsx', { fileId, nodeId: node.nodeId })
  assert.match(jsx.jsx, /"flexDirection":"column"/)
  assert.deepEqual(jsx.unknownDirections, [])
  column.toggled = false
  label.name = 'Other'
  const [different] = (await c('get_selection')).nodes
  assert.equal(different.name, undefined)
  assert.equal(different.props.flexDirection, undefined)
  add('Button', 'Detach instance')
  assert.equal((await c('get_selection')).nodes[0].isInstance, undefined)
})
test('resize compares screen bounds independently of the inspector', async (t) => {
  const { state, update } = await open(t, {
    onChange(s) {
      s.canvas[0].screenBounds.width++
    },
  })
  state.windowDpi = 96
  state.view.rows.push(
    ...['Button', 'Text', 'Image', 'Button'].map((role, i) => ({
      role,
      key: String(20 + i),
      name: ['100%', '100%', '', 'Share'][i],
      value: null,
      writable: false,
    })),
  )
  state.canvas = [
    { key: 'private', role: 'Group', parent: null, screenBounds: { width: 128, height: 48 } },
  ]
  const result = await update({ width: 129 })
  assert.equal(result.verified, true)
  assert.deepEqual(result.completed[0].resizeEvidence, {
    observation: 'single-match',
    candidateCount: 1,
    expectedDeltaPx: 1,
    observedDeltaPx: 1,
  })
})
test('foreground read, CSS conversion, preview, readback and one-shot update', async (t) => {
  const { selection, c, sent, update } = await open(t)
  assert.deepEqual(selection.visibleLayerNames, ['Card'])
  assert.deepEqual(selection.pages, ['测试页'])
  const args = { fileId, nodeIds: selection.nodeIds }
  assert.equal((await c('get_node_info', args)).nodes[0].props.width, '128')
  assert.deepEqual((await c('get_computed_styles', args)).nodes[0].styles, {
    width: '128px',
    height: '48px',
    opacity: 1,
  })
  assert.equal((await update({ width: '150px' }, true)).desired, '150')
  assert.equal((await update({ height: 48 })).verified, true)
  for (const styles of [
    { width: 1, height: 0 },
    { width: 9000 },
    { width: 'auto' },
    { opacity: 2 },
    { color: 'red' },
  ])
    await assert.rejects(update(styles))
  assert.equal(sent.length, 0)
  const r = await update({ opacity: 0.5 })
  assert.equal(r.verified, true)
  assert.equal(r.persisted, false)
  assert.deepEqual(sent, [
    { op: 'set', field: 'Opacity', value: '50', stamp: 'A'.repeat(64), deadline: 45100 },
  ])
  await assert.rejects(update({ height: 55 }))
})
test('reject stale, duplicate, mixed, focused and wrong-file selections before dispatch', async (t) => {
  for (const change of [
    (s) => s.expire(),
    (s) => (s.state.view.anchor = 'other'),
    (s) => (s.state.view.session = 'F'.repeat(64)),
    (s) => (s.state.stamp = 'C'.repeat(64)),
    (s) => s.state.view.rows.push(s.state.view.rows[6]),
    (s) => (s.state.view.rows[7].value = '－'),
    (s) => (s.state.view.focus = '7'),
    (s) => (s.state.view.file = 'B'.repeat(26)),
  ]) {
    const s = await open(t)
    change(s)
    await assert.rejects(s.update({ width: 200 }))
    assert.equal(s.sent.length, 0)
  }
})
test('lost acknowledgement, unchanged field or changed target never report success', async (t) => {
  for (const fault of ['lost', 'noop', 'moved']) {
    const s = await open(t, { [fault]: true })
    const result = await s.update({ height: 55 })
    assert.equal(result.verified, false)
    assert.equal(result.stopped, true)
    await assert.rejects(s.update({ height: 55 }))
    assert.equal(s.sent.length, 1)
  }
})
const built = existsSync(
  new URL(
    '../native/windows-design/bin/Release/net8.0-windows/PaperLocal.Design.dll',
    import.meta.url,
  ),
)
test(
  'real stdio handshake and tool discovery never require a desktop read',
  { skip: !built || process.platform !== 'win32' },
  async (t) => {
    const hasText = existsSync(
      new URL(
        '../native/windows-text/bin/Release/net8.0-windows/PaperLocal.Text.dll',
        import.meta.url,
      ),
    )
    for (const [write, text, read] of [
      [false, false],
      [true, false],
      ...(hasText
        ? [
            [false, false, true],
            [true, true],
          ]
        : []),
    ]) {
      const client = new Client({ name: 'stdio-test', version: '1' })
      t.after(() => client.close())
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            fileURLToPath(new URL('../windows-design-server.mjs', import.meta.url)),
            ...(write ? ['--allow-styles'] : []),
            ...(text ? ['--windows-text'] : []),
            ...(read ? ['--read-text'] : []),
          ],
        }),
      )
      const names = (await client.listTools()).tools.map((r) => r.name)
      assert.deepEqual(names, [
        'get_selection',
        'get_basic_info',
        'get_node_info',
        'get_computed_styles',
        'find_nodes',
        'get_children',
        'get_tree_summary',
        'get_jsx',
        'export_jsx',
        ...(text ? ['set_text_content'] : []),
        ...(write ? ['update_styles'] : []),
        'desktop_import',
      ])
      await client.close()
    }
  },
)
test('standard MCP stdio client reads and updates a simulated foreground Paper selection', async (t) => {
  const client = new Client({ name: 'stdio-test', version: '1' })
  t.after(() => client.close())
  const script =
    "import {designServer} from './src/windows/windows-design.mjs';import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';const packet=" +
    JSON.stringify(fixture()) +
    ";await designServer(async r=>{if(r.op==='inspect')return packet;packet.view.rows.find(x=>x.name===r.field).value=r.value;return {status:'sent'}},{writable:true}).connect(new StdioServerTransport())"
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      args: ['--input-type=module', '-e', script],
    }),
  )
  const invoke = call(client)
  const match = await invoke('find_nodes', {
    fileId,
    filters: [{ styleName: 'width', styleValue: '128px' }],
  })
  const nodeIds = [match.nodes[0].id]
  const output = await invoke('update_styles', {
    fileId,
    updates: [{ nodeIds, styles: { width: 168 } }],
  })
  assert.equal(output.observed, '168')
  assert.equal(output.verified, true)
  assert.equal((await invoke('get_selection')).props.width, '168')
})
test('one session can switch between selected styles and Unicode text, invalidating earlier references', async (t) => {
  const selection = {
    window: 1,
    process: 2,
    document: 'd',
    editor: 'e',
    fileId,
    pageId: 'p',
    anchor: 'selected',
    text: '海潮',
    fullSelection: true,
  }
  const writes = []
  const adapter = windowsText(async (req) => {
    if (req.op === 'inspect') return { status: 'selected', selection }
    writes.push(req.text)
    return {
      status: 'matched',
      inputSent: true,
      editorMatches: true,
      selection: { ...selection, text: req.text },
    }
  })
  const { c, update, sent } = await open(t, { textAdapter: adapter, textWritable: true })
  const getText = () => c('get_selection', { fileId, textEditor: true })
  const first = await getText()
  const textHit = await c('find_nodes', { fileId, textValue: '海*' })
  assert.equal(textHit.nodes[0].id, first.nodeId)
  assert.equal((await c('find_nodes', { fileId, textValue: 'Card' })).total, 0)
  await assert.rejects(
    c('find_nodes', { fileId, textValue: '海潮', filters: [{ styleName: 'width' }] }),
  )
  await assert.rejects(update({ width: 144 }))
  assert.equal(sent.length, 0)
  assert.equal(
    (await c('get_node_info', { fileId, nodeIds: first.nodeIds })).nodes[0].textContent,
    '海潮',
  )
  assert.match((await c('get_jsx', { fileId, nodeId: first.nodeId })).jsx, /海潮/)
  const edit = (nodeId, extra = {}) =>
    c('set_text_content', { fileId, updates: [{ nodeId, html: '新海潮 🌊' }], ...extra })
  assert.equal((await edit(first.nodeId, { prepareOnly: true })).applied, false)
  await c('get_selection')
  await assert.rejects(edit(first.nodeId))
  assert.deepEqual(writes, [])
  const next = await getText()
  assert.equal((await edit(next.nodeId)).editorMatches, true)
  await assert.rejects(edit(next.nodeId))
  assert.deepEqual(writes, ['新海潮 🌊'])
})
function extra(role, name, value = null, selected = false) {
  return { role, name, value, key: crypto.randomUUID(), writable: false, selected }
}
test('Flex and overflow send only necessary toggles and verify both direction buttons', async (t) => {
  const row = { ...extra('Button', 'Flex row'), writable: true, toggled: true }
  const col = { ...extra('Button', 'Flex column'), writable: true, toggled: false }
  const clip = { ...extra('CheckBox', 'Clip content Alt+C'), writable: true, toggled: false }
  const inspector = [extra('Text', 'Flex'), extra('Button', 'Remove flex'), row, col, clip]
  const { update, sent } = await open(t, {
    inspector,
    toggle(req) {
      if (req.field === 'Overflow') clip.toggled = !clip.toggled
      if (req.field === 'FlexDirection') {
        row.toggled = !row.toggled
        col.toggled = !col.toggled
      }
    },
  })
  assert.equal((await update({ flexDirection: 'row', overflow: 'visible' })).inputSent, false)
  assert.equal(
    (await update({ flexDirection: 'column', overflow: 'hidden' }, true)).inputSent,
    false,
  )
  await assert.rejects(update({ overflow: 'scroll' }))
  assert.equal(sent.length, 0)
  const changed = await update({ flexDirection: 'column', overflow: 'hidden' })
  assert.equal(changed.verified, true)
  assert.deepEqual(
    changed.completed.map((x) => x.observed),
    ['hidden', 'column'],
  )
  assert.equal(sent.length, 2)
  const mixed = await open(t, {
    inspector,
    toggle() {
      row.toggled = true
    },
  })
  assert.equal((await mixed.update({ flexDirection: 'row' })).verified, false)
  const ambiguous = await open(t, { inspector })
  await assert.rejects(ambiguous.update({ flexDirection: 'column' }))
  assert.equal(ambiguous.sent.length, 0)
})
test('coordinate patches require paired inspector fields and support signed CSS pixels', async (t) => {
  const X = { ...extra('Edit', '', '373'), writable: true }
  const Y = { ...extra('Edit', '', '-87'), writable: true }
  const inspector = [
    extra('Group', ''),
    extra('Text', 'X'),
    X,
    extra('Group', ''),
    extra('Text', 'Y'),
    Y,
  ]
  const { update, sent, state } = await open(t, {
    inspector,
    controls: { X, Y },
    onChange(s, count) {
      if (count === 1) s.canvas[0].screenBounds.x += 1
    },
  })
  state.view.rows.push(
    extra('Button', '100%'),
    extra('Text', '100%'),
    extra('Image', ''),
    extra('Button', 'Share'),
  )
  state.cameraBounds = { x: 100, y: 100 }
  state.windowDpi = 96
  state.canvas = [
    {
      key: 'box',
      role: 'Group',
      parent: null,
      screenBounds: { x: 473, y: 13, width: 128, height: 48 },
    },
  ]
  await assert.rejects(update({ left: 100001 }))
  await assert.rejects(update({ top: '-1%' }))
  assert.equal((await update({ left: 374, top: '-88.5px' }, true)).inputSent, false)
  assert.equal(sent.length, 0)
  const result = await update({ left: 374, top: '-88.5px' })
  assert.equal(result.verified, true)
  assert.deepEqual(
    result.completed.map((c) => c.positionEvidence.observation),
    ['single-match', 'no-measurable-change'],
  )
  assert.deepEqual(
    result.completed.map((c) => c.observed),
    ['374', '-88.5'],
  )
  const duplicate = await open(t, { inspector: [...inspector, extra('Text', 'X')] })
  await assert.rejects(duplicate.update({ top: 2 }))
  assert.equal(duplicate.sent.length, 0)
})
test('background preview checks native field keys without granting writes', async (t) => {
  const X = extra('Edit', '', '373'),
    Y = extra('Edit', '', '-87')
  const inspector = [
    extra('Group', ''),
    extra('Text', 'X'),
    X,
    extra('Group', ''),
    extra('Text', 'Y'),
    Y,
  ]
  const { state, c, sent } = await open(t, { background: true, inspector })
  const request = { previewStyles: { left: 374, top: -88 } }
  await assert.rejects(c('get_selection', request))
  state.previewTargets = { X: X.key, Y: X.key }
  await assert.rejects(c('get_selection', request))
  state.previewTargets.Y = Y.key
  const preview = await c('get_selection', request)
  assert.equal(preview.writable, false)
  assert.equal(preview.stylePreview.inputSent, false)
  assert.deepEqual(
    preview.stylePreview.changes.map((ch) => ch.desired),
    ['374', '-88'],
  )
  assert.equal(sent.length, 0)
})
test('duplicate labels have separate read-only references. No name-to-text or style inference', async (t) => {
  const { c, state, sent, expire } = await open(t)
  state.view.rows.splice(5, 0, extra('Text', 'Aa'), extra('Text', 'Card'), extra('Text', 'Cart'))
  state.stamp = 'B'.repeat(64)
  const result = await c('find_nodes', { fileId, pageId: 'p', namePattern: 'ca*d' })
  assert.equal(result.complete, false)
  assert.equal(result.total, 2)
  const nodeIds = result.nodes.map((n) => n.id)
  assert.notEqual(nodeIds[0], nodeIds[1])
  const details = await c('get_node_info', { fileId, nodeIds })
  assert.deepEqual(
    details.nodes.map((n) => n.position),
    [0, 1],
  )
  assert.equal(
    (await c('find_nodes', { fileId, nodeId: nodeIds[1], namePattern: '*' })).nodes[0].position,
    1,
  )
  await assert.rejects(c('find_nodes', { fileId, textValue: 'Card' }))
  await assert.rejects(c('get_computed_styles', { fileId, nodeIds: [nodeIds[0]] }))
  await assert.rejects(
    c('update_styles', { fileId, updates: [{ nodeIds: [nodeIds[0]], styles: { height: 24 } }] }),
  )
  assert.deepEqual(sent, [])
  state.stamp = 'C'.repeat(64)
  await assert.rejects(c('get_node_info', { fileId, nodeIds }))
  const next = await c('find_nodes', { fileId, namePattern: '*' })
  expire()
  await assert.rejects(c('get_node_info', { fileId, nodeIds: [next.nodes[0].id] }))
})
test('style search checks all filters, ignores border color and returns a writable selected reference', async (t) => {
  const { c, state, sent } = await open(t)
  const rows = state.view.rows
  rows[4].selected = true
  rows.push(
    extra('Text', 'Fill'),
    extra('ComboBox', '', 'AABBCC'),
    extra('ComboBox', 'Color opacity', '50%'),
    extra('Text', 'Outline'),
    extra('ComboBox', '', 'FF0000'),
    extra('Text', 'Radius'),
    extra('ComboBox', '', '12'),
    extra('Text', 'Flex'),
    extra('Button', 'Remove flex'),
    ...['8', '12', '14'].map((v) => extra('ComboBox', '', v)),
  )
  state.stamp = 'F'.repeat(64)
  const filters = [
    { styleName: 'backgroundColor', styleValue: 'rgba(170,187,204,0.5)' },
    { styleName: 'border-*', styleValue: '12px' },
    { styleName: 'gap', styleValue: '8px' },
  ]
  const query = { fileId, namePattern: 'c*', filters }
  const r = await c('find_nodes', query)
  assert.equal(r.total, 1)
  assert.equal(r.nodes[0].matched.length, 3)
  assert.equal(r.nodes[0].name, 'Card')
  const nodeId = r.nodes[0].id
  const css = (await c('get_computed_styles', { fileId, nodeIds: [nodeId] })).nodes[0].styles
  assert.equal(css.padding, '14px 12px')
  assert.equal((await c('find_nodes', { fileId, filters: [{ styleValue: '#f00' }] })).total, 0)
  assert.equal((await c('find_nodes', { ...query, nodeId, pageId: 'ignored' })).total, 1)
  await assert.rejects(c('find_nodes', { ...query, pageId: 'other' }))
  await assert.rejects(c('find_nodes', { ...query, componentId: 'unknown' }))
  const response = await c('update_styles', {
    fileId,
    updates: [{ nodeIds: [nodeId], styles: { width: 151 } }],
  })
  assert.equal(response.verified, true)
  assert.equal(sent.length, 1)
  await assert.rejects(c('find_nodes', { ...query, nodeId }))
})
test('ambiguous inspector sections and multiple selections never bind an unrelated style', async (t) => {
  const { state, c } = await open(t)
  const rows = state.view.rows
  rows.push(extra('Text', 'Fill'), extra('ComboBox', '', 'AABBCC'), extra('ComboBox', '', '001100'))
  const filters = [{ styleName: 'background-color' }]
  assert.equal((await c('find_nodes', { fileId, filters })).total, 0)
  await assert.rejects(c('find_nodes', { fileId, filters, namePattern: '*' }))
  rows[4].selected = true
  rows.splice(5, 0, extra('Text', 'Card', null, true))
  await assert.rejects(c('find_nodes', { fileId, filters }))
  assert.deepEqual((await c('get_selection')).nodeIds, [])
})
test('style preflight covers all fields and applies paint, radius and spacing without editing Outline', async (t) => {
  const field = (value, name = '') => ({ ...extra('ComboBox', name, value), writable: true })
  const controls = {
    Fill: field('123456'),
    FillOpacity: field('80%', 'Color opacity'),
    BorderRadius: field('6'),
    Gap: field('4'),
    PaddingX: field('8'),
    PaddingY: field('9'),
  }
  const outline = field('444444')
  const inspector = [
    extra('Text', 'Fill'),
    controls.Fill,
    controls.FillOpacity,
    extra('Text', 'Outline'),
    outline,
    extra('Text', 'Radius'),
    controls.BorderRadius,
    extra('Text', 'Flex'),
    extra('Button', 'Remove flex'),
    controls.Gap,
    controls.PaddingX,
    controls.PaddingY,
  ]
  const { c, update, sent } = await open(t, { controls, inspector })
  const styles = {
    backgroundColor: 'rgba(170,187,204,0.5)',
    borderRadius: 12,
    gap: 8,
    padding: '16px 24px',
  }
  const preview = await update(styles, true)
  assert.equal(preview.changes.length, 6)
  assert.equal(sent.length, 0)
  await assert.rejects(update({ ...styles, padding: '-1px' }))
  assert.equal(sent.length, 0)
  const done = await update(styles)
  assert.equal(done.verified, true, JSON.stringify(done))
  assert.equal(done.completed.length, 6)
  assert.equal(new Set(sent.map((r) => r.stamp)).size, 6)
  assert.equal(controls.PaddingX.value, '24')
  assert.equal(controls.PaddingY.value, '16')
  assert.equal(controls.Fill.value, 'AABBCC')
  assert.equal(controls.FillOpacity.value, '50')
  assert.equal(outline.value, '444444')
  const { fileId: active, nodeIds, styles: readback } = done.selection
  assert.notEqual(nodeIds[0], done.nodeId)
  assert.equal(readback.padding, '16px 24px')
  assert.deepEqual(
    (await c('get_computed_styles', { fileId: active, nodeIds })).nodes[0].styles,
    readback,
  )
  const next = await c('update_styles', {
    fileId: active,
    updates: [{ nodeIds, styles: { gap: 12 } }],
  })
  assert.equal(next.selection.styles.gap, '12px')
  await assert.rejects(c('get_node_info', { fileId: active, nodeIds }))
})
test('multi-property write stops after an unrelated control changes', async (t) => {
  const { update, sent } = await open(t, {
    onChange: (s) => {
      s.view.rows[4].name = 'changed'
    },
  })
  const stopped = await update({ width: 240, height: 32 })
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.verified, false)
  assert.equal(stopped.selection, undefined)
  assert.equal(sent.length, 1)
  await assert.rejects(update({ height: 32 }))
})
test('Flex spacing stops before the adjacent font controls', async (t) => {
  const inspector = [
    extra('Text', 'Flex'),
    extra('Button', 'Remove flex'),
    ...['4', '10', '12'].map((v) => extra('ComboBox', '', v)),
    extra('Button', 'Font style'),
    ...['18', '24', '0%'].map((v) => extra('ComboBox', '', v)),
  ]
  const { c, selection } = await open(t, { inspector })
  const { nodes } = await c('get_computed_styles', { fileId, nodeIds: selection.nodeIds })
  assert.equal(nodes[0].styles.padding, '12px 10px')
  assert.equal(nodes[0].styles.fontSize, '18px')
  assert.equal(nodes[0].styles.lineHeight, '24px')
})
test('selected box exports verified position and Tailwind without fabricating a label or children', async (t) => {
  const inspector = [
    extra('Text', 'X'),
    extra('Edit', '', '-15'),
    extra('Text', 'Y'),
    extra('Edit', '', '8.5'),
    extra('Text', 'Radius'),
    extra('ComboBox', '', '9'),
  ]
  const { selection, c, state } = await open(t, { inspector })
  const args = { fileId, nodeId: selection.nodeIds[0] }
  const jsx = await c('get_jsx', { ...args, includeRootPositioning: true })
  assert.match(jsx.jsx, /"left":"-15px"/)
  assert.match(jsx.jsx, /"top":"8.5px"/)
  assert.doesNotMatch(jsx.jsx, /Card|layer-name/)
  assert.equal(jsx.descendantsInspected, false)
  const react = await c('export_jsx', { ...args, styles: 'tailwind' })
  assert.match(react.code, /export default function PaperLayer/)
  assert.match(react.code, /\[border-radius:9px\]/)
  assert.doesNotMatch(react.code, /wd1\.|left:|Card/)
  await assert.rejects(c('get_jsx', { ...args, expandInstances: true }))
  state.stamp = 'C'.repeat(64)
  await assert.rejects(c('export_jsx', args))
})
test('text content binds to the exact native editor for CSS, search and React output', async (t) => {
  const text = '海潮 🌊 <b> & "quotes"'
  const selection = {
    window: 123,
    process: 456,
    document: 'doc',
    editor: 'ed',
    fileId,
    pageId: 'p',
    anchor: 'selected',
    text,
    fullSelection: true,
  }
  const textAdapter = windowsText(async () => ({ status: 'selected', selection }))
  const inspector = [
    extra('Button', 'Font style'),
    extra('ComboBox', '', '16'),
    extra('ComboBox', '', '22'),
    extra('ComboBox', '', '0%'),
    extra('Text', 'Fill'),
    extra('ComboBox', '', 'AACCEE'),
  ]
  const { c, state, sent } = await open(t, { textAdapter, inspector })
  const v = state.view
  Object.assign(v, { window: 123, process: 456, document: 'doc' })
  v.rows[4].selected = true
  v.rows.unshift({ ...extra('Group', ''), key: 'ed' }, extra('Text', text), extra('Button', 'Text'))
  const { nodeId, nodeIds, writable } = await c('get_selection', { fileId, textEditor: true })
  assert.equal(writable, false)
  await assert.rejects(c('set_text_content', { fileId, updates: [{ nodeId, html: 'xyz' }] }))
  const a = { fileId, nodeId }
  const hit = await c('find_nodes', {
    ...a,
    namePattern: 'Ca*',
    textValue: '海*',
    filters: [{ styleName: 'color', styleValue: '#ace' }],
  })
  assert.equal(hit.total, 1)
  assert.equal(
    (await c('get_computed_styles', { fileId, nodeIds })).nodes[0].styles.fontSize,
    '16px',
  )
  const react = await c('export_jsx', a)
  assert.equal(react.inspectorVerified, true)
  assert.equal(react.exportName, 'Card')
  const js = transformSync(react.code.replace('export default ', ''), {
    plugins: [jsxTransform],
    babelrc: false,
    configFile: false,
  }).code
  const Component = Function('React', js + ';return Card')(React)
  const html = renderToStaticMarkup(React.createElement(Component))
  assert.match(html, /color:#AACCEE/)
  assert.match(html, /海潮 🌊 &lt;b&gt; &amp; &quot;quotes&quot;/)
  assert.doesNotMatch(JSON.stringify(react), /wd1\.|"window"|"document"|"editor"/)
  for (const [key, value] of [
    ['process', 999],
    ['window', 111],
    ['document', 'other'],
    ['anchor', 'moved'],
  ]) {
    const old = v[key]
    v[key] = value
    const result = await c('get_jsx', a)
    assert.equal(result.inspectorVerified, false)
    assert.doesNotMatch(result.jsx, /AACCEE|Card/)
    await assert.rejects(c('get_computed_styles', { fileId, nodeIds }))
    v[key] = old
  }
  v.rows[1].name = 'different'
  await assert.rejects(
    c('find_nodes', { ...a, textValue: '*', filters: [{ styleName: 'fontSize' }] }),
  )
  assert.deepEqual(sent, [])
})
test('ordinary selection never treats a layer name as the missing text body', async (t) => {
  const { c, selection } = await open(t, {
    inspector: [
      extra('Button', 'Font style'),
      extra('ComboBox', '', '14'),
      extra('ComboBox', '', '18'),
      extra('ComboBox', '', '0%'),
    ],
  })
  const a = { fileId, nodeId: selection.nodeIds[0] }
  assert.equal((await c('get_jsx', a)).missingText.length, 1)
  await assert.rejects(c('export_jsx', a), /complete body/)
  await assert.rejects(c('get_jsx', { ...a, includeRootPositioning: true }), /position unavailable/)
})
function putTree(state) {
  const tree = extra('Tree', 'Layers')
  const node = (name, parent = null, selected = false) => ({
    ...extra('TreeItem', name, null, selected),
    treeRoot: tree.key,
    treeParent: parent?.key ?? null,
  })
  const root = node('Container', null, true),
    first = node('Title', root),
    nested = node('Text', first),
    second = node('Title', root),
    other = node('Other'),
    orphan = node('Hidden parent', { key: 'not-visible' })
  state.view.rows.splice(
    4,
    1,
    tree,
    root,
    extra('Text', 'Container'),
    first,
    nested,
    second,
    other,
    orphan,
  )
  state.stamp = 'B'.repeat(64)
  return { tree, root, first, nested, second, other, orphan }
}
test('explicit tree items support read-only child references, scoped search and depth limits', async (t) => {
  const { c, state, sent } = await open(t)
  const { tree } = putTree(state)
  const info = await c('get_selection', { fileId })
  assert.equal(info.hierarchySource, 'UIA TreeItem')
  const [root, first, nested, second] = info.visibleLayers
  assert.equal(info.visibleLayers.length, 6)
  const { parents } = await c('get_children', { fileId, nodeIds: info.nodeIds })
  assert.deepEqual(
    parents[0].children.map((r) => r.id),
    [first.id, second.id],
  )
  assert.equal(parents[0].requestedNodeId, info.nodeIds[0])
  assert.equal(parents[0].children[0].observedChildCount, 1)
  const args = { fileId, nodeIds: [root.id, first.id] }
  const { summaries } = await c('get_tree_summary', { ...args, depth: 1 })
  assert.equal(summaries[0].children[0].depthLimited, true)
  assert.equal(summaries[1].children[0].nodeId, nested.id)
  const full = await c('get_tree_summary', args)
  assert.equal(full.summaries[0].children[0].children[0].id, nested.id)
  assert.equal(full.complete, false)
  assert.equal(JSON.stringify(full).includes(tree.key), false)
  assert.equal((await c('find_nodes', { fileId, nodeId: root.id, namePattern: 'T*' })).total, 3)
  assert.equal(
    (await c('find_nodes', { fileId, nodeId: root.id, namePattern: 'Hidden*' })).total,
    0,
  )
  assert.equal((await c('find_nodes', { fileId, namePattern: 'Container' })).nodes[0].id, root.id)
  assert.equal(
    (await c('get_node_info', { fileId, nodeIds: [nested.id] })).nodes[0].parentId,
    first.id,
  )
  await assert.rejects(c('get_tree_summary', { ...args, depth: 11 }))
  await assert.rejects(
    c('update_styles', { fileId, updates: [{ nodeIds: [first.id], styles: { width: 222 } }] }),
  )
  state.stamp = 'C'.repeat(64)
  await assert.rejects(c('get_children', args))
  assert.deepEqual(sent, [])
})
test('flat labels, duplicate tree identifiers, expired references and multiple trees never imply direct children', async (t) => {
  for (const kind of ['flat', 'duplicate', 'multi', 'expired']) {
    const { c, state, expire } = await open(t)
    if (kind !== 'flat') {
      const nodes = putTree(state)
      if (kind === 'duplicate') nodes.second.key = nodes.first.key
      if (kind === 'multi') state.view.rows.splice(5, 0, extra('Tree', 'Other'))
    }
    const info = await c('get_basic_info', { fileId })
    if (kind === 'expired') expire()
    const args = { fileId, nodeIds: [info.visibleLayers[0].id] }
    await assert.rejects(c('get_children', args))
    await assert.rejects(c('get_tree_summary', args))
  }
})
test('flat Paper sidebar can use a reviewed hierarchy only while file, page and every visible label match', async (t) => {
  const { c, state, sent } = await open(t)
  const layout = {
    file: fileId,
    page: 'p',
    layers: [
      { name: 'Card', type: 'unknown' },
      { name: 'Caption', type: 'text' },
      { name: 'Other', type: 'unknown' },
    ],
  }
  state.view.rows.splice(
    5,
    0,
    extra('Text', 'Aa'),
    extra('Text', 'Caption'),
    extra('Text', 'Other'),
  )
  const root = desktopId(layout, 0, 'card'),
    child = desktopId(layout, 1, 'text')
  const inspectionId = crypto.randomUUID()
  const packet = {
    version: 1,
    fileId,
    pageId: 'p',
    inspectionId,
    finishedAt: 100,
    rows: [
      {
        id: root,
        name: 'Card',
        at: 80,
        kind: 'unknown',
        props: { width: '128', height: '48', gap: '8' },
      },
      {
        id: child,
        parentId: root,
        name: 'Caption',
        at: 90,
        kind: 'text',
        text: '真实正文',
        props: { fontSize: '18', lineHeight: '27', fill: '123456' },
      },
    ],
  }
  const imported = await c('desktop_import', { packet })
  assert.equal(imported.visibleLayoutMatched, true)
  const args = { fileId, inspectionId, nodeIds: [root] }
  const result = await c('get_children', args)
  assert.equal(result.parents[0].children[0].id, child)
  assert.equal(result.historical, true)
  assert.equal(result.complete, false)
  assert.equal((await c('get_tree_summary', args)).historical, true)
  const found = await c('find_nodes', { fileId, inspectionId, textValue: '真实*' })
  assert.equal(found.nodes[0].id, child)
  for (const name of ['get_jsx', 'export_jsx']) {
    const r = await c(name, { fileId, inspectionId, nodeId: root })
    assert.match(r.code ?? r.jsx, /真实正文/)
    assert.equal(r.count, 2)
    assert.equal(r.historical, true)
  }
  await assert.rejects(c('get_children', { fileId, nodeIds: [root] }))
  await assert.rejects(
    c('update_styles', {
      fileId,
      inspectionId,
      updates: [{ nodeIds: [root], styles: { width: 100 } }],
    }),
  )
  state.view.rows[7].name = 'Reordered'
  await assert.rejects(c('get_children', args), /layout/)
  await assert.rejects(c('desktop_import', { packet }), /layout/)
  state.view.rows[7].name = 'Other'
  state.view.page = 'other'
  await assert.rejects(c('get_tree_summary', args), /layout/)
  assert.deepEqual(sent, [])
})
