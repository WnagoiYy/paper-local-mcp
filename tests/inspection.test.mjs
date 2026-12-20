import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'
import { inspectRows, inspectionRange, inspectionHistory } from '../src/desktop/inspection.mjs'
import { nodeId, nodeReferences } from '../src/design/node-id.mjs'
import { inspectedRow, searchObservations } from '../src/desktop/desktop-search.mjs'
import { batchResult } from '../src/desktop/desktop-batch.mjs'
import { openLocal, invoke, importInspection } from '../client.mjs'
import { randomUUID } from 'node:crypto'

function scene() {
  const layers = ['outside', 'Frame', 'same', 'Frame', 'same', 'same', 'outside'].map(
    (name, i) => ({ index: 11 + i, name, type: name === 'same' ? 'text' : 'unknown' }),
  )
  const parent = [null, 0, 1, 1, 3, 1, 0]
  const bodies = { 2: '1', 4: '2', 5: '3' }
  let pos = 0,
    serial = 100,
    revision = 0
  const state = (mode) => {
    const row = layers[pos]
    const renaming = mode === 'begin_rename'
    const body = mode === 'begin_text' ? bodies[pos] : null
    return {
      file: 'f',
      page: 'p',
      revision: ++revision,
      pages: [{}],
      text: ['1', '2', '3'],
      addressHint: 'shared',
      layers: layers.filter((_, i) => !renaming || i !== pos),
      editingLayerOffset: renaming ? pos : undefined,
      fields: renaming ? { name: { value: row.name } } : {},
      node: {
        kind: row.type,
        textInEditor: body,
        ...(body && { editorParts: [body], fullTextSelected: true }),
      },
      selectedText: body,
      props: {
        x: String(pos * 20),
        width: 'Fit',
        ...(row.type === 'text' ? { fontSize: '18' } : { gap: '8' }),
      },
    }
  }
  const start = state()
  const args = { fileId: 'f', root: layers[1], through: layers[5], expandInstances: true }
  const refs = nodeReferences()
  const run = (fault = () => {}) => {
    const it = inspectRows(start, inspectionRange(start, args, refs, []), args, refs)
    let r = it.next()
    while (!r.done) {
      const { op, index } = r.value
      if (op === 'select_layer') pos = layers.findIndex((l) => l.index === index)
      if (op === 'select_parent') pos = parent[pos]
      if (op === 'cancel_field') layers[pos] = { ...layers[pos], index: ++serial }
      const p = state(op)
      fault(p, op, pos)
      r = it.next(p)
    }
    return r.value.report
  }
  return { run, start, args, refs, layers, parent }
}
test('bottom-up inspection checks real parent edges, same labels and anchors, and reads bodies independently', () => {
  const r = scene().run()
  assert.deepEqual(
    [r.checked, r.parents, r.steps, r.verifiedRange, r.complete],
    [5, 4, 27, true, false],
  )
  const { nodes, jsx, relations, styles } = r.snapshot
  const ids = nodes.map((n) => n.id)
  assert.equal(new Set(ids).size, 5)
  assert.equal(r.rootNodeId, ids[0])
  assert.deepEqual(nodes[0].childIds, [ids[1], ids[2], ids[4]])
  assert.deepEqual(nodes[2].childIds, [ids[3]])
  assert.equal(relations[2].parentId, ids[2])
  assert.deepEqual(
    nodes.filter((n) => n.name === 'same').map((n) => n.textContent),
    ['1', '2', '3'],
  )
  assert.equal(styles[ids[1]].fontSize, '18px')
  assert.match(jsx, /\{"2"\}<\/span><\/div><span/)
})
test('explicit, observed and single-layer ranges require a visible and consistent scope', () => {
  const { start: p, args, refs, layers } = scene()
  const range = (a, branches = []) => inspectionRange(p, a, refs, branches)
  const viaId = { fileId: 'f', nodeId: nodeId(p, 1, 'shared') }
  assert.equal(range(viaId).last, 1)
  const branches = [{ parent: layers[1], visibleDescendants: layers.slice(2, 6) }]
  assert.equal(range(viaId, branches).last, 5)
  assert.throws(() => range({ ...args, through: layers[6] }, branches), /outside/)
  assert.throws(() => range({ ...args, fileId: 'x' }), /file/)
  assert.throws(() => range({ ...args, ...viaId }), /either/)
  assert.throws(() => range({ ...args, root: layers[2] }), /contiguous/)
  assert.throws(() => range({ ...args, through: layers[0] }), /contiguous/)
  assert.throws(() => range({ ...args, root: { ...args.root, index: 321 } }), /again/)
})
test('no snapshot when a parent escapes, an anchor is forged, or state changes mid-read', () => {
  const s = scene()
  s.parent[5] = 0
  assert.throws(() => s.run(), /outside/)
  const forged = scene()
  delete forged.args.root
  forged.args.nodeId = nodeId(forged.start, 1, 'wrong')
  assert.throws(() => forged.run(), /address/)
  assert.throws(() => scene().run((p) => (p.page = 'other')), /context/)
  assert.throws(
    () =>
      scene().run((p, op) => {
        if (op === 'begin_text') p.selectedText = 'wrong'
      }),
    /entire text/,
  )
  assert.throws(
    () =>
      scene().run((p, op) => {
        if (op === 'cancel_field') p.text = ['changed']
      }),
    /canvas/,
  )
  assert.throws(() => scene().run((p) => p.layers.pop()), /list/)
  let visits = 0
  assert.throws(
    () =>
      scene().run((p, op, pos) => {
        if (pos === 1 && op === 'select_parent') visits++
        if (pos === 1 && visits > 1) p.props.width = '48'
      }),
    /disagreed/,
  )
})
test('longer snapshot visibility cannot renew editing or search authority', () => {
  const p = scene().start
  let now = Date.now()
  const search = searchObservations(() => now)
  const id = nodeId(p, 0, 'shared')
  search.rememberChecked(p, 0, {
    ...inspectedRow(p, 0, now - 68000),
    id,
    inspectionFinishedAt: now,
  })
  const read = () => search.samples(p, { readInsert: true })
  assert.equal(search.samples(p).length, 0)
  const r = batchResult('get_node_info', p, { nodeIds: [id] }, read(), [])
  assert.equal(r.inspectionSnapshots[0].observedAt, now - 68000)
  now += 45001
  assert.equal(read().length, 0)
  assert.equal(search.samples(p, { forExport: true }).length, 1)
  now += 7000
  assert.equal(search.samples(p, { forExport: true }).length, 0)
})

