import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, parseDesktop } from '../desktop.mjs'
const tabs = (names = []) => [
  '200 document (文档) Paper Value: https://app.paper.design/www/desktop/app-bar ID: RootWebArea',
  '201 text (文本) Dashboard',
  ...names.map((n, i) => 202 + i + ' text (文本) ' + n),
]
function dash(items = [], view = 'Files', team = 'Team A', opened = []) {
  const path = view === 'Recents' ? '' : view.toLowerCase()
  return [
    'Window: "Dashboard", App: Paper.exe.',
    '1 document (文档) ' +
      view +
      ' · Paper Value: https://app.paper.design/' +
      path +
      ' ID: RootWebArea',
    '2 group (组) ID: root',
    '3 hyperlink (链接) Recents Value: https://app.paper.design/',
    '4 button (按钮) ' + team + ' ID: team',
    '5 image (图形)',
    '6 text (文本) ' + team,
    '7 button (按钮) Free',
    '8 hyperlink (链接) Files Value: https://app.paper.design/files',
    '9 hyperlink (链接) Archive Value: https://app.paper.design/archive',
    '10 text (标题) ' + view,
    ...(view === 'Files'
      ? ['11 button (按钮) New folder ID: new-folder', '12 button (按钮) New file ID: new-file']
      : []),
    ...(items.length ? items : ['14 text (文本) No files yet']),
    ...tabs(opened),
  ].join('\n')
}
function card(name = 'Report', i = 30, type = 'file') {
  return [
    i + ' group (组)',
    i + 1 + ' text (文本) ' + name,
    i + 2 + ' group (组) ID: card-' + i,
    i + 3 + ' text (文本) ' + (type === 'folder' ? '2 files' : 'Edited 1 day ago'),
    i + 4 + ' image (图形)',
  ]
}
const field = (value) => [
  '22 group (组)',
  '23 text field (编辑) (settable, string) Value: ' + value,
]
const menu = [
  '40 group (组)',
  '41 menu (菜单) ID: context',
  '42 menu item (菜单项目) Open ID: open',
  '43 menu item (菜单项目) Rename ID: rename',
  '44 menu item (菜单项目) Duplicate ID: copy',
  '45 text (文本) Move to…',
  '46 menu item (菜单项目) Archive ID: archive',
]
const restore = [
  '40 group (组)',
  '41 menu (菜单) ID: context',
  '42 menu item (菜单项目) Restore ID: restore',
]
function editor(name = 'Untitled', draft) {
  return [
    'Window: "' + name + '", App: Paper.exe.',
    '20 document (文档) ' +
      name +
      ' · Paper Value: https://app.paper.design/file/doc1/Pa4 ID: RootWebArea',
    '21 group (组) ID: root',
    '22 text (文本) Canvas',
    '23 button (按钮) File',
    draft == null
      ? '31 button (按钮) ' + name
      : '32 text field (编辑) (settable, string) Value: ' + draft,
    '33 button (按钮) ID: base-ui-a',
    '34 image (图形)',
    '35 tab (选项卡)',
    '36 tab item (选项卡项目) (selectable) Design ID: base-ui-b',
    ...tabs([name]),
  ].join('\n')
}
async function session(t, tree, ...states) {
  const window = { app: 'C:\\Paper\\Paper.exe' },
    trace = []
  function advance(evt) {
    trace.push(evt)
    assert.ok(states.length, 'Unexpected input')
    tree = states.shift()
  }
  const c = await openDesktop(
    {
      get_window_state: async () => ({ window, accessibility: { tree } }),
      click: async (a) => advance([a.element_index, a.mouse_button ?? a.click_count ?? 1]),
      press_key: async (a) => advance(a.key),
      set_value: async (a) => advance([a.element_index, a.value]),
    },
    window,
  )
  t.after(() => c.close())
  const call = (n, a = {}) => c.call(n, a)
  const list = () => call('list_resources', { includeArchived: true })
  const step = (r, extra = {}) => call('continue_resource', { ...r.continueWith, ...extra })
  const arc = (r, extra = {}) => call('continue_archive', { ...r.continueWith, ...extra })
  const start = await list()
  return { trace, start, call, list, step, arc }
}
test('card ID survives a read, opens by fileId alone, and does not pretend to be a permanent ID', async (t) => {
  const { start, list, call, trace } = await session(t, dash(card()), editor('Report'))
  const row = start.resources[0]
  assert.match(row.id, /^dr1\./)
  assert.equal((await list()).resources[0].id, row.id)
  const r = await call('open_file', { fileId: row.id })
  assert.equal(r.fileId, 'doc1')
  assert.equal(r.pageId, 'Pa4')
  assert.equal(r.titleMatches, true)
  assert.deepEqual(trace, [[31, 2]])
  await assert.rejects(call('open_file', { fileId: row.id }))
  assert.equal((await list()).resources[0].id, 'doc1')
})
test('one temporary file reference previews, reviews, commits and checks a dashboard rename', async (t) => {
  const { start, call, step, trace } = await session(
    t,
    dash(card()),
    dash(menu),
    dash(field('Report')),
    dash(field('新设计')),
    dash(card('新设计')),
  )
  const resourceId = start.resources[0].id
  const same = await call('rename_resource', { resourceId, name: '  Report ' })
  assert.equal(same.unchanged, true)
  const r = await call('rename_resource', { resourceId, name: '  新设计 ' })
  assert.deepEqual(trace, [])
  const opened = await step(r)
  assert.equal(opened.after.dashboard.resourceMenu.commands.move, undefined)
  const ready = await step(opened)
  const staged = await step(ready)
  await assert.rejects(step(staged, { confirmName: 'other' }), /exact staged/)
  const done = await step(staged, { confirmName: '新设计' })
  assert.equal(done.verified, true)
  assert.equal(done.persisted, false)
  assert.notEqual(done.id, resourceId)
  assert.deepEqual(trace, [[31, 'right'], [43, 1], [23, '新设计'], 'Return'])
  await assert.rejects(call('rename_resource', { resourceId, name: 'wrong' }))
})
test('reviewed creation in Files binds team, checks new document ID, applies a trimmed name and verifies it', async (t) => {
  const { call, step, trace } = await session(
    t,
    dash(),
    editor(),
    editor('Untitled', 'Untitled'),
    editor('Untitled', '交付'),
    editor('交付'),
  )
  await assert.rejects(call('create_file', { parentId: 'unknown' }))
  let r = await call('create_file', { name: ' 交付 ' })
  assert.equal(r.applied, false)
  await assert.rejects(step(r, { confirmTeam: 'Team B' }))
  assert.deepEqual(trace, [])
  r = await step(r, { confirmTeam: 'Team A' })
  assert.equal(r.next, 'open-title')
  r = await step(await step(r))
  assert.equal(r.next, 'commit-name')
  r = await step(r, { confirmName: '交付' })
  assert.equal(r.created, true)
  assert.equal(r.name, '交付')
  assert.equal(r.id, 'doc1')
  assert.deepEqual(trace, [[12, 1], [31, 1], [32, '交付'], 'Return'])
})
test('team folder naming requires a verified resulting folder, no guess from a card title', async (t) => {
  const { call, step, trace } = await session(
    t,
    dash(),
    dash(field('Untitled project')),
    dash(field('稿件')),
    dash(card('稿件', 30, 'folder')),
  )
  let r = await call('create_folder', { name: '稿件' })
  r = await step(r, { confirmTeam: 'Team A' })
  r = await step(r)
  r = await step(r, { confirmName: '稿件' })
  assert.equal(r.type, 'folder')
  assert.equal(r.created, true)
  assert.deepEqual(trace, [[11, 1], [23, '稿件'], 'Return'])
  await assert.rejects(call('open_file', { fileId: r.id }))
})
test('a card duplicate is never silently substituted by New file', async (t) => {
  const { call, step, trace, start } = await session(
    t,
    dash(card()),
    dash(menu),
    editor('Report copy'),
  )
  const r = await call('create_file', { cloneFileId: start.resources[0].id })
  const opened = await step(r)
  assert.equal(opened.next, 'duplicate')
  await assert.rejects(step(opened))
  const done = await step(opened, { confirmTeam: 'Team A' })
  assert.equal(done.name, 'Report copy')
  assert.equal(done.created, true)
  assert.deepEqual(trace, [
    [31, 'right'],
    [44, 1],
  ])
})
test('cancel before staging invalidates the operation and the old card', async (t) => {
  const { call, step, trace, start } = await session(
    t,
    dash(card()),
    dash(menu),
    dash(field('Report')),
    dash(card()),
  )
  const first = await call('rename_resource', { resourceId: start.resources[0].id, name: 'draft' })
  const opened = await step(await step(first))
  const canceled = await call('cancel_resource_operation', { revision: opened.after.revision })
  assert.equal(canceled.closed, true)
  await assert.rejects(step(opened))
  assert.deepEqual(trace, [[31, 'right'], [43, 1], 'Escape'])
})
test('wrong team and missing editor stop after creation, never repeat', async (t) => {
  const { call, step, trace } = await session(t, dash(), dash(field('Untitled'), 'Files', 'Team B'))
  const r = await call('create_folder', { name: '稿件' })
  const out = await step(r, { confirmTeam: 'Team A' })
  assert.equal(out.stopped, true)
  assert.equal(out.mayHaveApplied, true)
  await assert.rejects(step(r, { confirmTeam: 'Team A' }))
  assert.deepEqual(trace, [[11, 1]])
})
test('duplicate labels have no editable IDs. Unrelated or duplicate commands and disabled text fail closed', async (t) => {
  const { start } = await session(t, dash([...card(), ...card('Report', 50)]))
  assert.ok(start.resources.every((r) => !r.id))
  assert.equal(
    parseDesktop(dash([...menu, '51 menu item (菜单项目) Rename ID: other'])).dashboard
      .resourceMenu,
    undefined,
  )
  assert.equal(
    parseDesktop(dash(['49 text field (编辑) (settable, string) Value: wrong'])).dashboard
      .nameEditor,
    undefined,
  )
  assert.equal(parseDesktop(dash(menu)).dashboard.resourceMenu.commands.move, undefined)
})
for (const restoring of [false, true])
  test(
    'review ' +
      (restoring ? 'restore' : 'archive') +
      ' with separate submit and destination checks',
    async (t) => {
      const source = restoring ? 'Archive' : 'Files',
        destination = restoring ? 'Files' : 'Archive'
      const { call, arc, trace, start } = await session(
        t,
        dash(card(), source),
        dash(restoring ? restore : menu, source),
        dash([], source),
        dash(card(), destination),
      )
      const id = start.resources[0].id,
        operation = restoring ? 'unarchive' : 'archive'
      const r = await call(operation + '_resources', { resourceIds: [id] })
      assert.equal(r.applied, false)
      const opened = await arc(r)
      assert.equal(opened.requiresConfirmation, true)
      const confirm = { confirmResourceId: id, confirmName: 'Report', confirmOperation: operation }
      await assert.rejects(arc(opened))
      await assert.rejects(arc(opened, { ...confirm, confirmName: 'wrong' }))
      const submitted = await arc(opened, confirm)
      await assert.rejects(arc(opened, confirm))
      assert.equal(submitted.next, 'destination')
      const out = await arc(submitted)
      assert.equal(out.destinationObserved, true)
      assert.equal(out.items[0].archived, !restoring)
      assert.equal(out.verified, false)
      assert.deepEqual(trace, [
        [31, 'right'],
        [restoring ? 42 : 46, 1],
        [restoring ? 8 : 9, 1],
      ])
    },
  )
