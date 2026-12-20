import { makeServer } from './src/server/draft-tools.mjs'
import { serve } from './src/server/independent.mjs'
import { registerBrowser } from './src/web/browser-bridge.mjs'
import { registerPreview } from './src/export/fill-image.mjs'
if (process.argv.length > 2) throw Error('Unknown draft server option')
const { server, instructions } = makeServer()
const bridge = registerBrowser(server)
await serve(server, instructions, bridge, registerPreview(server))
