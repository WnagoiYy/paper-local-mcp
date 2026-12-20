import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { renderNode } from './public-raster.mjs'

const parent = z.number().int().nonnegative()
const style = z.record(
  z.string().regex(/^-?[a-z][a-z-]{0,63}$/),
  z
    .string()
    .max(4096)
    .refine((v) => !/(?:url|image-set|paint|var)\s*\(|\\|\/\*/i.test(v)),
)
const snapshot = z
  .object({
    fileId: z.string().regex(/^[\w-]{1,128}$/),
    pageId: z.string().regex(/^[\w-]{1,128}$/),
    nodeId: z.string().regex(/^[\w.@%\[\]-]{1,256}$/),
    rows: z
      .array(
        z.union([
          z.object({ parent: parent.nullable(), br: z.boolean(), style }).strict(),
          z.object({ parent, text: z.string().max(32768) }).strict(),
        ]),
      )
      .min(1)
      .max(400),
  })
  .strict()

// Rebuild inert boxes and literal text only. No original HTML, links, scripts or browser profile.
function mount({ rows, nodeId }) {
  const elements = []
  for (const row of rows) {
    const el =
      'text' in row
        ? document.createTextNode(row.text)
        : document.createElement(row.br ? 'br' : 'div')
    if (row.style)
      for (const [key, value] of Object.entries(row.style)) el.style.setProperty(key, value)
    if (row.parent === null) {
      el.dataset.nodeId = nodeId
      document.getElementById('root').append(el)
    } else elements[row.parent].append(el)
    elements.push(el)
  }
}

export function pairedRaster(bridge, batch) {
  return {
    paired: true,
    async withBatch(run) {
      const session = { documentId: bridge.documentId() }
      try {
        return await run(pairedRaster(bridge, session))
      } finally {
        await session.browser?.close()
      }
    },
    async send(method, args) {
      if (method !== 'get_screenshot') throw Error('Unsupported raster operation')
      const doc = batch ? batch.documentId : bridge.documentId()
      if (doc !== bridge.documentId()) throw Error('Render target changed')
      if (!doc) throw Error('Pair the current Paper Local extension before capturing nodes')
      const read = async () => {
        const { fileId, pageId, nodeId } = args
        const packet = snapshot.parse(
          await bridge.send('raster_snapshot', { fileId, pageId, nodeId }),
        )
        if (
          bridge.documentId() !== doc ||
          packet.fileId !== fileId ||
          (pageId && packet.pageId !== pageId) ||
          nodeId !== packet.nodeId
        )
          throw Error('Render target changed')
        for (const [i, row] of packet.rows.entries()) {
          if (
            i === 0
              ? row.parent !== null || row.br
              : row.parent === null ||
                row.parent >= i ||
                !packet.rows[row.parent].style ||
                packet.rows[row.parent].br
          )
            throw Error('Invalid render hierarchy')
        }
        return packet
      }
      const first = await read()
      const path = '/file/' + first.fileId + '/' + first.pageId
      const browser =
        batch?.browser ??
        (await chromium.launch({
          channel: process.platform === 'win32' ? 'msedge' : 'chrome',
          headless: true,
        }))
      if (batch) batch.browser = browser
      let page
      try {
        page = await browser.newPage({
          offline: true,
          acceptDownloads: false,
          serviceWorkers: 'block',
        })
        const url = 'https://app.paper.design' + path
        await page.route('**/*', (route) =>
          route.request().url() === url && route.request().isNavigationRequest()
            ? route.fulfill({
                contentType: 'text/html',
                headers: {
                  'Content-Security-Policy':
                    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
                },
                body: '<!doctype html><div id="root"></div>',
              })
            : route.abort(),
        )
        await page.goto(url)
        const families = new Set(
          first.rows.flatMap((row) =>
            (row.style?.['font-family'] ?? '').split(',').map((s) =>
              s
                .trim()
                .replace(/^['"]|['"]$/g, '')
                .toLowerCase(),
            ),
          ),
        )
        for (const family of ['Geist', 'Inter', '_Inter']) {
          if (!families.has(family.toLowerCase())) continue
          const name = family.toLowerCase().replace('_', '')
          const data = await readFile(
            new URL(
              import.meta.resolve(
                '@fontsource-variable/' + name + '/files/' + name + '-latin-wght-normal.woff2',
              ),
            ),
          )
          await page.evaluate(
            async ({ family, data }) => {
              const font = new FontFace(
                family,
                Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
                { weight: '100 900' },
              )
              document.fonts.add(await font.load())
            },
            { family, data: data.toString('base64') },
          )
        }
        await page.evaluate(mount, first)
        const image = await renderNode(page, path, args)
        if (JSON.stringify(first) !== JSON.stringify(await read()))
          throw Error('Rendered node changed during capture')
        return { ...image, scope: 'Offline reconstruction of paired node using local fonts.' }
      } finally {
        if (batch) await page?.close()
        else await browser.close()
      }
    },
  }
}
