import { z } from 'zod'
import { idSchema } from '../design/node-id.mjs'
import { observedStyle, observedJSX } from '../export/observed-markup.mjs'
import { shaderJSX } from '../design/shader.mjs'
import { exportNodeModule } from '../export/node-module.mjs'
import { faceStyle, fontReview } from './font-edit.mjs'

const limits = {
  get_node_info: 100,
  get_computed_styles: 100,
  get_children: 50,
  get_tree_summary: 20,
}
const number = (s) => (/^-?\d+(?:\.\d+)?$/.test(s ?? '') ? Number(s) : null)
const label = (s) => JSON.stringify(s)
function details(sample) {
  const { id, row, props, kind, instance, hasOverrides, at, text } = sample
  return {
    id,
    name: row.name,
    componentType: instance
      ? 'Instance'
      : kind === 'text'
        ? 'Text'
        : kind === 'shader'
          ? 'Shader'
          : 'unknown',
    ...(instance && {
      instanceOf: instance,
      componentId: sample.libraryEntry?.componentId,
      hasOverrides,
    }),
    textContent: text,
    ...(sample.lineSelectionVerified && { lineSelectionVerified: true }),
    textRuns: sample.textRuns,
    width: number(props.width),
    height: number(props.height),
    x: number(props.x),
    y: number(props.y),
    worldX: null,
    worldY: null,
    visible: null,
    observedAt: at,
    childIds: [],
    complete: false,
  }
}
function line(n) {
  const body = Array.from(n.textContent ?? '')
  return [
    n.componentType,
    label(n.name),
    n.id,
    (n.width ?? '?') + ' × ' + (n.height ?? '?'),
    n.instanceOf ? '[instance of ' + label(n.instanceOf) + ']' : '',
    n.hasOverrides ? '[override]' : '',
    n.textContent != null
      ? label(body.slice(0, 60).join('')) + (body.length > 60 ? '...' : '')
      : '',
  ]
    .filter(Boolean)
    .join(' ')
}
function describeStyles({ props: p, underline, text, reviewedFont }, includeDefaults = false) {
  const style = { ...observedStyle(p, includeDefaults), ...reviewedFont }
  for (const k of ['width', 'height']) if (p[k] === 'Fit') style[k] = 'fit-content'
  if (p.gap != null && style.gap != null) style.display = 'flex'
  if (underline === true) style.textDecoration = 'underline'
  if (text?.includes('\n') || text?.includes('  ')) style.whiteSpace = 'pre-wrap'
  return style
}

function nodeMarkup(byId, root, args, module = false) {
  const { sample } = byId.get(root.id)
  if (sample.shader && !module)
    return {
      ...shaderJSX({ node: { shader: sample.shader }, props: sample.props }),
      observedAt: { [root.id]: sample.at },
    }
  if (sample.instance && !args.expandInstances && !module) {
    if (!sample.libraryEntry?.jsx || sample.hasOverrides)
      throw Error(
        'Inspect the full Components library before checking a default instance or use expandInstances to inspect rendered layers',
      )
    return {
      jsx: sample.libraryEntry.jsx,
      componentId: sample.libraryEntry.componentId,
      partial: true,
      observedAt: { [root.id]: sample.at },
      coverage: 'Default instance import. No props or slots recovered.',
    }
  }
  let count = 0
  const observedAt = {}
  function tree(id, depth) {
    if (++count > 1000 || depth > 48) throw Error('Read a smaller subtree')
    const { sample: s, node: n } = byId.get(id)
    if (n.missingChildren?.length)
      throw Error(
        'Recheck expired or uninspected children of ' +
          label(n.name) +
          ': ' +
          n.missingChildren.map(label).join(', '),
      )
    if (s.shader && (!module || n.childIds.length))
      throw Error('Read the nested shader separately by its nodeId')
    if (s.instance && !args.expandInstances && !module)
      throw Error('Use expandInstances to read nested instances as layers')
    if (s.instance && !n.childIds.length)
      throw Error('Check the instance children before expanding')
    if (s.kind === 'text' && n.childIds.length)
      throw Error('Recheck conflicting text and parent observations')
    if (s.kind === 'text' && s.text == null)
      throw Error('Read the full text with begin_text after a confirmed selection')
    observedAt[id] = s.at
    return {
      id,
      row: { ...s.row, type: s.kind === 'text' ? 'text' : s.row.type },
      props: s.props,
      style: describeStyles(s),
      shader: s.shader,
      instance: s.instance,
      libraryEntry: s.libraryEntry,
      hasOverrides: s.hasOverrides,
      imageFill: s.imageFill,
      text: s.text,
      textRuns: s.textRuns,
      children: n.childIds.map((child) => tree(child, depth + 1)),
    }
  }
  const value = tree(root.id, 0)
  if (module) {
    if (args.componentName) value.row.name = args.componentName
    return { ...exportNodeModule(value, args.styles, args), observedAt }
  }
  return {
    ...observedJSX(value, {
      styles: args.styles,
      includeRootPositioning: args.includeRootPositioning,
    }),
    observedAt,
    positionSource: args.includeRootPositioning
      ? 'inspector coordinates, relative to the parent'
      : undefined,
  }
}

