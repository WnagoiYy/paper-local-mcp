import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { invoke } from '../client.mjs'
import assert from 'node:assert/strict'
import { toolCoverage } from './tool-coverage.mjs'
const command = process.execPath
const args = [fileURLToPath(new URL('../server.mjs', import.meta.url))]
const client = new Client({ name: 'independent-check', version: '3.0.0' })
await client.connect(
  new StdioClientTransport({
    command,
    args,
    cwd: tmpdir(),
    env: { ...process.env, PAPER_LOCAL_DB: ':memory:' },
  }),
)
try {
  const { tools } = await client.listTools()
  const status = await invoke(client, 'connection_status')
  assert.ok(status.independent)
  assert.equal(status.connected, false)
  assert.equal(status.liveTools, 0)
  assert.equal(status.assetRequests, 0)
  assert.equal(status.windowsText.enabled, args.includes('--windows-text'))
  assert.equal(
    tools.some((t) => t.name === 'get_selection'),
    status.windowsText.enabled,
  )
  assert.ok(tools.some((t) => t.name === 'get_fill_image'))
  for (const name of ['update_props', 'reset_overrides']) {
    const { inputSchema } = tools.find((t) => t.name === name)
    for (const key of ['fileId', 'inspectionId', 'prepareOnly'])
      assert.ok(inputSchema.required.includes(key))
    assert.deepEqual(inputSchema.properties.prepareOnly.enum, [true])
    assert.equal(inputSchema.additionalProperties, false)
    await assert.rejects(invoke(client, name, { fileId: 'local', prepareOnly: false }))
  }
  assert.equal(status.browser.connected, false)
  assert.equal(status.browser.pairing, false)
  assert.equal(status.browserTools, tools.filter((t) => t.name.startsWith('browser_')).length)
  assert.ok(tools.some((t) => t.name === 'browser_set_text_content'))
  assert.equal(status.reason, 'disabled')
  assert.ok(!tools.some((t) => ['prepare_replace', 'import_selection'].includes(t.name)))
  const guide = await invoke(client, 'get_guide', { topic: 'paper-mcp-instructions' })
  assert.match(guide, /write_jsx/)
  assert.match(guide, /review_design/)
  assert.match(await invoke(client, 'desktop_guide'), /openDesktop/)
  await assert.rejects(invoke(client, 'get_basic_info', { backend: 'paper' }))
  await assert.rejects(invoke(client, 'finish_working_on_nodes', { copy: true }))
  await assert.rejects(
    invoke(client, 'get_fill_image', {
      originalUrl: 'https://example.invalid/test.png',
      width: 2,
      height: 2,
    }),
  )
  assert.equal((await invoke(client, 'connection_status')).assetRequests, 0)
  assert.equal((await invoke(client, 'connection_status')).officialRequests, 0)
  const coverage = await toolCoverage(tools)
  console.log(status)
  console.log(JSON.stringify(coverage, null, 2))
} finally {
  await client.close()
}
