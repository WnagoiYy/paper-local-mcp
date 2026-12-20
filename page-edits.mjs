import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const icons = [
  'arrow',
  'padlock',
  'check',
  'cross',
  'info',
  'question',
  'design',
  'vector',
  'images',
  'table',
  'presentation',
  'blueprint',
  'swatches',
  'bar-chart',
  'line-chart',
  'pie-chart',
  'paper',
]
const labels = new Map([
  ['Page', null],
  ...icons.map((key) => [
    key === 'paper' ? 'Junk' : key[0].toUpperCase() + key.slice(1).replace('-', ' '),
    key,
  ]),
])
const item = /^(\d+) menu item \([^)]*\) (.*?) ID: (\S+)$/
const image = /^\d+ image \([^)]*\)$/
export function pageMenu(section) {
  if (!section.some((l) => /^\d+ menu(?: item)? \(/.test(l))) return
  const blocked = { state: 'unrecognized' }
  if (new Set(section.map((l) => l.split(' ', 1)[0])).size !== section.length) return blocked
  const rows = section.map((l) => l.match(item))
  const at = rows.findIndex((m) => m?.[2] === 'Page icon…')
  if (
    at < 0 ||
    rows.filter((m) => m?.[2] === 'Page icon…').length !== 1 ||
    !rows.slice(0, at).some((m) => m?.[2] === 'Rename page') ||
    rows.filter((m) => m?.[2] === 'Delete page').length !== 1
  )
    return blocked
  const end = rows.findIndex((m) => m?.[2] === 'Delete page')
  if (end <= at) return blocked
  const opener = { index: Number(rows[at][1]), identity: rows[at][3] }
  const submenu = section.findIndex((l) => /^\d+ menu \([^)]*\) Page icon… ID: /.test(l))
  if (submenu === -1 && !rows.slice(at + 1, end).some(Boolean)) return { state: 'context', opener }
  if (submenu <= at || submenu >= end) return blocked
  const options = []
  for (let i = submenu + 1; i < end; i++) {
    const m = rows[i]
    if (!m) continue
    if (
      !labels.has(m[2]) ||
      !image.test(section[i + 1]) ||
      (image.test(section[i + 3]) && image.test(section[i + 2]))
    )
      return blocked
    options.push({
      index: Number(m[1]),
      icon: labels.get(m[2]),
      selected: image.test(section[i + 2]),
    })
  }
  const checked = options.filter((o) => o.selected)
  if (
    options.length !== labels.size ||
    new Set(options.map((o) => o.icon)).size !== labels.size ||
    new Set(options.map((o) => o.index)).size !== labels.size ||
    checked.length !== 1
  )
    return blocked
  return { state: 'icons', opener, options, current: checked[0].icon }
}

const names = (p) => p.pages.map((r) => r.name)
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const stable = (p) =>
  p?.file &&
  p.page &&
  p.addPage &&
  !p.pageMenu &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.components.menuOpen &&
  p.node?.textInEditor == null &&
  !p.comments &&
  !p.resourceTitle?.editing &&
  p.pages.length &&
  new Set(names(p)).size === p.pages.length

// A page label by itself is not an ID. Bind it only after an explicit row
// selection changed the active page address in an unchanged list.
export function pageBindings() {
  let file,
    order = [],
    seen = new Map()
  function observe(p) {
    if (
      p.file !== file ||
      (!p.pageMenu && !p.fields?.pageName && (!p.pages || !same(order, names(p))))
    ) {
      seen.clear()
      file = p.file
      order = p.pages ? names(p) : []
    }
    if (stable(p))
      for (const row of p.pages) if (seen.has(row.name)) row.pageId = seen.get(row.name)
  }
  function record(before, after, name) {
    if (
      !before ||
      !stable(after) ||
      before.file !== after.file ||
      before.page === after.page ||
      !same(names(before), names(after)) ||
      !order.includes(name)
    )
      return
    for (const [key, value] of seen) if (value === after.page) seen.delete(key)
    seen.set(name, after.page)
    for (const row of after.pages) delete row.pageId
    observe(after)
  }
  function restoreIds(p, ids) {
    if (!stable(p) || file !== p.file || !same(order, names(p)) || ids.length !== order.length)
      return
    seen.clear()
    for (const [i, key] of ids.entries()) if (key) seen.set(order[i], key)
    observe(p)
  }
  return { observe, record, restoreIds }
}

