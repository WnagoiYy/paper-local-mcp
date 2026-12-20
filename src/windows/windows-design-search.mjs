import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { matchObserved, searchShape } from '../design/node-search.mjs'
import { blendModes, paintFilters } from '../design/paint.mjs'
import { observedStyle } from '../export/observed-markup.mjs'

export function instanceHeader(rows) {
  const detach = rows.filter((r) => r.role === 'Button' && r.name === 'Detach instance')
  if (detach.length !== 1) return
  const i = rows.indexOf(detach[0])
  const label = rows[i - 1]
  if (
    label?.role === 'Text' &&
    label.name.trim() &&
    rows[i + 1]?.role === 'Image' &&
    rows[i + 2]?.role === 'Button' &&
    rows[i + 2].name === 'Layout' &&
    rows[i + 3]?.role === 'Text' &&
    rows[i + 3].name === 'Layout'
  )
    return label.name
}

// UIA names can contain arbitrary text. Keep the native roles separate and
// only interpret inspector sections after the end of the layer list.
export function inspectorExtras(rows, fields = {}) {
  const props = {}
  const coordinates = {}
  for (const axis of ['X', 'Y']) {
    const matches = rows.flatMap((r, i) =>
      r.role === 'Text' && r.name === axis ? [rows[i + 1]] : [],
    )
    if (
      matches.length === 1 &&
      matches[0]?.role === 'Edit' &&
      /^-?\d+(?:\.\d+)?$/.test(matches[0].value)
    ) {
      props[axis.toLowerCase()] = matches[0].value
      coordinates[axis.toLowerCase()] = matches[0]
    }
  }
  const x = rows.indexOf(coordinates.x)
  if (
    x >= 2 &&
    rows.indexOf(coordinates.y) === x + 3 &&
    rows[x - 2].role === 'Group' &&
    rows[x + 1].role === 'Group' &&
    coordinates.x.name === '' &&
    coordinates.y.name === ''
  )
    Object.assign(fields, coordinates)
  const sections = (role, label) => {
    const indices = rows.flatMap((r, i) => (r.role === role && r.name === label ? [i] : []))
    if (indices.length !== 1) return []
    const list = rows.slice(indices[0] + 1)
    const stop = list.findIndex(
      (r) =>
        ['Text', 'CheckBox', 'Menu', 'Window'].includes(r.role) ||
        (r.role === 'Button' && r.name === 'Font style'),
    )
    const content = stop < 0 ? list : list.slice(0, stop)
    return content.length > 60 ? [] : content
  }
  const boxes = (list) => list.filter((r) => r.role === 'ComboBox')
  const number = (r) => /^\d+(\.\d+)?$/.test(r?.value)
  const paint = boxes(sections('Text', 'Fill'))
  const hex = paint.filter((r) => !r.name && /^[a-f\d]{6}$/i.test(r.value))
  const alpha = paint.filter((r) => r.name === 'Color opacity')
  const fonts = boxes(sections('Button', 'Font style'))
  if (fonts.length === 3 && number(fonts[0])) {
    props.fontSize = fonts[0].value
    fields.fontSize = fonts[0]
    if (number(fonts[1])) fields.lineHeight = fonts[1]
    if (number(fonts[1])) props.lineHeight = fonts[1].value
    if (/^-?\d+(\.\d+)?%$/.test(fonts[2].value)) props.tracking = fonts[2].value
  }
  if (
    hex.length === 1 &&
    paint.length === 1 + alpha.length &&
    alpha.length <= 1 &&
    (!alpha.length ||
      (/^\d+(\.\d+)?%?$/.test(alpha[0].value) && parseFloat(alpha[0].value) <= 100)) &&
    (props.fontSize || !rows.some((r) => r.role === 'Button' && r.name === 'Font style'))
  ) {
    props.fill = hex[0].value
    fields.fill = hex[0]
    if (alpha.length) fields.fillOpacity = alpha[0]
    if (alpha.length) props.fillOpacity = alpha[0].value
  }
  const radius = boxes(sections('Text', 'Radius'))
  if (radius.length === 1 && number(radius[0])) {
    props.borderRadius = radius[0].value
    fields.borderRadius = radius[0]
  }
  const flex = sections('Text', 'Flex')
  const buttons = (list, name) => list.filter((r) => r.role === 'Button' && r.name === name)
  const clip = rows.filter((r) => r.role === 'CheckBox' && /^Clip content(?:\s|$)/.test(r.name))
  if (clip.length === 1 && typeof clip[0].toggled === 'boolean') {
    props.clipContent = clip[0].toggled
    fields.overflow = clip[0]
  }
  const blending = sections('Text', 'Blending')
  const modes = blending.filter((r) => r.role === 'Button' && r.name)
  if (modes.length === 1 && boxes(blending).length === 1 && boxes(blending)[0].name === 'Opacity') {
    const mode = modes[0].name.toLowerCase().replaceAll(' ', '-')
    if (blendModes.includes(mode)) props.mixBlendMode = mode
  }
  if (buttons(flex, 'Remove flex').length === 1) {
    const row = buttons(flex, 'Flex row')
    const column = buttons(flex, 'Flex column')
    if (row.length === 1 && column.length === 1) {
      if (row[0].toggled === true && column[0].toggled === false) props.flexDirection = 'row'
      if (row[0].toggled === false && column[0].toggled === true) props.flexDirection = 'column'
      if (props.flexDirection) {
        fields.flexRow = row[0]
        fields.flexColumn = column[0]
      }
    }
  }
  const spacing = boxes(flex)
  if (
    flex.some((r) => r.role === 'Button' && r.name === 'Remove flex') &&
    spacing.length === 3 &&
    spacing.every(number)
  ) {
    ;[props.gap, props.paddingX, props.paddingY] = spacing.map((r) => r.value)
    ;[fields.gap, fields.paddingX, fields.paddingY] = spacing
  }
  return props
}

