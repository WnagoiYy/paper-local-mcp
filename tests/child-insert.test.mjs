import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { nodeId, nodeReferences } from '../src/design/node-id.mjs'
import { buildChildren, insertTarget } from '../src/desktop/child-insert.mjs'
import { replacementTarget, replacementInput } from '../src/desktop/replace-children.mjs'
import { searchObservations } from '../src/desktop/desktop-search.mjs'
import { visibleTree } from '../src/desktop/observed-layers.mjs'
import { compileChildren } from '../src/desktop/insert.mjs'
import { batchResult } from '../src/desktop/desktop-batch.mjs'

function scene() {
  let serial = 60,
    revision = 0,
    editing,
    body,
    selected
  const frame = (name, anchor) => ({
    name,
    anchor,
    index: ++serial,
    type: 'unknown',
    props: { width: '320', height: '180', gap: '16' },
  })
  const text = (name, parent) => ({
    name,
    anchor: 't' + serial,
    index: ++serial,
    parent,
    type: 'text',
    text: name,
    props: {
      width: 'Fit',
      height: 'Fit',
      x: '16',
      y: '76',
      fontSize: '20',
      lineHeight: '28',
      tracking: '0%',
      fill: '000000',
    },
  })
  const target = frame('Frame', 'a'),
    other = frame('Frame', 'b')
  const rows = [other, target]
  let active = other
  const fault = {},
    events = []
  function observe() {
    const props = { ...active.props }
    if (active.fragments && (!selected || selected === body)) delete props.fill
    Object.assign(props, active.fragments?.[selected], active.staged?.props)
    const fields = Object.fromEntries(Object.entries(props).map(([k, value]) => [k, { value }]))
    if (editing != null) fields.name = { value: editing }
    return {
      file: 'f',
      page: 'p',
      revision: ++revision,
      pages: [{}],
      screenshot: true,
      panels: {},
      components: {},
      controls: {},
      fields,
      props,
      addressHint: active.anchor,
      node: {
        kind: active.type,
        textInEditor: body ?? null,
        fullTextSelected: body != null && body === selected,
        editorParts: body == null ? undefined : active.fragments ? [...body] : [body],
        underline:
          body != null
            ? !!(active.underline || (active.line && (active.line === selected || fault.leak)))
            : undefined,
      },
      layers: rows
        .filter((r) => editing == null || r !== active)
        .map(({ name, index, type }) => ({ name, index, type })),
      editingLayerOffset: editing != null ? rows.indexOf(active) : undefined,
      selectedText: selected,
      text: rows
        .filter((r) => r.type === 'text')
        .flatMap((r) => (r.fragments ? [...r.text] : [r.text])),
    }
  }
  function apply({ op, args }) {
    const lastAddress = active.anchor
    events.push(op)
    switch (op) {
      case 'replace_forward':
      case 'replace_backward': {
        if (fault.order) break
        const i = rows.indexOf(active)
        const block = (row) => [row, ...rows.filter((r) => r.parent === row)]
        const entries = block(active)
        const loop = rows.filter((r) => r.parent === active.parent)
        const past = loop[loop.indexOf(active) + (op === 'replace_forward' ? 1 : -1)]
        const left = op === 'replace_forward' ? entries : block(past)
        const right = op === 'replace_forward' ? block(past) : entries
        rows.splice(Math.min(i, rows.indexOf(past)), left.length + right.length, ...right, ...left)
        break
      }
      case 'delete_replaced': {
        if (fault.noRemoval) break
        const removed = new Set([active])
        for (const item of rows) if (removed.has(item.parent)) removed.add(item)
        for (const r of removed) rows.splice(rows.indexOf(r), 1)
        active = target
        break
      }
      case 'select_layer':
        active = rows.find((r) => r.index === args.index)
        assert.equal(active.name, args.name)
        break
      case 'begin_rename':
        editing = active.name
        break
      case 'cancel_field':
        editing = undefined
        active.index = ++serial
        break
      case 'choose_tool':
        assert.equal(active, target)
        break
      case 'create_text': {
        for (const r of rows) if (r.parent === target) r.props.y = '54'
        active = text('Text', fault.wrongParent ? other : target)
        active.text = body = ''
        if (fault.before) rows.unshift(active)
        else rows.push(active)
        if (fault.drift) other.index = ++serial
        break
      }
      case 'set_text_content':
        active.name = active.text = body = args.literal ?? args.run
        selected = undefined
        break
      case 'insert_body':
        if (args.action === 'input') {
          assert.equal(args.expected, body)
          body = (selected ? '' : body) + args.text
          active.name = body.replace(/\s+/g, ' ').trim()
          active.text = body
          selected = undefined
        } else if (args.action === 'select_all') selected = body
        else assert.fail(args.action)
        break
      case 'insert_unicode':
        assert.equal(selected, body)
        assert.equal(args.before, body)
        active.name = active.text = body = fault.badUnicode ? 'wrong' : args.text
        selected = undefined
        break
      case 'end_text':
        body = selected = undefined
        break
      case 'insert_font': {
        if (args.action.startsWith('choose_')) {
          for (const row of rows) row.index = ++serial
          if (fault.fontDrift) other.name = 'changed'
          break
        }
        const kind = args.action.includes('family') ? 'family' : 'style'
        const fontPicker = {
          kind,
          query: args.action.startsWith('search_') ? args.name : '',
          searchIndex: 44,
          options: [
            { index: 45, name: kind === 'family' ? 'Microsoft YaHei' : 'Bold', position: 1 },
          ],
        }
        return {
          ...observe(),
          layers: [],
          node: null,
          fields: {},
          props: {},
          panels: { fontPicker },
        }
      }
      case 'insert_underline':
        assert.equal(body, args.expected)
        assert.equal(selected, body)
        active.underline = !fault.noUnderline
        break
      case 'insert_inline':
        switch (args.action) {
          case 'home':
          case 'end':
          case 'collapse':
            selected = undefined
            break
          case 'select':
            selected = fault.wrongPhrase ? 'wrong' : args.selection
            break
          case 'select_all':
            selected = body
            break
          case 'stage_inline':
            assert.equal(selected, args.phrase)
            active.staged = {
              phrase: selected,
              props: { [args.property]: fault.badStage ? 'FF0000' : args.desired },
            }
            selected = undefined
            break
          case 'commit_inline':
            selected = active.staged.phrase
            active.fragments ??= {}
            active.fragments[selected] = { ...active.fragments[selected], ...active.staged.props }
            active.staged = undefined
            break
          case 'underline':
            assert.equal(selected, args.phrase)
            active.line = selected
            break
          default:
            assert.fail(args.action)
        }
        if (fault.move) active.anchor = 'moved'
        break
      case 'select_parent':
        active = active.parent
        break
      case 'begin_text':
        if (fault.changedAddress && (!fault.lag || active.text === '63')) active.anchor = 'changed'
        body = selected =
          fault.wrongBody && (!fault.lag || active.text === '63') ? 'changed' : active.text
        break
      case 'layout_control': {
        if (args.control === 'wrapInFlex') {
          const group = frame('Frame', 'group')
          group.parent = active.parent
          group.props = { width: 'Fit', height: 'Fit', gap: '0', x: '16', y: '98' }
          active.parent = group
          active.props = { ...active.props, x: '0', y: '0' }
          rows.splice(rows.indexOf(active), 0, group)
          active = group
        }
        break
      }
      case 'update_styles':
        active.props[args.property] = args.value + (args.property === 'tracking' ? '%' : '')
        break
      case 'rename_nodes':
        editing = args.name
        break
      case 'commit_field':
        if (editing != null) {
          active.name = editing
          editing = undefined
          active.index = ++serial
        }
        break
      case 'duplicate_nodes': {
        const copy = text(active.text, active.parent)
        copy.name = active.name
        if (fault.wrongCopyParent) copy.parent = other
        copy.props = { ...active.props, x: '25' }
        rows.splice(rows.indexOf(active) + 1, 0, copy)
        active = copy
        break
      }
      default:
        throw Error(op)
    }
    const next = observe()
    if (op === 'select_layer' && active.type === 'text' && fault.lag)
      next.addressHint = fault.lag === 'previous' ? lastAddress : 'unrelated'
    if (op === 'end_text' && fault.driftOnClose && events.at(-2) === 'begin_text')
      next.addressHint = 'changed'
    return next
  }
  const refs = nodeReferences(),
    search = searchObservations(),
    hierarchy = visibleTree()
  let p = observe()
  const id = nodeId(p, 1, 'a')
  function insert(targetNodeId, source, format = 'jsx', replace = false) {
    const arg = { fileId: 'f', targetNodeId }
    const replacementRefs = nodeReferences()
    const replacement = replace && replacementTarget(p, arg, { refs, search, hierarchy })
    const dest = insertTarget(
      p,
      { fileId: 'f', targetNodeId: replacement?.parentId ?? targetNodeId },
      refs,
    )
    if (replace) dest.replace = replacement
    const plan = compileChildren(source, format, validatedValue, !!fault.windows)
    const iterator = buildChildren(plan, dest, p, { refs, search, hierarchy, replacementRefs })
    let r = iterator.next()
    for (let i = 0; !r.done && i < 200; i++) {
      if (r.value.op === 'delete_replaced') {
        assert.equal(r.value.requiresConfirmation, true)
        assert.equal(r.value.originalNodeId, targetNodeId)
        assert.ok(r.value.newRoots.length)
        assert.equal(replacementRefs.current(p)?.nodeId, r.value.nodeId)
        if (fault.cancel) return { pending: r.value, p, refs: replacementRefs }
      }
      p = apply(r.value)
      refs.clear()
      search.clear()
      hierarchy.reset()
      r = iterator.next(p)
    }
    assert.ok(r.done)
    return r.value
  }
  const read = (method, ids) =>
    batchResult(
      method,
      p,
      { nodeIds: ids },
      search.samples(p, { readInsert: true }),
      hierarchy.relations(p),
    )
  return {
    insert,
    replace: (id, source, format) => insert(id, source, format, true),
    id,
    read,
    fault,
    events,
    refs,
    current: () => p,
  }
}

