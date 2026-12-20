import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, parseDesktop, validatedValue } from '../desktop.mjs'
import { parsePaint, paintCss, blendInput, blendModes, checkBlend } from '../src/design/paint.mjs'
import { observedStyle } from '../src/export/observed-markup.mjs'
import { compileStyleBatch } from '../src/desktop/batch-styles.mjs'
import { compileInsert } from '../src/desktop/insert.mjs'
import { artboardPlan } from '../src/desktop/artboard.mjs'
import { parseTextStyle } from '../src/desktop/batch-text.mjs'
import { batchResult } from '../src/desktop/desktop-batch.mjs'

test('CSS paint accepts alpha hex, legacy and modern rgb with independent percentage rounding', () => {
  for (const [source, fill, fillOpacity] of [
    ['#abc', 'AABBCC'],
    ['#abcd', 'AABBCC', '87'],
    ['#00000080', '000000', '50'],
    ['transparent', '000000', '0'],
    ['rgba(216,235,189,.52)', 'D8EBBD', '52'],
    ['rgb(216 235 189 / 52%)', 'D8EBBD', '52'],
    ['rgb(1 2 255)', '0102FF'],
    ['rgba(1, 2, 255, 1)', '0102FF', '100'],
  ]) {
    const result = parsePaint(source)
    assert.deepEqual(result, { fill, ...(fillOpacity != null && { fillOpacity }) })
    const roundtrip = parsePaint(paintCss(fill, fillOpacity))
    assert.equal(roundtrip.fill, fill)
    assert.equal(roundtrip.fillOpacity ?? '100', fillOpacity ?? '100')
  }
  for (const bad of [
    '#fffff',
    '#fffzzzzz',
    'rgb(256,0,0)',
    'rgba(1,2,3,101%)',
    'rgba(1 2 3 / -1)',
    'rgb(1,2 3)',
    'rgb(1 2 3 /)',
    'rgb(1,2,3,1.001)',
    'var(--fill)',
    'red',
  ])
    assert.equal(parsePaint(bad), undefined)
  assert.equal(paintCss('AABBCC', '－'), undefined)
})

const id = 'ui1.shared.0.' + 'a'.repeat(32)
const props = {
  width: '88',
  height: '50',
  gap: '0',
  opacity: '75%',
  fill: 'D8EBBD',
  fillOpacity: '52%',
  mixBlendMode: 'multiply',
}
const sample = { id, at: 60, row: { name: 'Tile', index: 9 }, kind: 'unknown', props }

test('a solid replacement resets fill alpha and preserves the layer, missing control fails preflight', () => {
  const plan = (styles, p = props) =>
    compileStyleBatch([{ nodeIds: [id], styles }], [{ ...sample, props: p }], validatedValue)[0]
      .fields
  assert.deepEqual(
    plan({ backgroundColor: '#d8ebbd' }).map((f) => [f.property, f.desired, f.unchanged]),
    [
      ['fill', 'D8EBBD', true],
      ['fillOpacity', '100', false],
    ],
  )
  assert.equal(
    plan({ backgroundColor: '#D8EBBD85', mixBlendMode: 'multiply', opacity: 0.75 }).every(
      (f) => f.unchanged,
    ),
    true,
  )
  assert.throws(
    () => plan({ backgroundColor: 'transparent' }, { ...props, fillOpacity: undefined }),
    /fillOpacity/,
  )
  assert.throws(() => plan({ mixBlendMode: 'inherit' }), /blend mode/)
  assert.throws(
    () => plan({ mixBlendMode: 'screen' }, { ...props, mixBlendMode: undefined }),
    /mixBlendMode/,
  )
  assert.throws(() => validatedValue('fillOpacity', '101'))
  assert.equal(observedStyle({ ...props, mixBlendMode: 'normal' }).mixBlendMode, undefined)
  assert.equal(observedStyle({ ...props, mixBlendMode: 'normal' }, true).mixBlendMode, 'normal')
  assert.equal(observedStyle({ ...props, fontSize: '14' }).color, 'rgba(216, 235, 189, 0.52)')
})

