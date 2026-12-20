import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, parseDesktop } from '../desktop.mjs'
import { fileTarget, resourceSession } from '../src/desktop/workspace-resources.mjs'

const win = { app: 'C:\\Paper\\Paper.exe' }
const tabs = (name) => [
  '100 document (文档) Paper Value: https://app.paper.design/www/desktop/app-bar ID: RootWebArea',
  '101 text (文本) Dashboard',
  '102 text (文本) ' + name,
]
const file = (name = 'Example', draft) =>
  [
    'Window: "' + name + '", App: Paper.exe.',
    '20 document (文档) ' +
      name +
      ' · Paper Value: https://app.paper.design/file/id-1/Pa4 ID: RootWebArea',
    '21 group (组) ID: root',
    '22 text (文本) Example',
    '23 button (按钮) File',
    '24 text (文本) Pages',
    '25 button (按钮)',
    '26 group (组)',
    '27 text (文本) Example',
    '28 group (组)',
    '29 text (文本) Frame',
    '30 button (按钮) What’s new ID: next',
    draft === undefined
      ? '31 button (按钮) ' + name
      : '32 text field (编辑) (settable, string) Value: ' + draft,
    '33 button (按钮) ID: base-ui-a',
    '34 image (图形)',
    '35 tab (选项卡)',
    '36 tab item (选项卡项目) (selectable) Design ID: base-ui-b',
    ...tabs(name),
  ].join('\n')
const dashboard = (content, view = 'Recents') =>
  [
    'Window: "Dashboard", App: Paper.exe.',
    '40 document (文档) ' +
      view +
      ' · Paper Value: https://app.paper.design/' +
      (view === 'Archive' ? 'archive' : '') +
      ' ID: RootWebArea',
    '41 group (组) ID: root',
    '42 combo box (组合框) (settable, string) Search Description: Search ID: base-ui-search',
    ...content,
    ...tabs('Example'),
  ].join('\n')
