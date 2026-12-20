// Observes only Paper's publicly visible Windows accessibility surface.
// Never treat UIA indexes or the address-bar suffix as persistent document IDs.
export function paperAddress(tree) {
  const rows = tree.split('\n').map((l) => l.trim().replace(/^\d+ /, ''))
  const doc = rows.findIndex(
    (l) => l.startsWith('document ') && l.includes('https://app.paper.design/file/'),
  )
  if (doc < 0) throw Error('Paper file view unavailable')
  const match = rows[doc].match(
    /https:\/\/app\.paper\.design\/file\/([\w-]+)(?:\/([\w-]+)(?:\/([\w-]+))?)?\/?(?=[\s?#]|$)/,
  )
  if (!match) throw Error('Missing page address')
  return {
    rows,
    doc,
    route: { file: match[1], page: match[2] ?? null, addressHint: match[3] ?? null },
  }
}
export function snapshot(tree) {
  const { rows, doc, route } = paperAddress(tree)
  const root = rows.findIndex((l, i) => i > doc && l.endsWith(' ID: root'))
  if (root < 0) throw Error('No observable Paper canvas')
  const text = []
  for (let i = root + 1; i < rows.length && rows[i].startsWith('text '); i++) {
    text.push(rows[i].replace(/^text (?:\([^)]*\)(?: |$))?/, ''))
  }
  const props = {}
  const value = (l) => l?.match(/ Value: (.*?)(?: ID: [^ ]+)?$/)?.[1]
  for (let i = root + 1; i < rows.length; i++) {
    const row = rows[i]
    if (row.startsWith('text ') && / [XY]$/.test(row) && rows[i + 1]?.startsWith('text field '))
      props[row.at(-1).toLowerCase()] = value(rows[i + 1])
    if (!row.startsWith('combo box ')) continue
    const k = row.match(/ (Width|Height|Opacity) Value:/)?.[1]
    if (k) props[k.toLowerCase()] = value(row)
    if (!props.fill && /^[\da-f]{6}$/i.test(value(row) ?? '')) props.fill = value(row)
  }
  const font = rows.findIndex((l) => l.startsWith('button ') && l.includes(' Font style ID:'))
  if (font >= 0) {
    const sizes = rows
      .slice(font + 1, font + 16)
      .filter((l) => l.startsWith('combo box '))
      .map(value)
    if (sizes.length === 3) [props.fontSize, props.lineHeight, props.tracking] = sizes
  }
  return { ...route, text, props }
}
export function changes(before, after) {
  if (before.file !== after.file || before.page !== after.page)
    throw Error('Paper page changed. Observation stopped.')
  const diff = []
  for (const key of new Set([...Object.keys(before.props), ...Object.keys(after.props)])) {
    if (before.props[key] !== after.props[key])
      diff.push({ field: key, from: before.props[key] ?? null, to: after.props[key] ?? null })
  }
  if (before.addressHint !== after.addressHint)
    diff.push({ field: 'addressHint', from: before.addressHint, to: after.addressHint })
  if (JSON.stringify(before.text) !== JSON.stringify(after.text))
    diff.push({ field: 'visibleText', from: before.text, to: after.text })
  return diff
}
export async function observe(
  readTree,
  { interval = 500, duration = 10000, onChange = () => {}, signal } = {},
) {
  if (!Number.isFinite(interval) || interval < 200 || !Number.isFinite(duration) || duration <= 0)
    throw Error('Invalid timing')
  const start = Date.now()
  let prev = snapshot(await readTree()),
    samples = 1,
    events = 0
  while (!signal?.aborted && Date.now() - start < duration) {
    await new Promise((resolve) => setTimeout(resolve, interval))
    if (signal?.aborted) break
    const current = snapshot(await readTree())
    const diff = changes(prev, current)
    if (diff.length) {
      events++
      await onChange({ elapsed: Date.now() - start, diff })
    }
    samples++
    prev = current
  }
  return { samples, events, elapsed: Date.now() - start }
}
