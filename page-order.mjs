import { z } from 'zod'
import { randomUUID } from 'node:crypto'

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
export function pageDrag(p, a) {
  const names = p.pages.map((row) => row.name)
  if (
    !p.addPage ||
    p.fields.pageName ||
    p.fields.name ||
    p.components.menuOpen ||
    p.node?.textInEditor != null
  )
    throw Error('Open Pages and finish editing first')
  if (
    !same(names, a.expected) ||
    new Set(names).size !== names.length ||
    names.length !== a.order.length ||
    new Set(a.order).size !== names.length ||
    !names.every((n) => a.order.includes(n))
  )
    throw Error('Provide the complete visible page order with unique, unchanged names')
  const from = names.indexOf(a.move),
    to = a.order.indexOf(a.move)
  if (
    from < 0 ||
    from === to ||
    !same(
      names.filter((n) => n !== a.move),
      a.order.filter((n) => n !== a.move),
    )
  )
    throw Error('Only one page can move per reviewed drag')
  // The operator supplies the row centres from the current screenshot.
  // The drop target is just inside the destination row, towards its outer edge.
  const { x, firstY, rowHeight } = a
  return {
    from_x: x,
    from_y: firstY + from * rowHeight,
    to_x: x,
    to_y: firstY + to * rowHeight + Math.sign(to - from) * Math.round(rowHeight / 4),
  }
}

// Keep a longest increasing subsequence in place and move every other page
// immediately before its final successor, starting at the end of the list.
export function pageMoves(rows, order) {
  const ids = rows.map((r) => r.pageId),
    names = rows.map((r) => r.name)
  if (
    !ids.length ||
    ids.some((id) => !id) ||
    new Set(names).size !== ids.length ||
    new Set(ids).size !== ids.length ||
    order.length !== ids.length ||
    new Set(order).size !== ids.length ||
    !order.every((id) => ids.includes(id))
  )
    throw Error(
      'Bind each visible page ID with select_page and include it once. Dividers are not supported.',
    )
  const rank = ids.map((id) => order.indexOf(id))
  const keep = []
  for (let i = 0; i < ids.length; i++) {
    let best = []
    for (let j = 0; j < i; j++)
      if (rank[j] < rank[i] && keep[j].length > best.length) best = keep[j]
    keep.push([...best, ids[i]])
  }
  const fixed = new Set(keep.reduce((a, b) => (a.length >= b.length ? a : b)))
  const steps = [],
    current = [...ids],
    byId = (id) => names[ids.indexOf(id)]
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]
    if (fixed.has(id)) continue
    const expected = current.map(byId)
    current.splice(current.indexOf(id), 1)
    current.splice(i === order.length - 1 ? current.length : current.indexOf(order[i + 1]), 0, id)
    steps.push({
      pageId: id,
      move: byId(id),
      expected,
      order: current.map(byId),
      ids: [...current],
    })
  }
  if (!same(current, order)) throw Error('Cannot validate page sequence')
  return steps
}

export function registerPageOrder({ tool, guard, plain, act, sky, reviewed, bindings }) {
  const list = z.array(plain).min(2).max(100)
  const coords = {
    x: z.number().int().min(12).max(400),
    firstY: z.number().int().min(60).max(800),
    rowHeight: z.number().int().min(16).max(80),
  }
  let plan
  const details = (q) => ({
    planId: q.id,
    remaining: q.steps.length,
    next: q.steps[0],
    continueWith: { planId: q.id, revision: q.revision, file: q.file, page: q.page },
  })
  async function drag(a) {
    const result = await act(
      a,
      (window, p, state) => {
        const screenshotId = state.screenshots?.[0]?.id
        if (!screenshotId) throw Error('Inspect the current page list screenshot first')
        return sky.drag({ window, screenshotId, ...pageDrag(p, a) })
      },
      true,
    )
    const { after } = result
    const observed = after.pages.map((row) => row.name)
    const verified = after.file === a.file && after.page === a.page && same(observed, a.order)
    return {
      ...result,
      verified,
      observed,
      ...(!verified && { warning: 'Check the page list and active page. No automatic retry.' }),
    }
  }
  tool(
    'continue_page_order',
    'Move one page after visually checking the current screenshot. Pass continueWith plus label x, first row centre firstY and uniform rowHeight. All pages must be visible without dividers.',
    { ...guard, ...coords, planId: z.string().uuid(), allRowsVisibleNoDividers: z.literal(true) },
    async (a) => {
      const q = plan
      if (
        !q ||
        q.id !== a.planId ||
        q.revision !== a.revision ||
        q.file !== a.file ||
        q.page !== a.page
      )
        throw Error('Stale page order plan')
      plan = undefined
      const step = q.steps.shift()
      const r = await drag({ ...a, ...step })
      if (!r.verified) return { ...r, finished: true, completed: q.done }
      bindings.restoreIds(r.after, step.ids)
      q.done.push(step.pageId)
      if (!q.steps.length) return { ...r, finished: true, completed: q.done, order: step.ids }
      q.revision = r.after.revision
      plan = q
      return {
        ...r,
        verified: false,
        stepVerified: true,
        finished: false,
        completed: q.done,
        ...details(q),
      }
    },
  )
  const legacy = z
    .object({ ...guard, ...coords, expected: list, move: plain, order: list })
    .strict()
  tool(
    'arrange_pages',
    'Plan by fileId and the full order of page IDs after select_page and get_screenshot. Review each continue_page_order drag. Unique names, complete visible list, no dividers. Legacy single move uses full name lists and screenshot measurements.',
    {
      ...legacy.partial().shape,
      order: z.array(plain).min(1).max(100),
      fileId: plain.optional(),
      removeDividerIds: z.array(plain).max(0).optional(),
    },
    async (a) => {
      plan = undefined
      if (a.fileId === undefined) return drag(legacy.parse(a))
      const { fileId, order } = z
        .object({
          fileId: plain,
          order: z.array(plain).min(1).max(100),
          removeDividerIds: z.array(plain).max(0).optional(),
        })
        .strict()
        .parse(a)
      const last = reviewed(),
        p = last?.parsed
      if (
        !p?.page ||
        p.file !== fileId ||
        !p.addPage ||
        p.fields.pageName ||
        p.fields.name ||
        p.node?.textInEditor != null ||
        p.components.menuOpen ||
        p.comments ||
        p.resourceTitle?.editing ||
        !last.state.screenshots?.[0]?.id ||
        Date.now() - last.time > 45000
      )
        throw Error('Review get_screenshot on the active file with all pages visible first')
      const steps = pageMoves(p.pages, order)
      if (!steps.length)
        return { finished: true, verified: true, applied: false, unchanged: true, order }
      plan = {
        id: randomUUID(),
        steps,
        file: fileId,
        page: p.page,
        revision: last.revision,
        done: [],
      }
      return { prepared: true, applied: false, steps, ...details(plan) }
    },
  )
}