test('replace one checked text child with nested JSX and remap the new hierarchy', () => {
  const s = scene()
  const original = s.insert(s.id, '<span>42</span>')
  const r = s.replace(
    original.rootNodeId,
    '<div layerName="Next"><span>6</span><span>7</span></div>',
  )
  assert.equal(r.replacedNodeId, original.rootNodeId)
  assert.equal(r.removalVerified, 'visible-rows')
  assert.equal(r.placementVerified, true)
  assert.deepEqual(r.replacementNodeIds, [r.rootNodeId])
  assert.equal(r.updatedIdMap[original.rootNodeId], undefined)
  assert.deepEqual(
    s.current().layers.map((l) => l.name),
    ['Frame', 'Frame', 'Next', '6', '7'],
  )
  assert.equal(s.read('get_jsx', [r.rootNodeId]).jsx, r.snapshot.jsx)
  assert.equal(r.snapshot.nodes.length, 4)
  assert.equal(s.events.filter((x) => x === 'delete_replaced').length, 1)
})
test('replace an earlier sibling with multiple HTML roots, keep later sibling and return fresh ids', () => {
  const s = scene()
  const old = s.insert(s.id, '<><span>1</span><span>2</span><span>3</span></>')
  const r = s.replace(old.rootNodeIds[1], '<span>4</span><span>5</span>', 'html')
  assert.deepEqual(
    s
      .current()
      .layers.slice(2)
      .map((l) => l.name),
    ['1', '4', '5', '3'],
  )
  assert.equal(r.replacementNodeIds.length, 2)
  const children = s.read('get_children', [r.parentNodeId]).parents[0].children
  assert.deepEqual(
    children.map((n) => n.id),
    [r.updatedIdMap[old.rootNodeIds[0]], ...r.rootNodeIds, r.updatedIdMap[old.rootNodeIds[2]]],
  )
  assert.ok(s.events.includes('replace_backward'))
})
test('replace expanded Flex group and check the removed branch separately from survivors', () => {
  const s = scene()
  const old = s.insert(s.id, '<div><span>1</span><span>2</span></div>')
  const r = s.replace(old.rootNodeId, '<p>7</p>', 'html')
  assert.deepEqual(
    r.removedVisibleIds,
    old.nodes.map((n) => n.nodeId),
  )
  assert.deepEqual(
    s
      .current()
      .layers.slice(2)
      .map((l) => l.name),
    ['7'],
  )
})
test('replacement aborts on unobserved targets, unexpected moves or a failed deletion', () => {
  const s = scene()
  assert.throws(() => s.replace(s.id, '<p>7</p>'), /Inspect/)
  assert.equal(s.events.length, 0)
  const old = s.insert(s.id, '<><span>1</span><span>2</span></>')
  s.fault.order = true
  assert.throws(() => s.replace(old.rootNodeId, '<p>7</p>'), /order/)
  assert.equal(s.events.includes('delete_replaced'), false)
  const t = scene()
  const one = t.insert(t.id, '<span>1</span>')
  t.fault.noRemoval = true
  assert.throws(() => t.replace(one.rootNodeId, '<p>8</p>'), /Removal input sent/)
  assert.deepEqual(
    t
      .current()
      .layers.slice(2)
      .map((l) => l.name),
    ['1', '8'],
  )
})
test('before removal require exact current confirmation and fresh unchanged focus with both branches visible', async () => {
  const s = scene()
  const old = s.insert(s.id, '<span>1</span>')
  s.fault.cancel = true
  const { pending: instruction, p, refs } = s.replace(old.rootNodeId, '<p>2</p>')
  const events = []
  const state = { window: {}, accessibility: { focused_element: 'canvas' } }
  const request = {
    confirmDelete: { nodeId: instruction.nodeId, name: '1', includingDescendants: true },
  }
  const run = (opts) =>
    replacementInput({
      instruction,
      request,
      p,
      refs,
      read: async () => p,
      state,
      reviewed: () => ({ state }),
      sky: { press_key: async (e) => events.push(e.key) },
      ...opts,
    })
  await assert.rejects(run({ request: {} }), /Confirm/)
  await assert.rejects(
    run({ request: { confirmDelete: { ...request.confirmDelete, nodeId: old.rootNodeId } } }),
    /Confirm/,
  )
  await assert.rejects(run({ read: async () => ({ ...p, text: ['1', '3'] }) }), /changed/)
  await assert.rejects(
    run({
      reviewed: () => ({ state: { ...state, accessibility: { focused_element: 'search box' } } }),
    }),
    /changed/,
  )
  assert.deepEqual(events, [])
  assert.deepEqual(
    s
      .current()
      .layers.slice(2)
      .map((l) => l.name),
    ['1', '2'],
  )
  await run()
  assert.deepEqual(events, ['Delete'])
})

