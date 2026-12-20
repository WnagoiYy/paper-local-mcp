import { z } from 'zod'
import { fileTarget, resourceSearch, registerResourceEditing } from './workspace-resources.mjs'
import { resourceSurface, registerResourceActions } from './resource-actions.mjs'
import { registerArchive } from './resource-archive.mjs'
import { registerMove } from './resource-move.mjs'

// Electron exposes the web areas of background tabs too. Split them before
// looking for controls. Their DOM order does not indicate the active tab.
export function activeSurface(tree) {
  const title = tree.match(/^Window: "(.*)", App: Paper\.exe\.\s*$/m)?.[1]
  const sections = [
    ...tree.matchAll(
      /^[ \t]*\d+ document \([^)]*\) (.*?) Value: https:\/\/app\.paper\.design(\/\S*) ID: RootWebArea\r?$/gm,
    ),
  ]
  if (!sections.length) throw Error('Paper document unavailable')
  const areas = sections.map((m, i) => ({
    title: m[1],
    path: m[2],
    tree: tree.slice(m.index, sections[i + 1]?.index).split('Document text: ```')[0],
  }))
  const appBar = areas.find((s) => s.path === '/www/desktop/app-bar')
  const tabs = appBar
    ? [...appBar.tree.matchAll(/^[ \t]*(\d+) text \([^)]*\) (.+)$/gm)].map((m) => ({
        index: Number(m[1]),
        name: m[2],
      }))
    : []
  const editors = areas.filter((s) => s.path.startsWith('/file/'))
  if (title === 'Dashboard') {
    if (editors.some((e) => e.title === 'Dashboard · Paper'))
      throw Error('Dashboard tab title is ambiguous')
    const current = areas.filter(
      (s) =>
        /^\/(?:files|archive)?\/?(?:\?.*)?$/.test(s.path) &&
        /^(Recents|Files|Archive) · Paper$/.test(s.title),
    )
    if (current.length !== 1)
      throw Error('Dashboard view unavailable or ambiguous. Recheck the current tab.')
    return { dashboard: dashboardInfo(current[0]), tabs }
  }
  const current = editors.filter(
    (s) => !title || s.title === title + ' · Paper' || s.title === title,
  )
  if (current.length !== 1 || (!title && sections.length > 1))
    throw Error('Active Paper file unavailable or ambiguous. Inspect the window before proceeding.')
  return { tree: current[0].tree, title: title ?? current[0].title.replace(/ · Paper$/, ''), tabs }
}

