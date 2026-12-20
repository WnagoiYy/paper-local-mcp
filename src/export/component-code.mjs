import { parse } from '@babel/parser'
import { buildTree, compileInsert } from '../desktop/insert.mjs'
import { observedJSX } from './observed-markup.mjs'
import { isDeepStrictEqual } from 'node:util'
import { nodeId, nodeReferences } from '../design/node-id.mjs'
import { recheckRemoval } from '../desktop/delete-nodes.mjs'

const validName = (name) => typeof name === 'string' && /^[A-Z][A-Za-z0-9_]{0,79}$/.test(name)
const ast = (source) => parse(source, { sourceType: 'module', plugins: ['jsx'] }).program
export function compileComponent(source, validate, windowsUnicode = false) {
  if (!source || source.length > 16384) throw Error('Provide one short static JSX function')
  const program = ast(source)
  const [exp, alias] = program.body
  const separateDefault =
    program.body.length === 2 &&
    alias.type === 'ExportDefaultDeclaration' &&
    alias.declaration.type === 'Identifier'
  const declaration = separateDefault ? exp : exp?.declaration
  const variable =
    declaration?.type === 'VariableDeclaration' &&
    declaration.kind === 'const' &&
    declaration.declarations.length === 1
      ? declaration.declarations[0]
      : undefined
  const fn = variable ? variable.init : declaration
  const name = variable ? variable.id.name : fn?.id?.name
  const statement = fn?.body?.body?.[0]
  const returned =
    fn?.body?.type === 'JSXElement'
      ? fn.body
      : fn?.body?.type === 'BlockStatement' &&
          !fn.body.directives.length &&
          fn.body.body.length === 1 &&
          statement?.type === 'ReturnStatement'
        ? statement.argument
        : null
  if (
    program.directives.length ||
    (separateDefault
      ? alias.declaration.name !== name
      : program.body.length !== 1 ||
        !['ExportDefaultDeclaration', 'ExportNamedDeclaration'].includes(exp?.type)) ||
    (variable ? fn?.type !== 'ArrowFunctionExpression' : fn?.type !== 'FunctionDeclaration') ||
    !validName(name) ||
    fn.async ||
    fn.generator ||
    fn.params.length ||
    returned?.type !== 'JSXElement'
  )
    throw Error('Use one exported PascalCase function with no props and a single static JSX return')
  const jsx = source.slice(returned.start, returned.end)
  const plan = compileInsert(jsx, 'jsx', validate, undefined, windowsUnicode)
  if (plan.tree.kind !== 'flex') throw Error('A component requires a flex root')
  if (plan.tree.name && plan.tree.name !== name)
    throw Error('Root layer-name must match the exported function name')
  plan.tree.name = name
  return { ...plan, name, mode: 'create', keepInstance: true }
}

const structure = (p) => p.layers.map((r) => [r.name, r.type])
function* libraryRoundTrip(start, name, baseline, removed = false) {
  const tab = (tab, label) => ({ op: 'select_panel', args: { tab }, label })
  const atRest = (p) =>
    p.file === start.file &&
    p.page === start.page &&
    !p.comments &&
    !p.pageMenu &&
    !p.components.menuOpen &&
    !p.fields.name &&
    !p.fields.pageName &&
    !p.resourceTitle?.editing &&
    !p.node?.editorParts &&
    !p.panels.theme
  const panel = yield tab(
    'Components',
    removed
      ? 'Check that the component remains in the library after instance removal.'
      : baseline
        ? 'Check the new definition in Components.'
        : 'Check the complete library for a name collision before placement.',
  )
  if (!atRest(panel) || !panel.panels.tabs.Design)
    throw Error('Inspect the Components panel and return to Design')
  const { visible, count, filtered } = panel.components
  const end = yield tab('Design', 'Return to Design without placing another instance.')
  if (
    !atRest(end) ||
    end.components.visible ||
    !end.controls.text ||
    !isDeepStrictEqual(structure(start), structure(end)) ||
    !isDeepStrictEqual(start.text, end.text)
  )
    throw Error('Design or canvas changed during the component library check')
  if (!visible || filtered || count !== visible.length)
    throw Error('The full unfiltered component list is required')
  const names = visible.map((r) => r.name).sort()
  if (!baseline) {
    if (names.includes(name))
      throw Error('A component already uses this name. No frame was created.')
    return names
  }
  const row = visible.find((r) => r.name === name)
  if (
    !isDeepStrictEqual(names, [...baseline, name].sort()) ||
    !row?.componentId ||
    !row.jsx ||
    (!removed &&
      (end.components.instance?.name !== name ||
        end.components.instance.reset !== null ||
        !isDeepStrictEqual(start.props, end.props))) ||
    (removed && (end.components.instance?.name === name || end.layers.some((r) => r.name === name)))
  )
    throw Error(
      'Could not verify exactly one new library entry and the default instance. Do not repeat creation.',
    )
  return {
    end,
    componentId: row.componentId,
    instanceJsx: row.jsx,
    libraryVerified: true,
    restoredDesign: true,
  }
}

