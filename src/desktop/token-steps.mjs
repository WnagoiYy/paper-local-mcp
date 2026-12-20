import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { glob } from '../design/node-search.mjs'
import { parsePaint } from '../design/paint.mjs'

const cssName = z.string().regex(/^--[A-Za-z][A-Za-z0-9_-]{0,99}$/)
const cssColor = z
  .string()
  .max(80)
  .refine((v) => !!parsePaint(v), 'Use hex, rgb(), rgba() or transparent')
export function tokenHex(color, opacity) {
  const percent = parseFloat(opacity)
  return (
    '#' +
    color.toUpperCase() +
    (percent === 100
      ? ''
      : Math.round((percent * 255) / 100)
          .toString(16)
          .padStart(2, '0')
          .toUpperCase())
  )
}
export const createColors = z
  .array(z.object({ name: cssName, type: z.literal('color'), value: cssColor }).strict())
  .min(1)
  .max(50)
export const updateColors = z
  .array(
    z
      .object({
        name: cssName,
        newName: cssName.optional(),
        value: cssColor.optional(),
        delete: z.literal(false).optional(),
      })
      .strict()
      .refine((t) => t.value !== undefined || !!t.newName, 'Provide a newName or color value'),
  )
  .min(1)
  .max(50)

function check(ok, reason) {
  if (!ok) throw Error(reason)
}
const full = (s) => (s.startsWith('--') ? s : '--' + s)
const list = (b) => b.tokens.map((t) => [t.rowKey, t.name]).sort((a, b) => a[0].localeCompare(b[0]))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const clearPanel = (b) => b.theme && !b.colorEditor && !b.tokenDialog && !b.createOptions.length
function unique(rows) {
  return new Set(rows).size === rows.length
}
function stable(p, j) {
  check(
    p.file === j.file &&
      p.page === j.page &&
      !p.fields.name &&
      !p.fields.pageName &&
      !p.comments &&
      !p.pageMenu &&
      (!p.components.menuOpen ||
        (j.mode === 'create' && ['menu', 'create'].includes(j.step) && p.panels.creationMenu)) &&
      !p.resourceTitle?.editing &&
      p.node?.textInEditor == null &&
      !p.node?.editorParts,
    'File, page or active editor changed',
  )
}
function ready(b) {
  check(
    clearPanel(b) &&
      b.tokenCount === b.tokens.length &&
      unique(b.tokens.map((t) => t.rowKey)) &&
      unique(b.tokens.map((t) => full(t.name))),
    'Inspect the complete Theme list with unique names and closed menus',
  )
}
function row(b, t) {
  const rows = b.tokens.filter((r) => r.rowKey === t.key && full(r.name) === t.name)
  check(rows.length === 1, 'Token row changed')
  return rows[0]
}
function editor(b, t, staging = false) {
  const e = b.colorEditor
  check(
    e && !b.createOptions.length && b.tokens.filter((r) => r.rowKey === t.key).length === 1,
    'Expected a single Color editor on the selected row',
  )
  const opacity = staging && /^\d{1,3}$/.test(e.opacity) ? e.opacity + '%' : e.opacity
  check(
    /^\d{1,3}(?:\.\d+)?%$/.test(opacity) &&
      parseFloat(opacity) <= 100 &&
      Number.isInteger(e.opacityIndex) &&
      unique([e.name.index, e.color.index, e.opacityIndex]),
    'Missing or ambiguous Color opacity',
  )
  return {
    name: e.name.value,
    color: e.color.value.toUpperCase(),
    opacity: parseFloat(opacity) + '%',
  }
}
function build(j, b) {
  ready(b)
  j.rows = list(b)
  const entries =
    j.mode === 'inspect'
      ? b.tokens
          .filter((t) => !j.query.namePattern || glob(j.query.namePattern, full(t.name)))
          .map((t) => ({ name: full(t.name) }))
      : j.entries
  const old = b.tokens.map((t) => full(t.name))
  const final = entries.map((t) => t.newName ?? t.name)
  check(unique(entries.map((t) => t.name)) && unique(final), 'Repeated target or destination name')
  j.targets = entries.map((t) => {
    const existing = b.tokens.find((v) => full(v.name) === t.name)
    if (j.mode === 'create') check(!existing, 'Token already exists: ' + t.name)
    else check(existing, 'Token is not visible: ' + t.name)
    if (t.newName && t.name !== t.newName)
      check(!old.includes(t.newName), 'Choose an unused token name')
    const paint = t.value && parsePaint(t.value)
    return {
      ...t,
      value: paint?.fill,
      alpha: paint?.fillOpacity,
      key: existing?.rowKey,
      original: t.name,
    }
  })
  check(j.targets.length <= 100, 'Narrow the token name pattern')
  next(j)
}
function next(j) {
  j.step =
    j.index === j.targets.length
      ? j.restore
        ? 'design'
        : 'done'
      : j.mode === 'create'
        ? 'menu'
        : 'open'
}
function describe(j) {
  const t = j.targets?.[j.index]
  return {
    mode: j.mode,
    finished: false,
    jobId: j.id,
    index: j.index,
    total: j.targets?.length ?? j.entries?.length,
    target: t && {
      name: t.original,
      newName: t.newName,
      value: t.value && tokenHex(t.value, t.alpha ?? 100),
      opacity: t.value && (t.alpha ?? 100) + '%',
    },
    before: j.current,
    results: j.results,
    ...(j.step === 'create'
      ? {
          warning:
            'This step immediately adds a shared Color token. Cancelling later does not remove it.',
        }
      : {}),
    ...(j.step.startsWith('stage_')
      ? { warning: 'Editing this token can change every layer using it.' }
      : {}),
    next: j.step,
    continueWith: {
      jobId: j.id,
      operation: j.step,
      revision: j.revision,
      file: j.file,
      page: j.page,
    },
  }
}
function settle(j, b, t) {
  const now = editor(b, t)
  check(full(now.name) === t.name, 'The opened token name differs from the target')
  if (j.mode === 'inspect') {
    j.current = now
    j.step = 'dismiss'
    return
  }
  if (t.value && t.alpha == null && j.mode === 'update')
    check(
      now.opacity === '100%',
      'For a translucent token supply an explicit alpha, including FF for opaque',
    )
  j.current = now
  j.desired = {
    name: (t.newName ?? t.original).slice(2),
    color: t.value ?? now.color,
    opacity: t.value ? (t.alpha ?? 100) + '%' : now.opacity,
  }
  j.changed = !same(now, j.desired)
  advance(j)
}
function advance(j) {
  if (j.current.name !== j.desired.name) j.step = 'stage_name'
  else if (j.current.color !== j.desired.color) j.step = 'stage_color'
  else if (j.current.opacity !== j.desired.opacity) j.step = 'stage_opacity'
  else j.step = j.changed || j.mode === 'create' ? 'close' : 'dismiss'
}
function finish(j) {
  const result = {
    finished: true,
    verified: true,
    mode: j.mode,
    results: j.results,
    fileId: j.file,
    pageId: j.page,
    restoredDesign: j.restore,
  }
  if (j.mode === 'inspect')
    return {
      ...result,
      ...formatTokens(j.results, j.query.format),
      complete: false,
      scope: 'Inspected visible Color rows only. Values were read one dialog at a time.',
    }
  return {
    ...result,
    applied: j.results.some((r) => r.result !== 'unchanged'),
    persisted: false,
    scope: 'Reopened desktop values only. Cloud persistence is unknown.',
  }
}
export function formatTokens(tokens, format) {
  const result = { tokens }
  if (format === 'css' || format === 'tailwind') {
    const tw = format === 'tailwind',
      names = new Set()
    const rules = tokens.map((t) => {
      const key = tw && !t.name.startsWith('--color-') ? '--color-' + t.name.slice(2) : t.name
      check(!names.has(key), 'Names collide in this output format. Inspect JSON first.')
      names.add(key)
      return '  ' + key + ': ' + t.value + ';'
    })
    result[format] = (tw ? '@theme' : ':root') + ' {\n' + rules.join('\n') + '\n}'
  }
  return result
}

