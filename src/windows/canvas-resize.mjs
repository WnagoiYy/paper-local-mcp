import { canvasScale } from './canvas-layout.mjs'

function dimensions(s) {
  const { width, height } = s.data.props
  if (![width, height].every((v) => /^\d+(?:\.\d+)?$/.test(v) && Number(v) > 0)) return
  return { width: Number(width), height: Number(height) }
}

// A UIA runtime key identifies a rendered element, never a Paper document node.
export function resizeEvidence(before, after, axis) {
  const a = dimensions(before)
  const b = dimensions(after)
  const scale = canvasScale(before)
  const next = canvasScale(after)
  const left = before.canvas
  const right = after.canvas
  if (!a || !b || !scale || !next || !left?.length || !right?.length)
    return { observation: 'unavailable' }
  if (scale.windowDpi !== next.windowDpi || scale.zoomPercent !== next.zoomPercent)
    return { observation: 'scale-changed' }
  if (
    before.identity !== after.identity ||
    left.length !== right.length ||
    new Set(left.map((n) => n.key)).size !== left.length ||
    left.some((n, i) => {
      const m = right[i]
      return !n.key || n.key !== m.key || n.role !== m.role || n.parent !== m.parent
    })
  )
    return { observation: 'tree-changed' }

  const factor = scale.screenPixelsPerCssPixel
  const tolerance = (size) => 1 + (Math.abs(size) * scale.windowDpi * 0.005) / 96
  const fits = (box, size) =>
    ['width', 'height'].every(
      (k) => box[k] > 0 && Math.abs(box[k] - size[k] * factor) <= tolerance(size[k]),
    )
  const other = axis === 'width' ? 'height' : 'width'
  const delta = b[axis] - a[axis]
  const expectedDeltaPx = delta * factor
  let stationary = 0
  const matches = []
  for (const [i, n] of left.entries()) {
    const m = right[i]
    const x = n.screenBounds
    const y = m.screenBounds
    if (n.role === 'Text' || n.offscreen || m.offscreen || !x || !y || !fits(x, a)) continue
    if (x[other] !== y[other]) continue
    const change = y[axis] - x[axis]
    if (!change) stationary++
    else if (
      change * delta > 0 &&
      Math.abs(change - expectedDeltaPx) <= tolerance(delta) &&
      fits(y, b)
    )
      matches.push(change)
  }
  return {
    observation:
      matches.length > 1
        ? 'ambiguous'
        : matches.length === 1
          ? 'single-match'
          : stationary
            ? 'no-measurable-change'
            : 'no-match',
    candidateCount: matches.length,
    expectedDeltaPx,
    ...(matches.length === 1 && { observedDeltaPx: matches[0] }),
  }
}
