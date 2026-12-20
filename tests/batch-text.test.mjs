import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { parseTextStyle } from '../src/desktop/batch-text.mjs'
import { parseBody } from '../src/design/text-update.mjs'
import { nodeId } from '../src/design/node-id.mjs'
import { windowsText } from '../src/windows/windows-text.mjs'

async function fixture(t, unicode = false) {
  const window = { app: 'C:\\Paper.exe', id: 7 }
  const fileId = unicode ? '0'.repeat(26) : 'f'
  const text = ['7', '7'],
    fonts = [
      [20, 28, '0%'],
      [20, 28, '0%'],
    ],
    actions = [],
    indexes = [15, 17],
    fault = {}
  let selected = 0,
    staged,
    rename = false,
    editing = false,
    selection,
    anchor = 'a',
    serial = 50
  function tree() {
    return [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/' +
        fileId +
        '/p/' +
        anchor +
        ' ID: RootWebArea',
      '2 group (组) ID: root',
      ...text.map((s, i) => 3 + i + ' text (文本) ' + s),
      ...(editing ? ['5 group (组)', '6 text (文本) ' + text[selected]] : []),
      '7 button (按钮) File',
      '8 text (文本) Pages',
      '9 button (按钮)',
      '10 group (组)',
      '11 text (文本) Test',
      '12 group (组)',
      ...text.flatMap((s, i) => [
        14 + 2 * i + ' text (文本) Aa',
        indexes[i] +
          (rename && selected === i
            ? ' text field (编辑) (settable, string) Value: ' + s + ' ID: name'
            : ' text (文本) ' + s),
      ]),
      '18 button (按钮) What’s new ID: test',
      '19 combo box (组合框) (settable, string) Width Value: Fit ID: w',
      '20 button (按钮) Font style ID: f',
      ...fonts[selected].map(
        (v, i) => 21 + i + ' combo box (组合框) (settable, string) Value: ' + v + ' ID: f' + i,
      ),
      '25 text (文本) Underline',
      '26 button (按钮)',
      '27 image (图形)',
      '28 text (文本) Stroke',
      '29 text (文本) Y',
      '30 text field (编辑) (settable, string) Value: ' + (text[1] === '99' ? 54 : 76),
    ].join('\n')
  }
  const sky = {
    get_window_state: async () => ({
      window,
      accessibility: { tree: tree(), selected_text: selection },
    }),
    click: async ({ element_index }) => {
      selected = indexes.indexOf(element_index)
      assert.notEqual(selected, -1)
      actions.push('click' + selected)
    },
    set_value: async ({ element_index, value }) => {
      assert.ok(!editing && !rename && element_index >= 21 && element_index <= 23)
      actions.push('stage' + element_index)
      staged = element_index - 21
      fonts[selected][staged] = fault.style ? '13' : value + (element_index === 23 ? '%' : '')
    },
    press_key: async ({ key }) => {
      actions.push(key)
      anchor = fault.address && selected === 1 ? 'wrong' : ['a', 'b'][selected]
      if (key === 'Control_L+r') rename = true
      else if (key === 'Escape') {
        if (rename) indexes[selected] = ++serial
        rename = editing = false
        selection = undefined
      } else if (key === 'Return' && staged != null) {
        staged = undefined
      } else if (key === 'Return' && !editing) {
        editing = true
        selection = text[selected]
      } else if (key === 'Control_L+a') selection = text[selected]
      else {
        assert.ok(editing)
        assert.equal(selection, text[selected])
        assert.match(key, /^[0-9+]+$/)
        text[selected] = key.replaceAll('+', '')
        if (fault.sibling) text[1] = 'other'
        selection = undefined
      }
    },
  }
  const native = unicode
    ? windowsText(async (request) => {
        assert.equal(editing, true)
        assert.equal(selection, text[selected])
        const s = {
          window: 7,
          process: 23,
          document: 'doc',
          editor: 'e' + selected,
          fileId,
          pageId: 'p',
          anchor,
          text: selection,
          fullSelection: true,
          ...fault.native,
        }
        if (request.op === 'inspect') return { status: 'selected', selection: s }
        assert.deepEqual(request.expected, s)
        actions.push('unicode' + selected)
        selection = undefined
        text[selected] = fault.changed ? 'wrong' : request.text
        return {
          status: 'matched',
          editorMatches: true,
          inputSent: true,
          selection: { ...s, text: request.text, fullSelection: false },
        }
      })
    : undefined
  const d = await openDesktop(sky, window, { windowsText: native })
  t.after(() => d.close())
  const p = await d.call('get_selection')
  const updates = text.map((_, i) => ({
    nodeId: nodeId(p, i, ['a', 'b'][i]),
    html: i ? '99' : '88',
  }))
  const start = async (u = updates) => d.call('set_text_content', { fileId, updates: u })
  const next = async (r, op = r.next.op) => {
    const { file, page, revision } = r.after ?? r
    return d.call('continue_text_content', {
      file,
      page,
      revision,
      operation: op,
      textId: r.textId,
    })
  }
  return { d, start, next, actions, text, fault, updates, p }
}
test('opt-in Unicode batch replaces identical labels once each, verifies bodies after reopening and remaps IDs', async (t) => {
  const { start, next, updates, actions, text } = await fixture(t, true)
  const wanted = ['海上日出 🌅 & <云>', '你好，Paper']
  let r = await start(
    updates.map((v, i) => ({ ...v, html: i ? wanted[1] : '海上日出 🌅 &amp; &lt;云&gt;' })),
  )
  for (let i = 0; r.next && i < 60; i++) {
    r = await next(r)
    assert.ok(!r.stopped, r.reason)
  }
  assert.ok(r.verified)
  assert.deepEqual(text, wanted)
  assert.deepEqual(
    r.snapshot.nodes.map((n) => n.textContent),
    wanted,
  )
  assert.deepEqual(
    actions.filter((v) => v.startsWith('unicode')),
    ['unicode0', 'unicode1'],
  )
  assert.equal(Object.keys(r.updatedIdMap).length, 2)
})
test('Unicode edits stop on wrong native window, anchor or original text and never retry failed readback', async (t) => {
  for (const mismatch of [{ window: 9 }, { anchor: 'x' }, { text: 'other' }, null]) {
    const { start, next, updates, actions, fault } = await fixture(t, true)
    fault.native = mismatch
    fault.changed = !mismatch
    let r = await start([{ ...updates[0], html: '中文' }])
    for (let i = 0; r.next && r.next.op !== 'input_unicode' && i < 15; i++) r = await next(r)
    assert.equal(r.next.op, 'input_unicode')
    if (mismatch) await assert.rejects(next(r), /reviewed layer/)
    else assert.equal((await next(r)).stopped, true)
    await assert.rejects(next(r), /current batch/)
    assert.equal(actions.filter((v) => v.startsWith('unicode')).length, mismatch ? 0 : 1)
  }
})
test('uniform inline styles validate colors, sizes, tracking and decorations before editing', () => {
  const parse = (html) => parseBody(html, (css) => parseTextStyle(css, validatedValue))
  const content = parse(
    '<span style="color:#fa0;font-size:18px;line-height:24px;letter-spacing:-0.02em;text-decoration:underline">Hi<br>there</span>',
  )
  assert.equal(content.underline, true)
  assert.deepEqual(
    content.styles.map((s) => s.desired),
    ['FFAA00', '18', '24', '-2'],
  )
  assert.equal(content.text, 'Hi\nthere')
  for (const css of [
    'color:#fff;color:#aaa',
    'width:10px',
    'font-size:1024px',
    'letter-spacing:1px',
    'color:url(x)',
    'line-height:150%',
    'font-size:1em',
    'letter-spacing:2em',
    'text-decoration:blink',
  ])
    assert.throws(() => parse('<span style="' + css + '">hello</span>'))
  assert.throws(() => parse('<span style="color:#fff"><u>Hi</u></span>'))
})
test('a uniform text update commits only changed inspector fields, then verifies text and tracking', async (t) => {
  const { start, next, updates, actions } = await fixture(t)
  let r = await start([
    {
      ...updates[0],
      html: '<span style="font-size:24px;line-height:28px;letter-spacing:0.05em">88</span>',
    },
  ])
  for (let i = 0; r.next && i < 20; i++) r = await next(r)
  assert.ok(r.verified, r.reason)
  assert.deepEqual(
    actions.filter((s) => s.startsWith('stage')),
    ['stage21', 'stage23'],
  )
  const style = r.snapshot.styles[r.nodes[0].nodeId]
  assert.equal(style.fontSize, '24px')
  assert.equal(style.letterSpacing, '0.05em')
})
test('a mismatched staged font size cannot be committed', async (t) => {
  const { start, next, updates, actions, fault } = await fixture(t)
  fault.style = true
  let r = await start([{ ...updates[0], html: '<span style="font-size:24px">7</span>' }])
  for (let i = 0; r.next && i < 20; i++) r = await next(r)
  assert.ok(r.stopped)
  assert.equal(actions.at(-1), 'stage21')
  assert.match(r.reason, /before commit/)
})
test('desktop batch edits duplicate automatic names, remaps both IDs and reopens after reflow', async (t) => {
  const { d, start, next, actions, text, updates } = await fixture(t)
  let r = await start()
  assert.equal(actions.length, 0)
  assert.equal(r.next.op, 'select_node')
  const order = []
  for (let i = 0; r.next && i < 40; i++) {
    if (r.next.op === 'reopen') order.push(r.next.originalNodeId)
    if (r.next.op === 'cancel_field') r = await d.call('refresh_text_content', { textId: r.textId })
    r = await next(r)
    assert.ok(!r.stopped, r.reason)
  }
  assert.ok(r.verified && r.finished)
  assert.deepEqual(order, updates.map((u) => u.nodeId).reverse())
  assert.deepEqual(text, ['88', '99'])
  assert.deepEqual(
    r.snapshot.nodes.map((n) => n.y),
    [54, 54],
  )
  assert.deepEqual(
    r.snapshot.nodes.map((n) => n.textContent),
    text,
  )
  assert.deepEqual(
    r.nodes.map((n) => n.changed),
    [true, true],
  )
  assert.deepEqual(
    r.applied,
    updates.map((u) => u.nodeId),
  )
  const nodeIds = updates.map((u) => r.updatedIdMap[u.nodeId])
  assert.deepEqual(
    nodeIds,
    r.nodes.map((n) => n.nodeId),
  )
  assert.ok(nodeIds.every((id, i) => id !== updates[i].nodeId))
  const info = await d.call('get_node_info', { fileId: 'f', nodeIds })
  assert.deepEqual(info.notFound, [])
  assert.deepEqual(
    info.nodes.map((n) => n.textContent),
    text,
  )
  assert.match((await d.call('get_jsx', { fileId: 'f', nodeId: nodeIds[0] })).jsx, /88/)
  assert.equal(actions.length, r.steps)
  assert.equal(r.atomic, false)
})
test('bad HTML or references anywhere stop planning, wrong operations and cancelled jobs cannot send input', async (t) => {
  const { d, start, next, actions, updates, p } = await fixture(t)
  const [a, b] = updates
  for (const bad of [
    a,
    { ...b, html: '<script>x</script>' },
    { ...b, nodeId: nodeId(p, 2, 'd') },
    { ...b, nodeId: nodeId(p, 0, 'b') },
  ])
    await assert.rejects(start([a, bad]))
  for (const extra of [
    { fileId: 'wrong' },
    { file: 'f' },
    { expected: '7' },
    { revision: p.revision, file: 'f', page: 'p' },
  ])
    await assert.rejects(d.call('set_text_content', { fileId: 'f', updates, ...extra }))
  const r = await start()
  await assert.rejects(next(r, 'input'))
  await d.call('cancel_text_content', { textId: r.textId })
  await assert.rejects(next(r))
  assert.deepEqual(actions, [])
})
test('wrong second address retains first edit and stops before writing to the second row', async (t) => {
  const { start, next, text, fault, updates } = await fixture(t)
  fault.address = true
  let r = await start()
  for (let i = 0; r.next && i < 20; i++) r = await next(r)
  assert.equal(r.stopped, true)
  assert.deepEqual(r.applied, [updates[0].nodeId])
  assert.equal(r.inspectTarget, updates[1].nodeId)
  assert.deepEqual(text, ['88', '7'])
  assert.match(r.reason, /address/)
})
test('unknown Unicode preflight rejects impossible replacement before any edits', async (t) => {
  const { start, next, text, updates, actions } = await fixture(t)
  let r = await start([updates[0], { ...updates[1], html: '青山' }])
  assert.equal(r.phase, 'preflight')
  for (let i = 0; r.next && i < 10; i++) r = await next(r)
  assert.equal(r.stopped, true)
  assert.match(r.reason, /Unicode/)
  assert.deepEqual(text, ['7', '7'])
  assert.deepEqual(actions, ['click1', 'Control_L+r', 'Escape', 'Return', 'Escape'])
  assert.equal(r.after.node.textInEditor, null)
})
test('a sibling changing during typing or a changed refresh prevents continuation', async (t) => {
  const { start, next, d, text, fault } = await fixture(t)
  let r = await start()
  text[1] = '42'
  const stale = await d.call('refresh_text_content', { textId: r.textId })
  assert.equal(stale.stopped, true)
  await assert.rejects(next(r))
  text[1] = '7'
  fault.sibling = true
  r = await start()
  for (let i = 0; r.next && i < 10; i++) r = await next(r)
  assert.equal(r.stopped, true)
  assert.match(r.reason, /surrounding/)
  assert.deepEqual(r.applied, [])
})
