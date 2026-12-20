import { z } from 'zod'
import { registerResets } from './instance-resets.mjs'
const actions = {
  createComponent: 'Create component Ctrl + Alt + K',
  front: 'Bring to front ]',
  back: 'Send to back [',
  forward: 'Move forward Ctrl + ]',
  backward: 'Move backward Ctrl + [',
}

export function componentPanel(lines) {
  const clean = lines.filter((l) => !/^\d+ image /.test(l))
  const result = { menuOpen: clean.some((l) => /^\d+ menu \(/.test(l)), commands: {} }
  const marker = clean.findIndex((l) => /^\d+ pane .* Components ID:/.test(l))
  if (marker >= 0) {
    const count = clean[marker + 1]?.match(/ (No|\d+) components?$/)
    if (count) result.count = count[1] === 'No' ? 0 : Number(count[1])
    result.visible = []
    for (const line of clean.slice(marker + 1)) {
      if (/button .*What.s new ID:| document | pane | tab item /.test(line)) break
      if (/^\d+ (?:text field|search box|combo box) /.test(line)) result.filtered = true
      const row = line.match(/^(\d+) list item .*?\(selectable\) (.+) ID: \S+$/)
      if (row) result.visible.push({ name: row[2], index: Number(row[1]) })
    }
  }
  const found = clean.filter((l) => /^\d+ button .* Detach instance ID:/.test(l))
  if (found.length === 1) {
    const menu = clean.findIndex((l) => /^\d+ menu \([^)]*\) Reset ID:/.test(l))
    let end = menu >= 0 ? menu : clean.indexOf(found[0])
    if (menu >= 0) while (end > 0 && /^\d+ group \([^)]*\)$/.test(clean[end - 1])) end--
    const reset = clean[end - 1]?.match(/^(\d+) button .* Reset ID:/)
    const name = clean[end - (reset ? 2 : 1)]?.match(/^\d+ text (?:\([^)]*\) )?(.+)$/)?.[1]
    if (name && (!result.menuOpen || (reset && menu >= 0 && menu < clean.indexOf(found[0])))) {
      result.instance = { name, reset: reset ? Number(reset[1]) : null }
      const command =
        menu >= 0 && clean[menu + 1]?.match(/^(\d+) menu item \([^)]*\) Reset instance ID:/)
      if (command) result.commands.resetInstance = Number(command[1])
    }
  }
  if (result.menuOpen)
    for (const [key, label] of Object.entries(actions)) {
      const entries = clean.filter(
        (l) =>
          /^\d+ menu item \([^)]*\) /.test(l) &&
          l.split(' ID:')[0].replace(/^\d+ menu item \([^)]*\) /, '') === label,
      )
      if (entries.length === 1) result.commands[key] = parseInt(entries[0])
    }
  return result
}

export function registerComponents(contextTools) {
  const { tool, guard, plain, act, sky, read } = contextTools
  const target = { ...guard, index: z.number().int(), name: plain }
  let context
  tool(
    'open_layer_menu',
    'Open the native menu on an exact visible layer. Check the inspector and available commands before proceeding.',
    target,
    async (a) => {
      context = undefined
      const result = await act(a, (window, p) => {
        if (
          p.components.menuOpen ||
          p.fields.name ||
          p.fields.pageName ||
          p.node?.textInEditor != null ||
          !p.layers.some((l) => l.index === a.index && l.name === a.name)
        )
          throw Error('Check the visible layer and exit editing first')
        return sky.click({ window, element_index: a.index, mouse_button: 'right' })
      })
      if (result.after.components.menuOpen)
        context = { revision: result.after.revision, index: a.index, name: a.name }
      return { ...result, menuTarget: context }
    },
  )
  const choose = (a, key) =>
    act(a, (window, p) => {
      const element_index = p.components.commands[key]
      if (
        !element_index ||
        !p.components.menuOpen ||
        context?.revision !== a.revision ||
        context.index !== a.index ||
        context.name !== a.name
      )
        throw Error('Open the layer menu again and confirm the command')
      context = undefined
      return sky.click({ window, element_index })
    })
  tool(
    'create_component_from_layer',
    'Convert the reviewed frame into a native component and instance. This changes the layer. No JSX module or prop definitions are written.',
    target,
    (a) => choose(a, 'createComponent'),
  )
  tool(
    'reorder_layer',
    'Change stacking order on the reviewed layer using its native menu. Check the resulting layer list.',
    { ...target, direction: z.enum(['front', 'back', 'forward', 'backward']) },
    (a) => choose(a, a.direction),
  )
  tool(
    'list_components',
    'Read visible component names on the Components tab and local project links for confirmed library IDs.',
    {},
    async () => {
      const state = await read()
      if (!state.components.visible) throw Error('Open Components first')
      if (contextTools.componentLinks) {
        state.components.visible = state.components.visible.map((row) =>
          row.componentId ? { ...row, ...contextTools.componentLinks.get(state.file, row) } : row,
        )
      }
      return state
    },
  )
  const instanceGuard = {
    ...guard,
    name: plain,
    expectedX: plain,
    expectedY: plain,
    resetIndex: z.number().int(),
  }
  const checked = (a, p) => {
    const selected = p.components.instance
    if (
      !selected?.reset ||
      p.fields.name ||
      p.fields.pageName ||
      p.node?.textInEditor != null ||
      selected.name !== a.name ||
      selected.reset !== a.resetIndex ||
      p.props.x !== a.expectedX ||
      p.props.y !== a.expectedY
    )
      throw Error('Instance selection or override control changed')
  }
  tool(
    'open_reset_menu',
    'Inspect available reset operations on the selected instance without committing a reset.',
    instanceGuard,
    (a) =>
      act(a, (window, p) => {
        checked(a, p)
        if (p.components.menuOpen) throw Error('Close the existing menu first')
        return sky.click({ window, element_index: a.resetIndex })
      }),
  )
  registerResets(
    contextTools,
    z
      .object({
        ...instanceGuard,
        commandIndex: z.number().int(),
        discardAllOverrides: z.literal(true),
      })
      .strict(),
    async (a) => {
      const result = await act(a, (window, p) => {
        checked(a, p)
        if (p.components.commands.resetInstance !== a.commandIndex)
          throw Error('Inspect the reset menu first')
        return sky.click({ window, element_index: a.commandIndex })
      })
      const after = result.after
      return {
        ...result,
        resetControlCleared:
          after.file === a.file &&
          after.page === a.page &&
          after.components.instance?.name === a.name &&
          after.components.instance.reset === null,
      }
    },
  )
  return (oldRevision, newRevision) => {
    if (context?.revision !== oldRevision) throw Error('Layer menu target expired')
    context = { ...context, revision: newRevision }
  }
}
