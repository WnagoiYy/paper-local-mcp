import { parse } from '@babel/parser'
import { expected, planShader, shaderField } from '../design/shader.mjs'
import { paperAddress } from './file-snapshot.mjs'

const title = 'Static Mesh Gradient'
const pkg = '@paper-design/shaders-react'
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function shaderGallery(tree, lines) {
  const marker = lines.findIndex(
    (l, i) => /^\d+ text \([^)]*\) Shaders$/.test(l) && /^\d+ window \([^)]*\)/.test(lines[i - 1]),
  )
  if (marker < 0 || lines.some((l) => l.endsWith(' ID: root'))) return
  const { route } = paperAddress(tree)
  const gallery = lines.slice(marker + 1).flatMap((l) => {
    const m = l.match(/^(\d+) data item \([^)]*\) \(selectable\) (.+)$/)
    return m ? [{ name: m[2], index: +m[1] }] : []
  })
  if (!gallery.length || !route.page) return
  return {
    ...route,
    shaderGallery: gallery,
    props: {},
    fields: {},
    controls: {},
    node: null,
    layers: [],
    pages: [],
    text: [],
    panels: { tabs: {} },
    components: { menuOpen: false, commands: {} },
    exportSettings: {},
  }
}

function staticValue(v) {
  if (v?.type === 'NumericLiteral' || v?.type === 'StringLiteral') return v.value
  if (v?.type === 'UnaryExpression' && v.operator === '-' && v.argument.type === 'NumericLiteral')
    return -v.argument.value
  if (v?.type === 'ArrayExpression' && v.elements.every((e) => e?.type === 'StringLiteral'))
    return v.elements.map((e) => e.value)
  throw Error('Use numeric shader props and a static hex color array')
}
export function compileShader(source) {
  if (typeof source !== 'string' || source.length > 16384)
    throw Error('Use one short shader import')
  const p = parse(source, { sourceType: 'module', plugins: ['jsx'] }).program
  const [imp, stmt] = p.body,
    s = imp?.specifiers?.[0],
    tag = stmt?.expression?.openingElement
  if (
    p.directives.length ||
    p.body.length !== 2 ||
    imp.type !== 'ImportDeclaration' ||
    imp.source.value !== pkg ||
    imp.attributes?.length ||
    imp.specifiers.length !== 1 ||
    s?.type !== 'ImportSpecifier' ||
    s.imported.name !== 'StaticMeshGradient' ||
    stmt.type !== 'ExpressionStatement' ||
    stmt.expression.type !== 'JSXElement' ||
    !tag.selfClosing ||
    tag.name.type !== 'JSXIdentifier' ||
    tag.name.name !== s.local.name
  )
    throw Error('Use a named StaticMeshGradient import, followed by one matching self-closing tag')
  const props = {},
    size = {},
    keys = new Set()
  for (const attr of tag.attributes) {
    const key = attr.name?.name
    if (
      attr.type !== 'JSXAttribute' ||
      typeof key !== 'string' ||
      !/^[a-z][A-Za-z]*$/.test(key) ||
      keys.has(key) ||
      attr.value?.type !== 'JSXExpressionContainer'
    )
      throw Error('Expected distinct literal shader properties')
    keys.add(key)
    const v = staticValue(attr.value.expression)
    if (key === 'width' || key === 'height') {
      if (!Number.isInteger(v) || v < 1 || v > 8192)
        throw Error('Use integer shader sizes between 1 and 8192')
      size[key] = v
    } else props[key] = v
  }
  // The current native default creates four opaque stops. Validate the whole
  // import before opening the picker, then recheck against the actual inspector.
  planShader(
    {
      type: 'StaticMeshGradient',
      editing: [],
      fields: { colors: Array(4).fill({ opacity: 100 }) },
      props: { colors: Array(4).fill('#000000') },
    },
    props,
  )
  return { kind: 'shader', name: title, props, size, count: 1, placement: 'Paper default' }
}
function unselected(p) {
  if (
    !p?.controls.shaders ||
    !p.addPage ||
    p.node ||
    p.fields.name ||
    p.fields.pageName ||
    p.components.menuOpen ||
    p.comments
  )
    throw Error('Open Design and clear the selection on empty canvas first')
}
const rows = (p) => p.layers.map((r) => [r.name, r.type])
export function* buildShader(plan, start) {
  unselected(start)
  const modal = yield {
    op: 'open_shader_gallery',
    args: {},
    label: 'Inspect Shaders before placing a layer.',
  }
  const hits = modal.shaderGallery?.filter((r) => r.name === title)
  if (hits?.length !== 1) throw Error('Expected one Static Mesh Gradient in the gallery')
  let p = yield {
    op: 'place_shader',
    args: hits[0],
    label: 'Insert one native Static Mesh Gradient at the default position.',
  }
  const before = rows(start),
    placed = rows(p)
  const old = before.filter(([n]) => n === title).length
  const added = placed.filter(([n]) => n === title).length
  if (
    !p.node?.shader ||
    placed.length !== before.length + 1 ||
    added !== old + 1 ||
    !placed.some(
      ([n], i) =>
        n === title &&
        same(
          placed.filter((_, j) => i !== j),
          before,
        ),
    )
  )
    throw Error('Could not verify a single added shader and preservation of all other visible rows')
  const check = (state) => {
    if (
      !state.node?.shader ||
      state.fields.name ||
      state.fields.pageName ||
      state.components.menuOpen ||
      !same(rows(state), placed)
    )
      throw Error('Shader selection or layer list changed')
  }
  check(p)
  const changes = planShader(p.node.shader, plan.props)
  const sizes = Object.entries(plan.size)
  for (const [property, v] of sizes) {
    const value = String(v),
      prev = p.fields[property]?.value
    if (prev === value) continue
    if (!prev) throw Error('Shader size field unavailable')
    const props = p.node.shader.props
    p = yield {
      op: 'update_styles',
      args: { property, expected: prev, value },
      label: 'Stage shader ' + property,
    }
    check(p)
    if (p.fields[property]?.value !== value || !same(p.node.shader.props, props))
      throw Error('Check the staged dimensions')
    p = yield { op: 'commit_field', args: {}, label: 'Commit shader ' + property }
    check(p)
    if (p.fields[property]?.value !== value || !same(p.node.shader.props, props))
      throw Error('Dimension change not confirmed')
  }
  for (const op of changes) {
    const prev = p.node.shader.props
    const target = expected(prev, op)
    const layout = p.props
    p = yield {
      op: 'stage_shader_value',
      args: { change: op },
      label: 'Stage ' + op.name + ' on the new layer.',
    }
    check(p)
    const s = p.node.shader
    const unchanged = expected(s.props, { ...op, to: op.from })
    if (
      !same(layout, p.props) ||
      !same(prev, unchanged) ||
      shaderField(s, op).display.toUpperCase() !== op.input ||
      s.editing.some((n) => n !== op.name)
    )
      throw Error('Unexpected staged shader value')
    p = yield {
      op: 'commit_field',
      args: {},
      label: 'Commit ' + op.name + ' after checking its new value.',
    }
    check(p)
    if (
      !same(layout, p.props) ||
      !same(target, p.node.shader.props) ||
      p.node.shader.editing.length
    )
      throw Error('Shader change not confirmed')
  }
  if (
    sizes.some(([key, v]) => p.props[key] !== String(v)) ||
    planShader(p.node.shader, plan.props).length
  )
    throw Error('Check final shader dimensions and values')
  return {
    verified: true,
    shader: p.node.shader.props,
    scope: 'Visible shader fields on one new layer, at Paper default placement',
  }
}

// Only the reviewed insertion iterator can dispatch these internal steps.
export function shaderSteps(handlers, act, sky) {
  handlers.set('open_shader_gallery', (a) =>
    act(a, (window, p) => {
      unselected(p)
      return sky.click({ window, element_index: p.controls.shaders })
    }),
  )
  handlers.set('place_shader', (a) =>
    act(a, (window, p) => {
      const hits = p.shaderGallery?.filter((r) => r.name === title)
      if (hits?.length !== 1 || hits[0].index !== a.index || a.name !== title)
        throw Error('Check the shader gallery again')
      return sky.click({ window, element_index: a.index })
    }),
  )
  handlers.set('stage_shader_value', (a) =>
    act(a, (window, p) => {
      const s = p.node?.shader
      if (!s || s.editing.length || p.fields.name || p.fields.pageName || p.components.menuOpen)
        throw Error('Inspect the new shader')
      return sky.set_value({
        window,
        element_index: shaderField(s, a.change).index,
        value: a.change.input,
      })
    }),
  )
}
