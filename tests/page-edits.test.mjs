import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, parseDesktop } from '../desktop.mjs'
import { pageBindings, pageMenu } from '../src/desktop/page-edits.mjs'

const choices = [
  'Page',
  'Arrow',
  'Padlock',
  'Check',
  'Cross',
  'Info',
  'Question',
  'Design',
  'Vector',
  'Images',
  'Table',
  'Presentation',
  'Blueprint',
  'Swatches',
  'Bar chart',
  'Line chart',
  'Pie chart',
  'Junk',
]
function menu(current, options = choices) {
  const lines = [
    '30 group (组)',
    '31 group (组)',
    '32 menu (菜单) ID: menu',
    '33 menu item (菜单项目) Copy link ID: copy',
    '34 menu item (菜单项目) Rename page ID: rename',
    '35 menu item (菜单项目) Page icon… ID: icon',
    '36 image (图形)',
  ]
  if (current !== undefined) {
    lines.push('37 group (组)', '38 menu (菜单) Page icon… ID: sub', '39 group (组)')
    options.forEach((label, i) => {
      const id = 100 + 3 * i
      lines.push(
        id + ' menu item (菜单项目) ' + label + ' ID: option-' + i,
        id + 1 + ' image (图形)',
      )
      if (current.includes(label)) lines.push(id + 2 + ' image (图形)')
    })
  }
  lines.push('40 separator (分隔符)', '41 menu item (菜单项目) Delete page ID: delete')
  return lines
}
const tree = (page, middle) =>
  [
    '1 document (文档) Demo · Paper Value: https://app.paper.design/file/demo/' +
      page +
      '/n1 ID: RootWebArea',
    '2 group (组) ID: root',
    '3 text (文本) Pages',
    '4 button (按钮)',
    '5 image (图形)',
    ...middle,
    '20 group (组)',
    '21 text (文本) Aa',
    '22 text (文本) Body',
    '23 button (按钮) What’s new ID: bottom',
  ].join('\n')
