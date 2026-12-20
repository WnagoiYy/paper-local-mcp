import { canvasScale } from './canvas-layout.mjs'
import { matchCanvasRoot } from './canvas-selection.mjs'

function dimensions(s) {
  const { width, height } = s.data.props
  if (![width, height].every((v) => /^\d+(?:\.\d+)?$/.test(v) && Number(v) > 0)) return
  return { width: Number(width), height: Number(height) }
}

// A UIA runtime key identifies a rendered element, never a Paper document node.
function compareFrames(before, after) {
  const scale = canvasScale(before)
  const next = canvasScale(after)
  const left = before.canvas
  const right = after.canvas
  if (!scale || !next || !left?.length || !right?.length) return { observation: 'unavailable' }
  if (scale.windowDpi !== next.windowDpi || scale.zoomPercent !== next.zoomPercent)
    return { observation: 'scale-changed' }
  if (
    before.identity !== after.identity ||
    left.length !== right.length ||
    new Set(left.map((n) => n.key)).size !== left.length ||
    left.some((n, i) => {
      const m = right[i]
      return (
        !n.key ||
        n.key !== m.key ||
        n.role !== m.role ||
        n.parent !== m.parent ||
        (n.parent !== null && (!Number.isInteger(n.parent) || n.parent < 0 || n.parent >= i))
      )
    })
  )
    return { observation: 'tree-changed' }

  return { scale, left, right }
}

function projectedRoot(s, scale) {
  const nodes = []
  for (const [index, entry] of s.canvas.entries()) {
    const node = { ...entry, id: index, parentId: entry.parent, children: [] }
    nodes.push(node)
    if (entry.parent !== null) nodes[entry.parent].children.push(node)
  }
  return matchCanvasRoot({ nodes, scale }, s.cameraBounds, s.data.props)?.nodeId
}

export function positionEvidence(before, after, axis) {
  const frames = compareFrames(before, after)
  if (frames.observation) return frames
  const { scale, left, right } = frames
  if (!before.cameraBounds || !after.cameraBounds) return { observation: 'unavailable' }
  if (['x', 'y', 'width', 'height'].some((k) => before.cameraBounds[k] !== after.cameraBounds[k]))
    return { observation: 'camera-changed' }
  const i = projectedRoot(before, scale)
  if (i === undefined) return { observation: 'no-unique-root' }
  const a = left[i].screenBounds,
    b = right[i].screenBounds
  if (!b || right[i].offscreen) return { observation: 'unavailable' }
  const other = axis === 'x' ? 'y' : 'x'
  const delta = Number(after.data.props[axis]) - Number(before.data.props[axis])
  const observedDeltaPx = b[axis] - a[axis]
  const expectedDeltaPx = delta * scale.screenPixelsPerCssPixel
  const evidence = { expectedDeltaPx, observedDeltaPx, identityVerified: false }
  if (b[other] !== a[other] || Math.abs(b.width - a.width) > 1 || Math.abs(b.height - a.height) > 1)
    return { ...evidence, observation: 'other-geometry-changed' }
  if (!observedDeltaPx) return { ...evidence, observation: 'no-measurable-change' }
  if (
    projectedRoot(after, scale) !== i ||
    observedDeltaPx * delta <= 0 ||
    Math.abs(observedDeltaPx - expectedDeltaPx) > 1.5
  )
    return { ...evidence, observation: 'no-match' }
  return { ...evidence, observation: 'single-match' }
}

export function resizeEvidence(before, after, axis) {
  const a = dimensions(before)
  const b = dimensions(after)
  if (!a || !b) return { observation: 'unavailable' }
  const frames = compareFrames(before, after)
  if (frames.observation) return frames
  const { scale, left, right } = frames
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