// A batch is a read-only join of recent, individually checked rows with
// confirmed direct edges. Disclosure ranges alone never create parents.
export function batchResult(method, state, args, samples, links) {
  const result = readBatch(method, state, args, samples, links)
  // Limit snapshot metadata to rows actually returned, including children
  // traversed while generating markup or tree summaries.
  const returned = new Set(Object.keys(result.observedAt ?? {}))
  for (const n of result.nodes ?? result.parents ?? []) {
    returned.add(n.id)
    for (const child of n.children ?? []) returned.add(child.id)
  }
  const snapshots = samples.filter(
    (s) => returned.has(s.id) && s.insertFinishedAt && Date.now() - s.at > 45000,
  )
  if (snapshots.length) {
    result.maxAgeMs = 120000
    result.insertSnapshots = snapshots.map((s) => ({
      id: s.id,
      observedAt: s.at,
      finishedAt: s.insertFinishedAt,
    }))
  }
  const inspected = samples.filter(
    (s) => returned.has(s.id) && s.inspectionFinishedAt && Date.now() - s.at > 45000,
  )
  if (inspected.length) {
    result.maxAgeMs = 120000
    result.inspectionSnapshots = inspected.map((s) => ({
      id: s.id,
      observedAt: s.at,
      finishedAt: s.inspectionFinishedAt,
    }))
  }
  return result
}
function readBatch(method, state, args, samples, links) {
  const ids = [...new Set(args.nodeIds)]
  const byId = new Map(),
    byIndex = new Map()
  for (const sample of samples) {
    const n = details(sample)
    byId.set(n.id, { node: n, sample })
    byIndex.set(sample.row.index, n)
  }
  const nodes = [],
    notFound = []
  for (const id of ids) {
    const n = byId.get(id)?.node
    if (n) nodes.push(n)
    else notFound.push(id)
  }
  if (!nodes.length)
    throw Error(
      'No requested local references have fresh observations on this page. Confirm each row again.',
    )
  const result = {
    file: state.file,
    page: state.page,
    revision: state.revision,
    fileId: state.file,
    pageId: state.page,
    source: 'Paper Desktop UI',
    scope:
      'Recent local observations only. Missing references may be uninspected or expired. Unknown values and hidden children are omitted or null.',
    maxAgeMs: method === 'export_jsx' ? 120000 : 45000,
    complete: false,
    notFound,
  }
  if (method === 'get_computed_styles') {
    const runs = nodes.filter((n) => n.textRuns?.length)
    const reviewed = nodes.filter((n) => byId.get(n.id).sample.reviewedFont).map((n) => n.id)
    return {
      ...result,
      ...(reviewed.length
        ? { fontReview: { nodeIds: reviewed, source: 'Inspector screenshot reviewed by caller' } }
        : {}),
      ...(runs.length ? { textRuns: Object.fromEntries(runs.map((n) => [n.id, n.textRuns])) } : {}),
      styles: Object.fromEntries(
        nodes.map((n) => [n.id, describeStyles(byId.get(n.id).sample, true)]),
      ),
      observedAt: Object.fromEntries(nodes.map((n) => [n.id, n.observedAt])),
    }
  }
  for (const edge of links) {
    const parent = byIndex.get(edge.parent.index),
      child = byIndex.get(edge.child.index)
    if (parent && parent.name === edge.parent.name && (!child || child.name !== edge.child.name))
      (parent.missingChildren ??= []).push(edge.child.name)
    if (
      !parent ||
      !child ||
      parent.name !== edge.parent.name ||
      child.name !== edge.child.name ||
      child.parentId ||
      Number(parent.id.split('.')[2]) >= Number(child.id.split('.')[2])
    )
      continue
    parent.childIds.push(child.id)
    child.parentId = parent.id
  }
  if (method === 'get_jsx' || method === 'export_jsx')
    return {
      ...result,
      nodeId: nodes[0].id,
      ...nodeMarkup(byId, nodes[0], args, method === 'export_jsx'),
    }
  if (method === 'get_tree_summary') {
    const depth = args.depth ?? 3
    let count = 0
    const summaries = [],
      observedAt = {}
    for (const root of nodes) {
      if (count >= 1000) {
        result.truncated = true
        break
      }
      const lines = []
      function visit(n, d) {
        if (count >= 1000) {
          result.truncated = true
          return
        }
        count++
        observedAt[n.id] = n.observedAt
        const hint =
          d === depth && n.childIds.length ? ' [' + n.childIds.length + ' observed children]' : ''
        lines.push('  '.repeat(d) + line(n) + hint)
        if (d < depth) for (const id of n.childIds) visit(byId.get(id).node, d + 1)
      }
      visit(root, 0)
      summaries.push({ id: root.id, summary: lines.join('\n') })
    }
    return { ...result, summaries, depth, count, observedAt }
  }
  let remaining = 500
  const items = nodes.map((n) => {
    const childIds = n.childIds.slice(0, remaining)
    remaining -= childIds.length
    if (childIds.length < n.childIds.length) result.truncated = true
    const info = { ...n, childIds, observedChildCount: n.childIds.length }
    if (method === 'get_children') {
      info.children = childIds.map((id) => {
        const { childIds, ...child } = byId.get(id).node
        return { ...child, observedChildCount: childIds.length }
      })
    }
    return info
  })
  return method === 'get_children' ? { ...result, parents: items } : { ...result, nodes: items }
}

