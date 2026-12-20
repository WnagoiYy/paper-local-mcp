import { z } from 'zod'

const check = (ok, msg) => {
  if (!ok) throw Error(msg)
}
const key = (s) => s.normalize('NFC').trim().toLowerCase()
const weights = {
  thin: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  normal: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
}
const cssWeight = (v) =>
  v === 'bold' ? 700 : v === 'normal' ? 400 : /^[1-9]00$/.test(String(v)) ? Number(v) : undefined
export function faceStyle(name) {
  const compact = key(name).replace(/[ -]/g, '')
  const italic = compact.endsWith('italic')
  const weight = italic ? compact.slice(0, -6) || 'regular' : compact
  if (!Object.hasOwn(weights, weight)) return
  return { fontWeight: weights[weight], fontStyle: italic ? 'italic' : 'normal' }
}
const family = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._()-]*$/u)
export function splitFonts(styles, isText) {
  const { fontFamily, fontWeight, fontStyle, ...rest } = styles
  const font = {}
  if (fontFamily !== undefined) font.fontFamily = family.parse(fontFamily)
  if (fontWeight !== undefined) {
    const weight = cssWeight(fontWeight)
    check(weight, 'Use normal, bold, or 100–900 in increments of 100')
    font.fontWeight = weight
  }
  if (fontStyle !== undefined) font.fontStyle = z.enum(['normal', 'italic']).parse(fontStyle)
  const count = Object.keys(font).length
  check(!count || isText, 'Only a confirmed text layer supports font changes')
  return { rest, font, count }
}
// Paper selects a single named face for both weight and slant. Apply
// defaults only after combining all requests concerning the same row.
export function completeFace(font) {
  if (font?.fontWeight || font?.fontStyle) {
    font.fontWeight ??= 400
    font.fontStyle ??= 'normal'
  }
}

export const fontReview = z
  .object({ family: family.optional(), style: z.string().min(1).max(100).optional() })
  .strict()
export const fontRow = z.object({ position: z.number().int().min(1).max(6), name: family }).strict()
export function checkFontReview(step, a, p) {
  if (!step.reviewFont) {
    check(!a.observedFont, 'Unexpected font review')
    return
  }
  const f = step.reviewFont,
    r = a.observedFont
  check(p.screenshot && r, 'Read the font values in the latest inspector screenshot')
  if (f.fontFamily)
    check(
      r.family && key(r.family) === key(f.fontFamily),
      'Font family differs after reselecting the row',
    )
  if (f.styleName)
    check(
      r.style && key(r.style) === key(f.styleName),
      'Font style differs after reselecting the row',
    )
}

export const pickerOps = [
  'open_font_family',
  'search_font_family',
  'choose_font_family',
  'open_font_styles',
  'search_font_style',
  'choose_font_style',
]
const picker = (p, t, kind) => {
  const menu = p.panels?.fontPicker
  check(
    menu?.kind === kind &&
      p.addressHint === t.nodeId.split('.')[1] &&
      !p.fields.name &&
      !p.fields.pageName &&
      !p.node?.editorParts,
    'Unexpected font picker or target address',
  )
  return menu
}
const matches = (menu, name) => menu.options.filter((r) => r.name && key(r.name) === key(name))
const visualRows = (menu) =>
  menu.options.length > 0 &&
  menu.options.length <= 6 &&
  menu.options.some((r) => !r.name) &&
  menu.options.every((r, i) => r.position === i + 1)
