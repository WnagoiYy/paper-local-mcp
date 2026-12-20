import { WebSocketServer } from 'ws'
import { randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { parseBody } from '../design/text-update.mjs'
import { renderedJSX } from './rendered-jsx.mjs'
import { registerPublicRaster } from './public-raster.mjs'

export function makeBridge() {
  let listener,
    client,
    code,
    deadline = 0,
    pending,
    watch,
    tries = 0
  const status = () => ({
    connected: !!client,
    pairing: !!listener && !client,
    expiresAt: listener ? new Date(deadline).toISOString() : null,
  })
  function close() {
    if (pending) pending.fail(Error('Session closed. Check the editor before retrying.'))
    clearInterval(watch)
    const server = listener
    client = listener = code = undefined
    server?.clients.forEach((ws) => ws.terminate())
    server?.close()
  }
  async function open() {
    if (listener) throw Error('Disconnect the existing browser session first')
    code = randomBytes(6).toString('hex')
    deadline = Date.now() + 5 * 60_000
    tries = 0
    const server = (listener = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      path: '/paper',
      maxPayload: 256 * 1024,
      perMessageDeflate: false,
      verifyClient: ({ origin, req }) =>
        !client &&
        Date.now() < deadline &&
        /^chrome-extension:\/\/[a-p]{32}$/.test(origin ?? '') &&
        req.headers.host === '127.0.0.1:' + server.address()?.port,
    }))
    server.on('connection', (ws) => {
      const timer = setTimeout(() => ws.terminate(), 4000)
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        clearTimeout(timer)
        if (client === ws) close()
      })
      ws.on('message', (buffer, binary) => {
        if (server !== listener || binary || Date.now() >= deadline) return ws.terminate()
        const text = buffer.toString()
        if (text === 'pong' && client === ws) return
        let msg
        try {
          msg = JSON.parse(text)
        } catch {
          return ws.terminate()
        }
        if (client !== ws) {
          if (client || msg?.type !== 'pair' || msg.code !== code) {
            ws.terminate()
            if (++tries >= 5 && !client) close()
            return
          }
          clearTimeout(timer)
          code = undefined
          client = ws
          deadline = Date.now() + 15 * 60_000
          ws.send(JSON.stringify({ type: 'paired' }))
          return
        }
        if (!pending || msg?.id !== pending.id) return
        if (msg.error || !msg.result || typeof msg.result !== 'object')
          pending.fail(Error(String(msg.error ?? 'Invalid extension reply').slice(0, 320)))
        else pending.done(msg.result)
      })
    })
    await new Promise((resolve, reject) => {
      server.once('error', (e) => {
        if (server === listener) close()
        reject(e)
      })
      server.once('listening', resolve)
    })
    watch = setInterval(() => {
      if (Date.now() >= deadline) close()
      else if (client?.readyState === 1) client.send('ping')
    }, 20000)
    watch.unref()
    return {
      ...status(),
      code: server.address().port + '-' + code,
      folder: fileURLToPath(new URL('../../browser/', import.meta.url)),
    }
  }
  async function send(method, args = {}) {
    if (!client || client.readyState !== 1 || Date.now() >= deadline)
      throw Error('Pair the Paper web extension first')
    if (pending) throw Error('Previous browser operation still running')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending?.id === id) close()
      }, 8000)
      const finish = (fn) => (value) => {
        clearTimeout(timer)
        pending = undefined
        fn(value)
      }
      pending = { id, done: finish(resolve), fail: finish(reject) }
      client.send(JSON.stringify({ id, method, args }), (e) => {
        if (e && pending?.id === id) close()
      })
    })
  }
  return { open, close, status, send }
}

