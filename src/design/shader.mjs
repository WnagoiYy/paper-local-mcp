import { z } from 'zod'

// The native numeric field shows percentages, the adjacent slider exposes a ratio.
// Names and ranges follow https://shaders.paper.design/static-mesh-gradient .
const spec = {
  scale: ['Scale', '%', 0.01, 10],
  positions: ['Positions', '', 0, 100],
  waveX: ['Horizontal wave', '%', 0, 1],
  waveXShift: ['Horizontal wave shift', '%', 0, 1],
  waveY: ['Vertical wave', '%', 0, 1],
  waveYShift: ['Vertical wave shift', '%', 0, 1],
  mixing: ['Mixing', '%', 0, 1],
  rotation: ['Rotation', '°', -360, 360],
  offsetX: ['Offset X', '%', -1, 1],
  offsetY: ['Offset Y', '%', -1, 1],
}
// Portable exports retain the values, never native field handles.
export const inspectedShader = z
  .object({
    type: z.literal('StaticMeshGradient'),
    editing: z.array(z.string()).length(0),
    props: z
      .object({
        ...Object.fromEntries(Object.keys(spec).map((k) => [k, z.number().finite()])),
        colors: z
          .array(z.string().regex(/^#[\da-f]{6}(?:[\da-f]{2})?$/i))
          .min(1)
          .max(10),
      })
      .strict(),
  })
  .strict()
const label = (l) => l?.match(/^\d+ text \([^)]*\) (.+)$/)?.[1]
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const fieldRE =
  /^(\d+) text field \([^)]*\) \(settable, string\) (.+?) Value: (-?\d+(?:\.\d+)?)([%°]?)(?: ID: \S+)?$/
const slideRE = /^\d+ slider \([^)]*\) \(settable, float\) Value: (-?\d+(?:\.\d+)?)(?: ID: \S+)?$/
const colorRE =
  /^(\d+) combo box \([^)]*\) \(settable, string\) Value: ([\dA-Fa-f]{6})(?: ID: \S+)?$/
const alphaRE =
  /^\d+ combo box \([^)]*\) \(settable, string\) Color opacity Value: (\d+(?:\.\d+)?)%(?: ID: \S+)?$/
export function shaderPanel(lines) {
  const start = lines.findLastIndex((l) => /^\d+ combo box .* Opacity Value: /.test(l))
  if (start < 0) return
  const rows = lines.slice(start + 1)
  const sections = ['Presets', 'Parameters', 'Transform', 'Foreground', 'Fill'].map((s) =>
    rows.findIndex((l) => label(l) === s),
  )
  if (sections.some((i, k) => i < 0 || (k > 0 && i <= sections[k - 1]))) return
  const [, params, transform, fg, fill] = sections
  const fields = {},
    props = {},
    editing = []
  for (const [name, [title, unit]] of Object.entries(spec)) {
    const hits = rows
      .slice(params + 1, fg)
      .flatMap((l, k) => (label(l) === title ? [params + 1 + k] : []))
    const i = hits[0]
    if (hits.length !== 1 || i > transform !== ['rotation', 'offsetX', 'offsetY'].includes(name))
      return
    const slide = rows[i + 2]?.match(slideRE),
      input = rows[i + 3]?.match(fieldRE)
    if (!slide || !input || input[2] !== title || (input[4] && input[4] !== unit)) return
    const ratio = unit === '%' ? 100 : 1
    const raw = Number(slide[1])
    const v = Number(input[3]) / ratio
    if (!Number.isFinite(v) || !Number.isFinite(raw)) return
    const settled = unit === input[4] && Math.abs(v - raw) < 0.00001
    fields[name] = { index: +input[1], display: input[3] + input[4], unit, slider: raw }
    if (!settled) editing.push(name)
    props[name] = settled ? v : raw
  }
  const palette = rows.slice(fg + 1, fill)
  const colors = palette.map((l) => l.match(colorRE)).filter(Boolean)
  const alphas = palette.map((l) => l.match(alphaRE)).filter(Boolean)
  if (
    colors.length < 1 ||
    colors.length > 10 ||
    colors.length !== alphas.length ||
    alphas.some((a) => +a[1] > 100) ||
    palette.filter((l) => /^\d+ combo box /.test(l)).length !== colors.length * 2
  )
    return
  props.colors = colors.map(
    (c, i) =>
      '#' +
      c[2].toUpperCase() +
      (+alphas[i][1] === 100
        ? ''
        : Math.round((+alphas[i][1] * 255) / 100)
            .toString(16)
            .padStart(2, '0')
            .toUpperCase()),
  )
  fields.colors = colors.map((c, i) => ({ index: +c[1], opacity: +alphas[i][1], display: c[2] }))
  return { type: 'StaticMeshGradient', props, fields, editing, partial: true }
}

export function shaderJSX(p) {
  const shader = p.node.shader
  if (shader.editing.length) throw Error('Finish editing the shader and read it again')
  const dimensions = Object.fromEntries(
    ['width', 'height']
      .filter((k) => /^\d+(\.\d+)?$/.test(p.props[k]))
      .map((k) => [k, Number(p.props[k])]),
  )
  const values = { ...dimensions, ...shader.props }
  const attrs = Object.entries(values)
    .map(([k, v]) => k + '={' + JSON.stringify(v) + '}')
    .join(' ')
  return {
    jsx:
      "import { StaticMeshGradient } from '@paper-design/shaders-react';\n<StaticMeshGradient " +
      attrs +
      ' />',
    partial: true,
    coverage:
      'Visible shader props and numeric dimensions only. Grain, external styles, constraints and hidden settings are omitted.',
  }
}

