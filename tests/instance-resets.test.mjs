import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openDesktop } from '../desktop.mjs'
import { openLocal, invoke } from '../client.mjs'
import { nodeId } from '../src/design/node-id.mjs'
import { resetPlan } from '../src/desktop/instance-resets.mjs'

const guard = (p) => ({ file: p.file, page: p.page, revision: p.revision })
async function fixture(t, initial = [true, false]) {
  const window = { app: 'process:C:\\Paper\\Paper.exe', id: 7 }
  const state = {
    active: 0,
    editing: false,
    menu: false,
    overrides: [...initial],
    events: [],
    resetClicks: 0,
  }
  const labels = ['Card', 'Card']
  const fake = {
    async get_window_state() {
      const i = state.active
      const tree = [
        '1 document (文档) Example · Paper Value: https://app.paper.design/file/test/p1/a' +
          i +
          ' ID: RootWebArea',
        '2 group (组) ID: root',
        '3 button (按钮) File',
        '4 text (文本) Pages',
        '5 button (按钮)',
        '6 group (组)',
        '7 text (文本) Page',
        '8 group (组)',
        ...labels.map((name, j) =>
          state.editing && i === j
            ? '16 text field (编辑) (settable, string) Value: ' + name
            : j + 9 + ' text (文本) ' + name,
        ),
        '11 button (按钮) What’s new ID: next',
        '12 text (文本) X',
        '13 text field (编辑) (settable, string) Value: ' +
          (100 + i * 50 + (state.shift ?? 0)) +
          ' ID: x',
        '14 text (文本) Y',
        '15 text field (编辑) (settable, string) Value: -87 ID: y',
        '17 combo box (组合框) (settable, string) Width Value: Fit ID: w',
        '31 text (文本) CardBase',
        ...(state.overrides[i] ? ['32 button (按钮) Reset ID: reset', '33 image (图形)'] : []),
        ...(state.menu
          ? [
              '34 group (组)',
              '35 group (组)',
              '36 menu (菜单) Reset ID: menu',
              '37 menu item (菜单项目) ' +
                (state.other ? 'Reset slots' : 'Reset instance') +
                ' ID: test',
            ]
          : []),
        '39 button (按钮) Detach instance ID: d',
      ].join('\n')
      return { window, accessibility: { tree } }
    },
    async click({ element_index: i }) {
      state.events.push(i)
      if (i === 9 || i === 10) state.active = i - 9
      else if (i === 32 && state.overrides[state.active]) state.menu = true
      else if (i === 37 && state.menu) {
        state.resetClicks++
        state.menu = false
        if (!state.stuck) state.overrides[state.active] = false
      } else throw Error('Unexpected UI command')
    },
    async press_key({ key }) {
      state.events.push(key)
      if (key === 'Control_L+r') state.editing = true
      else if (key === 'Escape' && state.editing) state.editing = false
      else throw Error('Unexpected key')
    },
  }
  const d = await openDesktop(fake, window)
  t.after(() => d.close())
  const call = (n, a = {}) => d.call(n, a)
  let p = await call('get_selection')
  const ids = []
  for (let i = 0; i < 2; i++) {
    p = (await call('select_layer', { ...guard(p), index: i + 9, name: labels[i] })).after
    p = (await call('begin_rename', guard(p))).after
    p = (await call('cancel_field', guard(p))).after
    ids.push(p.nodeReference.nodeId)
  }
  const plan = (nodeIds = ids) => call('reset_overrides', { fileId: 'test', nodeIds })
  const step = (r, args = {}) => call('continue_overrides', { ...r.continueWith, ...args })
  return { call, plan, step, state, ids }
}
test('MCP batch rechecks same-label instances and skips unchanged nodes. Confirmation binds only one step and one ID', async (t) => {
  const { call, plan, step, state, ids } = await fixture(t)
  const initial = state.events.length
  const r = await plan()
  assert.deepEqual(
    r.plan.map((x) => x.hasOverrides),
    [true, false],
  )
  assert.equal(state.events.length, initial)
  await assert.rejects(step(r, { discardAllOverrides: true, confirmNodeId: ids[0] }), /only for/)
  let s = r
  for (let i = 0; i < 4; i++) s = await step(s)
  assert.equal(s.next.operation, 'commit_reset')
  assert.equal(s.next.requiresConfirmation, true)
  await assert.rejects(step(s), /exact instance/)
  await assert.rejects(
    step(s, { discardAllOverrides: true, confirmNodeId: ids[1] }),
    /exact instance/,
  )
  assert.equal(state.resetClicks, 0)
  const confirmation = { discardAllOverrides: true, confirmNodeId: ids[0] }
  let after = await step(s, confirmation)
  assert.equal(after.next.operation, 'select_node')
  assert.deepEqual(after.results, [])
  await assert.rejects(step(s, confirmation), /current reset step/)
  for (let i = 0; i < 6; i++) after = await step(after)
  assert.equal(after.finished, true)
  assert.equal(after.verified, true)
  assert.deepEqual(
    after.results.map((x) => x.override ?? x.unchanged),
    ['cleared', true],
  )
  assert.equal(state.resetClicks, 1)
  const { nodes } = await call('get_node_info', { fileId: 'test', nodeIds: ids })
  assert.deepEqual(
    nodes.map((x) => x.hasOverrides),
    [false, false],
  )
})
test('an unapplied reset is not retried or labeled cleared', async (t) => {
  const { plan, step, state, ids } = await fixture(t)
  state.stuck = true
  let s = await plan()
  for (let i = 0; i < 4; i++) s = await step(s)
  const out = await step(s, { discardAllOverrides: true, confirmNodeId: ids[0] })
  assert.equal(out.stopped, true)
  assert.equal(out.mayHaveApplied, true)
  assert.equal(out.verified, false)
  assert.deepEqual(out.results, [])
  assert.equal(state.resetClicks, 1)
})
test('duplicate instance IDs cannot reset', async (t) => {
  const { plan, state, ids } = await fixture(t)
  await assert.rejects(plan([ids[0], ids[0]]), /distinct/)
  assert.equal(state.resetClicks, 0)
})
test('changing the instance position after planning invalidates the proposed reset', async (t) => {
  const { plan, step, state } = await fixture(t)
  let s = await plan()
  state.shift = 20
  for (let i = 0; i < 3; i++) s = await step(s)
  assert.equal(s.stopped, true)
  assert.match(s.reason, /properties/)
  assert.equal(state.events.includes(32), false)
})
test('Reset slots cannot substitute for Reset instance', async (t) => {
  const { plan, step, state } = await fixture(t)
  let s = await plan()
  state.other = true
  for (let i = 0; i < 4; i++) s = await step(s)
  assert.equal(s.stopped, true)
  assert.equal(state.resetClicks, 0)
})
test('stdio preview uses the imported inspected instance only and cannot submit a reset', async (t) => {
  const c = await openLocal({ PAPER_LOCAL_DB: ':memory:' })
  t.after(() => c.close())
  const fileId = '0'.repeat(26),
    pageId = 'p1',
    inspectionId = randomUUID()
  const id = nodeId(
    { file: fileId, page: pageId, layers: [{ name: 'Card', type: 'unknown' }] },
    0,
    'instance',
  )
  const row = {
    id,
    at: 1,
    name: 'Card',
    kind: 'unknown',
    instance: 'CardBase',
    props: { x: '145', y: '-87' },
    hasOverrides: true,
  }
  const packet = { fileId, pageId, inspectionId, version: 1, finishedAt: 2, rows: [row] }
  const args = { fileId, inspectionId, nodeIds: [id], prepareOnly: true }
  const preview = (a) => invoke(c, 'reset_overrides', a)
  await assert.rejects(preview(args))
  await invoke(c, 'desktop_import', { packet })
  const p = await preview(args)
  assert.equal(p.applied, false)
  assert.equal(p.requiresConfirmation, true)
  assert.deepEqual(p.desktopCall.arguments, { fileId, inspectionId, nodeIds: [id] })
  assert.deepEqual(p.plan, resetPlan([id], [{ ...row, row }]))
  await assert.rejects(preview({ ...args, discardAllOverrides: true }))
  await assert.rejects(preview({ ...args, prepareOnly: false }))
  await assert.rejects(preview(p.desktopCall.arguments))
  assert.throws(() => resetPlan([id], [{ ...row, instance: undefined, row }]), /full instance/)
  const another = id.replace('.0.', '.1.')
  assert.throws(
    () =>
      resetPlan(
        [id, another],
        [
          { ...row, row },
          { ...row, row, id: another },
        ],
      ),
    /Shared/,
  )
  assert.equal((await invoke(c, 'connection_status')).officialRequests, 0)
})