export function registerBrowser(server, { standalone = false, reader } = {}) {
  const bridge = reader ?? makeBridge()
  const register = (name, description, inputSchema, run) =>
    server.registerTool(
      standalone && !['connect', 'disconnect', 'status'].includes(name) ? name : 'browser_' + name,
      { description, inputSchema },
      async (args) => ({
        content: [{ type: 'text', text: JSON.stringify(await run(args)) }],
      }),
    )
  if (!reader) {
    register(
      'connect',
      'Start an optional, short-lived loopback pairing for the Paper Local web extension. Give the user the one-time code privately.',
      {},
      () => bridge.open(),
    )
    register('status', 'Show browser pairing state. No page access.', {}, () => bridge.status())
    register('disconnect', 'Stop the local extension session and close its port.', {}, () => {
      bridge.close()
      return bridge.status()
    })
  }
  const id = z.string().regex(/^[\w-]{1,128}$/)
  const nodeId = z.string().regex(/^[\w.@%\[\]-]{1,256}$/)
  const scope = { fileId: id, pageId: id.optional() }
  if (reader) registerPublicRaster(server, reader, scope)
  const targeted = { ...scope, nodeIds: z.array(nodeId).min(1).max(20) }
  for (const method of ['get_jsx', 'export_jsx']) {
    const react = method === 'export_jsx'
    register(
      method,
      'Read a rendered subtree as static JSX or a default React component. Up to 200 marked nodes. Assets and instance definitions are omitted.',
      {
        ...scope,
        nodeId,
        styles: z.enum(['inline', 'tailwind']).default('inline'),
        ...(!react && {
          includeRootPositioning: z.boolean().optional(),
          expandInstances: z.boolean().optional(),
        }),
      },
      async (args) => {
        if (args.expandInstances)
          throw Error('Cannot resolve component definitions from rendered nodes')
        return renderedJSX(await bridge.send('rendered_subtree', args), args, react)
      },
    )
  }
  for (const method of ['get_children', 'get_tree_summary', 'find_nodes']) {
    register(
      method,
      'Query rendered DOM node markers on the current page. Only marked descendants are observable. Results are partial. find_nodes matches a name substring or textValue with * wildcards.',
      method === 'find_nodes'
        ? {
            ...scope,
            nodeId: nodeId.optional(),
            name: z.string().max(200).optional(),
            textValue: z.string().max(300).optional(),
          }
        : method === 'get_tree_summary'
          ? { ...targeted, depth: z.number().int().min(0).max(10).default(3) }
          : targeted,
      (args) => bridge.send(method, args),
    )
  }
  for (const method of [
    'get_basic_info',
    ...(reader ? [] : ['get_selection']),
    'get_computed_styles',
    'get_node_info',
  ]) {
    register(
      method,
      reader
        ? 'Read the configured public page. get_basic_info reports rendered roots. Use their IDs to inspect nodes.'
        : 'Read the paired page or active editable text. get_basic_info reports rendered roots when available. Supply fileId and nodeIds for marked DOM node reads. get_selection issues a 45-second single-use editor reference.',
      method === 'get_selection'
        ? {}
        : method === 'get_basic_info'
          ? { fileId: id.optional(), pageId: id.optional() }
          : reader
            ? targeted
            : {
                fileId: id.optional(),
                pageId: id.optional(),
                nodeIds: targeted.nodeIds.optional(),
              },
      (args) => {
        if (args.nodeIds && !args.fileId) throw Error('Include fileId with nodeIds')
        return bridge.send(method, args)
      },
    )
  }
  if (reader) return reader
  register(
    'set_text_content',
    'Replace one fully selected plain web text layer with Unicode text or one updates entry containing plain HTML with br. Empty editors require allowEmpty. Check editorMatches and reopen the layer to verify persistence.',
    {
      nodeId: z.string().uuid().optional(),
      fileId: z.string().min(1).max(240).optional(),
      updates: z
        .array(z.object({ nodeId: z.string().uuid(), html: z.string().min(1).max(4096) }).strict())
        .length(1)
        .optional(),
      revision: z.string().uuid(),
      expected: z.string().max(16384),
      allowEmpty: z.boolean().default(false),
      text: z
        .string()
        .max(4096)
        .regex(/^[^\x00-\x09\x0b-\x1f\x7f]+$/)
        .refine((t) => t.split('\n').every((line) => !!line.trim()))
        .optional(),
    },
    (args) => {
      let { nodeId, text } = args
      if (args.updates) {
        if (nodeId !== undefined || text !== undefined)
          throw Error('Choose updates or nodeId and text')
        const entry = args.updates[0]
        const body = parseBody(entry.html)
        if (body.underline) throw Error('Use plain text and br only')
        nodeId = entry.nodeId
        text = body.text
      }
      if (!nodeId || !text || (!args.expected && !args.allowEmpty))
        throw Error(
          'Check the reviewed node and expected text. An empty editor requires allowEmpty.',
        )
      return bridge.send('set_text_content', {
        nodeId,
        text,
        fileId: args.fileId,
        expected: args.expected,
        revision: args.revision,
        allowEmpty: args.allowEmpty,
      })
    },
  )
  return bridge
}
