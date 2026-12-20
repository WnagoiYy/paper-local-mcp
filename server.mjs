import { makeServer } from './draft-tools.mjs'
import { serve } from './independent.mjs'
import { registerBrowser } from './browser-bridge.mjs'
import { registerPreview } from './fill-image.mjs'
const { server, instructions } = makeServer()
const bridge = registerBrowser(server)
const textAdapter = process.argv.includes('--windows-text')
  ? (await import('./windows-text.mjs')).windowsAdapter()
  : undefined
await serve(server, instructions, bridge, registerPreview(server), textAdapter)