test('readback, JSX re-import, native artboards and inline text retain paint declarations', () => {
  const child = {
    id: id.replace('.0.', '.1.'),
    at: 61,
    row: { name: '01', index: 10 },
    kind: 'text',
    text: '01',
    props: { fontSize: '14', fill: '000000', fillOpacity: '24%' },
  }
  const read = (method) =>
    batchResult(
      method,
      { file: 'f', page: 'p', revision: 1 },
      { nodeIds: [id] },
      [sample, child],
      [{ parent: sample.row, child: child.row }],
    )
  const style = read('get_computed_styles').styles[id]
  assert.equal(style.backgroundColor, 'rgba(216, 235, 189, 0.52)')
  assert.equal(style.mixBlendMode, 'multiply')
  assert.equal(style.opacity, 0.75)
  const jsx = read('get_jsx').jsx
  const tree = compileInsert(jsx, 'jsx', validatedValue).tree
  assert.equal(tree.children[0].styles.find((f) => f.property === 'fillOpacity').value, '24')
  const fields = Object.fromEntries(tree.styles.map((f) => [f.property, f.value]))
  assert.equal(fields.fillOpacity, '52')
  assert.equal(fields.opacity, '75')
  assert.equal(fields.mixBlendMode, 'multiply')
  const board = artboardPlan(
    { width: '120px', height: '88px', backgroundColor: '#abcd', mixBlendMode: 'color-dodge' },
    validatedValue,
  )
  assert.deepEqual(board.fields.slice(2, 5), [
    { property: 'fill', desired: 'AABBCC' },
    { property: 'fillOpacity', desired: '87' },
    { property: 'mixBlendMode', desired: 'color-dodge' },
  ])
  assert.deepEqual(parseTextStyle('color: rgba(1,2,3,0.4)', validatedValue).styles, [
    { property: 'fill', desired: '010203' },
    { property: 'fillOpacity', desired: '40' },
  ])
  assert.throws(() => parseTextStyle('mix-blend-mode: multiply', validatedValue))
})

function scene() {
  const window = { app: 'C:\\Paper.exe' }
  let renamed = false,
    menu = false,
    mode = 'Normal',
    alpha = '100%',
    staged,
    invalid = false
  const actions = []
  const labels = [
    'Normal',
    'Darken',
    'Multiply',
    'Color Burn',
    'Lighten',
    'Screen',
    'Plus Lighter',
    'Color Dodge',
    'Overlay',
    'Soft Light',
    'Hard Light',
    'Difference',
    'Exclusion',
    'Hue',
    'Saturation',
    'Color',
    'Luminosity',
  ]
  const box = (index, name, value) =>
    index +
    ' combo box (组合框) (settable, string) ' +
    (name ? name + ' ' : '') +
    'Value: ' +
    value +
    ' ID: f' +
    index
  const tree = () =>
    [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/shared ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) File',
      '4 text (文本) Pages',
      '5 button (按钮)',
      '6 group (组)',
      '7 text (文本) Test',
      '8 group (组)',
      renamed
        ? '9 text field (编辑) (settable, string) Value: Tile ID: name'
        : '9 text (文本) Tile',
      '12 button (按钮) What’s new ID: test',
      box(13, 'Width', '88'),
      box(14, 'Height', '50'),
      '254 text (文本) Blending',
      box(260, 'Opacity', '75%'),
      '262 button (按钮) ' + mode + ' ID: mode',
      ...(menu
        ? [
            '420 menu (菜单) ' + mode + ' ID: target',
            '421 group (组)',
            ...labels
              .slice(0, invalid ? 16 : 17)
              .map(
                (v, i) =>
                  422 +
                  i +
                  ' radio button (菜单项单选按钮) (selectable, settable, string) ' +
                  v +
                  ' ID: opt' +
                  i,
              ),
          ]
        : []),
      '264 text (文本) Fill',
      '265 button (按钮)',
      box(278, '', 'AABBCC'),
      box(281, 'Color opacity', staged ?? alpha),
      '286 text (文本) Outline',
      box(288, '', 'FF0000'),
      box(291, 'Color opacity', '23%'),
    ].join('\n')
  const sky = {
    get_window_state: async () => ({ window, accessibility: { tree: tree() } }),
    click: async ({ element_index: i }) => {
      actions.push(i)
      if (i === 262 && !menu) menu = true
      else if (i === 424 && menu) {
        mode = 'Multiply'
        menu = false
      } else assert.equal(i, 9)
    },
    press_key: async ({ key }) => {
      actions.push(key)
      if (key === 'Control_L+r') renamed = true
      else if (key === 'Escape') renamed = false
      else if (key === 'Return' && staged) {
        alpha = staged + '%'
        staged = undefined
      } else assert.fail(key)
    },
    set_value: async ({ element_index: i, value }) => {
      assert.equal(i, 281)
      actions.push([i, value])
      staged = value
    },
  }
  return {
    window,
    sky,
    tree,
    actions,
    invalidate: () => {
      invalid = true
    },
  }
}
test('restrict alpha to one editable Fill, never Outline, mixed selections or layer opacity', () => {
  const { tree } = scene()
  const p = parseDesktop(tree())
  assert.equal(p.props.opacity, '75%')
  assert.equal(p.fields.fillOpacity.index, 281)
  assert.equal(p.props.fill, 'AABBCC')
  assert.equal(p.blend.value, 'normal')
  for (const broken of [
    tree().replace('100%', '－'),
    tree().replace('100%', '119%'),
    tree().replace(
      '286 text',
      '283 combo box (组合框) (settable, string) Color opacity Value: 50% ID: b\n286 text',
    ),
    tree().replace(
      '286 text',
      '283 combo box (组合框) (settable, string) Value: FFFFFF ID: c\n286 text',
    ),
  ]) {
    const q = parseDesktop(broken)
    assert.equal(q.fields.fillOpacity, undefined)
    assert.equal(q.props.fill, undefined)
  }
})
test('native blend selection checks menu completeness and rejects an unrelated style change', async () => {
  const { window, tree, sky, actions, invalidate } = scene()
  const before = parseDesktop(tree())
  const change = { expected: 'normal', desired: 'multiply' }
  await blendInput(sky, window, before, { ...change, op: 'open_blend' })
  const after = parseDesktop(tree())
  assert.deepEqual(
    after.blend.choices.map((c) => c.value),
    blendModes,
  )
  checkBlend(before, after, 'multiply', true)
  assert.throws(() =>
    checkBlend(before, { ...after, props: { ...after.props, opacity: '65%' } }, 'multiply', true),
  )
  invalidate()
  const bad = parseDesktop(tree())
  assert.equal(bad.blend.choices, undefined)
  assert.throws(() => blendInput(sky, window, bad, { ...change, op: 'choose_blend' }))
  assert.deepEqual(actions, [262])
})

