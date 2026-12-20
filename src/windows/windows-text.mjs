import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { parseFragment } from 'parse5'

const dll = fileURLToPath(
  new URL(
    '../../native/windows-text/bin/Release/net8.0-windows/PaperLocal.Text.dll',
    import.meta.url,
  ),
)
const source = 'Paper Desktop Windows text selection'
const ref = z.string().regex(/^wt1\.[a-f0-9-]{36}$/)
const file = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
const word = z.string().regex(/^[\w-]{1,128}$/)
const body = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (v) => v.trim().length > 0 && v.isWellFormed() && !/[\p{Cc}\u2028\u2029]/u.test(v),
    'Select one line of plain text',
  )
const selection = z
  .object({
    window: z.number().int().positive().safe(),
    process: z.number().int().positive(),
    document: z.string().min(1).max(512),
    editor: z.string().min(1).max(512),
    fileId: file,
    pageId: word,
    anchor: word,
    text: body,
    fullSelection: z.boolean(),
  })
  .strict()
const change = z
  .object({
    fileId: file,
    pageId: word.optional(),
    prepareOnly: z.literal(true).optional(),
    updates: z
      .array(z.object({ nodeId: ref, html: z.string().min(1).max(4096) }).strict())
      .length(1),
  })
  .strict()
function decode(html) {
  const errors = []
  const content = parseFragment(html, { onParseError: (e) => errors.push(e) }).childNodes
  if (errors.length || content.length !== 1 || content[0].nodeName !== '#text')
    throw Error('Use one unformatted line, with HTML entities for literal markup')
  return body.parse(content[0].value)
}

