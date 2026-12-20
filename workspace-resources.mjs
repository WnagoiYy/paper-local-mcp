import { z } from 'zod'
import { randomUUID } from 'node:crypto'

// Titles alone are not identifiers. Only associate a tab with a file after
// observing the active editor's own address in this window and session.
export function resourceSession() {
  const known = new Map()
  let cards = new Map()
  return function observe(p) {
    const d = p.dashboard
    const visible = new Map()
    if (d && !d.menu && !d.search?.open && !d.nameEditor && !d.ambiguousEditor) {
      for (const row of d.resources) {
        if (
          row.type === 'scratchpad' ||
          d.resources.filter((r) => r.name === row.name).length !== 1
        )
          continue
        // UI indexes survive a read, but not necessarily a menu, layout or view change.
        const key = JSON.stringify([
          d.team,
          d.view,
          d.parentId,
          d.layout,
          row.type,
          row.index,
          row.name,
          row.created,
        ])
        row.localId = cards.get(key) ?? 'dr1.' + randomUUID()
        visible.set(key, row.localId)
      }
    }
    cards = visible
    const tabs = p.tabs?.[0]?.name === 'Dashboard' ? p.tabs.slice(1) : []
    for (const [index, entry] of known) {
      if (
        !tabs.some((t) => t.index === index && t.name === entry.name) ||
        tabs.filter((t) => t.name === entry.name).length !== 1
      )
        known.delete(index)
    }
    const current = tabs.filter((t) => t.name === p.title)
    if (p.file && current.length === 1) {
      for (const [index, entry] of known) if (entry.id === p.file) known.delete(index)
      known.set(current[0].index, { id: p.file, name: p.title, page: p.page })
    }
    for (const t of tabs) {
      const entry = known.get(t.index)
      if (entry)
        Object.assign(t, {
          id: entry.id,
          url: 'https://app.paper.design/file/' + entry.id,
          lastKnownPage: entry.page,
        })
    }
  }
}

export function fileTarget(value) {
  const match = value.match(
    /^(?:(?:https:\/\/app\.paper\.design)?\/file\/([\w-]+)(?:\/([\w-]+))?\/?|([\w-]+))$/,
  )
  if (!match) throw Error('Expected a Paper file ID, /file/ path or app.paper.design file URL')
  return { id: match[1] ?? match[3], pageId: match[2] }
}

export function resourceTitle(lines, title) {
  const headers = lines.flatMap((line, i) =>
    /^\d+ tab item \([^)]*\) (?:\(selectable\) )?Design ID: /.test(line) ? [i] : [],
  )
  if (headers.length !== 1) return
  const i = headers[0]
  if (
    !/^\d+ tab \([^)]*\)$/.test(lines[i - 1]) ||
    !/^\d+ image \([^)]*\)$/.test(lines[i - 2]) ||
    !/^\d+ button \([^)]*\) ID: base-ui-/.test(lines[i - 3])
  )
    return
  const row = lines[i - 4] ?? ''
  const button = row.match(/^(\d+) button \([^)]*\) (.+)$/)
  if (button && button[2] === title)
    return { index: Number(button[1]), name: title, editing: false }
  const field = row.match(/^(\d+) text field \([^)]*\) \(settable, string\)(?: Value: (.*))?$/)
  if (field) return { index: Number(field[1]), name: field[2] ?? '', editing: true }
}

export function resourceSearch(rows) {
  const field = rows
    .map((l) =>
      l.match(
        /^(\d+) combo box \([^)]*\) \(settable, string\) Search Description: Search(?: Value: (.*))? ID: base-ui-\S+$/,
      ),
    )
    .filter(Boolean)
  if (field.length !== 1) return
  const open = rows.filter((l) => /^\d+ button \([^)]*\) Dismiss$/.test(l)).length === 2
  const results = []
  if (open)
    for (const row of rows) {
      const item = row.match(
        /^(\d+) list item \([^)]*\) \(selectable\) (.+) Edited ([^ ]+ ago|just now) ID: base-ui-\S+$/,
      )
      if (item)
        results.push({ index: Number(item[1]), type: 'file', name: item[2], edited: item[3] })
    }
  return {
    index: Number(field[0][1]),
    query: field[0][2] ?? '',
    open,
    results,
    noResults: open && rows.some((l) => /^\d+ text \([^)]*\) No results$/.test(l)),
  }
}

export function guardResourceEditing(p, name, a) {
  if (
    [
      'continue_resource',
      'cancel_resource_operation',
      'continue_archive',
      'continue_move',
    ].includes(name)
  )
    return
  if (a.revision == null) return
  if (p?.dashboard?.nameEditor || p?.dashboard?.menu || p?.dashboard?.ambiguousEditor)
    throw Error('Close the resource editor or menu first')
  if (
    p?.resourceTitle?.editing &&
    !['rename_resource', 'commit_resource_name', 'cancel_resource_name'].includes(name)
  )
    throw Error('Finish or cancel the file title editor first')
  if (
    p?.dashboard?.search?.open &&
    !['search_resources', 'close_resource_search', 'open_file'].includes(name)
  )
    throw Error('Close the file search first')
}