test('a missing command stops before archive. Batch, stale and cross-team IDs are rejected', async (t) => {
  const { call, arc, start, trace } = await session(t, dash(card()), dash(menu.slice(0, -1)))
  const id = start.resources[0].id
  await assert.rejects(call('archive_resources', { resourceIds: [id, id] }))
  await assert.rejects(call('unarchive_resources', { resourceIds: [id] }))
  const r = await call('archive_resources', { resourceIds: [id] })
  const opened = await arc(r)
  assert.equal(opened.stopped, true)
  assert.equal(opened.mayHaveApplied, false)
  assert.deepEqual(trace, [[31, 'right']])
})
test('ambiguous title fields disable both ID allocation and indexed navigation', async (t) => {
  const { start, call, trace } = await session(t, dash([...card(), ...field('a'), ...field('b')]))
  assert.equal(start.dashboard.ambiguousEditor, true)
  assert.equal(start.resources[0].id, undefined)
  await assert.rejects(call('open_file', { fileId: 'doc1' }))
  await assert.rejects(
    call('open_file', {
      source: 'card',
      view: 'Files',
      index: 31,
      name: 'Report',
      revision: start.revision,
    }),
  )
  await assert.rejects(call('create_folder', { name: 'Target' }))
  assert.deepEqual(trace, [])
})
const siblings = [...card(), ...card('Design', 60, 'folder')]
const movable = menu.map((l) =>
  l.startsWith('45 ') ? '45 menu item (菜单项目) Move to… ID: move' : l,
)
const picker = [
  ...movable,
  '51 menu (菜单) Move to… ID: picker',
  '52 menu item (菜单项目) Design ID: destination',
]
test('moving checks both siblings and requires confirmation at the exact submenu', async (t) => {
  const { start, call, trace } = await session(
    t,
    dash(siblings),
    dash(movable),
    dash(picker),
    dash(card('Design', 30, 'folder')),
  )
  const [file, folder] = start.resources.map((r) => r.id)
  const move = (resourceIds, parentId) => call('move_resources', { resourceIds, parentId })
  await assert.rejects(move([file, folder], folder))
  await assert.rejects(move([folder], folder))
  await assert.rejects(move([folder], file))
  await assert.rejects(move([file], 'dr1.stale'))
  const step = (r, extra = {}) => call('continue_move', { ...r.continueWith, ...extra })
  const plan = await move([file], folder)
  assert.equal(plan.applied, false)
  assert.deepEqual(trace, [])
  const first = await step(plan)
  const ready = await step(first)
  assert.equal(ready.requiresConfirmation, true)
  const confirm = {
    confirmResourceId: file,
    confirmName: 'Report',
    confirmParentId: folder,
    confirmParentName: 'Design',
  }
  await assert.rejects(step(ready))
  await assert.rejects(step(ready, { ...confirm, confirmParentId: file }))
  const done = await step(ready, confirm)
  assert.equal(done.sourceRemoved, true)
  assert.equal(done.verified, false)
  assert.equal(done.destinationObserved, false)
  await assert.rejects(step(ready, confirm))
  assert.deepEqual(trace, [
    [31, 'right'],
    [45, 1],
    [52, 1],
  ])
})
test('a disabled Move to label and duplicate destination names never dispatch a move', async (t) => {
  for (const disabled of [true, false]) {
    const { start, call, trace } = await session(
      t,
      dash(siblings),
      dash(disabled ? menu : movable),
      dash([...picker, '53 menu item (菜单项目) Design ID: other']),
    )
    const [file, folder] = start.resources.map((r) => r.id)
    let r = await call('move_resources', { resourceIds: [file], parentId: folder })
    r = await call('continue_move', r.continueWith)
    if (!disabled) r = await call('continue_move', r.continueWith)
    assert.equal(r.stopped, true)
    assert.equal(r.mayHaveApplied, false)
    assert.equal(trace.length, disabled ? 1 : 2)
  }
})
