import { parse } from '@babel/parser'
const escape = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
const aliases = {
  className: 'class',
  layerName: 'layer-name',
  strokeWidth: 'stroke-width',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  fillRule: 'fill-rule',
}
function value(n) {
  if (['StringLiteral', 'NumericLiteral', 'BooleanLiteral'].includes(n.type)) return n.value
  if (n.type === 'NullLiteral') return null
  if (n.type === 'UnaryExpression' && n.operator === '-' && n.argument.type === 'NumericLiteral')
    return -n.argument.value
  if (n.type === 'TemplateLiteral' && !n.expressions.length) return n.quasis[0].value.cooked
  if (n.type === 'ObjectExpression')
    return Object.fromEntries(
      n.properties.map((p) => {
        if (p.type !== 'ObjectProperty' || p.computed || p.shorthand)
          throw Error('Only literal keys and values are supported')
        const key = p.key.name ?? p.key.value
        const v = value(p.value)
        if (!['string', 'number'].includes(typeof v)) throw Error('Use string or numeric styles')
        return [key, v]
      }),
    )
  throw Error('Static JSX only. Calls, imports, variables and executable expressions are disabled.')
}
// A single inspector change can be staged safely without replacing a Paper layer.
export function inspectorPatch(jsx, textLayer) {
  if (jsx.length > 4096) throw Error('Use one style per inspector action')
  const program = parse(jsx, { plugins: ['jsx'], sourceType: 'module' }).program
  const node = program.body[0]?.expression
  const attr = node?.openingElement?.attributes?.[0]
  if (
    program.directives.length ||
    program.body.length !== 1 ||
    node?.type !== 'JSXElement' ||
    !node.openingElement.selfClosing ||
    !['div', 'span'].includes(node.openingElement.name.name) ||
    node.openingElement.attributes.length !== 1 ||
    attr?.name?.name !== 'style' ||
    attr.value?.expression?.type !== 'ObjectExpression' ||
    attr.value.expression.properties.length !== 1
  )
    throw Error('Desktop JSX accepts a single self-closing div or span with one literal style')
  const [[key, v]] = Object.entries(value(attr.value.expression))
  if (key === (textLayer ? 'color' : 'backgroundColor'))
    return { property: 'fill', value: String(v) }
  if (key === 'opacity' && typeof v === 'number' && v >= 0 && v <= 1)
    return { property: 'opacity', value: String(Math.round(v * 100)) }
  if (
    ![
      'height',
      'width',
      'top',
      'left',
      ...(textLayer ? ['fontSize', 'lineHeight'] : ['gap', 'borderRadius']),
    ].includes(key) ||
    !/^-?\d+(?:\.\d+)?(?:px)?$/.test(String(v))
  )
    throw Error('Unsupported inspector style')
  if (key === 'lineHeight' && !String(v).endsWith('px'))
    throw Error('Use explicit px for line height')
  return { property: { top: 'y', left: 'x' }[key] ?? key, value: String(v).replace(/px$/, '') }
}
export function jsxToHtml(source, css) {
  if (source.length > 500000) throw Error('JSX too long')
  const body = parse(source, { plugins: ['jsx'], sourceType: 'module' }).program
  if (
    body.body.length !== 1 ||
    body.directives.length ||
    body.body[0].type !== 'ExpressionStatement'
  )
    throw Error('Provide one JSX element or fragment')
  function emit(n, depth = 0) {
    if (depth > 60) throw Error('JSX nesting too deep')
    if (n.type === 'JSXText')
      return escape(
        n.value
          .replace(/[ \t]*\r?\n\s*/g, ' ')
          .replace(/^ | $/g, (m) => (n.value.includes('\n') ? '' : m)),
      )
    if (n.type === 'JSXExpressionContainer') {
      if (n.expression.type === 'JSXEmptyExpression') return ''
      const v = value(n.expression)
      if (v == null || typeof v === 'boolean') return ''
      if (typeof v === 'object') throw Error('Object child unsupported')
      return escape(v)
    }
    if (!['JSXElement', 'JSXFragment'].includes(n.type)) throw Error('Expected a JSX element')
    const children = n.children.map((c) => emit(c, depth + 1)).join('')
    if (n.type === 'JSXFragment') return children
    const tag = n.openingElement.name.name
    if (typeof tag !== 'string' || !/^[a-z][a-z0-9]*$/.test(tag))
      throw Error('Use native JSX elements. Components require live mode.')
    const seen = new Set()
    const attrs = n.openingElement.attributes
      .map((a) => {
        if (a.type !== 'JSXAttribute' || a.name.type !== 'JSXIdentifier' || !a.value)
          throw Error('Use explicit JSX attributes')
        const raw = a.name.name,
          key = Object.hasOwn(aliases, raw) ? aliases[raw] : raw
        if (seen.has(key) || !/^[-a-zA-Z0-9]+$/.test(key))
          throw Error('Invalid or duplicate attribute')
        seen.add(key)
        if (key === 'key' || key === 'data-paper-id') return ''
        let v = value(a.value.type === 'JSXExpressionContainer' ? a.value.expression : a.value)
        if (key === 'style' && v && typeof v === 'object') v = css(v)
        if (!['string', 'number'].includes(typeof v)) throw Error('Invalid JSX attribute')
        return ' ' + key + '="' + escape(v) + '"'
      })
      .join('')
    if (['br', 'hr'].includes(tag) && children) throw Error('Void element with children')
    return '<' + tag + attrs + '>' + (['br', 'hr'].includes(tag) ? '' : children + '</' + tag + '>')
  }
  return emit(body.body[0].expression)
}
export function paperExport(source) {
  if (source.length > 500000) throw Error('Paper selection exceeds 500k characters')
  const link = source.match(
    /^\/\*\*[\s\S]{0,140}?from Paper\s+\* (https:\/\/app\.paper\.design\/file\/[\w-]+\/[\w-]+\/[\w-]+)\s/,
  )
  if (!link)
    throw Error('Select a single Paper layer and use Alt+R first. Clipboard data not imported.')
  const body = parse(source, { plugins: ['jsx'], sourceType: 'module' }).program.body
  const fn = body[0]?.declaration,
    stmt = fn?.body?.body?.[0]
  if (
    body.length !== 1 ||
    body[0].type !== 'ExportDefaultDeclaration' ||
    fn.type !== 'FunctionDeclaration' ||
    fn.body.body.length !== 1 ||
    stmt.type !== 'ReturnStatement' ||
    stmt.argument?.type !== 'JSXElement'
  )
    throw Error('Unsupported Paper export. Only static React CSS selections are accepted.')
  return {
    source: link[1],
    jsx: source.slice(stmt.argument.start, stmt.argument.end).replaceAll('\r\n', '\n'),
  }
}
const json = (v) => JSON.stringify(v).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
export function toJsx(n) {
  if (typeof n === 'string') return '{' + json(n) + '}'
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => {
      if (k === 'style') {
        const styles = Object.fromEntries(
          v
            .split(';')
            .filter((x) => x.trim())
            .map((p) => {
              const i = p.indexOf(':')
              if (i < 1) throw Error('Invalid inline style')
              return [
                p
                  .slice(0, i)
                  .trim()
                  .replace(/-([a-z])/g, (_, c) => c.toUpperCase()),
                p.slice(i + 1).trim(),
              ]
            }),
        )
        return ' style={' + json(styles) + '}'
      }
      const attr =
        k === 'layer-name' ? k : (Object.keys(aliases).find((x) => aliases[x] === k) ?? k)
      return ' ' + attr + '={' + json(v) + '}'
    })
    .join('')
  return (
    '<' +
    n.tag +
    attrs +
    (n.children.length ? '>' + n.children.map(toJsx).join('') + '</' + n.tag + '>' : ' />')
  )
}
