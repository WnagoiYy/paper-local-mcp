import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { canvasTree, canvasIds, canvasId } from './canvas-tree.mjs'
import { captureOptions, nodeScreenshot } from './node-screenshot.mjs'
import { familyNames, localFontInfo } from '../design/local-fonts.mjs'
import { observedJSX } from '../export/observed-markup.mjs'
import { exportNodeModule } from '../export/node-module.mjs'
import { reads as historyReads, rebuild } from '../desktop/desktop-snapshots.mjs'
import { nodeId as desktopId } from '../design/node-id.mjs'
import { styles, stylePlan, applyStyles } from './windows-design-styles.mjs'
import {
  inspectorExtras,
  instanceHeader,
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
    window: z.number().int().positive().safe().optional(),
    process: z.number().int().positive().optional(),
    document: z.string().min(1).optional(),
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
          toggled: z.boolean().nullish(),
          treeParent: z.string().min(1).nullish(),
          treeRoot: z.string().min(1).nullish(),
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
  const layerSection = groups.length >= 2 ? section.slice(groups[1] + 1) : []
  const treeRows = layerSection.filter((r) => r.role === 'TreeItem')
  const treeRoots = layerSection.filter((r) => r.role === 'Tree')
  const structured =
    treeRows.length > 0 &&
    treeRoots.length === 1 &&
    treeRows.every((r) => r.treeRoot === treeRoots[0].key && !!r.name) &&
    new Set(treeRows.map((r) => r.key)).size === treeRows.length
  const layerRows = structured
    ? treeRows
    : layerSection.filter((r) => r.role === 'Text' && r.name !== 'Aa')
  const layers = layerRows.map((r) => r.name)
  const positions = new Map(layerSection.map((r, i) => [r, i]))
  const layout = {
    file,
    page,
    layers: layerRows.map((r) => ({
      name: r.name,
      type: layerSection[positions.get(r) - 1]?.name === 'Aa' ? 'text' : 'unknown',
    })),
  }
  const selected = layerRows.filter((r) => r.selected)
  if (end >= 0) Object.assign(props, inspectorExtras(rows.slice(end + 1), fields))
  const eligible = !!(
    anchor &&
    fields.width &&
    fields.height &&
    pages.length &&
    layers.length &&
    selected.length <= 1 &&
    (!treeRows.length || structured) &&
    !rows.some(
      (r) =>
        ['Menu', 'MenuItem', 'Window'].includes(r.role) ||
        (r.key === view.focus && ['Edit', 'ComboBox'].includes(r.role)),
    ) &&
    !Object.values(props).some((v) => v === '－' || v === 'Mixed')
  )
  const instance = eligible && end >= 0 ? instanceHeader(rows.slice(end + 1)) : undefined
  const selectedName =
    selected.length === 1
      ? selected[0].name
      : instance && layers.filter((name) => name === instance).length === 1
        ? instance
        : undefined
  const selectionInfo = {
    ...(selectedName && { name: selectedName }),
    ...(instance && { instanceLabel: instance, isInstance: true }),
  }
  return {
    stamp,
    view,
    layout,
    fields,
    eligible,
    rows,
    focus: view.focus,
    sidebar: groups.length >= 2,
    layerRows,
    structured,
    selectedName,
    selectionInfo,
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
export function designServer(
  send,
  { writable = false, now = Date.now, textAdapter, textWritable = false, background = false } = {},
) {
  check(!background || (!writable && !textAdapter && !textWritable), 'Background mode is read-only')
  const server = new McpServer({ name: 'paper-windows-design', version: '0.1.0' })
  let ticket,
    requestedFile,
    textTicket,
    imported,
    busy = false
  const textId = z.string().regex(/^wt1\.[0-9a-f-]{36}$/)
  async function textCall(name, a, id) {
    if (name !== 'get_selection')
      check(id && textTicket === id, 'Call get_selection with textEditor first')
    if (name === 'set_text_content' && !a.prepareOnly) textTicket = undefined
    const data = JSON.parse((await textAdapter.call(name, a)).content[0].text)
    if (name === 'get_selection') {
      textTicket = data.nodeId
      return { ...data, nodeIds: [data.nodeId], writable: textWritable }
    }
    return data
  }
  function tool(name, description, inputSchema, fn) {
    const historical = historyReads.get(name)
    if (historical) {
      description +=
        ' For historical desktop_import reads pass inspectionId and the original ui1 references. Foreground row layout must still match.'
      const combined = { ...inputSchema }
      for (const [key, type] of Object.entries(historical.shape)) {
        if (key === 'nodeIds' || key === 'nodeId') combined[key] = z.union([inputSchema[key], type])
        else if (!(key in combined)) combined[key] = type
      }
      inputSchema = combined
    }
    server.registerTool(name, { description, inputSchema }, async (args) => {
      check(!busy, 'Wait for the pending inspection')
      busy = true
      requestedFile = background ? args.fileId : undefined
      try {
        if (args.inspectionId !== undefined && historical) {
          const request = historical.parse(args)
          check(
            imported &&
              imported.summary.inspectionId === request.inspectionId &&
              imported.summary.fileId === request.fileId &&
              (!request.pageId || request.pageId === imported.summary.pageId),
            'No matching inspection',
          )
          await verifyLayout(imported)
          const result =
            name === 'get_basic_info' ? imported.summary : imported.history.query(name, request)
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ...result,
                  source: imported.summary.source,
                  historical: true,
                  complete: false,
                  visibleLayoutMatched: true,
                }),
              },
            ],
          }
        }
        check(
          ![args.nodeId, ...(args.nodeIds ?? [])].some((id) => id?.startsWith('ui1.')),
          'Include inspectionId to read imported rows',
        )
        const result = await fn(args)
        if (name === 'get_screenshot') return result
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      } finally {
        requestedFile = undefined
        busy = false
      }
    })
  }
  if (background)
    tool(
      'list_resources',
      'List mounted Paper design tabs in the visible desktop window. No archived files, folders or cloud listing.',
      {
        limit: z.number().int().min(1).max(100).default(50),
        includeArchived: z.literal(false).optional(),
        parentId: z.never().optional(),
      },
      async ({ limit }) => {
        const { files } = z
          .object({
            status: z.literal('listed'),
            files: z.array(z.object({ fileId, pageId, title: z.string() })),
          })
          .parse(await send({ op: 'listVisible' }))
        return {
          files: files.slice(0, limit),
          truncated: files.length > limit,
          complete: false,
          scope: 'Mounted desktop design tabs only',
        }
      },
    )
  const canvas = canvasTree(now)
  const inspect = async () => {
    const packet = await send({ op: 'inspect', ...(requestedFile && { fileId: requestedFile }) })
    const result = surface(packet)
    result.canvasStamp = packet.canvasStamp
    if (background) result.previewTargets = packet.previewTargets ?? {}
    if (background || writable) {
      result.canvas = packet.canvas
      result.cameraBounds = packet.cameraBounds
      result.windowDpi = packet.windowDpi
    }
    check(!requestedFile || result.data.fileId === requestedFile, 'Visible file mismatch')
    return result
  }
  async function verifyLayout(snapshot) {
    const { layout, sidebar } = await inspect()
    const { summary, samples } = snapshot
    const [, anchor, pos] = summary.rootNodeId.split('.')
    check(
      sidebar &&
        summary.fileId === layout.file &&
        summary.pageId === layout.page &&
        desktopId(layout, Number(pos), anchor) === summary.rootNodeId &&
        samples.every((sample, i) => layout.layers[Number(pos) + i]?.name === sample.row.name),
      'Visible file, page or layer layout differs from the inspection. Reopen the same branch.',
    )
  }
  async function textObservation(file, id) {
    check(
      textAdapter && id && id === textTicket,
      'Use get_selection with textEditor:true on a fully selected line first',
    )
    const args = { fileId: file, nodeIds: [id] }
    const first = await textCall('get_node_info', args, id)
    const s = await inspect().catch(() => undefined)
    if (!s?.eligible || !s.data.props.fontSize || !textAdapter.matchesInspector?.(id, s.view))
      return first
    const data = await textCall('get_node_info', args, id)
    check(textAdapter.matchesInspector(id, s.view), 'Editor changed during observation')
    return { ...data, props: s.data.props, styles: computed(s.data.props), name: s.selectedName }
  }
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
    if (ref.canvasCandidate) recheckCandidate(s, ref)
    return { s, ref }
  }
  function recheckCandidate(s, ref) {
    check(ref.canvasCandidate, 'No matching canvas root. Read get_selection again.')
    const candidate = canvas.selection(s)
    check(
      candidate?.nodeId === ref.canvasCandidate.nodeId,
      'Canvas changed. Read get_selection again.',
    )
    return candidate
  }
  function issue(s) {
    return {
      id: 'wd1.' + randomUUID(),
      identity: s.identity,
      stamp: s.stamp,
      file: s.data.fileId,
      ...(background && { canvasCandidate: canvas.selection(s, true) }),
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
      if (ticket.canvasCandidate) recheckCandidate(s, ticket)
      return { s, ref: ticket }
    },
    async textInfo(a) {
      const id = a.nodeId ?? textTicket
      check(
        textAdapter && textTicket && id === textTicket,
        'Use get_selection with textEditor:true on a fully selected line first',
      )
      return textObservation(a.fileId, id)
    },
  })
  if (background)
    tool(
      'get_font_family_info',
      'Compare observed desktop text fragments and weights with locally installed font metadata. The desktop can use fonts missing from the OS.',
      { fileId, pageId: pageId.optional(), familyNames },
      async (a) => {
        const { scope: localScope, ...fonts } = await localFontInfo(a.familyNames)
        return { ...canvas.read(await inspect(), a, 'get_font_family_info'), ...fonts, localScope }
      },
    )
  for (const name of ['get_selection', 'get_basic_info']) {
    tool(
      name,
      (background
        ? 'Read the active design tab or pass fileId from list_resources. Use canvasRoots for nested accessibility data and visibleLayers for sidebar labels. Read-only.' +
          (name === 'get_selection'
            ? ' Pass previewStyles to validate inspector fields without sending input. This cannot confirm acceptance or persistence.'
            : '')
        : 'Read visible pages, layers and inspector in the foreground Paper file. get_selection issues one short-lived local reference when the selection is eligible.') +
        (textAdapter && name === 'get_selection'
          ? ' Pass textEditor:true for one fully selected line of text.'
          : ''),
      {
        fileId: fileId.optional(),
        pageId: pageId.optional(),
        ...(name === 'get_selection' && {
          ...(background && { previewStyles: styles.optional() }),
          textEditor: (textAdapter ? z.boolean() : z.literal(false)).optional(),
        }),
      },
      async (a) => {
        ticket = undefined
        textTicket = undefined
        if (!background) search.clear()
        if (a.textEditor) {
          const { textEditor, ...scope } = a
          return textCall(name, scope)
        }
        const s = await inspect()
        check(
          (!a.fileId || a.fileId === s.data.fileId) && (!a.pageId || a.pageId === s.data.pageId),
          background ? 'Visible file or page mismatch' : 'Foreground file or page mismatch',
        )
        if (name === 'get_selection' && s.eligible) {
          ticket = issue(s)
        }
        let stylePreview
        if (background && a.previewStyles) {
          check(ticket, 'An eligible selection is required for style preview')
          stylePreview = {
            ...stylePlan(s, ticket, a.previewStyles, s.previewTargets),
            inputSent: false,
            verified: false,
          }
        }
        const catalog = search.catalog(s)
        return {
          ...s.data,
          stylePreview,
          ...(background && {
            ...canvas.info(s),
            scope:
              'Read-only visible Paper tab. Layer rows may be incomplete. No keyboard focus required.',
            background: true,
          }),
          visibleLayers: catalog.items.slice(0, 100),
          visibleLayersTruncated: catalog.items.length > 100,
          hierarchySource: s.structured ? 'UIA TreeItem' : 'unknown',
          rowReferencesExpireAt: catalog.until,
          nodeIds: ticket ? [ticket.id] : [],
          ...(ticket && {
            canvasCandidate: ticket.canvasCandidate,
            nodes: [{ id: ticket.id, nodeId: ticket.id, ...s.selectionInfo, props: s.data.props }],
          }),
          writable,
          expiresAt: ticket?.deadline,
        }
      },
    )
  }
  for (const name of ['get_node_info', 'get_computed_styles']) {
    tool(
      name,
      (background
        ? 'Read wc1 canvas screen bounds and available text typography. Screen pixels are not canvas dimensions.'
        : 'Recheck one foreground selection and visible inspector fields.') +
        (name === 'get_node_info'
          ? ' Pass up to 100 wr1 references for read-only visible row names.'
          : ''),
      {
        fileId,
        nodeIds:
          name === 'get_node_info'
            ? z.union([
                nodeIds,
                rowIds,
                ...(background ? [canvasIds] : []),
                ...(textAdapter ? [z.array(textId).length(1)] : []),
              ])
            : background
              ? z.union([nodeIds, canvasIds])
              : textAdapter
                ? z.union([nodeIds, z.array(textId).length(1)])
                : nodeIds,
      },
      async (a) => {
        if (background && a.nodeIds[0].startsWith('wc1.'))
          return canvas.read(await inspect(), a, name)
        if (a.nodeIds[0].startsWith('wt1.')) {
          const data = await textObservation(a.fileId, a.nodeIds[0])
          if (name === 'get_node_info') return data
          check(data.styles, 'Text and inspector identity could not be confirmed')
          return {
            fileId: a.fileId,
            pageId: data.pageId,
            nodes: [{ nodeId: data.nodeId, styles: data.styles }],
          }
        }
        if (a.nodeIds[0].startsWith('wr1.')) return search.rows(a)
        const { s } = await current(a)
        return {
          fileId: a.fileId,
          pageId: s.data.pageId,
          nodes: [
            {
              nodeId: a.nodeIds[0],
              ...(name === 'get_node_info'
                ? { ...s.selectionInfo, props: s.data.props }
                : { styles: computed(s.data.props) }),
            },
          ],
        }
      },
    )
  }
  tool(
    'find_nodes',
    background
      ? 'Search canvas text fragments with textValue and optional typography filters. Supply a wc1 subtree or wd1 selection nodeId to restrict text search to one branch. A wd1 selection requires a current geometry candidate. Use namePattern for sidebar labels. Results are partial and read-only.'
      : 'Search visible layer names with namePattern, selected inspector styles with filters, or a previously selected text editor line with textValue. Supports * wildcards. Only the current page is observed. wr1 references are read-only. Never infer absence from an incomplete result.',
    {
      ...findSchema(fileId, pageId),
      ...(background && {
        nodeId: z.union([findSchema(fileId, pageId).nodeId, canvasId]).optional(),
      }),
    },
    async (request) => {
      // A node reference already fixes the file and page. Only page-wide searches use pageId.
      const a = request.nodeId ? { ...request, pageId: undefined } : request
      if (background && a.nodeId?.startsWith('wd1.') && a.textValue !== undefined) {
        const { s, ref } = await current({ fileId: a.fileId, nodeIds: [a.nodeId] })
        check(ref.canvasCandidate, 'No matching canvas root. Read get_selection again.')
        const candidate = ref.canvasCandidate
        return {
          ...canvas.read(s, { ...a, nodeId: candidate.nodeId }, 'find_nodes'),
          selectionId: ref.id,
          canvasCandidate: candidate,
        }
      }
      return background &&
        (a.nodeId?.startsWith('wc1.') ||
          (!a.nodeId &&
            (a.textValue !== undefined || (a.filters?.length && a.namePattern === undefined))))
        ? canvas.read(await inspect(), a, 'find_nodes')
        : search.find(a)
    },
  )
  for (const method of ['get_children', 'get_tree_summary']) {
    const summary = method === 'get_tree_summary'
    tool(
      method,
      (summary ? 'Summarize visible layer trees' : 'Read visible direct children') +
        ' from explicit UI Automation tree items or wc1 canvasRoots in background mode. A wd1 selection may return a read-only geometry candidate, not a verified binding.',
      {
        fileId,
        nodeIds: z.union([
          rowIds.max(summary ? 20 : 50),
          nodeIds,
          ...(background ? [canvasIds.max(summary ? 20 : 50)] : []),
        ]),
        ...(summary && { depth: z.number().int().min(0).max(10).optional() }),
      },
      async (a) => {
        if (background && a.nodeIds[0].startsWith('wc1.'))
          return canvas.read(await inspect(), a, method)
        if (a.nodeIds[0].startsWith('wd1.')) {
          const { s, ref } = await current(a)
          const pos = s.layerRows.findIndex((r) => r.selected)
          if (background && ref.canvasCandidate && !(s.structured && pos >= 0)) {
            const candidate = ref.canvasCandidate
            return {
              ...canvas.read(s, { ...a, nodeIds: [candidate.nodeId] }, method),
              selectionId: ref.id,
              canvasCandidate: candidate,
            }
          }
          check(
            s.structured && pos >= 0,
            'Selected tree item unavailable. Inspect visibleLayers first.',
          )
          return search.tree(a, summary, s, pos)
        }
        return search.tree(a, summary)
      },
    )
  }
  const designId = nodeIds.element
  if (background)
    tool(
      'get_screenshot',
      'Capture a visible wc1 node or estimated wd1 selection in the active, non-minimized Paper window. Window pixels may include overlays. Region is node-relative at scale 1. Scale 0.5–2 resamples existing pixels.',
      { fileId, nodeId: z.union([designId, canvasId]), ...captureOptions },
      async (a) => {
        const selected = a.nodeId.startsWith('wd1.')
          ? await current({ fileId: a.fileId, nodeIds: [a.nodeId] })
          : undefined
        const candidate = selected?.ref.canvasCandidate
        check(!selected || candidate, 'No matching canvas root. Read get_selection again.')
        const s = selected?.s ?? (await inspect())
        const target = canvas.read(
          s,
          { ...a, nodeId: candidate?.nodeId ?? a.nodeId },
          'get_screenshot',
        )
        return nodeScreenshot(send, s, target, a, candidate)
      },
    )
  for (const name of ['get_jsx', 'export_jsx']) {
    const react = name === 'export_jsx'
    tool(
      name,
      background
        ? 'Export a wc1 canvas subtree with text and approximate layout, or a wd1 inspector selection. Set includeCanvasCandidate=true on a wd1 selection to combine inspector styles with a geometrically matched subtree. Identity is unverified. Set estimateLayout=false to omit measured positioning. Image bytes are unavailable.'
        : (react ? 'Export a default React component' : 'Read static JSX') +
            ' for one foreground selection. Includes only verified inspector values and explicitly selected text. No child, asset or component discovery.' +
            (textAdapter
              ? ' Use textEditor:true in get_selection for text content.'
              : ' Enable --read-text to include a selected line.'),
      {
        fileId,
        nodeId: background
          ? z.union([designId, canvasId])
          : textAdapter
            ? z.union([designId, textId])
            : designId,
        styles: z.enum(['inline', 'tailwind']).optional(),
        ...(background && {
          estimateLayout: z.boolean().optional(),
          includeCanvasCandidate: z.boolean().optional(),
        }),
        ...(!react && {
          includeRootPositioning: z.boolean().optional(),
          expandInstances: z.boolean().optional(),
        }),
      },
      async (a) => {
        if (background && a.nodeId.startsWith('wc1.')) {
          check(!a.includeCanvasCandidate, 'Use a wd1 selection for inspector styles')
          return canvas.read(await inspect(), a, name)
        }
        check(!a.expandInstances, 'Cannot expand instances through the foreground inspector')
        let props, layerName, page, text
        if (a.nodeId.startsWith('wt1.')) {
          const data = await textObservation(a.fileId, a.nodeId)
          props = data.props ?? {}
          page = data.pageId
          layerName = data.name
          text = data.nodes[0].textContent
        } else {
          const { s, ref } = await current({ fileId: a.fileId, nodeIds: [a.nodeId] })
          props = s.data.props
          page = s.data.pageId
          layerName = s.selectedName
          check(
            !s.rows.some((r) => r.role === 'Button' && r.name === 'Font style') || props.fontSize,
            'Mixed or unknown typography. Select a single text layer.',
          )
          if (background && a.includeCanvasCandidate) {
            const candidate = ref.canvasCandidate
            check(candidate, 'No matching canvas root. Read get_selection again.')
            check(!props.fontSize, 'Cannot bind text inspector values to a canvas group')
            const result = canvas.read(s, { ...a, nodeId: candidate.nodeId }, name, {
              layerName,
              style: computed(props),
              x: props.x,
              y: props.y,
            })
            return {
              ...result,
              nodeId: ref.id,
              layerName,
              canvasCandidate: candidate,
              descendantsInspected: true,
              inspectorVerified: true,
              coverage:
                'Inspector root styles plus a geometry candidate. Identity is unverified. Measured layout freezes root size and positions descendants absolutely. Child fills, assets and component definitions are unavailable.',
            }
          }
        }
        const isText = text != null || !!props.fontSize
        const row = {
          type: isText ? 'text' : 'unknown',
          name: layerName ?? (isText ? 'PaperText' : 'PaperLayer'),
        }
        const root = { row, props, style: computed(props), children: [], text }
        const result = react
          ? exportNodeModule(root, a.styles)
          : observedJSX(root, {
              styles: a.styles,
              layerNames: !!layerName,
              includeRootPositioning: a.includeRootPositioning,
            })
        return {
          ...result,
          fileId: a.fileId,
          pageId: page,
          nodeId: a.nodeId,
          layerName,
          inspectorVerified: !!props.width,
          complete: false,
          descendantsInspected: false,
          coverage:
            'Single selection only. Child layers, component definitions, fonts and assets were not recovered. Text requires a confirmed full editor selection.',
        }
      },
    )
  }
  if (textAdapter && textWritable) {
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
      'Update one selected layer with left/top inspector coordinates, dimensions, opacity, solid paint, typography, radius, Flex spacing, flexDirection (row/column) or overflow (hidden/visible). Preview with prepareOnly. Partial changes can remain. After a verified write use selection.nodeIds for the next read or edit when returned.',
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
  tool(
    'desktop_import',
    'Load an inspectionPacket from the desktop adapter after matching its visible row layout against the foreground file. Historical read-only data. Does not grant permission to write.',
    { packet: z.record(z.unknown()) },
    async ({ packet }) => {
      const candidate = rebuild(packet)
      await verifyLayout(candidate)
      imported = candidate
      return { ...candidate.summary, visibleLayoutMatched: true }
    },
  )
  return server
}
