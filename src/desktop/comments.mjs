import { z } from 'zod'
import { registerCommentQueries } from './comment-query.mjs'
import { reviewRows } from './comment-thread.mjs'

const allowedInputs = new Set([
  'close_comments',
  'open_comment_filter',
  'select_comment_filter',
  'search_comments',
  'continue_comments',
  'continue_comment_status',
  'bind_comment_thread',
])
export function guardCommentMode(p, name, args) {
  // Pressing Return while the composer is focused may submit a message.
  if (p?.comments && args.revision != null && !allowedInputs.has(name))
    throw Error('Close Comments before sending design commands')
}

// Only match the Comments sidebar after the editor toolbar, never canvas
// text or a layer called Comments. No message composition or state changes.
export function commentPanel(lines) {
  const toolbar = lines.findIndex((l) => /^\d+ button \([^)]*\) Comment ID: /.test(l))
  const header = lines.findIndex((l, i) => i > toolbar && /^\d+ text \([^)]*\) Comments$/.test(l))
  if (toolbar < 0 || header < 0) return
  const end = lines.findIndex(
    (l, i) =>
      i > header &&
      (/^\d+ group \([^)]*\) Pan canvas$/.test(l) || /^\d+ (?:document|pane) /.test(l)),
  )
  const rows = lines.slice(header + 1, end < 0 ? undefined : end)
  const toggle = rows.findIndex((l) => /^\d+ button \([^)]*\) Show resolved comments ID: /.test(l))
  if (toggle < 0) return
  const top = rows.slice(0, toggle)
  const searches = top.filter((l) =>
    /^\d+ text field \([^)]*\) \(settable, string\) Search Description: Search(?: Value: .*)?$/.test(
      l,
    ),
  )
  const search = searches[0]
  const invalid = { unavailable: true, complete: false }
  if (
    searches.length !== 1 ||
    rows.filter((l) => /^\d+ button \([^)]*\) Show resolved comments ID: /.test(l)).length !== 1
  )
    return invalid
  const filters = {}
  let active, sortControl
  for (const l of top) {
    const order = l.match(
      /^(\d+) combo box \([^)]*\) \(settable, string\) Value: (newest-first|oldest-first|by-page) ID: \S+$/,
    )
    const field = l.match(
      /^(\d+) combo box \([^)]*\) \(settable, string\) Filter comments by (author|page) Value: (.+) ID: \S+$/,
    )
    if (order) {
      if (sortControl) return invalid
      sortControl = { index: Number(order[1]), value: order[2] }
      active = 'sort'
    } else if (field) {
      active = field[2]
      if (filters[active]) return invalid
      filters[active] = { index: Number(field[1]), value: field[3] }
    } else if (/^\d+ combo box /.test(l)) active = undefined
    const item = l.match(/^(\d+) list item \([^)]*\) \(selectable\) (.+?)(?: ID: \S+)?$/)
    if (item && active) {
      const control = active === 'sort' ? sortControl : filters[active]
      ;(control.options ??= []).push({ index: Number(item[1]), name: item[2] })
    }
  }
  if (!filters.author || !filters.page) return invalid
  const labels = rows.slice(toggle + 1).flatMap((l) => {
    const m = l.match(
      /^(\d+) (?:text|list item|button) \([^)]*\) (?:\(selectable\) )?(.+?)(?: ID: \S+)?$/,
    )
    return m && !m[2].startsWith('ID: ') ? [{ index: Number(m[1]), label: m[2] }] : []
  })
  const message =
    labels.length === 1 &&
    rows.slice(toggle + 1).some((l) => l.startsWith(labels[0].index + ' text (')) &&
    !rows
      .slice(toggle + 1)
      .some((l) => /^\d+ (?:text field|list item|button|hyperlink|window) /.test(l))
      ? labels[0].label
      : null
  const empty =
    message === 'Click anywhere on the canvas to place a new comment'
      ? 'empty-view'
      : message === 'No comments match your filters'
        ? 'no-matches'
        : null
  return {
    filters,
    search: {
      index: parseInt(search),
      value: search.replace(
        /^\d+ text field \([^)]*\) \(settable, string\) Search Description: Search(?: Value: )?/,
        '',
      ),
    },
    sort: sortControl?.value,
    sortControl,
    empty,
    visibleRows: empty ? [] : labels,
    ...(!empty && end >= 0 && reviewRows(rows.slice(toggle + 1), lines)),
    includesResolved: null,
    complete: false,
  }
}
function opened(p) {
  if (!p.comments) throw Error('Open the Comments panel and check the window')
  if (p.comments.unavailable) throw Error('Ambiguous Comments panel. Close it before proceeding.')
  return p.comments
}
export function registerComments({ tool, guard, act, read, sky, plain, reviewed }) {
  const filter = z.enum(['author', 'page'])
  tool(
    'open_comments',
    'Open the Comments sidebar. This changes the canvas tool to Comment. Do not click the canvas. Return with close_comments.',
    guard,
    (a) =>
      act(a, (window, p) => {
        if (
          p.comments ||
          p.node?.textInEditor != null ||
          p.fields.name ||
          p.fields.pageName ||
          p.components.menuOpen ||
          !p.controls.comment
        )
          throw Error('Finish editing or inspect the existing panel')
        return sky.click({ window, element_index: p.controls.comment })
      }),
  )
  tool('close_comments', 'Return to Move without posting or changing a thread.', guard, (a) =>
    act(a, (window, p) => {
      if (!p.comments) throw Error('Open Comments first')
      if (!p.controls.move) throw Error('Move tool unavailable')
      return sky.click({ window, element_index: p.controls.move })
    }),
  )
  tool(
    'open_comment_filter',
    'Open the author or page dropdown to inspect the current options.',
    { ...guard, filter, expected: plain },
    (a) =>
      act(a, (window, p) => {
        const c = opened(p)
        const target = c.filters[a.filter]
        if (
          target.value !== a.expected ||
          c.sortControl?.options ||
          Object.values(c.filters).some((v) => v.options)
        )
          throw Error('Check the active filters')
        return sky.click({ window, element_index: target.index })
      }),
  )
  tool(
    'select_comment_filter',
    'Choose an observed author or page option by its current index and name.',
    { ...guard, filter, index: z.number().int(), name: plain },
    (a) =>
      act(a, (window, p) => {
        const item = opened(p).filters[a.filter].options?.find(
          (r) => r.index === a.index && r.name === a.name,
        )
        if (!item) throw Error('Recheck the filter options')
        return sky.click({ window, element_index: item.index })
      }),
  )
  const query = z
    .string()
    .max(200)
    .regex(/^[^\x00-\x1f]*$/)
  tool(
    'search_comments',
    'Set only the comment search field. Use an empty query to restore a blank search and check the resulting view.',
    { ...guard, expected: query, query },
    (a) =>
      act(a, (window, p) => {
        const c = opened(p)
        if (
          c.search.value !== a.expected ||
          c.sortControl?.options ||
          Object.values(c.filters).some((v) => v.options)
        )
          throw Error('Review current search and filters')
        return sky.set_value({ window, element_index: c.search.index, value: a.query })
      }),
  )
  registerCommentQueries({ tool, guard, act, read, sky, plain, opened, query, reviewed })
}
