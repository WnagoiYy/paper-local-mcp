const form = document.querySelector('form')
const stop = document.querySelector('#stop')
const status = document.querySelector('output')
async function send(message) {
  try {
    const state = await chrome.runtime.sendMessage(message)
    form.hidden = state.connected
    stop.hidden = !state.connected
    status.textContent = state.error || (state.connected ? '已连接 · ' + state.title : '')
  } catch {
    status.textContent = '无法连接，请重新配对。'
  }
}
form.onsubmit = async (e) => {
  e.preventDefault()
  const code = document.querySelector('#pair').value.trim()
  form.querySelector('button').disabled = true
  await send({ type: 'connect', code })
  form.reset()
  form.querySelector('button').disabled = false
}
stop.onclick = () => send({ type: 'disconnect' })
await send({ type: 'status' })
