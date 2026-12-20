import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'
import { nodeId } from '../src/design/node-id.mjs'
import { windowsText } from '../src/windows/windows-text.mjs'

// All UI responses and inputs are in memory. Never attach to a desktop.
function fakeWindow(fileId = 'f', wrong = false) {
  const window = { app: 'C:\\Fixture\\Paper.exe', id: 17 }
  const parent = { name: 'Box', anchor: 'frame', index: 13 }
  const original = { name: 'Value', anchor: 'original', text: '7', index: 15 }
  const rows = [parent, original],
    events = []
  let active = parent,
    mode = 'idle',
    serial = 100,
    selection
  function tree() {
    const lines = [
      '1 document (文档) Fixture · Paper Value: https://app.paper.design/file/' +
        fileId +
        '/p/' +
        active.anchor +
        ' ID: RootWebArea',
      '2 group (组) ID: root',
      ...rows.slice(1).map((r, i) => 3 + i + ' text (文本) ' + r.text),
      ...(mode === 'text' ? ['5 group (组)', '6 text (文本) ' + active.text] : []),
      '7 button (按钮) Text ID: text',
      '8 text (文本) Pages',
      '9 button (按钮)',
      '10 group (组)',
      '11 text (文本) Test',
      '12 group (组)',
      ...rows.flatMap((r, i) => [
        ...(i ? [50 + i + ' text (文本) Aa'] : []),
        r.index +
          (mode === 'rename' && active === r
            ? ' text field (编辑) (settable, string) Value: ' + r.name + ' ID: name'
            : ' text (文本) ' + r.name),
      ]),
      '18 button (按钮) What’s new ID: test',
      '19 combo box (组合框) (settable, string) Width Value: Fit ID: width',
      ...(active === parent
        ? [
            '31 text (文本) Flex',
            '32 button (按钮) Remove flex ID: remove',
            '33 combo box (组合框) (settable, string) Value: 8 ID: gap',
            '34 combo box (组合框) (settable, string) Value: 0 ID: px',
            '35 combo box (组合框) (settable, string) Value: 0 ID: py',
            '36 text (文本) Radius',
          ]
        : [
            '20 button (按钮) Font style ID: font',
            ...['20', '28', '0%'].map(
              (value, i) =>
                21 +
                i +
                ' combo box (组合框) (settable, string) Value: ' +
                value +
                ' ID: field' +
                i,
            ),
            '25 text (文本) Underline',
            '26 button (按钮)',
            '27 image (图形)',
            '28 text (文本) Stroke',
          ]),
    ]
    return lines.join('\n')
  }
  const sky = {
    async get_window_state({ include_screenshot }) {
      return {
        window,
        accessibility: { tree: tree(), selected_text: selection, focused_element: 'canvas' },
        screenshots: include_screenshot ? [{ id: 'test-canvas' }] : [],
      }
    },
    async click({ element_index, screenshotId, x, y }) {
      events.push(element_index ?? 'create')
      if (element_index === 7) {
        assert.equal(active, parent)
        mode = 'place'
      } else if (screenshotId) {
        assert.equal(mode, 'place')
        assert.deepEqual([x, y], [10, 10])
        active = { name: 'Text', index: ++serial, text: '', anchor: 'new' }
        rows.push(active)
        mode = 'text'
      } else {
        active = rows.find((r) => r.index === element_index)
        assert.ok(active)
      }
    },
    async press_key({ key }) {
      events.push(key)
      selection = undefined
      if (key === 'Control_L+r') mode = 'rename'
      else if (key === 'Escape') {
        if (mode === 'rename') active.index = ++serial
        else if (mode !== 'text') active = parent
        mode = 'idle'
      } else if (key === 'Return') {
        assert.notEqual(active, parent)
        mode = 'text'
        selection = active.text
      } else if (key === 'Control_L+a') {
        assert.equal(mode, 'text')
        selection = active.text
      } else if (key === '8' || key === '0') {
        assert.equal(mode, 'text')
        assert.equal(active.anchor, 'new')
        active.name = active.text = key
      } else if (key === 'Delete') {
        assert.equal(mode, 'idle')
        assert.equal(active, original)
        assert.equal(rows.at(-1).text, '8')
        rows.splice(1, 1)
        active = parent
      } else assert.fail('Unexpected key ' + key)
    },
  }
  const native = windowsText(async (request) => {
    assert.equal(mode, 'text')
    assert.equal(selection, '0')
    assert.equal(active.anchor, 'new')
    const s = {
      window: 17,
      process: 42,
      document: 'doc',
      editor: 'editor',
      fileId,
      pageId: 'p',
      anchor: wrong ? 'original' : active.anchor,
      text: selection,
      fullSelection: true,
    }
    if (request.op === 'inspect') return { status: 'selected', selection: s }
    assert.deepEqual(request.expected, s)
    events.push('unicode')
    active.text = active.name = request.text
    selection = undefined
    return {
      status: 'matched',
      inputSent: true,
      editorMatches: true,
      selection: { ...s, text: request.text, fullSelection: false },
    }
  })
  return { window, sky, rows, events, native }
}

