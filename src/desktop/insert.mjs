import { parseFragment } from 'parse5'
import { canTypeBody, textChords } from '../design/text-key.mjs'
import { idSchema, nodeId } from '../design/node-id.mjs'
import { inspectedRow } from './desktop-search.mjs'
import { batchResult } from './desktop-batch.mjs'
import { jsxToHtml } from '../server/jsx.mjs'
import { inspectorPlan, cssText } from './inspector.mjs'
import { inlineContent } from '../design/rich-text.mjs'
import { parseTextStyle } from './batch-text.mjs'
import { insertInline, overridden } from './inline-insert.mjs'
import { completeFace, splitFonts } from './font-edit.mjs'
import { insertFont, remapFontRows } from './font-insert.mjs'
import { enterLines, needsLines, writableLines, readLines } from './lines-insert.mjs'
import { editorNameMatches } from '../design/node-id.mjs'
import { checkBlend, completePaint } from '../design/paint.mjs'

// Compile the whole tree before dispatching any native input. A missing kind,
// unsupported style or untypeable character must not create a partial design.
export function compileInsert(source, format, validate, reuseText, windowsUnicode = false) {
  return compile(source, format, validate, reuseText, false, windowsUnicode)
}

export function compileChildren(source, format, validate, windowsUnicode = false) {
  return compile(source, format, validate, undefined, true, windowsUnicode)
}

