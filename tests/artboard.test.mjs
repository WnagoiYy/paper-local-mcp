import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop, validatedValue } from '../desktop.mjs'
import { artboardPlan } from '../src/desktop/artboard.mjs'

const request = {
  fileId: 'f',
  pageId: 'p',
  name: '画板一',
  styles: { width: '180px', height: '96px', gap: 16, padding: '16px' },
}
const placement = { fromX: 410, fromY: 320, toX: 590, toY: 416 }
test('artboard plan validates every property, expands padding and defaults to vertical flex', () => {
  const dims = { width: '1440px', height: '900px' }
  const plan = artboardPlan(
    { ...dims, backgroundColor: '#abc', borderRadius: 12, opacity: 0.8 },
    validatedValue,
  )
  assert.equal(plan.direction, 'column')
  assert.deepEqual(Object.fromEntries(plan.fields.map((f) => [f.property, f.desired])), {
    width: '1440',
    height: '900',
    fill: 'AABBCC',
    borderRadius: '12',
    opacity: '80',
    gap: '0',
    paddingX: '0',
    paddingY: '0',
  })
  for (const invalid of [
    { width: 123 },
    { height: '1.2px' },
    { height: '8193px' },
    { width: '0px' },
    { display: 'block' },
    { left: '20px' },
    { gap: '2em' },
    { backgroundImage: 'url(x)' },
    { padding: '12px', paddingInline: 4 },
    { borderRadius: -1 },
    { opacity: 2 },
  ])
    assert.throws(() => artboardPlan({ ...dims, ...invalid }, validatedValue))
})

async function setup(t) {
  const window = { app: 'C:\\Paper.exe' }
  let drawn = false,
    flex = false,
    editing,
    name = 'Frame',
    index = 30
  const values = { 20: '180', 21: '96', 50: '16', 51: '16', 52: '16' }
  const events = [],
    fault = {}
  const tree = () =>
    [
      '1 document (文档) Test · Paper Value: https://app.paper.design/file/f/p/' +
        (drawn ? 'new' : 'old') +
        ' ID: RootWebArea',
      '2 group (组) ID: root',
      '3 button (按钮) File',
      '4 text (文本) Pages',
      '5 button (按钮)',
      '6 group (组)',
      '7 text (文本) Test',
      '8 group (组)',
      '9 text (文本) Frame',
      ...(drawn
        ? [
            editing === undefined
              ? index + ' text (文本) ' + name
              : index + ' text field (编辑) (settable, string) Value: ' + editing + ' ID: name',
          ]
        : []),
      ...(drawn && fault.other ? ['66 text (文本) Extra'] : []),
      '10 button (按钮) What’s new ID: test',
      '11 button (按钮) Frame ID: frame',
      ...(drawn
        ? [
            '12 text (文本) X',
            '13 text field (编辑) (settable, string) Value: 50',
            '14 text (文本) Y',
            '15 text field (编辑) (settable, string) Value: 40',
            '20 combo box (组合框) (settable, string) Width Value: ' + values[20] + ' ID: w',
            '21 combo box (组合框) (settable, string) Height Value: ' + values[21] + ' ID: h',
            ...(flex
              ? [
                  '44 text (文本) Flex',
                  '45 button (按钮) Remove flex ID: remove',
                  '46 button (按钮) Flex column',
                  '47 button (按钮) Flex row',
                  ...[50, 51, 52].map(
                    (i) =>
                      i +
                      ' combo box (组合框) (settable, string) Value: ' +
                      values[i] +
                      ' ID: v' +
                      i,
                  ),
                  '53 text (文本) Radius',
                ]
              : ['40 button (按钮) Add flex Shift + A']),
          ]
        : []),
    ].join('\n')
  const sky = {
    get_window_state: async ({ include_screenshot }) => ({
      window,
      accessibility: { tree: tree() },
      screenshots: include_screenshot ? [{ id: 'canvas' }] : [],
    }),
    click: async ({ element_index: i }) => {
      events.push(i)
      assert.ok([11, 40, 46, 47].includes(i))
      if (i === 40) {
        flex = true
        values[20] = values[21] = 'Fit'
      }
    },
    drag: async ({ screenshotId, from_x, to_x }) => {
      assert.equal(screenshotId, 'canvas')
      assert.equal(to_x - from_x, 180)
      drawn = true
      events.push('draw')
    },
    press_key: async ({ key }) => {
      events.push(key)
      if (key === 'Control_L+r') editing = name
      else if (editing !== undefined) {
        if (key === 'Return') name = editing
        editing = undefined
        index++
      }
    },
    set_value: async ({ element_index: i, value }) => {
      events.push('set ' + i)
      if (i === index) editing = fault.wrong ? 'other' : value
      else values[i] = value
    },
  }
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  let r
  const start = async (a = request) => (r = await d.call('create_artboard', a))
  async function step(op = r.next.op, coords = op === 'draw' ? placement : undefined) {
    const p = r.after ?? r
    const before = events.length
    r = await d.call('continue_artboard', {
      file: p.file,
      page: p.page,
      revision: p.revision,
      artboardId: r.artboardId,
      operation: op,
      placement: coords,
    })
    assert.equal(events.length, before + 1)
    return r
  }
  return { d, start, step, events, fault }
}

test('independent desktop creates one named flex frame and returns a readable reference after Fit resets', async (t) => {
  const { d, start, step, events } = await setup(t)
  let r = await start()
  assert.equal(events.length, 0)
  for (let i = 0; i < 20 && !r.finished; i++) {
    r = await step()
    assert.ok(!r.stopped, r.reason)
  }
  assert.equal(r.verifiedNameAndFields, true)
  assert.equal(r.direction.verified, false)
  assert.equal(r.after.screenshot, true)
  assert.equal(r.nodeId, r.after.nodeReference.nodeId)
  assert.deepEqual(events, [
    11,
    'draw',
    'Control_L+r',
    'set 30',
    'Return',
    40,
    46,
    'set 20',
    'Return',
    'set 21',
    'Return',
    'Control_L+r',
    'Escape',
  ])
  const info = await d.call('get_node_info', { fileId: 'f', nodeIds: [r.nodeId] })
  assert.deepEqual(
    info.nodes.map((n) => [n.name, n.width, n.height]),
    [['画板一', 180, 96]],
  )
})
test('wrong page, mixed arguments, stale observation and unsupported CSS do not click', async (t) => {
  const { d, start, step, events } = await setup(t)
  for (const patch of [
    { pageId: 'other' },
    { revision: 1 },
    { name: ' ' },
    { styles: { ...request.styles, boxShadow: 'none' } },
  ])
    await assert.rejects(start({ ...request, ...patch }))
  await start()
  await d.call('get_selection')
  await assert.rejects(step(), /Observe/)
  assert.equal(events.length, 0)
})
test('ambiguous insert stops before opening the name editor', async (t) => {
  const { start, step, fault, events } = await setup(t)
  fault.other = true
  await start()
  await step()
  const r = await step()
  assert.equal(r.stopped, true)
  assert.deepEqual(events, [11, 'draw'])
})
test('incorrect staged name stops before commit and cannot be replayed', async (t) => {
  const { start, step, fault, events } = await setup(t)
  fault.wrong = true
  await start()
  await step()
  await step()
  await step()
  const r = await step()
  assert.equal(r.stopped, true)
  assert.ok(!events.includes('Return'))
  assert.equal(r.nodeId, undefined)
  await assert.rejects(step('commit_field'))
})
