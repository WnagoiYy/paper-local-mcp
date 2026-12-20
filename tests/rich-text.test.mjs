import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBody, editorInfo } from '../src/design/text-update.mjs'
import { parseTextStyle } from '../src/desktop/batch-text.mjs'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { nodeId } from '../src/design/node-id.mjs'
import { formatRuns, locateParts, readRuns } from '../src/design/rich-text.mjs'
import { matchObserved } from '../src/design/node-search.mjs'
import { observedJSX } from '../src/export/observed-markup.mjs'
import { transformSync } from '@babel/core'
import jsxTransform from '@babel/plugin-transform-react-jsx'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'

const parse = (html) => parseBody(html, (css) => parseTextStyle(css, validatedValue))
const html = '<span style="color:#48BCAF">日出</span> 06:53 · <u>云海</u>'
const body = '日出 06:53 · 云海'
const segments = ['日出', '06:53 ·', '云海']

test('strict native rich-text parsing retains UTF-16 offsets, line breaks and grapheme boundaries', () => {
  const plan = parse(html)
  assert.equal(plan.text, body)
  assert.deepEqual(
    plan.runs.map(({ start, end, text }) => [start, end, text]),
    [
      [0, 2, '日出'],
      [11, 13, '云海'],
    ],
  )
  assert.deepEqual(plan.runs[0].styles, [{ property: 'fill', desired: '48BCAF' }])
  assert.equal(plan.runs[1].underline, true)
  const second = parse(
    '家 👩🏽‍💻<br><span style="font-size:24px;letter-spacing:0.1em;line-height:32px">海 &amp; 山</span>',
  )
  assert.equal(second.text, '家 👩🏽‍💻\n海 & 山')
  assert.equal(second.runs[0].start, '家 👩🏽‍💻\n'.length)
  assert.equal(second.runs[0].styles.length, 3)
  for (const bad of [
    'a<span onclick="bad">b</span>',
    'a<u>b </u>',
    'a<span style="gap:2px">b</span>',
    'x<u><u>abc</u></u>',
    'a<span style="color:red"><img></span>',
    'e<u>\u0301</u>',
    '<u>👩</u>🏽‍💻',
    '1<u>a<br>b</u>',
    '1<u></u>',
    'a' + '<u>b</u>'.repeat(33),
  ])
    assert.throws(() => parse(bad), bad)
})
test('UIA whitespace at run boundaries comes from selection, never from the layer name', () => {
  const canvas = '1 group (组)\n' + segments.map((s, i) => 2 + i + ' text (文本) ' + s).join('\n')
  const read = (t) => editorInfo(canvas, [], t)
  assert.equal(read(body).textInEditor, body)
  assert.equal(read('日出\r\n06:53 · 云海').textInEditor, '日出\n06:53 · 云海')
  for (const t of ['日出', '日出 06:53 · 云', '日出 06:53 · 山云海', undefined])
    assert.equal(read(t).fullTextSelected, false)
  assert.deepEqual(
    locateParts(body, segments).map((r) => [r.start, r.end]),
    [
      [0, 2],
      [3, 10],
      [11, 13],
    ],
  )
})
function state(selected = body, fill = 'FFC572', underline = false, parts = segments) {
  return {
    selectedText: selected,
    props: { fontSize: '18', fill, lineHeight: '24' },
    fields: { fill: { value: fill, index: 50 } },
    node: {
      editorParts: parts,
      fullTextSelected: selected === body,
      textInEditor: selected === body ? body : null,
      underline,
    },
  }
}
test('a shorter selection advances only on a valid prefix and no bad stage can be committed', () => {
  const begin = () => {
    const it = formatRuns(state(), parse(html))
    assert.equal(it.next().value.op, 'home')
    assert.equal(it.next(state('')).value.selection, '日出')
    return it
  }
  for (const bad of ['出', '', '日出 ']) assert.throws(() => begin().next(state(bad)), /selection/)
  const it = begin()
  assert.equal(it.next(state('日')).value.key, 'Shift_L+Right')
  assert.equal(it.next(state('日出')).value.op, 'stage_inline')
  assert.throws(() => it.next(state('', 'FF0000')), /before commit/)
  const moved = begin()
  moved.next(state('日出'))
  assert.equal(moved.next(state('', '48BCAF')).value.op, 'commit_inline')
  assert.throws(() => moved.next(state('海', '48BCAF')), /selection/)
  assert.throws(() => begin().next(state('日出', 'FFC572', false, ['改动'])), /body changed/)
})
test('readback checks unstyled ranges, mismatched colors, lost underline and body drift', () => {
  const read = (fault = {}) => {
    const it = readRuns(state(), body, parse(html).runs, {
      values: { fill: 'FFC572' },
      underline: false,
    })
    let s = it.next()
    for (let i = 0; !s.done && i < 25; i++) {
      const { selection, op } = s.value
      s = it.next(
        state(
          op === 'select_all' ? (fault.body ? 'wrong' : body) : (selection ?? ''),
          (selection === '日出' && !fault.color) || fault.spread ? '48BCAF' : 'FFC572',
          (selection === '云海' && !fault.underline) || !!fault.spreadLine,
        ),
      )
    }
    assert.ok(s.done)
    return s.value.styles
  }
  assert.throws(() => read({ color: true }), /fill/)
  assert.throws(() => read({ underline: true }), /underline/)
  assert.throws(() => read({ body: true }), /Text changed/)
  assert.throws(() => read({ spread: true }), /outside/)
  assert.throws(() => read({ spreadLine: true }), /outside/)
  const textRuns = read()
  assert.deepEqual(
    textRuns.map((r) => r.text),
    segments,
  )
  const search = (color) =>
    matchObserved(
      {
        textValue: '日出*',
        filters: [
          { styleName: 'color', styleValue: color },
          { styleName: 'textDecoration', styleValue: 'underline' },
        ],
      },
      { text: body, textRuns },
    )
  assert.equal(search('#48BCAF'), undefined)
  assert.deepEqual(
    search('rgb(255,197,114)').matchedRuns.map((r) => r.text),
    ['云海'],
  )
  const root = { row: { type: 'text', name: 'time' }, props: {}, text: body, textRuns }
  assert.match(observedJSX(root).jsx, /\{"日出"\}<\/span>\{" "\}/)
  assert.throws(() => observedJSX({ ...root, text: 'different' }), /recorded/)
})
async function mock(t, insert = false) {
  const window = { app: 'C:\\Paper.exe' },
    events = []
  let index = 12,
    editing = false,
    renaming = false,
    chosen,
    staged,
    styled = false,
    underlined = false
  const [first, last] = insert ? ['4', '5'] : ['日', '出']
  let placed = !insert,
    content = insert ? '' : first + last
  function tree() {
    const pieces = styled ? [first, last] : [content]
    const fill =
      staged ??
      (styled ? (chosen === first ? '48BCAF' : chosen === last ? 'FFC572' : undefined) : 'FFC572')
    return [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/id ID: RootWebArea',
      '2 group (组) ID: root',
      ...(placed ? pieces.map((s, i) => 3 + i + ' text (文本) ' + s) : []),
      ...(editing ? ['55 group (组)', ...pieces.map((s, i) => 56 + i + ' text (文本) ' + s)] : []),
      '5 button (按钮) File',
      '6 text (文本) Pages',
      '7 group (组)',
      '8 text (文本) Test',
      '9 group (组)',
      '10 button (按钮) Text ID: text',
      ...(placed
        ? [
            '11 text (文本) Aa',
            index +
              (renaming
                ? ' text field (编辑) (settable, string) Value: Label ID: name'
                : ' text (文本) Label'),
          ]
        : []),
      '13 button (按钮) What’s new ID: v',
      '14 combo box (组合框) (settable, string) Width Value: Fit ID: w',
      '15 text (文本) Fill',
      ...(fill ? ['16 combo box (组合框) (settable, string) Value: ' + fill] : []),
      '17 text (文本) Text',
      '18 button (按钮) Font style ID: f',
      ...['18', '24', '0%'].map(
        (v, i) => 19 + i + ' combo box (组合框) (settable, string) Value: ' + v,
      ),
      '22 text (文本) Underline',
      ...(underlined && chosen === last
        ? ['23 text field (编辑) (settable, string) Value: 1']
        : ['24 button (按钮)', '25 image (图形)']),
      '26 text (文本) Stroke',
    ].join('\n')
  }
  const sky = {
    get_window_state: async () => ({
      window,
      screenshots: [{ id: 'canvas' }],
      accessibility: { tree: tree(), selected_text: staged ? undefined : chosen },
    }),
    click: async ({ element_index, screenshotId }) => {
      if (!placed) {
        if (screenshotId) {
          assert.equal(screenshotId, 'canvas')
          editing = placed = true
        } else assert.equal(element_index, 10)
        events.push('click')
        return
      }
      assert.equal(element_index, index)
      events.push('click')
    },
    set_value: async ({ element_index, value }) => {
      assert.equal(element_index, 16)
      assert.ok(editing)
      assert.equal(chosen, first)
      assert.equal(value, '48BCAF')
      staged = value
      events.push('set')
    },
    press_key: async ({ key }) => {
      events.push(key)
      if (key === '4+5' && editing && !content) content = first + last
      else if (key === 'Control_L+r') renaming = true
      else if (key === 'Escape') {
        if (renaming) index = 45
        renaming = editing = false
        chosen = undefined
      } else if (key === 'Return' && staged) {
        staged = undefined
        styled = true
      } else if (key === 'Return') {
        assert.ok(!editing)
        editing = true
        chosen = content
      } else if (key === 'Control_L+Home' || key === 'Control_L+End') chosen = undefined
      else if (key === 'Shift_L+Right') chosen = first
      else if (key === 'Shift_L+Left') chosen = last
      else if (key === 'Control_L+a') chosen = content
      else if (key === 'Control_L+u') {
        assert.equal(chosen, last)
        underlined = !underlined
      } else assert.fail(key)
    },
  }
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  const p = await d.call('get_selection')
  const id = insert ? undefined : nodeId(p, 0, 'id')
  async function run(read = false) {
    let r = read
      ? await d.call('inspect_subtree', { fileId: 'f', nodeId: id, readTextStyles: true })
      : await d.call('set_text_content', {
          fileId: 'f',
          updates: [{ nodeId: id, html: '<span style="color:#48BCAF">日</span><u>出</u>' }],
        })
    for (let i = 0; r.next && i < 35; i++) {
      const { file, page, revision } = r.after ?? r
      const payload = read ? { inspectionId: r.inspectionId } : { textId: r.textId }
      r = await d.call(read ? 'continue_inspection' : 'continue_text_content', {
        file,
        page,
        revision,
        operation: r.next.op,
        ...payload,
      })
      assert.ok(!r.stopped, r.reason)
    }
    assert.ok(r.finished, r.reason)
    return r
  }
  return { events, d, run, id }
}
test('standalone HTML insert returns a readable reference after mixed selection, with private input steps', async (t) => {
  const { d, events } = await mock(t, true)
  const guard = ({ file, page, revision }) => ({ file, page, revision })
  let r = await d.call('write_html', {
    ...guard(await d.call('get_selection')),
    mode: 'insert',
    html: '<p><span style="color:#48BCAF">4</span><u>5</u></p>',
  })
  for (let i = 0; r.next && i < 31; i++) {
    assert.equal(r.next.key, undefined)
    assert.equal(r.next.anchor, undefined)
    r = await d.call('continue_insert', {
      ...guard(r.after),
      insertId: r.insertId,
      operation: r.next.op,
      ...(r.next.op === 'create_text' ? { x: 500, y: 400 } : {}),
    })
    assert.ok(!r.stopped, r.reason)
  }
  assert.ok(r.finished && r.verifiedInline)
  assert.equal(r.completedSteps, 24)
  assert.equal(events.length, 24)
  const id = r.rootNodeId
  assert.equal((await d.call('get_jsx', { fileId: 'f', nodeId: id })).jsx, r.snapshot.jsx)
  const styles = await d.call('get_computed_styles', { fileId: 'f', nodeIds: [id] })
  assert.equal(styles.textRuns[id][0].style.color, '#48BCAF')
  assert.equal(styles.textRuns[id][1].style.textDecoration, 'underline')
  assert.equal(events.length, 24)
})
test('MCP formats one node, rereads individual runs, searches styles and exports inline and Tailwind modules', async (t) => {
  const { events, d, run, id } = await mock(t)
  const r = await run()
  assert.ok(r.verified)
  assert.equal(r.nodes[0].textRuns[0].style.color, '#48BCAF')
  assert.equal(r.nodes[0].textRuns[1].style.textDecoration, 'underline')
  const args = { fileId: 'f', nodeId: id }
  const live = await d.call('get_jsx', args)
  const before = events.length
  const history = await run(true)
  assert.ok(history.verifiedRange)
  assert.equal(history.snapshot.jsx, live.jsx)
  assert.ok(!events.slice(before).some((e) => ['set', 'Control_L+u'].includes(e)))
  for (const extra of [{}, { inspectionId: history.inspectionId }]) {
    const results = await d.call('find_nodes', {
      ...extra,
      fileId: 'f',
      filters: [{ styleName: 'color', styleValue: '#48bcaf' }],
    })
    assert.deepEqual(
      results.nodes[0].matchedRuns.map((r) => r.text),
      ['日'],
    )
    const computed = await d.call('get_computed_styles', { ...extra, fileId: 'f', nodeIds: [id] })
    assert.equal(computed.textRuns[id][1].style.textDecoration, 'underline')
  }
  for (const styles of ['inline', 'tailwind']) {
    const module = await d.call('export_jsx', {
      ...args,
      styles,
      inspectionId: history.inspectionId,
    })
    const compiled = transformSync(module.code, {
      babelrc: false,
      configFile: false,
      plugins: [[jsxTransform, { runtime: 'classic' }]],
    }).code
    const code =
      'import React from ' + JSON.stringify(import.meta.resolve('react')) + ';\n' + compiled
    const mod = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
    const rendered = renderToStaticMarkup(React.createElement(mod.default))
    assert.equal(rendered.replace(/<[^>]*>/g, ''), '日出')
    assert.match(rendered, /#48BCAF/)
    assert.match(rendered, /underline/)
  }
})
