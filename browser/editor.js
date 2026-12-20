// Passed as a function to chrome.scripting in the isolated extension world.
// No application objects, page scripts, stored account data or network requests.
export async function editorOperation({ path, method, args = {}, sessionId }) {
  function checkPage() {
    const route = location.pathname.match(/^\/file\/([\w-]+)\/([\w-]+)(?:\/|$)/)
    if (
      location.origin !== 'https://app.paper.design' ||
      !route ||
      path !== '/file/' + route[1] + '/' + route[2] ||
      window !== window.top ||
      document.visibilityState !== 'visible'
    )
      throw Error('Reopen the paired Paper page')
    return { fileId: route[1], pageId: route[2] }
  }
  const page = checkPage()
  const root = document.getElementById('root')
  if (!root) throw Error('Paper editor unavailable')
  const editing = globalThis.__paperLocalEditing
  const old = editing?.sessionId === sessionId ? editing?.current : undefined
  if (editing && (method === 'get_selection' || method === 'set_text_content'))
    editing.current = null
  const active = document.activeElement
  const el = active?.closest(
    '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]',
  )
  // Text writes must consume their one-shot revision even on a mismatched file.
  if (method !== 'set_text_content' && args.fileId !== undefined && args.fileId !== page.fileId)
    throw Error('Wrong file')
  if (args.pageId !== undefined && args.pageId !== page.pageId) throw Error('Wrong page')
  if (
    [
      'get_basic_info',
      'get_children',
      'get_tree_summary',
      'find_nodes',
      'rendered_subtree',
    ].includes(method) ||
    args.nodeIds ||
    (method === 'get_selection' && !el)
  ) {
    // Rebuild on demand. Never use a DOM id, label, indentation or sibling order as a node id.
    const selector = '[data-paper-node-id],[data-node-id]'
    const elements = [...root.querySelectorAll(selector)].filter(
      (el) => !el.closest('aside,nav,form,dialog,[role=dialog],[role=tree],[role=toolbar]'),
    )
    const base = {
      ...page,
      complete: false,
      scope: 'Rendered DOM markers only. Unmounted layers and unmarked ancestors are unknown.',
    }
    const unavailable = () => {
      if (method === 'get_selection')
        return { ...base, nodeIds: [], nodes: [], selectionVerified: false, readOnly: true }
      if (method === 'get_basic_info')
        return { ...base, title: document.title, hierarchyAvailable: false }
      throw Error('No unambiguous rendered node hierarchy on this page')
    }
    if (!elements.length || elements.length > 8192) return unavailable()
    const nodes = new Map(),
      byElement = new Map(),
      roots = []
    for (const el of elements) {
      const ids = ['data-paper-node-id', 'data-node-id']
        .map((k) => el.getAttribute(k))
        .filter((v) => v !== null)
      const id = ids[0]
      if (!/^[\w.@%\[\]-]{1,256}$/.test(id) || ids.some((v) => v !== id) || nodes.has(id))
        return unavailable()
      const parent = byElement.get(el.parentElement?.closest(selector))
      const declared = el.getAttribute('data-parent-id')
      if (parent && declared !== null && declared !== parent.id) return unavailable()
      const name = (
        el.getAttribute('data-layer-name') ??
        el.getAttribute('layer-name') ??
        el.getAttribute('aria-label') ??
        ''
      ).slice(0, 200)
      const row = { id, name, parentId: parent?.id ?? (declared || null), children: [], el }
      nodes.set(id, row)
      byElement.set(el, row)
    }
    for (const row of nodes.values()) {
      if (!row.parentId) roots.push(row)
      else {
        const parent = nodes.get(row.parentId)
        if (!parent) return unavailable()
        parent.children.push(row)
      }
    }
    // Every marker has at most one parent. Cycles are unreachable from any root.
    const reachable = [...roots]
    for (const row of reachable) reachable.push(...row.children)
    if (reachable.length !== nodes.size) return unavailable()
    function textOf(r) {
      if (
        r.children.length ||
        (!r.el.matches('[data-text-color-fill],[data-paper-text-block]') &&
          !r.el.querySelector('[data-paper-text-block]'))
      )
        return
      if (r.el.querySelector('input,textarea,select,[contenteditable=true]')) return
      return (r.el.innerText ?? r.el.textContent ?? '').replaceAll('\u00a0', ' ')
    }
    const info = (r) => ({
      id: r.id,
      nodeId: r.id,
      name: r.name,
      parentId: r.parentId,
      observedChildCount: r.children.length,
      ...(textOf(r) !== undefined && { componentType: 'Text' }),
      readOnly: true,
    })
    if (method === 'get_selection') {
      const selected = [...nodes.values()].filter(
        ({ el }) =>
          el.matches('[aria-selected=true],[data-selected=true]') &&
          !el.closest('[hidden],[aria-hidden=true],[inert]') &&
          el.getClientRects().length &&
          getComputedStyle(el).visibility === 'visible',
      )
      if (!selected.length) return unavailable()
      if (selected.length > 100) throw Error('Select at most 100 rendered nodes')
      return {
        ...base,
        selectionVerified: true,
        readOnly: true,
        nodeIds: selected.map((r) => r.id),
        nodes: selected.map(info),
        scope: 'Explicit selection attributes on visible marked layers only.',
      }
    }
    if (method === 'get_basic_info')
      return {
        ...base,
        title: document.title,
        hierarchyAvailable: true,
        roots: roots.slice(0, 100).map(info),
        truncated: roots.length > 100,
        observedNodeCount: nodes.size,
      }
    function lookup(id) {
      const row = nodes.get(id)
      if (!row) throw Error('Node is not rendered on this page')
      return row
    }
    if (method === 'find_nodes') {
      const start = args.nodeId ? lookup(args.nodeId) : null
      const scope = start ? [start] : [...roots]
      for (const row of scope) scope.push(...row.children)
      const pattern = args.textValue?.toLowerCase().split('*')
      function matchesText(value) {
        if (!pattern) return true
        if (value === undefined) return false
        const text = value.toLowerCase()
        if (pattern.length === 1) return text === pattern[0]
        if (!text.startsWith(pattern[0]) || !text.endsWith(pattern.at(-1))) return false
        let pos = pattern[0].length
        for (const part of pattern.slice(1, -1)) {
          const i = text.indexOf(part, pos)
          if (i < 0) return false
          pos = i + part.length
        }
        return pos <= text.length - pattern.at(-1).length
      }
      const matches = scope.filter(
        (r) =>
          (!args.name || r.name.toLowerCase().includes(args.name.toLowerCase())) &&
          matchesText(pattern ? textOf(r) : undefined),
      )
      return {
        ...base,
        nodes: matches
          .slice(0, 100)
          .map((r) => ({ ...info(r), textContent: textOf(r)?.slice(0, 200) })),
        total: matches.length,
        truncated: matches.length > 100,
      }
    }
    if (method === 'rendered_subtree') {
      const rows = []
      function collect(r, parentId, depth) {
        if (rows.length >= 200 || depth > 40) throw Error('Select a smaller rendered branch')
        const el = r.el
        const css = getComputedStyle(el)
        const text = textOf(r)
        const style = {}
        function take(names) {
          for (const key of names.split(' ')) if (css[key]) style[key] = css[key]
        }
        take('display width height boxSizing')
        if (css.position !== 'static') {
          take('position')
          if (css.position === 'absolute' || css.position === 'relative') take('left top')
        }
        if (css.display.includes('flex'))
          take('flexDirection flexWrap justifyContent alignItems rowGap columnGap')
        if (css.flexShrink !== '1') take('flexShrink')
        if (css.flexGrow !== '0') take('flexGrow')
        if (css.alignSelf !== 'auto') take('alignSelf')
        if (css.transform !== 'none') take('transform transformOrigin')
        if (css.borderStyle !== 'none') take('border')
        if (css.backgroundColor !== 'rgba(0, 0, 0, 0)') take('backgroundColor')
        if (css.overflow !== 'visible') take('overflow')
        if (css.opacity !== '1') take('opacity')
        if (css.boxShadow !== 'none') take('boxShadow')
        for (const k of ['padding', 'margin', 'borderRadius']) if (css[k] !== '0px') take(k)
        if (text !== undefined)
          take(
            'fontFamily fontSize fontWeight fontStyle lineHeight letterSpacing textAlign whiteSpace color textDecoration',
          )
        const asset =
          css.backgroundImage !== 'none' ||
          el.matches('img,svg,video,canvas,[data-has-image]') ||
          [...el.querySelectorAll('img,svg,video,canvas')].some(
            (media) => media.closest(selector) === el,
          )
        rows.push({ id: r.id, name: r.name, parentId, text, style, asset })
        for (const child of r.children) collect(child, r.id, depth + 1)
      }
      collect(lookup(args.nodeId), null, 0)
      return { ...page, rows }
    }
    const targets = args.nodeIds.map(lookup)
    if (method === 'get_node_info')
      return {
        ...base,
        nodes: targets.map((r) => {
          const text = textOf(r)
          return {
            ...info(r),
            textContent: text?.slice(0, 16384),
            textTruncated: (text?.length ?? 0) > 16384,
          }
        }),
      }
    if (method === 'get_computed_styles')
      return {
        ...base,
        nodes: targets.map((r) => {
          const styles = getComputedStyle(r.el)
          return {
            nodeId: r.id,
            styles: Object.fromEntries(
              [
                'display',
                'width',
                'height',
                'color',
                'backgroundColor',
                'fontSize',
                'fontFamily',
                'fontWeight',
                'opacity',
                'borderRadius',
                'gap',
                'padding',
              ].map((k) => [k, styles[k].slice(0, 256)]),
            ),
          }
        }),
      }
    const summary = method === 'get_tree_summary'
    let budget = 200
    function visit(row, depth) {
      if (--budget < 0) throw Error('Request fewer roots or a shallower tree')
      return {
        ...info(row),
        ...(depth
          ? { children: row.children.map((r) => visit(r, depth - 1)) }
          : { depthLimited: !!row.children.length }),
      }
    }
    return {
      ...base,
      [summary ? 'summaries' : 'parents']: targets.map((r) => visit(r, summary ? args.depth : 1)),
    }
  }
  const selection = window.getSelection()
  const inside = () =>
    selection?.rangeCount === 1 &&
    el.contains(selection.anchorNode) &&
    el.contains(selection.focusNode)
  if (
    !el ||
    !root.contains(el) ||
    !el.isContentEditable ||
    el.closest(
      'aside,form,nav,dialog,[role=dialog],[role=search],[aria-disabled=true],[aria-readonly=true],[inert],[hidden],[aria-hidden=true]',
    ) ||
    !el.getClientRects().length ||
    !inside()
  )
    throw Error('Enter a visible canvas text editor and select its text in Paper')
  if (!globalThis.__paperLocalEditing || globalThis.__paperLocalEditing.sessionId !== sessionId)
    globalThis.__paperLocalEditing = { sessionId, refs: new WeakMap() }
  const state = globalThis.__paperLocalEditing
  if (!state.refs.has(el)) state.refs.set(el, crypto.randomUUID())
  const editorId = state.refs.get(el)
  function renderedTarget() {
    const selector = '[data-node-id],[data-paper-node-id]'
    const marker = el.closest(selector)
    if (!marker) return
    const id = marker.dataset.nodeId ?? marker.dataset.paperNodeId
    if (
      !root.contains(marker) ||
      !id ||
      !/^[\w.@%\[\]-]{1,256}$/.test(id) ||
      (marker.dataset.paperNodeId !== undefined && marker.dataset.paperNodeId !== id) ||
      marker.querySelector(selector) ||
      marker.closest('[role=tree],[role=toolbar]') ||
      marker.textContent !== el.textContent ||
      ![el, marker].some((e) => e.matches('[data-text-color-fill],[data-paper-text-block]'))
    )
      return
    const matches = [...root.querySelectorAll(selector)].filter(
      (e) => e.dataset.nodeId === id || e.dataset.paperNodeId === id,
    )
    if (matches.length === 1) return id
  }
  const renderedId = renderedTarget()
  const nodeId = renderedId ?? editorId
  const emptyEditor = () =>
    !el.childNodes.length || (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR')
  const visible = () => (emptyEditor() ? '' : el.innerText.replace(/\r\n?/g, '\n'))
  const plainEditor = () =>
    [...el.querySelectorAll('*')].every(
      (n) => ['BR', 'DIV', 'SPAN'].includes(n.tagName) && !n.attributes.length,
    )
  const rect = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const styles = Object.fromEntries(
    [
      'color',
      'fontFamily',
      'fontSize',
      'fontWeight',
      'fontStyle',
      'lineHeight',
      'letterSpacing',
      'textAlign',
      'whiteSpace',
    ].map((k) => [k, cs[k]]),
  )
  const text = visible()
  if (text.length > 16384) throw Error('This text layer exceeds the supported size')
  const selected = selection.toString().replace(/\r\n?/g, '\n')
  const snapshot = {
    ...page,
    nodeId,
    nodeIds: renderedId ? [renderedId] : [],
    renderedNodeVerified: !!renderedId,
    text,
    selected,
    plainEditor: plainEditor(),
    emptyEditor: emptyEditor(),
    styles,
    screenBounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    scope: renderedId
      ? 'Selected text editor matched to one rendered layer'
      : 'Active web text editor only',
  }
  if (method === 'get_selection') {
    const revision = crypto.randomUUID()
    state.current = {
      editorId,
      renderedId,
      path,
      nodeId,
      text,
      revision,
      selected,
      markup: plainEditor() ? el.innerHTML : null,
      range: selection.getRangeAt(0).cloneRange(),
      expires: Date.now() + 45000,
    }
    return { ...snapshot, revision }
  }
  if (method === 'get_node_info' || method === 'get_computed_styles') return snapshot
  if (method !== 'set_text_content') throw Error('Unknown operation')
  const implicit =
    args.useSelection === true &&
    !!renderedId &&
    args.fileId === page.fileId &&
    args.revision === undefined &&
    args.expected === undefined
  const live = selection.getRangeAt(0)
  if (
    !old ||
    old.path !== path ||
    old.editorId !== editorId ||
    old.renderedId !== renderedId ||
    old.nodeId !== nodeId ||
    (!implicit && old.revision !== args.revision) ||
    old.expires < Date.now() ||
    (args.fileId !== undefined && args.fileId !== page.fileId) ||
    nodeId !== args.nodeId ||
    (!implicit && args.expected !== text) ||
    old.text !== text ||
    old.selected !== selected ||
    !live.compareBoundaryPoints ||
    live.compareBoundaryPoints(Range.START_TO_START, old.range) !== 0 ||
    live.compareBoundaryPoints(Range.END_TO_END, old.range) !== 0
  )
    throw Error('Editor or selection changed. Read the selection again.')
  if (
    typeof args.text !== 'string' ||
    !args.text.trim() ||
    args.text.length > 4096 ||
    /[\x00-\x09\x0b-\x1f\x7f]/.test(args.text) ||
    args.text.split('\n').some((line) => !line.trim())
  )
    throw Error('Provide nonempty lines of plain text')
  const empty = emptyEditor() && text === '' && args.allowEmpty === true && !selected
  if (!empty && (!selected || selected !== text || live.collapsed))
    throw Error('Select the entire text of one layer before writing')
  if (!plainEditor() || old.markup !== el.innerHTML)
    throw Error('Use an unchanged plain text editor without styled or embedded content')
  if (args.text === text) return { ...page, changed: false, editorMatches: true, nodeId, text }
  let inputSeen = false
  const record = (e) => {
    if (
      e.target === el &&
      ['insertText', 'insertParagraph', 'insertLineBreak'].includes(e.inputType)
    )
      inputSeen = true
  }
  el.addEventListener('input', record, true)
  let accepted
  try {
    accepted = document.execCommand('insertText', false, args.text)
  } finally {
    el.removeEventListener('input', record, true)
  }
  await new Promise((resolve) => setTimeout(resolve, 180))
  checkPage()
  const actual = el.isConnected ? visible() : null
  const editorMatches =
    !!accepted && inputSeen && actual === args.text && renderedTarget() === renderedId
  return {
    ...page,
    nodeId,
    inputSeen,
    editorMatches,
    text: actual,
    persistence: 'unverified',
    next: editorMatches
      ? 'Exit and reopen the text layer to check persistence.'
      : 'Inspect the page. Do not retry automatically.',
  }
}
