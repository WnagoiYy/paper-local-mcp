import { makeServer } from '../draft-tools.mjs'
import { serve } from '../independent.mjs'
import { windowsText } from '../windows-text.mjs'

// Standard SDK stdio loop, isolated in-memory Paper canvas. No Windows adapter.
process.env.PAPER_LOCAL_DB = ':memory:'
let s = {
  window: 1,
  process: 2,
  document: 'doc',
  editor: 'one',
  fileId: '0'.repeat(26),
  pageId: 'p',
  anchor: 'a',
  text: '原文',
  fullSelection: true,
}
const fake = windowsText(async (request) => {
  if (request.op === 'inspect') return { status: 'selected', selection: { ...s } }
  if (request.op !== 'replace' || request.expected.text !== s.text)
    return { status: 'selection-changed' }
  s = { ...s, text: request.text }
  return {
    status: 'matched',
    editorMatches: true,
    inputSent: true,
    selection: { ...s, fullSelection: false },
  }
})
const { server, instructions } = makeServer()
await serve(
  server,
  instructions,
  { status: () => ({ connected: false }), close() {} },
  () => 0,
  fake,
)
