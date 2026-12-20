// The inspector may report parent-relative coordinates. Never use a projected
// position as an edit target or infer a hierarchy from the sidebar order.
const numeric = (value) => /^-?\d+(?:\.\d+)?$/.test(value)
export function matchCanvasRoot({ nodes, scale }, camera, props) {
  if (!scale || !camera || !props || !numeric(props.x) || !numeric(props.y)) return
  if (![camera.x, camera.y].every(Number.isFinite)) return
  const unit = scale.screenPixelsPerCssPixel
  const close = (pixels, value) => Math.abs(pixels - value * unit) <= 1.5
  const candidates = nodes.filter((n) => {
    const box = n.screenBounds
    return (
      n.role !== 'Text' &&
      !n.offscreen &&
      box &&
      close(box.x - camera.x, props.x) &&
      close(box.y - camera.y, props.y)
    )
  })
  if (candidates.length !== 1 || candidates[0].parentId !== null) return
  const [node] = candidates
  const box = node.screenBounds
  const checks = ['position']
  for (const [axis, offset, padding] of [
    ['width', 'x', 'paddingX'],
    ['height', 'y', 'paddingY'],
  ]) {
    if (numeric(props[axis]) && Number(props[axis]) > 0) {
      if (!close(box[axis], props[axis])) return
      checks.push(axis)
      continue
    }
    if (
      props[axis] !== 'Fit' ||
      !props.flexDirection ||
      !numeric(props[padding]) ||
      !node.children.length ||
      node.children.some((c) => c.offscreen || !c.screenBounds)
    )
      return
    const bounds = node.children.map((c) => c.screenBounds)
    const start = Math.min(...bounds.map((r) => r[offset]))
    const end = Math.max(...bounds.map((r) => r[offset] + r[axis]))
    if (
      !close(start - box[offset], props[padding]) ||
      !close(box[offset] + box[axis] - end, props[padding])
    )
      return
    checks.push(padding)
  }
  return {
    nodeId: node.id,
    readOnly: true,
    identityVerified: false,
    source: 'estimated-root-geometry',
    checks,
    observedChildCount: node.children.length,
  }
}
