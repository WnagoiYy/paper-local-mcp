import test from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from '@babel/core'
import jsxTransform from '@babel/plugin-transform-react-jsx'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { publicReader } from '../src/web/public-page.mjs'
import { invoke } from '../client.mjs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { PNG } from 'pngjs'
import { PDFDocument } from 'pdf-lib'
const fileId = '01M9XS72MBY0PWN3VYW0WG7GQT',
  pageId = 'Pa1'
const url = 'https://app.paper.design/file/' + fileId + '/' + pageId
test('public reader pins its URL, rejects writes and never launches on invalid requests', async () => {
  for (const invalid of [
    url + '?a',
    url + '/other',
    url + '#fragment',
    url.replace('https', 'http'),
    url.replace('app.paper.design', 'other.invalid'),
    url + '\n',
  ]) {
    assert.throws(() => publicReader(invalid), /Expected/)
  }
  let launches = 0
  const reader = publicReader(url, () => {
    launches++
    throw Error('unexpected launch')
  })
  await assert.rejects(reader.send('set_text_content', {}), /unavailable/)
  await assert.rejects(reader.send('get_node_info', { fileId: 'other' }), /differs/)
  await assert.rejects(reader.send('get_children', { pageId: 'other' }), /differs/)
  await reader.close()
  await assert.rejects(reader.send('get_basic_info'), /unavailable/)
  assert.equal(launches, 0)
})
test('public reader shares one renderer and closes it with the session', async () => {
  let launches = 0,
    closed = 0
  const reader = publicReader(url, async () => {
    launches++
    return {
      newPage: async () => ({
        route: async () => {},
        goto: async (u) => assert.equal(u, url),
        waitForSelector: async () => {},
        isClosed: () => false,
        evaluate: async (_, message) => message?.path,
      }),
      close: async () => {
        closed++
      },
    }
  })
  const paths = await Promise.all([
    reader.send('get_basic_info'),
    reader.send('get_children', { fileId, nodeIds: ['a'] }),
  ])
  assert.deepEqual(paths, [new URL(url).pathname, new URL(url).pathname])
  assert.equal(launches, 1)
  await reader.close()
  assert.equal(closed, 1)
})
test(
  'public Paper sample through stdio, opt in to external network access',
  { skip: process.env.PAPER_PUBLIC_TEST !== '1', timeout: 65000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'paper-public-test-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const c = new Client({ name: 'public-page-check', version: '1' })
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        env: { ...process.env, PAPER_EXPORT_DIR: dir },
        args: [fileURLToPath(new URL('../cli.mjs', import.meta.url)), '--public-page', url],
      }),
    )
    try {
      const names = (await c.listTools()).tools.map((t) => t.name)
      assert.ok(
        !names.includes('browser_connect') &&
          !names.includes('set_text_content') &&
          !names.includes('update_styles'),
      )
      const call = (name, a = {}) => invoke(c, name, { fileId, pageId, ...a })
      const info = await call('get_basic_info')
      assert.ok(info.hierarchyAvailable && info.observedNodeCount > 0)
      const found = await call('find_nodes', { textValue: '*library*' })
      const first = found.nodes.find((n) => n.parentId && n.id.includes('.'))
      assert.ok(first)
      const parent = { nodeIds: [first.parentId] },
        leaf = { nodeIds: [first.id] }
      const child = await call('get_children', parent)
      assert.ok(child.parents[0].children.some((r) => r.id === first.id))
      const detail = await call('get_node_info', leaf)
      const css = await call('get_computed_styles', leaf)
      const tree = await call('get_tree_summary', { ...parent, depth: 1 })
      assert.ok(tree.summaries[0].children.some((n) => n.id === first.id))
      assert.match(detail.nodes[0].textContent, /library/i)
      assert.match(css.nodes[0].styles.fontSize, /px$/)
      const fonts = await call('get_font_family_info', {
        familyNames: ['Geist', 'UnlistedExampleTypeface'],
      })
      assert.ok(fonts.families[0].primaryCount > 0)
      assert.equal(fonts.families[1].primaryCount, 0)
      assert.equal(fonts.fontsPerFamily.UnlistedExampleTypeface.available, false)
      await assert.rejects(
        call('get_fill_image', { nodeId: first.id }),
        /one direct public Paper image/,
      )
      const colors = await call('get_tokens', {
        format: 'css',
        namePattern: '--color-*',
        types: ['color'],
      })
      assert.ok(colors.tokens.length > 1)
      assert.match(colors.css, /--color-background:\s*oklch\(/)
      assert.deepEqual(css.nodes[0].tokenBindings.color, ['--color-background'])
      const radii = await call('get_tokens', { format: 'tailwind', types: ['radius'] })
      assert.match(radii.tailwind, /@theme \{/)
      assert.match(radii.tailwind, /--radius-md:\s*8px;/)
      const filtered = await call('find_nodes', {
        nodeId: first.parentId,
        textValue: '*library*',
        filters: [
          { styleName: 'fontSize', styleValue: css.nodes[0].styles.fontSize },
          { styleName: 'color', styleValue: 'var(--color-background)' },
        ],
      })
      assert.deepEqual(
        filtered.nodes.map((n) => n.id),
        [first.id],
      )
      assert.equal(filtered.nodes[0].matched.length, 2)
      assert.equal(child.complete, false)
      const root = child.parents[0].parentId
      assert.ok(root)
      const jsx = await call('get_jsx', { nodeId: root, includeRootPositioning: true })
      assert.ok(jsx.count >= 3)
      assert.match(jsx.jsx, /library/i)
      assert.match(jsx.jsx, /"flexDirection":"column"/)
      assert.match(jsx.jsx, /"position":"absolute"/)
      const component = await call('export_jsx', { nodeId: root })
      assert.equal(component.count, jsx.count)
      assert.match(component.code, /export default function/)
      assert.match(component.code, /"fontSize":"\d+(?:\.\d+)?px"/)
      const compiled = transformSync(component.code, {
        configFile: false,
        babelrc: false,
        plugins: [jsxTransform],
      })
      assert.match(compiled.code, /React.createElement/)
      const shot = PNG.sync.read(await call('get_screenshot', { nodeId: root, scale: 2 }))
      const box = (await call('get_computed_styles', { nodeIds: [root] })).nodes[0].styles
      assert.deepEqual(
        [shot.width, shot.height],
        [Math.round(parseFloat(box.width) * 2), Math.round(parseFloat(box.height) * 2)],
      )
      assert.ok(new Set(shot.data).size > 20)
      const region = { x: 3, y: 5, width: 20, height: 10 }
      const part = PNG.sync.read(await call('get_screenshot', { nodeId: root, scale: 2, region }))
      for (let i = 0; i < part.height; i++) {
        const start = ((i + 10) * shot.width + 6) * 4
        assert.deepEqual(
          part.data.subarray(i * 160, (i + 1) * 160),
          shot.data.subarray(start, start + 160),
        )
      }
      const exported = await call('export', { nodes: { [root]: [{ format: 'png', scale: '2x' }] } })
      assert.equal(dirname(exported.files[0].path), dir)
      assert.deepEqual(PNG.sync.read(await readFile(exported.files[0].path)).data, shot.data)
      const combined = await call('export_combined_pdf', { nodeIds: [root, first.id] })
      const pdf = await PDFDocument.load(await readFile(combined.files[0].path))
      assert.equal(pdf.getPageCount(), 2)
      assert.equal(pdf.getPage(0).getWidth(), shot.width * 0.375)
    } finally {
      await c.close()
    }
  },
)