async function fixture(t, flex = false) {
  let reads = 0
  const window = { app: 'C:\\Paper.exe' },
    actions = [],
    indices = [13, 15]
  let pos = 0,
    rename = false,
    editing = false,
    serial = 40,
    body = '7'
  const sky = {
    get_window_state: async () => ({
      window: (reads++, window),
      accessibility: {
        selected_text: editing ? body : undefined,
        tree: [
          '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/' +
            (flex && pos ? 'label' : 'shared') +
            ' ID: RootWebArea',
          '2 group (组) ID: root',
          '3 text (文本) ' + body,
          ...(editing ? ['4 group (组)', '5 text (文本) ' + body] : []),
          '7 button (按钮) File',
          '8 text (文本) Pages',
          '9 button (按钮)',
          '10 group (组)',
          '11 text (文本) Test',
          '12 group (组)',
          ...['Box', 'Label'].flatMap((s, i) => [
            ...(i ? ['14 text (文本) Aa'] : []),
            indices[i] +
              (rename && pos === i
                ? ' text field (编辑) (settable, string) Value: ' + s + ' ID: name'
                : ' text (文本) ' + s),
          ]),
          '18 button (按钮) What’s new ID: test',
          '19 combo box (组合框) (settable, string) Width Value: Fit ID: w',
          ...(flex && !pos
            ? [
                '31 text (文本) Flex',
                '32 button (按钮) Remove flex ID: remove',
                '33 combo box (组合框) (settable, string) Value: 8 ID: gap',
                '34 combo box (组合框) (settable, string) Value: 0 ID: px',
                '35 combo box (组合框) (settable, string) Value: 0 ID: py',
                '36 text (文本) Radius',
              ]
            : []),
          ...(pos
            ? [
                '20 button (按钮) Font style ID: f',
                ...['20', '28', '0%'].map(
                  (v, i) =>
                    21 + i + ' combo box (组合框) (settable, string) Value: ' + v + ' ID: f' + i,
                ),
                '25 text (文本) Underline',
                '26 button (按钮)',
                '27 image (图形)',
                '28 text (文本) Stroke',
              ]
            : []),
        ].join('\n'),
      },
    }),
    click: async ({ element_index }) => {
      pos = indices.indexOf(element_index)
      assert.equal(pos, 1)
      actions.push('click')
    },
    press_key: async ({ key }) => {
      actions.push(key)
      if (key === 'Control_L+r') rename = true
      else if (key === 'Return') {
        assert.equal(pos, 1)
        editing = true
      } else if (key === 'Escape') {
        if (rename) indices[pos] = ++serial
        else if (!editing) pos = 0
        rename = editing = false
      } else assert.fail(key)
    },
  }
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  const start = async () => {
    const p = await d.call('get_selection')
    return d.call('inspect_subtree', { fileId: 'f', root: p.layers[0], through: p.layers[1] })
  }
  const next = (r) => {
    const { file, page, revision } = r.after ?? r
    return d.call('continue_inspection', {
      file,
      page,
      revision,
      operation: r.next.op,
      inspectionId: r.inspectionId,
    })
  }
  return { start, next, d, actions, change: () => (body = '8'), reads: () => reads }
}
test('stdio previews HTML and JSX replacements, desktop repeats original inspection before inserting and rejects stale content', async (t) => {
  const { start, next, d, actions, change } = await fixture(t, true)
  let s = await start()
  for (let i = 0; s.next && i < 9; i++) s = await next(s)
  assert.equal(s.verifiedRange, true, s.reason)
  const packet = d.inspectionPacket(s.inspectionId)
  const client = await openLocal({ PAPER_LOCAL_DB: ':memory:' })
  t.after(() => client.close())
  const imported = await importInspection(client, packet)
  const [parent, child] = packet.rows
  const nativePreview = await imported.prepare('write_jsx', {
    targetNodeId: parent.id,
    mode: 'insert-children',
    jsx: '<span>新建</span>',
  })
  assert.equal(nativePreview.plan.requiresWindowsText, true)
  assert.equal(nativePreview.plan.temporaryText, '0')
  await assert.rejects(d.call('write_jsx', nativePreview.desktopCall.arguments), /ASCII/)
  const html = { targetNodeId: child.id, mode: 'replace', html: '<span>1</span><span>2</span>' }
  const prepared = await imported.prepare('write_html', html)
  assert.equal(prepared.requiresConfirmation, true)
  assert.equal(prepared.plan.rootCount, 2)
  assert.equal(prepared.plan.parentNodeId, parent.id)
  assert.equal(prepared.applied, false)
  assert.equal(prepared.desktopCall.arguments.confirmDelete, undefined)
  await assert.rejects(
    imported.prepare('write_html', { ...html, targetNodeId: parent.id }),
    /Inspect/,
  )
  await assert.rejects(imported.prepare('write_html', { ...html, confirmDelete: true }))
  await assert.rejects(imported.prepare('write_html', { ...html, html: '<script>7</script>' }))
  const append = await imported.prepare('write_jsx', {
    targetNodeId: parent.id,
    mode: 'insert-children',
    jsx: '<span>1</span>',
  })
  assert.equal(append.plan.requiresConfirmation, false)
  const alternate = await imported.prepare('write_jsx', {
    targetNodeId: child.id,
    mode: 'replace',
    jsx: '<div><span>9</span></div>',
  })
  assert.equal(alternate.plan.plannedNodes, 2)
  assert.equal(actions.length, 8)
  async function check(call) {
    const before = actions.length
    let r = await d.call(call.desktopCall.name, call.desktopCall.arguments)
    assert.deepEqual(r.plan, call.plan)
    assert.equal(actions.length, before)
    const insertId = r.insertId
    for (let i = 0; i < 8; i++) {
      assert.match(r.next.op, /^recheck_/)
      const { file, page, revision } = r.after ?? r
      const args = { file, page, revision, insertId, operation: r.next.op }
      if (!i)
        await assert.rejects(
          d.call('continue_insert', {
            ...args,
            confirmDelete: { nodeId: child.id, name: 'Label', includingDescendants: true },
          }),
          /only at/,
        )
      r = await d.call('continue_insert', args)
    }
    assert.equal(actions.length, before + 8)
    return r
  }
  const plan = await check(prepared)
  assert.equal(plan.stopped, undefined, plan.reason)
  assert.equal(plan.next.op, 'choose_tool')
  await d.call('cancel_insert', { insertId: plan.insertId })
  change()
  const stale = await check(alternate)
  assert.equal(stale.stopped, true)
  assert.match(stale.reason, /content.*changed/)
  assert.ok(!actions.includes('Delete'))
})
test('desktop MCP explicitly advances once per review and reuses final inspection for native reads', async (t) => {
  const { start, next, d, actions, change, reads } = await fixture(t)
  const r = await start()
  assert.equal(actions.length, 0)
  let s = await next(await next(r))
  s = await d.call('refresh_inspection', { inspectionId: s.inspectionId })
  for (let n = 0; s.next && n < 8; n++) s = await next(s)
  assert.equal(s.finished, true, s.reason)
  assert.deepEqual(actions, [
    'click',
    'Control_L+r',
    'Escape',
    'Return',
    'Escape',
    'Escape',
    'Control_L+r',
    'Escape',
  ])
  const nodeIds = s.snapshot.nodes.map((n) => n.id)
  const children = await d.call('get_children', { fileId: 'f', nodeIds: [s.rootNodeId] })
  assert.equal(children.parents[0].children[0].textContent, '7')
  assert.equal(children.parents[0].children[0].id, nodeIds[1])
  assert.equal(s.after.nodeReference.nodeId, nodeIds[0])
  const historical = { inspectionId: s.inspectionId, fileId: 'f' }
  const calls = reads()
  change()
  const query = (name, args) => d.call(name, { ...historical, ...args })
  for (const name of ['get_node_info', 'get_children', 'get_computed_styles', 'get_tree_summary']) {
    const result = await query(name, { nodeIds })
    assert.equal(result.historical, true)
    assert.equal(result.revision, undefined)
    assert.equal(result.maxAgeMs, undefined)
    if (name === 'get_node_info') assert.equal(result.nodes[1].textContent, '7')
  }
  assert.equal(
    (
      await query('find_nodes', {
        nodeId: nodeIds[0],
        textValue: '7',
        filters: [{ styleName: 'fontSize', styleValue: '20px' }],
      })
    ).nodes[0].id,
    nodeIds[1],
  )
  assert.equal((await query('find_nodes', { nodeId: nodeIds[1], name: 'Box' })).total, 0)
  assert.equal((await query('get_jsx', { nodeId: nodeIds[0] })).jsx, s.snapshot.jsx)
  assert.match((await query('export_jsx', { nodeId: nodeIds[0] })).code, /export default/)
  await assert.rejects(() => query('get_node_info', { fileId: 'wrong', nodeIds }), /matching/)
  await assert.rejects(() => query('get_children', { name: 'Box', index: 13 }), /explicit/)
  await assert.rejects(() => query('find_nodes', { pageId: 'other' }), /matching/)
  assert.ok((await d.call('cancel_inspection', { inspectionId: s.inspectionId })).forgotten)
  await assert.rejects(() => query('get_jsx', { nodeId: nodeIds[0] }), /matching/)
  assert.equal(reads(), calls)
  await assert.rejects(() => next(r), /revision/)
  assert.equal(actions.length, 8)
})
test('snapshot cache evicts the oldest completed inspection', () => {
  const history = inspectionHistory()
  const result = { samples: [], links: [], report: { snapshot: { nodes: [] } } }
  for (let n = 0; n < 5; n++) history.save(String(n), { file: 'f', page: 'p' }, result)
  const query = (inspectionId) => history.query('find_nodes', { inspectionId, fileId: 'f' })
  assert.throws(() => query('0'), /matching/)
  assert.equal(query('1').total, 0)
})
test('desktop inspection crosses standard stdio, prepares edits and never grants write access', async (t) => {
  const { start, next, d, actions, change } = await fixture(t)
  let s = await start()
  for (let i = 0; s.next && i < 8; i++) s = await next(s)
  const packet = d.inspectionPacket(s.inspectionId)
  assert.equal(packet.rows[1].text, '7')
  assert.ok(!JSON.stringify(packet).includes('"index"'))
  const client = await openLocal({ PAPER_LOCAL_DB: ':memory:' })
  t.after(() => client.close())
  const call = (name, args = {}) => invoke(client, name, args)
  const { fileId, inspectionId } = packet
  const ref = { fileId, inspectionId },
    nodeIds = packet.rows.map((r) => r.id),
    nodeId = nodeIds[0]
  const imported = await importInspection(client, packet)
  const info = imported.info
  assert.equal(info.rootNodeId, nodeId)
  assert.equal((await call('get_basic_info', ref)).nodeCount, 2)
  for (const name of [
    'get_node_info',
    'get_computed_styles',
    'get_children',
    'get_tree_summary',
    'find_nodes',
    'get_jsx',
    'export_jsx',
  ]) {
    const args = {
      ...ref,
      ...(name === 'find_nodes'
        ? { textValue: '7' }
        : name.endsWith('jsx')
          ? { nodeId, styles: 'tailwind' }
          : { nodeIds }),
    }
    const local = await imported.read(name, args)
    const original = await d.call(name, args)
    const portable = (result) =>
      JSON.parse(
        JSON.stringify(result, (key, v) =>
          ['source', 'scope', 'index'].includes(key) ? undefined : v,
        ),
      )
    assert.match(local.source, /Imported/)
    assert.deepEqual(portable(local), portable(original))
  }
  for (const mismatch of [{ fileId: 'other' }, { pageId: 'other' }, { inspectionId: randomUUID() }])
    await assert.rejects(call('get_basic_info', { ...ref, ...mismatch }), /matching/)
  const broken = structuredClone(packet)
  broken.rows[1].parentId = nodeIds[1]
  await assert.rejects(call('desktop_import', { packet: broken }), /parent/)
  for (const [name, items] of [
    ['duplicate_nodes', [{ id: nodeIds[1], parentId: nodeId }]],
    ['rename_nodes', [{ nodeId: nodeIds[1], name: 'Title' }]],
    ['move_nodes', [{ nodeId: nodeIds[1], parentId: nodeId, index: 0 }]],
    ['delete_nodes', [nodeId]],
  ]) {
    const preview = await imported.prepare(name, items)
    assert.equal(preview.applied, false)
    assert.equal(preview.desktopCall.arguments.inspectionId, inspectionId)
    if (name === 'delete_nodes') {
      assert.equal(preview.requiresConfirmation, true)
      assert.deepEqual(preview.plan[0].observedDescendants, ['Label'])
      assert.equal(preview.desktopCall.arguments.confirmDelete, undefined)
    }
    const job = await d.call(name, preview.desktopCall.arguments)
    assert.deepEqual(job.plan, preview.plan)
    assert.equal(job.next.op, 'select_node')
    assert.equal((await d.call('cancel_layers', { layerJobId: job.layerJobId })).completed, 0)
  }
  await assert.rejects(imported.prepare('delete_nodes', nodeIds), /only the parent/)
  await assert.rejects(
    imported.prepare('move_nodes', [{ nodeId, after: nodeIds[1] }]),
    /parent links/,
  )
  await assert.rejects(call('delete_nodes', { ...ref, nodeIds: [nodeId] }), /read-only/)
  await assert.rejects(
    call('delete_nodes', { ...ref, nodeIds: [nodeId], prepareOnly: true, confirmDelete: true }),
  )
  assert.equal(actions.length, 8)
  const edit = { ...ref, updates: [{ nodeIds: [nodeIds[1]], styles: { fontSize: '22px' } }] }
  await assert.rejects(call('update_styles', edit), /read-only/)
  await assert.rejects(
    call('update_styles', { fileId: 'local', updates: edit.updates, prepareOnly: true }),
  )
  const styles = await imported.prepare('update_styles', edit.updates)
  assert.equal(styles.applied, false)
  assert.equal(styles.plan[0].fields[0].expected, '20')
  const staged = await d.call(styles.desktopCall.name, styles.desktopCall.arguments)
  assert.equal(staged.next.op, 'select_node')
  assert.deepEqual(staged.plan, styles.plan)
  const unicode = await call('set_text_content', {
    ...ref,
    prepareOnly: true,
    updates: [{ nodeId: nodeIds[1], html: '海上日出 🌅' }],
  })
  assert.equal(unicode.applied, false)
  assert.equal(unicode.plan[0].requiresWindowsText, true)
  assert.match(unicode.next, /Windows text adapter/)
  await assert.rejects(d.call('set_text_content', unicode.desktopCall.arguments), /Unicode/)
  const body = await call('set_text_content', {
    ...ref,
    prepareOnly: true,
    updates: [{ nodeId: nodeIds[1], html: '9' }],
  })
  assert.equal(body.plan[0].before, '7')
  assert.equal(body.applied, false)
  const plan = await d.call(body.desktopCall.name, body.desktopCall.arguments)
  assert.equal(plan.next.op, 'select_node')
  assert.equal(actions.length, 8)
  const replacement = {
    ...structuredClone(packet),
    inspectionId: randomUUID(),
    fileId: '0'.repeat(26),
  }
  Object.assign(replacement.rows[0].props, {
    fill: 'AABBCC',
    fillOpacity: '87%',
    mixBlendMode: 'multiply',
    opacity: '75%',
  })
  await call('desktop_import', { packet: replacement })
  const scope = { fileId: replacement.fileId, inspectionId: replacement.inspectionId }
  const observed = (await call('get_computed_styles', { ...scope, nodeIds })).styles[nodeId]
  assert.equal(observed.backgroundColor, 'rgba(170, 187, 204, 0.87)')
  assert.equal(observed.mixBlendMode, 'multiply')
  assert.equal(observed.opacity, 0.75)
  const match = await call('find_nodes', {
    ...scope,
    filters: [
      { styleName: 'background-color', styleValue: '#abcd' },
      { styleName: 'mixBlendMode', styleValue: 'multiply' },
    ],
  })
  assert.deepEqual(
    match.nodes.map((n) => n.id),
    [nodeId],
  )
  const reset = await call('update_styles', {
    ...scope,
    prepareOnly: true,
    updates: [{ nodeIds: [nodeId], styles: { backgroundColor: '#abc', mixBlendMode: 'normal' } }],
  })
  assert.equal(reset.applied, false)
  assert.equal(reset.plan[0].fields.find((f) => f.property === 'fillOpacity').desired, '100')
  await assert.rejects(imported.read('get_basic_info'), /matching/)
  await assert.rejects(imported.forget(), /matching/)
  await assert.rejects(call('get_basic_info', ref), /matching/)
  assert.equal((await call('get_basic_info', { fileId: replacement.fileId })).nodeCount, 2)
  await assert.rejects(call('create_artboard', { fileId: replacement.fileId }), /read-only/)
  await assert.rejects(call('desktop_forget', { inspectionId }), /matching/)
  await call('desktop_forget', { inspectionId: replacement.inspectionId })
  assert.equal((await call('connection_status')).desktopSnapshot, null)
  change()
  let step = await d.call(body.desktopCall.name, body.desktopCall.arguments)
  for (let i = 0; step.next && i < 4; i++) {
    const { file, page, revision } = step.after ?? step
    step = await d.call('continue_text_content', {
      file,
      page,
      revision,
      textId: step.textId,
      operation: step.next.op,
    })
  }
  assert.equal(step.stopped, true)
  assert.match(step.reason, /changed/)
  assert.deepEqual(actions.slice(8), ['click', 'Control_L+r', 'Escape', 'Return'])
  const { file, page, revision } = step.after
  await d.call('end_text', { file, page, revision })
  await d.call('cancel_inspection', { inspectionId })
  await assert.rejects(d.call(styles.desktopCall.name, styles.desktopCall.arguments), /matching/)
  assert.throws(() => d.inspectionPacket(inspectionId), /completed/)
})
test('cancel and state drift invalidate inspection without desktop inputs', async (t) => {
  const { start, next, d, actions, change } = await fixture(t)
  const r = await start()
  await d.call('cancel_inspection', { inspectionId: r.inspectionId })
  await assert.rejects(() => next(r), /revision/)
  const s = await start()
  change()
  assert.ok((await d.call('refresh_inspection', { inspectionId: s.inspectionId })).stopped)
  await assert.rejects(() => next(s), /revision/)
  assert.equal(actions.length, 0)
})
