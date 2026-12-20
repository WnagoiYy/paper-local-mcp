import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const demo = process.argv.includes('--demo')
const client = new Client({ name: 'integration', version: '1.0.0' })
const fileId = demo ? 'field-' + Date.now() : 'test'
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ['server.mjs'],
    env: {
      ...process.env,
      PAPER_LOCAL_OFFLINE: '1',
      ...(demo ? {} : { PAPER_LOCAL_DB: ':memory:' }),
    },
  }),
)
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: { fileId, ...args } })
  if (result.isError) throw Error(result.content[0].text)
  const item = result.content[0]
  return item.type === 'image' ? Buffer.from(item.data, 'base64') : JSON.parse(item.text)
}
try {
  console.log((await client.listTools()).tools.map((t) => t.name))
  const guide = await client.callTool({
    name: 'get_guide',
    arguments: { topic: 'paper-mcp-instructions' },
  })
  assert.match(guide.content[0].text, /fit-content/)
  const board = await call('create_artboard', {
    name: '山野手记 · 01',
    styles: {
      width: '540px',
      height: '328px',
      backgroundColor: '#103D34',
      padding: '32px',
      borderRadius: '20px',
      gap: '16px',
      color: '#fff',
    },
  })
  const { nodes } = await call('write_html', {
    targetNodeId: board.id,
    mode: 'insert-children',
    html: `
 <div layer-name="刊号" style="display:flex;justify-content:space-between;font-size:14px;letter-spacing:2px;color:#c2ef97"><div>FIELD NOTES</div><div>01 / 06</div></div>
 <div layer-name="山脊" style="display:flex;align-items:flex-end;gap:6px;height:100px">${[18, 26, 40, 37, 51, 68, 82, 70, 63, 44, 34, 42, 56, 65, 80, 92, 100, 90, 78, 60, 52, 40, 32, 22].map((h, i) => '<div style="width:14px;height:' + h + 'px;border-radius:7px;background-color:' + (i === 16 ? '#edffac' : i < 10 ? '#68ae87' : '#b9ed94') + '"></div>').join('')}</div>
 <div style="font-size:32px;font-weight:600;line-height:44px">山野</div>
 <div style="display:flex;justify-content:space-between;font-size:15px;color:#c6dcd2"><div>武功山 · 金顶</div><div>1,918 m</div></div>`,
  })
  await call('set_text_content', { updates: [{ nodeId: nodes[2].id, html: '山野手记' }] })
  await call('rename_nodes', { updates: [{ nodeId: nodes[2].id, name: '标题' }] })
  await call('update_styles', {
    updates: [{ nodeIds: [nodes[2].id], styles: { fontSize: '36px' } }],
  })
  await assert.rejects(
    call('update_styles', {
      updates: [{ nodeIds: [nodes[2].id, 'missing'], styles: { fontSize: '9px' } }],
    }),
  )
  assert.match((await call('get_node_info', { nodeIds: [nodes[2].id] })).nodes[0].style, /36px/)
  const dup = (await call('duplicate_nodes', { nodes: [{ id: nodes[0].id }] })).nodes[0]
  await call('move_nodes', { moves: [{ nodeId: dup.id, before: nodes[0].id }] })
  assert.equal((await call('get_children', { nodeIds: [board.id] })).nodes[0][0].id, dup.id)
  await assert.rejects(call('move_nodes', { moves: [{ nodeId: board.id, parentId: dup.id }] }))
  await call('delete_nodes', { nodeIds: [dup.id] })
  assert.equal((await call('list_resources')).files[0].name, '山野手记 · 01')
  assert.equal((await call('get_children', { nodeIds: [board.id] })).nodes[0].length, 4)
  assert.equal(
    (await call('get_tree_summary', { nodeIds: [board.id] })).nodes[0].children[2].text,
    '山野手记',
  )
  assert.equal((await call('get_basic_info')).artboards.length, 1)
  await assert.rejects(
    call('write_html', {
      targetNodeId: board.id,
      mode: 'replace',
      html: '<script>alert(1)</script>',
    }),
  )
  const png = await call('get_screenshot', { nodeId: board.id })
  assert.equal(png.readUInt32BE(16), 540)
  if (demo) writeFileSync('preview.png', png)
  const out = await call('finish_working_on_nodes', { nodeIds: [board.id], copy: false })
  if (!demo) assert.match(out.html, /山野手记/)
  console.log(fileId, out.status)
} finally {
  await client.close()
}
