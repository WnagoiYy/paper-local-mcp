import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'

const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const state = z.enum(['open', 'resolved'])
const action = (name) => {
  if (/^(?:Resolve(?: comment| thread| comment thread)?|Mark as resolved)$/.test(name))
    return 'resolved'
  if (/^(?:Reopen(?: comment| thread| comment thread)?|Mark as unresolved)$/.test(name))
    return 'open'
}
const opposite = (s) => (s === 'open' ? 'resolved' : 'open')

// A user message, link or selectable list item named "Resolve" is never a
// status control. A visible native button with an exact action name is needed.
export function reviewRows(body, lines) {
  const indices = new Map()
  for (const l of lines) indices.set(parseInt(l), (indices.get(parseInt(l)) ?? 0) + 1)
  const rows = []
  for (const line of body) {
    const m = line.match(
      /^(\d+) (text|list item|button|hyperlink) \([^)]*\) (?:\(selectable\) )?(.+?)(?: ID: (\S+))?$/,
    )
    if (!m || m[3].startsWith('ID: ')) continue
    const [, idx, role, label, nativeId] = m
    if (indices.get(Number(idx)) !== 1 || rows.length >= 500) return
    const target = role === 'button' && nativeId && action(label)
    rows.push({ index: Number(idx), role, label, ...(target && { target, nativeId }) })
  }
  if (!rows.length) return
  return {
    reviewRows: rows,
    hasComposer: body.some((l) => /^\d+ (?:text field|window|dialog) \(/.test(l)),
  }
}

function describe(rows, first, last) {
  const range = rows.slice(first, last + 1)
  const text = range.filter((r) => r.role === 'text' || r.role === 'list item').map((r) => r.label)
  check(text.length && text.some((s) => s.trim()), 'No readable comment text in this range')
  const controls = range.filter((r) => r.target)
  check(controls.length <= 1, 'Multiple status actions in the reviewed range')
  const control = controls[0]
  return { range, text, control, status: control ? opposite(control.target) : null }
}
function fingerprint(p) {
  const c = p.comments
  return {
    file: p.file,
    page: p.page,
    pages: p.pages.map((x) => x.name),
    filters: c.filters,
    sort: c.sortControl,
    search: c.search,
    rows: c.reviewRows,
    composer: c.hasComposer,
  }
}
function details(p, ref) {
  const rows = p.comments.reviewRows
  const { range, text, status } = describe(rows, ref.first, ref.last)
  return {
    fileId: p.file,
    commentThreadId: ref.id,
    status,
    visibleText: text,
    visibleRows: range,
    observedAt: Date.now(),
    complete: false,
    scope:
      'Caller-reviewed visible sidebar rows only. Status inferred from a labeled action when available. No verified reply boundaries, author IDs, attachments, reactions or pinned node.',
    filters: {
      page: p.comments.filters.page.value,
      author: p.comments.filters.author.value,
      search: p.comments.search.value,
    },
  }
}

