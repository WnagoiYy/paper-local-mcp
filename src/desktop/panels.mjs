import { z } from 'zod'
import { familyNames, localFontInfo } from '../design/local-fonts.mjs'
import { glob } from '../design/node-search.mjs'
import {
  createColors,
  updateColors,
  registerTokenSteps,
  formatTokens,
  tokenHex,
} from './token-steps.mjs'

const idx = (row) => Number(row.match(/^\d+/)[0])
const textOf = (row) => row?.match(/^\d+ text (?:\([^)]*\) )?(.*)$/)?.[1]
const valueOf = (row) => row?.match(/ Value: (.*?)(?: ID: \S+)?$/)?.[1] ?? ''
const exactlyOne = (rows) => (rows.length === 1 ? rows[0] : undefined)
const kinds = [
  'Color',
  'Opacity',
  'Radius',
  'Spacing',
  'Container',
  'Breakpoint',
  'Font family',
  'Font weight',
  'Font size',
  'Line height',
  'Letter spacing',
]

export function panels(lines) {
  lines = lines.filter((l) => !/^\d+ image /.test(l))
  const start = lines.findIndex((l) => / pane .* Theme(?: Theme)? ID:/.test(l))
  const end = lines.findIndex((l, i) => i > start && /button .*What.s new ID:| document /.test(l))
  const theme = start < 0 ? [] : lines.slice(start, end < 0 ? undefined : end)
  const panel = { tabs: {}, theme: start >= 0, tokens: [], createOptions: [], fontStyles: [] }
  for (const name of ['Design', 'Theme', 'Components']) {
    const tab = exactlyOne(
      lines.filter((l) => l.includes(' tab item ') && l.includes(' ' + name + ' ID:')),
    )
    if (tab) panel.tabs[name] = idx(tab)
  }
  for (const [i, l] of theme.entries()) {
    const row = l.match(/^\d+ group .* ID: theme-token-([\w:-]+)$/)
    const name = textOf(theme[i + 1])
    if (row && name) panel.tokens.push({ rowKey: row[1], index: idx(theme[i + 1]), name })
    const kind = kinds.find((k) => l.includes(' menu item ') && l.includes(' ' + k + ' ID:'))
    if (kind) panel.createOptions.push({ kind, index: idx(l) })
    const count = textOf(l)?.match(/^(No|\d+) tokens?$/)
    if (count) {
      panel.tokenCount = count[1] === 'No' ? 0 : Number(count[1])
      if (
        /^\d+ button .* ID:/.test(theme[i + 1]) &&
        /^\d+ button .* ID:/.test(theme[i + 2]) &&
        /^\d+ group /.test(theme[i + 3])
      )
        panel.createButton = idx(theme[i + 2])
    }
    if (l.includes(' button ') && l.includes(' Create token ID:')) panel.createButton = idx(l)
  }
  // Any native menu sets components.menuOpen. Only this exact Theme menu
  // may be used by the Color creation step.
  const menu = exactlyOne(lines.filter((l) => /^\d+ menu \(/.test(l)))
  if (menu && theme.includes(menu)) {
    const entries = theme.slice(theme.indexOf(menu) + 1).filter((l) => /^\d+ menu item \(/.test(l))
    const titles = entries.map((l) => l.match(/^\d+ menu item \([^)]*\) (.+?) ID: \S+$/)?.[1])
    if (
      titles.includes('Color') &&
      titles.includes('Opacity') &&
      titles.includes('Radius') &&
      new Set(titles).size === titles.length &&
      titles.every((name) => kinds.includes(name)) &&
      entries.length === panel.createOptions.length
    )
      panel.creationMenu = menu.match(/ ID: (\S+)$/)?.[1]
  }
  const dialog = theme.findIndex((l) => l.includes(' window '))
  if (dialog >= 0) panel.tokenDialog = true
  if (
    dialog >= 0 &&
    textOf(theme[dialog + 1]) === 'Color' &&
    theme.filter((l) => l.includes(' window ')).length === 1
  ) {
    const rows = theme.slice(dialog + 2)
    const name = exactlyOne(
      rows.filter((l) => l.includes(' text field ') && l.includes('(settable, string) Name ')),
    )
    const color = exactlyOne(
      rows.filter(
        (l) => l.includes(' combo box ') && l.includes('(settable, string) Value Value: '),
      ),
    )
    if (name && color && /^[a-f\d]{6}$/i.test(valueOf(color))) {
      const opacity = exactlyOne(
        rows.filter(
          (l) =>
            l.includes(' combo box ') && l.includes('(settable, string) Color opacity Value: '),
        ),
      )
      panel.colorEditor = {
        name: { index: idx(name), value: valueOf(name) },
        color: { index: idx(color), value: valueOf(color) },
        ...(opacity && { opacity: valueOf(opacity), opacityIndex: idx(opacity) }),
      }
    }
  }
  const searches = lines.filter((l) =>
    /^\d+ combo box .*\(settable, string\) Search font(?:s| styles) Description: Search font(?:s| styles)(?: Value: .*)? ID: \S+$/.test(
      l,
    ),
  )
  if (searches.length) {
    const search = exactlyOne(searches)
    if (!search) return panel
    const kind = search.includes(' Search fonts Description:') ? 'family' : 'style'
    const start = lines.indexOf(search) + 1
    const options = []
    if (/^\d+ list /.test(lines[start])) {
      for (const line of lines.slice(start + 1)) {
        if (/^\d+ group /.test(line)) continue
        const m = line.match(/^\d+ list item .*?\(selectable\)(?: (.+?))? ID: (\S+)$/)
        if (!m) break
        const position = m[2].match(/-(\d+)$/)
        options.push({
          index: idx(line),
          name: m[1],
          position: position ? Number(position[1]) + 1 : undefined,
        })
      }
    }
    panel.fontPicker = { kind, query: valueOf(search), searchIndex: idx(search), options }
    if (kind === 'style')
      panel.fontStyles = options.filter((o) => o.name).map(({ index, name }) => ({ index, name }))
  } else {
    const family = exactlyOne(
      lines.filter((l) => l.includes(' button ') && l.includes(' Font family ID:')),
    )
    if (family) panel.familyButton = idx(family)
    const button = exactlyOne(
      lines.filter((l) => l.includes(' button ') && l.includes(' Font style ID:')),
    )
    if (button) panel.fontButton = idx(button)
  }
  // Older accessibility trees omit the list wrapper. Preserve the legacy
  // style reader, but never use these unscoped entries for a batch change.
  if (
    !panel.fontStyles.length &&
    lines.some((l) => l.includes(' Search font styles Description:'))
  ) {
    for (const line of lines) {
      const m = line.match(/^\d+ list item .*?\(selectable\) (.+?) ID: /)
      if (m) panel.fontStyles.push({ index: idx(line), name: m[1] })
    }
  }
  return panel
}

export function tokenView(state, a) {
  const b = state.panels,
    e = b?.colorEditor
  if (!state.file || (a.fileId && state.file !== a.fileId))
    throw Error('Check the active token fileId')
  if (!b?.theme) throw Error('Open the Theme tab first')
  const cssName = (name) => (name.startsWith('--') ? name : '--' + name)
  const rows = b.tokens.filter((t) => !a.namePattern || glob(a.namePattern, cssName(t.name)))
  const tokens = [],
    unresolved = []
  for (const row of rows) {
    const name = cssName(row.name)
    if (
      !e ||
      row.name !== e.name.value ||
      b.tokens.filter((t) => cssName(t.name) === name).length !== 1
    ) {
      unresolved.push({
        ...row,
        reason: 'Open one uniquely named token to read its type and value',
      })
      continue
    }
    if (a.types && !a.types.includes('color')) continue
    if (
      !/^\d{1,3}(?:\.\d+)?%$/.test(e.opacity) ||
      parseFloat(e.opacity) > 100 ||
      !/^--[A-Za-z_][A-Za-z0-9_-]*$/.test(name)
    ) {
      unresolved.push({ ...row, reason: 'Unsupported variable name or missing opacity' })
      continue
    }
    const value = tokenHex(e.color.value, e.opacity)
    tokens.push({ name, type: 'color', value, rowKey: row.rowKey, source: 'visible-editor' })
  }
  const result = {
    ...state,
    fileId: state.file,
    tokens,
    unresolved,
    complete: false,
    scope:
      'Only the current Color dialog is readable. Values may be staged. No other token values have been inferred.',
  }
  return { ...result, ...formatTokens(tokens, a.format) }
}

export function registerPanels({ tool, guard, plain, act, read, sky }) {
  const batch = registerTokenSteps({ tool, guard, act, sky, read, tokenView })
  const click = (a, resolve) =>
    act(a, (window, p) => {
      const element_index = resolve(p.panels, p)
      if (!Number.isInteger(element_index))
        throw Error('Expected panel control unavailable. Inspect the current panel.')
      return sky.click({ window, element_index })
    })
  tool(
    'select_panel',
    'Switch the sidebar to one of its visible tabs.',
    { ...guard, tab: z.enum(['Design', 'Theme', 'Components']) },
    (a) => click(a, (b) => b.tabs[a.tab]),
  )
  tool(
    'get_tokens',
    'With fileId and no open editor, prepare a read of matching visible Color tokens from Design or Theme. Follow continue_tokens. In Theme use inspectAll=false to read only the current dialog and unresolved names. Match full CSS names with *.',
    {
      fileId: plain.optional(),
      inspectAll: z.boolean().optional(),
      format: z.enum(['json', 'css', 'tailwind']).default('json'),
      namePattern: z.string().max(300).optional(),
      types: z
        .array(
          z.enum([
            'color',
            'opacity',
            'radius',
            'spacing',
            'container',
            'breakpoint',
            'fontFamily',
            'fontWeight',
            'fontSize',
            'lineHeight',
            'letterSpacing',
          ]),
        )
        .optional(),
    },
    async (a) => {
      const p = await read()
      if (
        a.inspectAll ||
        (a.fileId &&
          (!p.panels?.theme ||
            (a.inspectAll !== false &&
              !p.panels.tokenDialog &&
              !p.panels.createOptions.length &&
              (!a.types || a.types.includes('color')))))
      )
        return batch.prepare('inspect', a, p)
      return tokenView(p, a)
    },
  )
  tool(
    'open_token',
    'Inspect one visible Theme token by row key and exact name.',
    { ...guard, rowKey: plain, name: plain },
    (a) =>
      click(a, (b) => {
        if (b.colorEditor || b.createOptions.length) return
        return exactlyOne(b.tokens.filter((t) => t.rowKey === a.rowKey && t.name === a.name))?.index
      }),
  )
  tool(
    'open_token_menu',
    'Show native token types in Theme. Check the menu before creating.',
    guard,
    (a) => click(a, (b) => !b.createOptions.length && b.createButton),
  )
  const createLegacy = z.object({ ...guard, kind: z.literal('Color') }).strict()
  const createBatch = z.object({ fileId: plain, tokens: createColors }).strict()
  tool(
    'create_tokens',
    'Use fileId and tokens with CSS names and hex, rgb(), rgba() or transparent for Color. Alpha rounds to whole percent. Review continue_tokens. The legacy kind + revision action creates immediately.',
    { ...createLegacy.partial().shape, ...createBatch.partial().shape },
    (a) => {
      if (a.fileId !== undefined || a.tokens !== undefined)
        return batch.begin('create', createBatch.parse(a))
      return click(
        createLegacy.parse(a),
        (b) => exactlyOne(b.createOptions.filter((v) => v.kind === a.kind))?.index,
      )
    },
  )
  const updateLegacy = z
    .object({
      ...guard,
      expectedName: z.string(),
      expectedHex: z.string().regex(/^[a-f\d]{6}$/i),
      field: z.enum(['name', 'color']),
      value: plain,
    })
    .strict()
  const updateBatch = z.object({ fileId: plain, tokens: updateColors }).strict()
  tool(
    'set_tokens',
    'Pass fileId and tokens to update colors by CSS name. Use hex, rgb(), rgba() or transparent. Specify alpha for translucent tokens, FF for opaque. Review continue_tokens for each field and reopen check. No deletion or aliases. Legacy mode stages one field.',
    { ...updateLegacy.partial().shape, ...updateBatch.partial().shape },
    (a) => {
      if (a.fileId !== undefined || a.tokens !== undefined)
        return batch.begin('update', updateBatch.parse(a))
      return act(updateLegacy.parse(a), (window, p) => {
        const e = p.panels.colorEditor
        if (!e || e.name.value !== a.expectedName || e.color.value !== a.expectedHex)
          throw Error('Color token changed or editor unavailable')
        const value =
          a.field === 'color'
            ? z
                .string()
                .regex(/^#?[a-f\d]{6}$/i)
                .parse(a.value)
                .replace('#', '')
            : z
                .string()
                .max(100)
                .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/)
                .parse(a.value)
        return sky.set_value({ window, element_index: e[a.field].index, value })
      })
    },
  )
  tool(
    'commit_token_field',
    'Tab out of a staged field in the color dialog. Reopen after closing to confirm.',
    guard,
    (a) =>
      act(a, (window, p) => {
        if (!p.panels.colorEditor) throw Error('Open a color token first')
        return sky.press_key({ window, key: 'Tab' })
      }),
  )
  tool(
    'open_font_styles',
    'Open the available style list for the currently selected text.',
    guard,
    (a) => click(a, (b, p) => p.fields.fontSize && !p.fields.name && b.fontButton),
  )
  tool(
    'get_font_family_info',
    'Pass fileId and familyNames to check local Windows OpenType metadata, style groups, weight and variable ranges. Does not check remote fonts or file usage. Without arguments, inspect the open Font style menu.',
    { fileId: plain.optional(), familyNames: familyNames.optional() },
    async (a) => {
      if ((a.fileId == null) !== (a.familyNames == null))
        throw Error('Supply both fileId and familyNames, or neither for the visible menu')
      const state = await read()
      if (a.familyNames) {
        if (!state.page || state.file !== a.fileId)
          throw Error('Open the requested Paper file before looking up families')
        return {
          fileId: state.file,
          source: 'Local OpenType metadata',
          ...(await localFontInfo(a.familyNames)),
          fileUsage: 'unknown',
          remoteFonts: 'not queried',
          revision: state.revision,
          page: state.page,
          file: state.file,
        }
      }
      if (!state.panels.fontStyles.length)
        throw Error('Select text and open the Font style list first')
      return state
    },
  )
  tool(
    'choose_font_style',
    'Apply one displayed style to the current selection.',
    { ...guard, name: plain, index: z.number().int() },
    (a) =>
      click(
        a,
        (b) =>
          exactlyOne(b.fontStyles.filter((f) => f.index === a.index && f.name === a.name))?.index,
      ),
  )
}
