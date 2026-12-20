import { snapshot } from './src/desktop/file-snapshot.mjs'
import { blendPanel, completePaint, blendInput, blendModes, blendOps } from './src/design/paint.mjs'
import { projectLinks, componentLink } from './src/export/component-links.mjs'
import { desktopActivity } from './src/desktop/desktop-activity.mjs'
import { shaderPanel, shaderJSX } from './src/design/shader.mjs'
import { registerShader } from './src/desktop/shader-batch.mjs'
import { shaderGallery, shaderSteps, buildShader } from './src/desktop/shader-insert.mjs'
import { registerSearch, searchObservations } from './src/desktop/desktop-search.mjs'
import {
  registerNodeReads,
  batchResult,
  exportLibraryComponent,
} from './src/desktop/desktop-batch.mjs'
import { registerStyles } from './src/desktop/batch-styles.mjs'
import { registerTextBatch, inputUnicode } from './src/desktop/batch-text.mjs'
import { inlineInput } from './src/desktop/inline-insert.mjs'
import { lineInput } from './src/desktop/lines-insert.mjs'
import { ambiguousLines } from './src/design/line-review.mjs'
import { insertFontInput } from './src/desktop/font-insert.mjs'
import { checkFontReview, fontReview, fontRow } from './src/desktop/font-edit.mjs'
import { registerLayerOps } from './src/desktop/layer-ops.mjs'
import { registerArtboard } from './src/desktop/artboard.mjs'
import { branchRanges, registerBranches } from './src/desktop/branch.mjs'
import {
  registerInspection,
  inspectionHistory,
  inspectionInput,
} from './src/desktop/inspection.mjs'
import { bindInsertion, recheckInsertion } from './src/desktop/inspection-insert.mjs'
import {
  imagePanel,
  imageSelection,
  inspectorImage,
  registerDesktopImage,
} from './src/export/fill-image.mjs'
import { commentPanel, guardCommentMode, registerComments } from './src/desktop/comments.mjs'
import { guide, guideDescription, guideShape } from './src/server/guide-topics.mjs'
import {
  bindLibrary,
  buildInstance,
  registerInstance,
  instanceJSX,
  insertPlan,
} from './src/desktop/instance.mjs'
import { registerPageOrder } from './src/desktop/page-order.mjs'
import { pageMenu, pageBindings, registerPageEdits } from './src/desktop/page-edits.mjs'
import { literalKey, textChords } from './src/design/text-key.mjs'
import { editorInfo, wholeTextActions } from './src/design/text-update.mjs'
import { activeSurface, registerWorkspace } from './src/desktop/workspace-tabs.mjs'
import {
  resourceSession,
  resourceTitle,
  guardResourceEditing,
} from './src/desktop/workspace-resources.mjs'
import { panels, registerPanels } from './src/desktop/panels.mjs'
import { exportPanel, registerExport } from './src/export/native-export.mjs'
import { inspectorPatch } from './src/server/jsx.mjs'
import { inspectorPlan } from './src/desktop/inspector.mjs'
import { visibleTree } from './src/desktop/observed-layers.mjs'
import { observedJSX, observedStyle } from './src/export/observed-markup.mjs'
import {
  compileComponent,
  buildComponent,
  removeCreatedInstance,
  componentExport,
  componentReadback,
} from './src/export/component-code.mjs'
import { componentPanel, registerComponents } from './src/desktop/component-panel.mjs'
import { compileInsert, compileChildren, buildTree } from './src/desktop/insert.mjs'
import { insertTarget, buildChildren } from './src/desktop/child-insert.mjs'
import { replacementInput, replacementTarget } from './src/desktop/replace-children.mjs'
import { confirmation } from './src/desktop/delete-nodes.mjs'
import { randomUUID } from 'node:crypto'
import { nodeReferences, idSchema } from './src/design/node-id.mjs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { z } from 'zod'

const val = (l) => l?.match(/ Value: (.*?)(?: ID: [^ ]+)?$/)?.[1]
const label = (l) => l.replace(/^\d+ text (?:\([^)]*\) )?/, '')
const index = (l) => Number(l.match(/^\d+/)[0])
const match = (l, role) =>
  l
    ?.match(/^\d+ (?:text field|combo box|text|button|group|pane) /)?.[0]
    .replace(/^\d+ /, '')
    .trim() === role