export function windowsAdapter() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('The text adapter requires x64 Windows')
  const runtime = join(process.env.ProgramFiles, 'dotnet', 'dotnet.exe')
  if (!existsSync(runtime) || !existsSync(dll))
    throw Error('Install the .NET 8 Windows Desktop runtime and run npm run build:windows-text')
  // No shell, no arbitrary program/command parameters, no data in process arguments.
  return windowsText(
    (request) =>
      new Promise((resolve, reject) => {
        const fail = () =>
          reject(
            Error(
              request.op === 'inspect'
                ? 'Cannot inspect Paper'
                : 'Input outcome unknown. Recheck the actual text before retrying.',
            ),
          )
        const proc = execFile(
          runtime,
          [dll],
          {
            windowsHide: true,
            timeout: 12000,
            maxBuffer: 32768,
            encoding: 'utf8',
            env: {
              SystemRoot: process.env.SystemRoot,
              ProgramFiles: process.env.ProgramFiles,
              LOCALAPPDATA: process.env.LOCALAPPDATA,
              DOTNET_CLI_TELEMETRY_OPTOUT: '1',
            },
          },
          (err, out) => {
            if (err) return fail()
            try {
              resolve(JSON.parse(out))
            } catch {
              fail()
            }
          },
        )
        proc.stdin.on('error', fail)
        proc.stdin.end(JSON.stringify(request) + '\n', 'utf8')
      }),
  )
}
const owned = (s) => typeof s === 'string' && s.startsWith('wt1.')
const response = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] })
export function windowsText(send, now = Date.now) {
  let active,
    timer,
    busy = false
  function forget() {
    clearTimeout(timer)
    timer = active = undefined
  }
  function current() {
    if (active && active.expiresAt <= now()) forget()
    return active
  }
  const tool = {
    name: 'get_selection',
    description:
      'Inspect one foreground Paper Desktop plain text editor with the entire single line selected. Returns a single-use 45-second nodeId. No clipboard. Text is not proof of persistence.',
    inputSchema: {
      type: 'object',
      properties: { fileId: { type: 'string' }, pageId: { type: 'string' } },
      additionalProperties: false,
    },
  }
  function describe(t) {
    if (!['get_node_info', 'get_jsx', 'set_text_content'].includes(t.name)) return t
    return {
      ...t,
      inputSchema: {
        ...t.inputSchema,
        properties: {
          ...t.inputSchema.properties,
          pageId: { type: 'string', description: 'Page from the current selection or inspection.' },
        },
      },
      description:
        t.description +
        ' With a wt1. selection from get_selection, use its fileId and one node. Text replacement accepts one plain Unicode line. Re-open to verify persistence.',
    }
  }
  function matches(name, a) {
    return (
      name === 'get_selection' ||
      owned(a.nodeId) ||
      (Array.isArray(a.nodeIds) && a.nodeIds.some(owned)) ||
      (Array.isArray(a.updates) && a.updates.some((r) => owned(r?.nodeId)))
    )
  }
  async function inspect() {
    const r = await send({ op: 'inspect' })
    if (r?.status !== 'selected' || !r.selection?.fullSelection)
      throw Error(
        'Select the entire plain text in the foreground Paper editor. Unable to verify selection.',
      )
    return selection.parse(r.selection)
  }
  async function call(name, args) {
    if (busy) throw Error('Another Windows text operation is running')
    busy = true
    try {
      if (name === 'get_selection') {
        forget()
        const scope = z
          .object({ fileId: file.optional(), pageId: word.optional() })
          .strict()
          .parse(args)
        const s = await inspect()
        if (
          (scope.fileId && scope.fileId !== s.fileId) ||
          (scope.pageId && scope.pageId !== s.pageId)
        )
          throw Error('Wrong file or page')
        const nodeId = 'wt1.' + randomUUID(),
          expiresAt = now() + 45000
        active = { nodeId, expiresAt, s }
        timer = setTimeout(forget, 45000)
        timer.unref()
        return response({
          source,
          fileId: s.fileId,
          pageId: s.pageId,
          nodeId,
          expiresAt,
          complete: false,
          nodes: [{ id: nodeId, componentType: 'Text', textContent: s.text }],
        })
      }
      const previous = current()
      if (!previous) throw Error('Get a fresh Windows selection first')
      const { s, nodeId } = previous
      const info = { source, fileId: s.fileId, pageId: s.pageId, nodeId, complete: false }
      if (args.fileId !== s.fileId || (args.pageId !== undefined && args.pageId !== s.pageId))
        throw Error('Wrong file or page')
      if (name === 'get_node_info' || name === 'get_jsx') {
        z.object({
          fileId: file,
          pageId: word.optional(),
          ...(name === 'get_node_info'
            ? { nodeIds: z.tuple([z.literal(nodeId)]) }
            : { nodeId: z.literal(nodeId), styles: z.literal('inline').optional() }),
        })
          .strict()
          .parse(args)
        const fresh = await inspect()
        if (!current() || !isDeepStrictEqual(s, fresh)) throw Error('Selection changed')
        return response(
          name === 'get_node_info'
            ? { ...info, nodes: [{ id: nodeId, componentType: 'Text', textContent: s.text }] }
            : { ...info, partial: true, jsx: '<span>{' + JSON.stringify(s.text) + '}</span>' },
        )
      }
      if (name !== 'set_text_content') throw Error('Unsupported Windows text operation')
      const {
        updates: [update],
        prepareOnly,
      } = change.parse(args)
      if (update.nodeId !== nodeId) throw Error('Wrong selection')
      const text = decode(update.html)
      if (prepareOnly)
        return response({ ...info, prepared: true, applied: false, before: s.text, after: text })
      forget()
      const r = await send({ op: 'replace', expected: s, text, expiresAt: previous.expiresAt })
      if (r?.status === 'expired')
        throw Error('Selection expired before input. Get a fresh selection.')
      const changed = r?.status === 'matched' && r.inputSent === true
      const unchanged = r?.status === 'unchanged' && r.inputSent === false && s.text === text
      const actual = selection.safeParse(r?.selection)
      if (
        (!changed && !unchanged) ||
        !r.editorMatches ||
        !actual.success ||
        !isDeepStrictEqual(actual.data, { ...s, text, fullSelection: actual.data.fullSelection })
      ) {
        throw Error(
          'Replacement unverified. Inspect the canvas before any retry. This reference was consumed.',
        )
      }
      return response({
        ...info,
        applied: changed,
        unchanged,
        editorMatches: true,
        textContent: text,
        persisted: false,
        requiresReopen: true,
      })
    } catch (error) {
      forget()
      throw error
    } finally {
      busy = false
    }
  }
  // Internal bridge only. Never accept a caller-supplied HWND in the MCP schema.
  async function replaceSelected({ windowId, fileId, pageId, anchor, before, text }) {
    if (busy || current())
      throw Error('Use a dedicated Windows text adapter for this desktop session')
    body.parse(text)
    const result = await call('get_selection', { fileId, pageId })
    const { nodeId } = JSON.parse(result.content[0].text)
    const ticket = current()
    if (
      !ticket ||
      ticket.nodeId !== nodeId ||
      ticket.s.window !== windowId ||
      ticket.s.anchor !== anchor ||
      ticket.s.text !== before
    ) {
      if (ticket?.nodeId === nodeId) forget()
      throw Error('Windows editor does not match the reviewed layer and selection')
    }
    const html = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const written = await call('set_text_content', { fileId, pageId, updates: [{ nodeId, html }] })
    return JSON.parse(written.content[0].text)
  }
  return {
    replaceSelected,
    // This check stays inside the host. Never accept UIA identifiers via MCP.
    matchesInspector(nodeId, view) {
      const t = current()
      if (!t || t.nodeId !== nodeId || !view) return false
      const { s } = t
      if (
        s.window !== view.window ||
        s.process !== view.process ||
        s.document !== view.document ||
        s.fileId !== view.file ||
        s.pageId !== view.page ||
        s.anchor !== view.anchor
      )
        return false
      const i = view.rows.findIndex((r) => r.role === 'Group' && r.key === s.editor)
      return (
        i >= 0 &&
        view.rows[i + 1]?.role === 'Text' &&
        view.rows[i + 1].name === s.text &&
        view.rows[i + 2]?.role === 'Button' &&
        view.rows.slice(0, i).every((r) => r.role === 'Text')
      )
    },
    tool,
    describe,
    matches,
    call,
    status: () => ({ enabled: true, selectionActive: !!current(), busy }),
  }
}
