import test from 'node:test'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'
import {
  fontDirectories,
  familyNames,
  matchFamilies,
  readFontFaces,
} from '../src/design/local-fonts.mjs'

// One small synthetic face, including a localized family and a variable axis.
// Collections intentionally share absolute table offsets.
function fixture(collection = false) {
  const start = collection ? 20 : 0
  const b = Buffer.alloc(480)
  const word = (i, n) => b.writeUInt16BE(n, i)
  const long = (i, n) => b.writeUInt32BE(n, i)
  if (collection) {
    b.write('ttcf')
    long(4, 65536)
    long(8, 2)
    long(12, start)
    long(16, 84)
  }
  const records = [
    [1, 1033, 'Demo Narrow'],
    [16, 1033, 'Demo'],
    [16, 2052, '示例'],
    [17, 1033, 'Italic'],
  ]
  const dataStart = 6 + 12 * records.length
  word(150 + 2, records.length)
  word(150 + 4, dataStart)
  let size = 0
  for (const [i, [id, language, name]] of records.entries()) {
    const r = 156 + 12 * i
    word(r, 3)
    word(r + 2, 1)
    word(r + 4, language)
    word(r + 6, id)
    const value = Buffer.from(name, 'utf16le').swap16()
    word(r + 8, value.length)
    word(r + 10, size)
    value.copy(b, 150 + dataStart + size)
    size += value.length
  }
  word(300, 4)
  word(304, 450)
  word(306, 3)
  word(362, 1)
  word(370, 1)
  word(374, 16)
  word(378, 1)
  word(380, 20)
  b.write('wght', 386)
  long(390, 200 * 65536)
  long(394, 450 * 65536)
  long(398, 800 * 65536)
  for (const off of collection ? [start, 84] : [start]) {
    long(off, 65536)
    word(off + 4, 3)
    for (const [i, [key, pos, len]] of [
      ['name', 150, dataStart + size],
      ['OS/2', 300, 64],
      ['fvar', 370, 36],
    ].entries()) {
      const d = off + 12 + 16 * i
      b.write(key, d)
      long(d + 8, pos)
      long(d + 12, len)
    }
  }
  return b
}
const parse = (b) =>
  readFontFaces(async (off, len) => {
    if (off + len > b.length) throw Error('Short file')
    return b.subarray(off, off + len)
  })
test('OpenType localizes names, preserves widths and axes, and deduplicates TTC faces', async () => {
  for (const collection of [true, false]) {
    const faces = await parse(fixture(collection))
    assert.equal(faces.length, collection ? 2 : 1)
    const f = matchFamilies(['demo', '示例', 'Demo Narrow', 'absent', '__proto__'], faces)
    assert.deepEqual(f.demo, f['示例'])
    assert.deepEqual(f.demo, f['Demo Narrow'])
    assert.equal(f.demo.styles.length, 1)
    assert.equal(f.demo.styles[0].name, 'Italic')
    assert.deepEqual(f.demo.groups, [
      {
        italic: true,
        oblique: false,
        widthClass: 3,
        weights: [450],
        axes: [{ tag: 'wght', min: 200, default: 450, max: 800, hidden: false }],
      },
    ])
    assert.equal(f.absent.available, false)
    assert.equal(f.__proto__.available, false)
  }
})
test('variable fonts retain named coordinates and reject out-of-range instances', async () => {
  const b = fixture()
  b.writeUInt32BE(44, 56)
  b.writeUInt16BE(1, 382)
  b.writeUInt16BE(8, 384)
  b.writeUInt16BE(17, 406)
  b.writeInt32BE(700 * 65536, 410)
  const [face] = await parse(b)
  assert.equal(face.instances[0].name, 'Italic')
  assert.deepEqual(face.instances[0].coordinates, { wght: 700 })
  b.writeInt32BE(900 * 65536, 410)
  await assert.rejects(parse(b), /Invalid/)
})
test('invalid names, directory lengths and axis ranges are rejected without scanning arbitrary paths', async () => {
  for (const value of [[], ['  '], ['x\ny'], ['x'.repeat(121)], Array(51).fill('x')])
    assert.throws(() => familyNames.parse(value))
  for (const [offset, value] of [
    [4, 300],
    [152, 4097],
    [306, 0],
    [380, 14],
    [390, 950],
  ]) {
    const b = fixture()
    b.writeUInt16BE(value, offset)
    await assert.rejects(parse(b), /Invalid/)
  }
  const short = fixture().subarray(0, 190)
  await assert.rejects(parse(short), /Short file/)
  assert.deepEqual(await parse(Buffer.alloc(14)), [])
})
test('desktop family lookups require the active file, support the legacy visible picker and never click', async (t) => {
  const window = { app: 'C:\\Paper.exe' }
  const sky = {
    get_window_state: async () => ({
      window,
      accessibility: {
        tree: [
          '1 document (文档) Paper Value: https://app.paper.design/file/demo/p1 ID: RootWebArea',
          '2 group (组) ID: root',
          '3 text field (编辑) Search font styles Description: filter',
          '4 list item (列表项) (selectable) Bold ID: b',
        ].join('\n'),
      },
    }),
  }
  const d = await openDesktop(sky, window)
  t.after(() => d.close())
  const lookup = (args) => d.call('get_font_family_info', args)
  assert.equal((await lookup({})).panels.fontStyles[0].name, 'Bold')
  await assert.rejects(lookup({ fileId: 'demo' }), /both/)
  await assert.rejects(lookup({ familyNames: ['Arial'] }), /both/)
  await assert.rejects(
    lookup({ fileId: 'another', familyNames: ['Arial'] }),
    /requested Paper file/,
  )
  const r = await lookup({ fileId: 'demo', familyNames: ['PaperMissingFont1234567'] })
  assert.deepEqual(Object.keys(r.fontsPerFamily), ['PaperMissingFont1234567'])
  assert.equal(r.fileUsage, 'unknown')
  assert.equal(r.remoteFonts, 'not queried')
  assert.equal(r.fontsPerFamily.PaperMissingFont1234567.available, false)
  assert.ok(!JSON.stringify(r).includes('Windows\\Fonts'))
})

test('font lookup chooses platform-specific roots', () => {
  const mac = fontDirectories('darwin', '/test', {})
  assert.ok(mac.includes('/System/Library/Fonts'))
  assert.ok(mac.at(-1).replaceAll('\\', '/').endsWith('/test/Library/Fonts'))
  const linux = fontDirectories('linux', '/test', { XDG_DATA_HOME: '/example' })
  assert.ok(linux.includes('/usr/share/fonts'))
  assert.ok(linux.at(-1).replaceAll('\\', '/').endsWith('/example/fonts'))
  assert.equal(fontDirectories('win32', '/example', {}).length, 2)
  assert.deepEqual(fontDirectories('unknown', '/test', {}), [])
})
