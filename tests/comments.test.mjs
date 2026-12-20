import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commentPanel } from '../src/desktop/comments.mjs'
import { openDesktop } from '../desktop.mjs'

const head = [
  '1 document (文档) File · Paper Value: https://app.paper.design/file/f/p ID: RootWebArea',
  '2 group (组) ID: root',
  '3 text (文本) Comments',
  '4 button (按钮) Move ID: move',
  '5 button (按钮) Comment ID: comment',
]
const section = (
  options = {},
  body = ['19 text (文本) Click anywhere on the canvas to place a new comment'],
) => [
  '6 text (文本) Comments',
  '7 text field (编辑) (settable, string) Search Description: Search' +
    (options.query ? ' Value: ' + options.query : ''),
  '8 combo box (组合框) (settable, string) Value: newest-first ID: sort',
  '9 combo box (组合框) (settable, string) Filter comments by author Value: Anyone ID: author',
  ...(options.authors ?? []).map((n, i) => 10 + i + ' list item (选项) (selectable) ' + n),
  '14 combo box (组合框) (settable, string) Filter comments by page Value: Any page ID: page',
  ...(options.pages ?? []).map((n, i) => 15 + i + ' list item (选项) (selectable) ' + n),
  '18 button (切换按钮) Show resolved comments ID: toggle',
  ...body,
  '20 group (组) Pan canvas',
  '21 text (文本) unrelated',
]
test('comments are bound to the sidebar, and distinguish empty view, empty search and unknown content', () => {
  assert.equal(commentPanel(head), undefined)
  assert.equal(commentPanel(section()), undefined)
  const inspect = (...args) => commentPanel([...head, ...section(...args)])
  assert.equal(inspect().empty, 'empty-view')
  const filtered = inspect({ query: '测试稿' }, ['19 text (文本) No comments match your filters'])
  assert.equal(filtered.search.value, '测试稿')
  assert.equal(filtered.empty, 'no-matches')
  assert.equal(filtered.includesResolved, null)
  assert.equal(inspect({}, []).empty, null)
  const populated = inspect({}, [
    '19 text (文本) Example',
    '22 text (文本) No comments match your filters',
  ])
  assert.equal(populated.empty, null)
  assert.deepEqual(
    populated.visibleRows.map((r) => r.label),
    ['Example', 'No comments match your filters'],
  )
  const c = inspect({ authors: ['Anyone', 'Sam', 'Sam'], pages: ['Any page', 'Page 1'] })
  assert.deepEqual(
    c.filters.author.options.map((o) => o.index),
    [10, 11, 12],
  )
  assert.deepEqual(
    c.filters.page.options.map((o) => o.name),
    ['Any page', 'Page 1'],
  )
})
test('the MCP only uses scoped filter rows and the actual search box, never a comment composer', async () => {
  const window = { app: 'C:\\Paper.exe' }
  const sent = []
  let opened = false,
    authors,
    query = '',
    body
  const d = await openDesktop(
    {
      get_window_state: async () => ({
        window,
        accessibility: {
          tree: head.concat(opened ? section({ authors, query }, body) : []).join('\n'),
        },
      }),
      click: async ({ element_index: i }) => {
        sent.push(i)
        if (i === 5) opened = true
        if (i === 9) authors = ['Anyone', 'Example']
        if (i === 10) authors = undefined
        if (i === 4) opened = false
      },
      set_value: async ({ element_index: i, value }) => {
        sent.push([i, value])
        query = value
        body = ['19 text (文本) No comments match your filters']
      },
    },
    window,
  )
  try {
    const read = (op) => d.call(op)
    const act = async (op, args = {}) => {
      const s = await read('get_selection')
      return (await d.call(op, { revision: s.revision, page: s.page, file: s.file, ...args })).after
    }
    await assert.rejects(read('list_comment_threads'), /Open/)
    await act('open_comments')
    await assert.rejects(act('commit_field'), /Close Comments/)
    await assert.rejects(act('undo'), /Close Comments/)
    await assert.rejects(act('choose_tool', { mode: 'text' }), /Close Comments/)
    assert.deepEqual((await read('list_comment_threads')).threads, [])
    await assert.rejects(read('list_comment_thread_authors'), /filter/)
    await act('open_comment_filter', { filter: 'author', expected: 'Anyone' })
    assert.deepEqual((await read('list_comment_thread_authors')).authors, [
      { index: 11, name: 'Example' },
    ])
    await assert.rejects(
      act('select_comment_filter', { filter: 'page', index: 10, name: 'Anyone' }),
      /options/,
    )
    await assert.rejects(
      act('select_comment_filter', { filter: 'author', index: 10, name: 'Example' }),
      /options/,
    )
    await act('select_comment_filter', { filter: 'author', index: 10, name: 'Anyone' })
    await assert.rejects(act('search_comments', { expected: 'old', query: '新' }), /search/)
    const filtered = await act('search_comments', { expected: '', query: '搜索' })
    assert.equal(filtered.comments.empty, 'no-matches')
    body = ['19 text (文本) Sample']
    const observed = await read('list_comment_threads')
    assert.equal(observed.threads, null)
    assert.equal(observed.complete, false)
    await act('close_comments')
    assert.deepEqual(sent, [5, 9, 10, [7, '搜索'], 4])
  } finally {
    await d.close()
  }
})

