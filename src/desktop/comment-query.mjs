import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { registerThreads } from './comment-thread.mjs'

const sortLabels = {
  'by-page': 'By page',
  'newest-first': 'Newest first',
  'oldest-first': 'Oldest first',
}
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const values = (c) => ({
  page: c.filters.page.value,
  author: c.filters.author.value,
  sort: c.sort,
  search: c.search.value,
})
const control = (c, key) => (key === 'sort' ? c.sortControl : c.filters[key])
const menus = (c) => ['page', 'author', 'sort'].filter((k) => control(c, k)?.options)
function closed(c) {
  check(
    c && !c.unavailable && c.sortControl && !menus(c).length,
    'Close the open comment dropdown or check the sidebar',
  )
  return c
}
function scope(p, j) {
  check(
    p.file === j.file &&
      p.page === j.page &&
      !p.fields.name &&
      !p.fields.pageName &&
      !p.components.menuOpen &&
      !p.pageMenu &&
      !p.resourceTitle?.editing &&
      p.node?.textInEditor == null &&
      !p.node?.editorParts &&
      !p.panels?.theme &&
      !p.panels?.fontPicker &&
      !p.exportSettings?.choices?.length,
    'File, page or editing mode changed',
  )
  check(
    same(
      p.pages.map((x) => x.name),
      j.pages,
    ),
    'Page list changed',
  )
}
function pageName(p, id) {
  if (!id) return 'Any page'
  const rows = p.pages.filter((r) => r.pageId === id)
  check(
    rows.length === 1 &&
      p.pages.filter((r) => r.name === rows[0].name).length === 1 &&
      rows[0].name !== 'Any page',
    'Select the requested page once to verify its ID and unique name before filtering comments',
  )
  return rows[0].name
}
function lookup(c, key, value) {
  const options = control(c, key).options
  const name = key === 'sort' ? sortLabels[value] : value
  check(
    options &&
      menus(c).length === 1 &&
      new Set(options.map((o) => o.index)).size === options.length,
    'Review the current dropdown',
  )
  if (key === 'sort')
    check(
      options.length === 3 &&
        Object.values(sortLabels).every((v) => options.some((o) => o.name === v)),
      'Unknown sort menu',
    )
  else
    check(
      options[0]?.name === (key === 'author' ? 'Anyone' : 'Any page'),
      'Unrecognized filter menu',
    )
  const hits = options.filter((o) => o.name === name)
  check(hits.length === 1, 'Missing or ambiguous ' + key + ' filter option')
  return hits[0]
}
const step = (operation, extra = {}) => ({ operation, ...extra })
function* change(c, key, value) {
  const before = values(closed(c))
  if (before[key] === value) return c
  if (key === 'search') {
    c = (yield step('search', { value, expected: before })).comments
  } else {
    c = (yield step('dropdown', { key, expected: before })).comments
    check(c && !c.unavailable && same(values(c), before), 'Filters changed while opening a menu')
    const item = lookup(c, key, value)
    // If the initial value cannot be selected uniquely, there is no way to restore it.
    lookup(c, key, before[key])
    c = (yield step('choose', { key, value, item, expected: before })).comments
  }
  check(same(values(closed(c)), { ...before, [key]: value }), 'Unexpected search or filter result')
  return c
}
function* run(j, p, authorList) {
  let c = p.comments
  if (!c) c = (yield step('open')).comments
  const initial = values(closed(c))
  j.initial = initial
  check(
    initial.search.length <= 200 && !/[\x00-\x1f]/.test(initial.search),
    'Cannot restore the original search safely',
  )
  const desired = {
    page: j.pageName,
    author: j.author ?? 'Anyone',
    search: j.query.search ?? '',
    sort: j.sort ?? initial.sort,
  }
  for (const key of ['page', 'author', 'sort', 'search']) c = yield* change(c, key, desired[key])
  if (j.authors) {
    const menu = (yield step('dropdown', { key: 'author', expected: desired })).comments
    check(menu && !menu.unavailable && same(values(menu), desired), 'Unexpected author menu')
    const item = lookup(menu, 'author', 'Anyone')
    j.result = {
      authors: authorList(j, menu.filters.author.options.slice(1)),
      filters: desired,
      scope:
        'Visible author options. Page membership, user identity, activity counts and timestamps are not verified.',
    }
    c = (yield step('choose', { key: 'author', value: 'Anyone', item, expected: desired })).comments
    check(same(values(closed(c)), desired), 'Could not dismiss the author menu')
  } else {
    // A delayed search can briefly show the previous content. Require a second
    // matching observation before returning any visible rows.
    const again = closed((yield step('read', { expected: desired })).comments)
    check(
      same(values(again), desired) &&
        again.empty === c.empty &&
        same(
          again.visibleRows.map((r) => r.label),
          c.visibleRows.map((r) => r.label),
        ),
      'The comment view is still changing. Inspect it again.',
    )
    c = again
    const { offset = 0, limit = 50, previewLength = 240 } = j.query
    const rows = c.visibleRows.slice(offset, offset + limit)
    j.result = {
      filters: desired,
      threads: c.empty ? [] : null,
      empty: c.empty,
      includesResolved: c.includesResolved,
      visibleRows: rows,
      visibleRowCount: c.visibleRows.length,
      offset,
      limit,
      rowPreviews: rows.map((r) => Array.from(r.label).slice(0, previewLength).join('')),
      moreVisibleRows: offset + rows.length < c.visibleRows.length,
      requestedStatus: j.query.status ?? 'open',
      statusVerified: false,
      scope:
        'Visible sidebar only. Pagination and previews refer to rows, never inferred thread boundaries. Resolved visibility, author roles and thread details are unknown.',
    }
  }
  for (const key of ['search', 'sort', 'author', 'page']) c = yield* change(c, key, initial[key])
  check(same(values(closed(c)), initial), 'Initial comment filters were not restored')
  if (j.close) {
    const after = yield step('close', { expected: initial })
    check(!after.comments && after.controls.comment, 'Could not return to the editor')
  }
  return {
    ...j.result,
    fileId: j.file,
    pageId: j.requestedPage,
    complete: false,
    finished: true,
    restored: true,
    verifiedFilters: true,
  }
}

