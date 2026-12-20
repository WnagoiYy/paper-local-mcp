import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'
test('an unrelated native menu containing Color cannot authorize creation', async (t) => {
  const { call, step, actions } = await fixture(t, { foreignMenu: true })
  const plan = await call('create_tokens', {
    tokens: [{ name: '--color-other', type: 'color', value: '#000' }],
  })
  const r = await step(plan)
  assert.equal(r.stopped, true)
  assert.equal(r.mayHaveApplied, false)
  assert.deepEqual(actions, [8])
})
async function fixture(
  t,
  {
    design = false,
    alpha = '100%',
    drift = false,
    short = false,
    foreignMenu = false,
    duplicate = false,
    alphaDrift = false,
  } = {},
) {
  const window = { app: 'C:\\Paper.exe' }
  let theme = !design,
    menu = false,
    index = -1,
    staged,
    opens = 0
  const entries = [
    { name: 'color-day', color: 'FF00AA' },
    { name: 'color-ink', color: '223344' },
  ]
  const actions = []
  function tree() {
    const current = entries[index]
    return [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/demo/p1/a ID: RootWebArea',
      '2 group (组) ID: root',
      '3 tab item (选项卡项目) Design ID: tab1',
      '4 tab item (选项卡项目) Theme ID: tab2',
      ...(theme
        ? [
            '5 pane (选项卡面板) Theme ID: tab2',
            '6 text (文本) ' + (entries.length + Number(short)) + ' tokens',
            '7 button (按钮) ID: search',
            '8 button (按钮) ID: add',
            '9 group (组)',
            ...entries.flatMap((e, i) => [
              10 + i * 2 + ' group (组) ID: theme-token-t:' + i,
              11 + i * 2 + ' text (文本) ' + e.name,
            ]),
            ...(menu
              ? [
                  '39 menu (菜单) ID: create',
                  '40 menu item (菜单项目) Color ID: color',
                  '41 menu item (菜单项目) Opacity ID: opacity',
                  '42 menu item (菜单项目) Radius ID: radius',
                  ...(foreignMenu ? ['43 menu item (菜单项目) Rename ID: rename'] : []),
                ]
              : []),
            ...(current
              ? [
                  '50 window (对话框) Secondary Actions: Raise',
                  '51 text (文本) Color',
                  '52 text field (编辑) (settable, string) Name Description: color-red Value: ' +
                    (staged?.name ?? current.name),
                  '53 combo box (组合框) (settable, string) Value Value: ' +
                    (staged?.color ?? current.color),
                  '54 combo box (组合框) (settable, string) Color opacity Value: ' +
                    (staged?.opacity ?? current.opacity ?? alpha) +
                    ' ID: opacity',
                  ...(duplicate
                    ? [
                        '55 combo box (组合框) (settable, string) Color opacity Value: 10% ID: other',
                      ]
                    : []),
                ]
              : []),
          ]
        : []),
    ].join('\n')
  }
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window, accessibility: { tree: tree() } }),
      click: async ({ element_index: i }) => {
        actions.push(i)
        if (i === 4) theme = true
        else if (i === 3) theme = false
        else if (i === 8) menu = true
        else if (i === 40) {
          assert.ok(menu)
          menu = false
          entries.push({ name: 'color-new', color: '000000' })
          index = entries.length - 1
        } else {
          index = (i - 11) / 2
          if (alphaDrift && ++opens === 2) entries[index].opacity = '42%'
          if (drift && ++opens === 2) entries[index].color = '112233'
        }
      },
      set_value: async ({ element_index: i, value }) => {
        assert.ok([52, 53, 54].includes(i))
        actions.push([i, value])
        staged = { [i === 52 ? 'name' : i === 53 ? 'color' : 'opacity']: value }
      },
      press_key: async ({ key }) => {
        actions.push(key)
        if (key === 'Tab') {
          if (staged?.opacity != null) staged.opacity += '%'
          Object.assign(entries[index], staged)
          staged = undefined
        } else {
          assert.equal(key, 'Escape')
          index = -1
        }
      },
    },
    window,
  )
  t.after(() => d.close())
  const call = (name, a) => d.call(name, { fileId: 'demo', ...a })
  const step = (r, extra) => d.call('continue_tokens', { ...r.continueWith, ...extra })
  const finish = async (r) => {
    for (let i = 0; i < 36 && r.continueWith; i++) {
      const count = actions.length
      r = await step(r, r.next === 'create' ? { confirmName: r.target.name } : {})
      assert.equal(actions.length, count + 1)
    }
    return r
  }
  return { call, step, finish, entries, actions, d }
}
test('a filtered design read checks multiple color dialogs and restores Design', async (t) => {
  const { call, finish, actions } = await fixture(t, { design: true })
  const p = await call('get_tokens', {
    format: 'tailwind',
    types: ['color'],
    namePattern: '--COLOR-*',
  })
  assert.deepEqual(actions, [])
  const r = await finish(p)
  assert.equal(r.verified, true, r.reason)
  assert.equal(r.complete, false)
  assert.equal(r.tokens.length, 2)
  assert.equal(r.restoredDesign, true)
  assert.match(r.tailwind, /--color-ink: #223344;/)
  assert.deepEqual(actions, [4, 11, 'Escape', 13, 'Escape', 3])
})
test('batch uses full variable names, reopens a renamed color, and never writes unchanged values', async (t) => {
  const { call, finish, actions, entries } = await fixture(t)
  const plan = await call('set_tokens', {
    tokens: [
      { name: '--color-day', newName: '--color-light', value: '#a20' },
      { name: '--color-ink', value: '#223344' },
    ],
  })
  const r = await finish(plan)
  assert.equal(r.verified, true, r.reason)
  assert.equal(r.persisted, false)
  assert.deepEqual(entries[0], { name: 'color-light', color: 'AA2200' })
  assert.deepEqual(
    r.results.map((x) => x.result),
    ['updated', 'unchanged'],
  )
  assert.deepEqual(actions, [
    11,
    [52, 'color-light'],
    'Tab',
    [53, 'AA2200'],
    'Tab',
    'Escape',
    11,
    'Escape',
    13,
    'Escape',
  ])
})
test('create requires explicit matching name, checks the new row and reopens its final value', async (t) => {
  const { call, step, finish, actions, entries } = await fixture(t)
  const p = await call('create_tokens', {
    tokens: [{ type: 'color', name: '--color-icon', value: '#abc' }],
  })
  const menu = await step(p)
  assert.equal(menu.next, 'create')
  await assert.rejects(step(menu))
  await assert.rejects(step(menu, { confirmName: '--color-other' }))
  assert.deepEqual(actions, [8])
  const r = await finish(menu)
  assert.equal(r.verified, true, r.reason)
  assert.deepEqual(entries[2], { name: 'color-icon', color: 'AABBCC' })
  assert.equal(r.results[0].result, 'created')
  await assert.rejects(step(menu, { confirmName: '--color-icon' }))
  assert.equal(entries.length, 3)
})
test('changed color after reopening stops the batch, including subsequent tokens', async (t) => {
  const { call, finish, entries } = await fixture(t, { drift: true })
  const r = await finish(
    await call('set_tokens', {
      tokens: [
        { name: '--color-day', value: '#abcdef' },
        { name: '--color-ink', value: '#FFF' },
      ],
    }),
  )
  assert.equal(r.stopped, true)
  assert.equal(r.mayHaveApplied, true)
  assert.match(r.reason, /Reopened/)
  assert.equal(entries[1].color, '223344')
})
test('refuse an uncertain list, conflicting names, unsupported types, deletion, aliases and mixed controls', async (t) => {
  const { call, actions } = await fixture(t)
  const first = { name: '--color-day', value: '#123456' }
  for (const a of [
    { tokens: [first, first] },
    { tokens: [{ ...first, newName: '--color-ink' }] },
    { tokens: [{ ...first, delete: true }] },
    { tokens: [{ name: '--color-day', value: 'var(--color-ink)' }] },
    { tokens: [first], field: 'color' },
    { tokens: [first], fileId: 'other' },
  ])
    await assert.rejects(call('set_tokens', a))
  await assert.rejects(call('create_tokens', { tokens: [{ ...first, type: 'color' }] }))
  await assert.rejects(call('create_tokens', { tokens: [{ ...first, type: 'radius' }] }))
  const incomplete = await fixture(t, { short: true })
  await assert.rejects(incomplete.call('set_tokens', { tokens: [first] }))
  assert.deepEqual(actions, [])
  assert.deepEqual(incomplete.actions, [])
})
test('transparent existing colors are never made opaque by a hex update', async (t) => {
  const { call, finish, actions } = await fixture(t, { alpha: '50%' })
  const r = await finish(
    await call('set_tokens', { tokens: [{ name: '--color-day', value: '#ffc572' }] }),
  )
  assert.equal(r.stopped, true)
  assert.match(r.reason, /opaque/)
  assert.deepEqual(actions, [11])
})
test('create translucent color, reopen, export CSS and round-trip the exported value', async (t) => {
  const { call, finish, entries, actions } = await fixture(t)
  const name = '--color-new-overlay'
  const created = await finish(
    await call('create_tokens', {
      tokens: [{ name, type: 'color', value: 'rgba(3, 16, 239, .52)' }],
    }),
  )
  assert.equal(created.verified, true, created.reason)
  assert.deepEqual(entries[2], { name: name.slice(2), color: '0310EF', opacity: '52%' })
  assert.equal(created.results[0].value, '#0310EF85')
  const read = await finish(await call('get_tokens', { format: 'css', namePattern: name }))
  assert.match(read.css, /--color-new-overlay: #0310EF85;/)
  const count = actions.length
  const same = await finish(
    await call('set_tokens', { tokens: [{ name, value: read.tokens[0].value }] }),
  )
  assert.equal(same.applied, false)
  assert.deepEqual(actions.slice(count), [15, 'Escape'])
})
test('rename preserves alpha, changing only opacity writes only its control and supports zero and explicit FF', async (t) => {
  const { call, finish, actions } = await fixture(t, { alpha: '50%' })
  const name = '--color-tint'
  const update = async (token) => finish(await call('set_tokens', { tokens: [token] }))
  const rename = await update({ name: '--color-day', newName: name })
  assert.equal(rename.results[0].value, '#FF00AA80')
  assert.equal((await update({ name, value: '#f0a0' })).results[0].value, '#FF00AA00')
  assert.equal((await update({ name, value: '#FF00AAFF' })).results[0].value, '#FF00AA')
  assert.deepEqual(actions.filter(Array.isArray), [
    [52, 'color-tint'],
    [54, '0'],
    [54, '100'],
  ])
})
test('missing or duplicate opacity and post-commit drift prevent later edits', async (t) => {
  for (const options of [
    { alpha: '－' },
    { alpha: '101%' },
    { duplicate: true },
    { alphaDrift: true },
  ]) {
    const { call, finish, actions } = await fixture(t, options)
    const result = await finish(
      await call('set_tokens', {
        tokens: [
          { name: '--color-day', value: '#f0a8' },
          { name: '--color-ink', value: 'transparent' },
        ],
      }),
    )
    assert.equal(result.stopped, true)
    assert.equal(result.mayHaveApplied, !!options.alphaDrift)
    assert.deepEqual(actions.filter(Array.isArray), options.alphaDrift ? [[54, '53']] : [])
    assert.ok(!actions.includes(13))
  }
})
