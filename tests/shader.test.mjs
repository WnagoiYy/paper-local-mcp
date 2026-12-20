import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, parseDesktop } from '../desktop.mjs'
import { shaderJSX, planShader } from '../src/design/shader.mjs'
import { compileShader, buildShader } from '../src/desktop/shader-insert.mjs'
import { inspectionHistory } from '../src/desktop/inspection.mjs'
import { openLocal, importInspection } from '../client.mjs'
import { randomUUID } from 'node:crypto'
import { equal, shaderPlan } from '../src/desktop/shader-batch.mjs'
import { runInNewContext } from 'node:vm'

const route =
  '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/Pa4/gradient ID: RootWebArea'
const modal = [
  route,
  '4 window (对话框) Secondary Actions: Raise',
  '5 text (文本) Shaders',
  '6 data grid (数据网格) (settable, string)',
  '7 data item (项) (selectable) Static Mesh Gradient',
].join('\n')
const doc = ({
  empty = false,
  rename = false,
  staged = false,
  mixing = 69,
  color = 'FFAD0A',
  opacity = 100,
  rotation = 270,
} = {}) => {
  const l = [
    route,
    '2 group (组) ID: root',
    '3 button (按钮) File',
    '4 text (文本) Pages',
    '5 button (按钮)',
    '6 group (组)',
    '7 text (文本) Test',
    '8 group (组)',
    '9 text (文本) Frame',
  ]
  if (!empty)
    l.push(
      rename
        ? '10 text field (编辑) (settable, string) Value: Static Mesh Gradient ID: name'
        : '10 text (文本) Static Mesh Gradient',
    )
  l.push('11 button (按钮) What’s new ID: test', '12 button (按钮) Shaders ID: picker')
  if (empty) return l.join('\n')
  let i = 12
  const row = (s) => l.push(++i + ' ' + s)
  const label = (s) => row('text (文本) ' + s)
  const combo = (s) => row('combo box (组合框) (settable, string) ' + s + ' ID: field')
  combo('Width Value: 800')
  combo('Height Value: 600')
  label('Blending')
  combo('Opacity Value: 100%')
  label('Presets')
  row('button (按钮) Default')
  label('Parameters')
  for (const [key, v, suffix] of [
    ['Scale', 100, '%'],
    ['Positions', 2, ''],
    ['Horizontal wave', 100, '%'],
    ['Horizontal wave shift', 60, '%'],
    ['Vertical wave', 100, '%'],
    ['Vertical wave shift', 21, '%'],
    ['Mixing', mixing, '%'],
    ['Rotation', rotation, '°'],
    ['Offset X', 0, '%'],
    ['Offset Y', 0, '%'],
  ]) {
    if (key === 'Rotation') label('Transform')
    label(key)
    row('group (组)')
    row(
      'slider (滑块) (settable, float) Value: ' +
        Math.fround(v / (suffix === '%' ? 100 : 1)) +
        ' ID: slide',
    )
    row(
      'text field (编辑) (settable, string) ' +
        key +
        ' Value: ' +
        (key === 'Mixing' && staged ? '55' : v + suffix),
    )
  }
  label('Foreground')
  for (const c of ['FF99FD', 'E2A3FF', '6200FF', color]) {
    combo('Value: ' + c)
    combo('Color opacity Value: ' + opacity + '%')
  }
  label('Fill')
  label('Outline')
  return l.join('\n')
}
const original = parseDesktop(doc())
test('the desktop host may clone shader records into a different realm, but every field must match', () => {
  const a = original.node.shader.props
  const b = runInNewContext('JSON.parse(value)', { value: JSON.stringify(a) })
  assert.notEqual(Object.getPrototypeOf(a), Object.getPrototypeOf(b))
  assert.ok(equal(a, b))
  b.colors[1] = '#F00000'
  assert.ok(!equal(a, b))
  assert.ok(!equal({ a: 1, b: 2 }, { a: 1 }))
  assert.ok(!equal({ a: '55' }, { a: 55 }))
  assert.ok(!equal([1], { 0: 1 }))
})
const source = shaderJSX(parseDesktop(doc({ mixing: 55, color: '19AA71' }))).jsx
test('inspection transfer preserves gradient values, excluding native controls', async (t) => {
  const history = inspectionHistory(),
    inspectionId = randomUUID()
  const sample = {
    id: 'ui1.gradient.0.' + '1'.repeat(32),
    row: { name: 'Mesh', type: 'unknown', index: 12 },
    at: 500,
    props: original.props,
    kind: 'shader',
    shader: original.node.shader,
  }
  history.save(inspectionId, original, {
    samples: [sample],
    links: [],
    report: { snapshot: { finishedAt: 510, relations: [] } },
  })
  const packet = history.packet(inspectionId)
  assert.equal(packet.rows[0].shader.fields, undefined)
  const client = await openLocal({ PAPER_LOCAL_DB: ':memory:' })
  t.after(() => client.close())
  const imported = await importInspection(client, packet)
  const result = await imported.read('get_jsx', { nodeId: sample.id })
  assert.equal(result.jsx, shaderJSX(original).jsx)
  const colors = original.node.shader.props.colors.with(3, '#112233')
  const updates = [
    { nodeIds: [sample.id], props: { mixing: 0.55, colors } },
    { nodeIds: [sample.id], props: { mixing: 0.6, colors } },
  ]
  const preview = await imported.prepare('update_props', updates)
  assert.equal(preview.applied, false)
  assert.deepEqual(preview.plan, shaderPlan(updates, [sample]))
  assert.equal(preview.plan[1].before.mixing, 0.55)
  assert.equal(preview.plan[1].ops.length, 1)
  assert.equal(preview.plan[1].after.mixing, 0.6)
  assert.equal(preview.plan[1].after.colors[3], '#112233')
  assert.deepEqual(preview.desktopCall.arguments, { fileId: original.file, inspectionId, updates })
  assert.equal(original.node.shader.props.colors[3], '#FFAD0A')
  await assert.rejects(
    imported.prepare('update_props', [{ ...updates[0], resetProps: ['mixing'] }]),
  )
  await assert.rejects(
    imported.prepare('update_props', [{ ...updates[0], nodeIds: [sample.id, sample.id] }]),
  )
  await imported.forget()
})
test('visible slider state, palette alpha and exact public shader JSX survive a round trip', () => {
  assert.equal(original.node.kind, 'shader')
  assert.equal(original.node.shader.props.waveYShift, 0.21)
  assert.equal(original.props.fill, undefined)
  assert.equal(parseDesktop(doc({ opacity: 50 })).node.shader.props.colors[3], '#FFAD0A80')
  const plan = compileShader(source)
  assert.deepEqual(plan.props, parseDesktop(doc({ mixing: 55, color: '19AA71' })).node.shader.props)
  assert.deepEqual(plan.size, { width: 800, height: 600 })
  const editing = parseDesktop(doc({ staged: true }))
  assert.deepEqual(editing.node.shader.editing, ['mixing'])
  assert.throws(() => shaderJSX(editing))
  assert.equal(parseDesktop(doc().replace('Horizontal wave shift', 'Other')).node.shader, undefined)
  assert.equal(
    parseDesktop(doc().replace('Color opacity Value:', 'Opacity only Value:')).node.shader,
    undefined,
  )
})
test('shader plans reject executable expressions, extra keys, partial palettes, out of range and fractional display values', () => {
  for (const s of ['foo()', '1.2', '-1', '0.537', '"55"', 'true', 'NaN'])
    assert.throws(() => compileShader(source.replace('mixing={0.55}', 'mixing={' + s + '}')))
  for (const s of ['onClick={1}', '{...props}', 'mixing={0.2}', 'unknown={0}'])
    assert.throws(() => compileShader(source.replace(' />', ' ' + s + ' />')))
  assert.throws(() => compileShader(source.replace('@paper-design/shaders-react', 'other')))
  assert.throws(() => compileShader(source + '; run()'))
  assert.throws(() => planShader(original.node.shader, { colors: ['#000'] }))
  assert.throws(() =>
    planShader(parseDesktop(doc({ opacity: 50 })).node.shader, {
      colors: original.node.shader.props.colors,
    }),
  )
  assert.equal(planShader(original.node.shader, { offsetY: -0.26 })[0].input, '-26')
})
test('shader insertion stops on ambiguous modal, extra layer or concurrent inspector change', () => {
  const start = parseDesktop(doc({ empty: true }))
  const init = () => {
    const g = buildShader(compileShader(source), start)
    assert.equal(g.next().value.op, 'open_shader_gallery')
    return g
  }
  const popup = parseDesktop(modal)
  assert.throws(() =>
    init().next({ ...popup, shaderGallery: [...popup.shaderGallery, ...popup.shaderGallery] }),
  )
  const g = init()
  assert.equal(g.next(popup).value.op, 'place_shader')
  assert.throws(() => g.next({ ...original, layers: [...original.layers, original.layers[0]] }))
  const next = init()
  next.next(popup)
  assert.equal(next.next(original).value.op, 'stage_shader_value')
  assert.throws(() => next.next(parseDesktop(doc({ staged: true, rotation: 256 }))))
})
test('desktop MCP requires confirmed node, separates stage from commit, stops after inspector drift', async () => {
  let state = {},
    writes = 0
  const window = { app: 'C:\\Paper.exe' }
  const sky = {
    get_window_state: async () => ({ window, accessibility: { tree: doc(state) } }),
    click: async ({ element_index }) => assert.equal(element_index, 10),
    set_value: async ({ element_index, value }) => {
      writes++
      assert.equal(element_index, original.node.shader.fields.mixing.index)
      assert.equal(value, '55')
      state.staged = true
    },
    press_key: async ({ key }) => {
      if (key === 'Control_L+r') state.rename = true
      else if (key === 'Escape') state.rename = false
      else if (key === 'Return') {
        state.mixing = 55
        state.staged = false
        state.rotation = 20
      } else assert.fail(key)
    },
  }
  const d = await openDesktop(sky, window)
  try {
    let p = await d.call('get_selection')
    const step = async (op, args = {}) => {
      const r = await d.call(op, { revision: p.revision, file: p.file, page: p.page, ...args })
      p = r.after
      return r
    }
    await step('select_layer', { index: 10, name: 'Static Mesh Gradient' })
    await step('begin_rename')
    await step('cancel_field')
    const nodeId = p.nodeReference.nodeId
    const updates = [{ nodeIds: [nodeId], props: { mixing: 0.55, rotation: 180 } }]
    await assert.rejects(step('update_props', { updates, fileId: 'other' }), /File ID/)
    await assert.rejects(step('update_props', { updates }), /confirm/)
    assert.equal(writes, 0)
    p = await d.call('get_selection')
    await step('select_node', { nodeId })
    await step('begin_rename')
    await step('cancel_field')
    const staged = await step('update_props', { updates })
    assert.equal(staged.verified, false)
    assert.equal(staged.next.phase, 'commit')
    assert.equal(writes, 1)
    const result = await step('continue_props', { phase: 'commit' })
    assert.equal(result.verified, false)
    assert.match(result.warning, /Unexpected/)
    await assert.rejects(step('continue_props', { phase: 'stage' }))
    assert.equal(writes, 1)
  } finally {
    await d.close()
  }
})
test('MCP shader JSX placement opens the scoped gallery then checks each native field and the final JSX', async () => {
  let state = { empty: true },
    gallery = false,
    keys = []
  const window = { app: 'C:\\Paper.exe' }
  const sky = {
    get_window_state: async () => ({
      window,
      accessibility: { tree: gallery ? modal : doc(state) },
    }),
    click: async ({ element_index }) => {
      assert.equal(element_index, gallery ? 7 : 12)
      if (gallery) state = {}
      gallery = !gallery
    },
    set_value: async ({ element_index, value }) => {
      if (value === '55') {
        assert.equal(element_index, original.node.shader.fields.mixing.index)
        state.staged = true
      } else {
        assert.equal(element_index, original.node.shader.fields.colors[3].index)
        assert.equal(value, '19AA71')
        state.color = value
      }
    },
    press_key: async ({ key }) => {
      keys.push(key)
      if (state.staged) {
        state.staged = false
        state.mixing = 55
      }
    },
  }
  const d = await openDesktop(sky, window)
  try {
    const p = await d.call('get_selection')
    let r = await d.call('write_jsx', {
      file: p.file,
      page: p.page,
      revision: p.revision,
      mode: 'insert',
      jsx: source,
    })
    for (const operation of [
      'place_shader',
      'stage_shader_value',
      'commit_field',
      'stage_shader_value',
      'commit_field',
    ]) {
      assert.equal(r.next?.op, operation, r.reason)
      r = await d.call('continue_insert', {
        file: p.file,
        page: p.page,
        revision: r.after.revision,
        operation,
        insertId: r.insertId,
      })
    }
    assert.equal(r.finished, true)
    assert.equal(r.verified, true)
    assert.deepEqual(keys, ['Return', 'Return'])
    assert.equal((await d.call('get_jsx')).jsx, source)
  } finally {
    await d.close()
  }
})
test('two gradients use ordered updates, fresh identity checks and one input per action, including a repeated target', async (t) => {
  const window = { app: 'C:\\Paper.exe' },
    layers = [{ mixing: 69 }, { mixing: 69 }]
  let selected = 0,
    renaming = false,
    inputs = 0,
    writes = 0
  const state = () => {
    const label = (i) =>
      renaming && i === selected
        ? 9 + i + ' text field (编辑) (settable, string) Value: Gradient ID: name'
        : 9 + i + ' text (文本) Gradient'
    return doc(layers[selected])
      .replace('Pa4/gradient', 'Pa4/gradient' + selected)
      .replace('9 text (文本) Frame', label(0))
      .replace('10 text (文本) Static Mesh Gradient', label(1))
  }
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window, accessibility: { tree: state() } }),
      click: async ({ element_index: i }) => {
        inputs++
        assert.ok([9, 10].includes(i))
        selected = i - 9
      },
      press_key: async ({ key }) => {
        inputs++
        if (key === 'Control_L+r') renaming = true
        else if (key === 'Escape') renaming = false
        else if (key === 'Return') {
          layers[selected].mixing = 55
          layers[selected].staged = false
        } else assert.fail(key)
      },
      set_value: async ({ element_index, value }) => {
        inputs++
        writes++
        if (value === '55') {
          assert.equal(element_index, original.node.shader.fields.mixing.index)
          layers[selected].staged = true
        } else {
          assert.equal(element_index, original.node.shader.fields.colors[3].index)
          assert.equal(value, '19AA71')
          layers[selected].color = value
        }
      },
    },
    window,
  )
  t.after(() => d.close())
  let p = await d.call('get_selection')
  const step = async (op, args = {}) => {
    const r = await d.call(op, { file: p.file, page: p.page, revision: p.revision, ...args })
    p = r.after
    return r
  }
  const ids = []
  for (const i of [0, 1]) {
    await step('select_layer', { name: 'Gradient', index: 9 + i })
    await step('begin_rename')
    await step('cancel_field')
    ids.push(p.nodeReference.nodeId)
  }
  const colors = original.node.shader.props.colors.with(3, '#19AA71')
  const updates = [
    { nodeIds: ids, props: { mixing: 0.55 } },
    { nodeIds: [ids[0]], props: { mixing: 0.55, colors } },
    { nodeIds: [ids[1]], props: { mixing: 0.55 } },
  ]
  let r = await d.call('update_props', { fileId: p.file, updates })
  assert.equal(r.applied, false)
  assert.deepEqual(
    r.plan.map((t) => t.ops.length),
    [1, 1, 1, 0],
  )
  assert.equal(inputs, 6)
  for (let i = 0; i < 30 && !r.finished; i++) {
    const before = inputs
    r = await d.call('continue_shader_batch', r.continueWith)
    assert.ok(!r.stopped, r.reason)
    assert.equal(inputs, before + 1)
  }
  assert.equal(writes, 3)
  assert.equal(r.verified, true)
  assert.equal(r.finished, true)
  assert.deepEqual(
    r.results.map((item) => item.unchanged),
    [false, false, false, true],
  )
  assert.equal(layers[0].color, '19AA71')
  assert.equal(layers[1].color, undefined)
  assert.deepEqual(
    layers.map((l) => l.mixing),
    [55, 55],
  )
  const readback = await d.call('get_node_info', { fileId: p.file, nodeIds: ids })
  assert.equal(readback.nodes.length, 2)
})