export function registerTokenSteps({ tool, guard, act, sky, read, tokenView }) {
  let job
  async function begin(mode, a) {
    check(!job, 'Finish or cancel the current token operation')
    const p = await read()
    return prepare(mode, a, p)
  }
  function prepare(mode, a, p) {
    check(!job, 'Finish or cancel the current token operation')
    check(a.fileId === p.file && p.page, 'Check the active fileId and page')
    const b = p.panels
    const j = {
      mode,
      id: randomUUID(),
      file: p.file,
      page: p.page,
      revision: p.revision,
      index: 0,
      results: [],
      restore: !b.theme,
      entries: a.tokens,
      query: a,
    }
    stable(p, j)
    if (b.theme) build(j, b)
    else {
      check(
        b.tabs.Theme &&
          !p.components.visible &&
          !b.fontPicker &&
          !p.exportSettings?.choices?.length,
        'Start in Design or Theme',
      )
      j.step = 'theme'
    }
    if (j.step === 'done') return { ...p, ...finish(j) }
    job = j
    return { ...p, prepared: true, applied: false, ...describe(j) }
  }
  tool(
    'cancel_tokens',
    'Forget a pending token operation. Does not undo any creation, staging or commit. Inspect any open editor.',
    { jobId: z.string().uuid() },
    (a) => {
      check(job && a.jobId === job.id, 'Review the current token operation')
      const j = job
      job = undefined
      return {
        cancelled: true,
        results: j.results,
        mayHaveApplied: !!j.wrote,
        previousStepsRetained: true,
      }
    },
  )
  tool(
    'continue_tokens',
    'One reviewed Theme step. Check the displayed token and color before staging. Only the create operation requires confirmName with the full CSS variable name. No automatic retry or rollback.',
    {
      ...guard,
      jobId: z.string().uuid(),
      operation: z.enum([
        'theme',
        'menu',
        'create',
        'open',
        'stage_name',
        'commit_name',
        'stage_color',
        'commit_color',
        'stage_opacity',
        'commit_opacity',
        'close',
        'reopen',
        'dismiss',
        'design',
      ]),
      confirmName: cssName.optional(),
    },
    async (a) => {
      const j = job
      check(
        j &&
          a.jobId === j.id &&
          a.file === j.file &&
          a.page === j.page &&
          a.revision === j.revision &&
          a.operation === j.step,
        'Review the current Theme operation',
      )
      const t = j.targets?.[j.index],
        op = j.step,
        field = op.split('_')[1]
      check(
        op === 'create' ? a.confirmName === t.original : a.confirmName === undefined,
        'Confirm the exact new CSS variable name only at creation',
      )
      job = undefined
      const r = await act(a, (window, p) => {
        stable(p, j)
        const b = p.panels
        const click = (i) => {
          check(Number.isInteger(i), 'Missing token control')
          return sky.click({ window, element_index: i })
        }
        if (op === 'theme') {
          check(!b.theme, 'Theme already open')
          return click(b.tabs.Theme)
        }
        if (['menu', 'open', 'reopen', 'design'].includes(op)) {
          ready(b)
          check(same(j.rows, list(b)), 'Theme list changed')
          if (op === 'menu') return click(b.createButton)
          if (op === 'design') return click(b.tabs.Design)
          return click(row(b, t).index)
        }
        if (op === 'create') {
          const choices = b.createOptions.filter((v) => v.kind === 'Color')
          check(
            !b.tokenDialog &&
              b.creationMenu === j.menu &&
              choices.length === 1 &&
              same(j.rows, list(b)) &&
              choices[0].index === j.button,
            'Creation menu changed',
          )
          j.wrote = true
          return click(j.button)
        }
        check(same(editor(b, t, op === 'commit_opacity'), j.current), 'Color editor changed')
        if (op.startsWith('stage_')) {
          j.wrote = true
          return sky.set_value({
            window,
            element_index:
              field === 'opacity' ? b.colorEditor.opacityIndex : b.colorEditor[field].index,
            value: field === 'opacity' ? j.desired.opacity.slice(0, -1) : j.desired[field],
          })
        }
        return sky.press_key({ window, key: op.startsWith('commit_') ? 'Tab' : 'Escape' })
      })
      const p = r.after,
        b = p.panels
      try {
        stable(p, j)
        if (op === 'theme') build(j, b)
        else if (op === 'design') {
          check(!b.theme && b.tabs.Design && !p.components.visible, 'Design panel not restored')
          j.step = 'done'
        } else if (op === 'menu') {
          const choices = b.createOptions.filter((v) => v.kind === 'Color')
          check(
            b.creationMenu && choices.length === 1 && !b.tokenDialog && same(j.rows, list(b)),
            'No unique Color command',
          )
          j.button = choices[0].index
          j.menu = b.creationMenu
          j.step = 'create'
        } else if (op === 'create') {
          const added = b.tokens.filter((v) => !j.rows.some(([key]) => key === v.rowKey))
          check(
            added.length === 1 &&
              same(
                list(b).filter(([key]) => key !== added[0].rowKey),
                j.rows,
              ),
            'New token row is ambiguous',
          )
          t.key = added[0].rowKey
          t.name = full(added[0].name)
          settle(j, b, t)
        } else if (op === 'open') {
          check(same(list(b), j.rows), 'Token list changed while opening')
          settle(j, b, t)
          if (j.mode === 'inspect') {
            const view = tokenView(p, j.query)
            const found = view.tokens.find((v) => v.rowKey === t.key)
            if (found) j.results.push(found)
            else
              check(
                j.query.types && !j.query.types.includes('color'),
                'No unique readable Color value',
              )
          }
        } else if (op.startsWith('stage_') || op.startsWith('commit_')) {
          const now = editor(b, t, op === 'stage_opacity')
          check(
            same(now, { ...j.current, [field]: j.desired[field] }),
            'Staged name, color or opacity differs',
          )
          j.current = now
          if (op.startsWith('stage_')) j.step = 'commit_' + field
          else advance(j)
        } else if (op === 'close') {
          ready(b)
          t.name = t.newName ?? t.original
          row(b, t)
          check(
            same(
              list(b).filter(([key]) => key !== t.key),
              j.rows.filter(([key]) => key !== t.key),
            ),
            'Other tokens changed during editing',
          )
          j.rows = list(b)
          j.step = 'reopen'
        } else if (op === 'reopen') {
          check(
            same(j.rows, list(b)) && same(editor(b, t), j.desired),
            'Reopened value does not match the requested token',
          )
          j.current = j.desired
          j.step = 'dismiss'
        } else {
          ready(b)
          check(same(j.rows, list(b)), 'Token list changed after closing')
          if (j.mode !== 'inspect')
            j.results.push({
              name: t.original,
              newName: t.newName,
              value: tokenHex(j.desired.color, j.desired.opacity),
              opacity: j.desired.opacity,
              result: j.mode === 'create' ? 'created' : j.changed ? 'updated' : 'unchanged',
            })
          j.index++
          j.current = undefined
          next(j)
        }
        if (j.step === 'done') return { ...r, ...finish(j) }
        j.revision = p.revision
        job = j
        return { ...r, ...describe(j) }
      } catch (err) {
        return {
          ...r,
          stopped: true,
          finished: false,
          verified: false,
          reason: err.message,
          results: j.results,
          mayHaveApplied: !!j.wrote,
          warning: 'Inspect Theme before proceeding. Changes already made are not rolled back.',
        }
      }
    },
  )
  return { begin, prepare }
}