export function registerCommentQueries({
  tool,
  guard,
  act,
  read,
  sky,
  plain,
  opened,
  query,
  reviewed,
}) {
  let job
  registerThreads({
    tool,
    guard,
    act,
    read,
    sky,
    plain,
    reviewed,
    closed,
    scope,
    busy: () => !!job,
  })
  const authors = new Map()
  function authorList(j, items) {
    authors.clear()
    return items.map((o) => {
      if (o.name === 'Anyone' || items.filter((x) => x.name === o.name).length !== 1)
        return { name: o.name, ambiguous: true }
      const userId = 'ca1.' + randomUUID()
      authors.set(userId, { file: j.file, name: o.name, at: Date.now() })
      return { name: o.name, userId, idSource: 'temporary-author-option' }
    })
  }
  const scopeArgs = { fileId: plain.optional(), pageId: plain.optional() }
  const threadArgs = {
    ...scopeArgs,
    currentPageOnly: z.boolean().optional(),
    search: query.optional(),
    searchScope: z.enum(['first-message', 'all-messages']).optional(),
    status: z.enum(['open', 'resolved', 'all']).optional(),
    sortField: z.enum(['page', 'createdAt', 'updatedAt']).optional(),
    sortDirection: z.enum(['asc', 'desc']).optional(),
    threadAuthorUserId: plain.optional(),
    participantUserId: plain.optional(),
    nodeId: plain.optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).max(1e6).optional(),
    previewLength: z.number().int().min(0).max(5000).optional(),
  }
  function review(j) {
    const { operation, key, value, item } = j.next
    return {
      finished: false,
      mode: j.authors ? 'authors' : 'threads',
      next: operation,
      filter: key,
      value,
      item,
      initial: j.initial,
      continueWith: { file: j.file, page: j.page, revision: j.revision, jobId: j.id, operation },
    }
  }
  async function begin(a, isAuthor) {
    check(!job, 'Finish or cancel the previous comment query')
    if (!a.fileId) {
      check(!Object.keys(a).length, 'Pass fileId for scoped comment queries')
      const state = await read(!isAuthor),
        c = opened(state)
      if (isAuthor) {
        const options = c.filters.author.options
        check(options?.[0]?.name === 'Anyone', 'Open the author filter first')
        return {
          ...state,
          authors: options.slice(1),
          complete: false,
          scope: 'Visible author filter options only',
        }
      }
      return {
        ...state,
        threads: c.empty ? [] : null,
        complete: false,
        scope:
          'Current sidebar only. Review the screenshot and comments.reviewRows, then bind_comment_thread for one visible conversation. No automatic grouping.',
      }
    }
    check(
      !a.nodeId && !a.participantUserId && a.searchScope !== 'first-message',
      'The sidebar cannot identify pinned nodes, participants or first-message scope',
    )
    check(
      !a.status || a.status === 'open',
      'The current sidebar cannot establish resolved visibility. Explicit resolved and all queries are unsupported.',
    )
    check(
      a.sortField !== 'updatedAt' && !(a.sortField === 'page' && a.sortDirection === 'desc'),
      'The sidebar does not expose this sort order',
    )
    const p = await read()
    check(a.fileId === p.file && p.page, 'Check the active fileId and page')
    const selectedPage = a.pageId ?? (a.currentPageOnly ? p.page : undefined)
    const j = {
      file: p.file,
      page: p.page,
      requestedPage: selectedPage,
      pageName: pageName(p, selectedPage),
      pages: p.pages.map((x) => x.name),
      query: a,
      revision: p.revision,
      id: randomUUID(),
      authors: isAuthor,
      close: !p.comments,
    }
    if (a.threadAuthorUserId) {
      const user = authors.get(a.threadAuthorUserId)
      check(
        user?.file === p.file && Date.now() - user.at <= 120000,
        'Use a unique recent ca1. reference from list_comment_thread_authors for this file',
      )
      j.author = user.name
    }
    if (!isAuthor)
      j.sort =
        a.sortField === 'createdAt'
          ? a.sortDirection === 'desc'
            ? 'newest-first'
            : 'oldest-first'
          : a.sortDirection === 'desc' && !a.sortField
            ? 'newest-first'
            : 'by-page'
    scope(p, j)
    if (j.close) check(p.controls.comment && p.controls.move, 'Inspect the Design toolbar first')
    j.steps = run(j, p, authorList)
    j.next = j.steps.next().value
    job = j
    return { ...p, ...review(j), prepared: true, applied: false }
  }
  tool(
    'list_comment_thread_authors',
    'Pass fileId and optionally an observed pageId. Inspect the author dropdown and restore the initial filters via continue_comments. ca1. values are temporary menu references, not Paper user IDs. No arguments reads an already open author dropdown.',
    scopeArgs,
    (a) => begin(a, true),
  )
  tool(
    'list_comment_threads',
    'Prepare a sidebar query for fileId. Optional verified pageId, currentPageOnly, search, temporary ca1. author and visible sort. Review continue_comments. No automatic thread grouping, resolved filter or user IDs. Row previews and paging are approximate. Without arguments, review the open sidebar screenshot and use bind_comment_thread to obtain a temporary reference.',
    threadArgs,
    (a) => begin(a, false),
  )
  tool(
    'cancel_comments',
    'Forget a pending read. Returns the initial filters so they can be restored if necessary. Does not send any input.',
    { jobId: z.string().uuid() },
    (a) => {
      check(job && job.id === a.jobId, 'Check the pending comment query')
      const j = job
      job = undefined
      return { cancelled: true, initial: j.initial, openedForQuery: j.close, restored: false }
    },
  )
  tool(
    'continue_comments',
    'One reviewed comment query step. Only opens or closes the sidebar, checks the list and uses search, sort and page/author filters. Never posts, resolves or clicks the canvas.',
    {
      ...guard,
      jobId: z.string().uuid(),
      operation: z.enum(['open', 'dropdown', 'choose', 'search', 'read', 'close']),
    },
    async (a) => {
      const j = job,
        s = j?.next
      check(
        j &&
          a.file === j.file &&
          a.page === j.page &&
          a.jobId === j.id &&
          a.revision === j.revision &&
          a.operation === s.operation,
        'Review the current comment query step',
      )
      job = undefined
      let r
      try {
        if (s.operation === 'read') {
          r = { inputSent: false, after: await read() }
        } else
          r = await act(a, (window, p) => {
            scope(p, j)
            const click = (i) => {
              check(Number.isInteger(i), 'Missing comment control')
              return sky.click({ window, element_index: i })
            }
            if (s.operation === 'open') {
              check(!p.comments, 'Comments already open')
              return click(p.controls.comment)
            }
            const c = opened(p)
            check(same(values(c), s.expected), 'Search or filters changed')
            if (s.operation === 'choose') {
              const item = lookup(c, s.key, s.value)
              check(same(item, s.item), 'Dropdown changed')
              return click(item.index)
            }
            closed(c)
            if (s.operation === 'search')
              return sky.set_value({ window, element_index: c.search.index, value: s.value })
            if (s.operation === 'close') return click(p.controls.move)
            return click(control(c, s.key).index)
          })
        scope(r.after, j)
        const cursor = j.steps.next(r.after)
        if (cursor.done) return { ...r, ...cursor.value }
        j.next = cursor.value
        j.revision = r.after.revision
        job = j
        return { ...r, ...review(j) }
      } catch (error) {
        return {
          ...r,
          finished: false,
          stopped: true,
          reason: error.message,
          initial: j.initial,
          openedForQuery: j.close,
          restored: false,
          complete: false,
          warning:
            'Inspect the active sidebar and restore any changed filters before continuing. No further input was sent.',
        }
      }
    },
  )
}
