import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { desktopSnapshots, paperFile } from '../desktop/desktop-snapshots.mjs'

// Reject an accidental live request before schema validation can strip backend.
// No official Paper transport or fallback. The optional Windows adapter
// accepts its own single-use references, never local or snapshot IDs.
export async function serve(local, instructions, bridge, assetRequests = () => 0, windowsText) {
  const snapshots = desktopSnapshots(local)
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'independent-tools', version: '3.3.0' })
  await local.connect(a)
  await client.connect(b)
  let tools = (await client.listTools()).tools.map(snapshots.describe)
  if (windowsText) tools = [...tools.map(windowsText.describe), windowsText.tool]
  const names = new Set(tools.map((tool) => tool.name))
  const browserTools = tools.filter((t) => t.name.startsWith('browser_')).length
  const statusTool = {
    name: 'connection_status',
    description: 'Show independent tools and optional browser pairing state.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  }
  const router = new Server(
    { name: 'paper-local', version: '3.3.0' },
    {
      capabilities: { tools: {} },
      instructions:
        instructions +
        ' For desktop reads, use desktop_import with the completed inspectionPacket, then fileId and inspectionId.' +
        (windowsText
          ? ' Windows text mode is enabled. Use get_selection for one foreground text editor, get_jsx to confirm its contents and set_text_content with prepareOnly=true to preview. Only replace after reviewing the text. Confirm saved content by reopening.'
          : ' No live connection.'),
    },
  )
  router.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...tools, statusTool] }))
  router.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const { backend = 'local', ...args } = params.arguments ?? {}
    if (backend !== 'local' || args.copy === true)
      throw Error('Unsupported route. No action was taken.')
    if (params.name === 'connection_status')
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              defaultBackend: 'local',
              independent: true,
              localTools: tools.length - browserTools,
              browserTools,
              browser: bridge.status(),
              desktopSnapshot: snapshots.status(),
              windowsText: windowsText?.status() ?? { enabled: false },
              liveTools: 0,
              connected: false,
              reason: 'disabled',
              officialRequests: 0,
              assetRequests: assetRequests() + (bridge.assetRequests?.() ?? 0),
            }),
          },
        ],
      }
    if (!names.has(params.name)) throw Error('Unavailable in the independent service')
    if (windowsText?.matches(params.name, args)) return windowsText.call(params.name, args)
    if (params.name !== 'desktop_forget') {
      const result = snapshots.route(params.name, args)
      if (result) return result
    }
    if (typeof args.fileId === 'string' && paperFile.test(args.fileId))
      throw Error('Use a distinct local draft ID. For a Paper file, read desktop_guide.')
    return client.callTool({ name: params.name, arguments: args }, undefined, {
      signal: extra.signal,
      timeout: 90000,
    })
  })
  let closing = false
  async function shutdown() {
    if (closing) return
    closing = true
    bridge.close()
    await client.close().catch(() => {})
    process.exit(0)
  }
  router.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  await router.connect(new StdioServerTransport())
}