test(
  'public Paper image fill is fetched by node ID and its file dimensions match the decoded image',
  { skip: process.env.PAPER_PUBLIC_TEST !== '1', timeout: 65000 },
  async () => {
    const source = '01M2ED4QY2KM58B9V0TPM6G6DP'
    const client = new Client({ name: 'fill-check', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          fileURLToPath(new URL('../cli.mjs', import.meta.url)),
          '--public-page',
          'https://app.paper.design/file/' + source + '/1-0',
        ],
      }),
    )
    try {
      const result = await client.callTool({
        name: 'get_fill_image',
        arguments: { fileId: source, nodeId: 'AT-0' },
      })
      assert.ok(!result.isError, result.content[0].text)
      const meta = JSON.parse(result.content[0].text)
      assert.equal(meta.nodeId, 'AT-0')
      assert.ok(meta.originalUrl.startsWith('https://app.paper.design/file-assets/' + source + '/'))
      assert.equal(result.content[1].mimeType, 'image/png')
      const bytes = Buffer.from(result.content[1].data, 'base64')
      const image = PNG.sync.read(bytes)
      assert.deepEqual(
        [meta.width, meta.height, meta.originalBytes],
        [image.width, image.height, bytes.length],
      )
      assert.notEqual(meta.layerWidth, image.width + 'px')
      for (const method of ['get_jsx', 'export_jsx']) {
        const output = await invoke(client, method, { fileId: source, nodeId: 'AT-0' })
        assert.ok(output.linkedImageNodes.includes('AT-0'))
        assert.ok(!output.omittedAssetNodes.includes('AT-0'))
        assert.ok(output.jsx.includes(meta.originalUrl))
        assert.ok(output.jsx.includes('backgroundSize'))
        if (output.code)
          transformSync(output.code, { configFile: false, babelrc: false, plugins: [jsxTransform] })
      }
      console.log(
        'Public fill dimensions',
        meta.width,
        meta.height,
        meta.layerWidth,
        meta.layerHeight,
      )
    } finally {
      await client.close()
    }
  },
)
