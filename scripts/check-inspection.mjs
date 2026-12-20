import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { openLocal, invoke } from '../client.mjs'

// Smoke test a host packet over a fresh MCP connection. Report only counts and
// a digest so the contents of the inspected design stay out of the test log.
const input = createInterface({ input: process.stdin, terminal: false })
const timeout = setTimeout(() => input.close(), 90000)
const [line] = await (async () => {
  for await (const row of input) return [row]
  return []
})()
clearTimeout(timeout)
input.close()
process.stdin.pause()
if (!line) throw Error('Expected one inspection packet on stdin')
const packet = JSON.parse(line.startsWith('{') ? line : Buffer.from(line, 'base64').toString())
const client = await openLocal({ PAPER_LOCAL_DB: ':memory:' })
try {
  const call = (name, args) => invoke(client, name, args)
  const {
    fileId,
    inspectionId,
    rootNodeId: nodeId,
    nodeCount,
  } = await call('desktop_import', { packet })
  const ref = { fileId, inspectionId },
    nodeIds = packet.rows.map((r) => r.id)
  const basic = await call('get_basic_info', { fileId })
  assert.equal(basic.inspectionId, inspectionId)
  const { nodes } = await call('get_node_info', { ...ref, nodeIds })
  assert.deepEqual(
    nodes.map((n) => n.id),
    nodeIds,
  )
  const { parents } = await call('get_children', { ...ref, nodeIds: [nodeId] })
  assert.deepEqual(parents[0].childIds, nodes[0].childIds)
  const { styles } = await call('get_computed_styles', { ...ref, nodeIds })
  const { summaries } = await call('get_tree_summary', { ...ref, nodeIds: [nodeId], depth: 10 })
  const { total } = await call('find_nodes', { ...ref, nodeId })
  assert.equal(total, nodeCount)
  const { jsx } = await call('get_jsx', { ...ref, nodeId })
  const { code } = await call('export_jsx', { ...ref, nodeId })
  assert.match(code, /export default/)
  await call('desktop_forget', { inspectionId })
  await assert.rejects(call('get_basic_info', ref))
  const status = await call('connection_status')
  assert.equal(status.desktopSnapshot, null)
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  console.log(
    'Inspection check',
    JSON.stringify({
      nodeCount,
      edges: nodes.reduce((n, r) => n + r.childIds.length, 0),
      reads: 8,
      officialRequests: status.officialRequests,
      assetRequests: status.assetRequests,
      digest: digest({ nodes, styles, summaries, jsx }),
      forgotten: true,
    }),
  )
} finally {
  await client.close()
}
