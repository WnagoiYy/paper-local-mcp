import { parse } from '@babel/parser'
import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

const digest = (s) => createHash('sha256').update(s).digest('hex')
const pixelLength =
  /^(?:(?:max|min)?(?:Width|Height)|width|height|gap|fontSize|borderRadius|letterSpacing|top|right|bottom|left|(?:padding|margin)(?:Top|Right|Bottom|Left)?)$/
const file = z
  .string()
  .max(300)
  .refine(
    (s) =>
      /^[A-Za-z0-9_@-][A-Za-z0-9_@./-]*\.[jt]sx?$/.test(s) &&
      s
        .split('/')
        .every(
          (part) =>
            part &&
            !part.startsWith('.') &&
            !part.endsWith('.') &&
            !/^(node_modules|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
        ),
  )
const specifier = z
  .string()
  .max(250)
  .regex(/^(@[\w-]*\/)?[a-zA-Z0-9_-][\w.-]*(\/[\w-][\w.-]*)*$/)
export const componentLink = z
  .object({
    filePath: file.optional(),
    exportName: z
      .string()
      .max(100)
      .regex(/^(?:default|[A-Z][A-Za-z0-9_]*)$/),
    importSource: specifier.optional(),
    repoUrl: z
      .string()
      .max(300)
      .regex(/^git@[\w.-]+:[\w./-]+\.git$/)
      .optional(),
    commit: z
      .string()
      .regex(/^[a-f0-9]{7,64}$/)
      .optional(),
    version: z
      .string()
      .max(80)
      .regex(/^\d+\.\d+\.\d+([+-][\w.-]+)?$/)
      .optional(),
  })
  .strict()
const entry = z
  .object({ filePath: file, usagePath: file, importSource: specifier.optional() })
  .strict()
const stored = z
  .object({
    format: z.literal('paper-local-link-v1'),
    key: z.string(),
    name: z.string(),
    value: z
      .object({ link: componentLink, proof: z.string(), view: z.string(), usagePath: file })
      .strict()
      .nullable(),
  })
  .strict()

function relativeImport(from, to) {
  const p = path.posix.relative(path.posix.dirname(from), to)
  if (!p || from.toLowerCase() === to.toLowerCase())
    throw Error('Cannot import a component from itself')
  return p.startsWith('../') ? p : './' + p
}
function parseModule(source) {
  return parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'] }).program.body
}
function returned(fn) {
  if (
    fn?.type !== 'FunctionDeclaration' ||
    fn.async ||
    fn.generator ||
    fn.params.length ||
    fn.body.body.length !== 1 ||
    fn.body.body[0].type !== 'ReturnStatement'
  )
    throw Error('Expected a simple component with no inputs')
  return fn.body.body[0].argument
}
// Compare static element trees. Do not evaluate application modules or expressions.
function renderKey(source, exportName) {
  const body = parseModule(source)
  const stmt = body[0],
    fn = stmt?.declaration
  if (
    body.length !== 1 ||
    stmt.type !==
      (exportName === 'default' ? 'ExportDefaultDeclaration' : 'ExportNamedDeclaration') ||
    (exportName !== 'default' && fn?.id?.name !== exportName)
  )
    throw Error('Expected the requested function export in a single-component module')
  function element(n) {
    const tag = n?.openingElement?.name?.name
    if (n?.type !== 'JSXElement' || !['div', 'span'].includes(tag))
      throw Error('Only static div and span trees can be linked')
    const attrs = n.openingElement.attributes
    const style = attrs[0]?.value?.expression
    if (attrs.length !== 1 || attrs[0].name?.name !== 'style' || style?.type !== 'ObjectExpression')
      throw Error('Expected only inline static styles')
    const props = new Map()
    for (const p of style.properties) {
      const k = p.key?.name ?? p.key?.value
      if (
        p.type !== 'ObjectProperty' ||
        p.computed ||
        !k ||
        props.has(k) ||
        !['StringLiteral', 'NumericLiteral'].includes(p.value.type)
      )
        throw Error('Unsupported or duplicate style')
      const value = p.value.value
      props.set(k, typeof value === 'number' && pixelLength.test(k) ? value + 'px' : value)
    }
    const children = []
    for (const c of n.children) {
      if (c.type === 'JSXText' && /[\r\n]/.test(c.value) && !c.value.trim()) continue
      if (c.type === 'JSXText') children.push(c.value)
      else if (c.type === 'JSXExpressionContainer' && c.expression.type === 'StringLiteral')
        children.push(c.expression.value)
      else children.push(element(c))
    }
    return [tag, [...props].sort(([a], [b]) => (a < b ? -1 : 1)), children]
  }
  return digest(JSON.stringify(element(returned(fn))))
}

function verifyUsage(source, link, usagePath) {
  const body = parseModule(source)
  const spec = link.importSource ?? relativeImport(usagePath, link.filePath)
  const imports = body
    .filter(
      (s) =>
        s.type === 'ImportDeclaration' &&
        s.importKind !== 'type' &&
        (s.source.value === spec ||
          (!link.importSource && s.source.value === spec.replace(/\.[jt]sx?$/, ''))),
    )
    .flatMap((s) => s.specifiers)
    .filter((s) =>
      link.exportName === 'default'
        ? s.type === 'ImportDefaultSpecifier'
        : s.type === 'ImportSpecifier' &&
          s.importKind !== 'type' &&
          s.imported.name === link.exportName,
    )
  if (imports.length !== 1) throw Error('Cannot verify an unambiguous import in the example')
  const name = imports[0].local.name
  const uses = (n) =>
    n?.type === 'JSXElement' &&
    ((n.openingElement.name.name === name &&
      /^[A-Z]/.test(name) &&
      !n.openingElement.attributes.length &&
      !n.children.length) ||
      n.children.some(uses))
  if (
    !body.some((s) => {
      try {
        return uses(returned(s.declaration ?? s))
      } catch {
        return false
      }
    })
  )
    throw Error('Expected a direct JSX use with no inputs in the example')
}

function stat(p) {
  const s = lstatSync(p, { throwIfNoEntry: false })
  if (s?.isSymbolicLink()) throw Error('Symlinks are not accepted in component paths')
  return s
}
function readFile(root, rel) {
  let p = root
  for (const segment of rel.split('/')) {
    p = path.join(p, segment)
    if (!stat(p)) throw Error('Missing component project file')
  }
  const s = stat(p)
  if (!s.isFile() || s.size > 262144 || s.nlink !== 1)
    throw Error('Expected a regular project file up to 256 KiB')
  return readFileSync(p, 'utf8')
}
function storage(root, persist) {
  const memory = new Map(),
    dir = path.join(root, '.paper-local-links')
  function read(key) {
    if (!persist) return memory.get(key)
    if (!stat(dir) || !stat(path.join(dir, key + '.json'))) return
    const record = stored.parse(JSON.parse(readFile(root, '.paper-local-links/' + key + '.json')))
    if (record.key !== key) throw Error('Unexpected link file')
    return record
  }
  function save(record) {
    if (!persist) {
      memory.set(record.key, record)
      return
    }
    if (!stat(dir)) mkdirSync(dir, { mode: 0o700 })
    if (!stat(dir).isDirectory()) throw Error('Expected a component links directory')
    read(record.key)
    const temp = path.join(dir, randomUUID() + '.tmp')
    writeFileSync(temp, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 })
    try {
      renameSync(temp, path.join(dir, record.key + '.json'))
    } catch (e) {
      unlinkSync(temp)
      throw e
    }
  }
  return { read, save }
}

