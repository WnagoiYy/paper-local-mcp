import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { PNG } from 'pngjs'
import { PDFDocument } from 'pdf-lib'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { invoke } from '../client.mjs'
import { makeBridge } from '../src/web/browser-bridge.mjs'

const extension = 'chrome-extension://' + 'b'.repeat(32)
const fileId = 'sample',
  pageId = 'one',
  path = '/file/sample/one'
test('scoped pairing refuses a different page, legacy handshake and mismatched reply', async (t) => {
  const bridge = makeBridge()
  t.after(() => bridge.close())
  const { code } = await bridge.open({ fileId, pageId })
  const [port, secret] = code.split('-')
  for (const candidate of [undefined, '/file/sample/other', '/file/wrong/one', path]) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/paper', { origin: extension })
    await once(ws, 'open')
    ws.send(JSON.stringify({ type: 'pair', code: secret, path: candidate }))
    if (candidate !== path) {
      await once(ws, 'close')
      assert.equal(bridge.status().connected, false)
      continue
    }
    await once(ws, 'message')
    const pending = bridge.send('get_basic_info')
    const [msg] = await once(ws, 'message')
    ws.send(JSON.stringify({ id: JSON.parse(msg).id, result: { fileId, pageId: 'wrong' } }))
    await assert.rejects(pending, /paired page/)
    assert.equal(bridge.status().connected, false)
  }
})
test(
  'real extension worker and MCP server with mocked Chrome tab APIs on an offline document',
  { timeout: 90000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'paper-paired-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const client = new Client({ name: 'extension-check', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        env: { ...process.env, PAPER_EXPORT_DIR: dir },
        args: [fileURLToPath(new URL('../cli.mjs', import.meta.url)), '--browser'],
      }),
    )
    t.after(() => client.close())
    const call = (name, args = {}) => invoke(client, name, args)
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : 'chrome',
      headless: true,
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    const tab = { id: 12, url: 'https://app.paper.design' + path, active: true, title: 'isolated' }
    let reopenedTitle
    await page.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: `<main id="root"><div data-node-id="card"><div data-node-id="row.b@a[2]" data-text-color-fill ${reopenedTitle ? '' : 'contenteditable="true"'}>${reopenedTitle ?? '旧标题'}</div></div></main>`,
      }),
    )
    await page.addInitScript(() => {
      globalThis.used = []
      for (const type of ['copy', 'cut', 'paste'])
        document.addEventListener(type, () => used.push(type))
    })
    await page.goto(tab.url)
    const select = () =>
      page.evaluate(() => {
        const el = document.querySelector('[contenteditable=true]')
        el.focus()
        const range = document.createRange()
        range.selectNodeContents(el)
        getSelection().removeAllRanges()
        getSelection().addRange(range)
      })
    let onMessage,
      onUpdate,
      documentId = 'doc1'
    const previous = globalThis.WebSocket
    t.after(() => {
      delete globalThis.chrome
      globalThis.WebSocket = previous
    })
    globalThis.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url, { origin: extension })
      }
    }
    globalThis.chrome = {
      tabs: {
        query: async () => [tab],
        get: async (id) => {
          assert.equal(id, tab.id)
          return tab
        },
        onRemoved: { addListener() {} },
        onUpdated: {
          addListener(fn) {
            onUpdate = fn
          },
        },
      },
      action: { setBadgeText() {} },
      runtime: {
        id: 'b'.repeat(32),
        getURL: (x) => extension + '/' + x,
        onMessage: {
          addListener(fn) {
            onMessage = fn
          },
        },
      },
      scripting: {
        async executeScript({ target, world, func, args }) {
          assert.equal(world, 'ISOLATED')
          assert.equal(target.tabId, tab.id)
          if (target.documentIds)
            assert.deepEqual(target.documentIds, [documentId], 'wrong document')
          return [{ documentId, result: await page.evaluate(func, args[0]) }]
        },
      },
    }
    await import('../browser/worker.js')
    const popup = (msg) =>
      new Promise((reply) =>
        onMessage(msg, { id: chrome.runtime.id, url: chrome.runtime.getURL('popup.html') }, reply),
      )
    async function pair() {
      const { code } = await call('browser_connect', { fileId, pageId })
      const status = await popup({ type: 'connect', code })
      assert.equal(status.connected, true, status.error)
      assert.equal((await call('browser_status')).pageId, pageId)
      assert.equal((await call('browser_status')).textFormatting, true)
    }
    await pair()
    await page.evaluate(() => {
      const el = document.querySelector('[data-node-id=card]')
      el.style.backgroundImage = 'url("https://app.paper.design/file-assets/other/asset.png")'
    })
    await assert.rejects(
      call('get_fill_image', { fileId, nodeId: 'card' }),
      /direct public Paper image|No result/,
    )
    await page.evaluate(() => {
      const card = document.querySelector('[data-node-id=card]')
      card.style.cssText =
        '--x-color-ink:#112233;--x-radius-sm:4px;--unrelated:other;background-color:var(--x-color-ink);border-radius:var(--x-radius-sm)'
      card.firstElementChild.style.cssText =
        '--x-color-ink:#445566;color:var(--x-color-ink);font-size:20px'
    })
    const tokens = await call('get_tokens', { fileId, format: 'css' })
    assert.equal(tokens.unresolved[0].name, '--color-ink')
    assert.equal(tokens.unresolved[0].variants.length, 2)
    assert.match(tokens.css, /--radius-sm: 4px;/)
    assert.doesNotMatch(tokens.css, /ink|unrelated/)
    const filtered = await call('find_nodes', {
      fileId,
      filters: [{ styleName: 'backgroundColor', styleValue: '--x-color-ink' }],
    })
    assert.deepEqual(
      filtered.nodes.map((n) => n.id),
      ['card'],
    )
    assert.equal(
      (
        await call('find_nodes', {
          fileId,
          filters: [
            { styleName: 'color', styleValue: '--color-ink' },
            { styleName: 'font-size', styleValue: '19px' },
          ],
        })
      ).total,
      0,
    )
    await assert.rejects(
      call('find_nodes', { fileId, componentId: 'unknown' }),
      /Component identity/,
    )
    const [leaf] = (await call('get_children', { fileId, nodeIds: ['card'] })).parents[0].children
    const write = (nodeId = leaf.id) =>
      call('set_text_content', { fileId, updates: [{ nodeId, html: '新标题 🌄' }] })
    const format = (styles, id = leaf.id) =>
      call('update_styles', { fileId, updates: [{ nodeIds: [id], styles }] })
    await select()
    await assert.rejects(format({ fontWeight: 700 }), /selection changed/)
    assert.equal((await call('get_selection')).canFormatText, true)
    await assert.rejects(format({ fontWeight: 700 }, 'card'), /selection changed/)
    await assert.rejects(format({}), /at least one supported style/)
    await assert.rejects(format({ width: '2px' }))
    await assert.rejects(format({ color: 'url(https://example.com)' }))
    await page.evaluate(() => {
      const editor = document.querySelector('[contenteditable]')
      editor.innerHTML = '<b>旧</b>标题'
    })
    await select()
    const mixed = await call('get_selection')
    assert.equal(mixed.textStyles.fontWeight, 'mixed')
    assert.equal(mixed.canFormatText, false)
    await assert.rejects(format({ fontWeight: 700 }), /unchanged verified/)
    await page.evaluate(() => (document.querySelector('[contenteditable]').textContent = '旧标题'))
    await select()
    await call('get_selection')
    await page.evaluate(
      () => (document.querySelector('[contenteditable]').style.fontWeight = '700'),
    )
    await assert.rejects(format({ fontWeight: 700 }), /unchanged verified/)
    await page.evaluate(() => (document.querySelector('[contenteditable]').style.fontWeight = ''))
    for (const styles of [
      { fontWeight: 700 },
      { fontWeight: 400 },
      { fontStyle: 'italic' },
      { fontStyle: 'normal' },
      { textDecoration: 'underline' },
      { textDecoration: 'none' },
      { textDecoration: 'line-through' },
      { textDecoration: 'none' },
    ]) {
      await select()
      const seen = await call('get_selection')
      assert.ok(seen.canFormatText, JSON.stringify(seen))
      const result = await format(styles)
      assert.ok(result.editorMatches, JSON.stringify(result))
      assert.equal(result.text, '旧标题')
      const prop = Object.keys(styles)[0]
      assert.equal(result.textStyles[prop], String(styles[prop]))
      await assert.rejects(format(styles), /selection changed/)
    }
    await page.evaluate(() =>
      document.querySelector('[contenteditable]').removeAttribute('contenteditable'),
    )
    const readStyle = async () =>
      (await call('get_node_info', { fileId, nodeIds: [leaf.id] })).nodes[0].styleReadback
    assert.equal((await readStyle()).matches, true)
    await page.evaluate(() =>
      document.querySelector('[data-text-color-fill]').setAttribute('contenteditable', 'true'),
    )
    await select()
    await assert.rejects(write(), /selection changed/)
    const current = await call('get_selection', { fileId })
    assert.equal(current.renderedNodeVerified, true)
    assert.deepEqual(current.nodeIds, [leaf.id])
    await assert.rejects(call('get_selection', { fileId: 'other' }), /paired page/)
    await assert.rejects(write('card'), /selection changed/)
    await call('get_selection')
    await page.evaluate(() =>
      document
        .querySelector('[contenteditable]')
        .insertAdjacentHTML('afterend', '<span data-node-id="row.b@a[2]"></span>'),
    )
    await assert.rejects(write(), /selection changed/)
    await page.evaluate(() => document.querySelector('span').remove())
    await select()
    await call('get_selection')
    await page.evaluate(() => {
      const el = document.querySelector('[contenteditable]')
      el.replaceWith(el.cloneNode(true))
    })
    await select()
    await assert.rejects(write(), /selection changed/)
    await call('get_selection')
    await call('browser_disconnect')
    await popup({ type: 'disconnect' })
    await pair()
    await assert.rejects(write(), /selection changed/)
    await page.evaluate(() => {
      const node = document.querySelector('[contenteditable]').firstChild
      getSelection().setBaseAndExtent(node, 0, node, 1)
    })
    assert.equal((await call('get_selection')).wholeLayerUpdateAvailable, false)
    await assert.rejects(format({ fontStyle: 'italic' }), /entire text/)
    await call('get_selection')
    await assert.rejects(write(), /entire text/)
    const caret = (offset) =>
      page.evaluate(
        (pos) =>
          getSelection().collapse(document.querySelector('[contenteditable]').firstChild, pos),
        offset,
      )
    await caret(1)
    assert.equal((await call('get_selection')).wholeLayerUpdateAvailable, true)
    await caret(2)
    await assert.rejects(write(), /selection changed/)
    await call('get_selection')
    const updated = await write()
    assert.equal(updated.nodeId, leaf.id)
    assert.equal(updated.editorMatches, true)
    assert.equal(updated.persistence, 'unverified')
    const verify = async () =>
      (await call('get_node_info', { fileId, nodeIds: [leaf.id] })).nodes[0].writeReadback
    assert.deepEqual(await verify(), {
      matches: null,
      observation: 'editor-active',
      cloudSaveVerified: false,
    })
    await assert.rejects(write(), /selection changed/)
    await page.evaluate(() =>
      document.querySelector('[contenteditable]').removeAttribute('contenteditable'),
    )
    const after = await call('get_node_info', { fileId, nodeIds: [leaf.id] })
    assert.equal(after.nodes[0].textContent, '新标题 🌄')
    await page.evaluate(() => {
      const card = document.querySelector('[data-node-id=card]')
      card.style.cssText = 'width:120px;height:90px;background:red;transform:scale(.4);display:flex'
      card.firstElementChild.style.cssText =
        'margin-left:auto;width:50px;height:90px;background:blue'
      card.insertAdjacentHTML(
        'afterend',
        '<div style="position:fixed;inset:0;background:lime"></div>',
      )
    })
    const layout = await page.content()
    const shot = await client.callTool({
      name: 'get_screenshot',
      arguments: {
        fileId,
        nodeId: 'card',
        region: { x: 60, y: 65, width: 20, height: 10 },
        scale: 2,
      },
    })
    assert.ok(!shot.isError, shot.content[0].text)
    const png = PNG.sync.read(Buffer.from(shot.content[1].data, 'base64'))
    assert.deepEqual([png.width, png.height], [40, 20])
    assert.equal(png.data.readUInt32BE(19 * 4), 0xff0000ff)
    assert.equal(png.data.readUInt32BE(20 * 4), 0x0000ffff)
    const exported = await call('export', {
      fileId,
      nodes: { card: [{ format: 'png', scale: '60w' }] },
    })
    assert.equal(PNG.sync.read(await readFile(exported.files[0].path)).width, 60)
    const pdf = await call('export_combined_pdf', { fileId, nodeIds: [leaf.id, 'card'] })
    const pages = (await PDFDocument.load(await readFile(pdf.files[0].path))).getPages()
    assert.deepEqual(
      pages.map((p) => p.getWidth()),
      [37.5, 90],
    )
    assert.equal(await page.content(), layout)
    assert.deepEqual(await verify(), {
      matches: true,
      observation: 'same-document',
      cloudSaveVerified: false,
    })
    await call('browser_disconnect')
    await popup({ type: 'disconnect' })
    await pair()
    assert.equal((await verify()).observation, 'same-document')
    await page.evaluate(() => {
      document.activeElement.blur()
      document.querySelector('[data-node-id=card]').setAttribute('aria-selected', 'true')
      document.querySelector('[data-text-color-fill]').setAttribute('data-selected', 'true')
    })
    const selected = await call('get_selection', { fileId })
    assert.equal(selected.readOnly, true)
    assert.deepEqual(selected.nodeIds, ['card', leaf.id])
    assert.equal(selected.revision, undefined)
    await assert.rejects(format({ fontStyle: 'italic' }), /visible canvas/)
    await assert.rejects(write(), /visible canvas/)
    await page.evaluate(() => (document.querySelector('[data-node-id=card]').hidden = true))
    assert.equal((await call('get_selection')).selectionVerified, false)
    assert.deepEqual(await page.evaluate(() => used), [])
    documentId = 'doc2'
    await assert.rejects(call('get_basic_info'), /wrong document/)
    onUpdate(tab.id, { status: 'loading' })
    assert.equal((await popup({ type: 'status' })).connected, false)
    await call('browser_disconnect')
    reopenedTitle = undefined
    documentId += 'c'
    await page.reload()
    await pair()
    await select()
    await caret(1)
    await call('get_selection')
    const color = await format({ color: '#AB1c3D' })
    assert.ok(color.editorMatches, JSON.stringify(color))
    assert.equal(color.textStyles.color, 'rgb(171, 28, 61)')
    await select()
    assert.equal((await call('get_selection')).canFormatText, true)
    assert.equal((await format({ color: '#ab1c3d' })).changed, false)
    assert.deepEqual(await page.evaluate(() => used), [])
    await call('browser_disconnect')
    await popup({ type: 'disconnect' })
    for (const title of ['新标题 🌄', '旧标题']) {
      reopenedTitle = title
      documentId += 'x'
      await page.reload()
      await pair()
      if (title === '旧标题') {
        assert.deepEqual(await readStyle(), {
          matches: false,
          observation: 'new-document',
          cloudSaveVerified: false,
        })
        await page.evaluate(
          () => (document.querySelector('[data-text-color-fill]').style.color = '#ab1c3d'),
        )
        assert.equal((await readStyle()).matches, true)
      }
      assert.deepEqual(await verify(), {
        matches: title === '新标题 🌄',
        observation: 'new-document',
        cloudSaveVerified: false,
      })
      await call('browser_disconnect')
      await popup({ type: 'disconnect' })
    }
    reopenedTitle = undefined
    documentId += 'batch'
    await page.reload()
    await pair()
    await select()
    assert.equal((await call('get_selection')).canCombineStyles, true)
    const batch = {
      fontWeight: 'bold',
      fontStyle: 'italic',
      color: '#ab1c3d',
      textDecoration: 'underline',
    }
    const expected = { ...batch, fontWeight: '700', color: 'rgb(171, 28, 61)' }
    const formatted = await format(batch)
    assert.ok(formatted.editorMatches, JSON.stringify(formatted))
    assert.deepEqual(formatted.textStyles, expected)
    assert.equal(await page.evaluate(() => document.execCommand('undo')), true)
    await select()
    const undone = await call('get_selection')
    assert.equal(undone.plainEditor, true)
    assert.equal(undone.text, '旧标题')
    assert.equal((await format(batch)).editorMatches, true)
    await select()
    assert.equal((await call('get_selection')).wholeLayerUpdateAvailable, true)
    const edited = await call('set_text_content', {
      fileId,
      updates: [{ nodeId: leaf.id, html: '&lt;img src=x&gt; &amp; 标题<br>第二行 🌄' }],
    })
    assert.equal(edited.preservedStyles, true, JSON.stringify(edited))
    assert.equal(edited.text, '<img src=x> & 标题\n第二行 🌄')
    assert.deepEqual(edited.textStyles, expected)
    assert.equal(await page.evaluate(() => document.querySelectorAll('img').length), 0)
    await select()
    const currentRich = await call('get_selection')
    assert.equal(currentRich.canReplaceInline, true)
    const replaceInline = (html) =>
      call('set_text_content', { fileId, updates: [{ nodeId: leaf.id, html }] })
    await assert.rejects(replaceInline('<span style="color:url(x)">bad</span>'))
    const rich = await replaceInline(
      '价格 <span style="font-weight:700;color:#ff0000">¥99</span><br><i>有效</i>',
    )
    assert.ok(rich.editorMatches, JSON.stringify(rich))
    assert.equal(rich.text, '价格 ¥99\n有效')
    assert.equal(rich.inlineStyles.length, 3)
    assert.equal(rich.inlineStyles[1].style.color, 'rgb(255, 0, 0)')
    assert.equal(rich.inlineStyles[2].style.fontStyle, 'italic')
    const target = { fileId, nodeId: leaf.id }
    const markup = await call('get_jsx', target)
    assert.deepEqual(markup.omittedInlineStyleNodes, [])
    assert.match(markup.jsx, /rgb\(255, 0, 0\)/)
    assert.match(markup.innerHtml, /color:#ff0000/)
    assert.match(markup.innerHtml, /<br>/)
    const react = await call('export_jsx', { ...target, styles: 'tailwind' })
    assert.match(react.code, /font-style:italic/)
    assert.match(react.code, /font-weight:700/)
    await select()
    await call('get_selection')
    const replay = await replaceInline(markup.innerHtml)
    assert.equal(replay.editorMatches, true, JSON.stringify(replay))
    assert.deepEqual(replay.inlineStyles, rich.inlineStyles)
    await page.evaluate(() =>
      document.querySelector('[contenteditable]').removeAttribute('contenteditable'),
    )
    assert.equal((await readStyle()).matches, true)
    assert.equal((await verify()).matches, true)
    await page.evaluate(() => document.querySelector('font').setAttribute('color', '#0000ff'))
    assert.equal((await readStyle()).matches, false)
    assert.equal((await verify()).matches, true)
    assert.deepEqual(await page.evaluate(() => used), [])
    await call('browser_disconnect')
    await popup({ type: 'disconnect' })
  },
)
