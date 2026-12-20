import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { idSchema } from '../design/node-id.mjs'
import { inspectedRow } from './desktop-search.mjs'
import { batchResult } from './desktop-batch.mjs'
import { matchObserved } from '../design/node-search.mjs'
import { paintFilters } from '../design/paint.mjs'
import { readRuns } from '../design/rich-text.mjs'
import { ambiguousLines, physicalLines } from '../design/line-review.mjs'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function check(ok, msg) {
  if (!ok) throw Error(msg)
}
const ready = (p) =>
  p.file &&
  p.page &&
  p.pages?.length &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.node?.editorParts &&
  p.node?.textInEditor == null &&
  !p.components?.menuOpen &&
  !p.components?.visible &&
  !p.resourceTitle?.editing &&
  !p.panels?.theme &&
  !p.comments &&
  !p.shaderGallery
const evidence = (p) => [
  p.file,
  p.page,
  p.layers,
  p.props,
  p.fields,
  p.node,
  p.addressHint,
  p.selectedText,
  p.text,
  p.components,
  p.resourceTitle,
  p.panels,
  p.comments,
  p.editingLayerOffset,
  p.shaderGallery,
]
function rowIndex(p, row) {
  const i = p.layers.findIndex((r) => r.index === row.index && r.name === row.name)
  check(i >= 0, 'Inspect the current layer list again')
  return i
}

export function inspectionRange(p, args, refs, branches) {
  check(args.fileId === p.file && ready(p), 'Open the requested file in Design and close editors')
  check(!!args.nodeId !== !!args.root, 'Supply either a checked nodeId or a visible root row')
  check(new Set(p.layers.map((r) => r.index)).size === p.layers.length, 'Ambiguous layer indexes')
  const first = rowIndex(p, args.root ?? refs.resolve(p, args))
  const root = p.layers[first]
  const range = branches.find((b) => b.parent.index === root.index)
  let last, source
  if (args.through) {
    last = rowIndex(p, args.through)
    source = 'reviewed rows'
    check(
      !range || last <= first + range.visibleDescendants.length,
      'Last row outside the observed branch',
    )
  } else if (range?.visibleDescendants.length) {
    last = first + range.visibleDescendants.length
    check(same(p.layers.slice(first + 1, last + 1), range.visibleDescendants), 'Branch changed')
    source = 'expanded rows'
  } else {
    last = first
    source = 'single row'
  }
  check(
    last >= first && last - first < 100 && (last === first || root.type !== 'text'),
    'Choose a contiguous range of up to 100 rows under a single root',
  )
  return { first, last, source }
}

