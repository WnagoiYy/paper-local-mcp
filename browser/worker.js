import { editorOperation } from './editor.js'
let session
const status = () => ({ connected: !!session?.ready, title: session?.title })
const pagePath = (url) => {
  const u = new URL(url)
  return (
    u.origin === 'https://app.paper.design' &&
    u.pathname.match(/^\/file\/[\w-]+\/[\w-]+(?=\/|$)/)?.[0]
  )
}
function close() {
  const s = session
  session = undefined
  s?.ws.close()
  chrome.action.setBadgeText({ text: '' })
}
chrome.tabs.onRemoved.addListener((id) => {
  if (id === session?.tabId) close()
})
chrome.tabs.onUpdated.addListener((id, change) => {
  if (
    id === session?.tabId &&
    (change.status === 'loading' || (change.url && pagePath(change.url) !== session.path))
  )
    close()
})
async function connect(code) {
  if (session) throw Error('请先断开当前连接。')
  const parts = code.match(/^(\d{4,5})-([0-9a-f]{12})$/i)
  if (!parts || +parts[1] > 65535 || +parts[1] < 1024) throw Error('请核对配对码。')
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const path = tab?.url && pagePath(tab.url)
  if (!path) throw Error('请先打开 Paper 网页版中的文件。')
  const [document] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'ISOLATED',
    func: (expected) =>
      location.origin === 'https://app.paper.design' &&
      (location.pathname === expected || location.pathname.startsWith(expected + '/')) &&
      window === window.top,
    args: [path],
  })
  if (!document?.result || !document.documentId || session)
    throw Error('请重新打开目标页面后配对。')
  const sessionId = crypto.randomUUID()
  const ws = new WebSocket('ws://127.0.0.1:' + parts[1] + '/paper')
  const s = (session = { ws, path, tabId: tab.id, title: tab.title, ready: false, busy: false })
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (session === s) close()
      reject(Error('连接超时，请重新配对。'))
    }, 5000)
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          type: 'pair',
          path,
          documentId: document.documentId,
          textFormatting: true,
          combinedFormatting: true,
          code: parts[2].toLowerCase(),
        }),
      )
    ws.onclose = () => {
      clearTimeout(timeout)
      if (session === s) close()
      reject(Error('配对码已失效或服务未启动。'))
    }
    ws.onmessage = async (e) => {
      if (session !== s) return
      if (e.data === 'ping') {
        ws.send('pong')
        return
      }
      try {
        const msg = JSON.parse(e.data)
        if (!s.ready) {
          if (msg.type !== 'paired') return close()
          clearTimeout(timeout)
          s.ready = true
          chrome.action.setBadgeText({ text: 'ON' })
          resolve()
          return
        }
        if (
          s.busy ||
          ![
            'get_basic_info',
            'get_tokens',
            'get_fill_image',
            'get_font_family_info',
            'get_children',
            'get_tree_summary',
            'find_nodes',
            'rendered_subtree',
            'raster_snapshot',
            'get_selection',
            'get_node_info',
            'get_computed_styles',
            'set_text_content',
            'update_styles',
          ].includes(msg.method)
        )
          return close()
        s.busy = true
        try {
          const current = await chrome.tabs.get(s.tabId)
          if (!current.active || !current.url || pagePath(current.url) !== s.path || session !== s)
            throw Error('Return to the paired tab')
          const [response] = await chrome.scripting.executeScript({
            target: { tabId: s.tabId, documentIds: [document.documentId] },
            world: 'ISOLATED',
            func: editorOperation,
            args: [{ path: s.path, method: msg.method, args: msg.args, sessionId }],
          })
          if (!response?.result || response.documentId !== document.documentId)
            throw Error('No result. Inspect the editable text selection in Paper before retrying.')
          const payload = JSON.stringify({ id: msg.id, result: response.result })
          if (new TextEncoder().encode(payload).length > 250 * 1024)
            throw Error('Result too large. Request fewer nodes or a shallower tree.')
          if (session === s) ws.send(payload)
        } catch (error) {
          if (session === s)
            ws.send(JSON.stringify({ id: msg.id, error: String(error.message).slice(0, 320) }))
        } finally {
          s.busy = false
        }
      } catch {
        if (session === s) close()
      }
    }
  })
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html'))
    return false
  ;(async () => {
    try {
      if (msg.type === 'connect') await connect(msg.code)
      if (msg.type === 'disconnect') close()
      reply(status())
    } catch (error) {
      reply({ ...status(), error: error.message })
    }
  })()
  return true
})