export function registerPageEdits({ tool, guard, plain, act, sky, reviewed, bindings }) {
  const patch = z
    .object({ pageId: plain, name: plain.optional(), icon: z.enum(icons).nullable().optional() })
    .strict()
  let plan
  function next(p) {
    const { id, step, entries, pos, done } = plan
    return {
      planId: id,
      next: step,
      target: entries[pos],
      completed: [...done],
      continueWith: { planId: id, file: p.file, page: p.page, revision: p.revision },
    }
  }
  const guardOptions = Object.fromEntries(Object.entries(guard).map(([k, v]) => [k, v.optional()]))
  const legacyCreate = z
    .object({ ...guard, expectedVisiblePages: z.number().int().nonnegative() })
    .strict()
  const create = z
    .object({ fileId: plain, name: plain.optional(), icon: z.enum(icons).optional() })
    .strict()
  tool(
    'create_page',
    'Plan a new page by fileId, optional name and optional icon. The first continue_pages creates a real page. Verify its new address and name editor before continuing. Legacy file/page/revision/expectedVisiblePages immediately creates a page.',
    { ...legacyCreate.partial().shape, ...create.partial().shape },
    async (args) => {
      plan = undefined
      if (args.fileId === undefined) {
        const a = legacyCreate.parse(args)
        return act(a, (window, p) => {
          if (
            !p.addPage ||
            p.fields.name ||
            p.fields.pageName ||
            p.pages.length !== a.expectedVisiblePages
          )
            throw Error('Page list changed or unavailable')
          return sky.click({ window, element_index: p.addPage })
        })
      }
      const { fileId, name, icon } = create.parse(args)
      const last = reviewed(),
        p = last?.parsed
      if (!stable(p) || p.file !== fileId || Date.now() - last.time > 45000)
        throw Error('Review the file and visible page list before creating')
      if (name !== undefined && (!name.trim() || name !== name.trim() || names(p).includes(name)))
        throw Error('Specify a unique, nonempty page name')
      plan = {
        id: randomUUID(),
        file: fileId,
        order: names(p),
        ids: p.pages.map((r) => r.pageId),
        entries: [{ create: true, name, icon }],
        pos: 0,
        done: [],
        revision: last.revision,
        step: 'create',
      }
      return { prepared: true, applied: false, ...next({ ...p, revision: last.revision }) }
    },
  )
  tool(
    'update_pages',
    'Plan updates by fileId and updates[{pageId,name?,icon?}]. Bind each page with select_page first, verifying a changed address. null resets the icon. Review each continue_pages step. Legacy expected/name stages an already opened name field.',
    {
      ...guardOptions,
      expected: plain.optional(),
      name: plain.optional(),
      fileId: plain.optional(),
      updates: z.array(patch).min(1).max(100).optional(),
    },
    async (a) => {
      plan = undefined
      if (!a.updates) {
        if (!a.expected || !a.name || a.fileId != null)
          throw Error('Provide fileId and updates or the reviewed name editor')
        return act(a, (window, p) => {
          if (p.fields.pageName?.value !== a.expected || p.fields.name || p.pageMenu)
            throw Error('Page name editor unavailable or changed')
          return sky.set_value({ window, element_index: p.fields.pageName.index, value: a.name })
        })
      }
      const last = reviewed(),
        p = last?.parsed
      if (
        !stable(p) ||
        Date.now() - last.time > 45000 ||
        !a.fileId ||
        a.fileId !== p.file ||
        [a.expected, a.name, a.file, a.page, a.revision].some((x) => x !== undefined)
      )
        throw Error('Review the file and visible page list before planning')
      const order = names(p)
      const used = new Set()
      const entries = a.updates.map((u) => {
        const i = p.pages.findIndex((row) => row.pageId === u.pageId)
        if (i < 0 || used.has(u.pageId))
          throw Error('Select each unique target page and verify a changed page address first')
        if (
          (u.name === undefined && u.icon === undefined) ||
          (u.name !== undefined &&
            (u.name.trim() !== u.name ||
              !u.name.trim() ||
              (order.includes(u.name) && u.name !== order[i])))
        )
          throw Error('Specify a page change with a unique, nonempty name or supported icon')
        used.add(u.pageId)
        const entry = { ...u, position: i, original: order[i] }
        if (u.name) order[i] = u.name
        return entry
      })
      plan = {
        id: randomUUID(),
        file: p.file,
        order: names(p),
        ids: p.pages.map((r) => r.pageId),
        entries,
        pos: 0,
        done: [],
        revision: last.revision,
        step: 'select',
      }
      return {
        prepared: true,
        applied: false,
        changes: entries,
        ...next({ ...p, revision: last.revision }),
      }
    },
  )
  tool(
    'continue_pages',
    'Apply one reviewed page step. Use continueWith unchanged. Recheck each result. Finished only after reopening the icon menu, reading the checkmark and closing the menu. Do not retry uncertain inputs.',
    { ...guard, planId: z.string().uuid() },
    async (a) => {
      const q = plan
      if (!q || a.planId !== q.id || a.file !== q.file || a.revision !== q.revision)
        throw Error('Stale page plan')
      plan = undefined
      const e = q.entries[q.pos],
        i = e.position,
        step = q.step
      const afterSelect = () =>
        e.name !== undefined && e.name !== q.order[i] ? 'open-name' : afterName()
      const afterName = () => (e.icon !== undefined ? 'open-menu' : 'done')
      const matchList = (p) => stable(p) && same(q.order, names(p))
      const matchEditor = (p, value) =>
        p.fields.pageName?.value === value &&
        !p.fields.name &&
        p.editingPageOffset === i &&
        same(
          names(p),
          q.order.filter((_, n) => n !== i),
        )
      const result = await act(a, (window, p) => {
        const click = (index, extra = {}) => sky.click({ window, element_index: index, ...extra })
        if (step === 'create') {
          if (!matchList(p)) throw Error('Page order changed before creation')
          return click(p.addPage)
        }
        if (step !== 'select' && p.page !== e.pageId) throw Error('Active page changed')
        if (['select', 'open-name', 'open-menu', 'reopen-menu'].includes(step)) {
          if (!matchList(p)) throw Error('Page order changed')
          const index = p.pages[i].index
          if (step === 'select') return click(index)
          if (step === 'open-name') return click(index, { click_count: 2 })
          return click(index, { mouse_button: 'right' })
        }
        if (step === 'stage-name' && matchEditor(p, e.original))
          return sky.set_value({ window, element_index: p.fields.pageName.index, value: e.name })
        if (step === 'commit-name' && matchEditor(p, e.name))
          return sky.press_key({ window, key: 'Return' })
        const menu = p.pageMenu
        if (!menu?.opener || menu.opener.identity !== q.menu) throw Error('Page menu changed')
        if (['read-icon', 'verify-icon'].includes(step) && menu.state === 'context')
          return click(menu.opener.index)
        if (step === 'choose-icon' && menu.state === 'icons' && menu.current === q.previous)
          return click(menu.options.find((o) => o.icon === e.icon).index)
        if (
          (step === 'close-icons' && menu.state === 'icons' && menu.current === e.icon) ||
          (step === 'close-menu' && menu.state === 'context')
        )
          return sky.press_key({ window, key: 'Escape' })
        throw Error('Unexpected page editor or menu')
      })
      const p = result.after,
        m = p.pageMenu
      let move
      if (step === 'create') {
        const at = p.editingPageOffset,
          initial = p.fields?.pageName?.value
        if (
          p.file === q.file &&
          p.page &&
          p.page !== a.page &&
          !q.ids.includes(p.page) &&
          Number.isInteger(at) &&
          at >= 0 &&
          at <= q.order.length &&
          same(q.order, names(p)) &&
          !p.fields.name &&
          !p.pageMenu &&
          plain.safeParse(initial).success &&
          !q.order.includes(e.name ?? initial)
        ) {
          e.pageId = p.page
          e.position = at
          e.original = initial
          e.name ??= initial
          q.order.splice(at, 0, initial)
          q.ids.splice(at, 0, p.page)
          move = e.name === initial ? 'commit-name' : 'stage-name'
        }
      } else if (p.file === q.file && p.page === e.pageId) {
        if (step === 'select' && matchList(p)) move = afterSelect()
        if (step === 'open-name' && matchEditor(p, e.original)) move = 'stage-name'
        if (step === 'stage-name' && matchEditor(p, e.name)) move = 'commit-name'
        if (step === 'commit-name') {
          q.order[i] = e.name
          if (matchList(p)) {
            bindings.restoreIds(p, q.ids)
            move = afterName()
          }
        }
        if (['open-menu', 'reopen-menu'].includes(step) && m?.state === 'context') {
          q.menu = m.opener.identity
          move = step === 'open-menu' ? 'read-icon' : 'verify-icon'
        }
        if (
          ['read-icon', 'verify-icon'].includes(step) &&
          m?.state === 'icons' &&
          m.opener.identity === q.menu
        ) {
          if (step === 'read-icon') q.previous = m.current
          if (m.current === e.icon) move = 'close-icons'
          else if (step === 'read-icon') move = 'choose-icon'
        }
        if (step === 'choose-icon' && matchList(p)) move = 'reopen-menu'
        if (step === 'close-icons' && m?.state === 'context' && m.opener.identity === q.menu)
          move = 'close-menu'
        if (['close-icons', 'close-menu'].includes(step) && matchList(p)) move = 'done'
      }
      if (!move)
        return {
          ...result,
          finished: true,
          verified: false,
          step,
          completed: q.done,
          target: e,
          warning:
            'Page state changed or could not be verified. An edit may have applied. Inspect before retrying.',
        }
      if (move === 'done') {
        q.done.push({
          pageId: e.pageId,
          name: q.order[i],
          ...(e.icon !== undefined && { icon: e.icon, previousIcon: q.previous }),
        })
        if (++q.pos === q.entries.length)
          return {
            ...result,
            finished: true,
            verified: true,
            completed: q.done,
            ...(e.create && { pageId: e.pageId, name: e.name, created: true }),
          }
        move = 'select'
      }
      plan = q
      q.step = move
      q.revision = p.revision
      return { ...result, step, finished: false, ...next(p) }
    },
  )
}
