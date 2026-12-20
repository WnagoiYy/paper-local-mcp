import { chromium } from 'playwright-core'
import { editorOperation } from '../../browser/editor.js'
import { renderNode } from './public-raster.mjs'

// Paper can mount labels with fallback metrics before registering the final fonts.
// Sample only during initial loading. No observer remains after the first read.
async function waitForLayout() {
  const start = performance.now()
  let previous,
    stableSince = start
  while (performance.now() - start < 12000) {
    const nodes = document.querySelectorAll('#root [data-node-id],#root [data-paper-node-id]')
    const sample = [nodes.length, document.fonts.size, document.fonts.status]
    for (let i = 0; i < nodes.length; i += Math.max(1, Math.ceil(nodes.length / 256))) {
      const el = nodes[i]
      sample.push(el.dataset.nodeId ?? el.dataset.paperNodeId, el.offsetWidth, el.offsetHeight)
    }
    const signature = JSON.stringify(sample)
    const now = performance.now()
    if (previous !== signature || !nodes.length || document.fonts.status !== 'loaded')
      stableSince = now
    if (now - start >= 3000 && now - stableSince >= 1400) return
    previous = signature
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw Error('Initial page layout did not settle')
}

export function publicReader(
  url,
  launch = () =>
    chromium.launch({
      headless: true,
      channel: process.platform === 'win32' ? 'msedge' : 'chrome',
    }),
) {
  const route =
    /^https:\/\/app\.paper\.design(\/file\/([0-9A-HJKMNP-TV-Z]{26})\/([\w-]{1,128}))\/?$/.exec(url)
  if (!route || route[0] !== url)
    throw Error('Expected a public https://app.paper.design/file/<fileId>/<pageId> URL')
  const [, path, fileId, pageId] = route
  let browser,
    loading,
    closed = false
  async function open() {
    const instance = await launch()
    if (closed) {
      await instance.close()
      throw Error('Reader closed')
    }
    browser = instance
    try {
      const page = await browser.newPage({ acceptDownloads: false, serviceWorkers: 'block' })
      await page.route('**/*', (route) => {
        const request = route.request()
        if (
          request.isNavigationRequest() &&
          request.frame() === page.mainFrame() &&
          request.url() !== 'https://app.paper.design' + path
        )
          return route.abort()
        return route.continue()
      })
      await page.goto('https://app.paper.design' + path, {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      })
      await page.waitForSelector('#root [data-node-id], #root [data-paper-node-id]', {
        state: 'attached',
        timeout: 20000,
      })
      await page.evaluate(waitForLayout)
      return page
    } catch {
      await instance.close()
      throw Error('Public Paper nodes unavailable. Check page access and URL.')
    }
  }
  let pending = Promise.resolve()
  async function read(method, args = {}) {
    if (
      closed ||
      ![
        'get_basic_info',
        'get_tokens',
        'get_fill_image',
        'get_font_family_info',
        'get_children',
        'get_tree_summary',
        'get_node_info',
        'get_computed_styles',
        'find_nodes',
        'rendered_subtree',
        'get_screenshot',
      ].includes(method)
    )
      throw Error('Public page read unavailable')
    if (
      (args.fileId !== undefined && args.fileId !== fileId) ||
      (args.pageId !== undefined && args.pageId !== pageId)
    )
      throw Error('Requested file or page differs from configured URL')
    loading ??= open().catch((e) => {
      loading = undefined
      throw e
    })
    const page = await loading
    if (page.isClosed()) {
      loading = undefined
      await browser.close()
      throw Error('Page closed. Repeat the read.')
    }
    if (method === 'get_screenshot') return renderNode(page, path, args)
    return page.evaluate(editorOperation, { method, args, path })
  }
  return {
    send(method, args) {
      const value = pending.then(() => read(method, args))
      pending = value.catch(() => {})
      return value
    },
    async close() {
      closed = true
      await browser?.close()
    },
  }
}
