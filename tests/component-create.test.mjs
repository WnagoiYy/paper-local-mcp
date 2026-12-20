import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compileComponent,
  buildComponent,
  removeCreatedInstance,
} from '../src/export/component-code.mjs'
import { nodeReferences } from '../src/design/node-id.mjs'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { bindLibrary, compileInstance } from '../src/desktop/instance.mjs'

const jsx = 'export const Tide = () => (<div><span>海潮 🌊</span></div>)'
const compile = (s = jsx) => compileComponent(s, validatedValue, true)
test('Unicode component arrow uses static parsing only and respects the session capability', () => {
  const plan = compile()
  assert.equal(plan.name, 'Tide')
  assert.equal(plan.requiresWindowsText, true)
  assert.equal(plan.temporaryText, '0')
  assert.equal(plan.count, 2)
  assert.deepEqual(compile(jsx.slice(7) + '; export default Tide'), plan)
  assert.throws(() => compile(jsx.slice(7) + '; export default Other'))
  assert.throws(() => compile(jsx.slice(7) + '; export default Tide()'))
  assert.throws(() => compileComponent(jsx, validatedValue), /ASCII/)
  assert.deepEqual(compile('export function Tide(){return <div><span>海潮 🌊</span></div>}'), plan)
  assert.deepEqual(compile('export const Tide=()=>{return <div><span>海潮 🌊</span></div>}'), plan)
  for (const bad of [
    'export let Tide=()=> <div><span>1</span></div>',
    'export const Tide=async()=> <div><span>1</span></div>',
    'export const Tide=()=> <div><span>1</span></div>, x=fn()',
    'export const Tide=(p)=> <div><span>1</span></div>',
    'export const Tide=()=>{fn();return <div><span>1</span></div>}',
    'export const Tide=()=> <div><span>{fn()}</span></div>',
    jsx + ';effect()',
  ])
    assert.throws(() => compile(bad))
})