// A range only proposes rows. Each leaf is visited from the bottom up.
// A native parent selection and a checked name editor must prove each edge.
export function* inspectRows(start, range, options, refs) {
  const { first, last } = range
  const entries = start.layers.map(() => ({}))
  let p = start,
    proof,
    steps = 0,
    checked = 0,
    parents = 0
  function* send(op, details = {}) {
    const before = p
    p = yield { op, ...details, checked, parents }
    steps++
    check(
      p.file === start.file &&
        p.page === start.page &&
        !p.comments &&
        !p.fields.pageName &&
        !p.components?.menuOpen &&
        !p.resourceTitle?.editing,
      'Page or editor context changed',
    )
    return before
  }
  function idle() {
    check(
      ready(p) && p.node && same(p.text, start.text) && !Object.values(p.props).includes('－'),
      'Unexpected selection, editor or canvas change',
    )
  }
  function* identify(i, child) {
    idle()
    const base = yield* send('begin_rename', { name: i == null ? undefined : p.layers[i].name })
    check(p.fields.name, 'Expected a layer name editor')
    const opened = p
    const pos = p.editingLayerOffset
    // Close a genuine name editor without typing, even on an unexpected row.
    yield* send('cancel_field', { name: p.fields.name.value })
    idle()
    check(
      Number.isInteger(pos) && pos >= first && pos <= last && (i == null ? pos < child : i === pos),
      'The selected row or parent is outside the requested branch',
    )
    const expected = (pos === first && options.nodeId) || entries[pos].observation?.id
    refs.expectRow(base, pos, expected)
    const seen = refs.observe('begin_rename', { revision: base.revision }, base, opened)
    check(seen?.next === 'cancel_field', 'Could not confirm the selected name and row position')
    proof = refs.observe('cancel_field', { revision: opened.revision }, opened, p)
    check(proof?.matched, 'Node address or inspector changed during confirmation')
    return pos
  }
  function* capture(i) {
    const id = proof.reference.nodeId
    const old = entries[i].observation
    if (p.node.kind === 'text') {
      const before = yield* send('begin_text', { name: p.layers[i].name })
      const body = p
      check(body.node?.editorParts, 'Expected a text editor')
      let textRuns, verifiedLines
      if (ambiguousLines(body)) {
        const reader = physicalLines(body)
        let cursor = reader.next()
        while (!cursor.done) {
          const { args, key } = cursor.value
          yield* send('select_text', { movement: args.action, line: args.line, key })
          cursor = reader.next(p)
        }
        verifiedLines = cursor.value
      } else if (
        options.readTextStyles &&
        body.node.editorParts.length > 1 &&
        body.node.fullTextSelected
      ) {
        const reader = readRuns(body, body.node.textInEditor)
        let cursor = reader.next()
        while (!cursor.done) {
          const { op, key, ...details } = cursor.value
          yield* send('select_text', { movement: op, key, ...details })
          check(
            p.node?.editorParts &&
              p.addressHint === before.addressHint &&
              same(p.layers, before.layers) &&
              same(p.node.editorParts, body.node.editorParts),
            'Text or layer changed during inline inspection',
          )
          cursor = reader.next(p)
        }
        textRuns = cursor.value.styles
      }
      yield* send('end_text', { name: before.layers[i].name })
      idle()
      check(
        body.node.fullTextSelected &&
          typeof body.node.textInEditor === 'string' &&
          body.node.textInEditor === (body.selectedText ?? '').replaceAll('\r\n', '\n') &&
          body.addressHint === before.addressHint &&
          p.addressHint === before.addressHint &&
          same(body.layers, before.layers) &&
          same(p.layers, before.layers) &&
          same(p.props, before.props) &&
          p.node.kind === 'text',
        'Could not verify the entire text and selection',
      )
      entries[i].observation = {
        ...inspectedRow(p, i),
        id,
        text: verifiedLines ?? body.node.textInEditor,
        ...(verifiedLines && { lineSelectionVerified: true }),
        textRuns,
        underline: body.node.underline,
      }
      proof = undefined
    } else {
      check(p.layers[i].type !== 'text', 'Expected a text inspector for this row')
      entries[i].observation = { ...inspectedRow(p, i), id }
    }
    if (old) {
      // Instance menu buttons and the name field may acquire new UI indexes.
      const stable = ({ id, props, kind, instance, hasOverrides, shader, imageFill }) => [
        id,
        props,
        kind,
        instance,
        hasOverrides,
        shader?.props,
        imageFill,
      ]
      check(
        same(stable(old), stable(entries[i].observation)),
        'Repeated inspection of this parent disagreed',
      )
    } else checked++
  }
  for (let i = last; i >= first; i--) {
    if (entries[i].observation) continue
    const row = p.layers[i]
    const before = yield* send('select_layer', { index: row.index, name: row.name })
    check(same(before.layers, p.layers), 'Layer list changed during selection')
    yield* identify(i)
    yield* capture(i)
    let child = i
    while (child > first && !entries[child].parent) {
      const base = yield* send('select_parent', { childName: p.layers[child].name })
      check(
        same(p.layers, base.layers) && p.node?.kind !== 'text',
        'Native parent was not a container',
      )
      const parent = yield* identify(undefined, child)
      yield* capture(parent)
      entries[child].parent = entries[parent]
      entries[child].parentCheckedAt = Date.now()
      parents++
      child = parent
    }
  }
  const branch = entries.slice(first, last + 1)
  const links = []
  const samples = branch.map((r, j) => {
    const i = j + first,
      row = p.layers[i],
      sample = r.observation
    check(
      sample && row.index === sample.index && (!j || r.parent),
      'A row was not verified or changed during inspection',
    )
    if (j) {
      const ancestor = entries.indexOf(r.parent)
      check(ancestor >= first && ancestor < i, 'Unverified parent')
      links.push({ parent: p.layers[ancestor], child: row, observedAt: r.parentCheckedAt })
    }
    return {
      ...sample,
      ...(j === 0 && range.source === 'expanded rows' && { expandedEnd: true }),
      row,
      libraryEntry: options.library?.find((c) => c.name === sample.instance),
    }
  })
  const ids = samples.map((s) => s.id),
    rootNodeId = ids[0]
  const read = (method, nodeIds = ids) =>
    batchResult(method, p, { ...options, nodeIds }, samples, links)
  const snapshot = {
    scope: 'Visible rows inspected at different times. Hidden children are not counted.',
    finishedAt: Date.now(),
    nodes: read('get_node_info').nodes,
    ...(options.readTextStyles &&
      samples.some((s) => s.lineSelectionVerified) && {
        inlineStylesUnavailable: samples.filter((s) => s.lineSelectionVerified).map((s) => s.id),
      }),
    styles: read('get_computed_styles').styles,
    summaries: read('get_tree_summary', [rootNodeId]).summaries,
    relations: links.map((l, i) => ({
      childId: ids[i + 1],
      parentId: ids[p.layers.indexOf(l.parent) - first],
      observedAt: l.observedAt,
    })),
  }
  try {
    const jsx = read('get_jsx', [rootNodeId])
    snapshot.jsx = jsx.jsx
    snapshot.inferredDirections = jsx.inferredDirections
    snapshot.unknownDirections = jsx.unknownDirections
  } catch (error) {
    snapshot.jsxUnavailable = error.message
  }
  return {
    entries,
    samples,
    links,
    report: {
      rootNodeId,
      snapshot,
      verifiedRange: true,
      complete: false,
      steps,
      checked,
      parents,
      nodeCheck: proof,
      affectsSelection: true,
    },
  }
}

