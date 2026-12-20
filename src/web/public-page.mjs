import { chromium } from 'playwright-core'
import { editorOperation } from '../../browser/editor.js'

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
      return page
    } catch {
      await instance.close()
      throw Error('Public Paper nodes unavailable. Check page access and URL.')
    }
  }
  return {
    async send(method, args = {}) {
      if (
        closed ||
        ![
          'get_basic_info',
          'get_children',
          'get_tree_summary',
          'get_node_info',
          'get_computed_styles',
          'find_nodes',
          'rendered_subtree',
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
      return page.evaluate(editorOperation, { method, args, path })
    },
    async close() {
      closed = true
      await browser?.close()
    },
  }
}