const section = (names, editing = -1, value = '') => [
  '6 group (组)',
  ...names.map((name, i) =>
    i === editing
      ? '18 text field (编辑) (settable, string) Value: ' + value
      : 7 + i + ' text (文本) ' + name,
  ),
]
const read = (page, names) => parseDesktop(tree(page, section(names)))
test('Paper page menu wins over the generic component menu. Only an exact, complete and single-checked list is actionable', () => {
  const p = parseDesktop(tree('p1', menu(['Junk'])))
  assert.equal(p.pageMenu.current, 'paper')
  assert.equal(p.pageMenu.options.length, 18)
  assert.equal(p.pageMenu.options.find((o) => o.icon === 'bar-chart').index, 142)
  assert.equal(p.pageMenu.options[0].icon, null)
  assert.deepEqual(p.pages, [])
  assert.deepEqual(p.layers, [])
  assert.equal(pageMenu(menu()).state, 'context')
  for (const malformed of [
    menu([]),
    menu(['Page', 'Arrow']),
    menu(['Page'], choices.slice(0, -1)),
    menu(['Page'], [...choices, 'Unknown']),
    menu(['Page'], [...choices, 'Page']),
    menu(['Page']).map((l) => l.replace(/^100 /, '41 ')),
    menu(['Page']).filter((l) => !l.includes('Rename page')),
  ])
    assert.equal(pageMenu(malformed).state, 'unrecognized')
})
test('only explicit navigation binds IDs. Duplicate names, changed order, file switch and delayed navigation do not bind', () => {
  const b = pageBindings()
  const first = read('p1', ['Aa', 'B'])
  assert.deepEqual(
    first.pages.map((r) => r.name),
    ['Aa', 'B'],
  )
  assert.deepEqual(
    first.layers.map((r) => r.name),
    ['Body'],
  )
  b.observe(first)
  const late = read('p1', ['Aa', 'B'])
  b.record(first, late, 'B')
  assert.equal(late.pages[1].pageId, undefined)
  const second = read('p2', ['Aa', 'B'])
  b.observe(second)
  b.record(first, second, 'B')
  assert.equal(second.pages[1].pageId, 'p2')
  for (const p of [
    read('p2', ['B', 'B']),
    read('p2', ['B', 'Aa']),
    { ...read('p2', ['Aa', 'B']), file: 'changed' },
  ]) {
    b.observe(p)
    b.record(first, p, 'B')
    assert.ok(p.pages.every((r) => !r.pageId))
  }
})
async function session(t) {
  const win = { app: 'process:C:\\Paper\\Paper.exe', id: 111 }
  const state = { names: ['A', 'B'], active: 0, editing: -1, icons: ['Page', 'Page'], events: [] }
  const ids = ['p1', 'p2']
  const fake = {
    get_window_state: async () => ({
      window: win,
      accessibility: {
        tree: tree(
          ids[state.active],
          state.menu
            ? menu(state.menu === 'icons' ? [state.icons[state.active]] : undefined)
            : section(state.names, state.editing, state.value),
        ),
      },
    }),
    click: async ({ element_index: i, mouse_button, click_count }) => {
      state.events.push(i)
      if (i === 4) {
        ids.push(state.reuse ? 'p2' : 'p3')
        state.names.push('Page ' + (state.names.length + 1))
        state.icons.push('Page')
        state.active = state.editing = state.names.length - 1
        state.value = state.names[state.active]
      } else if (i === 7 || i === 8 || i === 9) {
        state.active = i - 7
        if (mouse_button === 'right') state.menu = 'context'
        if (click_count === 2) {
          state.editing = state.active
          state.value = state.names[state.active]
        }
      } else if (i === 35 && state.menu === 'context') state.menu = 'icons'
      else if (state.menu === 'icons' && choices[(i - 100) / 3]) {
        if (!state.ignore) state.icons[state.active] = choices[(i - 100) / 3]
        state.menu = null
      } else throw Error('unexpected input ' + i)
    },
    press_key: async ({ key }) => {
      state.events.push(key)
      if (key === 'Escape' && state.menu) state.menu = state.menu === 'icons' ? 'context' : null
      else if (key === 'Return' && state.editing >= 0) {
        state.names[state.editing] = state.value
        state.editing = -1
      } else throw Error('unexpected key ' + key)
    },
    set_value: async ({ element_index, value }) => {
      assert.equal(element_index, 18)
      state.events.push(value)
      state.value = value
    },
  }
  const d = await openDesktop(fake, win)
  t.after(() => d.close())
  const call = (name, args = {}) => d.call(name, args)
  let view = await call('get_basic_info')
  const select = async (i) => {
    const row = view.pages[i]
    view = (
      await call('select_page', {
        revision: view.revision,
        file: view.file,
        page: view.page,
        name: row.name,
        index: row.index,
      })
    ).after
  }
  await select(1)
  await select(0)
  return {
    state,
    call,
    plan: (updates) => call('update_pages', { fileId: 'demo', updates }),
    step: (r) => call('continue_pages', r.continueWith),
  }
}
test('actual MCP schema, both page targets, current row ID retention, Chinese name, Junk and null icon reset', async (t) => {
  const { plan, step, state, call } = await session(t)
  for (const entries of [
    [{ pageId: 'wrong', icon: 'arrow' }],
    [{ pageId: 'p2', icon: 'junk' }],
    [{ pageId: 'p2' }],
    [{ pageId: 'p1', name: 'B' }],
    [
      { pageId: 'p1', name: 'C' },
      { pageId: 'p2', name: 'C' },
    ],
    [
      { pageId: 'p1', icon: null },
      { pageId: 'p1', name: 'C' },
    ],
  ])
    await assert.rejects(plan(entries))
  state.icons[0] = 'Arrow'
  let r = await plan([
    { pageId: 'p2', name: '测试', icon: 'paper' },
    { pageId: 'p1', icon: null },
  ])
  assert.equal(r.applied, false)
  assert.deepEqual(state.events, [8, 7])
  for (let i = 0; i < 24 && !r.finished; i++) {
    const count = state.events.length
    const prev = r
    r = await step(r)
    assert.equal(state.events.length, count + 1)
    if (i === 0) await assert.rejects(step(prev), /Stale/)
  }
  assert.equal(r.verified, true)
  assert.deepEqual(state.names, ['A', '测试'])
  assert.deepEqual(state.icons, ['Page', 'Junk'])
  assert.deepEqual(
    r.completed.map((x) => [x.pageId, x.icon, x.previousIcon]),
    [
      ['p2', 'paper', null],
      ['p1', null, 'arrow'],
    ],
  )
  assert.deepEqual(
    (await call('get_basic_info')).pages.map((row) => row.pageId),
    ['p1', 'p2'],
  )
  assert.ok(!state.events.includes(41))
})
test('create_page uses the generated page address and the same verified name and icon steps', async (t) => {
  const { state, call, step } = await session(t)
  await assert.rejects(call('create_page', { fileId: 'demo', name: 'B' }))
  await assert.rejects(call('create_page', { fileId: 'other' }))
  await assert.rejects(call('create_page', { fileId: 'demo', icon: null }))
  let r = await call('create_page', { fileId: 'demo', name: '交付稿', icon: 'check' })
  assert.deepEqual(state.events, [8, 7])
  assert.equal(r.next, 'create')
  for (let i = 0; i < 14 && !r.finished; i++) r = await step(r)
  assert.equal(r.created, true)
  assert.equal(r.verified, true)
  assert.equal(r.pageId, 'p3')
  assert.deepEqual(state.names, ['A', 'B', '交付稿'])
  assert.deepEqual(state.icons, ['Page', 'Page', 'Check'])
  assert.deepEqual(
    r.after.pages.map((row) => row.pageId),
    ['p1', 'p2', 'p3'],
  )
  assert.equal(state.events.filter((i) => i === 4).length, 1)
})
test('create_page keeps the native default and stops on an already known page address', async (t) => {
  const { state, call, step } = await session(t)
  const p = await call('create_page', { fileId: 'demo' })
  const r = await step(await step(p))
  assert.equal(r.name, 'Page 3')
  assert.equal(r.verified, true)
  assert.deepEqual(state.events, [8, 7, 4, 'Return'])
  state.reuse = true
  const rejected = await step(await call('create_page', { fileId: 'demo', name: 'Do not type' }))
  assert.equal(rejected.verified, false)
  assert.equal(rejected.finished, true)
  assert.ok(!state.events.includes('Do not type'))
})
test('failed icon readback stops without retry, and while a menu is open unrelated commands cannot run', async (t) => {
  const { state, plan, step, call } = await session(t)
  state.ignore = true
  let r = await plan([{ pageId: 'p1', icon: 'check' }])
  r = await step(await step(r))
  assert.equal(r.next, 'read-icon')
  await assert.rejects(
    call('commit_field', { file: 'demo', page: 'p1', revision: r.after.revision }),
    /page menu/,
  )
  for (let i = 0; i < 4; i++) r = await step(r)
  assert.equal(r.finished, true)
  assert.equal(r.verified, false)
  assert.deepEqual(r.completed, [])
  assert.equal(state.events.filter((i) => i === 109).length, 1)
})
test('interleaving a read invalidates the page plan before editing. A changed list stops at navigation', async (t) => {
  const { plan, step, state, call } = await session(t)
  const r = await plan([{ pageId: 'p2', name: 'C' }])
  await call('get_selection')
  await assert.rejects(step(r), /Observe/)
  const again = await plan([{ pageId: 'p2', name: 'C' }])
  state.names.reverse()
  const stopped = await step(again)
  assert.equal(stopped.finished, true)
  assert.equal(stopped.verified, false)
  assert.deepEqual(state.events, [8, 7, 8])
})
