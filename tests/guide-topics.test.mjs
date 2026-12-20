import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openLocal, invoke } from '../client.mjs'
import { openDesktop } from '../desktop.mjs'
import { guideTopics } from '../src/server/guide-topics.mjs'

test('desktop and independent stdio guides resolve the same bounded topic catalogue without a Paper window', async (t) => {
  const local = await openLocal({ PAPER_LOCAL_DB: ':memory:', PAPER_LOCAL_OFFLINE: '1' })
  t.after(() => local.close())
  const d = await openDesktop({}, { app: 'C:\\Fixture\\Paper.exe' })
  t.after(() => d.close())
  for (const c of [local, d.client]) {
    const tool = (await c.listTools()).tools.find((t) => t.name === 'get_guide')
    assert.deepEqual(tool.inputSchema.properties.topic.enum, guideTopics)
    await assert.rejects(invoke(c, 'get_guide', { topic: '../drafts.sqlite' }))
    await assert.rejects(invoke(c, 'get_guide', { topic: 'components/shaders/MeshGradient' }))
  }
  const examples = new Map()
  for (const topic of guideTopics) {
    const doc = await d.call('get_guide', { topic })
    const other = await invoke(local, 'get_guide', { topic })
    assert.match(doc, /^# /)
    if (topic === 'paper-mcp-instructions') {
      assert.match(doc, /get_selection/)
      assert.match(other, /desktop_guide/)
    } else assert.equal(doc, other)
    const jsx = doc.match(/~~~jsx\n([\s\S]+?)\n~~~/)?.[1]
    if (jsx) examples.set(topic, jsx)
  }
  assert.equal(examples.size, 3)
  const bar = examples.get('mobile-status-bar')
  const plan = await d.call('plan_insert', { format: 'jsx', source: bar })
  assert.equal(plan.count, 5)
  assert.deepEqual(
    plan.tree.children.map((t) => t.name),
    ['Time', 'Connectivity'],
  )
  assert.equal(
    (await d.call('plan_component', { module: examples.get('components/creating') })).count,
    2,
  )
  const shader = await d.call('plan_insert', {
    format: 'jsx',
    source: examples.get('components/shaders/StaticMeshGradient'),
  })
  assert.equal(shader.kind, 'shader')
  const board = await invoke(local, 'create_artboard', {
    name: 'Mobile',
    styles: { width: '390px', height: '844px' },
  })
  const result = await invoke(local, 'write_jsx', {
    targetNodeId: board.id,
    mode: 'insert-children',
    jsx: bar,
  })
  const output = await invoke(local, 'finish_working_on_nodes', { nodeIds: [board.id] })
  assert.equal(result.nodes.length, 1)
  assert.match(output.html, /9:41/)
  assert.match(output.html, /85%/)
  const status = await invoke(local, 'connection_status')
  assert.equal(status.officialRequests, 0)
  assert.equal(status.assetRequests, 0)
})
