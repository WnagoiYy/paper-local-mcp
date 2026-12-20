import { z } from 'zod'
import { matchObserved, searchShape } from '../design/node-search.mjs'
import { observedStyle } from '../export/observed-markup.mjs'
import { paintFilters } from '../design/paint.mjs'
import { idSchema } from '../design/node-id.mjs'
import { ambiguousLines } from '../design/line-review.mjs'

const layout = (p) => JSON.stringify([p.file, p.page, p.layers.map((r) => [r.name, r.type])])
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y)
export function inspectedRow(p, i, at = Date.now()) {
  return {
    at,
    index: p.layers[i]?.index,
    anchor: p.addressHint,
    props: p.props,
    instance: p.components?.instance?.name,
    instanceDetails: p.components?.instance,
    kind: p.node?.kind,
    shader: p.node?.shader,
    imageFill: p.node?.imageFill,
    hasOverrides: !!p.components?.instance?.reset,
  }
}

// Only explicit confirmation can add a row. Never use a layer label as copy.
// Entries are observations, not authority to edit or to infer hidden descendants.
export function searchObservations(now = Date.now) {
  const seen = new Map()
  // Static module export may span a longer read-only inspection of the
  // hierarchy. Search, node reads and style preflight keep their shorter TTL.
  const recent = (sample) => sample && now() - sample.at <= 45000
  let signature, library, canvas, selected
  function observeLibrary(p) {
    const panel = p.components
    if (library && (p.file !== library.file || now() - library.at > 120000)) library = undefined
    if (!panel?.visible) return
    library = undefined
    if (!panel.menuOpen && !panel.filtered && panel.count === panel.visible.length)
      library = { file: p.file, at: now(), rows: panel.visible.filter((row) => row.componentId) }
  }
  function clear() {
    seen.clear()
    signature = undefined
    canvas = selected = undefined
  }
  function refresh(p) {
    if (p.fields.name) return
    const next = layout(p)
    if (signature !== next) clear()
    signature = next
    if (!p.node?.editorParts && p.node?.textInEditor == null && Array.isArray(p.text)) {
      if (canvas && !same(canvas, p.text)) seen.clear()
      canvas = p.text
    }
    for (const [i, r] of seen)
      if (now() - r.at > 120000 || r.index !== p.layers[i]?.index) seen.delete(i)
    const current = seen.get(selected)
    if (
      current &&
      !p.node?.editorParts &&
      p.node?.textInEditor == null &&
      (p.addressHint !== current.anchor ||
        !same(current.props, p.props) ||
        !same(current.shader?.props, p.node?.shader?.props) ||
        !same(current.imageFill, p.node?.imageFill) ||
        current.instance !== p.components?.instance?.name ||
        current.kind !== p.node?.kind ||
        !!p.components?.instance?.reset !== current.hasOverrides)
    )
      seen.delete(selected)
  }
  function observe(op, a, before, after, check, previous) {
    if (
      op === 'get_screenshot' &&
      a.nodeId &&
      before?.file === after.file &&
      before.page === after.page &&
      before.addressHint === after.addressHint &&
      same(before.props, after.props) &&
      same(before.layers, after.layers)
    ) {
      refresh(after)
      return
    }
    if (
      ![
        'select_layer',
        'select_node',
        'begin_rename',
        'cancel_field',
        'begin_text',
        'end_text',
        'select_parent',
      ].includes(op)
    )
      return clear()
    if (check?.matched === false) return clear()
    if (!['begin_text', 'end_text'].includes(op)) selected = undefined
    refresh(after)
    if (check?.matched) {
      const id = check.reference.nodeId,
        i = Number(id.split('.')[2])
      selected = i
      seen.set(i, { id, ...inspectedRow(after, i, now()) })
    }
    if (
      op === 'begin_text' &&
      previous &&
      before?.node?.kind === 'text' &&
      after.node?.kind === 'text' &&
      !ambiguousLines(after) &&
      layout(before) === layout(after) &&
      before.addressHint === after.addressHint &&
      same(before.props, after.props) &&
      typeof after.selectedText === 'string' &&
      after.node.textInEditor != null &&
      after.node.textInEditor === after.selectedText.replace(/\r\n/g, '\n')
    ) {
      const sample = seen.get(Number(previous.nodeId.split('.')[2]))
      if (sample?.id === previous.nodeId && same(sample.props, after.props)) {
        sample.text = after.node.textInEditor
        sample.underline = after.node.underline
      }
    }
  }
  function find(p, a, branches, links, current) {
    refresh(p)
    if (
      !p.page ||
      p.fields.name ||
      p.fields.pageName ||
      (a.fileId && a.fileId !== p.file) ||
      (!a.nodeId && a.pageId && a.pageId !== p.page)
    )
      throw Error('Open the requested file and page and close name editors before searching')
    const component =
      a.componentId && library?.rows.find((row) => row.componentId === a.componentId)
    if (a.componentId !== undefined && !component)
      throw Error(
        'Read the full Components list for this file, then use its unique local component ID within two minutes',
      )
    let scope
    if (a.nodeId || a.branch) {
      const root = a.nodeId
        ? p.layers[[...seen].find(([, r]) => r.id === a.nodeId && recent(r))?.[0]]
        : p.layers.find((r) => r.index === a.branch.index && r.name === a.branch.name)
      if (!root) throw Error('Recheck the search root on the visible page')
      scope = new Set([root.index])
      for (const row of p.layers) {
        if (!scope.has(row.index)) continue
        for (const link of links) if (link.parent.index === row.index) scope.add(link.child.index)
        for (const b of branches)
          if (b.parent.index === row.index)
            for (const child of b.visibleDescendants) scope.add(child.index)
      }
    }
    let rows = 0,
      inspected = 0,
      readText = 0
    const filters = paintFilters(a.filters)
    const nodes = [],
      layers = []
    for (const [i, row] of p.layers.entries()) {
      if (scope && !scope.has(row.index)) continue
      rows++
      const sample = seen.get(i)
      if (
        sample &&
        current?.nodeId === sample.id &&
        (!same(sample.props, p.props) || sample.instance !== p.components?.instance?.name)
      )
        seen.delete(i)
      const entry = recent(seen.get(i)) ? seen.get(i) : undefined
      if (entry) inspected++
      if (entry?.text != null) readText++
      if (component && entry?.instance !== component.name) continue
      const hit = matchObserved(
        { ...a, filters },
        {
          name: row.name,
          text: entry?.text,
          textRuns: entry?.textRuns,
          styles: entry && { ...observedStyle(entry.props, true), ...entry.reviewedFont },
        },
      )
      if (!hit) continue
      if (component) hit.matched.push({ instanceOf: component.componentId })
      layers.push(row)
      nodes.push({ ...row, id: entry?.id, observedAt: entry?.at, ...hit })
    }
    return {
      ...p,
      layers,
      nodes,
      total: nodes.length,
      ...(component && { instanceCount: nodes.length }),
      complete: false,
      coverage: { rows, inspected, readText, uninspected: rows - inspected, maxAgeMs: 45000 },
      scope: scope
        ? 'Root and previously observed visible descendants only'
        : 'Visible rows on the current page only',
    }
  }
  function libraryRows(fileId) {
    return library?.file === fileId && now() - library.at <= 120000 ? library.rows : []
  }
  function componentRow(fileId, componentId) {
    return libraryRows(fileId).find((row) => row.componentId === componentId)
  }
  function samples(p, { forExport = false, readInsert = false } = {}) {
    if (
      !p.file ||
      !p.page ||
      p.fields.name ||
      p.fields.pageName ||
      p.components?.menuOpen ||
      p.resourceTitle?.editing
    )
      throw Error('Open the target page and close menus and name editors')
    refresh(p)
    const rows = libraryRows(p.file)
    return [...seen]
      .filter(
        ([, s]) =>
          forExport ||
          recent(s) ||
          (readInsert &&
            [s.insertFinishedAt, s.inspectionFinishedAt].some(
              (at) => at != null && now() - at <= 45000,
            )),
      )
      .map(([pos, sample]) => ({
        ...sample,
        row: p.layers[pos],
        libraryEntry: sample.instance
          ? rows.find((row) => row.name === sample.instance)
          : undefined,
      }))
  }
  function rememberChecked(p, pos, sample, isSelected = false) {
    refresh(p)
    if (p.layers[pos]?.index === sample.index && now() - sample.at <= 120000) {
      seen.set(pos, sample)
      if (isSelected) selected = pos
    }
  }
  return {
    clear,
    observe,
    find,
    refresh,
    observeLibrary,
    componentRow,
    libraryRows,
    samples,
    rememberChecked,
  }
}
export function registerSearch({ tool, plain, read, refs, ranges, hierarchy, search, history }) {
  tool(
    'find_nodes',
    'Search visible rows by exact name or namePattern (*). AND textValue with style filters only for rows verified by select_layer, begin_rename, cancel_field within 45s. Use begin_text on a confirmed text row to observe copy. Inspect coverage. nodeId or branch scopes to known rows only.',
    {
      ...searchShape,
      ...history.shape,
      name: plain.optional(),
      fileId: plain.optional(),
      pageId: plain.optional(),
      nodeId: idSchema.optional(),
      componentId: plain.optional(),
      branch: z.object({ index: z.number().int(), name: plain }).optional(),
    },
    async (a) => {
      if (a.inspectionId) return history.query('find_nodes', a)
      const p = await read()
      return search.find(p, a, ranges.current(p), hierarchy.relations(p), refs.current(p))
    },
  )
}
