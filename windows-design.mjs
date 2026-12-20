import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { styles, stylePlan, applyStyles } from './windows-design-styles.mjs'
import {
  inspectorExtras,
  computed,
  windowsSearch,
  findSchema,
  rowIds,
} from './windows-design-search.mjs'

const names = { width: 'Width', height: 'Height', opacity: 'Opacity' }
const fileId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
const pageId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const nodeIds = z.array(z.string().regex(/^wd1\.[0-9a-f-]{36}$/)).length(1)
const packet = z.object({
  status: z.literal('observed'),
  stamp: z.string().regex(/^[A-F0-9]{64}$/),
  view: z.object({
    session: z.string().regex(/^[A-F0-9]{64}$/),
    file: fileId,
    page: pageId,
    anchor: pageId.nullable(),
    title: z.string(),
    focus: z.string().min(1),
    rows: z
      .array(
        z.object({
          role: z.string(),
          name: z.string(),
          key: z.string().min(1),
          value: z.string().nullable(),
          writable: z.boolean(),
          selected: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(8192),
  }),
})
function check(ok, msg) {
  if (!ok) throw Error(msg)
}
function surface(result) {
  const { stamp, view } = packet.parse(result)
  const { rows, file, page, anchor, title, session } = view
  const props = {},
    fields = {}
  for (const [key, label] of Object.entries(names)) {
    const found = rows.filter((r) => r.role === 'ComboBox' && r.name === label)
    if (found.length !== 1 || !found[0].value) continue
    props[key] = found[0].value
    fields[key] = found[0]
  }
  const begin = rows.findIndex((r) => r.role === 'Text' && r.name === 'Pages')
  const end = rows.findIndex(
    (r, i) => i > begin && r.role === 'Button' && /^What.s new$/.test(r.name),
  )
  const section = begin >= 0 && end > begin ? rows.slice(begin + 1, end) : []
  const groups = section.flatMap((r, i) => (r.role === 'Group' ? [i] : []))
  const labels = (list) => list.filter((r) => r.role === 'Text').map((r) => r.name)
  const pages = groups.length >= 2 ? labels(section.slice(groups[0] + 1, groups[1])) : []
  const layerRows =
    groups.length >= 2
      ? section.slice(groups[1] + 1).filter((r) => r.role === 'Text' && r.name !== 'Aa')
      : []
  const layers = layerRows.map((r) => r.name)
  const selected = layerRows.filter((r) => r.selected)
  if (end >= 0) Object.assign(props, inspectorExtras(rows.slice(end + 1), fields))
  const eligible = !!(
    anchor &&
    fields.width &&
    fields.height &&
    pages.length &&
    layers.length &&
    selected.length <= 1 &&
    !rows.some(
      (r) =>
        ['Menu', 'MenuItem', 'Window'].includes(r.role) ||
        (r.key === view.focus && ['Edit', 'ComboBox'].includes(r.role)),
    ) &&
    !Object.values(props).some((v) => v === '－' || v === 'Mixed')
  )
  return {
    stamp,
    fields,
    eligible,
    rows,
    focus: view.focus,
    sidebar: groups.length >= 2,
    selectedName: selected.length === 1 ? selected[0].name : undefined,
    identity: JSON.stringify([
      session,
      file,
      page,
      anchor,
      fields.width?.key,
      fields.height?.key,
      selected.map((r) => r.key),
    ]),
    data: {
      fileId: file,
      pageId: page,
      title,
      pages,
      visibleLayerNames: layers,
      props,
      scope:
        'Visible foreground inspector only. Hidden layers and selection identity are not guaranteed.',
    },
  }
}
export function designServer(send, { writable = false, now = Date.now, textAdapter } = {}) {
  const server = new McpServer({ name: 'paper-windows-design', version: '0.1.0' })
  let ticket,
    textTicket,
    busy = false
  const textId = z.string().regex(/^wt1\.[0-9a-f-]{36}$/)
  async function textCall(name, a, id) {
    if (name !== 'get_selection')
      check(id && textTicket === id, 'Call get_selection with textEditor first')
    if (name === 'set_text_content' && !a.prepareOnly) textTicket = undefined
    const data = JSON.parse((await textAdapter.call(name, a)).content[0].text)
    if (name === 'get_selection') {
      textTicket = data.nodeId
      return { ...data, nodeIds: [data.nodeId] }
    }
    return data
  }
  function tool(name, description, inputSchema, fn) {
    server.registerTool(name, { description, inputSchema }, async (args) => {
      check(!busy, 'Wait for the pending inspection')
      busy = true
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await fn(args)) }] }
      } finally {
        busy = false
      }
    })
  }
  const inspect = async () => surface(await send({ op: 'inspect' }))
  const current = async (a) => {
    const ref = ticket
    check(
      ref && ref.id === a.nodeIds[0] && ref.file === a.fileId && ref.deadline > now(),
      'Call get_selection again',
    )
    const s = await inspect()
    if (
      !s.eligible ||
      s.stamp !== ref.stamp ||
      s.identity !== ref.identity ||
      now() >= ref.deadline
    ) {
      ticket = undefined
      throw Error('Window, selection or inspector changed. Read get_selection again.')
    }
    return { s, ref }
  }
  function issue(s) {
    return {
      id: 'wd1.' + randomUUID(),
      identity: s.identity,
      stamp: s.stamp,
      file: s.data.fileId,
      deadline: now() + 45000,
    }
  }
  const search = windowsSearch({
    now,
    inspect,
    async selection(a) {
      if (a.nodeId) return current({ fileId: a.fileId, nodeIds: [a.nodeId] })
      const s = await inspect()
      check(
        s.eligible && s.data.fileId === a.fileId && (!a.pageId || s.data.pageId === a.pageId),
        'Select a layer in the requested file and page',
      )
      if (
        !ticket ||
        ticket.deadline <= now() ||
        ticket.identity !== s.identity ||
        ticket.stamp !== s.stamp
      ) {
        textTicket = undefined
        ticket = issue(s)
      }
      return { s, ref: ticket }
    },
    async textInfo(a) {
      const id = a.nodeId ?? textTicket
      check(
        textAdapter && textTicket && id === textTicket,
        'Use get_selection with textEditor:true on a fully selected line first',
      )
      return textCall('get_node_info', { fileId: a.fileId, nodeIds: [id] }, id)
    },
  })
  for (const name of ['get_selection', 'get_basic_info']) {
    tool(
      name,
      'Read visible pages, layers and inspector in the foreground Paper file. get_selection issues one short-lived local reference when the selection is eligible.' +
        (textAdapter && name === 'get_selection'
          ? ' Pass textEditor:true for one fully selected line of text.'
          : ''),
      {
        fileId: fileId.optional(),
        pageId: pageId.optional(),
        ...(textAdapter && name === 'get_selection' && { textEditor: z.boolean().optional() }),
      },
      async (a) => {
        ticket = undefined
        textTicket = undefined
        search.clear()
        if (a.textEditor) {
          const { textEditor, ...scope } = a
          return textCall(name, scope)
        }
        const s = await inspect()
        check(
          (!a.fileId || a.fileId === s.data.fileId) && (!a.pageId || a.pageId === s.data.pageId),
          'Foreground file or page mismatch',
        )
        if (name === 'get_selection' && s.eligible) {
          ticket = issue(s)
        }
        return {
          ...s.data,
          nodeIds: ticket ? [ticket.id] : [],
          writable,
          expiresAt: ticket?.deadline,
        }
      },
    )
  }
  for (const name of ['get_node_info', 'get_computed_styles']) {
    tool(
      name,
      'Recheck one foreground selection and visible inspector fields.' +
        (name === 'get_node_info'
          ? ' Pass up to 100 wr1 references for read-only visible row names.'
          : ''),
      {
        fileId,
        nodeIds:
          name === 'get_node_info'
            ? z.union([nodeIds, rowIds, ...(textAdapter ? [z.array(textId).length(1)] : [])])
            : nodeIds,
      },
      async (a) => {
        if (a.nodeIds[0].startsWith('wt1.')) return textCall(name, a, a.nodeIds[0])
        if (a.nodeIds[0].startsWith('wr1.')) return search.rows(a)
        const { s } = await current(a)
        return {
          fileId: a.fileId,
          pageId: s.data.pageId,
          nodes: [
            {
              nodeId: a.nodeIds[0],
              ...(name === 'get_node_info'
                ? { props: s.data.props }
                : { styles: computed(s.data.props) }),
            },
          ],
        }
      },
    )
  }
  tool(
    'find_nodes',
    'Search visible layer names with namePattern, selected inspector styles with filters, or a previously selected text editor line with textValue. Supports * wildcards. Only the current page is observed. wr1 references are read-only. Never infer absence from an incomplete result.',
    findSchema(fileId, pageId),
    search.find,
  )
  if (textAdapter) {
    tool(
      'get_jsx',
      'Read the selected plain line as partial JSX.',
      { fileId, nodeId: textId, styles: z.literal('inline').optional() },
      (a) => textCall('get_jsx', a, a.nodeId),
    )
    tool(
      'set_text_content',
      'Replace one fully selected plain Unicode line. Review with prepareOnly and reopen to verify persistence.',
      {
        fileId,
        updates: z
          .array(z.object({ nodeId: textId, html: z.string().max(4096) }).strict())
          .length(1),
        prepareOnly: z.literal(true).optional(),
      },
      (a) => textCall('set_text_content', a, a.updates[0].nodeId),
    )
  }
  if (writable)
    tool(
      'update_styles',
      'Update one selected layer with dimensions, opacity, solid paint, typography, radius or Flex spacing. Preview with prepareOnly. Partial changes can remain. After a verified write use selection.nodeIds for the next read or edit when returned.',
      {
        fileId,
        updates: z.array(z.object({ nodeIds, styles }).strict()).length(1),
        prepareOnly: z.boolean().optional(),
      },
      async (a) => {
        const [update] = a.updates
        const { s, ref } = await current({ ...a, nodeIds: update.nodeIds })
        const plan = stylePlan(s, ref, update.styles)
        const done = plan.changes.every((c) => c.unchanged)
        if (a.prepareOnly || done) return { ...plan, inputSent: false, verified: done }
        ticket = undefined
        search.clear()
        return applyStyles({
          s,
          ref,
          plan,
          send,
          inspect,
          now,
          refreshed(after) {
            ticket = issue(after)
            return {
              fileId: ticket.file,
              pageId: after.data.pageId,
              nodeIds: [ticket.id],
              expiresAt: ticket.deadline,
              styles: computed(after.data.props),
            }
          },
        })
      },
    )
  return server
}
