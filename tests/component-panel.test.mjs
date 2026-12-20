import test from 'node:test'
import assert from 'node:assert/strict'
import { componentPanel } from '../src/desktop/component-panel.mjs'
import { openDesktop } from '../desktop.mjs'

const ready = [
  '31 text (文本) LocalPagination',
  '32 button (按钮) Reset ID: reset',
  '33 image (图形)',
  '34 group (组)',
  '35 group (组)',
  '36 menu (菜单) Reset ID: menu',
  '37 menu item (菜单项目) Reset instance ID: test',
  '38 text (文本) Reset slots',
  '39 button (按钮) Detach instance ID: d',
]
const base = [
  '1 document (文档) Paper Value: https://app.paper.design/file/test/p1 ID: RootWebArea',
  '2 group (组) ID: root',
  '3 button (按钮) File',
  '4 text (文本) Pages',
  '5 button (按钮)',
  '6 group (组)',
  '7 text (文本) Page',
  '8 group (组)',
  '9 text (文本) LocalPagination',
  '10 button (按钮) What’s new ID: next',
  '11 text (文本) X',
  '12 text field (编辑) (settable, string) Value: 145 ID: x',
  '13 text (文本) Y',
  '14 text field (编辑) (settable, string) Value: -87 ID: y',
  '15 combo box (组合框) (settable, string) Width Value: Fit ID: w',
]
const guard = (o) => ({ file: o.file, page: o.page, revision: o.revision })
test('components, instance and available commands come from distinct panels', () => {
  const p = componentPanel([
    '1 pane (选项卡面板) Components ID: c',
    '2 text (文本) 1 component',
    '3 list item (选项) (selectable) LocalPagination ID: row',
    '4 button (按钮) What’s new ID: n',
    '5 list item (选项) (selectable) Bold ID: f',
    ...ready,
  ])
  assert.equal(p.count, 1)
  assert.deepEqual(p.visible, [{ name: 'LocalPagination', index: 3 }])
  assert.deepEqual(p.commands, { resetInstance: 37 })
  assert.deepEqual(p.instance, { name: 'LocalPagination', reset: 32 })
  assert.deepEqual(
    componentPanel([
      '33 menu (菜单) ID: m',
      '34 menu item (菜单项目) (disabled) Create component Ctrl + Alt + K ID: c',
      '35 menu item (菜单项目) Delete ID: x',
    ]).commands,
    {},
  )
})
test('reset requires the exact instance, location and reviewed Reset instance command', async () => {
  const win = { app: 'C:\\Paper\\Paper.exe' }
  const clicks = []
  const states = [[ready[0], ready[1], ready.at(-1)], ready, [ready[0], ready.at(-1)]]
  const d = await openDesktop(
    {
      get_window_state: async () => ({
        window: win,
        accessibility: { tree: base.concat(states[clicks.length]).join('\n') },
      }),
      click: async (a) => clicks.push(a.element_index),
    },
    win,
  )
  try {
    const target = { name: 'LocalPagination', expectedX: '145', expectedY: '-87', resetIndex: 32 }
    const first = await d.call('get_selection')
    const opened = await d.call('open_reset_menu', { ...guard(first), ...target })
    assert.equal(opened.after.components.commands.resetInstance, 37)
    assert.deepEqual(opened.after.layers, [])
    const args = { ...target, commandIndex: 37, discardAllOverrides: true }
    await assert.rejects(
      d.call('reset_overrides', { ...args, ...guard(opened.after), expectedX: '-21' }),
    )
    assert.deepEqual(clicks, [32])
    const result = await d.call('reset_overrides', {
      ...args,
      ...guard(await d.call('get_selection')),
    })
    assert.deepEqual(clicks, [32, 37])
    assert.ok(result.resetControlCleared)
  } finally {
    await d.close()
  }
})
test('create component is bound to the specific layer menu just opened', async () => {
  const win = { app: 'C:\\Paper\\Paper.exe' }
  const clicks = []
  const states = [
    [],
    ['20 menu (菜单) ID: menu', '21 menu item (菜单项目) Create component Ctrl + Alt + K ID: c'],
    [ready[0], ready.at(-1)],
  ]
  const d = await openDesktop(
    {
      get_window_state: async () => ({
        window: win,
        accessibility: { tree: base.concat(states[clicks.length]).join('\n') },
      }),
      click: async (a) => clicks.push([a.element_index, a.mouse_button]),
    },
    win,
  )
  try {
    const target = { name: 'LocalPagination', index: 9 }
    const first = await d.call('get_selection')
    const opened = await d.call('open_layer_menu', { ...guard(first), ...target })
    assert.equal(opened.after.components.commands.createComponent, 21)
    const result = await d.call('create_component_from_layer', {
      ...guard(opened.after),
      ...target,
    })
    assert.deepEqual(clicks, [
      [9, 'right'],
      [21, undefined],
    ])
    assert.equal(result.after.components.instance.name, target.name)
  } finally {
    await d.close()
  }
})
