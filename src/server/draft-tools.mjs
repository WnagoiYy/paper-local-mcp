import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { jsxToHtml, toJsx } from './jsx.mjs'
import { z } from 'zod'
import { parseFragment } from 'parse5'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { familyNames, localFontInfo } from '../design/local-fonts.mjs'
import { extraTools, tokenCSS } from './extras.mjs'
import { guide, guideDescription, guideShape } from './guide-topics.mjs'

function databasePath() {
  if (process.env.PAPER_LOCAL_DB) return process.env.PAPER_LOCAL_DB
  const legacy = new URL('../../drafts.sqlite', import.meta.url)
  if (existsSync(legacy)) return fileURLToPath(legacy)
  const dir = new URL('../../.local/', import.meta.url)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return fileURLToPath(new URL('drafts.sqlite', dir))
}

export function makeServer(compat) {
  const db = new DatabaseSync(databasePath())
  db.exec(
    'PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, data TEXT)',
  )
  const instructions =
    'Start with get_guide({topic:"paper-mcp-instructions"}). Independent mode. Use write_jsx and review_design for drafts. Use desktop_guide for the actual Paper UI. Draft writes never update the desktop automatically. For the optional paired web editor use browser_status before browser_get_selection.'
  const server = new McpServer({ name: 'paper-local', version: '3.2.1' }, { instructions })
  server.registerTool(
    'get_guide',
    {
      description: guideDescription,
      inputSchema: compat ? { topic: z.literal('paper-mcp-instructions') } : guideShape,
    },
    async ({ topic }) => ({
      content: [
        {
          type: 'text',
          text: compat
            ? readFileSync(new URL('../../.local/legacy/GUIDE-legacy.md', import.meta.url), 'utf8')
            : guide(topic),
        },
      ],
    }),
  )
  const str = z.string().min(1),
    ids = z.array(str).min(1),
    styles = z.record(z.union([z.string(), z.number()]))
  const fileId = str.default('local'),
    pageId = z.literal('local-page').optional(),
    nodeIds = ids
  const escape = (s) =>
    String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
  const cssKey = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
  function css(obj) {
    return Object.entries(obj)
      .map(([k, v]) => {
        const key = cssKey(k)
        if (!/^[a-z-]+$/.test(key) || /[;{}]/.test(v)) throw Error('Invalid CSS declaration')
        return (
          key +
          ':' +
          v +
          (typeof v === 'number' &&
          !/^(opacity|font-weight|line-height|flex|flex-grow|flex-shrink|order|z-index|scale|aspect-ratio)$/.test(
            key,
          )
            ? 'px'
            : '')
        )
      })
      .join(';')
  }
  function parse(html) {
    if (html.length > 500000) throw Error('HTML too long')
    function convert(n, depth) {
      if (depth > 60) throw Error('Nesting too deep')
      if (n.nodeName === '#text') return n.value
      if (
        !/^(div|span|p|h[1-6]|b|strong|em|i|u|s|small|section|main|article|header|footer|nav|aside|button|label|ul|ol|li|br|hr|a|figure|figcaption|svg|path|circle|rect|line|polyline|polygon|ellipse|g)$/.test(
          n.tagName,
        )
      )
        throw Error('Unsupported tag: ' + n.nodeName)
      const attrs = {}
      for (const { name, value } of n.attrs) {
        if (
          !/^(style|layer-name|class|id|title|viewBox|width|height|xmlns|fill|fill-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|d|x|y|x1|x2|y1|y2|cx|cy|rx|ry|r|points|transform|opacity)$/.test(
            name,
          )
        )
          throw Error('Unsupported attribute: ' + name)
        attrs[name] = value
      }
      return {
        id: randomUUID(),
        tag: n.tagName,
        attrs,
        children: n.childNodes.map((c) => convert(c, depth + 1)),
      }
    }
    return parseFragment(html).childNodes.map((n) => convert(n, 0))
  }
  function render(n) {
    if (typeof n === 'string') return escape(n)
    const attrs = Object.entries(n.attrs)
      .map(([k, v]) => ' ' + k + '="' + escape(v) + '"')
      .join('')
    const html =
      '<' +
      n.tag +
      attrs +
      '>' +
      (['br', 'hr'].includes(n.tag) ? '' : n.children.map(render).join('') + '</' + n.tag + '>')
    if (/url\s*\(|@import|\\|\/\*/i.test(attrs)) throw Error('External CSS resources disabled')
    return html
  }
  const elements = (n) => n.children.filter((c) => typeof c !== 'string')
  function summary(n, d = 0) {
    return {
      id: n.id,
      name: n.attrs['layer-name'] || n.tag,
      tag: n.tag,
      style: n.attrs.style,
      text: n.children.filter((c) => typeof c === 'string').join(''),
      childCount: elements(n).length,
      ...(d > 0 ? { children: elements(n).map((c) => summary(c, d - 1)) } : {}),
    }
  }
  function locate(root, id) {
    for (const n of elements(root)) {
      if (n.id === id) return { n, parent: root }
      const match = locate(n, id)
      if (match) return match
    }
  }
  function register(name, shape, description, fn, write = false) {
    server.registerTool(
      name,
      { description: 'Local draft only. ' + description, inputSchema: { fileId, ...shape } },
      async (a) => {
        db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
        let result
        try {
          const row = db.prepare('SELECT data FROM drafts WHERE id=?').get(a.fileId)
          const root = row ? JSON.parse(row.data) : { children: [] }
          const find = (id) => {
            const hit = locate(root, id)
            if (!hit) throw Error('Unknown local node ' + id)
            return hit
          }
          result = fn(a, root, (id) => find(id).n, find)
          if (write) {
            root.children.forEach(render)
            const data = JSON.stringify(root)
            if (data.length > 4000000) throw Error('Draft size limit exceeded')
            db.prepare('INSERT OR REPLACE INTO drafts VALUES(?,?)').run(a.fileId, data)
          }
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
        result = await result
        return result?.content
          ? result
          : {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ source: 'local-draft', fileId: a.fileId, ...result }),
                },
              ],
            }
      },
    )
  }
  register(
    'list_resources',
    {
      limit: z.number().int().min(1).max(500).default(50),
      includeArchived: z.boolean().optional(),
    },
    'Find previously saved local file IDs. No cloud folders.',
    (a) => ({
      files: db
        .prepare(
          "SELECT id,json_extract(data,'$.children[0].attrs.layer-name') AS name FROM drafts ORDER BY rowid DESC LIMIT ?",
        )
        .all(a.limit),
    }),
  )
  register('get_basic_info', { pageId }, 'List local artboards.', (a, r) => ({
    pageId: 'local-page',
    artboards: elements(r).map((n) => summary(n)),
  }))
  compat?.register({ register, parse, render, summary, css, str })
  const move = z.union([
    z.object({ nodeId: str, before: str }),
    z.object({ nodeId: str, after: str }),
    z.object({ nodeId: str, parentId: str, index: z.number().int().nonnegative().optional() }),
  ])
  register(
    'move_nodes',
    { moves: z.array(move).min(1) },
    'Move layers within a local draft.',
    (a, r, get, find) => {
      for (const m of a.moves) {
        const { n, parent } = find(m.nodeId)
        parent.children.splice(parent.children.indexOf(n), 1)
        // Resolve destinations after detaching to prevent cycles. Errors roll back the batch.
        if (m.parentId) {
          const dest = get(m.parentId)
          const next = elements(dest)[m.index]
          dest.children.splice(next ? dest.children.indexOf(next) : dest.children.length, 0, n)
        } else {
          const dest = find(m.before ?? m.after)
          dest.parent.children.splice(
            dest.parent.children.indexOf(dest.n) + (m.after ? 1 : 0),
            0,
            n,
          )
        }
      }
      return { moved: a.moves.map((m) => m.nodeId) }
    },
    true,
  )
  register(
    'create_artboard',
    {
      pageId,
      name: str,
      styles: z
        .object({ width: z.string().regex(/^\d+px$/), height: z.string().regex(/^\d+px$/) })
        .catchall(z.union([z.string(), z.number()])),
    },
    'Create a frame with CSS dimensions.',
    (a, r) => {
      const n = {
        tag: 'div',
        id: randomUUID(),
        attrs: {
          'layer-name': a.name,
          style: css({ display: 'flex', flexDirection: 'column', ...a.styles }),
        },
        children: [],
      }
      r.children.push(n)
      return summary(n)
    },
    true,
  )
  const destination = { targetNodeId: str, mode: z.enum(['insert-children', 'replace']) }
  function insert(a, r, get, find) {
    const { n, parent } = find(a.targetNodeId),
      nodes = parse(a.jsx ? jsxToHtml(a.jsx, css) : a.html).filter(
        (v) => typeof v !== 'string' || v.trim(),
      )
    if (!nodes.length || nodes.some((v) => typeof v === 'string')) throw Error('Wrap text in a div')
    if (a.mode === 'replace') parent.children.splice(parent.children.indexOf(n), 1, ...nodes)
    else n.children.push(...nodes)
    return { nodes: nodes.map((n) => summary(n, 60)) }
  }
  register(
    'write_html',
    { ...destination, html: str },
    'Insert inline HTML. Prefer write_jsx.',
    insert,
    true,
  )
  register(
    'write_jsx',
    { ...destination, jsx: str, slot: z.never().optional() },
    'Preferred. Static JSX elements, fragments, literal inline styles and SVG. No JS execution.',
    insert,
    true,
  )
  for (const name of ['get_jsx', 'export_jsx']) {
    register(
      name,
      {
        nodeId: str,
        styles: z.literal('inline').optional(),
        includeRootPositioning: z.boolean().optional(),
        expandInstances: z.boolean().optional(),
      },
      'Export editable inline JSX.',
      (a, r, get) => {
        const n = structuredClone(get(a.nodeId))
        if (!a.includeRootPositioning && n.attrs.style)
          n.attrs.style = n.attrs.style
            .split(';')
            .filter((p) => !/^\s*(position|top|left|right|bottom)\s*:/i.test(p))
            .join(';')
        return { jsx: toJsx(n) }
      },
    )
  }
  for (const name of ['get_node_info', 'get_children', 'get_tree_summary']) {
    register(
      name,
      { nodeIds, depth: z.number().int().min(0).max(60).optional() },
      'Inspect local layers.',
      (a, r, get) => ({
        nodes: a.nodeIds.map((id) =>
          name === 'get_children'
            ? elements(get(id)).map((c) => summary(c))
            : summary(get(id), name === 'get_tree_summary' ? (a.depth ?? 4) : 0),
        ),
      }),
    )
  }
  for (const [name, schema] of Object.entries({
    rename_nodes: { nodeId: str, name: str },
    set_text_content: { nodeId: str, html: z.string() },
    update_styles: { nodeIds, styles },
  })) {
    register(
      name,
      { updates: z.array(z.object(schema)).min(1) },
      'Batch edit named local layers.',
      (a, r, get) => {
        const nodes = []
        for (const u of a.updates)
          for (const id of u.nodeIds ?? [u.nodeId]) {
            const n = get(id)
            if (u.styles) {
              const changed = new Set(Object.keys(u.styles).map(cssKey))
              const keep = (n.attrs.style || '')
                .split(';')
                .filter((p) => p.trim() && !changed.has(p.split(':')[0].trim()))
              n.attrs.style = [...keep, css(u.styles)].join(';')
            } else if (u.name) n.attrs['layer-name'] = u.name
            else n.children = parse(u.html)
            nodes.push(summary(n))
          }
        return { nodes }
      },
      true,
    )
  }
  register(
    'duplicate_nodes',
    { nodes: z.array(z.object({ id: str, parentId: str.optional() })) },
    'Copy local nodes with new IDs.',
    (a, r, get, find) => {
      function clone(n) {
        return typeof n === 'string'
          ? n
          : { tag: n.tag, id: randomUUID(), attrs: { ...n.attrs }, children: n.children.map(clone) }
      }
      return {
        nodes: a.nodes.map(({ id, parentId }) => {
          const { n, parent } = find(id),
            copy = clone(n)
          ;(parentId ? get(parentId) : parent).children.push(copy)
          return summary(copy, 2)
        }),
      }
    },
    true,
  )
  register(
    'delete_nodes',
    { nodeIds },
    'Remove local nodes only. Does not remove pasted frames.',
    (a, r, get, find) => {
      for (const id of a.nodeIds) {
        const { n, parent } = find(id)
        parent.children.splice(parent.children.indexOf(n), 1)
      }
      return { removed: a.nodeIds }
    },
    true,
  )
  register(
    'get_font_family_info',
    { familyNames },
    'Test local font availability in offline Chromium. Include local OpenType metadata for matching families, weight and variable axes. Paper may offer additional fonts.',
    async (a) => {
      const browser = await chromium.launch({
        channel: process.platform === 'win32' ? 'msedge' : 'chrome',
        headless: true,
      })
      try {
        const page = await browser.newPage({ offline: true })
        const metadata = await localFontInfo(a.familyNames)
        const probes = a.familyNames.map((name) => {
          const styles = metadata.fontsPerFamily[name].styles
          const aliases = styles
            .flatMap((s) => [
              s.fullName,
              s.postscriptName,
              ...(s.instances ?? []).map((i) => i.postscriptName),
            ])
            .filter(Boolean)
          return [...new Set([name, ...aliases])].slice(0, 33)
        })
        const fontsPerFamily = Object.fromEntries(
          await page.evaluate(
            async (lists) =>
              Promise.all(
                lists.map(async ([name, ...aliases]) => {
                  for (const candidate of [name, ...aliases]) {
                    try {
                      await new FontFace('Probe', 'local("' + CSS.escape(candidate) + '")').load()
                      return [
                        name,
                        {
                          available: true,
                          directNameMatch: candidate === name,
                          matchedLocalName: candidate,
                        },
                      ]
                    } catch {
                      // CSS local() may require a face name instead of a family name.
                    }
                  }
                  return [name, { available: false, directNameMatch: false }]
                }),
              ),
            probes,
          ),
        )
        for (const [name, entry] of Object.entries(fontsPerFamily)) {
          const { available, styles, groups } = metadata.fontsPerFamily[name]
          Object.assign(entry, { metadataFound: available, styles, groups })
        }
        return {
          fontsPerFamily,
          engine: 'Edge',
          incomplete: metadata.incomplete,
          unsupported: metadata.unsupported,
          scope:
            'available means offline Chromium loaded the requested name or a matching local face. Check matchedLocalName. styles and groups describe local OpenType records, not necessarily all usable faces. Paper file usage and remote fonts are unknown.',
        }
      } finally {
        await browser.close()
      }
    },
  )
  register(
    'get_computed_styles',
    { nodeIds: ids.max(100) },
    'Measure selected local nodes with their ancestors in offline Chromium.',
    async (a, r, get) => {
      const wanted = new Set(a.nodeIds)
      a.nodeIds.forEach(get)
      const styles = {}
      for (const root of elements(r)) {
        const order = []
        function walk(n) {
          order.push(n.id)
          elements(n).forEach(walk)
        }
        walk(root)
        if (!order.some((id) => wanted.has(id))) continue
        const result = await preview(
          { tokens: r.tokens, measure: order.map((id) => (wanted.has(id) ? id : null)) },
          root,
        )
        Object.assign(styles, result)
      }
      return { styles, engine: 'Edge' }
    },
  )
  const shotSchema = {
    nodeId: str,
    scale: z.number().min(0.1).max(2).default(1),
    region: z
      .object({
        x: z.number().nonnegative(),
        y: z.number().nonnegative(),
        width: z.number().positive(),
        height: z.number().positive(),
      })
      .optional(),
  }
  register(
    'get_screenshot',
    shotSchema,
    'Render a local HTML preview in offline Chromium. Not a live Paper screenshot.',
    (a, r, get) => preview({ ...a, tokens: r.tokens }, get(a.nodeId)),
  )
  register(
    'review_design',
    { nodeId: str },
    'Measure local overflow, typography and contrast. Returns screenshot plus findings. Check alignment and rhythm visually.',
    (a, r, get) => preview({ ...a, tokens: r.tokens, scale: 1 }, get(a.nodeId), true),
  )
  async function preview(a, node, review = false) {
    const html = render(node)
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : 'chrome',
      headless: true,
    })
    try {
      const page = await browser.newPage({
        javaScriptEnabled: false,
        offline: true,
        deviceScaleFactor: a.scale ?? 1,
      })
      await page.setContent(
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>*{box-sizing:border-box}body{margin:0;font-family:Arial,sans-serif}</style>' +
          '<style>:root{' +
          tokenCSS(a.tokens) +
          '}</style>' +
          html,
      )
      if (a.measure)
        return await page.evaluate(
          ({ ids, search }) => {
            const nodes = document.body.querySelectorAll('*')
            if (nodes.length !== ids.length)
              throw Error('Browser normalized the markup. Check invalid nested elements.')
            const styles = {}
            ids.forEach((id, i) => {
              if (!id) return
              const e = nodes[i],
                s = getComputedStyle(e)
              const fields = [
                'width',
                'height',
                'display',
                'color',
                'backgroundColor',
                'fontFamily',
                'fontSize',
                'fontWeight',
                'letterSpacing',
                'lineHeight',
                'padding',
                'borderRadius',
                'gap',
                'flexDirection',
                'alignItems',
                'justifyContent',
                'overflow',
                'position',
              ]
              styles[id] = Object.fromEntries(
                [...fields, ...e.style].map((k) => [k, s[k] ?? s.getPropertyValue(k)]),
              )
              if (search)
                styles[id] = {
                  styles: styles[id],
                  declared: Object.fromEntries(
                    [...e.style].map((k) => [k, e.style.getPropertyValue(k)]),
                  ),
                }
            })
            return styles
          },
          { ids: a.measure, search: a.search === true },
        )
      const clip = a.region ?? (await page.locator('body > :first-child').boundingBox())
      if (!clip || Math.max(clip.width, clip.height) * a.scale > 8192)
        throw Error('Use a smaller region')
      if (a.output === 'pdf') {
        if (a.scale !== 1) throw Error('Use 1x for PDF')
        await page.emulateMedia({ media: 'screen' })
        return await page.pdf({
          width: clip.width + 'px',
          height: clip.height + 'px',
          printBackground: true,
          pageRanges: '1',
        })
      }
      if (a.output)
        return await page.screenshot({
          type: a.output === 'jpg' ? 'jpeg' : 'png',
          clip,
          fullPage: true,
          timeout: 10000,
        })
      const content = []
      if (review) {
        const report = await page.evaluate(() => {
          const issues = [],
            nodes = [...document.body.querySelectorAll('*')]
          function luminance(rgb) {
            const [r, g, b] = rgb
              .map((x) => x / 255)
              .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
          }
          for (const [index, e] of nodes.entries()) {
            const s = getComputedStyle(e),
              size = parseFloat(s.fontSize)
            const add = (kind, detail) =>
              issues.push({ index, layer: e.getAttribute('layer-name') || e.tagName, kind, detail })
            if (e.clientHeight && e.scrollHeight > e.clientHeight + 1)
              add('vertical-overflow', e.scrollHeight - e.clientHeight)
            if (e.clientWidth && e.scrollWidth > e.clientWidth + 1)
              add('horizontal-overflow', e.scrollWidth - e.clientWidth)
            if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
            if (size < 12) add('small-type', size)
            if (parseFloat(s.lineHeight) < size) add('line-height', s.lineHeight)
            let bg = 'rgb(255, 255, 255)'
            for (let p = e; p; p = p.parentElement) {
              const style = getComputedStyle(p)
              if (style.opacity !== '1' || style.backgroundImage !== 'none') {
                bg = null
                break
              }
              if (style.backgroundColor !== 'rgba(0, 0, 0, 0)') {
                bg = style.backgroundColor
                break
              }
            }
            if (!bg?.startsWith('rgb(') || !s.color.startsWith('rgb(')) {
              add('manual-contrast', 'complex paint')
              continue
            }
            const [lo, hi] = [bg, s.color]
              .map((v) => luminance(v.match(/[\d.]+/g).map(Number)))
              .sort((a, b) => a - b)
            const ratio = (hi + 0.05) / (lo + 0.05)
            if (ratio < (size >= 24 || (size >= 18.67 && Number(s.fontWeight) >= 700) ? 3 : 4.5))
              add('low-contrast', Number(ratio.toFixed(2)))
          }
          return { checked: nodes.length, issueCount: issues.length, issues: issues.slice(0, 100) }
        })
        const ids = []
        function walk(n) {
          ids.push(n.id)
          elements(n).forEach(walk)
        }
        walk(node)
        for (const issue of report.issues) issue.nodeId = ids[issue.index]
        content.push({
          type: 'text',
          text: JSON.stringify({
            source: 'local-draft',
            ...report,
            manual: ['spacing', 'alignment', 'repetition', 'visual hierarchy', 'clipping'],
          }),
        })
      }
      const data = await page.screenshot({ clip, fullPage: true, timeout: 10000 })
      content.push({ type: 'image', mimeType: 'image/png', data: data.toString('base64') })
      return { content }
    } finally {
      await browser.close()
    }
  }
  register(
    'finish_working_on_nodes',
    {
      nodeIds: ids.optional(),
      copy: compat ? z.boolean().default(false) : z.literal(false).optional(),
    },
    'Return rendered HTML. This does not update the Paper document.',
    (a, r, get) => {
      const nodes = a.nodeIds ? a.nodeIds.map(get) : elements(r)
      if (nodes.length !== 1) throw Error('Choose one frame ID for delivery')
      const html = render(nodes[0])
      if (a.copy) return compat.copy(html)
      return { status: 'html-ready', canvasUpdated: false, html }
    },
  )
  server.registerTool(
    'desktop_guide',
    {
      description:
        'Connect to the independent Paper Desktop tools using the Computer Use host. Read this before native editing.',
      inputSchema: {},
    },
    async () => ({
      content: [
        {
          type: 'text',
          text: readFileSync(new URL('../../docs/DESKTOP.md', import.meta.url), 'utf8'),
        },
      ],
    }),
  )
  extraTools({ register, preview, elements, summary })

  return { server, instructions }
}