// Component IDs refer to the checked library, not a named row. A matching
// rendered instance is evidence for static output only, never source code.
export function exportLibraryComponent(state, a, samples, links, resolveLink) {
  verifyScope(state, a)
  if (!a.fileId || !a.componentId) throw Error('Use fileId and componentId together')
  const roots = new Set(links.map((edge) => edge.parent.index))
  const candidates = samples.filter(
    (s) =>
      s.libraryEntry?.componentId === a.componentId &&
      s.instance === s.libraryEntry.name &&
      s.hasOverrides === false &&
      roots.has(s.row.index) &&
      (!a.observedRoot ||
        (s.row.index === a.observedRoot.index && s.row.name === a.observedRoot.name)),
  )
  if (candidates.length !== 1)
    throw Error(
      'Inspect the full library and one unchanged instance with its children. For repeated instances pass observedRoot.',
    )
  const root = candidates[0]
  const exported = batchResult(
    'export_jsx',
    state,
    { nodeIds: [root.id], componentName: root.instance, resolveLink },
    samples,
    links,
  )
  if (exported.renderedInstances.length)
    throw Error(
      'A nested override was observed. Use export_jsx for this specific instance instead.',
    )
  return {
    ...exported,
    componentId: a.componentId,
    componentName: root.instance,
    observedRoot: root.row,
    definitionAvailable: false,
    originalExportKind: null,
    source: 'observed-instance',
    scope:
      'Reconstructed using one observed instance. The original Paper definition is unavailable. A verified local project link can supply the export kind.',
  }
}