for (const wrong of [false, true])
  test(
    'desktop write_html into frame with opt-in native text, anchor mismatch=' + wrong,
    async (t) => {
      const fileId = '0'.repeat(26)
      const { sky, window, rows, events, native } = fakeWindow(fileId, wrong)
      const d = await openDesktop(sky, window, { windowsText: native })
      t.after(() => d.close())
      const p = await d.call('get_selection')
      let r = await d.call('write_html', {
        fileId,
        mode: 'insert-children',
        targetNodeId: nodeId(p, 0, 'frame'),
        html: '<span>海边 🌊 &amp; 风</span>',
      })
      assert.equal(r.requiresWindowsText, true)
      assert.equal(r.temporaryText, '0')
      for (let i = 0; r.next && i < 40; i++) {
        const { file, page, revision } = r.after ?? r
        const operation = r.next.op
        r = await d.call('continue_insert', {
          file,
          page,
          revision,
          operation,
          insertId: r.insertId,
          ...(operation === 'create_text' && { x: 10, y: 10 }),
        })
        if (!wrong) assert.ok(!r.stopped, r.reason)
      }
      assert.equal(rows[1].text, '7')
      assert.equal(events.filter((e) => e === 'unicode').length, wrong ? 0 : 1)
      if (wrong) {
        assert.equal(r.stopped, true)
        assert.equal(r.lastOperation, 'insert_unicode')
        assert.equal(r.after.node.textInEditor, '0')
        assert.match(r.warning, /Do not replay/)
      } else {
        assert.equal(r.verifiedStructure, true)
        const info = await d.call('get_node_info', { fileId, nodeIds: [r.rootNodeId] })
        assert.equal(info.nodes[0].textContent, '海边 🌊 & 风')
      }
    },
  )

test('standalone JSX preflight announces the temporary character and returns reopened Unicode JSX', async (t) => {
  const { sky, window, native, events } = fakeWindow('0'.repeat(26))
  const d = await openDesktop(sky, window, { windowsText: native })
  t.after(() => d.close())
  const jsx = '<span>第二页 🌅</span>'
  const plan = await d.call('plan_insert', { format: 'jsx', source: jsx })
  assert.equal(plan.temporaryText, '0')
  assert.deepEqual(events, [])
  const { file, page, revision } = await d.call('get_selection')
  let r = await d.call('write_jsx', { file, page, revision, mode: 'insert', jsx })
  for (let i = 0; r.next && i < 20; i++) {
    const operation = r.next.op
    r = await d.call('continue_insert', {
      file,
      page,
      revision: r.after.revision,
      operation,
      insertId: r.insertId,
      ...(operation === 'create_text' && { x: 10, y: 10 }),
    })
    assert.ok(!r.stopped, r.reason)
  }
  assert.ok(r.finished && r.verifiedLines)
  assert.match(r.snapshot.jsx, /第二页 🌅/)
  assert.equal(events.filter((e) => e === 'unicode').length, 1)
})
test('standard desktop MCP replaces a simulated child, protects final confirmation and rechecks the new reference', async (t) => {
  const { sky, window, rows, events } = fakeWindow()
  const client = await openDesktop(sky, window)
  t.after(() => client.close())
  const call = (name, args) => client.call(name, args)
  const guard = (r) => {
    const { revision, page, file } = r.after ?? r
    return { revision, page, file }
  }
  const p = await call('get_selection')
  let scan = await call('inspect_subtree', { fileId: 'f', root: p.layers[0], through: p.layers[1] })
  for (let i = 0; i < 10 && scan.next; i++)
    scan = await call('continue_inspection', {
      ...guard(scan),
      operation: scan.next.op,
      inspectionId: scan.inspectionId,
    })
  assert.equal(scan.verifiedRange, true, scan.reason)
  const targetNodeId = scan.snapshot.nodes[1].id
  let r = await call('write_html', {
    fileId: 'f',
    mode: 'replace',
    targetNodeId,
    html: '<span>8</span>',
  })
  const insertId = r.insertId
  let confirmed = false
  for (let i = 0; i < 70 && r.next; i++) {
    const operation = r.next.op
    const step = { ...guard(r), insertId, operation }
    if (operation === 'create_text') Object.assign(step, { x: 10, y: 10 })
    if (operation === 'delete_replaced') {
      const before = events.length
      assert.deepEqual(
        rows.map((r) => r.name),
        ['Box', 'Value', '8'],
      )
      assert.equal(r.next.originalNodeId, targetNodeId)
      assert.notEqual(r.next.nodeId, targetNodeId)
      await assert.rejects(call('continue_insert', step), /Confirm deletion/)
      await assert.rejects(
        call('continue_insert', {
          ...step,
          confirmDelete: { name: 'Value', nodeId: targetNodeId, includingDescendants: true },
        }),
        /Confirm deletion/,
      )
      assert.equal(events.length, before)
      step.confirmDelete = { name: r.next.name, nodeId: r.next.nodeId, includingDescendants: true }
      confirmed = true
    }
    r = await call('continue_insert', step)
    assert.equal(r.stopped, undefined, operation + ' ' + r.reason)
  }
  assert.equal(confirmed, true)
  assert.equal(r.finished, true)
  assert.equal(r.verifiedStructure, true)
  assert.deepEqual(r.removedVisibleIds, [targetNodeId])
  assert.equal(events.filter((x) => x === 'Delete').length, 1)
  assert.equal(rows.length, 2)
  const read = await call('get_children', { fileId: 'f', nodeIds: [r.parentNodeId] })
  assert.deepEqual(
    read.parents[0].children.map((n) => [n.id, n.textContent]),
    [[r.rootNodeId, '8']],
  )
  assert.deepEqual((await call('finish_working_on_nodes', { fileId: 'f' })).released, [
    r.rootNodeId,
  ])
})
