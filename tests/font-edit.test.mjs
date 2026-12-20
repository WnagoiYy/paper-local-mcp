import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { compileStyleBatch } from '../src/desktop/batch-styles.mjs'
import { panels } from '../src/desktop/panels.mjs'
import { faceStyle, applyFont, sendFontInput, checkFontReview } from '../src/desktop/font-edit.mjs'

const id = 'ui1.anchor.0.' + '1'.repeat(32)
const text = { id, row: { name: 'Label' }, kind: 'text', props: { fontSize: '18' } }
const plan = (styles, sample = text) =>
  compileStyleBatch(
    styles.map((v) => ({ nodeIds: [id], styles: v })),
    [sample],
    validatedValue,
  )[0]
test('font planning merges CSS batches, limits values and keeps ordinary inspector fields', () => {
  const t = plan([
    { fontFamily: 'Microsoft YaHei', fontWeight: 700 },
    { fontStyle: 'italic', fontSize: 24 },
  ])
  assert.deepEqual(t.font, { fontFamily: 'Microsoft YaHei', fontWeight: 700, fontStyle: 'italic' })
  assert.equal(t.fields[0].desired, '24')
  assert.deepEqual(plan([{ fontStyle: 'italic' }]).font, { fontStyle: 'italic', fontWeight: 400 })
  assert.deepEqual(plan([{ fontWeight: 'bold' }]).font, { fontStyle: 'normal', fontWeight: 700 })
  assert.deepEqual(faceStyle('Semi Bold Italic'), { fontWeight: 600, fontStyle: 'italic' })
  assert.deepEqual(faceStyle('Italic'), { fontWeight: 400, fontStyle: 'italic' })
  assert.equal(faceStyle('Condensed Bold'), undefined)
  assert.equal(faceStyle('constructor'), undefined)
  assert.throws(() => plan([{ fontWeight: 400 }, { fontWeight: 500 }]), /Repeated/)
  assert.throws(() => plan([{ fontFamily: 'Arial' }], { ...text, kind: 'unknown' }), /text layer/)
  for (const bad of [
    { fontWeight: 550 },
    { fontFamily: 'A, B' },
    { fontStyle: 'oblique' },
    { fontFamily: 'A;B' },
    { fontFamily: 'line\nbreak' },
    { fontFamily: 3 },
  ])
    assert.throws(() => plan([bad]))
})
const pickerLines = (kind, query, options) => {
  const label = kind === 'style' ? 'Search font styles' : 'Search fonts'
  return [
    '21 combo box (组合框) (settable, string) ' +
      label +
      ' Description: ' +
      label +
      (query ? ' Value: ' + query : '') +
      ' ID: search',
    '22 list (列表) (settable, string)',
    ...options.map(
      (name, i) =>
        30 + i + ' list item (选项) (selectable) ' + (name ? name + ' ' : '') + 'ID: m-' + i,
    ),
  ]
}
const modal = (kind, query, options) => ({
  fields: {},
  addressHint: 'anchor',
  screenshot: true,
  panels: panels(pickerLines(kind, query, options)),
})
test('require exact identity, scoped menu and visual evidence before acting on unnamed web font rows', () => {
  const t = plan([{ fontFamily: 'Inter' }])
  const open = (after) => {
    const g = applyFont(t, () => {})
    assert.equal(g.next().value.op, 'open_font_family')
    assert.equal(g.next({ after: modal('family', '', []) }).value.op, 'search_font_family')
    return g.next({ after }).value
  }
  const p = modal('family', 'Inter', ['', ''])
  const step = open(p)
  assert.equal(step.reviewRows, true)
  for (const bad of [
    modal('family', 'Other', ['Inter']),
    modal('style', 'Inter', ['Inter']),
    modal('family', 'Inter', ['Inter Tight']),
    modal('family', 'Inter', ['Inter', 'Inter']),
    modal('family', 'Inter', Array(7).fill('')),
    { ...p, addressHint: 'other' },
    { ...p, screenshot: false },
  ])
    assert.throws(() => open(bad))
  const clicked = []
  const choose = (familyRow, view = p) =>
    sendFontInput({
      step,
      t,
      a: { familyRow },
      p: view,
      window: {},
      sky: { click: (v) => clicked.push(v.element_index) },
    })
  for (const bad of [
    undefined,
    { name: 'Inter', position: 3 },
    { name: 'Inter Tight', position: 2 },
  ])
    assert.throws(() => choose(bad))
  assert.throws(() => choose({ name: 'Inter', position: 1 }, { ...p, screenshot: false }))
  assert.deepEqual(clicked, [])
  choose({ name: 'Inter', position: 1 })
  assert.deepEqual(clicked, [30])
  const final = { reviewFont: { fontFamily: 'Inter', styleName: 'Bold' } }
  assert.throws(() => checkFontReview(final, {}, p))
  assert.throws(() =>
    checkFontReview(final, { observedFont: { family: 'Inter', style: 'Regular' } }, p),
  )
  assert.throws(() =>
    checkFontReview(final, { observedFont: { family: 'Inter Tight', style: 'Bold' } }, p),
  )
  assert.throws(() =>
    checkFontReview(
      final,
      { observedFont: { family: 'Inter', style: 'Bold' } },
      { ...p, screenshot: false },
    ),
  )
})
test('only select visible styles, fail on an unknown, ambiguous or changed option', () => {
  const t = plan([{ fontWeight: 600, fontStyle: 'italic' }])
  function choose(options) {
    const g = applyFont(t, () => {})
    assert.equal(g.next().value.op, 'open_font_styles')
    return g.next({ after: modal('style', '', options) }).value
  }
  assert.throws(() => choose(['Regular', 'Bold']), /unique/)
  assert.throws(() => choose(['Semibold Italic', 'Semi Bold Italic']), /unique/)
  const step = choose(['Regular', 'Semibold Italic'])
  const scrolled = modal('style', '', ['Regular', 'Semibold Italic'])
  scrolled.panels.fontPicker.options[1].position = 16
  assert.throws(
    () => sendFontInput({ step, t, p: scrolled, sky: { click: () => assert.fail() } }),
    /outside/,
  )
  assert.throws(
    () =>
      sendFontInput({
        step,
        t,
        p: modal('style', '', ['Semibold Italic', 'Regular']),
        sky: { click: () => assert.fail() },
      }),
    /changed/,
  )
})
test('desktop batch filters long font menus, rechecks the reindexed row and keeps reviewed styles for search and JSX', async (t) => {
  const window = { app: 'C:\\Paper.exe' },
    actions = []
  const family = 'Microsoft YaHei'
  const style = 'Semibold Italic'
  let menu,
    query = '',
    index = 10,
    renaming = false,
    editing = false,
    font,
    fm
  const head = [
    '1 document (文档) Paper Value: https://app.paper.design/file/f/p/anchor ID: RootWebArea',
    '2 group (组) ID: root',
  ]
  const choices = () =>
    menu === 'family'
      ? [family, family + ' UI']
      : query
        ? [style]
        : ['Thin', 'Light', 'Regular', 'Bold', 'Italic', 'Light Italic', style]
  function tree() {
    if (menu) return [...head, ...pickerLines(menu, query, choices())].join('\n')
    return [
      ...head,
      '3 text (文本) Label',
      ...(editing ? ['43 group (组)', '44 text (文本) Label'] : []),
      '4 button (按钮) File',
      '5 text (文本) Pages',
      '6 group (组)',
      '7 text (文本) Test',
      '8 group (组)',
      '9 text (文本) Aa',
      index +
        (renaming
          ? ' text field (编辑) (settable, string) Value: Label ID: name'
          : ' text (文本) Label'),
      '11 button (按钮) What’s new ID: v',
      '12 combo box (组合框) (settable, string) Width Value: Fit ID: w',
      '13 button (按钮) Font family ID: a',
      '14 button (按钮) Font style ID: b',
      ...['18', '24', '0%'].map(
        (v, i) => 15 + i + ' combo box (组合框) (settable, string) Value: ' + v,
      ),
    ].join('\n')
  }
  const sky = {
    get_window_state: async ({ include_screenshot }) => ({
      window,
      accessibility: { tree: tree(), selected_text: editing ? 'Label' : undefined },
      screenshots: include_screenshot ? [{ id: 'review' }] : [],
    }),
    click: async ({ element_index: i }) => {
      actions.push(i)
      if (menu) {
        assert.equal(i, 30)
        if (menu === 'family') font = choices()[0]
        else fm = choices()[0]
        menu = undefined
        query = ''
        index += 100
      } else if (i === 13) menu = 'family'
      else if (i === 14) menu = 'style'
      else assert.equal(i, index)
    },
    set_value: async ({ element_index, value }) => {
      assert.equal(element_index, 21)
      actions.push(value)
      query = value
    },
    press_key: async ({ key }) => {
      actions.push(key)
      if (key === 'Control_L+r') renaming = true
      else if (key === 'Return') editing = true
      else if (key === 'Escape') renaming = editing = false
      else assert.fail(key)
    },
  }
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  let p = await d.call('get_selection')
  const act = async (name, args = {}) => {
    const r = await d.call(name, { file: p.file, page: p.page, revision: p.revision, ...args })
    p = r.after
    assert.ok(!r.stopped, r.reason)
    return r
  }
  await act('select_layer', { index, name: 'Label' })
  await act('begin_rename')
  const ref = (await act('cancel_field')).nodeCheck.reference.nodeId
  const screen = await d.call('get_screenshot')
  const observed = await d.call('get_computed_styles', {
    fileId: 'f',
    nodeIds: [ref],
    observedFont: { screenshotRevision: screen.revision, family: 'Inter', style: 'Regular' },
  })
  assert.deepEqual(observed.fontReview.nodeIds, [ref])
  assert.equal(observed.styles[ref].fontWeight, 400)
  assert.equal(observed.styles[ref].fontFamily, 'Inter')
  assert.equal(
    (
      await d.call('find_nodes', {
        fileId: 'f',
        filters: [{ styleName: 'fontFamily', styleValue: 'Inter' }],
      })
    ).total,
    1,
  )
  assert.equal(actions.length, 3)
  let r = await d.call('update_styles', {
    fileId: 'f',
    updates: [
      { nodeIds: [ref], styles: { fontFamily: family, fontWeight: 600, fontStyle: 'italic' } },
    ],
  })
  p = r
  for (let i = 0; r.next && i < 12; i++) {
    const n = r.next
    r = await act('continue_styles', {
      styleId: r.styleId,
      operation: n.op,
      ...(n.reviewFont && { observedFont: { family: font, style: fm } }),
    })
  }
  assert.ok(r.finished && r.verified)
  assert.deepEqual(actions.slice(3), [13, family, 30, 14, style, 30, 210, 'Control_L+r', 'Escape'])
  assert.equal(r.verifiedNodes[0].fontReview.styleName, style)
  const read = await d.call('get_computed_styles', { fileId: 'f', nodeIds: [ref] })
  assert.equal(read.styles[ref].fontFamily, family)
  assert.equal(read.styles[ref].fontWeight, 600)
  assert.equal(read.styles[ref].fontStyle, 'italic')
  assert.deepEqual(read.fontReview.nodeIds, [ref])
  const hits = await d.call('find_nodes', {
    fileId: 'f',
    filters: [
      { styleName: 'fontFamily', styleValue: family },
      { styleName: 'fontWeight', styleValue: '600' },
    ],
  })
  assert.equal(hits.nodes.length, 1)
  p = await d.call('get_selection')
  await act('begin_text')
  await act('end_text')
  const result = await d.call('get_jsx', { fileId: 'f', nodeId: ref })
  assert.match(result.jsx, /Microsoft YaHei/)
  assert.match(result.jsx, /"fontWeight":600/)
  assert.match(result.jsx, /"fontStyle":"italic"/)
  const tooOld = await d.call('get_screenshot')
  await d.call('get_selection')
  await assert.rejects(
    () =>
      d.call('get_computed_styles', {
        fileId: 'f',
        nodeIds: [ref],
        observedFont: { screenshotRevision: tooOld.revision, family: 'Inter', style: 'Regular' },
      }),
    /fresh window screenshot/,
  )
})