export function projectLinks(config) {
  if (!config) return
  if (!path.isAbsolute(config.root)) throw Error('Set an absolute component project root')
  const root = realpathSync(config.root)
  const allowed = z.array(entry).max(128).parse(config.components)
  const persistent = config.persist === true
  const store = storage(root, persistent)
  const key = (fileId, id) => digest(JSON.stringify([fileId, id]))
  function check(link) {
    const matches = allowed.filter(
      (x) => x.filePath === link.filePath && x.importSource === link.importSource,
    )
    if (matches.length !== 1)
      throw Error('Configure one implementation and example for this link in componentProject')
    const { usagePath } = matches[0]
    const source = readFile(root, link.filePath),
      usage = readFile(root, usagePath)
    const view = renderKey(source, link.exportName)
    verifyUsage(usage, link, usagePath)
    return {
      link,
      usagePath,
      view,
      proof: digest(JSON.stringify([source, usage, link, usagePath])),
    }
  }
  function set(fileId, row, link, observed) {
    const id = key(fileId, row.componentId)
    let value = null
    if (link !== null) {
      if (
        observed.renderedInstances.length ||
        observed.unknownLayouts.length ||
        observed.missingAssets.length
      )
        throw Error('Cannot link incomplete or overridden observations')
      value = check(componentLink.parse(link))
      if (value.view !== renderKey(observed.code, 'default'))
        throw Error('Observed instance differs from the project component')
    }
    const current = store.read(id)
    if (value || current?.value)
      store.save({ format: 'paper-local-link-v1', key: id, name: row.name, value })
    return {
      fileId,
      componentId: row.componentId,
      link,
      usagePath: value?.usagePath,
      persistent,
      paperUpdated: false,
      linkScope: 'local',
    }
  }
  function inspect(fileId, row) {
    const rec = store.read(key(fileId, row.componentId))
    if (!rec?.value || row.name !== rec.name) return
    const { link, usagePath, proof, view } = rec.value
    let sourceVerified = false
    try {
      const next = check(link)
      sourceVerified = next.proof === proof && next.view === view && next.usagePath === usagePath
    } catch {}
    return { view, info: { link, usagePath, sourceVerified, persistent, linkScope: 'local' } }
  }
  const get = (fileId, row) => inspect(fileId, row)?.info
  function forExport(
    fileId,
    { outputFilePath = 'PaperExport.jsx', reuseLinkedComponents = false } = {},
  ) {
    file.parse(outputFilePath)
    const cache = new Map()
    return (n, standalone) => {
      const id = n.libraryEntry.componentId
      if (!cache.has(id)) cache.set(id, inspect(fileId, n.libraryEntry))
      const info = cache.get(id)?.info
      if (!info) return
      const res = { ...info, componentId: id, component: n.instance }
      if (!info.sourceVerified) return { ...res, reason: 'source-or-example-changed' }
      if (n.hasOverrides !== false || n.instance !== n.libraryEntry.name)
        return { ...res, reason: 'unconfirmed-or-overridden' }
      try {
        const observed = standalone()
        if (
          observed.renderedInstances.length ||
          observed.missingAssets.length ||
          observed.unknownLayouts.length
        )
          return { ...res, reason: 'incomplete-or-overridden' }
        const view = renderKey(observed.code, 'default')
        if (view !== cache.get(id).view) return { ...res, reason: 'render-mismatch' }
      } catch {
        return { ...res, reason: 'unverified-render' }
      }
      if (!reuseLinkedComponents) return { ...res, renderVerified: true }
      const from = relativeImport(outputFilePath, info.link.filePath)
      return { ...res, renderVerified: true, from: info.link.importSource ?? from }
    }
  }
  return { get, set, forExport }
}
