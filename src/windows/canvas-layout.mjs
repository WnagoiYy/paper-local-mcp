// The toolbar displays rounded percentages. Do not claim design-space coordinates.
export function canvasScale({ rows = [], windowDpi }) {
  if (!Number.isInteger(windowDpi) || windowDpi < 48 || windowDpi > 960) return
  const candidates = rows.filter(
    (r, i) =>
      r.role === 'Button' &&
      /^\d+(?:\.\d+)?%$/.test(r.name) &&
      rows[i + 1]?.role === 'Text' &&
      rows[i + 1].name === r.name &&
      rows[i + 2]?.role === 'Image' &&
      rows[i + 3]?.role === 'Button' &&
      rows[i + 3].name === 'Share',
  )
  if (candidates.length !== 1) return
  const zoomPercent = parseFloat(candidates[0].name)
  if (!(zoomPercent >= 1 && zoomPercent <= 6400)) return
  return {
    zoomPercent,
    windowDpi,
    screenPixelsPerCssPixel: ((windowDpi / 96) * zoomPercent) / 100,
    approximate: true,
  }
}

export function relativeBox(node, parent, scale) {
  const box = node.screenBounds
  if (!scale || !box || node.offscreen || (parent && (!parent.screenBounds || parent.offscreen)))
    return
  const unit = (n) => Math.round((n / scale.screenPixelsPerCssPixel) * 10000) / 10000
  const size = { width: unit(box.width), height: unit(box.height) }
  if (!parent) return size
  return {
    ...size,
    left: unit(box.x - parent.screenBounds.x),
    top: unit(box.y - parent.screenBounds.y),
  }
}
export function exportLayout(scale) {
  const missing = []
  let measured = 0
  function styles(node, parent) {
    if (!scale) return {}
    const box = relativeBox(node, parent, scale)
    if (!box) {
      missing.push(node.id)
      return node.children.length ? { position: 'relative' } : {}
    }
    measured++
    const style = {
      position: parent ? 'absolute' : 'relative',
      display: 'block',
      boxSizing: 'border-box',
    }
    for (const [key, value] of Object.entries(box)) style[key] = value + 'px'
    return style
  }
  return {
    styles,
    report: () => ({
      mode: scale && measured ? 'estimated' : 'structure',
      ...(scale && { scale }),
      measured,
      unmeasuredNodeIds: missing,
    }),
  }
}
