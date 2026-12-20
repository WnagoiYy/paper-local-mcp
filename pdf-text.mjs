import { PDFDocument, PDFName, decodePDFRawStream } from 'pdf-lib'

// Only the Identity-H subset produced by the tested Paper desktop PDF exporter.
// Reject unfamiliar operators inside text objects instead of assigning false geometry.
const key = PDFName.of
const dataOf = (stream) => {
  const bytes = decodePDFRawStream(stream).decode()
  if (bytes.length > 8 * 1024 * 1024) throw Error('PDF stream too large')
  return Buffer.from(bytes).toString('latin1')
}
const utf16 = (hex) => Buffer.from(hex, 'hex').swap16().toString('utf16le')
export function unicodeMap(cmap) {
  const result = new Map()
  for (const [, part] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, a, b] of part.matchAll(/<([\da-f]{4})>\s*<([\da-f]+)>/gi)) {
      if (b.length % 4 === 0) result.set(parseInt(a, 16), utf16(b))
    }
  }
  let budget = 65536
  for (const [, part] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, a, b, c] of part.matchAll(/<([\da-f]{4})>\s*<([\da-f]{4})>\s*<([\da-f]{4})>/gi)) {
      for (let n = parseInt(a, 16); n <= parseInt(b, 16); n++) {
        if (--budget < 0) throw Error('Oversized character map')
        result.set(n, String.fromCharCode(parseInt(c, 16) + n - parseInt(a, 16)))
      }
    }
  }
  return result
}
const mult = ([a, b, c, d, e, f], [u, v, w, x, y, z]) => [
  a * u + c * v,
  b * u + d * v,
  a * w + c * x,
  b * w + d * x,
  a * y + c * z + e,
  b * y + d * z + f,
]
const round = (n) => Math.round(n * 100) / 100
export async function pdfText(data) {
  const doc = await PDFDocument.load(data)
  if (doc.getPageCount() !== 1) throw Error('Export a single layer as PDF')
  const page = doc.getPage(0),
    fonts = new Map(),
    resources = page.node.Resources().lookup(key('Font'))
  if (!resources) throw Error('No text fonts in this export')
  for (const [name, ref] of resources.entries()) {
    const f = doc.context.lookup(ref)
    if (f.get(key('Encoding'))?.toString() !== '/Identity-H' || !f.get(key('ToUnicode'))) continue
    fonts.set(name.toString(), {
      family: f
        .get(key('BaseFont'))
        ?.decodeText()
        .replace(/^[A-Z]{6}\+/, ''),
      map: unicodeMap(dataOf(f.lookup(key('ToUnicode')))),
    })
  }
  const stream = dataOf(page.node.Contents())
  const stack = [],
    runs = []
  let g = { matrix: [1, 0, 0, 1, 0, 0], color: '#000000' },
    run = null,
    skipped = 0,
    operands = []
  if (/\b(?:BI|ID|EI)\b/.test(stream)) throw Error('Inline images not supported')
  for (const token of stream.match(/<[^>]*>|\([^)]*\)|\S+/g) ?? []) {
    if (/^[-+.\d/(<\[]/.test(token)) {
      operands.push(token)
      continue
    }
    const args = operands
    operands = []
    const nums = args.map(Number)
    if (token === 'q') stack.push({ ...g })
    if (token === 'Q') g = stack.pop() ?? g
    if (token === 'cm' && nums.length === 6) g.matrix = mult(g.matrix, nums)
    if (token === 'rg' && nums.length === 3)
      g.color =
        '#' +
        nums
          .map((x) =>
            Math.round(x * 255)
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')
          .toUpperCase()
    if (token === 'BT') {
      run = { text: '', valid: true }
      continue
    }
    if (!run) continue
    if (token === 'Tf') {
      if (run.text) run.valid = false
      run.font = fonts.get(args[0])
      run.size = nums[1]
    } else if (token === 'Tm') {
      if (run.text || nums.length !== 6) run.valid = false
      run.tm = mult(g.matrix, nums)
    } else if (token === 'Tj') {
      if (!run.font || !/^<(?:[a-f\d]{4})+>$/i.test(args[0])) {
        run.valid = false
        continue
      }
      for (const hex of args[0].slice(1, -1).match(/.{4}/g)) {
        const ch = run.font.map.get(parseInt(hex, 16))
        if (ch === undefined) run.valid = false
        else run.text += ch
      }
    } else if (token === 'Td') {
      if (!run.text || nums[1] !== 0) run.valid = false
    } else if (token === 'ET') {
      const [a, b, c, d, x, y] = run.tm ?? []
      if (
        run.valid &&
        run.text &&
        a > 0 &&
        d > 0 &&
        !b &&
        !c &&
        [x, y, run.size].every(Number.isFinite)
      ) {
        runs.push({
          text: run.text,
          x: round(x / 0.75),
          baselineY: round((page.getHeight() - y) / 0.75),
          fontSize: round((d * run.size) / 0.75),
          pdfFont: run.font.family,
          color: g.color,
        })
      } else skipped++
      run = null
    } else run.valid = false
  }
  if (!runs.length)
    throw Error('No supported text runs. Export may be rasterized or use another PDF encoding.')
  return { runs, skipped }
}

export async function pdfJsx(data, props) {
  const { runs, skipped } = await pdfText(data)
  const container = { position: 'relative' }
  for (const k of ['width', 'height', 'borderRadius'])
    if (/^\d+(?:\.\d+)?$/.test(props[k])) container[k] = Number(props[k])
  if (props.fill && !props.fontSize) container.backgroundColor = '#' + props.fill
  const children = runs.map((r) => {
    const style = {
      position: 'absolute',
      whiteSpace: 'pre',
      left: r.x,
      top: round(r.baselineY - r.fontSize),
      fontSize: r.fontSize,
      lineHeight: 1,
      color: r.color,
    }
    if (/^MicrosoftYaHeiUI(?:-Bold)?$/.test(r.pdfFont))
      style.fontFamily = 'Microsoft YaHei UI, sans-serif'
    if (r.pdfFont?.endsWith('-Bold')) style.fontWeight = 700
    return (
      '  <span style={' +
      JSON.stringify(style) +
      '}>{' +
      JSON.stringify(r.text).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e') +
      '}</span>'
    )
  })
  return {
    partial: true,
    source: 'Paper PDF text runs',
    runs,
    skipped,
    jsx: ['<div style={' + JSON.stringify(container) + '}>', ...children, '</div>'].join('\n'),
    limitations:
      'Flat text only. Top uses approximate font ascent. PDF fonts can be fallbacks. No original IDs, layout, images or vector paths.',
  }
}