function simulate(fault = {}) {
  const events = []
  let layers = [],
    revision = 0,
    removed = false,
    text = [],
    components = {},
    kind = 'text',
    value = null,
    selected,
    converted = false,
    renaming,
    active = 11,
    library = ['Before']
  function view() {
    const name = renaming != null ? { name: { value: renaming } } : {}
    return {
      file: 'f',
      revision: ++revision,
      addPage: 9,
      page: 'p',
      pages: [{}],
      addressHint: !layers.length ? 'page' : active === 11 ? 'label' : 'frame',
      props: {},
      controls: { text: 1 },
      fields: { gap: { value: '0' }, ...name },
      editingLayerOffset: renaming != null ? 0 : undefined,
      node: {
        kind,
        textInEditor: value,
        editorParts: value == null ? undefined : [value],
        fullTextSelected: selected != null && selected === value,
      },
      panels: { tabs: { Design: 5, Components: 6 } },
      layers: renaming != null ? layers.slice(1) : layers,
      text,
      selectedText: selected,
      components,
    }
  }
  const plan = compile(),
    proofs = nodeReferences()
  if (fault.cleanup) plan.keepInstance = false
  let p = view()
  const gen = buildComponent(plan, p, proofs)
  let result = gen.next()
  for (let i = 0; i < 50 && !result.done; i++) {
    const { op, args } = result.value
    events.push(op)
    switch (op) {
      case 'select_panel':
        if (args.tab === 'Components') {
          let names = library
          if (converted && fault.extra) names = [...library, 'Concurrent']
          if (converted && fault.absent) names = ['Before']
          components = bindLibrary('f', {
            count: names.length,
            filtered: !!(converted && fault.filtered),
            visible: names.map((name, index) => ({ name, index })),
          })
        } else {
          components =
            converted && !removed
              ? { instance: { name: 'Tide', reset: fault.override ? 10 : null } }
              : {}
          if (!converted && fault.drift) text = ['changed']
        }
        break
      case 'choose_tool':
        break
      case 'create_text':
        layers = [{ index: 11, name: 'Text', type: 'text' }]
        value = ''
        break
      case 'insert_body':
        if (args.action === 'select_all') selected = value
        else {
          assert.equal(args.text, '0')
          value = '0'
          text = [value]
          layers = [{ ...layers[0], name: value }]
        }
        break
      case 'insert_unicode':
        assert.equal(selected, '0')
        value = args.text
        text = [value]
        layers = [{ ...layers[0], name: value }]
        selected = undefined
        break
      case 'end_text':
        value = null
        selected = undefined
        break
      case 'layout_control':
        if (args.control === 'wrapInFlex') {
          active = 10
          kind = 'unknown'
          layers = [{ name: 'Frame', index: 10, type: 'unknown' }, ...layers]
        }
        break
      case 'begin_rename':
        renaming = converted ? (fault.wrongEditor ? 'Other' : 'Tide') : 'Frame'
        break
      case 'cancel_field':
        renaming = undefined
        if (fault.textDrift) text = ['other']
        break
      case 'remove_created_instance':
        if (fault.beforeRemoval) return { step: result.value, p, proofs, events }
        if (!fault.noRemoval) {
          layers = []
          text = []
          components = {}
          removed = true
          if (fault.libraryLost) library = ['Before']
        }
        break
      case 'rename_nodes':
        renaming = args.name
        break
      case 'commit_field':
        layers = [{ ...layers[0], name: renaming }, layers[1]]
        renaming = undefined
        break
      case 'select_layer':
        active = args.index
        kind = layers.find((l) => l.index === active).type
        break
      case 'begin_text':
        assert.equal(active, 11)
        value = selected = fault.body ? 'wrong' : text[0]
        break
      case 'open_layer_menu':
        components = { menuOpen: true, commands: { createComponent: 40 } }
        break
      case 'create_component_from_layer':
        assert.equal(args.name, 'Tide')
        converted = true
        library = ['Tide', 'Before']
        if (fault.collapsed) layers = layers.slice(0, 1)
        if (fault.extraRow) layers = [...layers, { index: 19, name: 'Other', type: 'text' }]
        components = { instance: { name: 'Tide', reset: null } }
        break
      default:
        assert.fail(op)
    }
    p = view()
    result = gen.next(p)
  }
  assert.ok(result.done)
  return { events, ...result.value }
}
test('remove only the new instance and recheck the same library reference', () => {
  for (const collapsed of [false, true]) {
    const result = simulate({ cleanup: true, collapsed })
    assert.deepEqual(result.events.slice(-3), [
      'remove_created_instance',
      'select_panel',
      'select_panel',
    ])
    assert.equal(result.instance, null)
    assert.equal(result.instanceRemoved, true)
    assert.equal(result.libraryVerified, true)
    assert.equal(result.canvasRestored, true)
    assert.equal(result.componentId, simulate().componentId)
  }
  for (const key of [
    'extraRow',
    'textDrift',
    'wrongEditor',
    'override',
    'absent',
    'extra',
    'filtered',
    'noRemoval',
    'libraryLost',
  ])
    assert.throws(() => simulate({ cleanup: true, [key]: true }), key)
})
test('temporary instance requires exact confirmation and an unchanged fresh view', async () => {
  const { step, p, proofs } = simulate({ cleanup: true, beforeRemoval: true })
  const confirmDelete = { nodeId: step.nodeId, name: step.name, includingDescendants: true }
  const actions = [],
    state = { window: { id: 1 }, accessibility: { focused_element: 'canvas' } }
  const ctx = {
    p,
    step,
    refs: proofs,
    state,
    a: { confirmDelete },
    read: async () => structuredClone(p),
    reviewed: () => ({ state }),
    sky: { press_key: async ({ key }) => actions.push(key) },
  }
  for (const value of [
    undefined,
    { ...confirmDelete, name: 'Other' },
    { ...confirmDelete, nodeId: 'other' },
    { ...confirmDelete, includingDescendants: false },
  ])
    await assert.rejects(removeCreatedInstance({ ...ctx, a: { confirmDelete: value } }))
  await assert.rejects(
    removeCreatedInstance({
      ...ctx,
      reviewed: () => ({ state: { accessibility: { focused_element: 'text field' } } }),
    }),
  )
  await assert.rejects(removeCreatedInstance({ ...ctx, read: async () => ({ ...p, layers: [] }) }))
  await assert.rejects(
    removeCreatedInstance({
      ...ctx,
      p: { ...p, components: { instance: { name: 'Tide', reset: 9 } } },
    }),
  )
  assert.deepEqual(actions, [])
  await removeCreatedInstance(ctx)
  assert.deepEqual(actions, ['Delete'])
})
test('verified Unicode frame yields a reusable component import only after exact library delta and Design restoration', () => {
  const r = simulate()
  assert.equal(r.libraryVerified, true)
  assert.equal(r.restoredDesign, true)
  assert.equal(compileInstance(r.instanceJsx).componentId, r.componentId)
  assert.deepEqual(r.events.slice(-3), [
    'create_component_from_layer',
    'select_panel',
    'select_panel',
  ])
  assert.ok(r.events.indexOf('begin_text') < r.events.indexOf('open_layer_menu'))
  assert.equal(r.events.filter((x) => x === 'insert_unicode').length, 1)
  for (const fault of ['extra', 'absent', 'filtered', 'override', 'drift', 'body'])
    assert.throws(() => simulate({ [fault]: true }), /library|component|Design|selection/)
})

