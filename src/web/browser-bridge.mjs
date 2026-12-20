import { WebSocketServer } from 'ws'
import { randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { inlineText, normalizedStyles } from './inline-text.mjs'
import { renderedJSX } from './rendered-jsx.mjs'
import { registerPublicRaster } from './public-raster.mjs'
import { pairedRaster } from './paired-raster.mjs'
import { familyNames, localFontInfo } from '../design/local-fonts.mjs'
import { readWebAsset, originalImage, jpegPreview } from '../export/fill-image.mjs'
import { searchShape } from '../design/node-search.mjs'
import { textReadback } from './text-readback.mjs'

export function makeBridge() {
  let listener,
    client,
    code,
    deadline = 0,
    pending,
    watch,
    requested,
    paired,
    documentId,
    textFormatting = false,
    combinedFormatting = false,
    tries = 0
  const status = () => ({
    connected: !!client,
    ...(client && { textFormatting, combinedFormatting }),
    pairing: !!listener && !client,
    ...(paired ?? requested),
    expiresAt: listener ? new Date(deadline).toISOString() : null,
  })
  function close() {
    if (pending) pending.fail(Error('Session closed. Check the editor before retrying.'))
    clearInterval(watch)
    const server = listener
    client = listener = code = requested = paired = documentId = undefined
    textFormatting = false
    combinedFormatting = false
    server?.clients.forEach((ws) => ws.terminate())
    server?.close()
  }
  async function open(target = {}) {
    if (listener) throw Error('Disconnect the existing browser session first')
    if (target.pageId && !target.fileId) throw Error('Specify fileId with pageId')
    requested = { fileId: target.fileId, pageId: target.pageId }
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
          const route =
            typeof msg?.path === 'string' &&
            msg.path.match(/^\/file\/([\w-]{1,128})\/([\w-]{1,128})$/)
          if (
            client ||
            msg?.type !== 'pair' ||
            msg.code !== code ||
            (msg.path !== undefined && !route) ||
            (requested.fileId && requested.fileId !== route?.[1]) ||
            (requested.pageId && requested.pageId !== route?.[2])
          ) {
            ws.terminate()
            if (++tries >= 5 && !client) close()
            return
          }
          clearTimeout(timer)
          paired = route ? { fileId: route[1], pageId: route[2] } : undefined
          if (route && typeof msg.documentId === 'string' && /^[\w-]{1,128}$/.test(msg.documentId))
            documentId = msg.documentId
          textFormatting = !!documentId && msg.textFormatting === true
          combinedFormatting = textFormatting && msg.combinedFormatting === true
          code = undefined
          client = ws
          deadline = Date.now() + 15 * 60_000
          ws.send(JSON.stringify({ type: 'paired' }))
          return
        }
        if (!pending || msg?.id !== pending.id) return
        if (msg.error || !msg.result || typeof msg.result !== 'object')
          pending.fail(Error(String(msg.error ?? 'Invalid extension reply').slice(0, 320)))
        else if (
          paired &&
          (msg.result.fileId !== paired.fileId || msg.result.pageId !== paired.pageId)
        ) {
          pending.fail(Error('Reply differs from the paired page'))
          close()
        } else pending.done(msg.result)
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
    if (
      paired &&
      ((args.fileId !== undefined && args.fileId !== paired.fileId) ||
        (args.pageId !== undefined && args.pageId !== paired.pageId))
    )
      throw Error('Requested target differs from the paired page')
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
  return { open, close, status, send, documentId: () => documentId }
}

export function registerBrowser(server, { standalone = false, reader } = {}) {
  const bridge = reader ?? makeBridge()
  const readback = reader ? null : textReadback()
  const styleReadback = reader ? null : textReadback()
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
      'Pair a Paper tab using the local extension. Optional fileId and pageId restrict pairing to the requested document. Keep the one-time code private.',
      {
        fileId: z
          .string()
          .regex(/^[\w-]{1,128}$/)
          .optional(),
        pageId: z
          .string()
          .regex(/^[\w-]{1,128}$/)
          .optional(),
      },
      (target) => bridge.open(target),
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
  let assetRequests = 0
  bridge.assetRequests = () => assetRequests
  server.registerTool(
    standalone ? 'get_fill_image' : 'browser_get_fill_image',
    {
      description:
        'Read a single direct Paper image fill belonging to this file. Downloads the public asset without credentials and checks the layer again. Large images include a JPEG preview.',
      inputSchema: { ...scope, nodeId },
    },
    async (args) => {
      const observe = async () => {
        const result = await bridge.send('get_fill_image', args)
        if (
          result.nodeId !== args.nodeId ||
          result.fileId !== args.fileId ||
          (args.pageId && result.pageId !== args.pageId)
        )
          throw Error('Wrong image target')
        return result
      }
      const view = await observe()
      const asset = await readWebAsset(view.originalUrl, args.fileId, (...a) => {
        assetRequests++
        return fetch(...a)
      })
      const again = await observe()
      if (again.pageId !== view.pageId || again.originalUrl !== view.originalUrl)
        throw Error('Image changed during read')
      const { image, ...metadata } = originalImage(asset)
      if (!image) return jpegPreview({ ...asset, ...view })
      return { content: [{ type: 'text', text: JSON.stringify({ ...view, ...metadata }) }, image] }
    },
  )
  register(
    'get_font_family_info',
    'Compare local OpenType metadata with CSS font stacks on rendered text nodes and registered web font faces. Presence in a stack does not prove glyph usage.',
    { ...scope, familyNames },
    async (args) => {
      const usage = await bridge.send('get_font_family_info', args)
      const { scope: localScope, ...records } = await localFontInfo(args.familyNames)
      return { ...usage, ...records, localScope, complete: false }
    },
  )
  registerPublicRaster(server, reader ?? pairedRaster(bridge), scope, standalone ? '' : 'browser_')
  register(
    'get_tokens',
    'Read observed Paper CSS variables from rendered layers. Names retain the raw --x- form in rawName. Filter normalized names with * wildcards. Conflicting values are listed in unresolved, never emitted in CSS.',
    {
      ...scope,
      format: z.enum(['json', 'css', 'tailwind']).default('json'),
      namePattern: z.string().max(120).default('*'),
      types: z
        .array(
          z.enum([
            'color',
            'fontFamily',
            'fontSize',
            'fontWeight',
            'lineHeight',
            'letterSpacing',
            'radius',
            'spacing',
            'opacity',
            'shadow',
            'breakpoint',
            'container',
            'unknown',
          ]),
        )
        .max(16)
        .optional(),
    },
    async (args) => {
      const data = await bridge.send('get_tokens', args)
      if (args.format === 'json') return data
      const rules = data.tokens.map(({ name, value }) => {
        if (
          typeof name !== 'string' ||
          !/^--[a-zA-Z][\w-]{0,120}$/.test(name) ||
          typeof value !== 'string' ||
          !value ||
          value.length > 500 ||
          /[;{}<>\\]|url\s*\(|@import|\/\*/i.test(value)
        )
          throw Error('Unsupported token declaration')
        return '  ' + name + ': ' + value + ';'
      })
      return {
        ...data,
        [args.format]:
          (args.format === 'css' ? ':root' : '@theme') + ' {\n' + rules.join('\n') + '\n}',
      }
    },
  )
  const targeted = { ...scope, nodeIds: z.array(nodeId).min(1).max(20) }
  for (const method of ['get_jsx', 'export_jsx']) {
    const react = method === 'export_jsx'
    register(
      method,
      'Read a rendered subtree as static JSX or a default React component. Up to 200 marked nodes. get_jsx on a styled text layer may include innerHtml for set_text_content. Check omittedInlineStyleNodes. Public mode links same-file image backgrounds. Other media and instance definitions are omitted.',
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
        return renderedJSX(
          await bridge.send('rendered_subtree', { ...args, linkPublicImages: !!reader }),
          args,
          react,
          !!reader,
        )
      },
    )
  }
  for (const method of ['get_children', 'get_tree_summary', 'find_nodes']) {
    register(
      method,
      'Query rendered DOM node markers on the current page. Results are partial. find_nodes combines textValue and namePattern wildcards with AND filters on computed styles or explicit CSS variable bindings.',
      method === 'find_nodes'
        ? {
            ...scope,
            nodeId: nodeId.optional(),
            name: z.string().max(200).optional(),
            ...searchShape,
            componentId: z.string().max(256).optional(),
          }
        : method === 'get_tree_summary'
          ? { ...targeted, depth: z.number().int().min(0).max(10).default(3) }
          : targeted,
      (args) => {
        if (args.componentId !== undefined)
          throw Error('Component identity is unavailable from rendered nodes')
        return bridge.send(method, args)
      },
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
        : 'Read the paired page or active editable text. get_basic_info reports rendered roots when available. Supply fileId and nodeIds for marked DOM node reads. get_selection reports visible marked selections as read-only or a single-use text editor revision valid for 45 seconds. An unverified selection does not imply no selection.',
      method === 'get_selection' || method === 'get_basic_info'
        ? { fileId: id.optional(), pageId: id.optional() }
        : reader
          ? targeted
          : {
              fileId: id.optional(),
              pageId: id.optional(),
              nodeIds: targeted.nodeIds.optional(),
            },
      async (args) => {
        if (args.nodeIds && !args.fileId) throw Error('Include fileId with nodeIds')
        const doc = bridge.documentId?.()
        const result = await bridge.send(method, args)
        if (method === 'get_node_info' && args.nodeIds && doc) readback?.compare(doc, result)
        if (method === 'get_node_info' && args.nodeIds && doc) styleReadback?.compare(doc, result)
        return result
      },
    )
  }
  if (reader) return reader
  register(
    'update_styles',
    'Format one verified active text layer. Read get_selection first and check canFormatText. Combine properties when canCombineStyles is true. Supports color #RRGGBB, fontWeight 400/700, fontStyle normal/italic, textDecoration none/underline/line-through. Check get_node_info.styleReadback after exiting the editor. Never retry ambiguous writes.',
    {
      fileId: id,
      updates: z
        .array(
          z
            .object({
              nodeIds: z.array(nodeId).length(1),
              styles: z
                .object({
                  color: z
                    .string()
                    .regex(/^#[0-9a-fA-F]{6}$/)
                    .optional(),
                  fontWeight: z
                    .union([
                      z.literal(400),
                      z.literal(700),
                      z.enum(['400', '700', 'normal', 'bold']),
                    ])
                    .optional(),
                  fontStyle: z.enum(['normal', 'italic']).optional(),
                  textDecoration: z.enum(['none', 'underline', 'line-through']).optional(),
                })
                .strict(),
            })
            .strict(),
        )
        .length(1),
    },
    async ({ fileId, updates }) => {
      const {
        nodeIds: [nodeId],
        styles,
      } = updates[0]
      const keys = Object.keys(styles)
      if (!keys.length) throw Error('Specify at least one supported style')
      const normalized = normalizedStyles(styles)
      const doc = bridge.documentId()
      if (!doc || !bridge.status().textFormatting)
        throw Error('Pair Paper Local extension 0.7.0 or newer before formatting')
      if (keys.length > 1 && !bridge.status().combinedFormatting)
        throw Error('Pair Paper Local extension 0.8.0 or newer for combined formatting')
      const result = await bridge.send('update_styles', {
        fileId,
        nodeId,
        useSelection: true,
        ...(keys.length === 1
          ? { property: keys[0], value: normalized[keys[0]] }
          : { styles: normalized }),
      })
      if (
        doc === bridge.documentId() &&
        result.nodeId === nodeId &&
        keys.every((k) => result.textStyles?.[k] === normalized[k]) &&
        typeof result.text === 'string' &&
        result.editorMatches &&
        result.inputSeen &&
        result.renderedNodeVerified
      )
        styleReadback.record(doc, result)
      return result
    },
  )
  register(
    'set_text_content',
    'Replace one text layer after get_selection. Use fileId and one updates entry with nodeId and html. wholeLayerUpdateAvailable accepts plain text and br, preserving supported uniform styles. canReplaceInline accepts b, i, u, s and span with color #RRGGBB, font-weight, font-style or text-decoration, inherited from the layer. Unmarked editors require full selection, revision and expected. Empty editors require allowEmpty. After reopening and pairing, inspect get_node_info for writeReadback and styleReadback.',
    {
      nodeId: nodeId.optional(),
      fileId: z.string().min(1).max(240).optional(),
      updates: z
        .array(z.object({ nodeId, html: z.string().min(1).max(4096) }).strict())
        .length(1)
        .optional(),
      revision: z.string().uuid().optional(),
      expected: z.string().max(16384).optional(),
      allowEmpty: z.boolean().default(false),
      text: z
        .string()
        .max(4096)
        .regex(/^[^\x00-\x09\x0b-\x1f\x7f]+$/)
        .refine((t) => t.split('\n').every((line) => !!line.trim()))
        .optional(),
    },
    async (args) => {
      let { nodeId, text } = args,
        parts
      if (args.updates) {
        if (nodeId !== undefined || text !== undefined)
          throw Error('Choose updates or nodeId and text')
        const entry = args.updates[0]
        const body = inlineText(entry.html)
        parts = body.parts
        nodeId = entry.nodeId
        text = body.text
      }
      const useSelection =
        args.revision === undefined &&
        args.expected === undefined &&
        !!args.fileId &&
        !!args.updates
      if (
        !nodeId ||
        !text ||
        (!useSelection && (!args.revision || (!args.expected && !args.allowEmpty)))
      )
        throw Error(
          'Check the reviewed node and expected text. An empty editor requires allowEmpty.',
        )
      const doc = bridge.documentId()
      if (parts && (!useSelection || !bridge.status().combinedFormatting))
        throw Error('Inline formatting requires a verified selection and extension 0.8.0 or newer')
      const result = await bridge.send('set_text_content', {
        parts,
        useSelection,
        nodeId,
        text,
        fileId: args.fileId,
        expected: args.expected,
        revision: args.revision,
        allowEmpty: args.allowEmpty,
      })
      if (
        doc &&
        doc === bridge.documentId() &&
        result.nodeId === nodeId &&
        result.text === text &&
        result.inputSeen &&
        result.editorMatches &&
        result.renderedNodeVerified
      ) {
        readback.record(doc, { ...result, textStyles: undefined })
        if ((result.preservedStyles || result.inlineStyles) && result.textStyles)
          styleReadback.record(doc, result)
      }
      return result
    },
  )
  return bridge
}
