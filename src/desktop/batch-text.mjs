import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { nodeId, nodeReferences } from '../design/node-id.mjs'
import { inspectedRow } from './desktop-search.mjs'
import { parseBody, textPlan, textFlow, verifyText } from '../design/text-update.mjs'
import { batchResult } from './desktop-batch.mjs'
import { candidateLines, physicalLines, selected } from '../design/line-review.mjs'
import { same, toFields } from './batch-styles.mjs'
import { completePaint } from '../design/paint.mjs'

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function check(ok, message) {
  if (!ok) throw Error(message)
}
function design(p) {
  check(
    p.file &&
      p.page &&
      p.pages?.length &&
      !p.comments &&
      !p.components?.visible &&
      !p.components?.menuOpen &&
      !p.panels?.theme &&
      !p.fields.pageName &&
      !p.resourceTitle?.editing,
    'Open the requested Design page and close menus',
  )
}
function closed(p) {
  design(p)
  check(
    !p.fields.name && p.node?.textInEditor == null && !p.node?.editorParts,
    'Close the active editor before selecting a text layer',
  )
}
const ref = (p, t) => nodeId(p, t.pos, t.anchor)
const reviewState = (p) => [
  p.file,
  p.page,
  p.addressHint,
  p.layers,
  p.props,
  p.fields,
  p.node,
  p.text,
  p.selectedText,
  p.components,
  p.panels,
  p.comments,
  p.resourceTitle,
  p.editingLayerOffset,
]
function sameTextRow(base, p, t) {
  const i = t.pos
  check(
    p.node?.kind === 'text' &&
      p.addressHint === t.anchor &&
      !p.fields.name &&
      p.layers.length === base.layers.length &&
      base.layers.every((r, j) =>
        j === i
          ? p.layers[j]?.index === r.index && p.layers[j]?.type === 'text'
          : equal(r, p.layers[j]),
      ),
    'Selection, address or surrounding layers changed',
  )
}

