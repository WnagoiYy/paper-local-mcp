import test from 'node:test'
import assert from 'node:assert/strict'
import { canvasTree } from '../src/windows/canvas-tree.mjs'

const row = (key, parent, text = null) => ({
  key,
  parent,
  text,
  role: text === null ? 'Group' : 'Text',
  offscreen: false,
})
function sample(fileId = 'file') {
  return {
    data: { fileId, pageId: 'page' },
    view: { session: 'session' },
    canvas: [
      row('a', null),
      row('b', 0),
      row('c', 1, '同名 🌄'),
      row('d', 0, '同名 🌄'),
      row('e', null, '别处'),
    ],
  }
}
test('selection projection needs a unique visible root, matching position and both dimensions', () => {
  const tree = canvasTree(() => 0)
  const s = sample()
  s.rows = [
    { role: 'Button', name: '100%' },
    { role: 'Text', name: '100%' },
    { role: 'Image' },
    { role: 'Button', name: 'Share' },
  ]
  s.windowDpi = 144
  s.cameraBounds = { x: 1740, y: 1162 }
  s.canvas = s.canvas.slice(0, 3)
  const box = { x: 2299, y: 1031, width: 61, height: 61 }
  s.canvas[0].screenBounds = box
  s.canvas[1].screenBounds = { x: 2320, y: 1040, width: 19, height: 43 }
  s.data.props = {
    x: '373',
    y: '-87',
    width: 'Fit',
    height: 'Fit',
    paddingX: '14',
    paddingY: '6',
    flexDirection: 'row',
  }
  const match = tree.selection(s)
  assert.equal(match.nodeId, tree.info(s).canvasRoots[0].id)
  assert.equal(match.identityVerified, false)
  assert.deepEqual(match.checks, ['position', 'paddingX', 'paddingY'])
  s.data.props.paddingX = '11'
  assert.equal(tree.selection(s), undefined)
  Object.assign(s.data.props, { width: '41', height: '41' })
  assert.deepEqual(tree.selection(s).checks, ['position', 'width', 'height'])
  s.canvas.push({ ...row('overlap', null), screenBounds: box })
  assert.equal(tree.selection(s), undefined)
  s.canvas.pop()
  s.canvas[1].screenBounds = box
  assert.equal(tree.selection(s), undefined)
  s.canvas[1].screenBounds = null
  s.cameraBounds.x += 5
  assert.equal(tree.selection(s), undefined)
  assert.throws(
    () => tree.read(s, { fileId: 'file', nodeIds: [match.nodeId] }, 'get_children'),
    /Unknown/,
  )
  s.cameraBounds = undefined
  assert.equal(tree.selection(s), undefined)
})
test('a fresh selection gets a full lifetime without renewing earlier canvas IDs', () => {
  let time = 0
  const tree = canvasTree(() => time)
  const s = sample()
  const old = tree.info(s).canvasRoots[0].id
  time = 44000
  tree.selection(s, true)
  const fresh = tree.info(s).canvasRoots[0].id
  const read = (id) => tree.read(s, { fileId: 'file', nodeIds: [id] }, 'get_children')
  assert.notEqual(old, fresh)
  assert.equal(read(old).expiresAt, 45000)
  time = 45000
  assert.throws(() => read(old))
  assert.equal(read(fresh).expiresAt, 89000)
  time = 89000
  assert.throws(() => read(fresh))
})
test('read actual edges, retain duplicate text, scope search to a branch and respect depth', () => {
  const s = sample(),
    tree = canvasTree(() => 0)
  const info = tree.info(s)
  assert.equal(info.canvasNodeCount, 5)
  const root = info.canvasRoots[0]
  const args = { fileId: 'file', nodeIds: [root.id] }
  const [parent] = tree.read(s, args, 'get_children').parents
  assert.equal(parent.children.length, 2)
  const [branch, sibling] = parent.children
  const hits = tree.read(s, { fileId: 'file', textValue: '同名*' }, 'find_nodes')
  assert.equal(hits.total, 2)
  const sub = tree.read(s, { fileId: 'file', nodeId: branch.id, textValue: '*' }, 'find_nodes')
  assert.equal(sub.total, 1)
  assert.equal(sub.nodes[0].parentId, branch.id)
  assert.notEqual(sub.nodes[0].id, sibling.id)
  assert.deepEqual(tree.read(s, { ...args, depth: 1 }, 'get_tree_summary').summaries, [parent])
  assert.equal(
    tree.read(s, { ...args, depth: 0 }, 'get_tree_summary').summaries[0].depthLimited,
    true,
  )
})
test('typography filters bind to one fragment and screen pixels never become design styles', () => {
  const s = sample(),
    tree = canvasTree(() => 0)
  const styles = {
    fontFamily: 'Test Family',
    fontSize: '28px',
    fontWeight: '570',
    fontStyle: 'normal',
    color: '#112233',
  }
  s.canvas[2].styles = styles
  s.canvas[2].screenBounds = { x: -10, y: 34, width: 155, height: 18 }
  s.canvas[3].styles = { ...styles, fontWeight: '300', color: '#abcdef' }
  const info = tree.info(s)
  assert.equal(info.canvasBoundsCount, 1)
  assert.deepEqual(info.fontFamilies, ['Test Family'])
  const find = (color) =>
    tree.read(
      s,
      {
        fileId: 'file',
        textValue: '同名*',
        filters: [
          { styleName: 'fontWeight', styleValue: '570' },
          { styleName: 'color', styleValue: color },
        ],
      },
      'find_nodes',
    )
  assert.equal(find('#abcdef').total, 0)
  const [match] = find('#112233').nodes
  const read = tree.read(s, { fileId: 'file', nodeIds: [match.id] }, 'get_computed_styles')
  assert.deepEqual(read.nodes[0].styles, styles)
  assert.equal(read.nodes[0].screenBounds.x, -10)
  const font = tree.read(
    s,
    { fileId: 'file', familyNames: ['test family'] },
    'get_font_family_info',
  )
  assert.deepEqual(font.observedFamilies['test family'].weights, ['300', '570'])
  const args = { fileId: 'file', nodeId: info.canvasRoots[0].id }
  const exported = tree.read(s, args, 'export_jsx')
  assert.match(exported.code, /Test Family/)
  assert.doesNotMatch(exported.code, /155px/)
  assert.throws(
    () => tree.read(s, { ...args, includeRootPositioning: true }, 'get_jsx'),
    /unavailable/,
  )
  s.canvas[2].styles = { ...styles, fontWeight: '900' }
  assert.throws(() => tree.read(s, args, 'get_jsx'), /changed/)
})
test('canvas references reject changed text, session, parent, page, expiration or other file', () => {
  let now = 0
  const tree = canvasTree(() => now),
    s = sample()
  for (const change of [
    (x) => (x.canvas[2].text = 'changed'),
    (x) => (x.canvas[2].parent = 0),
    (x) => (x.view.session = 'other'),
    (x) => (x.data.pageId = 'other'),
    () => (now += 45000),
  ]) {
    const id = tree.info(s).canvasRoots[0].id
    const other = sample('other')
    tree.info(other)
    assert.throws(() => tree.read(other, { fileId: 'other', nodeIds: [id] }, 'get_node_info'))
    const changed = structuredClone(s)
    change(changed)
    assert.throws(() => tree.read(changed, { fileId: 'file', nodeIds: [id] }, 'get_node_info'))
  }
})
test('never fabricate hierarchy from invalid links, duplicate keys or absent raw data', () => {
  const tree = canvasTree(() => 0),
    s = sample()
  assert.equal(tree.info({ ...s, canvas: null }).canvasAvailable, false)
  for (const canvas of [[row('a', 0)], [row('a', null), row('a', 0)], [row('a', 2)]])
    assert.throws(() => tree.info({ ...s, canvas }), /Invalid canvas/)
})
