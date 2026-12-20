import { makeServer } from './src/server/draft-tools.mjs'
import { serve } from './src/server/independent.mjs'
import { registerBrowser } from './src/web/browser-bridge.mjs'
import { registerPreview } from './src/export/fill-image.mjs'
const { server, instructions } = makeServer()
const bridge = registerBrowser(server)
const textAdapter = process.argv.includes('--windows-text')
  ? (await import('./src/windows/windows-text.mjs')).windowsAdapter()
  : undefined
await serve(server, instructions, bridge, registerPreview(server), textAdapter)