function familyChoice(menu, name) {
  check(menu.query === name, 'Font family search changed')
  const exact = matches(menu, name)
  if (
    exact.length === 1 &&
    exact[0].position >= 1 &&
    exact[0].position <= 6 &&
    menu.options[exact[0].position - 1] === exact[0]
  )
    return { index: exact[0].index }
  check(
    !exact.length && visualRows(menu),
    'No unique matching font family in Paper. Close the picker and inspect the available names.',
  )
  return { reviewRows: true }
}
function styleChoice(menu, font, query = '', forClick = false) {
  check(menu.query === query, 'Font style search changed')
  const candidates = menu.options.filter((row) => {
    const style = row.name && faceStyle(row.name)
    return style && style.fontWeight === font.fontWeight && style.fontStyle === font.fontStyle
  })
  check(candidates.length === 1, 'No unique matching weight and style. Inspect the current family.')
  if (forClick) {
    const row = candidates[0]
    check(
      menu.options.length <= 6 &&
        row.position >= 1 &&
        row.position <= 6 &&
        menu.options[row.position - 1] === row,
      'Font style row changed or is outside the visible list',
    )
  }
  return candidates[0]
}
export function* applyFont(t, checkTarget) {
  const { font, nodeId } = t
  const instruction = (op, props = {}) => ({ op, nodeId, ...props })
  if (font.fontFamily) {
    const name = font.fontFamily
    const opened = yield instruction('open_font_family', { name })
    check(picker(opened.after, t, 'family').query === '', 'Close the previous family search first')
    const found = yield instruction('search_font_family', { name })
    const choice = familyChoice(picker(found.after, t, 'family'), name)
    check(!choice.reviewRows || found.after.screenshot, 'Review the matching family in Paper')
    const result = yield instruction('choose_font_family', { name, ...choice })
    checkTarget(result.after, t)
  }
  let styleName
  if (font.fontWeight) {
    const opened = yield instruction('open_font_styles', {
      fontWeight: font.fontWeight,
      fontStyle: font.fontStyle,
    })
    let menu = picker(opened.after, t, 'style')
    let { name, index } = styleChoice(menu, font)
    // The accessibility tree also includes off-screen rows. A click on one
    // of them can instead land on the canvas. Filter long lists first.
    let query = ''
    if (menu.options.length > 6) {
      query = name
      const found = yield instruction('search_font_style', { name })
      menu = picker(found.after, t, 'style')
      const filtered = styleChoice(menu, font, query)
      check(filtered.name === name, 'Unexpected filtered font style')
      index = filtered.index
    }
    styleChoice(menu, font, query, true)
    const result = yield instruction('choose_font_style', { name, index, query })
    checkTarget(result.after, t)
    styleName = name
  }
  return { fontFamily: font.fontFamily, styleName }
}
export function sendFontInput({ step, t, a, sky, window, p, checkTarget }) {
  const click = (index) => {
    check(Number.isInteger(index), 'Missing font control')
    return sky.click({ window, element_index: index })
  }
  if (step.op === 'open_font_family' || step.op === 'open_font_styles') {
    checkTarget(p, t)
    return click(step.op === 'open_font_family' ? p.panels.familyButton : p.panels.fontButton)
  }
  if (step.op === 'search_font_style') {
    const menu = picker(p, t, 'style')
    check(styleChoice(menu, t.font).name === step.name, 'Unexpected font style search')
    return sky.set_value({ window, element_index: menu.searchIndex, value: step.name })
  }
  if (step.op === 'choose_font_style') {
    const menu = picker(p, t, 'style')
    check(menu.options.length <= 6, 'Filter the font style list before choosing')
    const row = styleChoice(menu, t.font, step.query, true)
    check(step.index === row.index && row.name === step.name, 'Style option changed')
    return click(row.index)
  }
  const menu = picker(p, t, 'family')
  if (step.op === 'search_font_family') {
    check(menu.query === '' && Number.isInteger(menu.searchIndex), 'Unexpected search field')
    return sky.set_value({ window, element_index: menu.searchIndex, value: step.name })
  }
  check(step.op === 'choose_font_family', 'Unknown typography action')
  const choice = familyChoice(menu, step.name)
  if (choice.reviewRows) {
    const row = a.familyRow
    check(
      p.screenshot && step.reviewRows && row && key(row.name) === key(step.name),
      'Read the exact family name and one-based row from the screenshot',
    )
    const option = menu.options[row.position - 1]
    check(option && !option.name, 'Choose a visible unnamed row only')
    return click(option.index)
  }
  check(!a.familyRow && choice.index === step.index, 'Font option changed')
  return click(choice.index)
}
