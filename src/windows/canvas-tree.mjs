import { createHash, randomUUID } from 'node:crypto'
import { matchCanvasRoot } from './canvas-selection.mjs'
import { z } from 'zod'
import { matchObserved } from '../design/node-search.mjs'
import { observedJSX } from '../export/observed-markup.mjs'
import { exportNodeModule } from '../export/node-module.mjs'
import { canvasScale, relativeBox, exportLayout } from './canvas-layout.mjs'

export const canvasId = z.string().regex(/^wc1\.[0-9a-f-]{36}$/)
export const canvasIds = z.array(canvasId).min(1).max(100)
const entries = z
  .array(
    z.object({
      key: z.string().min(1).max(512),
      parent: z.number().int().nonnegative().nullable(),
      role: z.enum(['Group', 'Text', 'Image']),
      text: z.string().max(16384).nullable(),
      offscreen: z.boolean(),
      screenBounds: z
        .object({
          x: z.number().finite(),
          y: z.number().finite(),
          width: z.number().finite().positive(),
          height: z.number().finite().positive(),
        })
        .nullish(),
      styles: z
        .object({
          fontFamily: z.string().max(256).optional(),
          fontSize: z
            .string()
            .regex(/^\d+(?:\.\d+)?px$/)
            .optional(),
          fontWeight: z
            .string()
            .regex(/^\d{1,4}$/)
            .optional(),
          fontStyle: z.enum(['normal', 'italic']).optional(),
          color: z
            .string()
            .regex(/^#[0-9a-f]{6}$/i)
            .optional(),
        })
        .strict()
        .nullish(),
    }),
  )
  .max(8192)
const scope =
  'Read-only desktop accessibility tree. Groups and text fragments may differ from Paper design nodes.'
export function canvasTree(now) {
  const sessions = new Map()
  function catalog(s, refresh = false, newSelection = false) {
    const { fileId, pageId } = s.data
    const prior = sessions.get(fileId)
    if (!s.canvas) {
      sessions.delete(fileId)
      return
    }
    const scale = canvasScale(s)
    const digest = createHash('sha256')
      .update(JSON.stringify([s.view.session, pageId, scale, s.cameraBounds, s.canvas]))
      .digest('hex')
    const reusable = prior && prior.digest === digest && prior.until > now()
    if (reusable && !newSelection) return prior
    sessions.delete(fileId)
    if (!refresh) return
    const list = entries.parse(s.canvas)
    const seen = new Set(),
      byId = new Map(),
      roots = [],
      nodes = []
    for (const [i, e] of list.entries()) {
      if (
        seen.has(e.key) ||
        (e.parent !== null && e.parent >= i) ||
        (e.role === 'Text') !== (e.text !== null)
      )
        throw Error('Invalid canvas structure')
      seen.add(e.key)
      const parent = nodes[e.parent]
      const id = 'wc1.' + randomUUID()
      const node = {
        id,
        nodeId: id,
        parentId: parent?.id ?? null,
        role: e.role,
        offscreen: e.offscreen,
        ...(e.screenBounds && { screenBounds: e.screenBounds }),
        ...(e.role === 'Text' && e.styles && { styles: e.styles }),
        readOnly: true,
        children: [],
        ...(e.text !== null && { textContent: e.text }),
      }
      nodes.push(node)
      const estimatedBounds = relativeBox(node, parent, scale)
      if (estimatedBounds) node.estimatedBounds = estimatedBounds
      byId.set(id, node)
      ;(parent ? parent.children : roots).push(node)
    }
    const batch = { fileId, pageId, digest, byId, nodes, roots, scale, until: now() + 45000 }
    // Retain the previous generation for callers still reading get_basic_info
    // references. Its original deadline never moves and changes drop both.
    if (reusable) batch.previous = { ...prior, previous: undefined }
    if (sessions.size >= 5) sessions.delete(sessions.keys().next().value)
    sessions.set(fileId, batch)
    return batch
  }
  function describe(node) {
    const { children, ...data } = node
    return { ...data, observedChildCount: children.length }
  }
  function info(s) {
    const b = catalog(s, true)
    if (!b) return { canvasAvailable: false }
    const fontFamilies = [
      ...new Set(b.nodes.map((n) => n.styles?.fontFamily).filter(Boolean)),
    ].sort()
    return {
      fontFamilies: fontFamilies.slice(0, 100),
      fontFamiliesTruncated: fontFamilies.length > 100,
      canvasAvailable: true,
      canvasScale: b.scale,
      canvasRoots: b.roots.slice(0, 100).map(describe),
      canvasRootCount: b.roots.length,
      canvasNodeCount: b.nodes.length,
      canvasBoundsCount: b.nodes.filter((n) => n.screenBounds).length,
      canvasTypographyCount: b.nodes.filter((n) => n.styles).length,
      canvasExpiresAt: b.until,
      canvasScope: scope,
    }
  }
  function read(s, a, method, inspector) {
    let b = catalog(s, method === 'get_font_family_info' || (method === 'find_nodes' && !a.nodeId))
    if (!b || a.fileId !== b.fileId || (a.pageId && a.pageId !== b.pageId))
      throw Error('Canvas unavailable or changed. Read get_basic_info again.')
    const requested = a.nodeId ?? a.nodeIds?.[0]
    if (requested && b.previous?.until > now() && b.previous.byId.has(requested)) b = b.previous
    const get = (id) => {
      const n = b.byId.get(id)
      if (!n) throw Error('Unknown canvas reference. Read get_basic_info again.')
      return n
    }
    const base = {
      fileId: b.fileId,
      pageId: b.pageId,
      complete: false,
      scope,
      canvasScale: b.scale,
      expiresAt: b.until,
    }
    if (method === 'get_screenshot') {
      const node = get(a.nodeId)
      if (node.offscreen || !node.screenBounds) throw Error('Canvas node is not visible')
      return {
        index: b.nodes.indexOf(node),
        box: node.screenBounds,
        unit: b.scale?.screenPixelsPerCssPixel,
      }
    }
    if (method === 'get_font_family_info') {
      const normalize = (name) => name.normalize('NFC').toLowerCase()
      const observedFamilies = Object.fromEntries(
        a.familyNames.map((name) => {
          const matches = b.nodes.filter(
            (n) => n.styles?.fontFamily && normalize(n.styles.fontFamily) === normalize(name),
          )
          const weights = [
            ...new Set(matches.map((n) => n.styles.fontWeight).filter(Boolean)),
          ].sort((x, y) => Number(x) - Number(y))
          return [
            name,
            {
              fragmentCount: matches.length,
              weights,
              nodeIds: matches.slice(0, 100).map((n) => n.id),
              truncated: matches.length > 100,
            },
          ]
        }),
      )
      return { ...base, observedFamilies }
    }
    if (method === 'find_nodes') {
      if (
        a.componentId !== undefined ||
        a.namePattern !== undefined ||
        (!a.filters?.length && a.textValue === undefined)
      )
        throw Error('Canvas search accepts textValue and typography filters')
      const all = a.nodeId ? [get(a.nodeId)] : [...b.roots],
        matches = []
      for (const node of all) {
        all.push(...node.children)
        if (node.role !== 'Text') continue
        const hit = matchObserved(a, { text: node.textContent, styles: node.styles ?? {} })
        if (hit) matches.push({ ...describe(node), ...hit })
      }
      return {
        ...base,
        nodes: matches.slice(0, 100),
        total: matches.length,
        truncated: matches.length > 100,
      }
    }
    if (method === 'get_jsx' || method === 'export_jsx') {
      if ((a.includeRootPositioning && !inspector) || a.expandInstances)
        throw Error('Canvas layout coordinates and component definitions are unavailable')
      let budget = 500
      const omittedAssetNodes = []
      const layout = exportLayout(a.estimateLayout === false ? undefined : b.scale)
      function convert(n, parent) {
        if (--budget < 0) throw Error('Choose a smaller canvas branch')
        if (n.role === 'Image') omittedAssetNodes.push(n.id)
        const style = { ...n.styles, ...layout.styles(n, parent) }
        if (
          style.fontFamily &&
          /[;{}<>\\\x00-\x1f]|(?:url|expression)\s*\(/i.test(style.fontFamily)
        )
          throw Error('Unsupported font name')
        if (n.role === 'Text') style.whiteSpace = 'pre-wrap'
        if (n.role === 'Text' && n.children.length) throw Error('Nested text ranges are ambiguous')
        return {
          id: n.id,
          row: { type: n.role === 'Text' ? 'text' : 'unknown', name: n.role },
          props: {},
          style,
          text: n.textContent,
          children: n.children.map((child) => convert(child, n)),
        }
      }
      const root = convert(get(a.nodeId))
      if (inspector) {
        if (inspector.layerName) root.row.name = inspector.layerName
        root.props = { x: inspector.x, y: inspector.y }
        // A fit-content parent collapses when all its children are absolute.
        const { width, height } = root.style
        Object.assign(root.style, inspector.style)
        if (width && height) Object.assign(root.style, { width, height })
      }
      const output =
        method === 'get_jsx'
          ? observedJSX(root, {
              layerNames: false,
              styles: a.styles,
              includeRootPositioning: a.includeRootPositioning,
            })
          : exportNodeModule(root, a.styles)
      return {
        ...output,
        ...base,
        nodeId: a.nodeId,
        omittedAssetNodes,
        layout: layout.report(),
        coverage:
          'Accessibility structure and typography. Estimated boxes are relative to the parent, subject to zoom rounding and clipping. No original canvas coordinates, fills, image bytes or component definitions.',
      }
    }
    const targets = a.nodeIds.map(get)
    if (method === 'get_computed_styles')
      return {
        ...base,
        nodes: targets.map((n) => ({
          nodeId: n.id,
          styles: n.styles ?? {},
          typographyAvailable: !!n.styles,
          screenBounds: n.screenBounds,
          estimatedBounds: n.estimatedBounds,
        })),
        units:
          'Screen pixels for screenBounds. Font sizes converted from accessibility points to CSS pixels.',
      }
    if (method === 'get_node_info') return { ...base, nodes: targets.map(describe) }
    const summary = method === 'get_tree_summary'
    let remaining = 500
    function visit(n, depth) {
      if (--remaining < 0) throw Error('Request fewer canvas nodes or a smaller depth')
      return {
        ...describe(n),
        ...(depth
          ? { children: n.children.map((c) => visit(c, depth - 1)) }
          : { depthLimited: !!n.children.length }),
      }
    }
    return {
      ...base,
      [summary ? 'summaries' : 'parents']: targets.map((n) =>
        visit(n, summary ? (a.depth ?? 3) : 1),
      ),
    }
  }
  function selection(s, newSelection = false) {
    const batch = catalog(s, true, newSelection)
    if (batch) return matchCanvasRoot(batch, s.cameraBounds, s.data.props)
  }
  return { info, read, selection }
}