function dashboardInfo(area) {
  const rows = area.tree
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+ /.test(l))
  const view = area.title.split(' · ')[0]
  const search = resourceSearch(rows)
  if (search?.open)
    return {
      view,
      search,
      links: {},
      actions: {},
      resources: search.results,
      complete: false,
      empty: false,
    }
  const links = {},
    actions = {},
    resources = []
  const start = rows.findIndex((l) => l.endsWith(') ' + view) && /^\d+ text /.test(l))
  if (start < 0) throw Error('Dashboard is still loading')
  for (const row of rows.slice(0, start)) {
    const m = row.match(
      /^(\d+) hyperlink \([^)]*\) (Recents|Files|Archive) Value: https:\/\/app\.paper\.design\/(files|archive)?$/,
    )
    if (m && { Recents: '', Files: 'files', Archive: 'archive' }[m[2]] === (m[3] ?? ''))
      links[m[2]] = Number(m[1])
  }
  for (const row of rows.slice(start)) {
    const layout = row.match(/^(\d+) button \([^)]*\) (Grid|List) view$/)
    if (layout) actions[layout[2].toLowerCase()] = Number(layout[1])
    const m = row.match(/^(\d+) button \([^)]*\) New (folder|file) ID: /)
    if (m) actions[m[2]] = Number(m[1])
  }
  const main = rows.slice(start + 1)
  const surface = resourceSurface(rows, start)
  const menu = main.some((l) => /^\d+ menu \(/.test(l))
  const list = ['Name', 'Edited', 'Created', 'Created by'].every((label) =>
    main.some((l) => /^\d+ button /.test(l) && l.endsWith(') ' + label)),
  )
  for (const [i, row] of main.entries()) {
    const m = row.match(/^(\d+) text \([^)]*\) (.+)$/)
    if (list) {
      if (!m || !/^\d+ image /.test(main[i - 1]) || !/^\d+ group /.test(main[i - 2])) continue
      const values = main.slice(i + 1, i + 3).map((l) => l.match(/^\d+ text \([^)]*\) (.+)$/)?.[1])
      if (m[2] === 'Scratchpad' && main[i + 2]?.endsWith(' Your permanent draft'))
        resources.push({ type: 'scratchpad', name: m[2], index: Number(m[1]) })
      else if (values.length === 2 && values.every(Boolean))
        resources.push({
          type: main[i - 1].endsWith(') Folder') ? 'folder' : 'file',
          name: m[2],
          index: Number(m[1]),
          edited: values[0],
          created: values[1],
        })
      continue
    }
    const group = main[i - 1]?.match(/^\d+ group \([^)]*\)(?: (.+))?$/)
    if (!m || !group || (group[1] && !group[1].startsWith(m[2] + ' '))) continue
    const following = main.slice(i + 1, i + 6)
    const next = following.findIndex(
      (l, k) =>
        /^\d+ group \([^)]*\)$/.test(l) ||
        (/^\d+ group \([^)]*\) .+/.test(l) &&
          !l.includes(' ID: ') &&
          !/users? in this file/.test(l) &&
          /^\d+ text /.test(following[k + 1])),
    )
    const meta = following.slice(0, next < 0 ? undefined : next)
    const scratch = m[2] === 'Scratchpad' && meta.some((l) => l.endsWith(' Your permanent draft'))
    const edited = meta.find((l) => /^\d+ text \([^)]*\) Edited /.test(l))
    const folder = meta.some((l) =>
      /^\d+ (?:image \([^)]*\) Folder|text \([^)]*\) (?:Empty folder|\d+ (?:files?|items?)))$/.test(
        l,
      ),
    )
    if (scratch || edited || folder)
      resources.push({
        type: scratch ? 'scratchpad' : folder ? 'folder' : 'file',
        name: m[2],
        index: Number(m[1]),
        edited: edited?.replace(/^\d+ text \([^)]*\) Edited /, ''),
      })
  }
  return {
    view,
    search,
    ...surface,
    menu,
    layout: list ? 'list' : resources.length ? 'grid' : undefined,
    links,
    actions,
    resources,
    complete: false,
    empty: main.some((l) => / text \([^)]*\) No files yet$/.test(l)),
  }
}