const inlineSource =
  '<p style={{color:"#112233"}}><span style={{color:"#48BCAF"}}>4</span><u>5</u></p>'
test('opt-in Unicode insertion writes the first label and its duplicate, reopens both and exports the bodies', () => {
  const s = scene()
  s.fault.windows = true
  const source = '<div><span>海上日出 🌅</span><span>北岸</span></div>'
  const r = s.insert(s.id, source)
  assert.equal(s.events.filter((x) => x === 'insert_unicode').length, 2)
  const replay = compileChildren(r.snapshot.jsx, 'jsx', validatedValue, true)
  assert.deepEqual(
    replay.tree.children.map((x) => x.text),
    ['海上日出 🌅', '北岸'],
  )
  assert.equal(replay.temporaryText, '0')
  assert.throws(() => compileChildren(source, 'jsx', validatedValue), /ASCII/)
  assert.throws(
    () => compileChildren('<p>中文<br>第二行</p>', 'html', validatedValue, true),
    /ASCII/,
  )
})
test('wrong Unicode readback cannot progress to deleting the original', () => {
  const s = scene()
  const target = s.insert(s.id, '<span>7</span>')
  s.fault.windows = s.fault.badUnicode = true
  assert.throws(() => s.replace(target.rootNodeId, '<span>标题</span>', 'html'), /Unicode readback/)
  assert.ok(!s.events.includes('delete_replaced'))
})
test('multiline labels survive wrapping, a sibling replacing duplicated seed text and a later append', () => {
  const s = scene()
  const r = s.insert(
    s.id,
    '<div><pre layer-name="Steps">1<br />{"  2"}<br />3</pre><span>4</span></div>',
  )
  const [, first, last] = r.nodes
  assert.equal(first.parentId, r.rootNodeId)
  assert.equal(last.parentId, first.parentId)
  const plan = compileChildren(r.snapshot.jsx, 'jsx', validatedValue)
  assert.match(r.snapshot.jsx, /layer-name=\{"Steps"\}/)
  assert.doesNotMatch(r.snapshot.jsx, / layerName=/)
  assert.deepEqual(
    plan.tree.children.map((c) => c.text),
    ['1\n  2\n3', '4'],
  )
  const after = s.insert(r.targetNodeId, '<p>5<br>6</p>', 'html')
  const old = after.updatedIdMap[r.rootNodeId]
  assert.ok(old)
  assert.match(s.read('get_jsx', [old]).jsx, /1\\n  2\\n3/)
  assert.equal(compileChildren(after.snapshot.jsx, 'jsx', validatedValue).tree.text, '5\n6')
})
test('font changes remount every row while preserving prior siblings and nested typography', () => {
  const s = scene()
  const prior = s.insert(s.id, '<span>1</span>')
  const r = s.insert(
    prior.targetNodeId,
    '<div><span style={{fontFamily:"Microsoft YaHei",fontWeight:700}}>78</span><span style={{fontWeight:700}}>9</span></div>',
  )
  assert.equal(r.verifiedTypography, true)
  assert.equal(r.fontReview.nodeIds.length, 2)
  assert.equal(r.snapshot.nodes[1].id, r.updatedIdMap[prior.rootNodeId])
  assert.equal(r.snapshot.nodes[1].name, '1')
  const replay = compileChildren(r.snapshot.jsx, 'jsx', validatedValue)
  assert.deepEqual(
    replay.tree.children.map((n) => n.font),
    [
      { fontFamily: 'Microsoft YaHei', fontWeight: 700, fontStyle: 'normal' },
      { fontWeight: 700, fontStyle: 'normal' },
    ],
  )
  assert.equal(s.read('get_jsx', [r.rootNodeId]).jsx, r.snapshot.jsx)
})
test('HTML typography coexists with rich runs and fails closed if another layer changes', () => {
  const html =
    '<p style="font-family:Microsoft YaHei;font-weight:bold"><span style="color:#48BCAF">4</span><u>5</u></p>'
  const s = scene()
  const r = s.insert(s.id, html, 'html')
  assert.equal(r.verifiedTypography, true)
  const replay = compileChildren(r.snapshot.jsx, 'jsx', validatedValue)
  assert.equal(replay.tree.runs.length, 2)
  assert.equal(replay.tree.font.fontWeight, 700)
  assert.equal(r.snapshot.styles[r.rootNodeId].fontFamily, 'Microsoft YaHei')
  const bad = scene()
  bad.fault.fontDrift = true
  assert.throws(() => bad.insert(bad.id, html, 'html'), /changed|Unexpected|different/)
})
test('a native rich child keeps its parent and styled ranges across a subsequent sibling insertion', () => {
  const s = scene()
  const r = s.insert(s.id, inlineSource)
  assert.equal(r.checks.parents, 2)
  assert.equal(r.insertedCount, 1)
  assert.equal(r.snapshot.nodes[1].textRuns[1].style.color, '#112233')
  assert.equal(r.snapshot.nodes[1].textRuns[1].style.textDecoration, 'underline')
  assert.equal(s.read('get_jsx', [r.rootNodeId]).jsx, r.snapshot.jsx)
  assert.equal(compileChildren(r.snapshot.jsx, 'jsx', validatedValue).tree.runs.length, 2)
  const next = s.insert(r.targetNodeId, '<span>6</span>')
  const old = next.updatedIdMap[r.rootNodeId]
  const runs = s.read('get_computed_styles', [old]).textRuns[old]
  assert.deepEqual(
    runs.map((a) => a.style),
    r.snapshot.nodes[1].textRuns.map((a) => a.style),
  )
})
test('rich insertion stops on changed address, selection, staged color or leaking underline', () => {
  for (const [flag, pattern] of Object.entries({
    move: /address/,
    wrongPhrase: /selection/,
    badStage: /before commit/,
    leak: /outside/,
  })) {
    const s = scene()
    s.fault[flag] = true
    assert.throws(() => s.insert(s.id, inlineSource), pattern)
  }
})