export function registerResourceEditing({
  tool,
  guard,
  act,
  sky,
  plain,
  dashboardGuard,
  resources,
}) {
  const fileGuard = { ...guard, page: plain.nullable(), resourceId: plain }
  const name = z
    .string()
    .max(2000)
    .regex(/^[^\x00-\x1f]*$/)
  let pending
  const ensureFile = (p, a, editing) => {
    if (
      p.file !== a.resourceId ||
      p.resourceTitle?.editing !== editing ||
      p.fields.name ||
      p.fields.pageName ||
      p.components.menuOpen ||
      p.node?.textInEditor != null
    )
      throw Error('Inspect the active file ID, title and editing mode')
  }
  tool(
    'begin_rename_resource',
    'Focus the active file title. Check resourceTitle before editing.',
    { ...fileGuard, expectedName: name },
    async (a) => {
      pending = undefined
      const result = await act(a, (window, p) => {
        ensureFile(p, a, false)
        if (p.title !== a.expectedName) throw Error('File name changed')
        return sky.click({ window, element_index: p.resourceTitle.index })
      })
      const p = result.after
      if (
        p.file === a.resourceId &&
        p.title === a.expectedName &&
        p.resourceTitle?.editing &&
        p.resourceTitle.name === a.expectedName
      )
        pending = { file: p.file, page: p.page, old: p.title, index: p.resourceTitle.index }
      return { ...result, editorReady: !!pending }
    },
  )
  tool(
    'rename_resource',
    'Use resourceId and name to plan an active file or unique dashboard card rename. Review each continue_resource step. Legacy file/page/revision stages a title after begin_rename_resource.',
    { ...z.object(fileGuard).partial().shape, resourceId: plain, name },
    async (a) => {
      if (a.revision == null) {
        if (a.file !== undefined || a.page !== undefined)
          throw Error('Use resourceId and name only')
        return resources.rename(a)
      }
      const value = Array.from(a.name.trim()).slice(0, 500).join('').trimEnd()
      const original = pending?.old
      const unchanged = !value || value === original
      const result = await act(a, (window, p) => {
        ensureFile(p, a, true)
        if (
          !pending ||
          pending.file !== p.file ||
          pending.page !== p.page ||
          pending.old !== p.title ||
          pending.index !== p.resourceTitle.index ||
          p.resourceTitle.name !== pending.old
        )
          throw Error('Reopen the original title before editing')
        if (unchanged) {
          pending = undefined
          return sky.press_key({ window, key: 'Escape' })
        }
        return sky.set_value({ window, element_index: p.resourceTitle.index, value })
      })
      const p = result.after
      if (unchanged)
        return {
          ...result,
          staged: false,
          unchanged:
            p.file === a.resourceId && p.resourceTitle?.editing === false && p.title === original,
          name: p.title,
          type: 'file',
        }
      const staged =
        p.file === pending.file &&
        p.page === pending.page &&
        p.title === pending.old &&
        p.resourceTitle?.editing === true &&
        p.resourceTitle.index === pending.index &&
        p.resourceTitle.name === value
      if (staged) pending.value = value
      return { ...result, staged }
    },
  )
  tool(
    'commit_resource_name',
    'Submit the reviewed file name to Paper. May change a shared file. A matching visible title does not guarantee server persistence.',
    { ...fileGuard, name, confirmRename: z.literal(true) },
    async (a) => {
      const result = await act(a, (window, p) => {
        ensureFile(p, a, true)
        if (
          !pending?.value ||
          pending.file !== p.file ||
          pending.page !== p.page ||
          pending.old !== p.title ||
          pending.value !== a.name ||
          p.resourceTitle.index !== pending.index ||
          p.resourceTitle.name !== a.name
        )
          throw Error('File or reviewed title changed')
        pending = undefined
        return sky.press_key({ window, key: 'Return' })
      })
      const p = result.after
      return {
        ...result,
        titleMatches:
          p.file === a.resourceId && p.title === a.name && p.resourceTitle?.editing === false,
      }
    },
  )
  tool(
    'cancel_resource_name',
    'Escape from the active file title editor without submitting.',
    fileGuard,
    async (a) => {
      const result = await act(a, (window, p) => {
        ensureFile(p, a, true)
        pending = undefined
        return sky.press_key({ window, key: 'Escape' })
      })
      return {
        ...result,
        editorClosed:
          result.after.file === a.resourceId && result.after.resourceTitle?.editing === false,
      }
    },
  )
  tool(
    'search_resources',
    'Set the native dashboard Search box. Empty query shows recent results. Search may omit files. Read list_resources again after loading.',
    {
      ...dashboardGuard,
      query: z
        .string()
        .max(240)
        .regex(/^[^\x00-\x1f]*$/),
    },
    (a) =>
      act(a, (window, p) => {
        const d = p.dashboard
        if (d?.view !== a.view || !d.search || d.menu)
          throw Error('Review the dashboard Search box')
        if (!d.search.open && a.query === d.search.query)
          return sky.click({ window, element_index: d.search.index })
        return sky.set_value({ window, element_index: d.search.index, value: a.query })
      }),
  )
  tool(
    'close_resource_search',
    'Close Dashboard Search. Paper may keep your query.',
    dashboardGuard,
    (a) =>
      act(a, (window, p) => {
        if (p.dashboard?.view !== a.view || !p.dashboard.search?.open)
          throw Error('Search is not open')
        return sky.press_key({ window, key: 'Escape' })
      }),
  )
}