function checkTemporary(start, p, created, name) {
  const position = p.layers.findIndex((r) => r.name === name)
  const size = p.layers.length - start.layers.length
  const remaining = structure(p)
  const branch = remaining.splice(position, size)
  if (
    position < 0 ||
    p.file !== start.file ||
    p.page !== start.page ||
    p.layers.filter((r) => r.name === name).length !== 1 ||
    p.components.instance?.name !== name ||
    p.components.instance.reset !== null ||
    !p.addressHint ||
    p.addressHint === start.addressHint ||
    !p.pages?.length ||
    !p.addPage ||
    p.comments ||
    p.pageMenu ||
    p.components.menuOpen ||
    p.components.visible ||
    p.fields.name ||
    p.fields.pageName ||
    p.node?.kind !== 'unknown' ||
    p.node.editorParts ||
    !isDeepStrictEqual(remaining, structure(start)) ||
    (size !== 1 && size !== created.insertedCount) ||
    !isDeepStrictEqual(
      branch.map((r) => r[0]),
      created.resultRows.slice(0, size).map((r) => r.name),
    )
  )
    throw Error(
      'Cannot isolate the new, unmodified component instance. Keep it and inspect Design.',
    )
  return position
}

function* cleanInstance(start, current, created, library, baseline, proofs) {
  const name = created.root.name
  const position = checkTemporary(start, current, created, name)
  const id = nodeId(current, position, current.addressHint)
  proofs.expectRow(current, position, id)
  const opened = yield {
    op: 'begin_rename',
    args: {},
    label: 'Check the selected temporary instance without renaming it.',
  }
  const candidate = proofs.observe('begin_rename', { revision: current.revision }, current, opened)
  if (candidate?.next !== 'cancel_field')
    throw Error('Wrong instance name editor. No deletion attempted.')
  const closed = yield {
    op: 'cancel_field',
    args: {},
    label: 'Close the name editor and verify the instance address.',
  }
  const proof = proofs.observe('cancel_field', { revision: opened.revision }, opened, closed)
  if (
    !proof?.matched ||
    proof.reference.nodeId !== id ||
    checkTemporary(start, closed, created, name) !== position ||
    !isDeepStrictEqual(current.text, closed.text)
  )
    throw Error('Instance changed during confirmation. Nothing deleted.')
  const after = yield {
    op: 'remove_created_instance',
    args: {},
    requiresConfirmation: true,
    nodeId: id,
    name,
    componentId: library.componentId,
    instanceJsx: library.instanceJsx,
    observedDescendants: closed.layers
      .slice(position + 1, position + closed.layers.length - start.layers.length)
      .map((r) => r.name),
    descendantCountComplete: false,
    consequence:
      'Remove the newly created canvas instance and all its descendants, including collapsed content. The component definition will be checked again. Cancel to keep the instance.',
    label: 'Confirm removal of only this newly created instance and its descendants.',
  }
  if (
    !isDeepStrictEqual(structure(start), structure(after)) ||
    !isDeepStrictEqual(start.text, after.text) ||
    after.file !== start.file ||
    after.page !== start.page ||
    after.components.instance?.name === name ||
    after.comments ||
    after.components.menuOpen ||
    after.fields.name ||
    after.fields.pageName ||
    after.node?.editorParts ||
    !after.panels?.tabs?.Components ||
    !after.addPage
  )
    throw Error('Removal sent. Original visible layers or canvas text not restored. Do not retry.')
  const checked = yield* libraryRoundTrip(after, name, baseline, true)
  if (checked.componentId !== library.componentId || checked.instanceJsx !== library.instanceJsx)
    throw Error('Check the library reference after removal. Do not retry.')
  return {
    ...library,
    component: name,
    instance: null,
    keepInstance: false,
    instanceRemoved: true,
    removalInputSent: true,
    canvasRestored: true,
    persisted: false,
    scope:
      'Original visible layer order and text restored. Definition still listed under the same local reference. Hidden layers and cloud persistence not verified.',
  }
}

export async function removeCreatedInstance(context) {
  const { p, step, sky, reviewed } = context
  if (
    step.op !== 'remove_created_instance' ||
    !step.name ||
    p.components?.instance?.name !== step.name ||
    p.components.instance.reset !== null ||
    p.components.visible ||
    p.pageMenu ||
    !p.addPage
  )
    throw Error('Expected the reviewed new default instance in Design')
  await recheckRemoval(context)
  return sky.press_key({ window: reviewed().state.window, key: 'Delete' })
}