export function parseDesktop(tree, selectedText) {
  const active = activeSurface(tree)
  if (active.dashboard)
    return {
      ...active,
      props: {},
      fields: {},
      controls: {},
      node: null,
      layers: [],
      pages: [],
      text: [],
      panels: { tabs: {} },
      components: { menuOpen: false, commands: {} },
      exportSettings: {},
    }
  tree = active.tree
  const lines = tree
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+ /.test(l))
  const modal = shaderGallery(tree, lines)
  if (modal) return { ...modal, title: active.title, tabs: active.tabs }
  const base = snapshot(tree)
  const start = lines.findIndex((l) => match(l, 'text') && label(l) === 'Pages')
  const end = lines.findIndex((l, i) => i > start && /button .*What.s new ID:/.test(l))
  const components = bindLibrary(base.file, componentPanel(lines))
  const blend = blendPanel(lines)
  if (blend) base.props.mixBlendMode = blend.value
  const sidebar = start < 0 || end < 0 ? [] : lines.slice(start + 1, end)
  const menu = sidebar.some((l) =>
    /^\d+ menu item \([^)]*\) (?:Rename page|Page icon…) ID: /.test(l),
  )
    ? pageMenu(sidebar)
    : undefined
  const section = components.menuOpen && !blend?.choices ? [] : sidebar
  const groups = menu ? [] : section.flatMap((l, i) => (match(l, 'group') ? [i] : []))
  const labels = (rows, isPage = false) =>
    rows.flatMap((l, i) =>
      match(l, 'text') && (isPage || label(l) !== 'Aa')
        ? [
            {
              name: label(l),
              index: index(l),
              type: !isPage && label(rows[i - 1] ?? '') === 'Aa' ? 'text' : 'unknown',
            },
          ]
        : [],
    )
  const pages = groups.length >= 2 ? labels(section.slice(groups[0] + 1, groups[1]), true) : []
  const layers = groups.length >= 2 ? labels(section.slice(groups[1] + 1)) : []
  const isName = (l) => match(l, 'text field') && l.includes('(settable, string)')
  const rename = groups.length >= 2 ? section.slice(groups[1] + 1).find(isName) : undefined
  const pageRename =
    groups.length >= 2 ? section.slice(groups[0] + 1, groups[1]).find(isName) : undefined
  const addPage =
    groups.length >= 2 && /^\d+ button \([^)]*\)$/.test(section[0]) ? index(section[0]) : undefined
  const fields = {}
  const controls = {}
  const uniqueButton = (regex) => {
    const found = lines.filter((row) => match(row, 'button') && regex.test(row))
    return found.length === 1 ? index(found[0]) : undefined
  }
  for (const mode of ['Frame', 'Rectangle', 'Text', 'Move', 'Comment']) {
    const button = uniqueButton(new RegExp(' ' + mode + ' ID:'))
    if (button !== undefined) controls[mode.toLowerCase()] = button
  }
  controls.wrapInFlex = uniqueButton(/ Wrap in flex Shift \+ A$/)
  controls.addFlex = uniqueButton(/ Add flex Shift \+ A$/)
  controls.shaders = uniqueButton(/ Shaders ID:/)
  controls.column = uniqueButton(/ Flex column$/)
  controls.row = uniqueButton(/ Flex row$/)
  function add(k, l) {
    if (!l || !l.includes('(settable, string)') || val(l) === undefined) return
    fields[k] = { index: index(l), value: val(l) }
  }
  if (rename) add('name', rename)
  if (blend) fields.mixBlendMode = { index: blend.index, value: blend.value, control: 'menu' }
  if (pageRename) add('pageName', pageRename)
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (match(l, 'text') && ['Flex', 'Radius'].includes(label(l))) {
      const rest = lines.slice(i + 1, i + 60)
      const stop = rest.findIndex((row) => match(row, 'checkbox') || match(row, 'text'))
      const group = rest.slice(0, stop < 0 ? 0 : stop)
      const values = group.filter(
        (row) => match(row, 'combo box') && /^\d+(\.\d+)?$/.test(val(row) ?? ''),
      )
      if (
        label(l) === 'Flex' &&
        group.some((row) => row.includes(' Remove flex ID:')) &&
        values.length === 3
      ) {
        for (const [n, k] of ['gap', 'paddingX', 'paddingY'].entries()) add(k, values[n])
      }
      if (label(l) === 'Radius' && values.length === 1) add('borderRadius', values[0])
    }
    if (match(l, 'text') && ['X', 'Y'].includes(label(l)) && match(lines[i + 1], 'text field'))
      add(label(l).toLowerCase(), lines[i + 1])
    if (match(l, 'combo box')) {
      const m = l.match(/ (Width|Height|Opacity) Value:/)
      if (m) add(m[1].toLowerCase(), l)
    }
    if (match(l, 'text') && label(l) === 'Fill') {
      const segment = lines.slice(i + 1, i + 120)
      const stop = segment.findIndex(
        (x) =>
          match(x, 'text') &&
          [
            'Selection colors',
            'Outline',
            'Border',
            'Shadow',
            'Text',
            'Effects',
            'Export',
            'Fill',
          ].includes(label(x)),
      )
      const fills = segment
        .slice(0, stop < 0 ? undefined : stop)
        .filter((x) => match(x, 'combo box') && /^[a-f\d]{6}$/i.test(val(x) ?? ''))
      if (fills.length === 1) {
        const colors = segment
          .slice(0, stop < 0 ? undefined : stop)
          .filter((x) => match(x, 'combo box') && x.includes(' Color opacity Value:'))
        if (
          colors.length === 1 &&
          segment.indexOf(colors[0]) > segment.indexOf(fills[0]) &&
          /^\d{1,3}(?:\.\d+)?%?$/.test(val(colors[0])) &&
          parseFloat(val(colors[0])) <= 100
        )
          add('fillOpacity', colors[0])
        if (!colors.length || fields.fillOpacity) add('fill', fills[0])
      }
      if (stop >= 0 && stop <= 3 && /^\d+ button \([^)]*\)$/.test(segment[0]) && !fills.length)
        controls.addFill = index(segment[0])
    }
    if (match(l, 'button') && l.includes(' Font style ID:')) {
      const f = lines.slice(i + 1, i + 16).filter((x) => match(x, 'combo box'))
      if (f.length === 3)
        for (const [n, k] of ['fontSize', 'lineHeight', 'tracking'].entries()) add(k, f[n])
    }
  }
  if (!fields.fill) delete base.props.fill
  else base.props.fill = fields.fill.value
  for (const k of ['gap', 'paddingX', 'paddingY', 'borderRadius', 'fillOpacity'])
    if (fields[k]) base.props[k] = fields[k].value
  const canvas = tree.split(' ID: root\n')[1]?.split(/\d+ button /)[0] ?? ''
  const edited = fields.fontSize ? editorInfo(canvas, lines, selectedText) : {}
  const node = fields.width
    ? {
        kind: fields.fontSize ? 'text' : 'unknown',
        nameInEditor: fields.name?.value ?? null,
        textInEditor: null,
        ...edited,
        properties: base.props,
      }
    : null
  const asset = node && imagePanel(lines)
  const shader = node && !fields.fontSize && shaderPanel(lines)
  if (shader) {
    node.kind = 'shader'
    node.shader = shader
  }
  if (asset)
    node.imageFill = asset.unsupported
      ? { unsupported: true }
      : { width: asset.width, height: asset.height }
  return {
    ...base,
    ...(blend && { blend }),
    [inspectorImage]: asset,
    title: active.title,
    tabs: active.tabs,
    resourceTitle: resourceTitle(lines, active.title),
    pages,
    pageMenu: menu,
    editingPageOffset: pageRename
      ? labels(section.slice(groups[0] + 1, section.indexOf(pageRename)), true).length
      : undefined,
    addPage,
    layers,
    editingLayerOffset: rename
      ? labels(section.slice(groups[1] + 1, section.indexOf(rename))).length
      : undefined,
    fields,
    controls,
    panels: panels(lines),
    comments: commentPanel(lines),
    components,
    node,
    exportSettings: exportPanel(lines),
  }
}

