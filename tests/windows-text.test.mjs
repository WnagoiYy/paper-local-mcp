import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { windowsText } from '../src/windows/windows-text.mjs'
import { invoke, openLocal } from '../client.mjs'

const fileId = '0'.repeat(26)
function harness() {
  let now = 1,
    writes = 0,
    fail,
    hold
  let s = {
    window: 7,
    process: 8,
    document: 'd',
    editor: 'abc',
    fileId,
    pageId: 'p',
    anchor: 'a',
    text: '01',
    fullSelection: true,
  }
  const win = windowsText(
    async (r) => {
      if (hold) await hold
      if (r.op === 'inspect') return { status: 'selected', selection: { ...s } }
      writes++
      assert.deepEqual(r.expected, s)
      if (fail) return fail(r)
      return {
        status: 'matched',
        inputSent: true,
        editorMatches: true,
        selection: { ...s, text: r.text, fullSelection: false },
      }
    },
    () => now,
  )
  const call = async (name, a = {}) => JSON.parse((await win.call(name, a)).content[0].text)
  return {
    call,
    select: () => call('get_selection'),
    change: (arg) => Object.assign(s, arg),
    writes: () => writes,
    win,
    setTime: (t) => (now = t),
    fail: (f) => (fail = f),
    hold: (h) => (hold = h),
  }
}
const update = (nodeId, html = '海上日出 🌄 &amp; 云海') => ({
  fileId,
  updates: [{ nodeId, html }],
})
test('single-use Windows references, preview and verified in-editor Unicode', async () => {
  const h = harness()
  const { nodeId } = await h.select()
  const a = update(nodeId)
  assert.equal(
    (await h.call('get_node_info', { fileId, nodeIds: [nodeId] })).nodes[0].textContent,
    '01',
  )
  assert.equal((await h.call('get_jsx', { fileId, nodeId })).jsx, '<span>{"01"}</span>')
  const preview = await h.call('set_text_content', { ...a, prepareOnly: true })
  assert.equal(preview.applied, false)
  assert.equal(preview.after, '海上日出 🌄 & 云海')
  assert.equal(h.writes(), 0)
  const result = await h.call('set_text_content', a)
  assert.equal(result.editorMatches, true)
  assert.equal(result.textContent, preview.after)
  assert.equal(result.persisted, false)
  assert.equal(result.requiresReopen, true)
  await assert.rejects(h.call('set_text_content', a), /fresh/)
  assert.equal(h.writes(), 1)
})
test('wrong editor, duplicate labels, stale reference, wrong page, partial and racing requests do not write', async () => {
  const h = harness()
  const { nodeId } = await h.select()
  h.change({ editor: 'another' })
  await assert.rejects(h.call('get_jsx', { fileId, nodeId }), /changed/)
  const next = await h.select()
  h.setTime(45002)
  await assert.rejects(h.call('set_text_content', update(next.nodeId)), /fresh/)
  const cur = await h.select()
  await assert.rejects(h.call('set_text_content', { ...update(cur.nodeId), pageId: 'x' }), /page/)
  const earlier = await h.select()
  await h.select()
  await assert.rejects(h.call('set_text_content', update(earlier.nodeId)), /Wrong selection/)
  h.change({ fullSelection: false })
  await assert.rejects(h.select(), /entire/)
  h.change({ fullSelection: true })
  let resolve
  h.hold(new Promise((r) => (resolve = r)))
  const first = h.select()
  await assert.rejects(h.select(), /running/)
  resolve()
  await first
  assert.equal(h.writes(), 0)
})
test('expiry travels with the write, is never renewed, and invalidates queued operations', async () => {
  const h = harness()
  const { nodeId, expiresAt } = await h.select()
  h.setTime(expiresAt - 1)
  h.fail((r) => {
    assert.equal(r.expiresAt, expiresAt)
    return { status: 'expired' }
  })
  await assert.rejects(h.call('set_text_content', update(nodeId)), /expired before input/)
  assert.equal(h.win.status().selectionActive, false)
  assert.equal(h.win.matches('get_node_info', { nodeIds: { some: 1 } }), false)
  assert.equal(h.win.matches('set_text_content', { updates: { some: 1 } }), false)
})
test('no empty replacements, multiline, markup, control codes, mixed routes or extra input operations', async () => {
  const h = harness()
  for (const html of [
    '',
    ' ',
    '中文<br>内容',
    '<span>名字</span>',
    '<b>粗体</b>',
    'x\nz',
    'a&#13;b',
    'a&#9;b',
    'a\u2028b',
    '\ud800',
    '字'.repeat(513),
    'a<!--b-->c',
  ]) {
    const { nodeId } = await h.select()
    await assert.rejects(h.call('set_text_content', update(nodeId, html)))
  }
  for (const extras of [
    { inspectionId: 'x' },
    { key: 'Return' },
    { allowEmpty: true },
    { updates: [] },
    { prepareOnly: false },
  ]) {
    const { nodeId } = await h.select()
    await assert.rejects(h.call('set_text_content', { ...update(nodeId), ...extras }))
  }
  assert.equal(h.writes(), 0)
})
test('unverified and partial writes are consumed once, including a changed post-write editor', async () => {
  for (const failure of [
    () => ({ status: 'partial-input', inputSent: true }),
    (r) => ({
      status: 'matched',
      inputSent: true,
      editorMatches: true,
      selection: { ...r.expected, editor: 'other', text: r.text },
    }),
    () => {
      throw Error('Interrupted')
    },
  ]) {
    const h = harness()
    h.fail(failure)
    const { nodeId } = await h.select()
    await assert.rejects(h.call('set_text_content', update(nodeId)))
    await assert.rejects(h.call('set_text_content', update(nodeId)), /fresh/)
    assert.equal(h.writes(), 1)
  }
})
test('standard stdio client uses the official-shaped request with a simulated foreground editor; no draft or official fallback', async (t) => {
  const c = new Client({ name: 'paper-local-text-test', version: '1' })
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../test-fixtures/text-stdio.mjs', import.meta.url))],
    }),
  )
  t.after(() => c.close())
  const call = (name, args) => invoke(c, name, args)
  const { tools } = await c.listTools()
  assert.equal(tools.filter((t) => t.name === 'get_selection').length, 1)
  assert.match(tools.find((t) => t.name === 'set_text_content').description, /wt1/)
  for (const name of ['get_jsx', 'get_node_info', 'set_text_content'])
    assert.equal(tools.find((t) => t.name === name).inputSchema.properties.pageId.type, 'string')
  const { nodeId } = await call('get_selection')
  assert.equal((await call('get_jsx', { fileId, nodeId })).jsx, '<span>{"原文"}</span>')
  const a = { ...update(nodeId, '今天见 ☀️'), pageId: 'p' }
  assert.equal((await call('set_text_content', { ...a, prepareOnly: true })).applied, false)
  assert.equal((await call('set_text_content', a)).editorMatches, true)
  await assert.rejects(call('set_text_content', a), /fresh/)
  const after = await call('get_selection', { fileId })
  assert.equal(after.nodes[0].textContent, '今天见 ☀️')
  await assert.rejects(call('set_text_content', { ...update(after.nodeId), copy: true }))
  await assert.rejects(call('get_selection', { backend: 'paper' }))
  const status = await call('connection_status')
  assert.equal(status.officialRequests, 0)
  assert.equal(status.windowsText.enabled, true)
  const draft = await call('create_artboard', {
    fileId: 'draft',
    name: 'Local',
    styles: { width: '20px', height: '20px' },
  })
  assert.equal(draft.name, 'Local')
})
test('default service has the native input path off', async (t) => {
  const c = await openLocal({ PAPER_LOCAL_DB: ':memory:' })
  t.after(() => c.close())
  assert.deepEqual((await invoke(c, 'connection_status')).windowsText, { enabled: false })
  assert.ok(!(await c.listTools()).tools.some((t) => t.name === 'get_selection'))
  await assert.rejects(invoke(c, 'get_selection'))
})
