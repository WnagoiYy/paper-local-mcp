import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { windowsText } from '../../src/windows/windows-text.mjs'

// The simulated assembly only links the wire protocol, validation and packet
// encoding. It has no desktop dependencies, even when run on Windows.
const assembly = fileURLToPath(
  new URL('./bin/Release/net8.0/PaperLocal.Text.Tests.dll', import.meta.url),
)
function send(request) {
  return new Promise((resolve, reject) => {
    const proc = execFile(
      'dotnet',
      [assembly, '--wire-test'],
      {
        timeout: 10000,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, out) => {
        if (err) return reject(err)
        try {
          resolve(JSON.parse(out))
        } catch (e) {
          reject(e)
        }
      },
    )
    proc.stdin.on('error', reject)
    proc.stdin.end(JSON.stringify(request) + '\n', 'utf8')
  })
}
const win = windowsText(send)
const call = async (name, args = {}) => JSON.parse((await win.call(name, args)).content[0].text)
const { fileId, pageId, nodeId, nodes } = await call('get_selection')
assert.equal(nodes[0].textContent, '01')
const args = { fileId, pageId, updates: [{ nodeId, html: '海上日出 🌅 &amp; 云海 e\u0301' }] }
const preview = await call('set_text_content', { ...args, prepareOnly: true })
const receipt = await call('set_text_content', args)
assert.equal(preview.applied, false)
assert.equal(receipt.applied, true)
assert.equal(receipt.editorMatches, true)
assert.equal(receipt.persisted, false)
assert.equal(receipt.textContent, '海上日出 🌅 & 云海 e\u0301')
assert.equal(preview.after, receipt.textContent)
assert.equal(win.status().selectionActive, false)
const layer = {
  fileId,
  pageId,
  windowId: 17,
  anchor: 'abc-1',
  before: '01',
  text: '日出 <测试> &amp; 🌅 e\u0301',
}
await assert.rejects(win.replaceSelected({ ...layer, windowId: 18 }), /reviewed layer/)
assert.equal(win.status().selectionActive, false)
const replaced = await win.replaceSelected(layer)
assert.equal(replaced.textContent, layer.text)
assert.equal(replaced.editorMatches, true)
assert.equal(replaced.persisted, false)
assert.equal(win.status().selectionActive, false)
const stale = windowsText(send, () => 1)
const old = JSON.parse((await stale.call('get_selection', {})).content[0].text)
await assert.rejects(
  stale.call('set_text_content', { fileId, updates: [{ nodeId: old.nodeId, html: '过期' }] }),
  /expired before input/,
)
console.log('Node ↔ .NET simulated editor protocol passed, including expiry. No desktop input.')
