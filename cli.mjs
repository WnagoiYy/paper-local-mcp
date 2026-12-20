#!/usr/bin/env node
import { homedir } from 'node:os'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
if (args.includes('--help') || args.includes('-h')) {
  console.log(
    'paper-local-mcp --public-page https://app.paper.design/file/<fileId>/<pageId>\n  Read rendered nodes on a public page in a fresh headless browser.',
  )
  console.log('paper-local-mcp --browser\n  Paired web extension with standard design tool names.')
  console.log(
    'paper-local-mcp [--windows-text]\n  Local SQLite drafts. Does not edit Paper automatically.\npaper-local-mcp --windows-design [--allow-styles] [--read-text | --windows-text]\n  Experimental foreground Paper tools on Windows x64 with .NET 8 Desktop.\npaper-local-mcp --version',
  )
} else if (args.includes('--version')) console.log(version)
else if (
  (args.length === 1 && args[0] === '--browser') ||
  (args.length === 2 && args[0] === '--public-page')
) {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
  const { registerBrowser } = await import('./src/web/browser-bridge.mjs')
  const server = new McpServer({ name: 'paper-local-browser', version })
  const reader =
    args[0] === '--public-page'
      ? (await import('./src/web/public-page.mjs')).publicReader(args[1])
      : undefined
  const bridge = registerBrowser(server, { standalone: true, reader })
  const transport = new StdioServerTransport()
  await server.connect(transport)
  const close = transport.onclose
  transport.onclose = () => {
    bridge.close()
    close?.()
  }
} else if (args.includes('--windows-design')) {
  process.argv = process.argv.filter((a) => a !== '--windows-design')
  await import('./windows-design-server.mjs')
} else {
  if (args.some((a) => a !== '--windows-text'))
    throw Error('Unsupported flag. See paper-local-mcp --help')
  const dir = join(homedir(), '.paper-local-mcp')
  if (!process.env.PAPER_LOCAL_DB) mkdirSync(dir, { recursive: true, mode: 0o700 })
  process.env.PAPER_LOCAL_DB ||= join(dir, 'drafts.sqlite')
  process.env.PAPER_EXPORT_DIR ||= join(dir, 'exports')
  await import('./server.mjs')
}
