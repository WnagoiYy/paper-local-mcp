import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { chromium } from 'playwright-core'
import { editorOperation } from '../browser/editor.js'
import { openLocal, invoke } from '../client.mjs'
import { makeBridge } from '../src/web/browser-bridge.mjs'
import { readFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
test('standalone browser transport exposes design names without opening a connection', async (t) => {
  const client = new Client({ name: 'browser-check', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../cli.mjs', import.meta.url)), '--browser'],
    }),
  )
  t.after(() => client.close())
  const names = (await client.listTools()).tools.map((t) => t.name)
  for (const name of [
    'get_children',
    'get_tree_summary',
    'get_node_info',
    'get_computed_styles',
    'find_nodes',
    'browser_connect',
  ])
    assert.ok(names.includes(name))
  assert.equal((await invoke(client, 'browser_status')).pairing, false)
  await assert.rejects(invoke(client, 'get_children', { fileId: 'test', nodeIds: ['a'] }), /Pair/)
})
const extension = 'chrome-extension://' + 'a'.repeat(32)
test('the installed entry point cannot enable old transports via environment variables', async () => {
  const client = await openLocal({
    PAPER_LOCAL_LEGACY: '1',
    PAPER_LOCAL_DB: ':memory:',
    PAPER_CLI: 'missing-test-cli.exe',
  })
  try {
    const status = await invoke(client, 'connection_status')
    assert.equal(status.independent, true)
    assert.equal(status.browser.pairing, false)
    assert.equal(status.liveTools, 0)
    assert.ok(
      !(await client.listTools()).tools.some((t) =>
        ['prepare_replace', 'import_selection'].includes(t.name),
      ),
    )
    await assert.rejects(invoke(client, 'get_selection', { backend: 'paper' }))
    await assert.rejects(invoke(client, 'finish_working_on_nodes', { copy: true }))
    await assert.rejects(invoke(client, 'get_basic_info', { fileId: 'A'.repeat(26) }))
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    assert.ok(!pkg.dependencies.clipboardy)
    assert.equal((await invoke(client, 'connection_status')).officialRequests, 0)
  } finally {
    await client.close()
  }
})
const socketFor = (code, origin = extension) =>
  new WebSocket('ws://127.0.0.1:' + code.split('-')[0] + '/paper', { origin })
async function pair(code) {
  const ws = socketFor(code)
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'pair', code: code.split('-')[1] }))
  const [ack] = await once(ws, 'message')
  assert.equal(JSON.parse(ack).type, 'paired')
  return ws
}
test('local pairing rejects website origins and invalid codes, never retries after disconnect', async () => {
  const b = makeBridge()
  assert.equal(b.status().pairing, false)
  try {
    const { code } = await b.open()
    const foreign = socketFor(code, 'https://other.example')
    await assert.rejects(once(foreign, 'open'), /401/)
    const bad = socketFor(code)
    await once(bad, 'open')
    bad.send(JSON.stringify({ type: 'pair', code: 'invalid' }))
    await once(bad, 'close')
    assert.equal(b.status().connected, false)
    const ws = await pair(code)
    const first = b.send('get_selection')
    await assert.rejects(b.send('get_selection'), /still running/)
    ws.terminate()
    await assert.rejects(first, /Session closed/)
    assert.equal(b.status().connected, false)
  } finally {
    b.close()
  }
})