test('desktop component preflight restores Design and blocks a library-only collision before any frame is added', async (t) => {
  const window = { app: 'C:\\Paper.exe' }
  let tab = 4
  const actions = []
  const tree = () =>
    [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) Text ID: tb',
      '4 tab item (选项卡项目) (selectable) Design ID: ds',
      '5 tab item (选项卡项目) (selectable) Components ID: cs',
      ...(tab === 5
        ? [
            '20 pane (选项卡面板) Components ID: c',
            '21 text (文本) 1 component',
            '22 list item (选项) (selectable) Tide ID: row',
          ]
        : [
            '6 text (文本) Pages',
            '7 button (按钮)',
            '8 group (组)',
            '9 text (文本) Page',
            '10 group (组)',
          ]),
      '40 button (按钮) What’s new ID: end',
    ].join('\n')
  const d = await openDesktop(
    {
      get_window_state: async () => ({ window, accessibility: { tree: tree() } }),
      click: async ({ element_index: i }) => {
        actions.push(i)
        tab = i
      },
    },
    window,
    { windowsText: { replaceSelected: async () => assert.fail('Unexpected input') } },
  )
  t.after(() => d.close())
  const plan = await d.call('plan_component', { module: jsx })
  assert.equal(plan.temporaryText, '0')
  const keep = await d.call('write_jsx_component', { fileId: 'f', jsx, keepInstance: true })
  assert.equal(keep.requiresRemovalConfirmation, false)
  await d.call('cancel_insert', { insertId: keep.insertId })
  let r = await d.call('write_jsx_component', { fileId: 'f', jsx })
  assert.equal(r.keepInstance, false)
  assert.equal(r.requiresRemovalConfirmation, true)
  assert.equal(r.requiresWindowsText, true)
  assert.deepEqual(actions, [])
  for (const name of ['Components', 'Design']) {
    assert.equal(r.next.args.tab, name)
    const { file, page, revision } = r.after ?? r
    r = await d.call('continue_insert', {
      file,
      page,
      revision,
      insertId: r.insertId,
      operation: r.next.op,
    })
  }
  assert.equal(r.stopped, true)
  assert.match(r.reason, /already uses/)
  assert.deepEqual(actions, [5, 4])
})
