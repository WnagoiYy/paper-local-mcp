import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'
import { commentPanel } from '../src/desktop/comments.mjs'

const sorts = ['Newest first', 'Oldest first', 'By page']
const pages = ['Any page', 'Draft', 'Notes']
const authors = ['Anyone', 'Mira', 'Jin', 'Jin']
const orderKey = (s) => s.toLowerCase().replace(' ', '-')
const base = [
  '2 group (组) ID: root',
  '3 button (按钮) File',
  '4 text (文本) Pages',
  '5 button (按钮)',
  '6 group (组)',
  '7 text (文本) Draft',
  '8 text (文本) Notes',
  '9 group (组)',
  '10 text (文本) Comments',
  '11 button (按钮) What’s new ID: footer',
  '12 button (按钮) Move ID: move',
  '13 button (按钮) Comment ID: comments',
]
function sidebar({
  sort = sorts[0],
  page = pages[0],
  author = authors[0],
  search = '',
  menu,
  body,
} = {}) {
  const items = (key, list) =>
    menu === key ? list.map((n, i) => 40 + i + ' list item (选项) (selectable) ' + n) : []
  return [
    '21 text (文本) Comments',
    '22 text field (编辑) (settable, string) Search Description: Search' +
      (search ? ' Value: ' + search : ''),
    '23 combo box (组合框) (settable, string) Value: ' + orderKey(sort) + ' ID: sort',
    ...items('sort', sorts),
    '24 combo box (组合框) (settable, string) Filter comments by author Value: ' +
      author +
      ' ID: author',
    ...items('author', authors),
    '25 combo box (组合框) (settable, string) Filter comments by page Value: ' + page + ' ID: page',
    ...items('page', pages),
    '26 button (切换按钮) Show resolved comments ID: visible',
    ...(body ?? [
      '27 text (文本) ' +
        (search || page !== pages[0]
          ? 'No comments match your filters'
          : 'Click anywhere on the canvas to place a new comment'),
    ]),
    '60 group (组) Pan canvas',
    '61 text field (编辑) (settable, string) Search Description: Search Value: other',
  ]
}
async function setup(t, initial = {}) {
  const state = {
    opened: false,
    page: pages[0],
    author: authors[0],
    sort: sorts[0],
    search: '',
    address: 'p1',
    ...initial,
  }
  const events = [],
    window = { app: 'C:\\Paper.exe' }
  const tree = () =>
    [
      '1 document (文档) Demo · Paper Value: https://app.paper.design/file/f/' +
        state.address +
        ' ID: RootWebArea',
      ...base,
      ...(state.opened ? sidebar(state) : []),
    ].join('\n')
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window, accessibility: { tree: tree() } }),
      click: async ({ element_index: i }) => {
        events.push(i)
        if (i === 12) state.opened = false
        else if (i === 13) state.opened = true
        else if (i === 8) state.address = 'p2'
        else if (i >= 23 && i <= 25) state.menu = ['sort', 'author', 'page'][i - 23]
        else {
          assert.ok(i >= 40 && state.menu)
          state[state.menu] = { sort: sorts, author: authors, page: pages }[state.menu][i - 40]
          state.menu = undefined
        }
      },
      set_value: async ({ element_index: i, value }) => {
        assert.equal(i, 22)
        events.push([i, value])
        state.search = value
      },
      press_key: async () => assert.fail('Unexpected key event'),
    },
    window,
  )
  t.after(() => d.close())
  const call = (method, args) => d.call(method, args)
  const begin = (args) => call('list_comment_threads', { fileId: 'f', ...args })
  const step = (r) => call('continue_comments', r.continueWith)
  const finish = async (r) => {
    for (let i = 0; i < 24 && r.continueWith; i++) {
      const before = events.length,
        reading = r.next === 'read'
      r = await step(r)
      assert.equal(events.length - before, reading ? 0 : 1)
    }
    return r
  }
  return { state, events, begin, call, step, finish }
}
test('selected page ID, text and ordering roundtrip without changing the user page or any comment', async (t) => {
  const { begin, finish, events, call, state } = await setup(t)
  const p = await call('get_basic_info')
  await call('select_page', {
    file: p.file,
    page: p.page,
    revision: p.revision,
    name: 'Notes',
    index: 8,
  })
  const plan = await begin({ currentPageOnly: true, search: '设计', sortField: 'page' })
  assert.deepEqual(events, [8])
  const r = await finish(plan)
  assert.equal(r.finished, true, r.reason)
  assert.equal(r.restored, true)
  assert.equal(r.pageId, 'p2')
  assert.equal(r.empty, 'no-matches')
  assert.equal(r.filters.search, '设计')
  assert.equal(r.statusVerified, false)
  assert.deepEqual(r.threads, [])
  assert.equal(state.opened, false)
  assert.equal(state.sort, 'Newest first')
  assert.equal(state.address, 'p2')
  assert.deepEqual(events, [8, 13, 25, 42, 23, 42, [22, '设计'], [22, ''], 23, 40, 25, 40, 12])
})
test('unique temporary author references filter a nonempty view and do not claim actual thread IDs', async (t) => {
  const { call, finish, begin, state } = await setup(t, {
    opened: true,
    sort: 'By page',
    body: ['27 text (文本) Mira', '28 text (文本) 🔍查看画板', '29 text (文本) one more row'],
  })
  const options = await finish(await call('list_comment_thread_authors', { fileId: 'f' }))
  assert.equal(options.authors.length, 3)
  const id = options.authors[0].userId
  assert.match(id, /^ca1\./)
  assert.equal(options.authors[1].userId, undefined)
  assert.equal(options.authors[2].ambiguous, true)
  const r = await finish(
    await begin({ threadAuthorUserId: id, limit: 1, offset: 1, previewLength: 2 }),
  )
  assert.equal(r.threads, null)
  assert.equal(r.moreVisibleRows, true)
  assert.deepEqual(r.rowPreviews, ['🔍查'])
  assert.equal(r.filters.author, 'Mira')
  assert.equal(state.author, 'Anyone')
  assert.equal(state.opened, true)
  assert.equal(r.complete, false)
  await finish(await call('list_comment_thread_authors', { fileId: 'f' }))
  await assert.rejects(begin({ threadAuthorUserId: id }), /ca1/)
})
test('unverified IDs and unsupported filters never fall back to the wrong scope', async (t) => {
  const { begin, events, call } = await setup(t)
  for (const a of [
    { fileId: 'other' },
    { pageId: 'p1' },
    { currentPageOnly: true },
    { nodeId: 'layer' },
    { status: 'all' },
    { status: 'resolved' },
    { threadAuthorUserId: 'current-user' },
    { participantUserId: 'm' },
    { sortField: 'updatedAt' },
    { searchScope: 'first-message' },
    { search: 'bad\nsearch' },
  ])
    await assert.rejects(begin(a))
  await assert.rejects(call('list_comment_threads', { search: 'no-file' }))
  assert.deepEqual(events, [])
})
test('a preexisting user filter and search are restored and the panel is left open', async (t) => {
  const { state, finish, begin } = await setup(t, {
    opened: true,
    page: 'Notes',
    author: 'Mira',
    search: 'keep me',
    sort: 'Newest first',
  })
  const r = await finish(await begin({ sortField: 'createdAt', sortDirection: 'asc' }))
  assert.equal(r.restored, true, r.reason)
  assert.equal(r.filters.sort, 'oldest-first')
  assert.equal(state.opened, true)
  assert.equal(state.page, 'Notes')
  assert.equal(state.author, 'Mira')
  assert.equal(state.search, 'keep me')
  assert.equal(state.sort, 'Newest first')
})
test('changed rows, stale jobs or intervening observations never trigger a second action', async (t) => {
  const { begin, call, events, step, state } = await setup(t, { opened: true, sort: 'By page' })
  const p = await begin()
  assert.equal(p.next, 'read')
  state.body = ['27 text (文本) changed']
  const stopped = await step(p)
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.restored, false)
  assert.equal(stopped.threads, undefined)
  await assert.rejects(step(p))
  const next = await begin({ search: 'demo' })
  await call('get_selection')
  const stale = await step(next)
  assert.equal(stale.stopped, true)
  const last = await begin({ search: 'demo' })
  await call('cancel_comments', { jobId: last.continueWith.jobId })
  await assert.rejects(step(last))
  assert.deepEqual(events, [])
})
test('ambiguous search fields and button labels are not usable as empty-state evidence', () => {
  const rows = sidebar()
  rows.splice(2, 0, '37 text field (编辑) (settable, string) Search Description: Search')
  assert.equal(commentPanel([...base, ...rows]).unavailable, true)
  const fake = commentPanel([
    ...base,
    ...sidebar({ body: ['28 button (按钮) No comments match your filters'] }),
  ])
  assert.equal(fake.empty, null)
})