test(
  'web editor and stdio MCP exchange Chinese text on an offline Chromium fixture',
  { timeout: 65000 },
  async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../browser/manifest.json', import.meta.url), 'utf8'),
    )
    assert.deepEqual(manifest.permissions, ['activeTab', 'scripting'])
    const mcp = await openLocal({ PAPER_LOCAL_DB: ':memory:', PAPER_LOCAL_LEGACY: '0' })
    let browser, ws
    try {
      const call = (name, args = {}) => invoke(mcp, 'browser_' + name, args)
      assert.equal((await call('status')).pairing, false)
      await assert.rejects(call('get_selection'), /Pair/)
      browser = await chromium.launch({ channel: 'msedge', headless: true })
      const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
      const path = '/file/test/p1'
      // All traffic is fulfilled in memory. No Paper application, account or network is involved.
      await page.route('**/*', (route) =>
        route.fulfill({
          contentType: 'text/html;charset=utf-8',
          body: '<!doctype html><meta charset="utf-8"><title>Offline test</title><main id="root"><div id="editor" contenteditable="true" style="color:rgb(1, 2, 3);font-size:18px">日出 06:53 · 云海</div><aside><div contenteditable="true" id="other">ignored</div></aside></main>',
        }),
      )
      await page.goto('https://app.paper.design' + path)
      const select = async (selector = '#editor', end) =>
        page.evaluate(
          ({ selector, end }) => {
            const el = document.querySelector(selector)
            el.focus()
            const selection = getSelection(),
              range = document.createRange()
            range.selectNodeContents(el)
            if (end) range.setEnd(el.firstChild, end)
            selection.removeAllRanges()
            selection.addRange(range)
          },
          { selector, end },
        )
      await page.evaluate(() => {
        globalThis.events = []
        for (const name of ['beforeinput', 'input', 'paste', 'copy', 'cut'])
          document.addEventListener(name, (e) => events.push([e.type, e.inputType]), true)
      })
      const { code } = await call('connect')
      ws = await pair(code)
      ws.on('message', async (data) => {
        if (data.toString() === 'ping') return ws.send('pong')
        const message = JSON.parse(data)
        try {
          const result = await page.evaluate(editorOperation, {
            path,
            method: message.method,
            args: message.args,
          })
          ws.send(JSON.stringify({ id: message.id, result }))
        } catch (e) {
          ws.send(JSON.stringify({ id: message.id, error: e.message }))
        }
      })
      assert.equal((await call('get_basic_info')).title, 'Offline test')
      const args = { fileId: 'test', pageId: 'p1', nodeIds: ['card'] }
      await assert.rejects(call('get_children', args), /unambiguous/)
      await page.evaluate(() =>
        document
          .getElementById('root')
          .insertAdjacentHTML(
            'beforeend',
            '<section data-node-id="card"><div><div data-node-id="a" data-layer-name="标题"><i data-node-id="nested"></i></div></div><div data-paper-node-id="b" data-layer-name="标题"></div></section><aside><div data-node-id="card"></div></aside>',
          ),
      )
      assert.equal((await call('get_basic_info')).observedNodeCount, 4)
      const children = await call('get_children', args)
      assert.deepEqual(
        children.parents[0].children.map((r) => r.id),
        ['a', 'b'],
      )
      assert.equal(children.complete, false)
      assert.equal(
        (await call('get_tree_summary', args)).summaries[0].children[0].children[0].id,
        'nested',
      )
      assert.equal(
        (await call('get_tree_summary', { ...args, depth: 1 })).summaries[0].children[0]
          .depthLimited,
        true,
      )
      assert.equal(
        (await call('get_node_info', { ...args, nodeIds: ['nested'] })).nodes[0].parentId,
        'a',
      )
      assert.equal((await call('get_computed_styles', args)).nodes[0].styles.display, 'block')
      assert.equal(
        (await call('find_nodes', { fileId: 'test', nodeId: 'card', name: '标题' })).nodes.length,
        2,
      )
      await assert.rejects(call('get_children', { ...args, pageId: 'p2' }), /Wrong page/)
      await assert.rejects(call('get_children', { ...args, fileId: 'other' }), /Wrong file/)
      await page.evaluate(() => document.querySelector('i').setAttribute('data-parent-id', 'card'))
      await assert.rejects(call('get_children', args), /unambiguous/)
      await page.evaluate(
        () => (document.querySelector('i').outerHTML = '<i data-node-id="b"></i>'),
      )
      await assert.rejects(call('get_children', args), /unambiguous/)
      await page.evaluate(
        () =>
          (document.querySelector('section').outerHTML =
            '<section><div data-node-id="child" data-parent-id="card" data-layer-name="标题"></div><div data-node-id="card"></div></section>'),
      )
      assert.equal((await call('get_children', args)).parents[0].children[0].id, 'child')
      assert.equal(
        (await call('find_nodes', { fileId: 'test', nodeId: 'card', name: '标题' })).nodes.length,
        1,
      )
      await page.evaluate(() =>
        document.querySelector('section').lastElementChild.setAttribute('data-parent-id', 'child'),
      )
      await assert.rejects(call('get_children', args), /unambiguous/)
      await page.evaluate(() => document.querySelector('section').remove())
      await assert.rejects(call('get_children', args), /unambiguous/)
      await page.evaluate(() =>
        document
          .getElementById('root')
          .insertAdjacentHTML(
            'beforeend',
            '<section data-node-id="card"><div data-node-id="item.b@a%[0]" data-text-color-fill>Sky&nbsp;blue</div><div data-node-id="other">Sky blue</div></section>',
          ),
      )
      const textArgs = { fileId: 'test', nodeId: 'card', textValue: 'sky*b*e' }
      const textHits = await call('find_nodes', textArgs)
      assert.equal(textHits.total, 1)
      assert.equal(textHits.nodes[0].id, 'item.b@a%[0]')
      assert.equal(
        (await call('get_node_info', { ...args, nodeIds: ['item.b@a%[0]'] })).nodes[0].textContent,
        'Sky blue',
      )
      assert.equal((await call('find_nodes', { ...textArgs, textValue: 'Sky blue*blue' })).total, 0)
      const branch = { fileId: 'test', nodeId: 'card' }
      const markup = await call('get_jsx', branch)
      assert.equal(markup.count, 3)
      assert.equal(markup.jsx.split('Sky blue').length, 2)
      assert.match((await call('export_jsx', { ...branch, styles: 'tailwind' })).code, /className=/)
      await assert.rejects(
        call('get_jsx', { ...branch, expandInstances: true }),
        /component definitions/,
      )
      await page.evaluate(() => document.querySelector('section').remove())
      await select('#other')
      await assert.rejects(call('get_selection'), /visible canvas/)
      await select()
      const obs = await call('get_selection')
      assert.equal(obs.text, '日出 06:53 · 云海')
      assert.equal(obs.styles.fontSize, '18px')
      const replace = (o, text) =>
        call('set_text_content', { nodeId: o.nodeId, revision: o.revision, expected: o.text, text })
      await select('#editor', 2)
      await assert.rejects(replace(obs, '不能替换'), /selection changed/)
      await assert.rejects(replace(await call('get_selection'), '不能替换'), /entire text/)
      await select()
      const next = await call('get_selection')
      const target = '武功山 · 晨雾散去 07:20 🌄 <b>云海</b>'
      const result = await replace(next, target)
      assert.equal(result.editorMatches, true)
      assert.equal(result.persistence, 'unverified')
      assert.equal(await page.locator('#editor').innerText(), target)
      assert.equal(await page.locator('#editor b').count(), 0)
      assert.equal((await call('get_node_info')).text, target)
      assert.deepEqual(
        await page.evaluate(() => events.filter(([name]) => name !== 'beforeinput')),
        [['input', 'insertText']],
      )
      await assert.rejects(replace(next, '重复写'), /selection changed/)
      await page.evaluate(() => document.execCommand('undo'))
      assert.equal(await page.locator('#editor').innerText(), obs.text)
      await select()
      const fresh = await call('get_selection')
      const update = (o, html, options = {}) =>
        call('set_text_content', {
          revision: o.revision,
          expected: o.text,
          fileId: o.fileId,
          updates: [{ nodeId: o.nodeId, html }],
          ...options,
        })
      await assert.rejects(update(fresh, '<img src="x">'))
      await assert.rejects(update(fresh, '<u>新内容</u>'))
      await assert.rejects(update(fresh, '错误文件', { fileId: 'different' }), /selection changed/)
      const multiline = await update(
        await call('get_selection'),
        '山间晨光 🌤️<br>日出 06:42 &amp; 云海',
      )
      assert.equal(multiline.text, '山间晨光 🌤️\n日出 06:42 & 云海')
      assert.equal(multiline.editorMatches, true)
      await select()
      const reselected = await call('get_selection')
      assert.equal(reselected.text, multiline.text)
      assert.equal(reselected.selected, multiline.text)
      const single = await replace(reselected, '中文单行')
      assert.equal(single.editorMatches, true)
      await page.evaluate(() => document.execCommand('undo'))
      assert.equal(await page.locator('#editor').innerText(), multiline.text)
      await page.evaluate(
        () =>
          (document.querySelector('#editor').innerHTML = '<span style="color:red">红字</span>标题'),
      )
      await select()
      const rich = await call('get_selection')
      assert.equal(rich.plainEditor, false)
      await assert.rejects(replace(rich, '新标题'), /plain text editor/)
      for (const blank of ['', '<br>']) {
        await page.evaluate((html) => (document.querySelector('#editor').innerHTML = html), blank)
        await select()
        const empty = await call('get_selection')
        assert.equal(empty.emptyEditor, true)
        assert.equal(empty.text, '')
        await assert.rejects(update(empty, '初次输入'), /allowEmpty/)
        const entered = await update(empty, '新的标题<br>清晨的云海', { allowEmpty: true })
        assert.equal(entered.editorMatches, true)
        assert.equal(entered.text, '新的标题\n清晨的云海')
      }
      assert.deepEqual(
        await page.evaluate(() =>
          events.filter(([event]) => ['paste', 'copy', 'cut'].includes(event)),
        ),
        [],
      )
      await page.evaluate(() => history.pushState({}, '', '/file/test/p2'))
      await assert.rejects(call('get_selection'), /paired Paper page/)
      assert.equal((await call('disconnect')).connected, false)
      assert.equal((await invoke(mcp, 'connection_status')).officialRequests, 0)
    } finally {
      ws?.terminate()
      await browser?.close()
      await mcp.close()
    }
  },
)