const actions = {
  duplicate_nodes: 'Control_L+d',
  begin_rename: 'Control_L+r',
  select_children: 'Return',
  select_parent: 'Escape',
  commit_field: 'Return',
  cancel_field: 'Escape',
  undo: 'Control_L+z',
  begin_text: 'Return',
  end_text: 'Escape',
}
const numeric = {
  width: [1, 8192],
  height: [1, 8192],
  opacity: [0, 100],
  fillOpacity: [0, 100],
  fontSize: [1, 512],
  lineHeight: [1, 1024],
  x: [-100000, 100000],
  y: [-100000, 100000],
  tracking: [-100, 100],
  borderRadius: [0, 4096],
  gap: [0, 4096],
  paddingX: [0, 4096],
  paddingY: [0, 4096],
}
const plain = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[^\x00-\x1f]+$/)
const field = z.enum([...Object.keys(numeric), 'fill', 'name'])
export function validatedValue(property, value) {
  if (property === 'mixBlendMode') return z.enum(blendModes).parse(value)
  if (property === 'name') return plain.parse(value)
  if (property === 'fill')
    return z
      .string()
      .regex(/^#?[a-f\d]{6}$/i)
      .parse(value)
      .replace('#', '')
  const range = numeric[property]
  if (
    !range ||
    !/^[-]?\d+(\.\d+)?$/.test(value) ||
    Number(value) < range[0] ||
    Number(value) > range[1]
  )
    throw Error('Unsupported property or out of range')
  return value
}

// This adapter only accepts the application's own Window returned by the host.
// UI operations require separate reviewed observations. No raw command channel.
export async function openDesktop(
  sky,
  window,
  { downloads, assetRequest, componentProject, windowsText } = {},
) {
  if (!/\\Paper\.exe$/i.test(window.app)) throw Error('Select the Paper.exe window')
  let last,
    seq = 0,
    busy = false
  const mcp = new McpServer({ name: 'paper-desktop-independent', version: '1.0.0' })
  mcp.registerTool(
    'get_guide',
    { description: guideDescription, inputSchema: guideShape },
    ({ topic }) => ({
      content: [{ type: 'text', text: guide(topic, true) }],
    }),
  )
  const hierarchy = visibleTree()
  const refs = nodeReferences()
  const ranges = branchRanges()
  const search = searchObservations()
  const componentLinks = projectLinks(componentProject)
  const activity = desktopActivity(sky)
  const history = inspectionHistory()
  const selection = imageSelection()
  const observeResources = resourceSession()
  const bindings = pageBindings()
  const handlers = new Map()
  async function read(capture = false) {
    last = undefined
    const state = await sky.get_window_state({
      window,
      include_screenshot: capture === true,
      include_text: true,
    })
    const parsed = parseDesktop(state.accessibility?.tree ?? '', state.accessibility?.selected_text)
    observeResources(parsed)
    bindings.observe(parsed)
    search.observeLibrary(parsed)
    last = { state, parsed, revision: ++seq, time: Date.now() }
    return {
      ...parsed,
      selectedText: parsed.dashboard ? undefined : state.accessibility.selected_text,
      revision: seq,
      source: 'Paper Desktop UI',
      scope: 'visible rows and inspector only',
      screenshot: !!state.screenshots?.[0]?.id,
    }
  }
  function tool(name, description, shape, fn) {
    handlers.set(name, (args) => fn(z.object(shape).parse(args)))
    mcp.registerTool(name, { description, inputSchema: shape }, async (a) => {
      if (busy) throw Error('Another Paper operation is running')
      busy = true
      try {
        const before = last?.parsed
        const previous = name === 'begin_text' && before ? refs.current(before) : undefined
        guardCommentMode(before, name, a)
        guardResourceEditing(before, name, a)
        if (
          before?.pageMenu &&
          a.revision != null &&
          !['continue_pages', 'cancel_field'].includes(name)
        )
          throw Error('Close the page menu before another action')
        if (
          a.revision != null &&
          before?.node?.editorParts?.length > 1 &&
          ![
            'continue_text_content',
            'continue_inspection',
            'continue_insert',
            'text_selection',
            'end_text',
            'cancel_field',
          ].includes(name)
        )
          throw Error('Close the multiline or mixed-run editor before another design command')
        const { image, ...data } = await fn(a)
        if (data.after) {
          if (name === 'select_page') bindings.record(before, data.after, a.name)
          selection.observe(name, a, before, data.after, data.candidate)
          const inserted =
            name === 'continue_insert' &&
            data.finished &&
            (data.verifiedStructure ||
              data.verifiedInline ||
              data.verifiedTypography ||
              data.verifiedLines)
          const inspected = name === 'continue_inspection' && data.finished && data.verifiedRange
          const checkedOperation =
            inserted ||
            inspected ||
            [
              'continue_layers',
              'continue_export',
              'continue_artboard',
              'continue_styles',
              'continue_overrides',
              'continue_shader_batch',
            ].includes(name)
          const check = checkedOperation
            ? data.nodeCheck
            : refs.observe(name, a, before, data.after, data.candidate)
          const textVerified =
            name === 'continue_text_content' && data.textId && data.finished && data.verified
          // Standalone rich insertions publish their own checked text rows.
          // No parent proof is expected, so a generic observation would clear them.
          const confirmedBatch =
            ['continue_styles', 'continue_overrides', 'continue_shader_batch'].includes(name) &&
            data.finished &&
            data.verified &&
            check?.matched
          if (
            !textVerified &&
            !inspected &&
            !(
              inserted &&
              (data.verifiedInline || data.verifiedTypography || data.verifiedLines) &&
              !data.verifiedStructure
            ) &&
            !confirmedBatch
          )
            search.observe(
              checkedOperation && check?.matched ? 'cancel_field' : name,
              a,
              before,
              data.after,
              check,
              previous,
            )
          if (check) data.nodeCheck = check
          if (check?.matched) data.after.nodeReference = check.reference
          if (
            !inserted &&
            !inspected &&
            !(name === 'continue_layers' && data.finished && data.operation === 'duplicate_nodes')
          )
            hierarchy.observe(name, a, before, data.after, check)
          data.after.observedRelations = hierarchy.relations(data.after)
          data.after.visibleBranches = ranges.current(data.after)
        } else if (data.revision && data.layers && name !== 'find_nodes') {
          search.refresh(data)
          data.nodeReference = refs.current(data)
          data.observedRelations = hierarchy.relations(data)
          data.visibleBranches = ranges.current(data)
        }
        if (data.after && data.finished) activity.record(name, data)
        if (name === 'get_basic_info') data.workingNodes = activity.list(data)
        return {
          content: [{ type: 'text', text: JSON.stringify(data) }, ...(image ? [image] : [])],
        }
      } catch (error) {
        search.clear()
        hierarchy.reset()
        refs.clear()
        selection.clear()
        throw error
      } finally {
        busy = false
      }
    })
  }
  activity.register(tool, plain)
  registerNodeReads({ tool, plain, read, refs, hierarchy, search, history, reviewed: () => last })
  registerSearch({ tool, plain, read, refs, ranges, hierarchy, search, history })
  const guard = { revision: z.number().int().positive(), page: plain, file: plain }
  tool(
    'select_node',
    'Select a row by its previously checked local ui1 nodeId, including across sessions with the same visible rows. Confirm with begin_rename then cancel_field. Treat the row only as a candidate until nodeCheck.matched is true.',
    { ...guard, nodeId: idSchema },
    async (a) => {
      let candidate
      const result = await act(a, (window, p) => {
        if (
          p.fields.name ||
          p.fields.pageName ||
          p.node?.textInEditor != null ||
          p.components.menuOpen
        )
          throw Error('Exit editing before selecting a node')
        candidate = refs.resolve(p, a)
        return sky.click({ window, element_index: candidate.index })
      })
      return { ...result, candidate }
    },
  )
  registerPanels({ tool, guard, plain, act, read, sky })
  registerBranches({ tool, guard, plain, act, sky, ranges })
  registerInspection({
    tool,
    plain,
    guard,
    read,
    act,
    sky,
    refs,
    search,
    hierarchy,
    ranges,
    history,
  })
  registerDesktopImage({ tool, read, refs, selection, idSchema, request: assetRequest })
  registerShader({ tool, guard, refs, act, sky, search, history, read })
  shaderSteps(handlers, act, sky)
  registerComments({ tool, guard, plain, act, read, sky, reviewed: () => last })
  registerInstance({ tool, guard, plain, act, sky })
  registerPageOrder({ tool, guard, plain, act, sky, reviewed: () => last, bindings })
  registerPageEdits({ tool, guard, plain, act, sky, reviewed: () => last, bindings })
  registerWorkspace({ tool, guard, plain, read, act, sky, reviewed: () => last })
  const refreshMenu = registerComponents({
    componentLinks,
    tool,
    guard,
    plain,
    act,
    read,
    sky,
    refs,
    history,
    search,
  })
  registerExport({
    componentLinks,
    history,
    tool,
    guard,
    act,
    sky,
    downloads,
    read,
    search,
    hierarchy,
    refs,
    reviewed: () => last,
  })
  // Only actions consume the last reviewed revision.
  async function act(a, run, capture = false) {
    const prev = last
    if (
      !prev ||
      Date.now() - prev.time > 45000 ||
      a.revision !== prev.revision ||
      prev.parsed.file !== a.file ||
      prev.parsed.page !== a.page
    )
      throw Error('Observe the target page again')
    last = undefined
    const { state, parsed } = prev
    try {
      await run(state.window, parsed, state)
    } catch (e) {
      throw Error('Refresh before retry. ' + e.message)
    }
    await new Promise((resolve) => setTimeout(resolve, 420))
    return { inputSent: true, verified: false, after: await read(capture) }
  }
  const point = z.number().int().nonnegative().max(16384)
  const modes = ['frame', 'rectangle', 'text', 'move']
  let chosen
  tool(
    'choose_tool',
    'Choose a native tool. Inspect the returned screenshot before drawing.',
    { ...guard, mode: z.enum(modes) },
    async (a) => {
      chosen = undefined
      const result = await act(
        a,
        (window, p) => {
          if (
            p.fields.name ||
            p.fields.pageName ||
            p.node?.textInEditor != null ||
            !p.controls[a.mode]
          )
            throw Error('Finish editing and inspect the toolbar')
          return sky.click({ window, element_index: p.controls[a.mode] })
        },
        true,
      )
      if (result.after.page === a.page && result.after.file === a.file)
        chosen = { mode: a.mode, revision: result.after.revision }
      return result
    },
  )
  tool(
    'create_text',
    'After choosing Text, place an editable layer on a reviewed empty canvas point. Check for an empty editor before entering content.',
    { ...guard, x: point, y: point },
    (a) =>
      act(a, (window, p, state) => {
        const screenshotId = state.screenshots?.[0]?.id
        if (!screenshotId || chosen?.revision !== a.revision || chosen.mode !== 'text')
          throw Error('Choose Text and inspect the canvas first')
        chosen = undefined
        return sky.click({ window, screenshotId, x: a.x, y: a.y })
      }),
  )
  tool(
    'layout_control',
    'Wrap the selection, enable flex in place on a frame, change direction, or add a first fill. Check the resulting inspector.',
    { ...guard, control: z.enum(['wrapInFlex', 'addFlex', 'row', 'column', 'addFill']) },
    (a) =>
      act(a, (window, p) => {
        const index = p.controls[a.control]
        if (
          !index ||
          !p.node ||
          p.fields.name ||
          p.fields.pageName ||
          p.node.textInEditor != null ||
          (a.control === 'addFill' && p.fields.fill)
        )
          throw Error('Selection or control unavailable')
        return sky.click({ window, element_index: index })
      }),
  )
  registerArtboard(
    { tool, guard, point, plain, read, refs, handlers, act, sky, validate: validatedValue },
    (a) =>
      act(
        a,
        (window, p, state) => {
          const screenshotId = state.screenshots?.[0]?.id
          if (
            !screenshotId ||
            chosen?.revision !== a.revision ||
            !['frame', 'rectangle'].includes(chosen.mode) ||
            a.toX <= a.fromX ||
            a.toY <= a.fromY
          )
            throw Error('Review the canvas and use a positive rectangle')
          chosen = undefined
          return sky.drag({
            window,
            screenshotId,
            from_x: a.fromX,
            from_y: a.fromY,
            to_x: a.toX,
            to_y: a.toY,
          })
        },
        true,
      ),
  )
  tool(
    'select_sibling',
    'Select adjacent sibling on the focused canvas.',
    { ...guard, previous: z.boolean().default(false) },
    (a) =>
      act(a, (window, p) => {
        if (!p.props.width || p.fields.name) throw Error('Select a layer first')
        return sky.press_key({ window, key: a.previous ? 'Shift_L+Tab' : 'Tab' })
      }),
  )
  tool(
    'text_selection',
    'Move or extend a selection inside an active text layer. Check selectedText before changing content.',
    {
      ...guard,
      direction: z.enum(['Left', 'Right', 'Home', 'End']),
      extend: z.boolean().default(false),
    },
    (a) =>
      act(a, (window, p, state) => {
        if (!isTextEditor(p, state)) throw Error('Confirm a text layer is being edited first')
        return sky.press_key({ window, key: (a.extend ? 'Shift_L+' : '') + a.direction })
      }),
  )
  function isTextEditor(p, state) {
    const tree = activeSurface(state.accessibility?.tree ?? '').tree ?? ''
    const canvas = tree.split(' ID: root\n')[1]?.split(/\d+ button /)[0]
    return !!(
      p.fields.fontSize &&
      !p.fields.name &&
      canvas &&
      /\d+ group [^\n]*\n\s*\d+ text /.test(canvas)
    )
  }
  let pendingSpace
  const batch = registerTextBatch({
    windowsText,
    tool,
    read,
    refs,
    search,
    history,
    act,
    sky,
    validate: validatedValue,
  })
  const whole = wholeTextActions({ act, sky, refs, tool, guard, batch })
  const windowsUnicode = typeof windowsText?.replaceSelected === 'function'
  tool(
    'set_text_content',
    'Pass fileId and updates [{nodeId,html}] for a checked plan. Review each continue_text_content step with textId. Reopens all bodies and verifies requested phrases after editing. Supports printable ASCII, br, plain indented lines (verify with review_line), keeping existing Unicode, sibling u or span with color, font-size, line-height, letter-spacing and underline. Return textRuns and updatedIdMap. Legacy revision, page and file accept one confirmed plain update or open-editor input.' +
      (windowsText?.replaceSelected
        ? ' This session also supports experimental input_unicode for whole single-run lines up to 512 UTF-16 units. Check the full selection and original text before input.'
        : ' New Unicode characters require the optional Windows text adapter.'),
    {
      ...z.object(guard).partial().shape,
      ...whole.schema,
      inspectionId: z.string().uuid().optional(),
      expected: z.string().max(4096).optional(),
      run: z
        .string()
        .min(2)
        .max(20)
        .regex(/^[ -~]+$/)
        .optional(),
      digit: z
        .string()
        .regex(/^[0-9]$/)
        .optional(),
      literal: z
        .string()
        .regex(/^[ -~]$/)
        .optional(),
      expectedEditor: z.string().max(4096).optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (a) => {
      if (a.inspectionId && (!a.updates || a.revision != null || a.page != null || a.file != null))
        throw Error('Pass inspectionId only with fileId and batch updates')
      if (a.updates) {
        if (
          [a.literal, a.digit, a.run, a.expected, a.expectedEditor, a.offset].some(
            (v) => v !== undefined,
          )
        )
          throw Error('Use either updates or character input')
        pendingSpace = undefined
        return whole.begin(a)
      }
      z.object(guard).parse(a)
      if (a.expected === undefined || (a.fileId !== undefined && a.fileId !== a.file))
        throw Error('Confirm file and expected selection')
      const char = a.literal ?? a.digit ?? a.run
      if ([a.literal, a.digit, a.run].filter(Boolean).length !== 1)
        throw Error('Supply exactly one literal, digit or run')
      const runs = a.run && textChords(a.run)
      if (runs && (runs.length !== 1 || a.run.trim() !== a.run || a.run.includes('  ')))
        throw Error('Use a single keyboard shift state with interior spaces only')
      const key = runs ? runs[0].key : literalKey(char)
      const pending = pendingSpace
      pendingSpace = undefined
      let target
      const result = await act(a, (window, p, state) => {
        let body = p.node?.textInEditor
        // A fully selected run can expose a final space absent from the UIA label.
        if (
          body != null &&
          a.expected === body + ' ' &&
          a.expectedEditor === a.expected &&
          a.offset === 0 &&
          state.accessibility.selected_text === a.expected
        )
          body = a.expected
        if (pending && pending.revision === a.revision) {
          if (
            a.expected !== '' ||
            a.expectedEditor !== pending.prefix ||
            char === ' ' ||
            a.offset !== pending.prefix.length ||
            body !== pending.prefix.slice(0, -1)
          )
            throw Error('Recheck the text after the space')
          body = pending.prefix
        }
        if (
          !isTextEditor(p, state) ||
          body == null ||
          (state.accessibility.selected_text ?? '') !== a.expected ||
          (a.expectedEditor !== undefined && a.expectedEditor !== body)
        )
          throw Error('Text selection changed')
        if (!a.expected && (a.expectedEditor === undefined || a.offset === undefined))
          throw Error('Confirm the text and caret offset first')
        const offset = a.offset ?? body.indexOf(a.expected)
        if (offset < 0 || offset > body.length || !body.startsWith(a.expected, offset))
          throw Error('Selection offset does not match')
        if (a.offset === undefined && body.lastIndexOf(a.expected) !== offset)
          throw Error('Supply the selection offset for repeated text')
        target = body.slice(0, offset) + char + body.slice(offset + a.expected.length)
        if (char === ' ' && (target.startsWith(' ') || target.includes('  ')))
          throw Error('Only single interior spaces can be verified')
        return sky.press_key({ window, key })
      })
      const matches = target !== undefined && result.after.node?.textInEditor === target
      // Some UIA trees omit a single trailing space. Only the very next
      // reviewed keystroke can disambiguate it. Never report it as verified.
      if (
        char === ' ' &&
        target.endsWith(' ') &&
        result.after.node?.textInEditor === target.slice(0, -1) &&
        result.after.file === a.file &&
        result.after.page === a.page &&
        !result.after.selectedText
      ) {
        pendingSpace = { revision: result.after.revision, prefix: target }
        result.after.pendingSpace = target
      }
      return {
        ...result,
        editorMatches: matches,
        expectedResult: target,
        warning: matches
          ? 'Reopen to check persistence.'
          : pendingSpace
            ? 'Space not visible. Check the entire prefix after the next character.'
            : 'Stop and review the text and input method.',
      }
    },
  )
  tool(
    'select_layer',
    'Select one previously inspected layer row. After expanding a branch, UI indexes can point to outdated positions. Supply labelPoint from a reviewed screenshot to click the current label instead, then confirm via begin_rename and cancel_field.',
    {
      ...guard,
      index: z.number().int(),
      name: plain,
      labelPoint: z
        .object({ x: z.number().int().min(15).max(400), y: z.number().int().min(60).max(16384) })
        .optional(),
    },
    (a) =>
      act(a, (window, p, state) => {
        if (!p.layers.some((l) => l.index === a.index && l.name === a.name))
          throw Error('Layer row does not match')
        if (a.labelPoint) {
          const screenshotId = state.screenshots?.[0]?.id
          if (
            !screenshotId ||
            p.fields.name ||
            p.fields.pageName ||
            p.node?.textInEditor != null ||
            p.components.menuOpen
          )
            throw Error('Inspect the current layer label screenshot before clicking')
          return sky.click({ window, screenshotId, ...a.labelPoint })
        }
        return sky.click({ window, element_index: a.index })
      }),
  )
  tool(
    'begin_page_rename',
    'Open the name editor for one previously inspected page.',
    { ...guard, index: z.number().int(), name: plain },
    (a) =>
      act(a, (window, p) => {
        if (
          p.fields.name ||
          p.fields.pageName ||
          !p.pages.some((l) => l.index === a.index && l.name === a.name)
        )
          throw Error('Page row does not match')
        return sky.click({ window, element_index: a.index, click_count: 2 })
      }),
  )
  tool(
    'select_page',
    'Open a previously inspected page by visible row.',
    { ...guard, page: plain.nullable(), index: z.number().int(), name: plain },
    (a) =>
      act(a, (window, p) => {
        if (!p.pages.some((l) => l.index === a.index && l.name === a.name))
          throw Error('Page row does not match')
        return sky.click({ window, element_index: a.index })
      }),
  )
  registerStyles({
    tool,
    history,
    plain,
    guard,
    field,
    act,
    sky,
    read,
    search,
    refs,
    validate: validatedValue,
  })
  function plan(p, source, format) {
    if (
      !p.node ||
      p.fields.name ||
      p.fields.pageName ||
      p.node.textInEditor != null ||
      Object.values(p.props).includes('－')
    )
      throw Error('Select one layer outside text editing')
    return completePaint(
      inspectorPlan(source, format, !!p.fields.fontSize),
      p.props.fillOpacity,
    ).map(({ property, value }) => {
      const desired = validatedValue(property, value)
      const current = p.fields[property]?.value
      if (property === 'mixBlendMode')
        return {
          property,
          desired,
          current,
          action: !current ? 'unavailable' : current === desired ? 'done' : 'update_styles',
        }
      const matches =
        property === 'fill'
          ? current?.toUpperCase() === desired
          : current != null && Number(current.replace(/%$/, '')) === Number(desired)
      return {
        property,
        desired,
        current,
        action: matches
          ? 'done'
          : current != null
            ? 'stage'
            : property === 'fill' && p.controls.addFill
              ? 'addFill'
              : 'unavailable',
      }
    })
  }
  tool(
    'get_style_plan',
    'Compare a static HTML or JSX style patch against the current Paper selection. No writes.',
    { source: z.string().max(4096), format: z.enum(['html', 'jsx']) },
    async (a) => {
      const state = await read()
      return { ...state, plan: plan(state, a.source, a.format) }
    },
  )
  let insertion
  handlers.set('insert_underline', (a) =>
    act(a, (window, p, state) => {
      if (
        !p.node?.fullTextSelected ||
        p.node.textInEditor !== a.expected ||
        state.accessibility.selected_text?.replaceAll('\r\n', '\n') !== a.expected ||
        p.node.underline !== false ||
        p.fields.name ||
        p.fields.pageName ||
        p.components.menuOpen ||
        p.comments
      )
        throw Error('Recheck the text selection and underline state')
      return sky.press_key({ window, key: 'Control_L+u' })
    }),
  )
  const compareState = (o) =>
    JSON.stringify([
      o.file,
      o.page,
      o.addressHint,
      o.layers,
      o.fields,
      o.props,
      o.selectedText,
      o.node?.textInEditor,
      o.node?.editorParts,
      o.node?.underline,
      o.node?.fullTextSelected,
      o.text,
      o.node?.shader,
      o.panels?.fontPicker,
      o.panels?.familyButton,
      o.panels?.fontButton,
      o.shaderGallery,
      o.components,
    ])
  function pendingInfo() {
    const { key, anchor, fontInput, ...next } = insertion.cursor.value
    return {
      insertId: insertion.id,
      completedSteps: insertion.count,
      next,
      plannedNodes: insertion.plan.count,
      ...(insertion.componentRefs && {
        keepInstance: insertion.plan.keepInstance,
        requiresRemovalConfirmation: !insertion.plan.keepInstance,
      }),
      ...(insertion.conversionInputSent && {
        conversionInputSent: true,
        warning: 'Component conversion was sent. Check the library before retrying.',
      }),
      ...(insertion.plan.requiresWindowsText && {
        requiresWindowsText: true,
        temporaryText: insertion.plan.temporaryText,
      }),
      ...(insertion.replacement && { replacement: insertion.replacement }),
      ...(insertion.removalInputSent && { removalInputSent: true }),
    }
  }
  async function takeStep(a) {
    const job = insertion
    if (
      !job ||
      a.insertId !== job.id ||
      a.revision !== job.revision ||
      a.revision !== last?.revision ||
      a.file !== job.file ||
      a.page !== job.page ||
      a.operation !== job.cursor.value.op
    )
      throw Error('Review the pending step and its current observation')
    const { op, args } = job.cursor.value
    if (op === 'delete_replaced' || op === 'remove_created_instance') {
      const step = job.cursor.value
      if (
        !a.confirmDelete ||
        a.confirmDelete.nodeId !== step.nodeId ||
        a.confirmDelete.name !== step.name
      )
        throw Error('Confirm deletion of the exact reviewed layer and all descendants at this step')
    } else if (a.confirmDelete)
      throw Error('Supply confirmDelete only at delete_replaced or remove_created_instance')
    if (op === 'create_text' && (a.x === undefined || a.y === undefined))
      throw Error('Supply the reviewed empty position in the requested destination')
    if (op !== 'create_text' && (a.x !== undefined || a.y !== undefined))
      throw Error('Pass coordinates only for create_text')
    const guarded = {
      revision: a.revision,
      file: a.file,
      page: a.page,
      ...args,
      ...(op === 'create_text' ? { x: a.x, y: a.y } : {}),
    }
    if (Date.now() - last.time > 45000)
      throw Error('Use refresh_insert to check the current state again')
    let result
    try {
      const instruction = job.cursor.value
      checkFontReview(instruction, a, { screenshot: !!last.state?.screenshots?.[0]?.id })
      if (a.familyRow && !instruction.fontInput?.step?.reviewRows)
        throw Error('Unexpected family row')
      if (blendOps.includes(op)) {
        result = await act(a, (window, p) => blendInput(sky, window, p, instruction))
      } else if (op.startsWith('recheck_')) {
        result = await act(a, (window, p) =>
          inspectionInput(sky, window, p, { ...instruction.args, key: instruction.key }),
        )
      } else if (op === 'remove_created_instance') {
        result = await act(a, (window, p, state) =>
          removeCreatedInstance({
            step: instruction,
            a,
            window,
            p,
            state,
            refs: job.componentRefs,
            read,
            reviewed: () => last,
            sky,
          }),
        )
      } else if (['replace_backward', 'replace_forward', 'delete_replaced'].includes(op)) {
        result = await act(a, (window, p, state) =>
          replacementInput({
            instruction,
            request: a,
            window,
            p,
            state,
            refs: job.replacementRefs,
            read,
            reviewed: () => last,
            sky,
          }),
        )
      } else if (op === 'insert_font') {
        result = await act(
          a,
          (window, p, state) => insertFontInput(instruction.fontInput, sky, window, p, state, a),
          instruction.fontInput.capture,
        )
      } else if (op === 'insert_unicode') {
        result = await act(a, (window, p, state) =>
          inputUnicode(windowsText, window, p, state, instruction.anchor, args.before, args.text),
        )
      } else if (op === 'insert_body' || op === 'review_line') {
        result = await act(a, (window, p, state) =>
          lineInput({ sky, window, p, state, step: instruction }),
        )
      } else if (op === 'insert_inline') {
        result = await act(a, (window, p, state) =>
          inlineInput({ sky, window, p, state, step: job.cursor.value, validate: validatedValue }),
        )
      } else result = await handlers.get(op)(guarded)
      if (op === 'create_component_from_layer') job.conversionInputSent = true
      if (op === 'delete_replaced' || op === 'remove_created_instance') job.removalInputSent = true
      job.count++
      const after = result.after ?? result
      if (after.file !== a.file || after.page !== a.page) throw Error('Page or file changed')
      job.revision = after.revision
      job.observation = after
      job.cursor = job.iterator.next(after)
      if (job.cursor.done) {
        insertion = undefined
        return { after, completedSteps: job.count, finished: true, ...job.cursor.value }
      }
      return { after, finished: false, ...pendingInfo() }
    } catch (error) {
      insertion = undefined
      if (!result && op === 'remove_created_instance') {
        return {
          after: await read().catch(() => undefined),
          finished: false,
          stopped: true,
          verified: false,
          conversionInputSent: true,
          removalInputSent: null,
          reason: error.message,
          lastOperation: op,
          completedSteps: job.count,
          warning: 'Removal unconfirmed. Inspect Design and Components. Do not retry.',
        }
      }
      if (!result && op === 'insert_unicode') {
        const after = await read().catch(() => undefined)
        return {
          after,
          finished: false,
          stopped: true,
          verified: false,
          reason: error.message,
          lastOperation: op,
          completedSteps: job.count,
          warning:
            'The new layer may contain the temporary 0 or a partial edit. Check the canvas. Do not replay this insertion.',
        }
      }
      if (!result) throw error
      return {
        after: result.after ?? result,
        finished: false,
        stopped: true,
        reason: error.message,
        completedSteps: job.count,
        lastOperation: op,
        ...(job.conversionInputSent && {
          conversionInputSent: true,
          warning: 'Conversion was sent. Check the library before retrying.',
        }),
        ...(job.removalInputSent && { removalInputSent: true }),
      }
    }
  }
  async function startInsert(a, format) {
    if (insertion) throw Error('Finish or cancel the pending insertion first')
    if (a.mode === 'insert-children' || a.mode === 'replace') {
      const plan = compileChildren(a[format], format, validatedValue, windowsUnicode)
      const p = await read()
      const bound = a.inspectionId
        ? bindInsertion(p, a, format, history, refs, validatedValue)
        : undefined
      const replacement = bound
        ? bound.preview.replacement
        : a.mode === 'replace'
          ? replacementTarget(p, a, { refs, search, hierarchy })
          : undefined
      const replacementRefs = replacement ? nodeReferences() : undefined
      const target = insertTarget(
        p,
        replacement ? { ...a, targetNodeId: replacement.parentId } : a,
        refs,
      )
      if (replacement) target.replace = replacement
      const context = { refs, search, hierarchy, replacementRefs }
      const iterator = bound
        ? recheckInsertion(p, a, bound, plan, context)
        : buildChildren(plan, target, p, context)
      insertion = {
        id: randomUUID(),
        replacement,
        replacementRefs,
        file: p.file,
        page: p.page,
        revision: p.revision,
        observation: p,
        count: 0,
        plan,
        iterator,
        cursor: iterator.next(),
      }
      return {
        ...p,
        finished: false,
        atomic: false,
        targetNodeId: a.targetNodeId,
        targetName: replacement?.name ?? target.name,
        ...(bound && { inspectionId: a.inspectionId, plan: bound.preview }),
        ...(replacement && { parentNodeId: target.id, parentName: target.name }),
        ...pendingInfo(),
      }
    }
    const reuse = a.mode === 'wrap-text' ? a.reuse : undefined
    if (a.mode === 'wrap-text' && !reuse) throw Error('Supply the exact text row and its content')
    const component = format === 'module'
    const plan = component
      ? compileComponent(a.module, validatedValue, windowsUnicode)
      : insertPlan(a[format], format, reuse?.text, () =>
          compileInsert(a[format], format, validatedValue, reuse?.text, windowsUnicode),
        )
    if (component && last?.parsed.layers.some((l) => l.name === plan.name))
      throw Error('A visible layer already uses this component name')
    const iterator = component
      ? buildComponent(plan, last?.parsed)
      : plan.kind === 'shader'
        ? buildShader(plan, last?.parsed)
        : plan.kind === 'instance'
          ? buildInstance(plan, last?.parsed)
          : buildTree(plan, reuse, undefined, search)
    insertion = {
      id: randomUUID(),
      file: a.file,
      page: a.page,
      revision: a.revision,
      count: 0,
      plan,
      iterator,
      cursor: iterator.next(),
    }
    try {
      return await takeStep({ ...a, insertId: insertion.id, operation: insertion.cursor.value.op })
    } catch (e) {
      insertion = undefined
      throw e
    }
  }
  tool(
    'plan_component',
    'Validate one static exported PascalCase function or const arrow without executing code or creating anything.',
    { module: z.string().max(16384) },
    (a) => {
      const { keepInstance, ...plan } = compileComponent(a.module, validatedValue, windowsUnicode)
      return {
        ...plan,
        instancePolicy: 'Automatic with fileId and jsx. Legacy module mode keeps the instance.',
      }
    },
  )
  const legacyComponent = z
    .object({
      ...guard,
      module: z.string().max(16384),
      mode: z.literal('create'),
      keepInstance: z.literal(true),
    })
    .strict()
  tool(
    'write_jsx_component',
    'Pass fileId and jsx to prepare one static exported function or const arrow. Review continue_insert. With Design, Components and Pages visible, request separate approval to remove the new instance and verify the library again. Set keepInstance:true to retain it. Explicit false requires these panels. Use instanceJsx with write_jsx. No props, links or updates. Legacy module mode starts immediately.' +
      (windowsUnicode
        ? ' Single-line Unicode uses the Windows text adapter. Check temporaryText before placement.'
        : ''),
    {
      ...legacyComponent.partial().shape,
      keepInstance: z.boolean().optional(),
      fileId: plain.optional(),
      jsx: z.string().max(16384).optional(),
      componentId: plain.optional(),
    },
    async (a) => {
      if (a.componentId !== undefined)
        throw Error('Existing component updates are unsupported. No new component was created.')
      if (a.fileId === undefined && a.jsx === undefined)
        return startInsert(legacyComponent.parse(a), 'module')
      const { fileId, jsx, keepInstance } = z
        .object({ fileId: plain, jsx: z.string().max(16384), keepInstance: z.boolean().optional() })
        .strict()
        .parse(a)
      if (insertion) throw Error('Finish or cancel the pending insertion first')
      const plan = compileComponent(jsx, validatedValue, windowsUnicode)
      const p = await read()
      if (
        p.file !== fileId ||
        !p.page ||
        p.comments ||
        p.components.menuOpen ||
        p.resourceTitle?.editing ||
        p.node?.textInEditor != null ||
        p.fields.name ||
        p.fields.pageName ||
        p.panels.theme ||
        p.pageMenu ||
        !p.controls.text
      )
        throw Error('Review the active fileId, page and Design toolbar before creating a component')
      if (
        p.layers.some((l) => l.name === plan.name) ||
        p.components.visible?.some((r) => r.name === plan.name) ||
        search.libraryRows(fileId).some((r) => r.name === plan.name)
      )
        throw Error('A visible layer or component already uses this name')
      plan.keepInstance =
        keepInstance ??
        !(p.panels.tabs?.Design && p.panels.tabs?.Components && p.addPage && p.pages?.length)
      const componentRefs = nodeReferences()
      const iterator = buildComponent(plan, p, componentRefs)
      insertion = {
        componentRefs,
        id: randomUUID(),
        file: p.file,
        page: p.page,
        revision: p.revision,
        observation: p,
        count: 0,
        plan,
        iterator,
        cursor: iterator.next(),
      }
      return {
        ...p,
        fileId,
        pageId: p.page,
        name: plan.name,
        prepared: true,
        applied: false,
        finished: false,
        ...pendingInfo(),
      }
    },
  )
  tool(
    'set_component_link',
    'Set a local project link or clear it with null. Requires a host-configured componentProject, a complete recently observed library and, for linking, an inspected unmodified instance matching the static implementation and example. Never changes Paper itself.',
    {
      fileId: plain,
      componentId: plain,
      link: componentLink.nullable(),
      observedRoot: z.object({ index: z.number().int(), name: plain }).optional(),
    },
    async (a) => {
      if (!componentLinks) throw Error('Configure componentProject on openDesktop first')
      const state = await read()
      const row = search.componentRow(a.fileId, a.componentId)
      if (state.file !== a.fileId || !row)
        throw Error('Check the full component library in the requested file first')
      const observed =
        a.link === null
          ? undefined
          : exportLibraryComponent(
              state,
              a,
              search.samples(state, { forExport: true }),
              hierarchy.relations(state),
            )
      return componentLinks.set(a.fileId, row, a.link, observed)
    },
  )
  tool(
    'get_jsx_component',
    'Reconstruct static JSX from an inspected unmodified instance. Read the complete library and each child and parent within two minutes. Includes local project link metadata when configured. Original Paper source, links, props and element IDs are unavailable.',
    {
      fileId: plain,
      componentId: plain,
      observedRoot: z.object({ index: z.number().int(), name: plain }).optional(),
    },
    async (a) => {
      const state = await read()
      return {
        ...state,
        ...componentReadback(
          state,
          a,
          search.componentRow(a.fileId, a.componentId),
          hierarchy,
          validatedValue,
          windowsUnicode,
        ),
        ...componentLinks?.get(a.fileId, search.componentRow(a.fileId, a.componentId)),
      }
    },
  )
  tool(
    'export_jsx_component',
    'Reconstruct a React module using fileId and a local componentId from the full library and one observed unmodified instance. Includes configured local source links. Or supply observedRoot for the current selected instance. Does not recover original code or props.',
    {
      fileId: plain.optional(),
      componentId: plain.optional(),
      observedRoot: z.object({ index: z.number().int(), name: plain }).optional(),
      exportName: plain.optional(),
      defaultExport: z.boolean().optional(),
    },
    async (a) => {
      const state = await read()
      if (a.fileId || a.componentId) {
        if (a.exportName || a.defaultExport !== undefined)
          throw Error('Use exportName and defaultExport only with a selected observedRoot')
        return exportLibraryComponent(
          state,
          a,
          search.samples(state, { forExport: true }),
          hierarchy.relations(state),
          componentLinks?.forExport(a.fileId),
        )
      }
      if (!a.observedRoot) throw Error('Pass fileId and componentId or a selected observedRoot')
      const tree = hierarchy.subtree(state, a.observedRoot)
      return { ...state, ...componentExport(tree, state, a) }
    },
  )
  tool(
    'plan_insert',
    'Validate a static tree, one StaticMeshGradient import from @paper-design/shaders-react, or one local instance import without changing Paper.' +
      (windowsUnicode
        ? ' For Unicode check requiresWindowsText and temporaryText before placement.'
        : ''),
    {
      source: z.string().max(16384),
      format: z.enum(['html', 'jsx']),
      reuseText: plain.optional(),
      mode: z.enum(['insert-children', 'replace']).optional(),
    },
    async (a) => {
      if (a.mode === 'insert-children' || a.mode === 'replace') {
        if (a.reuseText !== undefined)
          throw Error('Cannot reuse existing text in insert-children or replace')
        return compileChildren(a.source, a.format, validatedValue, windowsUnicode)
      }
      return insertPlan(a.source, a.format, a.reuseText, () =>
        compileInsert(a.source, a.format, validatedValue, a.reuseText, windowsUnicode),
      )
    },
  )
  tool(
    'continue_insert',
    'Perform one reviewed step. Only create_text takes coordinates. For args.reviewRows give familyRow {position,name} from the screenshot, starting at 1. For reviewFont supply observedFont {family,style}. At delete_replaced or remove_created_instance obtain explicit approval to remove that layer and all descendants, then supply confirmDelete {nodeId,name,includingDescendants:true} from next.',
    {
      ...guard,
      insertId: z.string().uuid(),
      operation: plain,
      confirmDelete: confirmation.optional(),
      x: point.optional(),
      y: point.optional(),
      observedFont: fontReview.optional(),
      familyRow: fontRow.optional(),
    },
    takeStep,
  )
  tool(
    'refresh_insert',
    'Refresh a pending operation without dispatching input. Stops on a changed editor or row list.',
    { insertId: z.string().uuid() },
    async (a) => {
      if (!insertion || insertion.id !== a.insertId) throw Error('No matching insert')
      const place = insertion.cursor.value.op === 'create_text'
      const after = await read(
        place ||
          !!insertion.cursor.value.reviewFont ||
          !!insertion.cursor.value.fontInput?.step?.reviewRows,
      )
      if (compareState(after) !== compareState(insertion.observation)) {
        const conversionInputSent = insertion.conversionInputSent
        const removalInputSent = insertion.removalInputSent
        insertion = undefined
        return {
          after,
          stopped: true,
          ...(conversionInputSent && { conversionInputSent, rolledBack: false }),
          ...(removalInputSent && { removalInputSent }),
          reason: 'The previous observation no longer matches. Inspect the partial design.',
        }
      }
      if (place) chosen = { revision: after.revision, mode: 'text' }
      if (insertion.cursor.value.op === 'create_component_from_layer')
        refreshMenu(insertion.revision, after.revision)
      insertion.revision = after.revision
      return { after, finished: false, ...pendingInfo() }
    },
  )
  tool(
    'cancel_insert',
    'Forget the pending steps without changing or deleting layers already created.',
    { insertId: z.string().uuid() },
    async (a) => {
      if (insertion?.id !== a.insertId) throw Error('No matching insert')
      const removalInputSent = insertion.removalInputSent
      const conversionInputSent = insertion.conversionInputSent
      insertion = undefined
      chosen = undefined
      return {
        cancelled: true,
        existingLayersRetained: conversionInputSent || !removalInputSent,
        ...(conversionInputSent && { conversionInputSent, rolledBack: false }),
        ...(removalInputSent && { removalInputSent, rolledBack: false }),
      }
    },
  )
  for (const format of ['html', 'jsx']) {
    const legacy = z
      .object({
        ...guard,
        mode: z.enum(['patch-selection', 'insert', 'wrap-text']),
        reuse: z.object({ index: z.number().int(), name: plain, text: plain }).optional(),
        [format]: z.string().max(16384),
        expected: z.string().optional(),
        property: field.optional(),
      })
      .strict()
    const child = z
      .object({
        fileId: plain,
        targetNodeId: idSchema,
        inspectionId: z.string().uuid().optional(),
        mode: z.enum(['insert-children', 'replace']),
        [format]: z.string().max(16384),
      })
      .strict()
    tool(
      'write_' + format,
      'Pass fileId, targetNodeId, mode insert-children or replace, and static div, p, pre or span content. Use br or explicit newline strings and up to 256 printable ASCII characters including line breaks. Inline spans and u inside a p or span create one rich text node. Multiple siblings require a Flex parent. For replace inspect the original and its ordinary Flex parent first. Place new content inside that parent, verify it and approve removal separately at delete_replaced. Review each continue_insert. Returns checked rootNodeIds and refreshed parent reference. No slots. Legacy modes: insert on empty canvas, wrap-text or patch-selection.' +
        (windowsUnicode
          ? ' Single-line Unicode is enabled for ordinary text leaves. An empty first layer uses temporary 0 before native replacement. An interruption can leave partial content.'
          : '') +
        (format === 'jsx'
          ? ' For native StaticMeshGradient use its named @paper-design/shaders-react import on an empty selection. For a native instance use the JSX from list_components and return to Design. No instance props or slots.'
          : ''),
      {
        ...legacy.partial().shape,
        ...child.partial().shape,
        mode: z.enum(['patch-selection', 'insert', 'wrap-text', 'insert-children', 'replace']),
        slot: z.string().optional(),
        [format]: z.string().max(16384),
      },
      (args) => {
        const a = (['insert-children', 'replace'].includes(args.mode) ? child : legacy).parse(args)
        return a.mode !== 'patch-selection'
          ? startInsert(a, format)
          : act(a, (window, p) => {
              let item
              if (format === 'jsx' && !a.property) {
                if (
                  !p.node ||
                  p.fields.name ||
                  p.fields.pageName ||
                  p.node.textInEditor != null ||
                  Object.values(p.props).includes('－')
                )
                  throw Error('Select one layer')
                const { property, value } = inspectorPatch(a.jsx, !!p.fields.fontSize)
                if (
                  property === 'fill' &&
                  p.props.fillOpacity != null &&
                  parseFloat(p.props.fillOpacity) !== 100
                )
                  throw Error(
                    'Use get_style_plan or update_styles to check the fill and alpha together',
                  )
                item = { property, desired: validatedValue(property, value) }
              } else {
                const steps = plan(p, a[format], format)
                item = a.property
                  ? steps.find((step) => step.property === a.property)
                  : steps.length === 1
                    ? steps[0]
                    : null
                if (!item || item.action !== 'stage')
                  throw Error('Choose a pending property from get_style_plan')
              }
              const target = p.fields[item.property]
              if (!target || target.value !== a.expected)
                throw Error('Expected style does not match the inspector')
              return sky.set_value({ window, element_index: target.index, value: item.desired })
            })
      },
    )
  }
  tool(
    'get_jsx',
    'Read partial JSX by fileId and recently confirmed local nodeId. Use expandInstances for rendered layers. Inline readback IDs are source references only. Without nodeId, inspect selection or observedRoot.',
    {
      fileId: plain.optional(),
      nodeId: idSchema.optional(),
      ...history.shape,
      expandInstances: z.boolean().optional(),
      includeRootPositioning: z.boolean().optional(),
      styles: z.enum(['inline', 'tailwind']).optional(),
      observedRoot: z.object({ index: z.number().int(), name: plain }).optional(),
      asInstance: z
        .boolean()
        .optional()
        .describe(
          'Read a default component import for the selected instance with Components open.',
        ),
    },
    async (args) => {
      const { observedRoot, asInstance, nodeId, fileId } = args
      if (args.inspectionId) return history.query('get_jsx', args)
      const state = await read(),
        p = state.props
      if (fileId !== undefined && fileId !== state.file)
        throw Error('Open the requested file first')
      if (nodeId) {
        if (observedRoot || asInstance) throw Error('Choose nodeId or the selection-based options')
        return batchResult(
          'get_jsx',
          state,
          { ...args, nodeIds: [nodeId] },
          search.samples(state, { readInsert: true }),
          hierarchy.relations(state),
        )
      }
      if (args.expandInstances || args.includeRootPositioning || args.styles === 'tailwind')
        throw Error('Pass a confirmed nodeId to use these options')
      if (asInstance) {
        if (observedRoot) throw Error('Choose an observed subtree or an instance import')
        return { ...state, ...instanceJSX(state) }
      }
      if (observedRoot) {
        const tree = hierarchy.subtree(state, observedRoot)
        return { ...state, tree, ...observedJSX(tree) }
      }
      if (!p.width) throw Error('Select a layer')
      if (state.node?.shader) return { ...state, ...shaderJSX(state) }
      const style = observedStyle(p)
      if (state.node?.fullTextSelected && state.node.textInEditor != null) {
        if (ambiguousLines(state))
          throw Error(
            'Ambiguous spaces around a line break. Close the editor and use inspect_subtree to verify each line.',
          )
        if (state.node.underline === true) style.textDecoration = 'underline'
        if (/  |\n/.test(state.node.textInEditor)) style.whiteSpace = 'pre-wrap'
        return {
          ...state,
          partial: true,
          jsx:
            '<span style={' +
            JSON.stringify(style) +
            '}>{' +
            JSON.stringify(state.node.textInEditor) +
            '}</span>',
          coverage:
            'Selected body and visible properties. Mixed inline runs are not reconstructed.',
        }
      }
      return {
        ...state,
        partial: true,
        jsx: '<' + (p.fontSize ? 'span' : 'div') + ' style={' + JSON.stringify(style) + '} />',
      }
    },
  )
  const layerTool = registerLayerOps({
    tool,
    ranges,
    history,
    reviewed: () => last,
    guard,
    plain,
    read,
    act,
    refs,
    hierarchy,
    sky,
    search,
  })
  layerTool(
    'rename_nodes',
    { ...guard, expected: plain, name: plain },
    'Stage the selected layer name after begin_rename. Confirm with commit_field.',
    (a) =>
      act(a, (window, p) => {
        if (!p.fields.name || p.fields.name.value !== a.expected)
          throw Error('Name editor not active')
        return sky.set_value({ window, element_index: p.fields.name.index, value: a.name })
      }),
  )
  for (const [name, key] of Object.entries(actions)) {
    const nativeTool =
      name === 'duplicate_nodes'
        ? (name, description, schema, handler) => layerTool(name, schema, description, handler)
        : tool
    nativeTool(
      name,
      'One native Paper action. Inspect context and focus first. Re-read before further writes.',
      ['begin_text', 'duplicate_nodes'].includes(name)
        ? { ...guard, nodeId: idSchema.optional() }
        : guard,
      (a) =>
        act(a, (window, p) => {
          refs.requireNode(p, a.nodeId)
          if (
            ['begin_rename', 'duplicate_nodes', 'select_children', 'begin_text'].includes(name) &&
            (!p.props.width || p.fields.name)
          )
            throw Error('Select a single layer first')
          return sky.press_key({ window, key })
        }),
    )
  }
  layerTool(
    'move_nodes',
    {
      ...guard,
      nodeId: idSchema.optional(),
      direction: z.enum(['Left', 'Right', 'Up', 'Down']),
      large: z.boolean().optional(),
    },
    'Nudge selected free-position layer one step.',
    (a) =>
      act(a, (window, p) => {
        refs.requireNode(p, a.nodeId)
        if (!p.fields.x || !p.fields.y || p.fields.name)
          throw Error('A freely positioned selection is required')
        return sky.press_key({ window, key: (a.large ? 'Shift_L+' : '') + a.direction })
      }),
  )
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'paper-computer-use', version: '1.0.0' })
  await mcp.connect(serverTransport)
  await client.connect(clientTransport)
  return {
    client,
    inspectionPacket: history.packet,
    close: () => {
      activity.close()
      history.clear()
      return client.close()
    },
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args })
      if (result.isError) throw Error(result.content[0].text)
      if (name === 'get_guide') return result.content[0].text
      const data = JSON.parse(result.content[0].text)
      if (result.content[1]?.type === 'image') data.image = result.content[1]
      return data
    },
  }
}
