import test from 'node:test'
import assert from 'node:assert/strict'
import { matchNode } from '../src/design/node-search.mjs'
import { searchObservations } from '../src/desktop/desktop-search.mjs'
import { bindLibrary } from '../src/desktop/instance.mjs'
import { openLocal, invoke } from '../client.mjs'
test('desktop component search requires a fresh unique library and observed instance, independent of layer name', () => {
  let now = 100
  const s = searchObservations(() => now)
  const p = {
    file: 'demo',
    page: 'p',
    fields: {},
    layers: [
      { name: 'PageCount', index: 5 },
      { name: 'Renamed', index: 6 },
    ],
    props: { borderRadius: '24', fill: 'D8EBBD' },
    components: { instance: { name: 'PageCount', reset: null } },
  }
  const components = bindLibrary('demo', { count: 1, visible: [{ name: 'PageCount', index: 7 }] })
  const componentId = components.visible[0].componentId
  const confirm = () =>
    s.observe('cancel_field', {}, p, p, {
      matched: true,
      reference: { nodeId: 'ui1.hint.1.' + 'a'.repeat(32) },
    })
  const find = () =>
    s.find(
      p,
      {
        componentId,
        filters: [
          { styleName: 'border-radius', styleValue: '24px' },
          { styleName: 'backgroundColor', styleValue: 'rgb(216,235,189)' },
        ],
      },
      [],
      [],
    )
  assert.throws(find)
  s.observeLibrary({ ...p, components })
  assert.equal(find().total, 0)
  confirm()
  assert.equal(find().instanceCount, 1)
  assert.equal(find().nodes[0].name, 'Renamed')
  assert.deepEqual(find().nodes[0].matched.at(-1), { instanceOf: componentId })
  now += 120001
  s.observeLibrary(p)
  assert.throws(find)
  s.observeLibrary({ ...p, components })
  s.observeLibrary({ ...p, components: { ...components, filtered: true } })
  assert.throws(find)
})

test('AND filters compare CSS names, channels, alpha and composite fragments without unanchored text', () => {
  const n = {
    name: 'Heading',
    text: 'Get Started',
    styles: { fontSize: '16px', color: '#ccc', border: '1px solid rgba(0, 0, 255, 0.5)' },
  }
  const filters = [
    { styleName: 'font-*', styleValue: '16*' },
    { styleName: 'color', styleValue: 'rgb(204 204 204)' },
    { styleValue: '#0000ff80' },
  ]
  assert.equal(matchNode({ textValue: 'g*t *TED', filters }, n).length, 4)
  assert.equal(matchNode({ textValue: 'Started', filters }, n), undefined)
  assert.equal(matchNode({ filters: [...filters, { styleValue: '15px' }] }, n), undefined)
  assert.equal(matchNode({ filters: [{ styleName: 'border', styleValue: '#00f' }] }, n), undefined)
  assert.deepEqual(matchNode({ filters: [{ styleValue: '#0000ff80' }] }, n), [
    { styleName: 'border', styleValue: 'rgba(0, 0, 255, 0.5)' },
  ])
  assert.equal(matchNode({ textValue: '*' }, { name: 'Get Started' }), undefined)
})
test('desktop searches keep duplicate names separate, require observed body and expire on edits, page switch or timeout', () => {
  let time = 100
  const s = searchObservations(() => time)
  const p = {
    fields: {},
    file: 'f',
    page: 'p',
    addressHint: 't',
    layers: ['Frame', 'Copy', 'Copy'].map((name, index) => ({ name, index })),
    props: { fontSize: '16', fill: 'cccccc' },
    node: { kind: 'text' },
  }
  const reference = { nodeId: 'ui1.t.1.' + 'a'.repeat(32) }
  const confirm = () => s.observe('cancel_field', {}, p, p, { matched: true, reference })
  const search = (a, state = p) =>
    s.find(state, a, [{ parent: p.layers[0], visibleDescendants: [p.layers[1]] }], [])
  const q = {
    namePattern: 'C*',
    filters: [{ styleName: 'fontSize', styleValue: '16px' }, { styleValue: '#ccc' }],
  }
  assert.equal(search({ name: 'Copy' }).total, 2)
  assert.equal(search(q).total, 0)
  confirm()
  assert.equal(search(q).nodes[0].index, 1)
  assert.equal(search({ textValue: 'Copy' }).total, 0)
  assert.equal(search({ name: 'Copy', branch: p.layers[0] }).total, 1)
  assert.equal(search({ nodeId: reference.nodeId }).coverage.rows, 1)
  s.observe(
    'begin_text',
    {},
    p,
    { ...p, node: { kind: 'text', textInEditor: 'Hello' }, selectedText: 'He' },
    null,
    reference,
  )
  assert.equal(search({ textValue: '*' }).total, 0)
  s.observe(
    'begin_text',
    {},
    p,
    { ...p, node: { kind: 'text', textInEditor: 'Hello' }, selectedText: 'Hello' },
    null,
    reference,
  )
  assert.equal(search({ ...q, textValue: 'he*' }).total, 1)
  assert.equal(search(q, { ...p, page: 'other' }).total, 0)
  assert.equal(search(q).total, 0)
  confirm()
  time += 45001
  assert.equal(search(q).total, 0)
  confirm()
  s.observe('update_styles', {}, p, p)
  assert.equal(search(q).total, 0)
  assert.throws(() => search({ fileId: 'wrong' }))
  assert.throws(() => search({ nodeId: reference.nodeId }))
})
test('offline stdio search resolves a theme color, preserves token, limits subtree and inherits font', async () => {
  const c = await openLocal({ PAPER_LOCAL_DB: ':memory:' })
  const call = (name, args) => invoke(c, name, args)
  try {
    const board = await call('create_artboard', {
      name: 'Demo',
      styles: { width: '320px', height: '160px' },
    })
    await call('create_tokens', { tokens: [{ name: 'muted', type: 'color', value: '#ccc' }] })
    const { nodes } = await call('write_jsx', {
      targetNodeId: board.id,
      mode: 'insert-children',
      jsx: '<><div layerName="Group" style={{fontSize:18}}><span layerName="Copy" style={{color:"var(--muted)"}}>Get Started</span></div><span layerName="Copy" style={{fontSize:18,color:"#ccc"}}>Get Started</span></>',
    })
    const q = {
      nodeId: nodes[0].id,
      textValue: 'GET *',
      filters: [
        { styleName: 'fontSize', styleValue: '18px' },
        { styleName: 'color', styleValue: '#cccccc' },
        { styleValue: '--muted' },
      ],
    }
    const result = await call('find_nodes', q)
    assert.equal(result.total, 1)
    assert.equal(result.nodes[0].parentId, nodes[0].id)
    assert.equal(result.nodes[0].artboardId, board.id)
    assert.deepEqual(result.nodes[0].location, ['Demo', 'Group'])
    assert.deepEqual(result.nodes[0].matched, [
      { textValue: 'Get Started' },
      { styleName: 'font-size', styleValue: '18px' },
      { styleName: 'color', styleValue: 'var(--muted)' },
    ])
    assert.equal((await call('find_nodes', { textValue: 'Get*' })).total, 2)
  } finally {
    await c.close()
  }
})
