import { z } from 'zod'

// A disclosure proves a range of visible descendants. It does not tell us
// which of those rows are direct children, or how many remain collapsed.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const snap = (p) => JSON.stringify([p.file, p.page, p.layers])
// A single Enter can reveal several disjoint runs. Every old row must
// survive with its original index, label and order. Hidden depth is unknown.
export function levelDelta(before, after) {
  if (
    !before.file ||
    !before.page ||
    before.file !== after.file ||
    before.page !== after.page ||
    !same(before.text, after.text) ||
    !before.layers.length ||
    after.layers.length < before.layers.length
  )
    return
  const old = before.layers,
    newer = after.layers
  const indexes = new Set(old.map((r) => r.index))
  if (indexes.size !== old.length || new Set(newer.map((r) => r.index)).size !== newer.length)
    return
  const groups = []
  let pos = 0
  for (const parent of old) {
    if (!same(parent, newer[pos++])) return
    const start = pos
    while (pos < newer.length && !indexes.has(newer[pos].index)) pos++
    if (pos > start) {
      if (parent.type === 'text') return
      groups.push({
        parent,
        rows: newer.slice(start, pos),
        expanded: true,
        complete: false,
        directChildrenKnown: false,
      })
    }
  }
  if (pos !== newer.length) return
  return groups
}
export function branchDelta(before, after, target) {
  const { index, name, expand } = target
  const pos = before.layers.findIndex((r) => r.index === index && r.name === name)
  const base = expand ? before : after,
    full = expand ? after : before
  const size = full.layers.length - base.layers.length
  if (
    pos < 0 ||
    !before.page ||
    before.page !== after.page ||
    before.file !== after.file ||
    size <= 0 ||
    !same(base.layers.slice(0, pos + 1), full.layers.slice(0, pos + 1)) ||
    !same(base.layers.slice(pos + 1), full.layers.slice(pos + 1 + size))
  )
    return
  return {
    parent: full.layers[pos],
    rows: full.layers.slice(pos + 1, pos + size + 1),
    expanded: expand,
    complete: false,
    directChildrenKnown: false,
  }
}
export function branchRanges(now = Date.now) {
  let signature,
    ranges = []
  function current(p) {
    if (signature !== snap(p)) ranges = []
    ranges = ranges.filter((r) => now() - r.at <= 120000)
    return ranges.map((r) => ({ parent: r.parent, visibleDescendants: r.rows, complete: false }))
  }
  function update(before, after, a) {
    current(before)
    const delta = branchDelta(before, after, a)
    if (!delta) {
      ranges = []
      return
    }
    const existing = new Set(after.layers.map((r) => r.index))
    ranges = ranges.filter((r) => existing.has(r.parent.index) && r.parent.index !== a.index)
    for (const r of ranges) {
      const parentAt = r.rows.findIndex((l) => l.index === a.index)
      if (parentAt < 0) continue
      if (a.expand) r.rows.splice(parentAt + 1, 0, ...delta.rows)
      else r.rows = r.rows.filter((l) => existing.has(l.index))
    }
    if (a.expand) ranges.push({ parent: delta.parent, rows: [...delta.rows], at: now() })
    signature = snap(after)
    return delta
  }
  function level(before, after) {
    current(before)
    const groups = levelDelta(before, after)
    if (!groups) {
      ranges = []
      return
    }
    const inserted = new Map(groups.map((g) => [g.parent.index, g.rows]))
    ranges = ranges.filter((r) => !inserted.has(r.parent.index))
    for (const r of ranges)
      r.rows = r.rows.flatMap((row) => [row, ...(inserted.get(row.index) ?? [])])
    for (const g of groups) ranges.push({ parent: g.parent, rows: g.rows.slice(), at: now() })
    signature = snap(after)
    return groups
  }
  return { current, update, level }
}
export function registerBranches({ tool, guard, plain, act, sky, ranges }) {
  let traversal
  const ready = (p) =>
    p.layers.length > 0 &&
    !p.fields.name &&
    !p.fields.pageName &&
    !p.node?.editorParts &&
    !p.components.menuOpen &&
    !p.comments &&
    !p.resourceTitle?.editing &&
    !p.shaderGallery
  const walk = async (a, start) => {
    const prior = traversal
    traversal = undefined
    let before
    const result = await act(a, (window, p, state) => {
      if (
        !ready(p) ||
        state.accessibility?.selected_text ||
        p.layers.length !== a.expectedRows ||
        (!start &&
          (!p.props.width ||
            prior?.revision !== a.revision ||
            prior.page !== p.page ||
            prior.file !== p.file))
      )
        throw Error(
          'Check canvas focus and visible layer count. Restart with select_page_layers if selection changed.',
        )
      before = p
      return sky.press_key({ window, key: start ? 'Control_L+a' : 'Return' })
    })
    const after = result.after
    const runs =
      ready(after) && after.props.width && !after.selectedText
        ? ranges.level(before, after)
        : undefined
    const accepted = !!runs
    if (accepted) traversal = { revision: after.revision, file: after.file, page: after.page }
    return {
      ...result,
      complete: false,
      canContinue: accepted,
      visibleRows: after.layers.length,
      revealed: accepted ? runs.reduce((n, g) => n + g.rows.length, 0) : undefined,
      groups: accepted ? runs : undefined,
      ...(!accepted && {
        warning:
          'Editor, selection, text or previous rows changed. Inspect the result before proceeding.',
      }),
    }
  }
  const layerGuard = { ...guard, expectedRows: z.number().int().positive() }
  tool(
    'select_page_layers',
    'Start a page survey with Select All on a focused Design canvas. Changes selection only. Check the number of visible rows and result before reveal_next_level.',
    { ...layerGuard, canvasFocused: z.literal(true) },
    (a) => walk(a, true),
  )
  tool(
    'reveal_next_level',
    'Select children of the current page survey once. Inspect each result, including whether a text editor opened. Zero new rows does not prove completeness. Use returned revision directly.',
    layerGuard,
    (a) => walk(a, false),
  )
  tool(
    'toggle_layer',
    'Expand or collapse a visible layer. Inspect get_screenshot first and supply the arrow coordinates, current row index and name, and intended expanded state. Check verified and visibleBranches before using revealed rows.',
    {
      ...guard,
      index: z.number().int(),
      name: plain,
      expand: z.boolean(),
      x: z.number().int().min(2).max(400),
      y: z.number().int().min(60).max(16384),
    },
    async (a) => {
      let before
      const result = await act(
        a,
        (window, p, state) => {
          const screenshotId = state.screenshots?.[0]?.id
          const row = p.layers.find((r) => r.index === a.index && r.name === a.name)
          if (
            !screenshotId ||
            !row ||
            row.type === 'text' ||
            p.fields.name ||
            p.fields.pageName ||
            p.node?.textInEditor != null ||
            p.components.menuOpen
          )
            throw Error('Check the layer and its disclosure arrow in the latest screenshot')
          before = p
          return sky.click({ window, screenshotId, x: a.x, y: a.y })
        },
        true,
      )
      const delta = ranges.update(before, result.after, a)
      return {
        ...result,
        verified: !!delta,
        delta,
        ...(!delta && {
          warning: 'No isolated change below the chosen layer. Reinspect before proceeding.',
        }),
      }
    },
  )
}
