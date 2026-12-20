import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const check = (ok, why) => {
  if (!ok) throw Error(why)
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const normalize = (s) =>
  Array.from((s ?? '').trim())
    .slice(0, 500)
    .join('')
    .trimEnd()
const fingerprint = (rows) =>
  rows
    .map((r) => [r.type, r.name, r.created ?? null])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
const names = (d, except) => fingerprint(d.resources.filter((r) => r !== except))
const idle = (d) => d && !d.search?.open && !d.menu && !d.nameEditor && !d.ambiguousEditor
const safeTitle = (p) =>
  p.file &&
  !p.fields.name &&
  !p.fields.pageName &&
  !p.components.menuOpen &&
  !p.comments &&
  p.node?.textInEditor == null &&
  p.resourceTitle
const commands = new Map([
  ['Rename', 'rename'],
  ['Duplicate', 'duplicate'],
  ['Archive', 'archive'],
  ['Unarchive', 'unarchive'],
  ['Restore', 'unarchive'],
  ['Move to…', 'move'],
])

// A native context menu replaces the cards, so inspect only the one menu
// following the active dashboard heading. Static text can be a disabled item.
export function resourceSurface(rows, start) {
  const before = rows.slice(0, start),
    main = rows.slice(start + 1),
    out = {}
  const nav = before.findIndex((l) =>
    /^\d+ hyperlink \([^)]*\) Files Value: https:\/\/app\.paper\.design\/files$/.test(l),
  )
  const label = before[nav - 2]?.match(/^\d+ text \([^)]*\) (.+)$/)?.[1]
  const button = before[nav - 4]?.match(/^\d+ button \([^)]*\) (.+) ID: \S+$/)?.[1]
  if (
    label &&
    label === button &&
    /^\d+ image /.test(before[nav - 3]) &&
    /^\d+ button /.test(before[nav - 1])
  )
    out.team = label
  const menus = main.filter((l) => /^\d+ menu \(/.test(l))
  // A target label is only actionable inside a separate, explicitly titled
  // Move to submenu. Never infer a destination from a plain menu item.
  if (menus.length === 2) {
    const parent = menus[0].match(/^\d+ menu \([^)]*\) ID: (\S+)$/)
    const picker = menus[1].match(/^\d+ menu \([^)]*\) Move to… ID: (\S+)$/)
    const pos = main.indexOf(menus[1])
    const triggers = main
      .slice(main.indexOf(menus[0]) + 1, pos)
      .map((l) => l.match(/^(\d+) menu item \([^)]*\) Move to… ID: (\S+)$/))
      .filter(Boolean)
    const entries = main
      .slice(pos + 1)
      .map((l) => l.match(/^(\d+) menu item \([^)]*\) (.+?) ID: (\S+)$/))
      .filter(Boolean)
    if (
      parent &&
      picker &&
      parent[1] !== picker[1] &&
      triggers.length === 1 &&
      entries.length &&
      new Set(entries.map((m) => m[1])).size === entries.length &&
      new Set(entries.map((m) => m[3])).size === entries.length
    )
      out.moveMenu = {
        parent: parent[1],
        trigger: triggers[0][2],
        identity: picker[1],
        options: entries.map((m) => ({ index: Number(m[1]), name: m[2], identity: m[3] })),
      }
  }
  if (menus.length === 1) {
    const menu = menus[0].match(/^(\d+) menu \([^)]*\) ID: (\S+)$/)
    if (!menu) return out
    const items = main
      .slice(main.indexOf(menus[0]) + 1)
      .map((l) => l.match(/^(\d+) menu item \([^)]*\) (.+?) ID: (\S+)$/))
      .filter(Boolean)
    const available = {}
    for (const [title, op] of commands) {
      const hits = items.filter((m) => m[2] === title)
      if (hits.length > 1 || (hits.length && available[op])) return out
      if (hits.length === 1) available[op] = { index: Number(hits[0][1]), identity: hits[0][3] }
    }
    if (Object.keys(available).length && new Set(items.map((m) => m[1])).size === items.length)
      out.resourceMenu = { identity: menu[2], commands: available }
  }
  const fields = main.filter((l) => /^\d+ text field \(/.test(l))
  if (fields.length) {
    const pos = main.indexOf(fields[0]),
      m = fields[0].match(/^(\d+) text field \([^)]*\) \(settable, string\)(?: Value: (.*))?$/)
    const previous = main[pos - 1]
    if (
      !menus.length &&
      fields.length === 1 &&
      m &&
      (/^\d+ group \(/.test(previous) ||
        (/^\d+ image \(/.test(previous) && /^\d+ group \(/.test(main[pos - 2])))
    )
      out.nameEditor = { index: Number(m[1]), value: m[2] ?? '' }
    else out.ambiguousEditor = true
  }
  return out
}
const summary = (j) => ({
  operation: j.operation,
  type: j.kind,
  name: j.name,
  previousName: j.original,
  team: j.team,
  resourceId: j.target,
  ...(j.op === 'create' || j.op === 'duplicate'
    ? { warning: 'The next step immediately creates a shared resource in this team.' }
    : {}),
  ...(j.op === 'commit-name'
    ? { warning: 'The next step submits the displayed name to Paper.' }
    : {}),
  next: j.op,
  continueWith: { jobId: j.id, revision: j.revision, step: j.op },
})
function verified(j, p, row) {
  return {
    name: row?.name ?? p.title,
    type: j.kind,
    finished: true,
    verified: true,
    persisted: false,
    ...(row
      ? { id: row.localId, idSource: 'temporary-card' }
      : { id: p.file, url: 'https://app.paper.design/file/' + p.file, idSource: 'document' }),
    ...(j.operation === 'create' && { created: true }),
  }
}
function locate(d, id) {
  const found = d.resources.filter((r) => r.localId === id && r.type !== 'scratchpad')
  check(found.length === 1, 'Use the temporary ID of a unique card in the current list')
  return found[0]
}
function titleField(p, j) {
  check(
    safeTitle(p) &&
      p.file === j.file &&
      p.page === j.page &&
      p.title === j.original &&
      p.resourceTitle.editing,
    'The file title editor changed',
  )
  return { index: p.resourceTitle.index, value: p.resourceTitle.name }
}
function dashboardField(d, j) {
  check(
    d &&
      d.view === j.view &&
      d.team === j.team &&
      !d.menu &&
      !d.search?.open &&
      d.nameEditor &&
      same(names(d), j.others),
    'Cannot verify the dashboard name editor and surrounding resources',
  )
  return d.nameEditor
}
function activeField(p, j) {
  const field = j.file ? titleField(p, j) : dashboardField(p.dashboard, j)
  check(field.index === j.editor, 'The active name field changed')
  return field
}
function updateStep(j, p) {
  const d = p.dashboard
  switch (j.op) {
    case 'card-menu': {
      const action = j.operation === 'create' ? 'duplicate' : 'rename'
      check(
        d?.view === j.view && d.team === j.team && d.menu && d.resourceMenu?.commands[action],
        'Expected a matching resource menu',
      )
      j.menu = d.resourceMenu
      j.op = action
      break
    }
    case 'duplicate':
    case 'create': {
      if (p.file) {
        check(
          j.kind === 'file' &&
            safeTitle(p) &&
            !p.resourceTitle.editing &&
            p.title === p.resourceTitle.name &&
            !j.openIds.includes(p.file) &&
            p.tabs.length === j.tabs.length + 1 &&
            j.tabs.every((t) => p.tabs.some((r) => r.index === t.index && r.name === t.name)) &&
            p.tabs.some((r) => r.id === p.file && !j.tabs.some((t) => t.index === r.index)),
          'A newly opened file was not uniquely identified',
        )
        j.file = p.file
        j.page = p.page
        j.original = p.title
        if (!j.name || j.name === p.title) return verified(j, p)
        j.op = 'open-title'
        break
      }
      const f = dashboardField(d, j)
      j.editor = f.index
      j.original = f.value
      j.name ||= f.value
      check(j.name && normalize(j.name) === j.name, 'Review the generated resource name')
      j.op = j.name === j.original ? 'commit-name' : 'stage-name'
      break
    }
    case 'rename':
    case 'open-title': {
      const f = j.file ? titleField(p, j) : dashboardField(d, j)
      check(f.value === j.original, 'Unexpected original resource name')
      j.editor = f.index
      j.op = 'stage-name'
      break
    }
    case 'stage-name':
      check(activeField(p, j).value === j.name, 'Staged name was not retained')
      j.op = 'commit-name'
      break
    case 'commit-name': {
      if (j.file) {
        check(
          safeTitle(p) &&
            p.file === j.file &&
            p.page === j.page &&
            p.title === j.name &&
            p.resourceTitle.name === j.name &&
            !p.resourceTitle.editing,
          'Submitted file title is not yet verified',
        )
        return verified(j, p)
      }
      check(idle(d) && d.view === j.view && d.team === j.team, 'Dashboard changed after submit')
      const matches = d.resources.filter((r) => r.name === j.name && r.type === j.kind)
      check(
        matches.length === 1 && matches[0].localId && same(names(d, matches[0]), j.others),
        'Resulting resource list is uncertain',
      )
      return verified(j, p, matches[0])
    }
  }
}
export function registerResourceActions({ tool, guard, act, sky, plain, reviewed }) {
  let pending
  function observe() {
    pending = undefined
    const last = reviewed()
    check(last && Date.now() - last.time <= 45000, 'Read list_resources first')
    return last
  }
  function prepare(last, spec) {
    const d = last.parsed.dashboard
    pending = { id: randomUUID(), revision: last.revision, team: d?.team, view: d?.view, ...spec }
    return { prepared: true, applied: false, finished: false, ...summary(pending) }
  }
  function rename({ resourceId, name }) {
    const last = observe(),
      p = last.parsed,
      d = p.dashboard,
      value = normalize(name)
    let row
    if (d) {
      check(idle(d) && d.view !== 'Archive', 'Review the file browser with menus closed')
      row = locate(d, resourceId)
    } else
      check(
        safeTitle(p) &&
          !p.resourceTitle.editing &&
          p.title === p.resourceTitle.name &&
          resourceId === p.file,
        'Use the active document ID or the temporary ID of a current card',
      )
    const original = row?.name ?? p.title,
      kind = row?.type ?? 'file'
    if (!value || value === original)
      return {
        verified: true,
        finished: true,
        unchanged: true,
        applied: false,
        name: original,
        type: kind,
        id: resourceId,
      }
    check(
      !d?.resources.some((r) => r.name === value) &&
        value !== 'Dashboard' &&
        !p.tabs.some((t) => t.name === value),
      'Choose a unique name in this view',
    )
    return prepare(last, {
      operation: 'rename',
      target: resourceId,
      kind,
      name: value,
      original,
      ...(row
        ? { op: 'card-menu', others: names(d, row) }
        : { op: 'open-title', file: p.file, page: p.page }),
    })
  }
  function create(kind, a) {
    const last = observe(),
      p = last.parsed,
      d = p.dashboard
    check(
      a.view === undefined && a.expectedButton === undefined && a.createInCurrentTeam === undefined,
      'Do not mix legacy creation controls and a plan',
    )
    check(
      idle(d) && d.view === 'Files' && d.team && d.actions[kind] && (d.empty || d.resources.length),
      'Inspect the active team in Files with menus closed',
    )
    check(!a.parentId, 'Creation in an unverified parent folder is unavailable')
    const name = normalize(a.name)
    check(
      !name || (!d.resources.some((r) => r.name === name) && !p.tabs.some((t) => t.name === name)),
      'Choose a unique name',
    )
    if (a.cloneFileId)
      check(
        kind === 'file' && locate(d, a.cloneFileId).type === 'file',
        'Review the source file first',
      )
    return prepare(last, {
      operation: 'create',
      kind,
      name,
      op: a.cloneFileId ? 'card-menu' : 'create',
      target: a.cloneFileId,
      button: d.actions[kind],
      others: names(d),
      tabs: p.tabs.map(({ index, name }) => ({ index, name })),
      openIds: p.tabs.map((t) => t.id).filter(Boolean),
    })
  }
  tool(
    'continue_resource',
    'One previously reviewed file or folder step. Creation and duplication are immediate and require confirmTeam. Submit only after checking the new name and passing confirmName. A failure may leave a new resource. Do not retry blindly.',
    {
      revision: guard.revision,
      jobId: z.string().uuid(),
      step: z.enum([
        'create',
        'card-menu',
        'duplicate',
        'rename',
        'open-title',
        'stage-name',
        'commit-name',
      ]),
      confirmTeam: plain.optional(),
      confirmName: z.string().max(2000).optional(),
    },
    async (a) => {
      const j = pending
      check(
        j && a.jobId === j.id && a.revision === j.revision && a.step === j.op,
        'Review the current resource plan',
      )
      const creating = ['create', 'duplicate'].includes(j.op),
        committing = j.op === 'commit-name'
      check(
        creating ? a.confirmTeam === j.team : a.confirmTeam === undefined,
        'Confirm the displayed team only at creation',
      )
      check(
        committing ? a.confirmName === j.name : a.confirmName === undefined,
        'Confirm the exact staged name only at submit',
      )
      pending = undefined
      const result = await act({ ...a, file: j.file, page: j.page }, (window, p) => {
        const d = p.dashboard
        const click = (index, extra = {}) => sky.click({ window, element_index: index, ...extra })
        if (!j.file)
          check(d?.view === j.view && d.team === j.team && !d.search?.open, 'Team or view changed')
        if (j.op === 'create') {
          check(
            idle(d) && d.actions[j.kind] === j.button && same(names(d), j.others),
            'New resource button or list changed',
          )
          return click(j.button)
        }
        if (j.op === 'card-menu') {
          check(idle(d), 'Close existing menus first')
          const row = locate(d, j.target)
          return click(row.index, { mouse_button: 'right' })
        }
        if (['duplicate', 'rename'].includes(j.op)) {
          check(d.menu && same(d.resourceMenu, j.menu), 'Resource menu changed')
          return click(j.menu.commands[j.op].index)
        }
        if (j.op === 'open-title') {
          check(
            safeTitle(p) &&
              p.title === j.original &&
              !p.resourceTitle.editing &&
              p.resourceTitle.name === j.original,
            'Title changed',
          )
          return click(p.resourceTitle.index)
        }
        const field = activeField(p, j)
        if (j.op === 'stage-name') {
          check(field.value === j.original, 'Original name changed')
          return sky.set_value({ window, element_index: field.index, value: j.name })
        }
        check(field.value === a.confirmName, 'Staged name changed')
        return sky.press_key({ window, key: 'Return' })
      })
      const p = result.after
      try {
        const done = updateStep(j, p)
        if (done) return { ...result, ...done }
        j.revision = p.revision
        pending = j
        return { ...result, finished: false, ...summary(j) }
      } catch (error) {
        return {
          ...result,
          stopped: true,
          reason: error.message,
          mayHaveApplied:
            creating || committing || (j.operation === 'create' && j.op !== 'card-menu'),
          warning: 'Inspect the current team, file and editor. Do not replay the preceding input.',
        }
      }
    },
  )
  tool(
    'cancel_resource_operation',
    'Dismiss the visible resource menu or title editor with Escape. This never undoes a creation or an already submitted change.',
    { revision: guard.revision },
    async (a) => {
      const last = reviewed(),
        p = last?.parsed,
        d = p?.dashboard
      check(
        last &&
          a.revision === last.revision &&
          (d?.resourceMenu || d?.moveMenu || d?.nameEditor || p.resourceTitle?.editing),
        'Review the open resource editor or menu first',
      )
      pending = undefined
      const r = await act({ ...a, file: p.file, page: p.page }, (window) =>
        sky.press_key({ window, key: 'Escape' }),
      )
      return {
        ...r,
        closed: d
          ? idle(r.after.dashboard) && r.after.dashboard.view === d.view
          : r.after.file === p.file && r.after.resourceTitle?.editing === false,
      }
    },
  )
  return { rename, create }
}
