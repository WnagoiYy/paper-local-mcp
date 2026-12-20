import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageDrag, pageMoves } from '../src/desktop/page-order.mjs'
import { openDesktop } from '../desktop.mjs'

const rows = 'abcdef'.split('').map((pageId) => ({ pageId, name: 'Page ' + pageId }))
test('one-row drag plans for all 720 six-page orders match independently computed shortest paths', () => {
  const distances = new Map([['abcdef', 0]])
  for (const [s, n] of distances) {
    for (let i = 0; i < s.length; i++)
      for (let j = 0; j < s.length; j++) {
        const labels = [...s]
        labels.splice(j, 0, ...labels.splice(i, 1))
        const next = labels.join('')
        if (!distances.has(next)) distances.set(next, n + 1)
      }
  }
  assert.equal(distances.size, 720)
  for (const [s, n] of distances) {
    const steps = pageMoves(rows, [...s])
    assert.equal(steps.length, n)
    const list = rows.slice()
    for (const step of steps) {
      const drag = pageDrag(
        { pages: list, fields: {}, components: {}, addPage: 1 },
        { ...step, x: 72, firstY: 150, rowHeight: 28 },
      )
      const from = (drag.from_y - 150) / 28,
        to = Math.round((drag.to_y - 150) / 28)
      list.splice(to, 0, ...list.splice(from, 1))
      assert.deepEqual(
        list.map((r) => r.pageId),
        step.ids,
      )
    }
    assert.equal(list.map((r) => r.pageId).join(''), s)
  }
  for (const invalid of ['abcde', 'abcdea', 'abcdeX'])
    assert.throws(() => pageMoves(rows, [...invalid]))
  assert.throws(() => pageMoves([...rows, { name: 'Unbound' }], [...'abcdefg']))
})

test('MCP orders by page ID, with fresh screenshots, one drag per continuation and verified row-ID associations', async (t) => {
  let current = ['a', 'b', 'c'],
    active = 'a',
    seq = 0,
    count = 0,
    ignore = false
  const window = { app: 'process:C:\\Paper\\Paper.exe', id: 55 }
  const fake = {
    get_window_state: async ({ include_screenshot }) => ({
      window,
      screenshots: include_screenshot ? [{ id: 'shot' + ++seq }] : [],
      accessibility: {
        tree: [
          '1 document (文档) Demo · Paper Value: https://app.paper.design/file/demo/' +
            active +
            '/node ID: RootWebArea',
          '2 group (组) ID: root',
          '3 text (文本) Pages',
          '4 button (按钮)',
          '5 image (图形)',
          '6 group (组)',
          ...current.map((x, i) => 7 + i + ' text (文本) Page ' + x),
          '15 group (组)',
          '16 text (文本) Body',
          '17 button (按钮) What’s new ID: footer',
        ].join('\n'),
      },
    }),
    click: async ({ element_index }) => {
      active = current[element_index - 7]
    },
    drag: async ({ screenshotId, from_y, to_y }) => {
      assert.equal(screenshotId, 'shot' + seq)
      count++
      if (!ignore)
        current.splice(Math.round((to_y - 150) / 28), 0, ...current.splice((from_y - 150) / 28, 1))
    },
  }
  const d = await openDesktop(fake, window)
  t.after(() => d.close())
  let p = await d.call('get_basic_info')
  for (const i of [1, 2, 0])
    p = (
      await d.call('select_page', {
        file: p.file,
        page: p.page,
        revision: p.revision,
        index: p.pages[i].index,
        name: p.pages[i].name,
      })
    ).after
  const plan = (order, extra = {}) => d.call('arrange_pages', { fileId: 'demo', order, ...extra })
  const cont = (r, extra = {}) =>
    d.call('continue_page_order', {
      ...r.continueWith,
      x: 70,
      firstY: 150,
      rowHeight: 28,
      allRowsVisibleNoDividers: true,
      ...extra,
    })
  await assert.rejects(plan(['c', 'b', 'a']), /screenshot/)
  await d.call('get_screenshot')
  await assert.rejects(plan(['a', 'c', 'b'], { removeDividerIds: ['bad'] }))
  await assert.rejects(plan(['a', 'c', { type: 'divider' }, 'b']))
  const q = await plan(['c', 'b', 'a'])
  assert.equal(q.remaining, 2)
  assert.equal(count, 0)
  await assert.rejects(cont(q, { allRowsVisibleNoDividers: false }))
  const first = await cont(q)
  assert.equal(first.verified, false)
  assert.equal(first.stepVerified, true)
  assert.equal(count, 1)
  await assert.rejects(cont(q), /Stale/)
  const done = await cont(first)
  assert.equal(done.verified, true)
  assert.equal(count, 2)
  assert.deepEqual(
    done.after.pages.map((r) => r.pageId),
    ['c', 'b', 'a'],
  )
  assert.equal((await plan(['c', 'b', 'a'])).unchanged, true)
  ignore = true
  const bad = await cont(await plan(['a', 'b', 'c']))
  assert.equal(bad.verified, false)
  assert.equal(bad.finished, true)
  assert.equal(count, 3)
})
