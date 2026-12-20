import { parseFragment } from 'parse5'
import { jsxToHtml } from '../server/jsx.mjs'
import { parsePaint, blendModes } from '../design/paint.mjs'

const cssNames = {
  width: 'width',
  height: 'height',
  left: 'x',
  top: 'y',
  'border-radius': 'borderRadius',
  gap: 'gap',
  'font-size': 'fontSize',
  'line-height': 'lineHeight',
  'padding-inline': 'paddingX',
  'padding-block': 'paddingY',
  'background-color': 'fill',
  color: 'fill',
  opacity: 'opacity',
}
export const cssText = (obj) =>
  Object.entries(obj)
    .map(([k, v]) => {
      const name = k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
      if (!/^[a-z-]+$/.test(name) || /[;{}]/.test(String(v)))
        throw Error('Use static CSS properties')
      return (
        name +
        ':' +
        v +
        (typeof v === 'number' && !['opacity', 'line-height', 'font-weight'].includes(name)
          ? 'px'
          : '')
      )
    })
    .join(';')
export function inspectorPlan(source, format, textLayer) {
  if (!source || source.length > 4096) throw Error('Provide one short style patch')
  const errors = []
  const html = format === 'jsx' ? jsxToHtml(source, cssText) : source
  const nodes = parseFragment(html.trim(), { onParseError: (e) => errors.push(e) }).childNodes
  const item = nodes[0]
  if (
    errors.length ||
    nodes.length !== 1 ||
    item.tagName !== (textLayer ? 'span' : 'div') ||
    item.childNodes.length ||
    item.attrs.length !== 1 ||
    item.attrs[0].name !== 'style'
  )
    throw Error('Use one empty span for text or div for a frame with only a style attribute')
  const plan = new Map()
  const add = (property, value) => {
    if (plan.has(property)) throw Error('Ambiguous property: ' + property)
    plan.set(property, value)
  }
  function pixels(v) {
    if (!/^(?:0|-?\d+(?:\.\d+)?px)$/.test(v)) throw Error('Use pixels or zero')
    return v.replace(/px$/, '')
  }
  for (const declaration of item.attrs[0].value
    .split(';')
    .map((v) => v.trim())
    .filter(Boolean)) {
    const [name, v, extra] = declaration.split(':').map((v) => v.trim())
    if (!v || extra !== undefined) throw Error('Malformed CSS')
    if (name === 'mix-blend-mode') {
      if (!blendModes.includes(v)) throw Error('Unsupported blend mode')
      add('mixBlendMode', v)
      continue
    }
    if (name === 'letter-spacing' && textLayer) {
      if (!/^(?:0|-?(?:\d+(?:\.\d{1,5})?|\.\d{1,5})em)$/.test(v))
        throw Error('Use em for letter spacing')
      add('tracking', String(Number((parseFloat(v) * 100).toFixed(3))))
      continue
    }
    if (name === 'padding' && !textLayer) {
      const parts = v.split(/\s+/).map(pixels)
      if (parts.length > 2) throw Error('Use horizontal and vertical padding')
      add('paddingX', parts[1] ?? parts[0])
      add('paddingY', parts[0])
      continue
    }
    if (
      !Object.hasOwn(cssNames, name) ||
      (textLayer
        ? ['background-color', 'border-radius', 'gap', 'padding-inline', 'padding-block']
        : ['color', 'font-size', 'line-height']
      ).includes(name)
    )
      throw Error('Unsupported style: ' + name)
    const property = cssNames[name]
    if (property === 'fill') {
      const paint = parsePaint(v)
      if (!paint) throw Error('Use a hex color, rgb(), rgba() or transparent')
      add(property, paint.fill)
      if (paint.fillOpacity != null) add('fillOpacity', paint.fillOpacity)
    } else if (property === 'opacity') {
      if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(v)) throw Error('Use opacity between 0 and 1')
      add(property, String(Math.round(Number(v) * 100)))
    } else add(property, pixels(v))
  }
  if (!plan.size) throw Error('Empty style patch')
  return [...plan].map(([property, value]) => ({ property, value }))
}