export function* buildComponent(plan, start, proofs = nodeReferences()) {
  const verify = !!(start?.panels?.tabs?.Components && start.panels.tabs.Design)
  const cleanup = plan.keepInstance === false
  if (
    cleanup &&
    (!verify ||
      !start.addPage ||
      !start.pages?.length ||
      start.layers.some((r) => r.name === plan.name))
  )
    throw Error(
      'Removing a temporary instance requires Design, the complete library and a unique new name',
    )
  if (verify && (start.components.visible || start.panels.theme || start.components.menuOpen))
    throw Error('Start in Design with menus closed')
  const baseline = verify ? yield* libraryRoundTrip(start, plan.name) : undefined
  const created = yield* buildTree(plan)
  const { name, index } = created.root
  if (name !== plan.name) throw Error('Unable to confirm the named frame')
  const menu = yield {
    op: 'open_layer_menu',
    args: { name, index },
    label: 'Check frame and Create component command.',
  }
  if (!menu.components?.commands?.createComponent || !menu.components.menuOpen)
    throw Error('No native component command. Frame retained.')
  const after = yield {
    op: 'create_component_from_layer',
    args: { name, index },
    label: cleanup
      ? 'Convert the new frame, then verify the library before requesting instance removal.'
      : 'Convert the new frame into a component. A visible instance will remain.',
  }
  if (after.components?.instance?.name !== name || !after.layers.some((l) => l.name === name))
    throw Error('Review the Components tab before retrying. Could not verify the new instance.')
  const { end, ...library } = verify
    ? yield* libraryRoundTrip(after, name, baseline)
    : { libraryVerified: false }
  if (cleanup) {
    if (!after.addressHint || after.addressHint !== end.addressHint)
      throw Error('Instance address changed while inspecting the library. No removal attempted.')
    return yield* cleanInstance(start, end, created, library, baseline, proofs)
  }
  return {
    ...library,
    keepInstance: true,
    component: name,
    instance: after.components.instance,
    createdLayerCount: created.insertedCount,
    scope: verify
      ? 'Confirmed a new library entry and one visible default instance. The returned local componentId is bound to its file and name. No props or original source recovered.'
      : 'Native instance confirmed. Inspect the Components tab to verify the library entry. No source module or props are stored by this adapter.',
  }
}

export function componentExport(
  tree,
  state,
  { exportName, defaultExport = false, layerNames = false } = {},
) {
  const instance = state.components?.instance
  if (
    !instance ||
    instance.name !== tree.instance?.name ||
    instance.reset !== null ||
    tree.instance.reset !== null ||
    state.components.menuOpen ||
    state.fields?.name ||
    state.node?.textInEditor != null ||
    !tree.children.length ||
    JSON.stringify(state.props) !== JSON.stringify(tree.props)
  )
    throw Error(
      'Select the observed component instance without overrides. Do not reset user changes to export.',
    )
  const name = exportName ?? instance.name
  if (!validName(name)) throw Error('Supply a PascalCase exportName')
  const result = observedJSX(tree, { react: true, layerNames })
  if (result.missingText.length)
    throw Error('Read each text body with begin_text and end_text before inspecting its parent')
  const code =
    'export ' +
    (defaultExport ? 'default ' : '') +
    'function ' +
    name +
    '() {\n  return (\n    ' +
    result.jsx +
    '\n  )\n}\n'
  ast(code)
  return {
    ...result,
    code,
    exportName: name,
    componentName: instance.name,
    originalSource: false,
    propsRecovered: false,
    scope:
      'Static reconstruction of inspected instance rows. Other nodes, fonts, links, props and source definitions are unavailable.',
  }
}

// Resolve a library entry through an observed instance. The panel has no
// definition editor, so never treat this result as the original source.
export function componentReadback(
  state,
  request,
  libraryRow,
  hierarchy,
  validate,
  windowsUnicode = false,
) {
  if (
    !state.file ||
    state.file !== request.fileId ||
    !libraryRow?.componentId ||
    request.componentId !== libraryRow.componentId ||
    libraryRow.name !== state.components?.instance?.name ||
    state.fields?.pageName ||
    state.resourceTitle?.editing ||
    !state.page
  )
    throw Error('Check the file, unique Components entry and selected unmodified instance')
  const parents = new Map(hierarchy.relations(state).map((e) => [e.parent.index, e.parent]))
  const candidates = [...parents.values()].filter((r) =>
    request.observedRoot
      ? r.name === request.observedRoot.name && r.index === request.observedRoot.index
      : r.name === libraryRow.name,
  )
  if (candidates.length !== 1)
    throw Error('Inspect the instance children and confirm one observedRoot')
  const root = candidates[0]
  const tree = hierarchy.subtree(state, root)
  const exported = componentExport(
    { ...tree, row: { ...tree.row, name: libraryRow.name } },
    state,
    { defaultExport: true, layerNames: true },
  )
  let preflight
  try {
    const plan = compileComponent(exported.code, validate, windowsUnicode)
    preflight = {
      accepted: true,
      count: plan.count,
      ...(plan.requiresWindowsText && {
        requiresWindowsText: true,
        temporaryText: plan.temporaryText,
      }),
    }
  } catch (error) {
    preflight = { accepted: false, reason: error.message }
  }
  return {
    ...exported,
    fileId: state.file,
    componentId: libraryRow.componentId,
    observedRoot: root,
    source: 'observed-instance',
    definitionAvailable: false,
    preflight,
    scope:
      'Partial static JSX from one unmodified instance. No original definition, element IDs, props or source link. Preflight checks syntax and supported creation features only.',
  }
}
