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
  const formatting = method === 'update_styles'
  if (editing && (method === 'get_selection' || method === 'set_text_content' || formatting))
    editing.current = null
  const active = document.activeElement
  const el = active?.closest(
    '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]',
  )
  // Text writes must consume their one-shot revision even on a mismatched file.
  if (method !== 'set_text_content' && args.fileId !== undefined && args.fileId !== page.fileId)
    throw Error('Wrong file')
  if (args.pageId !== undefined && args.pageId !== page.pageId) throw Error('Wrong page')
  // Inline formatting can differ from the marked wrapper's own computed style.
  function appendRun(list, content, style) {
    const length = content.replace(/\n/g, '').length
    if (!length) return
    if (list.length && JSON.stringify(list.at(-1).style) === JSON.stringify(style))
      list.at(-1).length += length
    else list.push({ length, style: { ...style } })
  }
  function textStyles(layer, detail, base) {
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    let result,
      count = 0
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (++count > 512) return
      if (!node.data.length) continue
      const css = getComputedStyle(node.parentElement)
      const lines = new Set()
      for (let p = node.parentElement; p && layer.contains(p); p = p.parentElement) {
        for (const line of getComputedStyle(p).textDecorationLine.split(' '))
          if (line !== 'none') lines.add(line)
      }
      const run = {
        color: css.webkitTextFillColor || css.color,
        fontWeight: css.fontWeight,
        fontStyle: css.fontStyle,
        textDecoration: [...lines].sort().join(' ') || 'none',
      }
      if (base) {
        for (const k of ['fontSize', 'fontFamily', 'letterSpacing', 'lineHeight', 'textTransform'])
          if (css[k] !== base[k]) run[k] = css[k]
        if (run.color === base.color) delete run.color
        if (run.fontWeight === base.fontWeight) delete run.fontWeight
        if (run.fontStyle === base.fontStyle) delete run.fontStyle
        if (run.textDecoration === base.textDecorationLine) delete run.textDecoration
      }
      if (detail) appendRun(detail, node.data, run)
      if (base) {
        result = true
        continue
      }
      if (!result) result = run
      else for (const k of Object.keys(run)) if (result[k] !== run[k]) result[k] = 'mixed'
    }
    return result
  }
  function describeRuns(layer) {
    const inlineStyles = []
    const styles = textStyles(layer, inlineStyles)
    return { textStyles: styles, ...(styles && inlineStyles.length <= 64 && { inlineStyles }) }
  }
  function exportRuns(layer, text, css) {
    if (!text || !layer.childElementCount) return {}
    // Offsets in the visible text cannot be inferred from collapsed whitespace,
    // hidden descendants or text transformations.
    const flatten = (s) => s.replaceAll('\u00a0', ' ').replaceAll('\n', '')
    if (flatten(layer.textContent) !== flatten(text)) return { inlineOmitted: true }
    const spans = []
    if (!textStyles(layer, spans, css) || spans.length > 64) return { inlineOmitted: true }
    return spans.some((s) => Object.keys(s.style).length) ? { spans } : {}
  }
  if (
    [
      'get_basic_info',
      'get_tokens',
      'get_fill_image',
      'get_font_family_info',
      'get_children',
      'get_tree_summary',
      'find_nodes',
      'rendered_subtree',
      'raster_snapshot',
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
    function directAsset(el, css) {
      const background = css.backgroundImage
      const src = el instanceof HTMLImageElement ? el.currentSrc : ''
      const url = background === 'none' ? src : !src && background.match(/^url\("([^"]+)"\)$/)?.[1]
      if (
        !url ||
        !/^https:\/\/app\.paper\.design\/file-assets\/[\w-]+\/[\w-]+\.(png|webp|jpe?g)$/i.test(
          url,
        ) ||
        new URL(url).pathname.split('/')[2] !== page.fileId
      )
        return
      return url
    }
    if (method === 'get_fill_image') {
      const { el, id } = lookup(args.nodeId)
      const css = getComputedStyle(el)
      const url = directAsset(el, css)
      if (!url) throw Error('Select a node with one direct public Paper image from the same file')
      return {
        ...page,
        nodeId: id,
        originalUrl: url,
        layerWidth: css.width,
        layerHeight: css.height,
      }
    }
    if (method === 'get_font_family_info') {
      const normalize = (s) =>
        s
          .trim()
          .replace(/^(['"])(.*)\1$/, '$2')
          .normalize('NFC')
          .toLowerCase()
      const requested = new Map(args.familyNames.map((n) => [normalize(n), n]))
      const families = new Map(
        [...requested].map(([key, name]) => [
          key,
          { name, primaryCount: 0, fallbackCount: 0, exampleNodeIds: [], faces: [] },
        ]),
      )
      for (const row of nodes.values()) {
        if (textOf(row) === undefined) continue
        const stack =
          getComputedStyle(row.el).fontFamily.match(/"[^"]*"|'[^']*'|[^,\s][^,]*/g) ?? []
        for (const [i, family] of stack.entries()) {
          const entry = families.get(normalize(family))
          if (!entry) continue
          if (i === 0) entry.primaryCount++
          else entry.fallbackCount++
          if (entry.exampleNodeIds.length < 10) entry.exampleNodeIds.push(row.id)
        }
      }
      for (const face of document.fonts) {
        const entry = families.get(normalize(face.family))
        if (!entry || entry.faces.length >= 32) continue
        const descriptor = {
          style: face.style,
          weight: face.weight,
          stretch: face.stretch,
          status: face.status,
        }
        if (!entry.faces.some((x) => JSON.stringify(x) === JSON.stringify(descriptor)))
          entry.faces.push(descriptor)
      }
      return {
        ...base,
        families: [...families.values()],
        scope:
          'Rendered text CSS stacks and registered browser font faces. Individual glyph selection and unmounted layers are unknown.',
      }
    }
    function glob(query, value) {
      if (query === undefined) return true
      const pattern = query.toLowerCase().split('*')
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
    const tokenName = (raw) => '--' + raw.slice(4)
    const variable = /^--x-[a-zA-Z][a-zA-Z0-9_-]{0,120}$/
    if (method === 'get_tokens') {
      const families = [
        ['font-weight', 'fontWeight'],
        ['font-size', 'fontSize'],
        ['text', 'fontSize'],
        ['font', 'fontFamily'],
        ['color', 'color'],
        ['radius', 'radius'],
        ['spacing', 'spacing'],
        ['tracking', 'letterSpacing'],
        ['leading', 'lineHeight'],
        ['opacity', 'opacity'],
        ['breakpoint', 'breakpoint'],
        ['container', 'container'],
        ['shadow', 'shadow'],
      ]
      const found = new Map()
      let scanned = 0
      for (const { el, id } of nodes.values()) {
        if (
          !el.getAttributeNames().some((k) => k.startsWith('data-token-')) &&
          !el.getAttribute('style')?.includes('--x-')
        )
          continue
        const css = getComputedStyle(el)
        scanned++
        for (const raw of css) {
          if (!variable.test(raw)) continue
          const name = tokenName(raw)
          if (!glob(args.namePattern, name) && !glob(args.namePattern, raw)) continue
          const type =
            families.find(
              ([prefix]) => name === '--' + prefix || name.startsWith('--' + prefix + '-'),
            )?.[1] ?? 'unknown'
          if (args.types && !args.types.includes(type)) continue
          const value = css.getPropertyValue(raw).trim()
          if (!found.has(name)) found.set(name, { name, rawName: raw, type, values: new Map() })
          const values = found.get(name).values
          if (!value || value.length > 500 || /[;{}<>\\]|url\s*\(|@import|\/\*/i.test(value))
            continue
          if (!values.has(value)) values.set(value, { value, exampleNodeId: id, observations: 0 })
          values.get(value).observations++
        }
      }
      const tokens = [],
        unresolved = []
      for (const { values, ...entry } of found.values()) {
        if (values.size === 1) tokens.push({ ...entry, ...values.values().next().value })
        else
          unresolved.push({
            ...entry,
            reason: values.size ? 'multiple rendered values' : 'unsupported value',
            variants: [...values.values()].slice(0, 5),
          })
      }
      return {
        ...base,
        scanned,
        tokens,
        unresolved,
        scope:
          'Observed CSS variables on rendered Paper layers. Names omit the x- prefix. Values reflect rendered scopes, not a complete theme library.',
      }
    }
    const properties =
      'display position width height top left color background-color font-size font-family font-weight font-style text-align line-height letter-spacing opacity border-radius border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius gap row-gap column-gap padding padding-left padding-top padding-right padding-bottom margin flex-direction justify-content align-items border-color border-width box-shadow'.split(
        ' ',
      )
    const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
    function bindings(el, k) {
      const refs = el.style.getPropertyValue(k).matchAll(/var\(\s*(--x-[a-zA-Z0-9_-]+)/g)
      return [...new Set([...refs].map((m) => m[1]).filter((n) => variable.test(n)))]
    }
    if (method === 'find_nodes') {
      const start = args.nodeId ? lookup(args.nodeId) : null
      const scope = start ? [start] : [...roots]
      for (const row of scope) scope.push(...row.children)
      const filters = (args.filters ?? []).map((f) => ({
        keys: properties.filter((k) => glob(kebab(f.styleName ?? '*'), k)),
        value: f.styleValue ?? '*',
      }))
      const matches = []
      let total = 0
      for (const r of scope) {
        if (args.name && !r.name.toLowerCase().includes(args.name.toLowerCase())) continue
        if (
          !glob(args.namePattern, r.name) ||
          !glob(args.textValue, args.textValue !== undefined ? textOf(r) : undefined)
        )
          continue
        const matched = []
        const css = filters.length ? getComputedStyle(r.el) : null
        for (const { keys, value } of filters) {
          const key = keys.find(
            (k) =>
              glob(value, css.getPropertyValue(k)) ||
              bindings(r.el, k).some((raw) =>
                [raw, tokenName(raw)].some((n) => glob(value, n) || glob(value, 'var(' + n + ')')),
              ),
          )
          if (!key) break
          matched.push({
            styleName: key,
            styleValue: css.getPropertyValue(key).slice(0, 256),
            tokens: bindings(r.el, key).map(tokenName),
          })
        }
        if (matched.length !== filters.length) continue
        total++
        if (matches.length < 100)
          matches.push({ ...info(r), textContent: textOf(r)?.slice(0, 200), matched })
      }
      return {
        ...base,
        nodes: matches,
        total,
        truncated: total > matches.length,
      }
    }
    if (method === 'raster_snapshot') {
      const target = lookup(args.nodeId).el
      if (!target.getClientRects().length || getComputedStyle(target).visibility !== 'visible')
        throw Error('Choose a visible node')
      const properties = (
        'display position top left right bottom z-index box-sizing width height min-width min-height max-width max-height ' +
        'padding margin border-top border-right border-bottom border-left border-radius box-shadow opacity overflow-x overflow-y ' +
        'background-color background-image background-size background-repeat background-position background-clip background-origin ' +
        'flex-direction flex-wrap flex-grow flex-shrink flex-basis align-self align-items align-content justify-content gap order ' +
        'grid-template-columns grid-template-rows grid-column grid-row justify-self justify-items ' +
        'transform transform-origin translate rotate scale color font-family font-size font-weight font-style line-height ' +
        'letter-spacing word-spacing white-space text-align text-decoration text-transform text-shadow text-indent direction ' +
        'vertical-align overflow-wrap word-break text-overflow -webkit-text-fill-color -webkit-text-stroke filter clip-path isolation mix-blend-mode'
      ).split(' ')
      const rows = []
      function visit(el, parent, depth, textLayer) {
        if (rows.length >= 400 || depth > 48) throw Error('Select a smaller branch for rendering')
        if (el.nodeType === Node.TEXT_NODE) {
          if (!textLayer && el.data.trim()) throw Error('Unmarked text in render target')
          if (textLayer || el.data) rows.push({ parent, text: el.data })
          return
        }
        if (el.nodeType === Node.COMMENT_NODE) return
        const css = getComputedStyle(el)
        if (css.display === 'none') return
        if (
          !el.matches(
            'div,span,p,strong,em,b,i,u,s,br,section,article,header,footer,h1,h2,h3,h4,h5,h6',
          ) ||
          el.isContentEditable ||
          el.shadowRoot ||
          css.visibility !== 'visible' ||
          css.maskImage !== 'none' ||
          css.backdropFilter !== 'none' ||
          ['::before', '::after'].some(
            (p) => !['none', 'normal'].includes(getComputedStyle(el, p).content),
          )
        )
          throw Error('Unsupported embedded content or active editor in render target')
        const style = {}
        for (const k of properties) {
          const v = css.getPropertyValue(k)
          if (/url\s*\(|image-set\s*\(|paint\s*\(/i.test(v))
            throw Error('Image assets cannot be rendered offline')
          if (v) style[k] = v
        }
        const index = rows.push({ parent, br: el.localName === 'br', style }) - 1
        const marked = textLayer || el.matches('[data-text-color-fill],[data-paper-text-block]')
        for (const child of el.childNodes) visit(child, index, depth + 1, marked)
      }
      visit(target, null, 0, false)
      return { ...page, nodeId: args.nodeId, rows }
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
        const imageUrl =
          args.linkPublicImages && css.backgroundImage !== 'none' ? directAsset(el, css) : undefined
        if (imageUrl)
          take('backgroundPosition backgroundSize backgroundRepeat backgroundOrigin backgroundClip')
        const asset =
          (!imageUrl && (css.backgroundImage !== 'none' || el.matches('[data-has-image]'))) ||
          el.matches('img,svg,video,canvas') ||
          [...el.querySelectorAll('img,svg,video,canvas')].some(
            (media) => media.closest(selector) === el,
          )
        rows.push({
          id: r.id,
          name: r.name,
          parentId,
          text,
          style,
          asset,
          imageUrl,
          ...exportRuns(el, text, css),
        })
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
            editing:
              r.el.isContentEditable ||
              !!r.el.querySelector('[contenteditable]:not([contenteditable=false])'),
            textContent: text?.slice(0, 16384),
            ...(text !== undefined && describeRuns(r.el)),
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
            ...(textOf(r) !== undefined && { textStyles: textStyles(r.el) }),
            styles: Object.fromEntries(
              properties.map((k) => [
                k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()),
                styles.getPropertyValue(k).slice(0, 256),
              ]),
            ),
            tokenBindings: Object.fromEntries(
              properties
                .map((k) => [k, bindings(r.el, k).map(tokenName)])
                .filter(([, v]) => v.length),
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
  const runs = textStyles(el)
  const safeMarkup =
    !!renderedId &&
    !!text.trim() &&
    !!runs &&
    el.contentEditable !== 'plaintext-only' &&
    [...el.querySelectorAll('*')].every(
      (n) =>
        ((['BR', 'DIV', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE'].includes(n.tagName) &&
          !n.attributes.length) ||
          (n.tagName === 'FONT' &&
            n.attributes.length === 1 &&
            /^#[0-9a-f]{6}$/i.test(n.getAttribute('color')))) &&
        getComputedStyle(n).display !== 'none' &&
        getComputedStyle(n).visibility === 'visible',
    )
  const formatSafe = safeMarkup && !Object.values(runs).includes('mixed')
  const baseStyles = {
    color: cs.webkitTextFillColor || cs.color,
    fontWeight: cs.fontWeight,
    fontStyle: cs.fontStyle,
    textDecoration: cs.textDecorationLine,
  }
  const uniform =
    formatSafe && !el.querySelector('div,span') && (selection.isCollapsed || selected === text)
  const snapshot = {
    ...page,
    nodeId,
    nodeIds: renderedId ? [renderedId] : [],
    renderedNodeVerified: !!renderedId,
    wholeLayerUpdateAvailable:
      !!renderedId &&
      (plainEditor() || uniform) &&
      !!text &&
      (selection.isCollapsed || selected === text),
    canCombineStyles: uniform,
    canReplaceInline:
      safeMarkup && !el.querySelector('div,span') && (selection.isCollapsed || selected === text),
    text,
    selected,
    plainEditor: plainEditor(),
    textStyles: runs,
    canFormatText: formatSafe && (selection.isCollapsed || selected === text),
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
      formatMarkup: safeMarkup ? el.innerHTML : null,
      baseStyles,
      runs,
      range: selection.getRangeAt(0).cloneRange(),
      expires: Date.now() + 45000,
    }
    return { ...snapshot, revision }
  }
  if (method === 'get_node_info' || method === 'get_computed_styles') return snapshot
  if (method !== 'set_text_content' && !formatting) throw Error('Unknown operation')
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
    !formatting &&
    (typeof args.text !== 'string' ||
      !args.text.trim() ||
      args.text.length > 4096 ||
      /[\x00-\x09\x0b-\x1f\x7f]/.test(args.text) ||
      args.text.split('\n').some((line) => !line.trim()))
  )
    throw Error('Provide nonempty lines of plain text')
  const empty = emptyEditor() && text === '' && args.allowEmpty === true && !selected
  const expand = implicit && live.collapsed && !!text && !selected
  if (!empty && !expand && (!selected || selected !== text || live.collapsed))
    throw Error('Select the entire text of one layer before writing')
  // Construct an inert fragment from literal text and fixed inline tags. Never
  // pass markup provided by a client or copied from a page to insertHTML.
  function compose(content, desired) {
    const box = document.createElement('div')
    let parent = box
    function wrap(tag) {
      const next = document.createElement(tag)
      parent.append(next)
      parent = next
    }
    for (const [key, value] of Object.entries(desired)) {
      if (!Object.hasOwn(baseStyles, key)) throw Error('Unsupported text property')
      if (value === baseStyles[key]) continue
      if (
        key === 'color' &&
        /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(value) &&
        value.match(/\d+/g).every((n) => Number(n) <= 255)
      ) {
        wrap('font')
        parent.setAttribute(
          'color',
          '#' +
            value
              .match(/\d+/g)
              .map((n) => Number(n).toString(16).padStart(2, '0'))
              .join(''),
        )
      } else if (key === 'fontWeight' && value === '700' && baseStyles.fontWeight === '400')
        wrap('b')
      else if (key === 'fontStyle' && value === 'italic' && baseStyles.fontStyle === 'normal')
        wrap('i')
      else if (
        key === 'textDecoration' &&
        baseStyles.textDecoration === 'none' &&
        ['underline', 'line-through'].includes(value)
      )
        wrap(value === 'underline' ? 'u' : 's')
      else throw Error('Cannot reproduce this inherited style. No change made.')
    }
    for (const [index, line] of content.split('\n').entries()) {
      if (index) parent.append(document.createElement('br'))
      parent.append(document.createTextNode(line))
    }
    return box.innerHTML
  }
  let command = 'insertText',
    fragment
  const rich = !formatting && args.parts !== undefined
  const expectedInline = []
  const preserve = !rich && !formatting && implicit && !plainEditor() && uniform
  const combined = formatting && args.styles !== undefined
  const desired = formatting
    ? { ...runs, ...(combined ? args.styles : { [args.property]: args.value }) }
    : runs
  if (formatting || preserve || rich) {
    if (
      !implicit ||
      !(rich ? snapshot.canReplaceInline : formatSafe) ||
      JSON.stringify(old.baseStyles) !== JSON.stringify(baseStyles) ||
      old.formatMarkup !== el.innerHTML ||
      JSON.stringify(old.runs) !== JSON.stringify(runs)
    )
      throw Error('Read an unchanged verified text layer with supported formatting first')
    if (rich) {
      if (
        !Array.isArray(args.parts) ||
        args.parts.length > 64 ||
        args.parts.map((p) => p.text).join('') !== args.text
      )
        throw Error('Invalid inline text')
      command = 'insertHTML'
      fragment = args.parts
        .map((p) => {
          const style = { ...baseStyles, ...p.styles }
          appendRun(expectedInline, p.text, style)
          return compose(p.text, style)
        })
        .join('')
    } else if (combined || preserve) {
      if (!uniform) throw Error('Use a verified text layer with uniform inline formatting')
      if (combined && Object.keys(desired).every((k) => desired[k] === runs[k]))
        return { ...page, nodeId, changed: false, editorMatches: true, textStyles: runs, text }
      command = 'insertHTML'
      fragment = compose(formatting ? text : args.text, desired)
    } else {
      const { property, value } = args
      const current = runs[property]
      if (
        property === 'color' &&
        /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(value) &&
        value.match(/\d+/g).every((n) => Number(n) <= 255)
      )
        command = 'foreColor'
      else if (
        property === 'fontWeight' &&
        ['400', '700'].includes(value) &&
        ['400', '700'].includes(current)
      )
        command = 'bold'
      else if (
        property === 'fontStyle' &&
        ['normal', 'italic'].includes(value) &&
        ['normal', 'italic'].includes(current)
      )
        command = 'italic'
      else if (
        property === 'textDecoration' &&
        ['none', 'underline', 'line-through'].includes(value) &&
        ['none', 'underline', 'line-through'].includes(current) &&
        (value === current || value === 'none' || current === 'none')
      )
        command =
          (value === 'none' ? current : value) === 'underline' ? 'underline' : 'strikeThrough'
      else throw Error('Unsupported or mixed text style. No change made.')
      if (value === current)
        return { ...page, nodeId, changed: false, editorMatches: true, textStyles: runs, text }
    }
    if (!document.queryCommandSupported(command)) throw Error('Unsupported formatting command')
  } else if (!plainEditor() || old.markup !== el.innerHTML)
    throw Error('Use an unchanged plain text editor without styled or embedded content')
  if (!rich && args.text === text)
    return { ...page, changed: false, editorMatches: true, nodeId, text }
  if (expand) {
    const all = document.createRange()
    all.selectNodeContents(el)
    selection.removeAllRanges()
    selection.addRange(all)
    if (
      document.activeElement !== el ||
      !inside() ||
      selection.toString().replace(/\r\n?/g, '\n') !== text ||
      renderedTarget() !== renderedId
    )
      throw Error('Could not select the entire verified layer. Read the selection again.')
  }
  let inputSeen = false
  const record = (e) => {
    if (
      e.target === el &&
      (command === 'insertHTML'
        ? e.isTrusted && ['', 'insertText', 'insertReplacementText'].includes(e.inputType)
        : formatting
          ? command === 'foreColor'
            ? e.isTrusted && ['', 'formatFontColor'].includes(e.inputType)
            : e.inputType.toLowerCase() === 'format' + command.toLowerCase()
          : ['insertText', 'insertParagraph', 'insertLineBreak'].includes(e.inputType))
    )
      inputSeen = true
  }
  el.addEventListener('input', record, true)
  let accepted
  try {
    accepted = document.execCommand(
      command,
      false,
      fragment ?? (command === 'foreColor' ? args.value : formatting ? undefined : args.text),
    )
  } finally {
    el.removeEventListener('input', record, true)
  }
  await new Promise((resolve) => setTimeout(resolve, 180))
  checkPage()
  const actual = el.isConnected ? visible() : null
  const inlineStyles = []
  const after =
    (formatting || preserve || rich) && el.isConnected ? textStyles(el, inlineStyles) : undefined
  const editorMatches =
    !!accepted &&
    inputSeen &&
    actual === (formatting ? text : args.text) &&
    renderedTarget() === renderedId &&
    (!rich || (!!after && JSON.stringify(expectedInline) === JSON.stringify(inlineStyles))) &&
    (!(formatting || preserve) ||
      (!!after && Object.keys(desired).every((k) => after[k] === desired[k])))
  return {
    ...page,
    nodeId,
    inputSeen,
    ...(formatting && { textStyles: after, property: args.property }),
    ...(combined && { properties: Object.keys(args.styles) }),
    ...(rich && { textStyles: after, inlineStyles }),
    ...(preserve && { textStyles: after, preservedStyles: editorMatches }),
    renderedNodeVerified: !!renderedId,
    editorMatches,
    text: actual,
    persistence: 'unverified',
    next: editorMatches
      ? 'Exit and reopen the text layer to check persistence.'
      : 'Inspect the page. Do not retry automatically.',
  }
}