// Explicit historical reads never touch the foreground window or renew live references.
export function inspectionHistory() {
  const recent = new Map()
  const shape = {
    inspectionId: z
      .string()
      .uuid()
      .optional()
      .describe(
        'Use fileId and a completed inspectionId for a historical read of the recorded rows only. No live selection or revision. Last four inspections in this session.',
      ),
  }
  function save(id, p, { samples, links, report }) {
    recent.set(id, { file: p.file, page: p.page, samples, links, snapshot: report.snapshot })
    if (recent.size > 4) recent.delete(recent.keys().next().value)
  }
  function query(method, a) {
    const snap = recent.get(a.inspectionId)
    check(
      snap && snap.file === a.fileId && (a.pageId == null || a.pageId === snap.page),
      'Use fileId and a matching completed inspection from this session',
    )
    const { file, page, snapshot, samples, links } = snap
    const info = {
      file,
      page,
      fileId: file,
      pageId: page,
      inspectionId: a.inspectionId,
      source: 'Paper Desktop inspection snapshot',
      scope: snapshot.scope,
      finishedAt: snapshot.finishedAt,
      historical: true,
      complete: false,
    }
    if (method === 'find_nodes') {
      const query = { ...a, filters: paintFilters(a.filters) }
      check(!a.branch, 'Use a nodeId to scope snapshot searches')
      const ids = new Set(a.nodeId ? [a.nodeId] : snapshot.nodes.map((n) => n.id))
      check(
        !a.nodeId || snapshot.nodes.some((n) => n.id === a.nodeId),
        'Root is outside this inspection',
      )
      const nodes = []
      let rows = 0,
        readText = 0
      if (a.componentId)
        check(
          snapshot.nodes.some((n) => n.componentId === a.componentId),
          'No matching component reference was captured during this inspection',
        )
      for (const n of snapshot.nodes) {
        if (!ids.has(n.id)) continue
        rows++
        for (const id of n.childIds) ids.add(id)
        if (n.textContent != null) readText++
        if (a.componentId && a.componentId !== n.componentId) continue
        const hit = matchObserved(query, {
          name: n.name,
          text: n.textContent,
          styles: snapshot.styles[n.id],
          textRuns: n.textRuns,
        })
        if (!hit) continue
        if (a.componentId) hit.matched.push({ instanceOf: a.componentId })
        nodes.push({ id: n.id, name: n.name, observedAt: n.observedAt, ...hit })
      }
      return {
        ...info,
        nodes,
        total: nodes.length,
        coverage: { rows, inspected: rows, readText, uninspected: 0 },
      }
    }
    const single = method === 'get_jsx' || method === 'export_jsx'
    check(
      single
        ? a.nodeId && !a.observedRoot && !a.asInstance && !a.exportId
        : a.nodeIds && !a.nodeId && a.index == null && !a.name,
      'Use explicit node references for snapshot reads',
    )
    const args = {
      ...a,
      nodeIds: single ? [a.nodeId] : a.nodeIds,
      expandInstances: a.expandInstances ?? true,
    }
    const { maxAgeMs, revision, ...result } = batchResult(
      method,
      { file, page },
      args,
      samples,
      links,
    )
    return { ...result, ...info }
  }
  function packet(inspectionId) {
    const saved = recent.get(inspectionId)
    check(saved, 'Use a completed inspection from this session')
    const { file, page, samples, snapshot } = saved
    const parents = new Map(snapshot.relations.map((e) => [e.childId, e.parentId]))
    // Never move window handles, screenshots, browser URLs, UIA indexes or editor state.
    const rows = samples.map((s) => ({
      id: s.id,
      parentId: parents.get(s.id),
      expandedEnd: s.expandedEnd,
      name: s.row.name,
      at: s.at,
      kind: s.shader ? 'shader' : s.kind,
      shader: s.shader && { type: s.shader.type, props: s.shader.props, editing: s.shader.editing },
      props: s.props,
      text: s.text,
      textRuns: s.textRuns,
      lineSelectionVerified: s.lineSelectionVerified,
      underline: s.underline,
      instance: s.instance,
      hasOverrides: s.hasOverrides,
      componentId: s.libraryEntry?.componentId,
      imageFill: s.imageFill ? true : undefined,
    }))
    return JSON.parse(
      JSON.stringify({
        version: 1,
        inspectionId,
        fileId: file,
        pageId: page,
        finishedAt: snapshot.finishedAt,
        rows,
      }),
    )
  }
  // A historical row supplies preconditions only. Resolve the current row
  // from the full layout, never from the old accessibility element index.
  function targets(inspectionId, p, ids, refs) {
    const saved = recent.get(inspectionId)
    check(
      saved && saved.file === p.file && saved.page === p.page,
      'Use a matching inspection from this desktop session',
    )
    return [...new Set(ids)].map((nodeId) => {
      const sample = saved.samples.find((s) => s.id === nodeId)
      check(sample, 'Target outside this inspection')
      const row = refs.resolve(p, { nodeId })
      check(row.name === sample.row.name && row.type === sample.row.type, 'Inspected layer changed')
      return { ...sample, row, index: row.index }
    })
  }
  return {
    query,
    shape,
    save,
    packet,
    targets,
    clear: () => recent.clear(),
    remove: (id) => recent.delete(id),
  }
}