function compile(source, format, validate, reuseText, siblings, windowsUnicode) {
  let requiresWindowsText = false
  if (!['html', 'jsx'].includes(format) || !source || source.length > 16384)
    throw Error('Expected a short HTML or JSX tree')
  const html = format === 'jsx' ? jsxToHtml(source, cssText) : source
  const errors = []
  const nodes = parseFragment(html.trim(), {
    onParseError: (e) => errors.push(e),
  }).childNodes.filter((n) => n.nodeName !== '#text' || n.value.trim())
  if (errors.length || !nodes.length || (!siblings && nodes.length !== 1))
    throw Error(
      siblings ? 'Provide static div, p or span children' : 'Provide one root div, p or span',
    )
  let count = 0,
    characters = 0
  function visit(n, depth) {
    if (++count > 48 || depth > 8) throw Error('Split this tree into smaller groups')
    if (!['div', 'span', 'p', 'pre'].includes(n.tagName))
      throw Error('Use flex div containers and p, pre or span leaves')
    const text = n.tagName !== 'div'
    const tag = text ? 'span' : 'div'
    const attrs = Object.fromEntries(n.attrs.map((a) => [a.name, a.value]))
    // Local JSX readback IDs identify sources only. New layers always get
    // their own identity, and a supplied id never changes the write target.
    if (format === 'jsx' && idSchema.safeParse(attrs.id).success) delete attrs.id
    if (Object.keys(attrs).some((k) => !['layer-name', 'style'].includes(k)))
      throw Error('Use style and layer-name (or layerName) attributes')
    const name = attrs['layer-name'] === undefined ? null : validate('name', attrs['layer-name'])
    const raw = attrs.style ?? ''
    if (/[<>"&]/.test(raw)) throw Error('Invalid CSS')
    const keys = new Set()
    const typography = {}
    const css = [],
      layout = new Map()
    for (const declaration of raw
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)) {
      const [k, v, extra] = declaration.split(':').map((x) => x.trim())
      if (!v || extra !== undefined) throw Error('Malformed declaration')
      if (keys.has(k)) throw Error('Duplicate style: ' + k)
      keys.add(k)
      if (text && ['font-family', 'font-weight', 'font-style'].includes(k)) {
        typography[k.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = v
        continue
      }
      if (text && k === 'text-decoration' && v === 'underline') {
        layout.set(k, v)
        continue
      }
      // These are the browser equivalents of the new Paper flex/text layer defaults.
      if (
        (k === 'box-sizing' && v === 'border-box') ||
        (text && k === 'white-space' && ['pre-wrap', 'pre'].includes(v))
      )
        continue
      if ((k === 'width' || k === 'height') && v === 'fit-content') {
        layout.set(k, 'Fit')
        continue
      }
      if (!text && (k === 'display' || k === 'flex-direction')) {
        if (layout.has(k) || !(k === 'display' ? v === 'flex' : ['row', 'column'].includes(v)))
          throw Error('Use display flex and a single row or column direction')
        layout.set(k, v)
      } else css.push(declaration)
    }
    const styles = css.length
      ? inspectorPlan('<' + tag + ' style="' + css.join(';') + '"></' + tag + '>', 'html', text)
      : []
    for (const s of styles) {
      if (['x', 'y'].includes(s.property))
        throw Error(
          'Place the root using reviewed coordinates. Flex children use flow positioning.',
        )
      s.value = validate(s.property, s.value)
    }
    const fit = ['width', 'height'].filter((k) => layout.get(k) === 'Fit')
    const sizing = fit.length ? { fit } : {}
    if (text) {
      const { font, count: fontCount } = splitFonts(typography, true)
      completeFace(font)
      const { text: body, runs } = inlineContent(n.childNodes, (css) =>
        parseTextStyle(css, validate),
      )
      const native =
        body !== reuseText &&
        windowsUnicode &&
        /[^\x00-\x7f]/.test(body) &&
        body.trim() === body &&
        body.isWellFormed() &&
        !/[\p{Cc}\u2028\u2029]/u.test(body)
      if (native) requiresWindowsText = true
      if (!body || (body !== reuseText && !canTypeBody(body) && !writableLines(body) && !native))
        throw Error(
          'Use up to 256 printable ASCII characters with nonempty lines, no initial or trailing spaces. No content was sent.',
        )
      characters += body.length
      if (/\n /.test(body) && (fontCount || runs.length || layout.has('text-decoration')))
        throw Error('Use indented lines without inline formatting, underline or font menu changes')
      if (characters > 256) throw Error('Split long text into separate operations')
      return {
        kind: 'text',
        name,
        styles,
        text: body,
        ...(fontCount && { font }),
        ...(runs.length ? { runs } : {}),
        ...sizing,
        ...(layout.has('text-decoration') ? { underline: true } : {}),
      }
    }
    const children = n.childNodes
      .filter((child) => child.nodeName !== '#text' || child.value.trim())
      .map((child) => visit(child, depth + 1))
    if (!children.length) throw Error('Every container needs at least one child')
    return {
      kind: 'flex',
      name,
      styles,
      direction: layout.get('flex-direction') ?? 'row',
      children,
      ...sizing,
    }
  }
  const roots = nodes.map((node) => visit(node, 0))
  const tree = roots[0]
  const first = (n) => (n.kind === 'text' ? n.text : first(n.children[0]))
  if (reuseText !== undefined && (tree.kind !== 'flex' || first(tree) !== reuseText))
    throw Error('The first leaf must match the existing text in wrap-text mode.')
  if (requiresWindowsText && (/[\r\n]/.test(first(tree)) || first(tree).length > 512))
    throw Error('Unicode siblings need a single-line first text layer up to 512 UTF-16 units')
  return {
    tree,
    count,
    characters,
    ...(roots.length > 1 ? { roots } : {}),
    ...(requiresWindowsText && {
      requiresWindowsText: true,
      temporaryText: reuseText === undefined && /[^\x00-\x7f]/.test(first(tree)) ? '0' : undefined,
    }),
  }
}

const ensure = (condition, message) => {
  if (!condition) throw Error(message)
}
const unchanged = (a, b) => a?.index === b?.index && a?.name === b?.name && a?.type === b?.type
const matches = (key, got, value) =>
  key === 'mixBlendMode'
    ? got === value
    : key === 'fill'
      ? got?.toUpperCase() === value.toUpperCase()
      : got != null && got !== '' && Number(got.replace(/%$/, '')) === Number(value)
const step = (op, args = {}, label) => ({ op, args, label })

// This is a generator, never an automatic UI loop. Each yield consumes a new
// inspected revision, and every coordinate is supplied only after a screenshot.
export function* buildTree(plan, reuse, target, search) {
  ensure(!plan.roots || (target && !reuse), 'Multiple roots require insert-children')
  let current, original, root, confirmedSeed
  const richRows = []
  if (reuse) {
    current = yield step(
      'select_layer',
      { index: reuse.index, name: reuse.name },
      'Confirm the existing text to wrap.',
    )
    root = current.layers.findIndex(
      (row) => row.index === reuse.index && row.name === reuse.name && row.type === 'text',
    )
    ensure(root >= 0 && current.node?.kind === 'text', 'Select a visible text row for wrapping')
    original = current.layers.filter((_, i) => i !== root)
    current = yield step('begin_text', {}, 'Confirm the exact body of the existing layer.')
    ensure(
      current.node?.textInEditor === reuse.text && current.selectedText === reuse.text,
      'Existing text does not match the requested first leaf',
    )
    current = yield step('end_text', {}, 'Exit without replacing existing text.')
    ensure(
      current.node?.kind === 'text' &&
        current.layers[root]?.name === reuse.name &&
        current.text.includes(reuse.text),
      'Could not confirm source text',
    )
  } else {
    current = yield step(
      'choose_tool',
      { mode: 'text' },
      target
        ? 'Inspect the target frame and find an empty point inside it.'
        : 'Inspect the empty canvas and choose a point for the first text layer.',
    )
    original = current.layers
    if (target) target.checkTool(current)
    current = yield step(
      'create_text',
      {},
      target
        ? 'Place text inside ' + target.name + ' away from existing content.'
        : 'Place the first text on empty canvas.',
    )
    if (current.node?.textInEditor == null)
      current = yield step('get_selection', {}, 'Wait for the empty editor to appear.')
    ensure(
      current.node?.textInEditor === '' && current.layers.length === original.length + 1,
      'Expected one new empty text editor',
    )
    root = current.layers.findIndex(
      (l) => l.type === 'text' && !original.some((old) => old.index === l.index),
    )
    if (target) {
      target.checkPlacement(current, root)
      original = original.slice()
      original[target.pos] = current.layers[target.pos]
    }
    ensure(
      root >= 0 &&
        current.layers[root].type === 'text' &&
        original.every((l, i) => unchanged(l, current.layers[i < root ? i : i + 1])),
      'Cannot isolate the new text row from the pre-existing layers',
    )
  }
  const first = (n) => (n.kind === 'text' ? n.text : first(n.children[0]))
  const seed = first(plan.tree)
  const nativeBody = (body) => plan.requiresWindowsText && /[^\x00-\x7f]/.test(body)
  function* type(body, previous, at) {
    const native = nativeBody(body)
    if (native || needsLines(body) || needsLines(previous)) {
      current = yield* enterLines(current, at, previous, body, native)
      return
    }
    const initial = current
    ensure(
      current.node?.textInEditor === previous && (current.selectedText ?? '') === previous,
      'Expected all of the previous text to be selected',
    )
    let prefix = ''
    const runs = textChords(body).flatMap(({ text }) =>
      text === ' '
        ? [text]
        : [text.startsWith(' ') && ' ', text.trim(), text.endsWith(' ') && ' '].filter(Boolean),
    )
    for (const literal of runs) {
      const expected = prefix ? '' : previous
      current = yield step(
        'set_text_content',
        {
          ...(literal.length > 1 ? { run: literal } : { literal }),
          expected,
          expectedEditor: prefix || previous,
          offset: prefix.length,
        },
        'Check input and the resulting text.',
      )
      prefix += literal
      ensure(
        current.node?.textInEditor === prefix ||
          (literal === ' ' && current.pendingSpace === prefix),
        'Text differs from the requested value. Check the input method.',
      )
    }
    const entered = current
    current = yield step('end_text', {}, 'Finish the verified text layer.')
    ensure(
      current.node?.kind === 'text' &&
        current.node.textInEditor == null &&
        current.text.includes(body),
      'Could not confirm committed text',
    )
    target?.trackText(initial, entered, current, at, body)
  }
  function* select(at, kind) {
    const row = current.layers[at]
    ensure(
      row && (kind === 'text') === (row.type === 'text'),
      'Expected a visible ' + kind + ' row',
    )
    current = yield step('select_layer', { index: row.index, name: row.name }, 'Select ' + row.name)
    ensure(
      unchanged(row, current.layers[at]) &&
        current.node &&
        (current.node.kind === 'text') === (kind === 'text'),
      'Selection changed unexpectedly',
    )
  }
  function* style(n) {
    for (const key of n.fit ?? [])
      ensure(current.fields[key]?.value === 'Fit', 'Expected native Fit for ' + key)
    for (const { property, value } of completePaint(n.styles, current.props?.fillOpacity)) {
      if (property === 'mixBlendMode') {
        const before = current,
          expected = current.blend?.value
        ensure(expected, 'Missing native blend control')
        if (expected === value) continue
        current = yield {
          op: 'open_blend',
          expected,
          desired: value,
          label: 'Inspect blend choices',
        }
        checkBlend(before, current, value, true)
        current = yield {
          op: 'choose_blend',
          expected,
          desired: value,
          label: 'Apply the checked blend mode',
        }
        checkBlend(before, current, value, false)
        continue
      }
      if (property === 'fill' && !current.fields.fill && current.controls.addFill)
        current = yield step('layout_control', { control: 'addFill' }, 'Add a first fill.')
      const field = current.fields[property]
      ensure(field, 'Property unavailable on this layer: ' + property)
      if (matches(property, field.value, value)) continue
      current = yield step(
        'update_styles',
        { property, value, expected: field.value },
        'Inspect the staged ' + property + '.',
      )
      ensure(
        matches(property, current.fields[property]?.value, value),
        'Staged value differs for ' + property,
      )
      current = yield step('commit_field', {}, 'Commit ' + property + ' after inspecting it.')
      ensure(
        matches(property, current.fields[property]?.value, value),
        'Paper did not retain ' + property,
      )
    }
  }
  function* rename(n, at) {
    if (!n.name || current.layers[at]?.name === n.name) return
    const row = current.layers[at]
    const base = current
    current = yield step('begin_rename', {}, 'Confirm the selected layer name.')
    ensure(
      current.editingLayerOffset === at &&
        current.fields.name &&
        editorNameMatches(base, row, current.fields.name.value),
      'Wrong layer name editor',
    )
    current = yield step(
      'rename_nodes',
      { expected: current.fields.name.value, name: n.name },
      'Stage the requested layer name.',
    )
    ensure(current.fields.name?.value === n.name, 'Unconfirmed name edit')
    current = yield step('commit_field', {}, 'Commit the layer name.')
    ensure(current.layers[at]?.name === n.name, 'Name was not retained')
  }
  function* populate(n, at, selected = false) {
    // The targeted path checks every final leaf. Re-selecting an unchanged
    // duplicate here provides no additional evidence and dispatches no edit.
    if (
      target &&
      n.kind === 'text' &&
      n.text === seed &&
      !n.name &&
      !n.styles.length &&
      !n.fit &&
      !n.underline &&
      !n.runs &&
      !n.font
    )
      return
    if (!selected) yield* select(at, 'text')
    if (n.kind === 'text') {
      if (n.text !== seed) {
        current = yield step('begin_text', {}, 'Confirm the duplicate text content.')
        yield* type(n.text, seed, at)
      }
      if (n.font) {
        const before = current.layers
        current = yield* insertFont(current, n, at, current === confirmedSeed && at === root)
        const row = remapFontRows(before, current.layers)
        original = original.map((r) => row(r.index))
        for (const s of richRows) s.index = row(s.index).index
        target?.fontApplied(n, row, current.addressHint)
      }
      yield* style(n)
      if (n.underline) {
        const before = current
        current = yield step('begin_text', {}, 'Confirm the full text before underlining.')
        const full = () =>
          current.node?.fullTextSelected &&
          current.node.textInEditor === n.text &&
          current.selectedText?.replaceAll('\r\n', '\n') === n.text
        ensure(
          full() && current.node.underline != null,
          'Could not inspect the full text or underline control',
        )
        if (current.node.underline === false)
          current = yield step(
            'insert_underline',
            { expected: n.text },
            'Apply underline to the selected text.',
          )
        ensure(full() && current.node.underline === true, 'Underline was not retained')
        current = yield step('end_text', {}, 'Exit the formatted text layer.')
        ensure(
          !current.node?.editorParts &&
            current.node?.kind === 'text' &&
            before.layers.length === current.layers.length &&
            before.layers.every((r, i) => unchanged(r, current.layers[i])),
          'The text layer changed while formatting',
        )
      }
      if (n.runs) {
        const applied = yield* insertInline(
          current,
          n,
          at,
          !!target,
          current === confirmedSeed && at === root,
        )
        current = applied.p
        if (target) target.inlineDefaults.set(n, applied.uniform)
        else
          richRows.push({ ...inspectedRow(current, at), text: n.text, textRuns: applied.textRuns })
      }
      const readBody = needsLines(n.text) || nativeBody(n.text)
      if ((n.font || readBody) && !target) {
        if (!n.runs) {
          let underline = n.underline
          if (readBody) {
            const read = yield* readLines(current, at, n.text)
            current = read.after
            underline = read.underline
          }
          richRows.push({ ...inspectedRow(current, at), text: n.text, underline })
        }
        if (n.font) richRows.at(-1).reviewedFont = n.font
      }
      yield* rename(n, at)
      if ((n.runs || n.font || readBody) && !target)
        richRows.at(-1).index = current.layers[at].index
      return
    }
    const before = current.layers
    current = yield step(
      'layout_control',
      { control: 'wrapInFlex' },
      'Wrap the new text in a native flex container.',
    )
    ensure(
      current.layers.length === before.length + 1 &&
        current.layers[at]?.type === 'unknown' &&
        current.layers[at + 1]?.type === 'text' &&
        current.fields.gap,
      'The flex container or its child is not visible',
    )
    ensure(
      before.every((row, i) =>
        i === at
          ? row.name === current.layers[at + 1].name
          : unchanged(row, current.layers[i < at ? i : i + 1]),
      ),
      'Unexpected layer order after wrapping',
    )
    current = yield step('layout_control', { control: n.direction }, 'Choose the flex direction.')
    yield* style(n)
    yield* rename(n, at)
    yield* populateSiblings(n.children, at + 1)
  }
  function* populateSiblings(children, start, seedSelected = false) {
    if (children.length > 1) {
      if (!seedSelected) yield* select(start, 'text')
      for (let i = 1; i < children.length; i++) {
        const prev = current.layers
        current = yield step(
          'duplicate_nodes',
          {},
          'Add a native sibling inside the flex container.',
        )
        const block = current.layers.slice(start, start + i + 1)
        ensure(
          current.layers.length === prev.length + 1 &&
            current.node?.kind === 'text' &&
            block.length === i + 1 &&
            block.every((l) => l.type === 'text' && l.name === prev[start].name) &&
            new Set(current.layers.map((l) => l.index)).size === current.layers.length &&
            prev.every((row, j) =>
              j >= start && j < start + i
                ? block.some((r) => unchanged(row, r))
                : unchanged(row, current.layers[j < start ? j : j + 1]),
            ),
          'Could not verify a new sibling under the intended parent',
        )
      }
    }
    // Right-to-left construction leaves earlier row positions intact as a
    // later branch expands into its own subtree.
    for (let i = children.length - 1; i >= 0; i--) yield* populate(children[i], start + i)
  }
  if (!reuse) yield* type(seed, '', root)
  if (
    target &&
    (plan.count > 1 ||
      plan.tree.name ||
      plan.tree.styles.length ||
      plan.tree.underline ||
      plan.tree.runs ||
      plan.tree.font)
  ) {
    current = yield* target.confirmSeed(current, root)
    confirmedSeed = current
    original[target.pos] = current.layers[target.pos]
  }
  if (plan.roots) yield* populateSiblings(plan.roots, root, true)
  else yield* populate(plan.tree, root, true)
  // Targeted verification walks back from the children to the root and
  // checks all root styles there, after the last layout change.
  if (!target) yield* select(root, plan.tree.kind)
  ensure(
    current.layers.length === original.length + plan.count &&
      original.every((row, i) => unchanged(row, current.layers[i < root ? i : i + plan.count])),
    'The surrounding layer list has changed',
  )
  if (!target)
    for (const { property, value } of plan.tree.styles)
      if (!overridden(plan.tree, property))
        ensure(
          matches(property, current.fields[property]?.value, value),
          'Root style readback failed: ' + property,
        )
  const samples = richRows
    .map((sample) => {
      const pos = current.layers.findIndex((row) => row.index === sample.index)
      ensure(
        pos >= root && pos < root + plan.count && current.layers[pos].type === 'text',
        'A formatted row disappeared during layout',
      )
      return {
        ...sample,
        row: current.layers[pos],
        pos,
        id: idSchema.parse(nodeId(current, pos, sample.anchor)),
      }
    })
    .sort((a, b) => a.pos - b.pos)
  const rich = {}
  if (samples.length) {
    const finishedAt = Date.now()
    const nodeIds = samples.map((s) => s.id)
    const read = (method) => batchResult(method, current, { nodeIds }, samples, [])
    const formatted = read('get_node_info').nodes
    if (samples.some((s) => needsLines(s.text) || nativeBody(s.text))) rich.verifiedLines = true
    if (samples.some((s) => s.reviewedFont)) {
      rich.verifiedTypography = true
      rich.fontReview = {
        source: 'Inspector screenshot reviewed by caller',
        nodeIds: samples.filter((s) => s.reviewedFont).map((s) => s.id),
      }
    }
    if (samples.some((s) => s.textRuns)) {
      rich.verifiedInline = true
      rich.inlineText = formatted.filter((s) => s.textRuns)
    }
    rich.snapshot = {
      finishedAt,
      nodes: formatted,
      styles: read('get_computed_styles').styles,
      scope: 'Checked formatted text rows only. Surrounding hierarchy was not inspected.',
    }
    if (plan.tree.kind === 'text') {
      rich.rootNodeId = nodeIds[0]
      rich.snapshot.jsx = read('get_jsx').jsx
    }
    if (search) {
      search.clear()
      for (const s of samples)
        search.rememberChecked(current, s.pos, { ...s, insertFinishedAt: finishedAt })
    }
  }
  return {
    root: current.layers[root],
    ...rich,
    resultRows: current.layers.slice(root, root + plan.count),
    insertedCount: plan.count - (reuse ? 1 : 0),
    scope:
      'New visible rows and root style readback. Inspect the native export for visual confirmation.',
  }
}
