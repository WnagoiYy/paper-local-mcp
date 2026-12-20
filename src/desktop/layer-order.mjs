function check(ok, message) {
  if (!ok) throw Error(message)
}
// Parent links are established by Paper's own select-parent command. A row
// between siblings only moves with a sibling if it is a checked descendant.
function block(order, root) {
  const from = order.indexOf(root)
  const members = new Set([root])
  for (let i = from + 1; i < order.length; i++) {
    if (!members.has(order[i].parent)) break
    members.add(order[i])
  }
  return { from, length: members.size }
}
function exchange(order, row, past) {
  const [first, second] = [block(order, row), block(order, past)].sort((a, b) => a.from - b.from)
  check(
    first.from + first.length === second.from,
    'Inspect intervening branches and direct parent links before moving',
  )
  const start = first.from,
    end = second.from + second.length
  const delta = { start, end, split: second.from, past }
  applyExchange(order, delta)
  return delta
}
export function applyExchange(order, { start, end, split }) {
  order.splice(start, end - start, ...order.slice(split, end), ...order.slice(start, split))
}
function family(order, row) {
  return order.filter((r) =>
    row.parent ? r.parent === row.parent : row.group && r.group === row.group,
  )
}
export function planMove(order, row, request, lookup) {
  const siblings = family(order, row)
  const from = siblings.indexOf(row)
  check(from >= 0, 'Check direct parent links or use siblings from a verified duplicate')
  let sibling, side, index, parent, dest
  if (request.parentId) {
    parent = lookup(request.parentId)
    check(
      row.parent === parent,
      'Cross-parent movement is unavailable. Check the direct parent first',
    )
    const range = block(order, parent)
    const end = range.from + range.length
    check(
      siblings.every((s) => order.indexOf(s) < end),
      'Inspect the entire sibling prefix first',
    )
    const bounded = parent.expandedEnd || !!order[end]?.parent
    const desired = request.index == null ? Infinity : Math.max(0, request.index)
    check(
      desired < siblings.length || bounded,
      'Expand and check the end of the branch before appending or clamping an index',
    )
    index = dest = Math.min(siblings.length - 1, desired)
    if (from !== dest) {
      sibling = siblings[dest]
      check(sibling.original, 'Inspect the destination sibling before moving by index')
      side = dest > from ? 'after' : 'before'
    }
  } else {
    sibling = lookup(request.before ?? request.after)
    side = request.before ? 'before' : 'after'
    const to = siblings.indexOf(sibling)
    check(to >= 0 && to !== from, 'Check direct parent links and select a different sibling')
    dest = to - (from < to ? 1 : 0) + (side === 'after' ? 1 : 0)
  }
  const shift = dest - from
  const exchanges = []
  for (let k = 1; k <= Math.abs(shift); k++) {
    exchanges.push(exchange(order, row, siblings[from + k * Math.sign(shift)]))
  }
  return { row, sibling, side, parent, index, shift, exchanges }
}
export function verifyMove(order, item) {
  const { row, parent, index, sibling, side } = item
  const siblings = family(order, row)
  const actual = siblings.indexOf(row)
  if (parent) check(row.parent === parent && actual === index, 'Indexed destination changed')
  if (sibling)
    check(
      actual === siblings.indexOf(sibling) + (side === 'before' ? -1 : 1),
      'Sibling destination changed',
    )
}