export function registerThreads({
  tool,
  guard,
  act,
  read,
  sky,
  plain,
  reviewed,
  closed,
  scope,
  busy,
}) {
  let ref, plan
  const ids = { fileId: plain, commentThreadId: z.string().regex(/^ct1\.[a-f0-9-]{36}$/) }
  function ready(p, expected) {
    check(!busy(), 'Finish the current comment list query first')
    scope(p, expected)
    const c = closed(p.comments)
    check(!c.empty && c.reviewRows?.length, 'Review a non-empty, bounded Comments sidebar')
    return c
  }
  function resolve(a, p) {
    check(
      ref &&
        ref.id === a.commentThreadId &&
        ref.view.file === a.fileId &&
        Date.now() - ref.at <= 45000,
      'Review a current ct1. reference for this file',
    )
    ready(p, ref.view)
    check(same(ref.view, fingerprint(p)), 'The sidebar changed. Review the thread again')
    return ref
  }
  tool(
    'bind_comment_thread',
    'After calling list_comment_threads without arguments on the open sidebar, review its screenshot. Select the inclusive first and last reviewRows indices of ONE conversation, including its status button if visible. Never infer boundaries from order alone. Temporary reference, valid 45 seconds.',
    {
      ...guard,
      firstIndex: z.number().int().positive(),
      lastIndex: z.number().int().positive(),
      reviewedSingleThread: z.literal(true),
    },
    async (a) => {
      plan = undefined
      ref = undefined
      const prior = reviewed()
      check(
        prior?.revision === a.revision &&
          Date.now() - prior.time <= 45000 &&
          prior.state?.screenshots?.[0]?.id,
        'Check a current screenshot before binding the conversation',
      )
      const p = prior.parsed
      const c = ready(p, { file: a.file, page: a.page, pages: p.pages.map((x) => x.name) })
      const first = c.reviewRows.findIndex((r) => r.index === a.firstIndex)
      const last = c.reviewRows.findIndex((r) => r.index === a.lastIndex)
      check(first >= 0 && last >= first, 'Review the inclusive sidebar row range')
      const { range } = describe(c.reviewRows, first, last)
      const content = (r) => [r.role, r.label]
      const signature = range.map(content)
      const hits = c.reviewRows.filter((_, i) =>
        same(c.reviewRows.slice(i, i + range.length).map(content), signature),
      )
      check(hits.length === 1, 'Ambiguous repeated conversation')
      const view = fingerprint(p)
      const now = await read(true)
      ready(now, view)
      check(same(view, fingerprint(now)), 'Sidebar changed before confirmation')
      ref = { id: 'ct1.' + randomUUID(), view, first, last, at: Date.now() }
      return { ...details(now, ref), revision: now.revision, expiresAt: ref.at + 45000 }
    },
  )
  tool(
    'get_comment_thread',
    'Read one reviewed visible range by temporary ct1. ID. Use list_comment_threads on an open sidebar, then bind_comment_thread. Partial text only. No hidden replies or native IDs.',
    ids,
    async (a) => {
      const p = await read(true)
      return { ...details(p, resolve(a, p)), revision: p.revision }
    },
  )
  tool(
    'set_comment_thread_status',
    'Preview a change to one reviewed discussion. No click until separate confirmation via continue_comment_status. Requires one explicit labeled action in the whole sidebar and no open composer. Only resolve after addressing the feedback.',
    { ...ids, status: state },
    async (a) => {
      plan = undefined
      const p = await read(true)
      const r = resolve(a, p)
      const thread = details(p, r)
      check(thread.status, 'No verified status action for this range')
      if (a.status === thread.status) return { thread, unchanged: true, inputSent: false }
      check(
        p.screenshot &&
          !p.comments.hasComposer &&
          p.comments.reviewRows.filter((v) => v.target).length === 1,
        'Review the screenshot and isolate one labeled status control with no composer',
      )
      const control = thread.visibleRows.find((v) => v.target === a.status)
      check(control, 'No matching status action')
      plan = { ...a, id: randomUUID(), revision: p.revision, control, view: r.view }
      return {
        thread,
        action: control.label,
        desired: a.status,
        inputSent: false,
        requiresConfirmation: true,
        file: p.file,
        page: p.page,
        revision: p.revision,
        planId: plan.id,
        next: 'continue_comment_status',
      }
    },
  )
  tool(
    'continue_comment_status',
    'Change the shared status of the reviewed discussion. Confirm the exact thread and desired state after reviewing the screenshot and obtaining authorization. If the row disappears, verification fails. Never repeat an unverified action.',
    {
      ...guard,
      planId: z.string().uuid(),
      commentThreadId: ids.commentThreadId,
      status: state,
      confirmChange: z.literal(true),
    },
    async (a) => {
      const j = plan
      plan = undefined
      check(
        j &&
          a.revision === j.revision &&
          j.id === a.planId &&
          j.commentThreadId === a.commentThreadId &&
          j.status === a.status,
        'Check the latest comment status preview',
      )
      let attempted = false,
        result
      try {
        result = await act(
          a,
          async (window, p, s) => {
            check(s.screenshots?.[0]?.id, 'Check the status preview screenshot')
            resolve(j, p)
            const fresh = await read()
            const r = resolve(j, fresh)
            const { control } = describe(fresh.comments.reviewRows, r.first, r.last)
            check(same(control, j.control) && control.target === j.status, 'Status control changed')
            ref = undefined
            attempted = true
            return sky.click({ window, element_index: control.index })
          },
          true,
        )
      } catch (e) {
        if (!attempted) throw e
        return {
          verified: false,
          inputSent: null,
          reason: 'Input or readback failed. Check the sidebar before any further action.',
        }
      }
      try {
        const p = result.after
        const view = j.view
        const c = ready(p, view)
        const actual = fingerprint(p)
        const mapped = view.rows.map((row) =>
          row.index === j.control.index ? { ...row, target: opposite(j.status) } : row,
        )
        const omitLabel = (rows) => rows.map(({ label, ...r }) => (r.target ? r : { ...r, label }))
        check(
          same({ ...actual, rows: omitLabel(actual.rows) }, { ...view, rows: omitLabel(mapped) }) &&
            c.reviewRows.filter((r) => r.target).length === 1,
          'Status changed or thread disappeared. Verify manually before any further action.',
        )
        return { ...result, verified: true, status: j.status, persisted: false }
      } catch (e) {
        return { ...result, verified: false, reason: e.message }
      }
    },
  )
}