test('HTML followed by nested JSX verifies old and new children, reflows prior samples and returns a replayable snapshot', () => {
  const s = scene()
  const first = s.insert(s.id, '<span>42</span>', 'html')
  assert.equal(s.events.length, 12)
  assert.deepEqual(first.checks, { textEditor: 1, nameEditor: 2, parents: 1 })
  assert.equal(first.snapshot.nodes[1].y, 76)
  assert.notEqual(first.targetNodeId, s.id)
  assert.throws(() => s.insert(s.id, '<span>7</span>'), /layer list/)
  s.fault.lag = 'previous'
  const second = s.insert(
    first.targetNodeId,
    '<div layerName="读数" style={{gap:12}}><span>8</span><span>9</span></div>',
  )
  const { targetNodeId, rootNodeId, snapshot, updatedIdMap, nodes } = second
  assert.equal(s.events.length - 12, 44)
  assert.deepEqual(second.checks, { textEditor: 3, nameEditor: 6, parents: 5 })
  const old = updatedIdMap[first.rootNodeId]
  assert.equal(second.insertedCount, 3)
  assert.equal(updatedIdMap[first.targetNodeId], targetNodeId)
  assert.equal(snapshot.nodes.length, 5)
  assert.equal(snapshot.nodes[1].y, 54)
  assert.equal(snapshot.nodes[1].id, old)
  assert.equal(snapshot.styles[rootNodeId].gap, '12px')
  assert.match(snapshot.jsx, /读数.*8.*9/)
  assert.deepEqual(
    nodes.map((n) => n.parentId),
    [targetNodeId, rootNodeId, rootNodeId],
  )
  const info = s.read('get_children', [targetNodeId, rootNodeId])
  assert.deepEqual(
    info.parents.map((r) => r.children.map((n) => n.name)),
    [
      ['42', '读数'],
      ['8', '9'],
    ],
  )
  assert.deepEqual(
    s.read(
      'get_node_info',
      snapshot.nodes.map((n) => n.id),
    ).notFound,
    [],
  )
  assert.match(s.read('get_jsx', [targetNodeId]).jsx, /42.*读数.*8.*9/)
  assert.equal(s.refs.current(s.current()).nodeId, targetNodeId)
})
test('adjacent HTML and JSX fragments create direct siblings, preserve old rows and round-trip as a fragment', () => {
  for (const format of ['html', 'jsx']) {
    const s = scene()
    const old = s.insert(s.id, '<span>42</span>')
    const html = '<span>8</span> \n<div><span>9</span><span>10</span></div><span>11</span>'
    const run = s.insert(old.targetNodeId, format === 'html' ? html : '<>' + html + '</>', format)
    assert.equal(run.insertedCount, 5)
    assert.equal(run.rootNodeIds.length, 3)
    assert.equal(run.rootNodeId, run.rootNodeIds[0])
    assert.equal(run.snapshot.nodes.length, 7)
    assert.deepEqual(
      run.nodes.map((n) => n.parentId),
      [
        run.targetNodeId,
        run.targetNodeId,
        run.rootNodeIds[1],
        run.rootNodeIds[1],
        run.targetNodeId,
      ],
    )
    assert.deepEqual(
      s.read('get_children', [run.targetNodeId]).parents[0].children.map((n) => n.name),
      ['42', '8', 'Frame', '11'],
    )
    assert.match(run.snapshot.jsx, /^<>.*8.*9.*10.*11.*<\/>$/s)
    const replay = compileChildren(run.snapshot.jsx, 'jsx', validatedValue)
    assert.equal(replay.count, 5)
    assert.deepEqual(
      replay.roots.map((n) => n.kind),
      ['text', 'flex', 'text'],
    )
    assert.equal(s.events.filter((e) => e === 'create_text').length, 2)
  }
})
test('invalid sibling trees stop before the first edit, unexpected parents fail native validation', () => {
  for (const source of [
    '<></>',
    '<><span>1</span><span>中文</span></>',
    '<><span>1</span>{run()}</>',
    '<>' + '<span>1</span>'.repeat(49) + '</>',
  ]) {
    const s = scene()
    assert.throws(() => s.insert(s.id, source))
    assert.deepEqual(s.events, [])
  }
  const s = scene()
  s.fault.wrongCopyParent = true
  assert.throws(() => s.insert(s.id, '<><span>8</span><span>9</span></>'), /Unexpected layer/)
})
test('ambiguous labels use full checks and a changed editor address stops readback', () => {
  const s = scene()
  const twins = s.insert(s.id, '<div><span>8</span><span>8</span></div>')
  assert.equal(twins.checks.textEditor, 0)
  assert.equal(twins.checks.parents, 4)
  assert.equal(new Set(twins.nodes.map((n) => n.nodeId)).size, 3)
  const custom = scene()
  const named = custom.insert(custom.id, '<span layerName="Value">8</span>')
  assert.equal(named.checks.textEditor, 0)
  assert.equal(named.snapshot.nodes[1].textContent, '8')
  const changed = scene()
  changed.fault.changedAddress = true
  assert.throws(() => changed.insert(changed.id, '<span>8</span>'), /Unexpected text body/)
})
test('only an exact previous address can wait for editor confirmation, with a stable address on close', () => {
  const source = '<><span>52</span><span>63</span></>'
  for (const lag of ['previous', 'unrelated']) {
    const s = scene()
    s.fault.lag = lag
    const run = s.insert(s.id, source)
    assert.equal(run.checks.textEditor, lag === 'previous' ? 2 : 0)
    assert.deepEqual(
      run.snapshot.nodes.slice(1).map((n) => n.textContent),
      ['52', '63'],
    )
    // The mock starts on a different frame and spends three inputs selecting the target.
    assert.equal(s.events.length, lag === 'previous' ? 30 : 34)
  }
  for (const flag of ['driftOnClose', 'changedAddress', 'wrongBody']) {
    const s = scene()
    s.fault.lag = 'previous'
    s.fault[flag] = true
    assert.throws(() => s.insert(s.id, source), /Unexpected text body|Text layer changed/)
  }
})
test('plain p content and returned style JSX round-trip underline and letter spacing without a wrapper', () => {
  const source =
    '<p style={{fontSize:28,lineHeight:"38px",letterSpacing:"0.05em",color:"#3464D9",textDecoration:"underline"}}>66</p>'
  const s = scene()
  const result = s.insert(s.id, source)
  assert.equal(result.nodes.length, 1)
  assert.equal(s.events.filter((a) => a === 'insert_underline').length, 1)
  assert.equal(result.snapshot.styles[result.rootNodeId].letterSpacing, '0.05em')
  assert.equal(result.snapshot.styles[result.rootNodeId].textDecoration, 'underline')
  const replay = compileChildren(result.snapshot.jsx, 'jsx', validatedValue)
  assert.equal(replay.tree.underline, true)
  assert.equal(replay.tree.styles.find((f) => f.property === 'tracking').value, '5')
  const stale = scene()
  stale.fault.noUnderline = true
  assert.throws(() => stale.insert(stale.id, source), /Underline was not retained/)
  const flat = compileChildren('<p><span>nested</span></p>', 'html', validatedValue)
  assert.equal(flat.count, 1)
  assert.equal(flat.tree.text, 'nested')
  assert.throws(() => compileChildren('<p><span><u>nested</u></span></p>', 'html', validatedValue))
})
test('wrong parent with identical name, changed siblings or an unrelated text editor stop before wrapping', () => {
  for (const fault of ['wrongParent', 'drift', 'before']) {
    const s = scene()
    s.fault[fault] = true
    assert.throws(
      () => s.insert(s.id, '<div><span>8</span></div>'),
      /Unexpected layer|outside|isolate/,
    )
    assert.ok(!s.events.includes('layout_control'))
    if (fault !== 'wrongParent') assert.ok(!s.events.includes('set_text_content'))
  }
  const s = scene()
  s.fault.wrongBody = true
  assert.throws(() => s.insert(s.id, '<span>8</span>'), /Unexpected text body/)
})
test('insertion snapshots are read-only for at most 45s after completion and 120s after observation', () => {
  let now = 100000
  const search = searchObservations(() => now)
  const p = {
    file: 'f',
    page: 'p',
    fields: {},
    layers: [{ name: 'Title', index: 1, type: 'text' }],
  }
  const sample = {
    id: nodeId(p, 0, 's'),
    at: 20000,
    index: 1,
    insertFinishedAt: now,
    kind: 'text',
    props: { fontSize: '20' },
    text: '42',
  }
  search.rememberChecked(p, 0, sample)
  assert.equal(search.samples(p).length, 0)
  assert.equal(search.samples(p, { readInsert: true })[0].at, 20000)
  const fromInsert = search.samples(p, { readInsert: true })
  const fresh = {
    ...fromInsert[0],
    index: 2,
    row: { name: 'Other', type: 'text', index: 2 },
    id: 'other',
    at: Date.now(),
    insertFinishedAt: undefined,
  }
  const read = (id) =>
    batchResult('get_node_info', p, { nodeIds: [id] }, [...fromInsert, fresh], [])
  assert.equal(read('other').insertSnapshots, undefined)
  assert.deepEqual(read(sample.id).insertSnapshots, [
    { id: sample.id, observedAt: 20000, finishedAt: 100000 },
  ])
  now += 40001
  assert.equal(search.samples(p, { readInsert: true }).length, 0)
  search.rememberChecked(p, 0, { ...sample, at: now - 47000, insertFinishedAt: now })
  now += 45001
  assert.equal(search.samples(p, { readInsert: true }).length, 0)
  assert.equal(search.samples(p, { forExport: true }).length, 1)
})
test('desktop accepts both targeted schemas, rejects mixed requests and invalid inputs without dispatch', async (t) => {
  const window = { app: 'C:\\Paper.exe' }
  let calls = 0
  const d = await openDesktop(
    {
      get_window_state: async () => ({
        window,
        accessibility: {
          tree: [
            '1 document (文档) Paper Value: https://app.paper.design/file/f/p/a ID: RootWebArea',
            '2 group (组) ID: root',
            '3 button (按钮) File',
            '4 text (文本) Pages',
            '5 button (按钮)',
            '6 group (组)',
            '7 text (文本) Test',
            '8 group (组)',
            '9 text (文本) Frame',
            '10 text (文本) Aa',
            '11 text (文本) Label',
            '12 button (按钮) What’s new ID: test',
            '13 combo box (组合框) (settable, string) Width Value: 300 ID: width',
            '14 button (按钮) Add flex Shift + A',
          ].join('\n'),
        },
      }),
      click: async () => calls++,
    },
    window,
  )
  t.after(() => d.close())
  const p = await d.call('get_selection')
  const req = { fileId: 'f', targetNodeId: nodeId(p, 0, 'a'), mode: 'insert-children' }
  for (const patch of [
    { fileId: 'wrong' },
    { mode: 'replace' },
    { targetNodeId: nodeId(p, 1, 'b') },
    { slot: 'icon' },
    { revision: 2 },
    { jsx: '<span>中文</span>' },
  ]) {
    await assert.rejects(d.call('write_jsx', { ...req, jsx: '<span>1</span>', ...patch }))
  }
  for (const format of ['html', 'jsx']) {
    const children = '<span>1</span><span>2</span>'
    const source = format === 'html' ? children : '<>' + children + '</>'
    const plan = await d.call('plan_insert', { mode: 'insert-children', source, format })
    assert.equal(plan.roots.length, 2)
    const multi = await d.call('write_' + format, { ...req, [format]: source })
    assert.equal(multi.plannedNodes, 2)
    await d.call('cancel_insert', { insertId: multi.insertId })
    const r = await d.call('write_' + format, { ...req, [format]: '<span>1</span>' })
    assert.equal(r.next.op, 'select_layer')
    const guard = { file: r.file, page: r.page, revision: r.revision, insertId: r.insertId }
    await assert.rejects(
      d.call('continue_insert', { ...guard, operation: 'create_text', x: 5, y: 5 }),
    )
    await assert.rejects(
      d.call('continue_insert', { ...guard, operation: 'select_layer', x: 5, y: 5 }),
    )
    await d.call('cancel_insert', { insertId: r.insertId })
  }
  assert.equal(calls, 0)
})
