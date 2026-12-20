const modes = [
  'Normal',
  'Darken',
  'Multiply',
  'Color Burn',
  'Lighten',
  'Screen',
  'Plus Lighter',
  'Color Dodge',
  'Overlay',
  'Soft Light',
  'Hard Light',
  'Difference',
  'Exclusion',
  'Hue',
  'Saturation',
  'Color',
  'Luminosity',
]
const cssMode = (s) => s.toLowerCase().replaceAll(' ', '-')
export const blendModes = modes.map(cssMode)
export const blendOps = ['open_blend', 'choose_blend']

export function blendInput(sky, window, p, { op, expected, desired }) {
  const field = p.blend
  if (
    !field ||
    !blendModes.includes(desired) ||
    field.value !== expected ||
    p.fields.name ||
    p.fields.pageName ||
    p.node?.editorParts ||
    !p.node ||
    p.comments ||
    p.resourceTitle?.editing ||
    !blendOps.includes(op)
  )
    throw Error('Check the selected layer and blend setting')
  const open = op === 'open_blend'
  if (open ? p.components?.menuOpen || field.choices : !field.choices)
    throw Error('Unexpected blend menu state')
  const index = open ? field.index : field.choices.find((c) => c.value === desired)?.index
  if (!index) throw Error('Inspect the native blend choices again')
  return sky.click({ window, element_index: index })
}

export function checkBlend(before, after, desired, opened) {
  const props = { ...before.props, mixBlendMode: opened ? before.props.mixBlendMode : desired }
  if (
    !after.blend ||
    !!after.blend.choices !== opened ||
    !!after.components?.menuOpen !== opened ||
    after.blend.value !== props.mixBlendMode ||
    before.addressHint !== after.addressHint ||
    before.node?.kind !== after.node?.kind ||
    before.file !== after.file ||
    before.page !== after.page ||
    JSON.stringify(before.layers) !== JSON.stringify(after.layers) ||
    JSON.stringify(props) !== JSON.stringify(after.props)
  )
    throw Error('Unexpected blend menu, selected layer or style. Inspect the current layer.')
}

// The blend button and the menu expose their label, unlike unlabeled toggle
// controls. Only accept the exact native list once, inside Blending.
export function blendPanel(lines) {
  const marker = lines.findIndex((l) => /^\d+ text \([^)]*\) Blending$/.test(l))
  if (marker < 0 || lines.some((l, i) => i !== marker && /^\d+ text \([^)]*\) Blending$/.test(l)))
    return
  const section = lines.slice(marker + 1, marker + 45)
  const opacity = section.findIndex((l) => /^\d+ combo box .* Opacity Value:/.test(l))
  if (opacity < 0 || opacity > 10) return
  const trigger = section.slice(opacity + 1, opacity + 5).flatMap((l) => {
    const m = l.match(/^(\d+) button \([^)]*\) ([A-Za-z ]+) ID: \S+$/)
    return m && modes.includes(m[2]) ? [m] : []
  })
  if (trigger.length !== 1) return
  const [, idx, label] = trigger[0]
  const result = { index: Number(idx), value: cssMode(label) }
  const menus = lines.filter((l) => /^\d+ menu \(/.test(l))
  if (!menus.length) return result
  const menu = section.indexOf(menus[0])
  if (menus.length !== 1 || menu <= opacity || !menus[0].includes(') ' + label + ' ID: '))
    return result
  const choices = []
  for (const l of section.slice(menu + 1)) {
    if (/^\d+ (?:group|separator) \(/.test(l)) continue
    const option = l.match(
      /^(\d+) radio button \([^)]*\) \(selectable, settable, string\) ([A-Za-z ]+) ID: \S+$/,
    )
    if (!option) break
    choices.push({ index: Number(option[1]), value: cssMode(option[2]) })
  }
  if (
    choices.length === modes.length &&
    choices.every((c, i) => c.value === blendModes[i]) &&
    new Set([...choices.map((c) => c.index), result.index]).size === choices.length + 1
  )
    result.choices = choices
  return result
}
export function parsePaint(raw) {
  const value = raw.trim().toLowerCase()
  if (value === 'transparent') return { fill: '000000', fillOpacity: '0' }
  if (/^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/.test(value)) {
    const hex = (
      value.length <= 5 ? [...value.slice(1)].map((c) => c + c).join('') : value.slice(1)
    ).toUpperCase()
    return {
      fill: hex.slice(0, 6),
      ...(hex.length === 8 && {
        fillOpacity: String(Math.round((parseInt(hex.slice(6), 16) * 100) / 255)),
      }),
    }
  }
  const body = value.match(/^rgba?\(([^()]*)\)$/)?.[1]
  if (!body) return
  let rgb, alpha
  if (body.includes(',')) {
    const parts = body.split(',').map((v) => v.trim())
    if (parts.length === 4) alpha = parts.pop()
    rgb = parts
  } else {
    const parts = body.split('/')
    if (parts.length > 2) return
    rgb = parts[0].trim().split(/\s+/)
    alpha = parts[1]?.trim()
  }
  if (rgb.length !== 3 || rgb.some((v) => !/^\d{1,3}$/.test(v) || Number(v) > 255)) return
  const fill = rgb
    .map((v) => Number(v).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
  if (alpha == null) return { fill }
  if (!/^(?:\d+\.?\d*|\.\d+)%?$/.test(alpha)) return
  const amount = parseFloat(alpha) * (alpha.endsWith('%') ? 1 : 100)
  if (amount > 100 || !Number.isFinite(amount)) return
  return { fill, fillOpacity: String(Math.round(amount)) }
}
export function paintCss(fill, opacity) {
  if (opacity == null || !/^[a-f0-9]{6}$/i.test(fill)) return '#' + fill
  if (!/^\d{1,3}(?:\.\d+)?%?$/.test(opacity) || parseFloat(opacity) > 100) return
  const value = parseFloat(opacity)
  if (value === 100) return '#' + fill
  return (
    'rgba(' +
    fill
      .match(/../g)
      .map((s) => parseInt(s, 16))
      .join(', ') +
    ', ' +
    Number((value / 100).toFixed(6)) +
    ')'
  )
}
// CSS opaque colors reset any existing alpha on this fill. Missing alpha
// fields in older observations never grant a new control.
export function completePaint(fields, opacity, key = 'value') {
  if (
    opacity == null ||
    parseFloat(opacity) === 100 ||
    !fields?.some((f) => f.property === 'fill') ||
    fields.some((f) => f.property === 'fillOpacity')
  )
    return fields
  return [...fields, { property: 'fillOpacity', [key]: '100' }]
}

// Live and imported observations share the inspector's color precision.
export function paintFilters(filters) {
  return filters?.map((f) => {
    const color = f.styleValue && parsePaint(f.styleValue)
    return color?.fillOpacity != null
      ? { ...f, styleValue: paintCss(color.fill, color.fillOpacity) }
      : f
  })
}
