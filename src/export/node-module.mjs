import { parse } from '@babel/parser'
import { observedJSX } from './observed-markup.mjs'
import { shaderJSX } from '../design/shader.mjs'

function safeName(label, used) {
  const parts = label.match(/[A-Za-z0-9]+/g) ?? []
  let name =
    parts
      .map((p) => p[0].toUpperCase() + p.slice(1))
      .join('')
      .slice(0, 70) || 'PaperLayer'
  if (!/^[A-Z]/.test(name)) name = 'Layer' + name
  let suffix = 1,
    candidate = name
  while (used.has(candidate)) candidate = name + ++suffix
  used.add(candidate)
  return candidate
}
const fn = (name, jsx, isRoot = false) =>
  (isRoot ? 'export default ' : '') +
  'function ' +
  name +
  '() {\n  return (\n    ' +
  jsx +
  '\n  )\n}\n'
const coordinate = (n, axis) => /^-?\d+(?:\.\d+)?$/.test(n.props[axis] ?? '')
const hasOffset = (n) => coordinate(n, 'x') && coordinate(n, 'y')

// Only explicit component observations can become helpers. An override marker
// says that changes exist, but does not identify the individual changed props.
export function exportNodeModule(root, styles = 'inline', { resolveLink, componentName } = {}) {
  const used = new Set(['React', 'StaticMeshGradient'])
  let exportName = safeName(root.row.name, used)
  let exportKind = 'default'
  const helpers = new Map(),
    missingAssets = [],
    unknownLayouts = [],
    freeLayouts = []
  const metadata = new WeakMap()
  const sourceLinks = [],
    imports = new Map()
  let shaderImport
  function prepare(n, parent) {
    const style = { ...n.style }
    const absolute = parent && parent.style.gap == null && parent.children.every(hasOffset)
    if (resolveLink && n.instance && n.libraryEntry?.componentId) {
      const info = resolveLink(n, () => exportNodeModule(n))
      if (info) {
        const record = { ...info, nodeId: n.id, reused: false }
        sourceLinks.push(record)
        if (
          componentName &&
          n === root &&
          info.renderVerified &&
          info.link.exportName !== 'default'
        ) {
          exportName = info.link.exportName
          used.add(exportName)
          exportKind = 'named'
        }
        if (info.from && absolute) record.reason = 'requires-parent-positioning'
        else if (info.from) {
          const key = JSON.stringify([info.from, info.link.exportName])
          if (!imports.has(key)) {
            const name = safeName(n.instance + 'Source', used)
            const binding =
              info.link.exportName === 'default'
                ? name
                : '{ ' + info.link.exportName + ' as ' + name + ' }'
            imports.set(key, {
              name,
              code: 'import ' + binding + ' from ' + JSON.stringify(info.from),
            })
          }
          record.reused = true
          return { ...n, style, children: [], imported: imports.get(key).name, changed: false }
        }
      }
    }
    const children = n.children.map((c) => prepare(c, n))
    if (n.imageFill) missingAssets.push({ layer: n.row.name, kind: 'imageFill' })
    if (n.children.length && n.style.gap == null && !n.style.display) {
      if (n.children.every(hasOffset)) {
        style.position = 'relative'
        freeLayouts.push(n.row.name)
      } else unknownLayouts.push(n.row.name)
    }
    if (absolute) {
      style.position = 'absolute'
      style.left = n.props.x + 'px'
      style.top = n.props.y + 'px'
    }
    return { ...n, style, children, changed: !!n.hasOverrides || children.some((c) => c.changed) }
  }
  const tree = prepare(root)
  const result = observedJSX(tree, {
    react: true,
    styles,
    renderElement(n, jsx) {
      if (n.imported) {
        metadata.set(n, [])
        return '<' + n.imported + ' />'
      }
      if (n.shader) {
        if (n.shader.type !== 'StaticMeshGradient') throw Error('Unsupported shader')
        const printed = shaderJSX({ node: { shader: n.shader }, props: n.props }).jsx
        shaderImport = printed.split('\n')[0]
        jsx = printed.slice(shaderImport.length + 1)
        const position = Object.fromEntries(
          Object.entries(n.style).filter(([k]) =>
            ['position', 'left', 'top', 'opacity', 'mixBlendMode'].includes(k),
          ),
        )
        if (Object.keys(position).length)
          jsx = '<div style={' + JSON.stringify(position) + '}>' + jsx + '</div>'
      }
      const nested = n.children.flatMap((c) => metadata.get(c))
      if (n.instance && n !== tree && !n.changed) {
        const key = JSON.stringify([n.instance, jsx])
        if (!helpers.has(key)) {
          const name = safeName(n.instance, used)
          helpers.set(key, { name, component: n.instance, code: fn(name, jsx), uses: 0 })
        }
        const h = helpers.get(key)
        h.uses++
        metadata.set(n, [])
        return '<' + h.name + ' />'
      }
      if (n.instance && n.changed)
        nested.unshift({
          component: n.instance,
          layer: n.row.name,
          hasOverrides: !!n.hasOverrides,
          nestedOverrides: n.children.some((c) => c.changed),
          overrides: null,
        })
      metadata.set(n, nested)
      return jsx
    },
  })
  if (result.missingText.length)
    throw Error('Read the complete body of each text layer before exporting')
  const code = [
    ...Array.from(imports.values(), (i) => i.code),
    shaderImport,
    ...Array.from(helpers.values(), (h) => h.code),
    exportKind === 'named'
      ? 'export ' + fn(exportName, result.jsx)
      : fn(exportName, result.jsx, true),
  ]
    .filter(Boolean)
    .join('\n')
  if (code.length > 1024 * 1024) throw Error('Export a smaller node')
  parse(code, { sourceType: 'module', plugins: ['jsx'] })
  return {
    ...result,
    code,
    exportName,
    exportKind,
    styles,
    helpers: Array.from(helpers.values(), ({ name, component, uses }) => ({
      name,
      component,
      uses,
    })),
    renderedInstances: metadata.get(tree),
    sourceLinks: sourceLinks.length ? sourceLinks : null,
    originalSource: false,
    propsRecovered: false,
    missingAssets,
    unknownLayouts,
    freeLayouts,
    coverage:
      'Partial React reconstruction from confirmed rows only. Fit sizes use CSS. Non-flex offsets are relative to their parent when known. Omitted assets, hidden descendants, typography details, component source links and individual overrides cannot be recovered from the inspector.',
  }
}
