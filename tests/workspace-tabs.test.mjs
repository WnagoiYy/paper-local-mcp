import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, parseDesktop } from '../desktop.mjs'
const editor = (title, id, page = '') => [
  '20 document (文档) ' +
    title +
    ' · Paper Value: https://app.paper.design/file/' +
    id +
    page +
    ' ID: RootWebArea',
  '21 group (组) ID: root',
  '22 text (文本) ' + title + ' canvas',
  '23 button (按钮) File',
  '24 text (文本) Pages',
  '25 button (按钮)',
  '26 group (组)',
  '27 text (文本) Example',
  '28 group (组)',
  '29 text (文本) Frame',
  '30 button (按钮) What’s new ID: next',
  '31 combo box (组合框) (settable, string) Width Value: 42 ID: w',
]
const dashboard = (files = false) => [
  '40 document (文档) ' +
    (files ? 'Files' : 'Recents') +
    ' · Paper Value: https://app.paper.design/' +
    (files ? 'files' : '') +
    ' ID: RootWebArea',
  '41 group (组) ID: root',
  '42 hyperlink (链接) Recents Value: https://app.paper.design/',
  '43 hyperlink (链接) Files Value: https://app.paper.design/files',
  '44 button (按钮) What’s new ID: next',
  '45 text (标题) ' + (files ? 'Files' : 'Recents'),
  '46 button (按钮) New file ID: new',
  ...(files
    ? ['47 button (按钮) New folder ID: next', '48 text (文本) No files yet']
    : [
        '50 group (组)',
        '51 text (文本) Scratchpad',
        '52 image (图形)',
        '53 text (文本) Your permanent draft',
        '54 group (组) Example 1 user in this file Edited 2 hours ago',
        '55 text (文本) Example',
        '56 group (组) 1 user in this file',
        '57 group (组) ID: base-ui-test',
        '58 text (文本) Edited 2 hours ago',
        '59 group (组)',
        '60 text (文本) Example',
        '61 group (组) ID: base-ui-other',
        '62 text (文本) Edited just now',
      ]),
]
const tabs = [
  '100 document (文档) Paper Value: https://app.paper.design/www/desktop/app-bar ID: RootWebArea',
  '101 group (组) ID: root',
  '102 text (文本) Dashboard',
  '103 text (文本) Example',
]
const windowTree = (title, ...parts) =>
  ['Window: "' + title + '", App: Paper.exe.', ...parts.flat(), ...tabs].join('\n')
const example = editor('Example', 'example', '/p2')
const recent = windowTree('Dashboard', example, dashboard())
const active = windowTree('Example', dashboard(), editor('Old', 'old', '/p3'), example)
const files = windowTree('Dashboard', example, dashboard(true))
test('frontmost title scopes inspector, file id and layers even with other mounted documents', () => {
  const p = parseDesktop(active)
  assert.equal(p.file, 'example')
  assert.equal(p.page, 'p2')
  assert.deepEqual(p.text, ['Example canvas'])
  assert.equal(p.layers[0].name, 'Frame')
  assert.equal(p.fields.width.value, '42')
  assert.throws(
    () => parseDesktop(windowTree('Example', example, editor('Example', 'other', '/p3'))),
    /ambiguous/,
  )
  assert.throws(
    () => parseDesktop(windowTree('Dashboard', editor('Dashboard', 'other'), dashboard())),
    /ambiguous/,
  )
  assert.throws(() => parseDesktop(windowTree('Unknown', example)), /unavailable/)
  assert.throws(
    () => parseDesktop(windowTree('Example', editor('Example', 'x', '/p1/a/b'))),
    /address/,
  )
  assert.equal(parseDesktop(windowTree('Example', editor('Example', 'x'))).page, null)
})
test('dashboard has no hidden editor controls, selected and repeated file titles are preserved', () => {
  const p = parseDesktop(recent)
  assert.equal(p.file, undefined)
  assert.deepEqual(p.layers, [])
  assert.deepEqual(p.props, {})
  assert.deepEqual(p.text, [])
  assert.deepEqual(
    p.dashboard.resources.map((r) => [r.type, r.index]),
    [
      ['scratchpad', 51],
      ['file', 55],
      ['file', 60],
    ],
  )
  assert.equal(p.dashboard.complete, false)
  assert.equal(parseDesktop(files).dashboard.empty, true)
})
const win = { app: 'C:\\Paper\\Paper.exe' }
function session(initial, transitions, clicks) {
  let tree = initial
  return openDesktop(
    {
      get_window_state: async () => ({ window: win, accessibility: { tree } }),
      click: async (input) => {
        clicks.push([input.element_index, input.click_count])
        tree = transitions.shift() ?? tree
      },
    },
    win,
  )
}
test('MCP file navigation binds card, view and revision and blocks edits without a page ID', async () => {
  const clicks = []
  const d = await session(
    active,
    [recent, windowTree('Example', editor('Example', 'example')), active],
    clicks,
  )
  try {
    const first = await d.call('list_resources')
    assert.equal(first.resources[0].name, 'Example')
    const dash = (
      await d.call('show_dashboard', {
        revision: first.revision,
        file: first.file,
        page: first.page,
      })
    ).after
    await assert.rejects(
      d.call('duplicate_nodes', { revision: dash.revision, file: first.file, page: first.page }),
    )
    const args = {
      revision: dash.revision,
      view: 'Recents',
      source: 'card',
      name: 'Example',
      index: 55,
    }
    const opened = await d.call('open_file', args)
    assert.equal(opened.titleMatches, true)
    assert.equal(opened.after.page, null)
    await assert.rejects(d.call('open_file', args))
    await assert.rejects(
      d.call('duplicate_nodes', { revision: opened.after.revision, file: 'example', page: null }),
    )
    const select = await d.call('select_page', {
      revision: opened.after.revision,
      file: 'example',
      page: null,
      name: 'Example',
      index: 27,
    })
    assert.equal(select.after.page, 'p2')
    assert.deepEqual(clicks, [
      [102, undefined],
      [55, 2],
      [27, undefined],
    ])
  } finally {
    await d.close()
  }
})
test('workspace create buttons are scoped to Files with explicit current team and matching button', async () => {
  const clicks = []
  const d = await session(recent, [files, files, files], clicks)
  try {
    const first = await d.call('list_resources')
    const view = (
      await d.call('select_resource_view', {
        revision: first.revision,
        view: 'Recents',
        target: 'Files',
      })
    ).after
    const args = { view: 'Files', revision: view.revision, expectedButton: 47 }
    await assert.rejects(d.call('create_folder', args))
    await assert.rejects(d.call('create_file', { ...args, createInCurrentTeam: true }))
    const folder = await d.call('create_folder', {
      ...args,
      createInCurrentTeam: true,
      revision: (await d.call('list_resources')).revision,
    })
    assert.equal(folder.verified, false)
    await d.call('create_file', {
      ...args,
      createInCurrentTeam: true,
      expectedButton: 46,
      revision: folder.after.revision,
    })
    assert.deepEqual(
      clicks.map((c) => c[0]),
      [43, 47, 46],
    )
  } finally {
    await d.close()
  }
})
