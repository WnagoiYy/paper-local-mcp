import { paintCss, blendModes } from '../design/paint.mjs'
// Export only properties from the inspector. Layer names never substitute for body text.
export function observedStyle(p, includeDefaults = false) {
  const style = {}
  for (const key of ['width', 'height', 'fontSize', 'lineHeight', 'borderRadius', 'gap'])
    if (/^\d+(\.\d+)?$/.test(p[key])) style[key] = p[key] + 'px'
  if (p.paddingX && p.paddingY) style.padding = p.paddingY + 'px ' + p.paddingX + 'px'
  if (p.fill) {
    const color = paintCss(p.fill, p.fillOpacity)
    if (color) style[p.fontSize ? 'color' : 'backgroundColor'] = color
  }
  if ((includeDefaults || p.mixBlendMode !== 'normal') && blendModes.includes(p.mixBlendMode))
    style.mixBlendMode = p.mixBlendMode
  if (p.fontSize && /^-?\d+(?:\.\d+)?%$/.test(p.tracking) && parseFloat(p.tracking) !== 0)
    style.letterSpacing = Number((parseFloat(p.tracking) / 100).toFixed(5)) + 'em'
  if (/^\d+(\.\d+)?%$/.test(p.opacity)) style.opacity = parseFloat(p.opacity) / 100
  return style
}
function styleAttributes(style, mode) {
  if (mode !== 'tailwind') return ' style={' + JSON.stringify(style) + '}'
  const inline = {},
    tokens = []
  for (const [key, value] of Object.entries(style)) {
    if (!/^[\w.#% -]+$/.test(String(value))) {
      inline[key] = value
      continue
    }
    const property = key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
    tokens.push('[' + property + ':' + String(value).replaceAll(' ', '_') + ']')
  }
  return (
    (tokens.length ? ' className="' + tokens.join(' ') + '"' : '') +
    (Object.keys(inline).length ? ' style={' + JSON.stringify(inline) + '}' : '')
  )
}
function styledBody(n, mode) {
  if (n.text == null) return ''
  const emit = (s) => (s ? '{' + JSON.stringify(s) + '}' : '')
  if (!n.textRuns?.length) return emit(n.text)
  let cursor = 0,
    result = ''
  for (const { start, end, text, style } of n.textRuns) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < cursor ||
      end <= start ||
      end > n.text.length ||
      n.text.slice(start, end) !== text
    )
      throw Error('Recheck the recorded text ranges')
    result +=
      emit(n.text.slice(cursor, start)) +
      '<span' +
      styleAttributes(style, mode) +
      '>' +
      emit(text) +
      '</span>'
    cursor = end
  }
  return result + emit(n.text.slice(cursor))
}
export function observedJSX(
  root,
  {
    react = false,
    layerNames = !react,
    styles = 'inline',
    includeRootPositioning = false,
    renderElement,
  } = {},
) {
  const missingText = [],
    inferredDirections = [],
    unknownDirections = []
  let count = 0
  function emit(n) {
    count++
    const isText = n.row.type === 'text'
    const tag = isText ? 'span' : 'div'
    const style = { ...observedStyle(n.props), ...n.style }
    if (isText && /  |\n/.test(n.text ?? '')) style.whiteSpace ??= 'pre-wrap'
    if (n === root && includeRootPositioning) {
      if (![n.props.x, n.props.y].every((v) => /^-?\d+(?:\.\d+)?$/.test(v ?? '')))
        throw Error('Root position unavailable in the inspector')
      Object.assign(style, { position: 'absolute', left: n.props.x + 'px', top: n.props.y + 'px' })
    }
    if (react) {
      if (n.props.width === 'Fit') style.width = 'fit-content'
      if (n.props.height === 'Fit') style.height = 'fit-content'
      if (isText) style.whiteSpace ??= 'pre-wrap'
      style.boxSizing ??= 'border-box'
    }
    if (!isText && style.gap !== undefined) {
      style.display = 'flex'
      const increasing = (key) =>
        n.children.length >= 2 &&
        n.children.every(
          (c, i, a) =>
            /^-?\d+(\.\d+)?$/.test(c.props[key]) &&
            (!i || Number(c.props[key]) > Number(a[i - 1].props[key])),
        )
      const x = increasing('x'),
        y = increasing('y')
      if (style.flexDirection == null && x !== y) {
        style.flexDirection = x ? 'row' : 'column'
        inferredDirections.push({ row: n.row, direction: style.flexDirection })
      } else if (style.flexDirection == null) unknownDirections.push(n.row)
    }
    if (isText && n.text == null) missingText.push(n.row)
    const body = isText ? styledBody(n, styles) : n.children.map(emit).join('')
    const jsx =
      '<' +
      tag +
      (n.id && !react ? ' id={' + JSON.stringify(n.id) + '}' : '') +
      (layerNames ? ' layer-name={' + JSON.stringify(n.row.name) + '}' : '') +
      styleAttributes(style, styles) +
      '>' +
      body +
      '</' +
      tag +
      '>'
    return renderElement ? renderElement(n, jsx) : jsx
  }
  return {
    jsx: emit(root),
    count,
    partial: true,
    missingText,
    inferredDirections,
    unknownDirections,
    coverage:
      'Recent parent and inspector observations only. Flex direction inferred from child offsets where possible. Hidden rows and unobserved styles omitted.',
  }
}