async function threadWindow(t, settings = {}) {
  const window = { app: 'C:\\Paper.exe' }
  const clicks = []
  const sky = {
    get_window_state: async ({ include_screenshot }) => {
      const body = settings.empty
        ? undefined
        : [
            '30 text (文本) Mira',
            '31 text (文本) ' + (settings.message ?? 'Resolve'),
            settings.control ??
              '32 button (按钮) ' +
                (settings.resolved ? 'Reopen thread' : 'Resolve thread') +
                ' ID: status',
            '33 text (文本) Thanks',
            ...(settings.extra ?? []),
          ]
      return {
        window,
        accessibility: { tree: head.concat(section({ query: settings.search }, body)).join('\n') },
        screenshots: include_screenshot && !settings.noImage ? [{ id: 'review' }] : [],
      }
    },
    click: async ({ element_index }) => {
      clicks.push(element_index)
      assert.equal(element_index, 32)
      if (settings.fail) throw Error('Window closed')
      if (settings.disappear) settings.empty = true
      else settings.resolved = !settings.resolved
    },
  }
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  const call = (name, a) => d.call(name, a)
  async function bind(firstIndex = 30, lastIndex = 33) {
    const { file, page, revision } = await call('list_comment_threads')
    return call('bind_comment_thread', {
      file,
      page,
      revision,
      firstIndex,
      lastIndex,
      reviewedSingleThread: true,
    })
  }
  const prepare = ({ fileId, commentThreadId }, status = 'resolved') =>
    call('set_comment_thread_status', { fileId, commentThreadId, status })
  const submit = ({ file, page, revision, planId, desired, thread }, extra = {}) =>
    call('continue_comment_status', {
      file,
      page,
      revision,
      planId,
      commentThreadId: thread.commentThreadId,
      status: desired,
      confirmChange: true,
      ...extra,
    })
  return { settings, clicks, call, bind, prepare, submit }
}
test('reviewed thread exposes visible text, checks current filters and file, never estimates missing replies', async (t) => {
  const { settings, call, bind, clicks } = await threadWindow(t)
  const thread = await bind()
  const { fileId, commentThreadId } = thread
  assert.match(commentThreadId, /^ct1\./)
  const detail = await call('get_comment_thread', { fileId, commentThreadId })
  assert.deepEqual(detail.visibleText, ['Mira', 'Resolve', 'Thanks'])
  assert.equal(detail.complete, false)
  assert.equal(detail.status, 'open')
  assert.equal(detail.messages, undefined)
  await assert.rejects(
    call('get_comment_thread', { fileId: 'other', commentThreadId }),
    /reference/,
  )
  settings.search = 'Changed'
  await assert.rejects(call('get_comment_thread', { fileId, commentThreadId }), /sidebar changed/)
  assert.deepEqual(clicks, [])
})
test('status preview never sends input, checks the inverse action and consumes each confirmation once', async (t) => {
  const { bind, prepare, submit, clicks } = await threadWindow(t)
  for (const target of ['resolved', 'open']) {
    const thread = await bind()
    const noop = await prepare(thread, thread.status)
    assert.equal(noop.unchanged, true)
    const preview = await prepare(thread, target)
    assert.equal(preview.inputSent, false)
    assert.equal(clicks.length, target === 'resolved' ? 0 : 1)
    const done = await submit(preview)
    assert.equal(done.verified, true, done.reason)
    assert.equal(done.status, target)
    assert.equal(done.persisted, false)
    await assert.rejects(submit(preview), /preview/)
    await assert.rejects(prepare(thread), /reference/)
  }
  assert.deepEqual(clicks, [32, 32])
})
test('unlabeled buttons, lookalike text, multiple controls and a composer cannot change a discussion', async (t) => {
  const { settings, bind, prepare, clicks } = await threadWindow(t)
  for (const control of [
    '32 text (文本) Resolve ID: status',
    '32 button (按钮) Resolve',
    '32 button (按钮) Delete comment ID: status',
    '32 hyperlink (超链接) Resolve ID: status',
  ]) {
    settings.control = control
    const thread = await bind()
    assert.equal(thread.status, null)
    await assert.rejects(prepare(thread), /No verified/)
  }
  delete settings.control
  settings.extra = ['34 button (按钮) Reopen thread ID: other']
  await assert.rejects(prepare(await bind()), /isolate/)
  await assert.rejects(bind(30, 34), /Multiple/)
  settings.extra = ['34 text field (编辑) (settable, string) Reply']
  await assert.rejects(prepare(await bind()), /composer/)
  settings.extra = ['34 text (文本) Mira', '35 text (文本) Resolve']
  await assert.rejects(bind(30, 31), /Ambiguous/)
  settings.noImage = true
  await assert.rejects(bind(), /screenshot/)
  assert.deepEqual(clicks, [])
})
test('sidebar drift and confirmation mismatch cancel the plan before any click', async (t) => {
  const { settings, bind, prepare, submit, clicks } = await threadWindow(t)
  const plan = await prepare(await bind())
  await assert.rejects(submit(plan, { status: 'open' }), /preview/)
  const next = await prepare(await bind())
  settings.message = 'New content'
  await assert.rejects(submit(next), /sidebar changed/)
  await assert.rejects(submit(next), /preview/)
  assert.deepEqual(clicks, [])
})
test('a disappearing row and a lost response never count as a verified status change', async (t) => {
  for (const fault of ['disappear', 'fail']) {
    const { bind, prepare, submit, clicks } = await threadWindow(t, { [fault]: true })
    const preview = await prepare(await bind())
    const done = await submit(preview)
    assert.equal(done.verified, false)
    await assert.rejects(submit(preview), /preview/)
    assert.deepEqual(clicks, [32])
  }
})