export function computed(props) {
  const styles = observedStyle(props, true)
  for (const axis of ['width', 'height']) if (props[axis] === 'Fit') styles[axis] = 'fit-content'
  if (props.flexDirection)
    Object.assign(styles, { display: 'flex', flexDirection: props.flexDirection })
  if (props.clipContent === true) styles.overflow = 'hidden'
  if (/^\d+(?:\.\d+)?$/.test(props.opacity)) styles.opacity = Number(props.opacity) / 100
  return styles
}
export const rowId = z.string().regex(/^wr1\.[0-9a-f-]{36}$/)
export const rowIds = z.array(rowId).min(1).max(100)
const fail = (message) => {
  throw Error(message)
}
function response(fileId, pageId, nodes, scope, coverage) {
  return { fileId, pageId, nodes, total: nodes.length, complete: false, scope, coverage }
}
export function windowsSearch({ now, inspect, selection, textInfo }) {
  let batch
  function clear() {
    batch = undefined
  }
  function catalog(s) {
    if (
      batch &&
      batch.stamp === s.stamp &&
      batch.until > now() &&
      batch.fileId === s.data.fileId &&
      batch.pageId === s.data.pageId
    )
      return batch
    const items = [],
      byId = new Map(),
      parents = new Map(),
      children = new Map()
    for (const [position, r] of s.layerRows.entries()) {
      const id = 'wr1.' + randomUUID()
      const item = { id, nodeId: id, name: r.name, position, readOnly: true }
      items.push(item)
      byId.set(id, item)
      if (!s.structured) continue
      const parent = parents.get(r.treeParent)
      if (parent) {
        item.parentId = parent.id
        children.get(parent.id).push(item)
      }
      parents.set(r.key, item)
      children.set(id, [])
    }
    batch = {
      items,
      byId,
      children,
      structured: s.structured,
      stamp: s.stamp,
      fileId: s.data.fileId,
      pageId: s.data.pageId,
      until: now() + 45000,
    }
    return batch
  }
  async function tree(a, summary, s, pos) {
    const roots = s ? [catalog(s).items[pos]] : (await rows(a)).nodes
    const b = batch
    if (!b?.structured)
      fail('Hierarchy unavailable. The visible sidebar has no verified tree structure.')
    let remaining = 500
    function visit(item, depth) {
      if (--remaining < 0) fail('Request fewer roots or a shallower tree')
      const children = b.children.get(item.id)
      return {
        ...item,
        observedChildCount: children.length,
        complete: false,
        ...(depth > 0
          ? { children: children.map((child) => visit(child, depth - 1)) }
          : { depthLimited: children.length > 0 }),
      }
    }
    const results = roots.map((r, i) => ({
      ...visit(r, summary ? (a.depth ?? 3) : 1),
      requestedNodeId: a.nodeIds[i],
    }))
    return {
      fileId: b.fileId,
      pageId: b.pageId,
      complete: false,
      expiresAt: b.until,
      scope:
        'Visible UIA tree edges only. Empty children do not rule out hidden or collapsed rows.',
      ...(summary ? { summaries: results, depth: a.depth ?? 3 } : { parents: results }),
    }
  }
  async function rows(a) {
    const b = batch
    if (!b || b.fileId !== a.fileId || now() >= b.until || !a.nodeIds.every((id) => b.byId.has(id)))
      fail('Repeat the visible layer search before reading these rows')
    const s = await inspect()
    if (
      b.stamp !== s.stamp ||
      s.data.fileId !== b.fileId ||
      s.data.pageId !== b.pageId ||
      now() >= b.until
    ) {
      clear()
      fail('Visible layer list or selection changed. Search again.')
    }
    return {
      fileId: b.fileId,
      pageId: b.pageId,
      complete: false,
      nodes: a.nodeIds.map((id) => b.byId.get(id)),
    }
  }
  async function find(a) {
    if (a.componentId !== undefined) fail('The Windows inspector cannot verify component identity')
    const filter = !!a.filters?.length
    if (a.textValue === undefined && !filter && a.namePattern === undefined)
      fail('Supply filters, textValue or namePattern')
    const query = { ...a, filters: paintFilters(a.filters) }
    if (a.textValue !== undefined || a.nodeId?.startsWith('wt1.')) {
      const data = await textInfo(a)
      if (!a.nodeId && a.pageId && data.pageId !== a.pageId) fail('Wrong page')
      const text = data.nodes[0].textContent
      if (filter && !data.styles) fail('Text and inspector identity could not be confirmed')
      if (a.namePattern !== undefined && !data.name) fail('Selected layer name unavailable')
      const hit = matchObserved(query, { text, styles: data.styles, name: data.name })
      return response(
        a.fileId,
        data.pageId,
        hit ? [{ id: data.nodeId, name: data.name, componentType: 'Text', ...hit }] : [],
        'Fully selected text editor only',
        { readText: 1, inspected: data.styles ? 1 : 0 },
      )
    }
    if (a.nodeId?.startsWith('wr1.')) {
      if (filter) fail('Visible row references do not prove styles')
      const data = await rows({ fileId: a.fileId, nodeIds: [a.nodeId] })
      const row = data.nodes[0]
      const scope = [row],
        nodes = []
      let total = 0
      for (const item of scope) {
        scope.push(...(batch.children.get(item.id) ?? []))
        const hit = matchObserved(query, item)
        if (!hit) continue
        total++
        if (nodes.length < 100) nodes.push({ ...item, ...hit })
      }
      return {
        ...response(
          a.fileId,
          data.pageId,
          nodes,
          batch.structured
            ? 'Root and visible tree descendants only.'
            : 'Visible row only. Descendants unknown.',
          { rows: scope.length, inspected: 0 },
        ),
        total,
        truncated: total > nodes.length,
        expiresAt: batch.until,
      }
    }
    if (filter || a.nodeId) {
      const { s, ref } = await selection(a)
      if (!a.nodeId && a.pageId && s.data.pageId !== a.pageId) fail('Wrong page')
      const name = s.selectedName
      if (a.namePattern !== undefined && name === undefined) fail('Selected layer name unavailable')
      const hit = matchObserved(query, { name, styles: computed(s.data.props) })
      return response(
        a.fileId,
        s.data.pageId,
        hit ? [{ id: ref.id, name, expiresAt: ref.deadline, ...hit }] : [],
        'Current inspector only. Other rows and descendants not scanned.',
        { rows: s.data.visibleLayerNames.length, inspected: 1 },
      )
    }
    const s = await inspect()
    if (s.data.fileId !== a.fileId || (a.pageId && a.pageId !== s.data.pageId))
      fail('Wrong file or page')
    if (!s.sidebar) fail('Open the visible page and layer lists')
    const items = []
    const view = catalog(s)
    let total = 0
    for (const row of view.items) {
      const hit = matchObserved(query, row)
      if (!hit) continue
      total++
      if (items.length >= 100) continue
      items.push({ ...row, ...hit })
    }
    return {
      ...response(
        a.fileId,
        s.data.pageId,
        items,
        'Visible layer names only. No text or style inference.',
        { rows: s.data.visibleLayerNames.length, inspected: 0 },
      ),
      total,
      truncated: total > items.length,
      expiresAt: batch.until,
    }
  }
  return { clear, rows, find, catalog, tree }
}
export function findSchema(fileId, pageId) {
  return {
    ...searchShape,
    fileId,
    pageId: pageId.optional(),
    nodeId: z
      .string()
      .regex(/^(?:wd1|wr1|wt1)\.[0-9a-f-]{36}$/)
      .optional(),
    componentId: z.string().optional(),
  }
}
