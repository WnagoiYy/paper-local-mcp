import { createHash } from 'node:crypto'
import { parse } from '@babel/parser'
import { compileShader } from './shader-insert.mjs'
import { z } from 'zod'

const componentIdSchema = z.string().regex(/^local-[0-9a-f]{32}$/)
const validName = /^[A-Z][A-Za-z0-9_]{0,79}$/
// A local import addresses the unique visible library name in a file. It
// cannot distinguish deleting a definition and creating one with that name.
export function bindLibrary(file, panel) {
  const rows = panel.visible
  if (!file || panel.menuOpen || !rows || panel.count !== rows.length || panel.filtered)
    return panel
  const counts = new Map()
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1)
  const visible = rows.map((row) => {
    if (counts.get(row.name) !== 1) return row
    const componentId =
      'local-' +
      createHash('sha256')
        .update(JSON.stringify([file, row.name]))
        .digest('hex')
        .slice(0, 32)
    const alias = validName.test(row.name) ? row.name : 'Component'
    return {
      ...row,
      componentId,
      jsx: `import ${alias} from 'paper:components/${componentId}';\n<${alias} />`,
    }
  })
  return { ...panel, visible }
}

export function compileInstance(source) {
  if (typeof source !== 'string' || source.length > 16384)
    throw Error('Provide a short instance import')
  const p = parse(source, { sourceType: 'module', plugins: ['jsx'] }).program
  const [imp, stmt] = p.body
  const spec = imp?.specifiers?.[0],
    tag = stmt?.expression?.openingElement
  if (
    p.directives.length ||
    p.body.length !== 2 ||
    imp.type !== 'ImportDeclaration' ||
    imp.specifiers.length !== 1 ||
    imp.attributes?.length ||
    spec?.type !== 'ImportDefaultSpecifier' ||
    !validName.test(spec.local.name) ||
    !imp.source.value.startsWith('paper:components/') ||
    stmt.type !== 'ExpressionStatement' ||
    stmt.expression.type !== 'JSXElement' ||
    !tag.selfClosing ||
    tag.attributes.length ||
    tag.name.type !== 'JSXIdentifier' ||
    tag.name.name !== spec.local.name
  )
    throw Error(
      'Use a single local component import and its self-closing JSX tag without props, slots or children',
    )
  const componentId = componentIdSchema.parse(imp.source.value.slice('paper:components/'.length))
  return {
    kind: 'instance',
    componentId,
    alias: spec.local.name,
    count: 1,
    placement: 'Paper default',
  }
}
export function insertPlan(source, format, reuse, compile) {
  if (format !== 'jsx' || !/^\s*import\b/.test(source)) return compile()
  if (reuse !== undefined) throw Error('Cannot wrap text with a library instance')
  if (source.includes('@paper-design/shaders-react')) return compileShader(source)
  return compileInstance(source)
}
function matchRow(p, id) {
  const hits = p.components.visible?.filter((row) => row.componentId === id)
  if (
    hits?.length !== 1 ||
    p.components.menuOpen ||
    p.node?.textInEditor != null ||
    p.fields.name ||
    p.fields.pageName
  )
    throw Error('Check Components for the same unfiltered, uniquely named entry in this file')
  return hits[0]
}
export function instanceJSX(p) {
  const instance = p.components.instance
  const row = p.components.visible?.find((r) => r.name === instance?.name && r.componentId)
  if (!row || instance.reset !== null || !p.node)
    throw Error('Select an unmodified instance and open its full Components list')
  matchRow(p, row.componentId)
  return {
    jsx: row.jsx,
    componentId: row.componentId,
    partial: true,
    scope: 'Default instance only. Original props, placement and slots are unknown.',
  }
}
export function registerInstance({ tool, guard, plain, act, sky }) {
  tool(
    'place_instance',
    'Click a reviewed library entry to add one native instance at the default placement. This changes the design. Prefer write_jsx in Design for before/after checks.',
    { ...guard, componentId: componentIdSchema, name: plain, index: z.number().int() },
    (a) =>
      act(a, (window, p) => {
        const row = matchRow(p, a.componentId)
        if (row.index !== a.index || row.name !== a.name) throw Error('Library entry changed')
        return sky.click({ window, element_index: row.index })
      }),
  )
}
export function* buildInstance(plan, start) {
  if (
    !start?.addPage ||
    start.fields.name ||
    start.fields.pageName ||
    start.node?.textInEditor != null ||
    start.components.menuOpen
  )
    throw Error('Open Design with Pages visible and finish editing before placing an instance')
  const library = yield {
    op: 'select_panel',
    args: { tab: 'Components' },
    label: 'Inspect the library before inserting.',
  }
  const { name, index, componentId } = matchRow(library, plan.componentId)
  const placed = yield {
    op: 'place_instance',
    args: { name, index, componentId },
    label: 'Insert one ' + name + ' at Paper’s default placement.',
  }
  const selected = (p) =>
    p.components.instance?.name === name && p.components.instance.reset === null && !!p.node
  if (!selected(placed))
    throw Error('Could not confirm the inserted instance. Inspect the canvas before trying again.')
  const end = yield {
    op: 'select_panel',
    args: { tab: 'Design' },
    label: 'Return to Design and check the new layer.',
  }
  const count = (p) => p.layers.filter((l) => l.name === name).length
  let i = 0
  for (const row of end.layers) {
    const old = start.layers[i]
    if (old && row.name === old.name && row.type === old.type) i++
  }
  if (
    !end.addPage ||
    !selected(end) ||
    count(end) !== count(start) + 1 ||
    i !== start.layers.length ||
    JSON.stringify(end.props) !== JSON.stringify(placed.props)
  )
    throw Error(
      'Layer list or selection did not confirm a single new named instance. Inspect the canvas. Do not repeat automatically.',
    )
  return {
    componentId,
    name,
    verified: true,
    scope: 'One additional visible instance and matching inspector. No props or slots set.',
  }
}