test('desktop MCP updates fill alpha and blend, reselects and finds the original rounded alpha query', async (t) => {
  const { window, sky, actions } = scene()
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  let p = await d.call('get_selection')
  const act = async (name, args = {}) => {
    const r = await d.call(name, { revision: p.revision, file: p.file, page: p.page, ...args })
    p = r.after
    return r
  }
  await act('select_layer', { index: 9, name: 'Tile' })
  await act('begin_rename')
  const nodeId = (await act('cancel_field')).nodeCheck.reference.nodeId
  const nodeIds = [nodeId]
  let r = await d.call('update_styles', {
    fileId: 'f',
    updates: [{ nodeIds, styles: { backgroundColor: '#abcd', mixBlendMode: 'multiply' } }],
  })
  p = r
  assert.equal(actions.length, 3)
  for (const operation of [
    'stage',
    'commit_field',
    'open_blend',
    'choose_blend',
    'select_node',
    'begin_rename',
    'cancel_field',
  ]) {
    assert.equal(r.next?.op, operation)
    r = await act('continue_styles', { styleId: r.styleId, operation })
  }
  assert.equal(r.finished, true)
  assert.deepEqual(actions.slice(3), [[281, '87'], 'Return', 262, 424, 9, 'Control_L+r', 'Escape'])
  const styles = (await d.call('get_computed_styles', { fileId: 'f', nodeIds })).styles[nodeId]
  assert.equal(styles.backgroundColor, 'rgba(170, 187, 204, 0.87)')
  assert.equal(styles.opacity, 0.75)
  assert.equal(styles.mixBlendMode, 'multiply')
  const found = await d.call('find_nodes', {
    fileId: 'f',
    filters: [
      { styleName: 'mix-blend-mode', styleValue: 'multiply' },
      { styleName: 'backgroundColor', styleValue: '#abcd' },
    ],
  })
  assert.deepEqual(
    found.nodes.map((n) => n.id),
    nodeIds,
  )
})