function verifyScope(state, a) {
  if (
    (a.fileId !== undefined && a.fileId !== state.file) ||
    (a.pageId !== undefined && a.pageId !== state.page)
  )
    throw Error('The requested file or page is not active')
}
// A visible family and face can be transcribed from the inspector. There is
// no accessibility value for either button. Do not upgrade this observation
// to a programmatic measurement or extend the original row's lifetime.
function recordFont(a, previous, p, refs, search) {
  const { family, style, screenshotRevision } = a.observedFont
  const face = faceStyle(style)
  if (!face || /^(mixed|multiple|various)$/i.test(family))
    throw Error('Read a single family and a recognized face from the inspector')
  const id = a.nodeIds?.[0]
  if (
    !a.fileId ||
    a.nodeId ||
    a.nodeIds?.length !== 1 ||
    !previous?.state.screenshots?.[0]?.id ||
    previous.revision !== screenshotRevision ||
    Date.now() - previous.time > 45000 ||
    p.node?.kind !== 'text' ||
    !p.panels?.familyButton ||
    !p.panels?.fontButton ||
    JSON.stringify(previous.parsed.text) !== JSON.stringify(p.text)
  )
    throw Error('Use a fresh window screenshot for one confirmed text node')
  refs.requireNode(previous.parsed, id)
  refs.requireNode(p, id)
  const sample = search.samples(p).find((s) => s.id === id)
  if (!sample) throw Error('Confirm the selected text again before recording fonts')
  const reviewedFont = { fontFamily: family, ...face }
  search.rememberChecked(p, Number(id.split('.')[2]), { ...sample, reviewedFont }, true)
}
export function registerNodeReads({
  tool,
  plain,
  read,
  refs,
  hierarchy,
  search,
  history,
  reviewed,
}) {
  const target = { fileId: plain.optional(), pageId: plain.optional() }
  for (const method of ['get_basic_info', 'get_selection']) {
    tool(
      method,
      'Read the active file and page. Optional fileId and pageId must match the foreground editor.',
      target,
      async (a) => {
        const state = await read()
        verifyScope(state, a)
        return {
          ...state,
          fileId: state.file,
          pageId: state.page,
          visibleRowCount: state.layers.length,
        }
      },
    )
  }
  const descriptions = {
    get_node_info:
      'Observe selected layer or batch-read recently inspected nodes. Text content requires begin_text after confirmation.',
    get_computed_styles:
      'Read visible inspector fields or batch CSS values. For the confirmed selected text, optionally call get_screenshot with no arguments, then supply fileId, one node in nodeIds and observedFont {screenshotRevision,family,style} from the visible inspector. Never guess mixed or hidden labels. The returned fontReview indicates visual provenance.',
    get_children:
      'List checked direct edges only, by parent IDs or exact row name and index. Never infer an empty container from a missing edge.',
    get_tree_summary:
      'Observe visible layers or summarize confirmed subtrees by local IDs. depth defaults to 3, up to 10.',
  }
  for (const [method, max] of Object.entries(limits)) {
    const single =
      method === 'get_children'
        ? { name: plain.optional(), index: z.number().int().optional() }
        : method === 'get_tree_summary'
          ? { depth: z.number().int().min(0).max(10).optional() }
          : { nodeId: idSchema.optional() }
    tool(
      method,
      descriptions[method] +
        ' Pass fileId and up to ' +
        max +
        ' local nodeIds. Use inspect_subtree to collect text and relationships. For 45s after insertion or inspection, read-only results can include observations up to 120s old. Check timestamps.',
      {
        ...target,
        ...single,
        ...(method === 'get_computed_styles' && {
          observedFont: fontReview
            .required()
            .extend({ screenshotRevision: z.number().int().positive() })
            .optional(),
        }),
        ...history.shape,
        nodeIds: z.array(idSchema).min(1).max(max).optional(),
      },
      async (a) => {
        if (a.inspectionId && a.observedFont)
          throw Error('Cannot apply a live font to a historical inspection')
        if (a.inspectionId) return history.query(method, a)
        const previous = a.observedFont && reviewed()
        const p = await read()
        verifyScope(p, a)
        if (a.observedFont) recordFont(a, previous, p, refs, search)
        if (a.nodeIds) {
          if (a.nodeId || a.index !== undefined || a.name)
            throw Error('Choose either nodeIds or a single target')
          return batchResult(
            method,
            p,
            a,
            search.samples(p, { readInsert: true }),
            hierarchy.relations(p),
          )
        }
        if (method === 'get_children') {
          const parent = p.layers.find((r) => r.index === a.index && r.name === a.name)
          if (!parent) throw Error('Recheck the parent row')
          const links = hierarchy.relations(p).filter((e) => e.parent.index === a.index)
          return {
            ...p,
            parent,
            children: links.map((e) => e.child),
            complete: false,
            coverage:
              'Only relationships confirmed in this session within the last two minutes. Hidden descendants not inferred.',
          }
        }
        if (a.depth != null) throw Error('Pass nodeIds to request a subtree depth')
        refs.requireNode(p, a.nodeId)
        if (method === 'get_node_info' && !p.node)
          throw Error('Select a layer with visible properties')
        return p
      },
    )
  }
}
