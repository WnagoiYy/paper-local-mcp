import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { designServer } from './windows-design.mjs'
import { windowsText } from './windows-text.mjs'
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
      if (!options.noop) {
        const target =
          options.controls?.[req.field] ?? state.view.rows.find((r) => r.name === req.field)
        target.value = req.value
        state.stamp = String(sent.length).repeat(64)
        options.onChange?.(state, sent.length)
      }
      if (options.moved) state.view.anchor = 'other'
      return { status: 'sent' }
    },
    { writable: true, now: () => now, textAdapter: options.textAdapter },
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
  new URL('./windows-design/bin/Release/net8.0-windows/PaperLocal.Design.dll', import.meta.url),
)
test(
  'real stdio handshake and tool discovery never require a desktop read',
  { skip: !built || process.platform !== 'win32' },
  async (t) => {
    const hasText = existsSync(
      new URL('./windows-text/bin/Release/net8.0-windows/PaperLocal.Text.dll', import.meta.url),
    )
    for (const [write, text] of [
      [false, false],
      [true, false],
      ...(hasText ? [[true, true]] : []),
    ]) {
      const client = new Client({ name: 'stdio-test', version: '1' })
      t.after(() => client.close())
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            fileURLToPath(new URL('./windows-design-server.mjs', import.meta.url)),
            ...(write ? ['--allow-styles'] : []),
            ...(text ? ['--windows-text'] : []),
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
        ...(text ? ['get_jsx', 'set_text_content'] : []),
        ...(write ? ['update_styles'] : []),
      ])
      await client.close()
    }
  },
)
test('standard MCP stdio client reads and updates a simulated foreground Paper selection', async (t) => {
  const client = new Client({ name: 'stdio-test', version: '1' })
  t.after(() => client.close())
  const script =
    "import {designServer} from './windows-design.mjs';import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';const packet=" +
    JSON.stringify(fixture()) +
    ";await designServer(async r=>{if(r.op==='inspect')return packet;packet.view.rows.find(x=>x.name===r.field).value=r.value;return {status:'sent'}},{writable:true}).connect(new StdioServerTransport())"
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      cwd: fileURLToPath(new URL('.', import.meta.url)),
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
  const { c, update, sent } = await open(t, { textAdapter: adapter })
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
test('duplicate labels have separate read-only references. No name-to-text or style inference', async (t) => {
  const { c, state, sent, expire } = await open(t)
  state.view.rows.splice(5, 0, extra('Text', 'Aa'), extra('Text', 'Card'), extra('Text', 'Cart'))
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