const keys = {
  begin_rename: 'Control_L+r',
  cancel_field: 'Escape',
  begin_text: 'Return',
  end_text: 'Escape',
  select_parent: 'Escape',
}
export function inspectionInput(sky, window, p, action) {
  if (action.op === 'select_layer') {
    check(
      ready(p) && p.layers.some((r) => r.index === action.index && r.name === action.name),
      'Target is no longer visible',
    )
    return sky.click({ window, element_index: action.index })
  }
  if (action.op === 'select_text') {
    check(
      p.node?.editorParts &&
        !p.fields.name &&
        [
          'home',
          'end',
          'select',
          'collapse',
          'select_all',
          'line_home',
          'line_end',
          'extend_break',
          'collapse_break',
        ].includes(action.movement),
      'Check the active text editor',
    )
    return sky.press_key({ window, key: action.key })
  }
  if (action.op === 'cancel_field') check(p.fields.name, 'Expected the name editor')
  else if (action.op === 'end_text') check(p.node?.editorParts, 'Expected the text editor')
  else
    check(
      ready(p) && p.node && (action.op !== 'begin_text' || p.node.kind === 'text'),
      'Close other editors before proceeding',
    )
  return sky.press_key({ window, key: keys[action.op] })
}

export function registerInspection({
  history,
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
}) {
  let job
  const row = z.object({ index: z.number().int().nonnegative(), name: z.string().min(1) })
  const id = { inspectionId: z.string().uuid() }
  function report(j) {
    const { key, ...next } = j.cursor.value
    return {
      inspectionId: j.id,
      steps: j.count,
      finished: false,
      complete: false,
      rowCount: j.range.last - j.range.first + 1,
      rangeSource: j.range.source,
      next,
    }
  }
  tool(
    'inspect_subtree',
    'Plan an on-demand read of existing visible Paper layers. Pass fileId and either nodeId or root {index,name}. Set through to the last visible row of the branch, inclusive. Otherwise use a recent expansion range or inspect the root alone. Review each continue_inspection. Changes selection, never writes content. Returns checked IDs, text, styles, summary and JSX.',
    {
      fileId: plain,
      nodeId: idSchema.optional(),
      root: row.optional(),
      through: row.optional(),
      readTextStyles: z
        .boolean()
        .default(false)
        .describe(
          'Reselect visible inline text runs individually to read mixed formatting. More steps.',
        ),
      depth: z.number().int().min(0).max(10).default(10),
      styles: z.enum(['inline', 'tailwind']).optional(),
      includeRootPositioning: z.boolean().optional(),
      expandInstances: z.boolean().default(true),
    },
    async (a) => {
      const p = await read()
      const range = inspectionRange(p, a, refs, ranges.current(p))
      const it = inspectRows(p, range, { ...a, library: search.libraryRows(p.file) }, refs)
      const j = { id: randomUUID(), range, it, cursor: it.next(), count: 0, p }
      job = j
      return { ...p, ...report(j) }
    },
  )
  tool(
    'continue_inspection',
    'Perform only the reviewed next selection or read step. Stop on changed rows or text. Use the completed snapshot for long reads.',
    { ...id, ...guard, operation: z.enum(['select_layer', 'select_text', ...Object.keys(keys)]) },
    async (a) => {
      const j = job
      check(
        j &&
          j.id === a.inspectionId &&
          j.p.revision === a.revision &&
          j.p.file === a.file &&
          j.p.page === a.page &&
          j.cursor.value.op === a.operation,
        'Review the latest inspection result and revision',
      )
      const action = j.cursor.value
      const result = await act(a, (window, p) => inspectionInput(sky, window, p, action))
      job = undefined
      j.p = result.after
      j.count++
      try {
        j.cursor = j.it.next(j.p)
        if (!j.cursor.done) {
          job = j
          return { ...result, ...report(j) }
        }
        const { entries, report: done } = j.cursor.value
        history.save(j.id, j.p, j.cursor.value)
        search.clear()
        hierarchy.rememberCopies(j.p, entries)
        for (const [i, r] of entries.entries())
          if (r.observation)
            search.rememberChecked(j.p, i, {
              ...r.observation,
              inspectionFinishedAt: done.snapshot.finishedAt,
            })
        return { ...result, ...done, finished: true, inspectionId: j.id }
      } catch (e) {
        refs.clear()
        search.clear()
        hierarchy.reset()
        return {
          ...result,
          finished: false,
          verifiedRange: false,
          stopped: true,
          reason: e.message,
          steps: j.count,
        }
      }
    },
  )
  tool(
    'refresh_inspection',
    'Refresh a pending inspection without input. Stops if the editor, layers, canvas or selection changed.',
    id,
    async (a) => {
      check(job && job.id === a.inspectionId, 'No matching inspection')
      const after = await read()
      if (!same(evidence(after), evidence(job.p))) {
        job = undefined
        return { after, finished: false, stopped: true, reason: 'Inspection state changed' }
      }
      job.p = after
      return { after, ...report(job) }
    },
  )
  tool(
    'cancel_inspection',
    'Discard remaining inspection steps or forget a completed historical snapshot. Does not close editors, change selection or clear live observations.',
    id,
    async (a) => {
      if (history.remove(a.inspectionId)) return { forgotten: true }
      check(job && job.id === a.inspectionId, 'No matching inspection')
      job = undefined
      return { cancelled: true }
    },
  )
}