export function planShader(shader, patch) {
  if (shader?.type !== 'StaticMeshGradient' || shader.editing.length)
    throw Error('Check the Static Mesh Gradient inspector and finish any active field')
  const ops = []
  for (const [name, v] of Object.entries(patch)) {
    if (name === 'colors') {
      if (!Array.isArray(v) || v.length !== shader.props.colors.length)
        throw Error('Keep the same number of foreground colors')
      for (const [i, c] of v.entries()) {
        const prev = shader.props.colors[i],
          field = shader.fields?.colors[i]
        if (typeof c !== 'string') throw Error('Use a hex color')
        if (c.toUpperCase() === prev) continue
        if (!/^#[\da-f]{6}$/i.test(c) || (field ? field.opacity !== 100 : prev.length !== 7))
          throw Error('Only existing opaque six-digit hex colors can change')
        ops.push({ name, i, from: prev, to: c.toUpperCase(), input: c.slice(1).toUpperCase() })
      }
      continue
    }
    if (!Object.hasOwn(spec, name)) throw Error('Unsupported shader property ' + name)
    const [, unit, min, max] = spec[name]
    if (!Number.isFinite(v) || v < min || v > max)
      throw Error('Invalid ' + name + ' range: ' + min + ' to ' + max)
    const display = v * (unit === '%' ? 100 : 1)
    if (Math.abs(display - Math.round(display)) > 1e-7)
      throw Error('Use whole displayed units for ' + name)
    if (shader.props[name] !== v)
      ops.push({ name, from: shader.props[name], to: v, input: String(Math.round(display)) })
  }
  return ops
}

const identity = (p) =>
  JSON.stringify([p.file, p.page, p.addressHint, p.layers, p.props, p.node?.shader?.type])
export const shaderField = (s, op) =>
  op.name === 'colors' ? s.fields.colors[op.i] : s.fields[op.name]
const field = shaderField
export function expected(props, op) {
  const next = structuredClone(props)
  if (op.name === 'colors') next.colors[op.i] = op.to
  else next[op.name] = op.to
  return next
}

export function shaderRunner({ refs, act, sky }) {
  let pending
  return async (a, init) => {
    if (a.fileId !== undefined && a.fileId !== a.file)
      throw Error('File ID does not match the selected document')
    const prior = pending
    pending = undefined
    let job, op, stage
    const result = await act(a, (window, p) => {
      if (init) {
        const [change] = a.updates
        refs.requireNode(p, change.nodeIds[0])
        const ops = planShader(p.node?.shader, change.props)
        if (!ops.length) throw Error('No changed shader props')
        job = { key: identity(p), ops, values: p.node.shader.props, done: [], phase: 'stage' }
      } else {
        if (!prior || prior.revision !== a.revision || prior.phase !== a.phase)
          throw Error('No current shader edit at that revision and phase')
        job = prior
      }
      if (job.key !== identity(p) || p.fields.name || p.fields.pageName || p.components.menuOpen)
        throw Error('Check the shader selection again')
      op = job.ops[0]
      stage = job.phase === 'stage'
      const s = p.node.shader
      if (stage) {
        if (s.editing.length || !equal(s.props, job.values))
          throw Error('Inspector changed before input')
        return sky.set_value({ window, element_index: field(s, op).index, value: op.input })
      }
      if (field(s, op).display.toUpperCase() !== op.input || !equal(s, job.staged))
        throw Error('Staged value or inspector changed')
      return sky.press_key({ window, key: 'Return' })
    })
    const p = result.after,
      s = p.node?.shader
    const stop = () => ({
      ...result,
      verified: false,
      committed: job.done,
      warning:
        'Unexpected inspector change. Check the selection, input and values. Do not automatically retry.',
    })
    if (
      identity(p) !== job.key ||
      !s ||
      p.fields.name ||
      p.fields.pageName ||
      p.components.menuOpen
    )
      return stop()
    const desired = expected(job.values, op)
    if (stage) {
      if (field(s, op).display.toUpperCase() !== op.input || s.editing.some((n) => n !== op.name))
        return stop()
      const normalized = structuredClone(s.props)
      if (op.name === 'colors') normalized.colors[op.i] = op.from
      else normalized[op.name] = op.from
      if (!equal(normalized, job.values)) return stop()
      job.staged = s
      job.phase = 'commit'
    } else {
      if (s.editing.length || !equal(s.props, desired)) return stop()
      job.values = s.props
      job.done.push(job.ops.shift())
      job.phase = 'stage'
    }
    if (job.ops.length) pending = { ...job, revision: p.revision }
    return {
      ...result,
      verified: !pending,
      committed: job.done,
      staged: stage ? op : undefined,
      next: pending
        ? { tool: 'continue_props', phase: pending.phase, change: pending.ops[0] }
        : null,
    }
  }
}