export function registerWorkspace({ tool, guard, plain, read, act, sky, reviewed }) {
  const dashboardGuard = { revision: guard.revision, view: z.enum(['Recents', 'Files', 'Archive']) }
  const resources = registerResourceActions({ tool, guard, act, sky, plain, reviewed })
  registerArchive({ tool, guard, act, sky, plain, reviewed })
  registerMove({ tool, guard, act, sky, plain, reviewed })
  registerResourceEditing({ tool, guard, act, sky, plain, dashboardGuard, resources })
  const navigate = (a, resolve) =>
    act(a, (window, p) => {
      if (!p.dashboard || p.dashboard.menu || p.dashboard.view !== a.view)
        throw Error('Review the active dashboard again')
      const index = resolve(p.dashboard)
      if (!Number.isInteger(index)) throw Error('Resource or navigation target unavailable')
      return sky.click({ window, element_index: index })
    })
  tool(
    'show_dashboard',
    'Open the Paper dashboard tab from the current editor without closing the file.',
    { ...guard, page: plain.nullable() },
    (a) =>
      act(a, (window, p) => {
        const tab = p.tabs[0]
        if (
          tab?.name !== 'Dashboard' ||
          p.fields.name ||
          p.fields.pageName ||
          p.node?.textInEditor != null ||
          p.components.menuOpen
        )
          throw Error('Finish editing and check the Dashboard tab')
        return sky.click({ window, element_index: tab.index })
      }),
  )
  tool(
    'list_resources',
    'Observe visible tabs or Dashboard cards, list rows and search results. Verified tabs expose Paper IDs. Unique dashboard cards can have temporary dr1. IDs valid only for this session and view. To inspect archived rows navigate to Archive first.',
    {
      limit: z.number().int().positive().default(50),
      includeArchived: z.boolean().default(false),
      parentId: plain.optional(),
      query: plain.optional(),
    },
    async (a) => {
      if (a.parentId) throw Error('Folder IDs are unavailable on this surface')
      const state = await read()
      const openFiles = state.tabs.slice(1).map((t) => ({
        ...t,
        type: 'file',
        source: 'tab',
        open: true,
        active: !!state.file && state.file === t.id,
      }))
      const d = state.dashboard
      const archived = d?.view === 'Archive' && !d.search?.open
      const visible = d
        ? archived && !a.includeArchived
          ? []
          : d.resources.map((r) => ({
              ...r,
              ...(r.localId && { id: r.localId, idSource: 'temporary-card' }),
              source: d.search?.open ? 'search' : 'card',
              archived: d.search?.open ? undefined : archived,
              draft: r.type === 'scratchpad' ? true : undefined,
            }))
        : openFiles
      const matches = visible.filter(
        (r) => !a.query || r.name.toLowerCase().includes(a.query.toLowerCase()),
      )
      return {
        ...state,
        resources: matches.slice(0, a.limit),
        openFiles,
        truncated: matches.length > a.limit,
        scope: d?.search?.open ? 'search' : (d?.view ?? 'open files'),
        complete: false,
      }
    },
  )
  tool(
    'select_resource_layout',
    'Switch visible Dashboard rows between grid and list.',
    { ...dashboardGuard, layout: z.enum(['list', 'grid']) },
    (a) => navigate(a, (d) => d.actions[a.layout]),
  )
  tool(
    'select_resource_view',
    'Navigate to a visible Recents, Files or Archive view. No resources are changed.',
    { ...dashboardGuard, target: dashboardGuard.view },
    (a) => navigate(a, (d) => d.links[a.target]),
  )
  for (const kind of ['folder', 'file']) {
    const legacy = z
      .object({
        revision: guard.revision,
        view: z.literal('Files'),
        expectedButton: z.number().int(),
        createInCurrentTeam: z.literal(true),
      })
      .strict()
    tool(
      'create_' + kind,
      'Plan a team ' +
        kind +
        ' in Files. Optional name. Review the team before continuing. Legacy expectedButton with createInCurrentTeam immediately creates a shared resource.',
      {
        ...legacy.partial().shape,
        name: z
          .string()
          .max(2000)
          .regex(/^[^\x00-\x1f]*$/)
          .optional(),
        parentId: plain.optional(),
        ...(kind === 'file' && { cloneFileId: plain.optional() }),
      },
      (a) => {
        if (a.revision === undefined) return resources.create(kind, a)
        legacy.parse(a)
        return navigate(a, (d) =>
          d.actions[kind] === a.expectedButton ? a.expectedButton : undefined,
        )
      },
    )
  }
  tool(
    'open_file',
    'Open a file using fileId alone after list_resources. Use a temporary dr1. card reference or a verified open tab ID, path or URL. Check returned fileId and pageId before editing. Also accepts an exact visible row.',
    {
      revision: guard.revision.optional(),
      index: z.number().int().optional(),
      name: plain.optional(),
      source: z.enum(['tab', 'card', 'search']).optional(),
      fileId: plain.optional(),
      pageId: plain.optional(),
      view: dashboardGuard.view.optional(),
      doubleClick: z.boolean().default(true),
      file: plain.optional(),
      page: plain.nullable().optional(),
    },
    async (a) => {
      const local = a.fileId?.startsWith('dr1.')
      const target = a.fileId && !local ? fileTarget(a.fileId) : null
      if (a.fileId && a.revision === undefined) {
        const last = reviewed(),
          p = last?.parsed
        if (
          !last ||
          Date.now() - last.time > 45000 ||
          p.dashboard?.nameEditor ||
          p.dashboard?.ambiguousEditor ||
          p.dashboard?.menu ||
          p.dashboard?.search?.open ||
          p.resourceTitle?.editing ||
          a.file !== undefined ||
          a.page !== undefined ||
          a.view !== undefined ||
          a.source !== undefined ||
          a.index !== undefined ||
          a.name !== undefined
        )
          throw Error('Review list_resources before opening by ID')
        a = { ...a, revision: last.revision, file: p.file, page: p.page, view: p.dashboard?.view }
      }
      if (local) {
        const d = reviewed()?.parsed?.dashboard
        const row = d?.resources.find((r) => r.localId === a.fileId)
        if (
          !row ||
          row.type !== 'file' ||
          d.menu ||
          d.nameEditor ||
          d.ambiguousEditor ||
          d.search?.open ||
          d.view === 'Archive' ||
          a.source ||
          a.name ||
          a.index !== undefined ||
          a.pageId ||
          !a.doubleClick
        )
          throw Error('Review a unique file card in the current view')
        a = { ...a, index: row.index, name: row.name, source: 'card' }
      }
      if (target && (a.index !== undefined || a.name !== undefined || a.source !== undefined))
        throw Error('Use fileId or a visible row, not both')
      if (!target && (!a.source || a.index == null || !a.name || a.pageId))
        throw Error('Specify fileId or the exact visible row')
      let selected
      const result = await act(a, (window, p) => {
        if (
          p.dashboard
            ? p.dashboard.menu ||
              p.dashboard.ambiguousEditor ||
              p.dashboard.nameEditor ||
              p.dashboard.view !== a.view ||
              !!p.dashboard.search?.open !== (a.source === 'search')
            : p.fields.name ||
              p.fields.pageName ||
              p.node?.textInEditor != null ||
              p.components.menuOpen ||
              p.resourceTitle?.editing ||
              p.comments
        )
          throw Error('Check the active view first')
        const choices = ['card', 'search'].includes(a.source)
          ? p.dashboard?.resources
          : p.tabs.slice(1)
        selected = choices?.find((t) =>
          target ? t.id === target.id : t.index === a.index && t.name === a.name,
        )
        if (
          !selected ||
          (local && selected.localId !== a.fileId) ||
          selected.type === 'folder' ||
          (a.source === 'card' && p.dashboard.view === 'Archive')
        )
          throw Error('File card or tab changed')
        return sky.click({
          window,
          element_index: selected.index,
          click_count: a.source === 'card' && a.doubleClick ? 2 : 1,
        })
      })
      return {
        ...result,
        ...(result.after.file &&
          result.after.title === selected.name &&
          (!selected.id || result.after.file === selected.id) && {
            fileId: result.after.file,
            pageId: result.after.page,
            name: result.after.title,
            pages: result.after.pages,
            visibleRowCount: result.after.layers.length,
            url: 'https://app.paper.design/file/' + result.after.file,
          }),
        titleMatches: !!result.after.file && result.after.title === selected.name,
        idMatches: selected.id ? result.after.file === selected.id : undefined,
        requestedPage: a.pageId ?? target?.pageId,
        pagePreserved: selected.lastKnownPage
          ? result.after.file === selected.id && result.after.page === selected.lastKnownPage
          : undefined,
      }
    },
  )
}