export function parseTextStyle(css, validate) {
  const keys = new Set()
  const values = {}
  let underline = false
  for (const part of css
    .split(';')
    .map((v) => v.trim())
    .filter(Boolean)) {
    const [key, value, extra] = part.split(':').map((v) => v.trim())
    check(value && extra === undefined && !keys.has(key), 'Invalid or duplicate text style')
    keys.add(key)
    if (key === 'text-decoration' && value === 'underline') underline = true
    else {
      check(
        ['color', 'font-size', 'line-height', 'letter-spacing'].includes(key),
        'Unsupported text style: ' + key,
      )
      values[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value
    }
  }
  check(keys.size, 'Empty text style')
  const styles = Object.keys(values).length
    ? toFields(values, true).map(({ property, value }) => ({
        property,
        desired: validate(property, value),
      }))
    : []
  return { styles, underline }
}

// Resolve all original references against one layout. Only the current
// text row may change its label while typing.
export function planTextBatch(p, updates, refs, samples, validate, windowsUnicode = false) {
  closed(p)
  const seen = new Set()
  return updates.map(({ nodeId: original, html }) => {
    const row = refs.resolve(p, { nodeId: original })
    const pos = p.layers.indexOf(row)
    check(row.type === 'text' && !seen.has(pos), 'Use distinct visible text rows')
    seen.add(pos)
    const plan = parseBody(html, (css) => parseTextStyle(css, validate))
    const sample = samples.find((s) => s.id === original && s.index === row.index)
    const before = sample?.text
    if (before != null) textPlan(before, plan.text, windowsUnicode)
    return { original, pos, anchor: original.split('.')[1], name: row.name, plan, before }
  })
}

export function* textBatch(job, start, current) {
  const proofs = nodeReferences()
  let p = start,
    confirmed = current
  function* step(t, action, id = ref(p, t)) {
    const before = p
    p = yield { ...action, nodeId: id, originalNodeId: t.original, phase: job.phase }
    check(p.file === start.file && p.page === start.page, 'File or page changed')
    design(p)
    return before
  }
  function* select(t) {
    closed(p)
    const id = ref(p, t)
    if (confirmed !== id) {
      const candidate = proofs.resolve(p, { nodeId: id })
      const base = yield* step(t, {
        op: 'select_node',
        index: candidate.index,
        name: candidate.name,
      })
      const click = proofs.observe(
        'select_node',
        { revision: base.revision, nodeId: id },
        base,
        p,
        candidate,
      )
      check(
        click?.next === 'begin_rename' && p.node?.kind === 'text',
        'Could not select a text row',
      )
      const chosen = yield* step(t, { op: 'begin_rename', key: 'Control_L+r' })
      const opened = proofs.observe('begin_rename', { revision: chosen.revision }, chosen, p)
      check(opened?.next === 'cancel_field', 'Unexpected name editor. Check the selected row')
      const editor = yield* step(t, { op: 'cancel_field', key: 'Escape' }, id)
      const proof = proofs.observe('cancel_field', { revision: editor.revision }, editor, p)
      check(
        proof?.matched && proof.reference.nodeId === id,
        'Selected address does not match the requested text row',
      )
      confirmed = id
    }
    closed(p)
    sameTextRow(p, p, t)
  }
  function* input(t, action) {
    const before = yield* step(t, action)
    sameTextRow(before, p, t)
    if (action.op === 'reopen') t.underline = p.node.underline
    if (
      job.phase !== 'write' ||
      !['input', 'input_unicode', 'finish', 'select_all', 'underline'].includes(action.op)
    )
      check(equal(before.layers, p.layers), 'Unexpected layer change during text inspection')
    if (['input', 'input_unicode', 'underline', 'commit_inline'].includes(action.op))
      t.changed = true
  }
  function* open(t, op) {
    yield* input(t, { op, key: 'Return' })
    const text = p.node.textInEditor
    check(
      typeof text === 'string' &&
        p.node.fullTextSelected &&
        (p.selectedText ?? '').replaceAll('\r\n', '\n') === text,
      'Expected the entire text to be selected',
    )
    if (t.before != null && t.before !== text) {
      check(candidateLines(p, t.before), 'Text changed since it was inspected')
      const reader = physicalLines(p)
      let next = reader.next()
      while (!next.done) {
        yield* input(t, next.value)
        next = reader.next(p)
      }
      check(next.value === t.before, 'Indentation changed since inspection')
      yield* input(t, { op: 'select_all', key: 'Control_L+a' })
      check(selected(p, text), 'Recheck the complete selection before editing')
    }
    t.before = text
  }
  function* drive(t, it) {
    let r = it.next()
    while (!r.done) {
      yield* input(t, r.value)
      r = it.next(p)
    }
    if (r.value?.textRuns) t.textRuns = r.value.textRuns
    closed(p)
    confirmed = ref(p, t)
  }
  function checkStyles(t, verify) {
    if (!verify && t.plan.styles)
      t.plan.styles = completePaint(t.plan.styles, p.props.fillOpacity, 'desired')
    for (const { property, desired } of t.plan.styles ?? []) {
      const value = p.fields[property]?.value
      check(
        value != null && value !== '' && value !== '－',
        'Unavailable text property: ' + property,
      )
      if (verify) check(same(property, value, desired), 'Text style readback differs: ' + property)
    }
  }
  function* style(t) {
    for (const { property, desired } of t.plan.styles ?? []) {
      const expected = p.fields[property]?.value
      if (same(property, expected, desired)) continue
      const before = p
      yield* input(t, { op: 'stage_style', property, expected, desired })
      closed(p)
      check(
        same(property, p.fields[property]?.value, desired) && equal(before.text, p.text),
        'Text or staged style changed before commit',
      )
      yield* input(t, { op: 'commit_style', property, desired, key: 'Return' })
      closed(p)
      check(
        equal(before.text, p.text) && same(property, p.fields[property]?.value, desired),
        'Could not verify committed text property: ' + property,
      )
      t.changed = true
    }
  }
  // Unknown Unicode anchors need a real body check before editing any row.
  // Inspect in reverse so the first target can often stay selected.
  job.phase = 'preflight'
  let prepared
  for (const t of [...job.targets].reverse()) {
    if (t.before != null || /^[\x20-\x7e\n]+$/.test(t.plan.text)) continue
    yield* select(t)
    yield* open(t, 'preview')
    if (t === job.targets[0] && t.before === t.plan.text && t.plan.runs) {
      // A formatting-only request can keep the verified selection open.
      prepared = t
      continue
    }
    yield* input(t, { op: 'close_preview', key: 'Escape' })
    closed(p)
    // Refuse an unsupported replacement with the preview already closed.
    textPlan(t.before, t.plan.text, job.windowsUnicode)
  }
  job.phase = 'write'
  for (const t of job.targets) {
    if (t !== prepared) {
      yield* select(t)
      checkStyles(t, false)
      yield* open(t, 'open')
    }
    if (t.plan.runs && p.node.editorParts.length === 1 && t.before === t.plan.text) {
      const properties = new Set(t.plan.runs.flatMap((r) => r.styles.map((s) => s.property)))
      t.uniform = {
        values: Object.fromEntries([...properties].map((k) => [k, p.fields[k]?.value])),
        underline: t.plan.runs.some((r) => r.underline) ? p.node.underline : undefined,
      }
    }
    yield* drive(
      t,
      textFlow(p, t.plan, { deferReadback: true, windowsUnicode: job.windowsUnicode }),
    )
    yield* style(t)
    job.applied.push(t.original)
  }
  // Reopening after all writes captures layout changes caused by later
  // siblings. Reverse order lets the final edited row stay selected.
  job.phase = 'verify'
  const canvas = p.text
  for (const t of [...job.targets].reverse()) {
    yield* select(t)
    yield* drive(t, verifyText(p, t.plan, t.uniform))
    checkStyles(t, true)
    check(equal(canvas, p.text), 'Canvas text changed during final verification')
    t.sample = {
      ...inspectedRow(p, t.pos),
      id: ref(p, t),
      text: t.plan.text,
      textRuns: t.textRuns,
      underline: t.underline,
    }
    job.verified.push(t.original)
  }
  const samples = job.targets.map((t) => {
    const row = p.layers[t.pos]
    check(row.index === t.sample.index && t.sample.id === ref(p, t), 'A verified row changed')
    return { ...t.sample, row }
  })
  const ids = samples.map((s) => s.id)
  const snapshot = {
    nodes: batchResult('get_node_info', p, { nodeIds: ids }, samples, []).nodes,
    styles: batchResult('get_computed_styles', p, { nodeIds: ids }, samples, []).styles,
    scope:
      'Rows checked after all edits, at the reported observation times. Parent relationships were not inspected.',
  }
  return {
    updatedIdMap: Object.fromEntries(job.targets.map((t) => [t.original, t.sample.id])),
    nodes: job.targets.map((t) => ({
      nodeId: t.sample.id,
      originalNodeId: t.original,
      name: p.layers[t.pos].name,
      text: t.plan.text,
      textRuns: t.textRuns,
      changed: !!t.changed,
      underlineRequested: t.plan.underline,
      observedAt: t.sample.at,
    })),
    snapshot,
  }
}

export async function inputUnicode(windowsText, window, p, state, anchor, before, text) {
  design(p)
  check(
    windowsText?.replaceSelected &&
      Number.isSafeInteger(window.id) &&
      window.id > 0 &&
      p.node?.kind === 'text' &&
      p.node.editorParts?.length === 1 &&
      !p.fields.name &&
      anchor &&
      p.addressHint === anchor &&
      p.node.fullTextSelected &&
      state.accessibility.selected_text === before &&
      p.node.textInEditor === before,
    'Review a fully selected, single-run text layer before Unicode input',
  )
  const result = await windowsText.replaceSelected({
    windowId: window.id,
    fileId: p.file,
    pageId: p.page,
    anchor,
    before,
    text,
  })
  check(
    result.editorMatches && result.applied && result.textContent === text,
    'Unicode input unverified. Inspect the canvas before retrying',
  )
}

export function registerTextBatch({
  tool,
  read,
  refs,
  search,
  history,
  act,
  sky,
  validate,
  windowsText,
}) {
  let job
  function report(j) {
    const progress = {
      textId: j.id,
      steps: j.count,
      atomic: false,
      phase: j.phase,
      applied: j.applied.slice(),
      verifiedOriginalIds: j.verified.slice(),
    }
    if (j.step.done) return { ...progress, finished: true, verified: true, ...j.step.value }
    const { key, ...next } = j.step.value
    return { ...progress, finished: false, verified: false, next }
  }
  async function begin(a) {
    check(a.fileId, 'Pass fileId and updates')
    job = undefined
    const p = await read()
    check(p.file === a.fileId, 'File mismatch')
    const samples = a.inspectionId
      ? history.targets(
          a.inspectionId,
          p,
          a.updates.map((u) => u.nodeId),
          refs,
        )
      : search.samples(p)
    const windowsUnicode = typeof windowsText?.replaceSelected === 'function'
    const targets = planTextBatch(p, a.updates, refs, samples, validate, windowsUnicode)
    if (a.inspectionId)
      check(
        targets.every((t) => typeof t.before === 'string'),
        'Missing inspected text',
      )
    const j = {
      id: randomUUID(),
      targets,
      applied: [],
      verified: [],
      count: 0,
      observation: p,
      windowsUnicode,
    }
    j.iterator = textBatch(j, p, a.inspectionId ? undefined : refs.current(p)?.nodeId)
    j.step = j.iterator.next()
    job = j
    return {
      ...p,
      ...report(j),
      plan: targets.map((t) => ({ nodeId: t.original, name: t.name, ...t.plan })),
    }
  }
  async function advance(a) {
    const j = job
    check(
      j &&
        j.id === a.textId &&
        !j.step.done &&
        j.step.value.op === a.operation &&
        a.file === j.observation.file &&
        a.page === j.observation.page &&
        a.revision === j.observation.revision,
      'Review the current batch and next text operation',
    )
    const action = j.step.value
    job = undefined
    const result = await act(a, (window, p, state) => {
      design(p)
      if (action.op === 'input_unicode')
        return inputUnicode(
          windowsText,
          window,
          p,
          state,
          action.nodeId.split('.')[1],
          action.before,
          action.expected,
        )
      if (action.op === 'select_node') {
        closed(p)
        const row = refs.resolve(p, action)
        check(
          row.index === action.index && row.name === action.name,
          'Row changed before selection',
        )
        return sky.click({ window, element_index: row.index })
      }
      if (['stage_style', 'commit_style', 'stage_inline', 'commit_inline'].includes(action.op)) {
        const inline = action.op.endsWith('_inline')
        if (inline)
          check(
            p.node?.editorParts &&
              !p.fields.name &&
              (action.op === 'commit_inline' ||
                state.accessibility.selected_text?.replaceAll('\r\n', '\n') === action.phrase),
            'Confirm the selected text before changing an inline style',
          )
        else closed(p)
        const field = p.fields[action.property]
        check(
          p.node?.kind === 'text' &&
            p.addressHint === action.nodeId.split('.')[1] &&
            field &&
            same(action.property, field.value, action.expected ?? action.desired),
          'Text property changed',
        )
        if (action.op.startsWith('stage_'))
          return sky.set_value({
            window,
            element_index: field.index,
            value: validate(action.property, action.desired),
          })
        return sky.press_key({ window, key: 'Return' })
      }
      if (action.op === 'cancel_field') check(p.fields.name, 'Missing name editor')
      else if (['open', 'preview', 'reopen', 'begin_rename'].includes(action.op)) closed(p)
      else check(p.node?.editorParts && !p.fields.name, 'Expected an active text editor')
      return sky.press_key({ window, key: action.key })
    })
    j.count++
    j.observation = result.after
    try {
      j.step = j.iterator.next(result.after)
      if (j.step.done) {
        search.clear()
        for (const t of j.targets) search.rememberChecked(result.after, t.pos, t.sample)
      } else job = j
      return { ...result, ...report(j) }
    } catch (e) {
      search.clear()
      return {
        ...result,
        textId: j.id,
        phase: j.phase,
        steps: j.count,
        finished: false,
        verified: false,
        atomic: false,
        stopped: true,
        reason: e.message,
        inspectTarget: action.originalNodeId,
        applied: j.applied,
        verifiedOriginalIds: j.verified,
      }
    }
  }
  tool(
    'refresh_text_content',
    'Refresh a pending text batch without sending input. Stop if the editor, rows or selection differ.',
    { textId: z.string().uuid() },
    async (a) => {
      const j = job
      check(j && j.id === a.textId, 'No matching text batch')
      const after = await read()
      if (!equal(reviewState(j.observation), reviewState(after))) {
        job = undefined
        return {
          after,
          stopped: true,
          finished: false,
          verified: false,
          atomic: false,
          applied: j.applied,
          reason: 'Text selection or visible state changed',
        }
      }
      j.observation = after
      return { after, ...report(j) }
    },
  )
  tool(
    'cancel_text_content',
    'Discard remaining batch steps. Does not exit an editor or undo completed edits.',
    { textId: z.string().uuid() },
    async (a) => {
      check(job && job.id === a.textId, 'No matching text batch')
      const applied = job.applied
      job = undefined
      return { cancelled: true, applied, atomic: false }
    },
  )
  return { begin, advance }
}
