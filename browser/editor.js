// Passed as a function to chrome.scripting in the isolated extension world.
// No application objects, page scripts, stored account data or network requests.
export async function editorOperation({ path, method, args = {} }) {
  function checkPage() {
    const route = location.pathname.match(/^\/file\/([\w-]+)\/([\w-]+)(?:\/|$)/)
    if (
      location.origin !== 'https://app.paper.design' ||
      !route ||
      path !== '/file/' + route[1] + '/' + route[2] ||
      window !== window.top ||
      document.visibilityState !== 'visible'
    )
      throw Error('Reopen the paired Paper page')
    return { fileId: route[1], pageId: route[2] }
  }
  const page = checkPage()
  const root = document.getElementById('root')
  if (!root) throw Error('Paper editor unavailable')
  if (method === 'get_basic_info')
    return { ...page, title: document.title, scope: 'paired browser page' }
  const active = document.activeElement
  const el = active?.closest(
    '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]',
  )
  const selection = window.getSelection()
  const inside = () =>
    selection?.rangeCount === 1 &&
    el.contains(selection.anchorNode) &&
    el.contains(selection.focusNode)
  if (
    !el ||
    !root.contains(el) ||
    !el.isContentEditable ||
    el.closest(
      'aside,form,nav,dialog,[role=dialog],[role=search],[aria-disabled=true],[aria-readonly=true],[inert],[hidden],[aria-hidden=true]',
    ) ||
    !el.getClientRects().length ||
    !inside()
  )
    throw Error('Enter a visible canvas text editor and select its text in Paper')
  const state = (globalThis.__paperLocalEditing ??= { refs: new WeakMap() })
  if (!state.refs.has(el)) state.refs.set(el, crypto.randomUUID())
  const nodeId = state.refs.get(el)
  const emptyEditor = () =>
    !el.childNodes.length || (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR')
  const visible = () => (emptyEditor() ? '' : el.innerText.replace(/\r\n?/g, '\n'))
  const plainEditor = () =>
    [...el.querySelectorAll('*')].every(
      (n) => ['BR', 'DIV', 'SPAN'].includes(n.tagName) && !n.attributes.length,
    )
  const rect = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const styles = Object.fromEntries(
    [
      'color',
      'fontFamily',
      'fontSize',
      'fontWeight',
      'fontStyle',
      'lineHeight',
      'letterSpacing',
      'textAlign',
      'whiteSpace',
    ].map((k) => [k, cs[k]]),
  )
  const text = visible()
  if (text.length > 16384) throw Error('This text layer exceeds the supported size')
  const selected = selection.toString().replace(/\r\n?/g, '\n')
  const snapshot = {
    ...page,
    nodeId,
    text,
    selected,
    plainEditor: plainEditor(),
    emptyEditor: emptyEditor(),
    styles,
    screenBounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    scope: 'active web text editor; session element reference',
  }
  if (method === 'get_selection') {
    const revision = crypto.randomUUID()
    state.current = {
      nodeId,
      text,
      revision,
      selected,
      markup: plainEditor() ? el.innerHTML : null,
      range: selection.getRangeAt(0).cloneRange(),
      expires: Date.now() + 45000,
    }
    return { ...snapshot, revision }
  }
  if (method === 'get_node_info' || method === 'get_computed_styles') return snapshot
  if (method !== 'set_text_content') throw Error('Unknown operation')
  const old = state.current
  state.current = null
  const live = selection.getRangeAt(0)
  if (
    !old ||
    old.nodeId !== nodeId ||
    old.revision !== args.revision ||
    old.expires < Date.now() ||
    (args.fileId !== undefined && args.fileId !== page.fileId) ||
    nodeId !== args.nodeId ||
    args.expected !== text ||
    old.text !== text ||
    old.selected !== selected ||
    !live.compareBoundaryPoints ||
    live.compareBoundaryPoints(Range.START_TO_START, old.range) !== 0 ||
    live.compareBoundaryPoints(Range.END_TO_END, old.range) !== 0
  )
    throw Error('Editor or selection changed. Read the selection again.')
  if (
    typeof args.text !== 'string' ||
    !args.text.trim() ||
    args.text.length > 4096 ||
    /[\x00-\x09\x0b-\x1f\x7f]/.test(args.text) ||
    args.text.split('\n').some((line) => !line.trim())
  )
    throw Error('Provide nonempty lines of plain text')
  const empty = emptyEditor() && text === '' && args.allowEmpty === true && !selected
  if (!empty && (!selected || selected !== text || live.collapsed))
    throw Error('Select the entire text of one layer before writing')
  if (!plainEditor() || old.markup !== el.innerHTML)
    throw Error('Use an unchanged plain text editor without styled or embedded content')
  if (args.text === text) return { changed: false, editorMatches: true, nodeId, text }
  let inputSeen = false
  const record = (e) => {
    if (
      e.target === el &&
      ['insertText', 'insertParagraph', 'insertLineBreak'].includes(e.inputType)
    )
      inputSeen = true
  }
  el.addEventListener('input', record, true)
  let accepted
  try {
    accepted = document.execCommand('insertText', false, args.text)
  } finally {
    el.removeEventListener('input', record, true)
  }
  await new Promise((resolve) => setTimeout(resolve, 180))
  checkPage()
  const actual = el.isConnected ? visible() : null
  const editorMatches = !!accepted && inputSeen && actual === args.text
  return {
    ...page,
    nodeId,
    inputSeen,
    editorMatches,
    text: actual,
    persistence: 'unverified',
    next: editorMatches
      ? 'Exit and reopen the text layer to check persistence.'
      : 'Inspect the page. Do not retry automatically.',
  }
}