const list = [
  '50 text (标题) Recents',
  '51 button (切换按钮) Grid view',
  '52 button (切换按钮) List view',
  '53 button (按钮) (disabled) Name',
  '54 button (按钮) (disabled) Edited',
  '55 button (按钮) (disabled) Created',
  '56 button (按钮) (disabled) Created by',
  '57 group (组)',
  '58 image (图形)',
  '59 text (文本) Scratchpad',
  '60 image (图形)',
  '61 text (文本) Your permanent draft',
  '62 text (文本) 1 day ago',
  '63 group (组) Example 4 hours ago 3 days ago Someone',
  '64 image (图形)',
  '65 text (文本) Example',
  '66 text (文本) 4 hours ago',
  '67 text (文本) 3 days ago',
  '68 text (文本) Someone',
]
const search = dashboard([
  '70 button (按钮) Dismiss',
  '71 list (列表) (settable, string)',
  '72 group (组) Recents',
  '73 list item (选项) (selectable) Example Edited 4h ago ID: base-ui-search-0',
  '74 button (按钮) Dismiss',
])
const dash = dashboard(list)
const mock = async (initial, transitions, trace) => {
  let tree = initial
  function send(step) {
    trace.push(step)
    tree = transitions.shift() ?? tree
  }
  return openDesktop(
    {
      get_window_state: async () => ({ window: win, accessibility: { tree } }),
      click: async (a) => send(a.element_index),
      set_value: async (a) => send([a.element_index, a.value]),
      press_key: async (a) => send(a.key),
    },
    win,
  )
}
const context = (p) => ({
  revision: p.revision,
  view: p.dashboard?.view,
  file: p.file,
  page: p.page,
})
test('an empty name leaves the active title untouched and closes editing', async (t) => {
  const trace = [],
    d = await mock(file(), [file('Example', 'Example'), file()], trace)
  t.after(() => d.close())
  const p = await d.call('get_basic_info')
  const start = await d.call('begin_rename_resource', {
    ...context(p),
    resourceId: p.file,
    expectedName: p.title,
  })
  const result = await d.call('rename_resource', {
    ...context(start.after),
    resourceId: p.file,
    name: '  ',
  })
  assert.equal(result.unchanged, true)
  assert.equal(result.name, 'Example')
  assert.deepEqual(trace, [31, 'Escape'])
})
test('exact file routes only, no guessing by card title or reusing an ambiguous tab', () => {
  for (const input of ['id-1', '/file/id-1', 'https://app.paper.design/file/id-1/Pa4'])
    assert.equal(fileTarget(input).id, 'id-1')
  for (const input of [
    'https://example.org/file/id-1',
    '/file/../extra',
    '/file/x/y/z',
    '/file/%20',
  ])
    assert.throws(() => fileTarget(input))
  const observe = resourceSession()
  observe(parseDesktop(file()))
  const known = parseDesktop(dash)
  observe(known)
  assert.equal(known.tabs[1].id, 'id-1')
  assert.equal(known.dashboard.resources[1].id, undefined)
  const ambiguous = parseDesktop(dash + '\n103 text (文本) Example')
  observe(ambiguous)
  assert.ok(ambiguous.tabs.every((t) => !t.id))
  const again = parseDesktop(dash)
  observe(again)
  assert.equal(again.tabs[1].id, undefined)
})
test('ID opens verified tab, compares page and keeps dashboard cards separate', async (t) => {
  const trace = [],
    d = await mock(file(), [dash, file()], trace)
  t.after(() => d.close())
  const first = await d.call('list_resources')
  assert.equal(first.resources[0].active, true)
  await d.call('show_dashboard', context(first))
  const page = await d.call('list_resources', { limit: 1 })
  assert.equal(page.truncated, true)
  assert.equal(page.resources[0].draft, true)
  const filtered = await d.call('list_resources', { query: 'exAMP' })
  assert.deepEqual(
    filtered.resources.map((r) => [r.name, r.created, r.edited]),
    [['Example', '3 days ago', '4 hours ago']],
  )
  await assert.rejects(d.call('open_file', { ...context(filtered), fileId: 'unknown' }))
  const current = await d.call('list_resources')
  const result = await d.call('open_file', {
    ...context(current),
    fileId: current.openFiles[0].url + '/Pa9',
  })
  assert.equal(result.idMatches, true)
  assert.equal(result.pagePreserved, true)
  assert.equal(result.requestedPage, 'Pa9')
  assert.deepEqual(trace, [101, 102])
})
test('dashboard search modal isolates results, a closed or filtered search is never authoritative', async (t) => {
  const trace = [],
    d = await mock(dash, [search, dash], trace)
  t.after(() => d.close())
  let current = await d.call('list_resources')
  await d.call('search_resources', { ...context(current), query: '' })
  current = await d.call('list_resources')
  assert.equal(current.resources[0].source, 'search')
  assert.equal(current.resources[0].index, 73)
  assert.equal(current.complete, false)
  await assert.rejects(d.call('select_resource_view', { ...context(current), target: 'Archive' }))
  await d.call('close_resource_search', context(current))
  assert.deepEqual(trace, [42, 'Escape'])
  const empty = parseDesktop(
    search.replace(
      '73 list item (选项) (selectable) Example Edited 4h ago ID: base-ui-search-0',
      '73 text (文本) No results',
    ),
  )
  assert.equal(empty.dashboard.search.noResults, true)
  assert.equal(empty.dashboard.empty, false)
})
test('archive listing is opt-in and unsupported folder queries are rejected', async (t) => {
  const d = await mock(dashboard(['50 text (标题) Archive', ...list.slice(1)], 'Archive'), [], [])
  t.after(() => d.close())
  assert.equal((await d.call('list_resources')).resources.length, 0)
  const archive = await d.call('list_resources', { includeArchived: true })
  assert.equal(archive.resources[1].archived, true)
  await assert.rejects(d.call('list_resources', { parentId: 'unknown' }))
})
test('file rename requires checked field, matching file, staged name and explicit commit', async (t) => {
  const trace = [],
    d = await mock(
      file(),
      [file('Example', 'Example'), file('Example', '新标题'), file('新标题')],
      trace,
    )
  t.after(() => d.close())
  const args = (p) => ({ ...context(p), resourceId: p.file })
  let p = await d.call('get_basic_info')
  await assert.rejects(
    d.call('begin_rename_resource', { ...args(p), resourceId: 'other', expectedName: p.title }),
  )
  p = await d.call('get_basic_info')
  const start = await d.call('begin_rename_resource', { ...args(p), expectedName: p.title })
  assert.equal(start.editorReady, true)
  p = start.after
  await assert.rejects(d.call('commit_field', context(p)), /title editor/)
  await assert.rejects(d.call('rename_resource', { ...args(p), name: 'bad\nname' }))
  const staged = await d.call('rename_resource', { ...args(p), name: ' 新标题 ' })
  assert.equal(staged.staged, true)
  await assert.rejects(d.call('commit_resource_name', { ...args(staged.after), name: '新标题' }))
  await assert.rejects(
    d.call('commit_resource_name', {
      ...args(staged.after),
      name: 'unreviewed',
      confirmRename: true,
    }),
  )
  p = await d.call('get_basic_info')
  const result = await d.call('commit_resource_name', {
    ...args(p),
    name: '新标题',
    confirmRename: true,
  })
  assert.equal(result.titleMatches, true)
  assert.equal(result.verified, false)
  assert.deepEqual(trace, [31, [32, '新标题'], 'Return'])
})
test('escape cancels the title editor, arbitrary text fields are not title fields', async (t) => {
  const trace = [],
    d = await mock(file('Example', 'Example'), [file()], trace)
  t.after(() => d.close())
  const p = await d.call('get_basic_info')
  const out = await d.call('cancel_resource_name', { ...context(p), resourceId: p.file })
  assert.equal(out.editorClosed, true)
  assert.deepEqual(trace, ['Escape'])
  assert.equal(
    parseDesktop(file('Example', 'test').replace('Design ID:', 'Other ID:')).resourceTitle,
    undefined,
  )
})
