import { openLocal, invoke } from '../client.mjs'
import { PDFDocument } from 'pdf-lib'
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import assert from 'node:assert/strict'
test('local tokens, lookup and real export files with official route disabled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-output-'))
  const c = await openLocal({
    PAPER_LOCAL_DB: ':memory:',
    PAPER_EXPORT_DIR: dir,
    PAPER_CLI: join(dir, 'missing.exe'),
  })
  const call = (name, args = {}) => invoke(c, name, args)
  const files = []
  try {
    const status = await call('connection_status')
    assert.equal(status.independent, true)
    assert.equal(status.reason, 'disabled')
    assert.ok(
      !(await c.listTools()).tools.some((t) =>
        ['import_selection', 'prepare_replace'].includes(t.name),
      ),
    )
    await assert.rejects(call('finish_working_on_nodes', { copy: true }))
    await assert.rejects(call('get_basic_info', { backend: 'paper' }))
    const { id } = await call('create_artboard', {
      name: '涧',
      styles: { width: '320px', height: '160px', backgroundColor: 'var(--lake)' },
    })
    await call('create_tokens', { tokens: [{ name: 'lake', type: 'color', value: '#123456' }] })
    await call('set_tokens', { tokens: [{ name: 'lake', newName: 'lake-blue', value: '#18365D' }] })
    assert.match((await call('get_tokens', { format: 'css' })).css, /--lake-blue:#18365D/)
    assert.equal((await call('find_nodes', { namePattern: '涧' })).nodes[0].id, id)
    const styles = await call('get_computed_styles', { nodeIds: [id] })
    assert.match(styles.styles[id].backgroundColor, /24, 54, 93/)
    const outputs = await call('export', {
      nodes: { [id]: [{ format: 'png', scale: '2x' }, { format: 'jpg' }] },
    })
    files.push(...outputs.files.map((x) => x.path))
    assert.equal(readFileSync(files[0]).readUInt32BE(16), 640)
    assert.equal(readFileSync(files[1]).readUInt16BE(0), 0xffd8)
    const other = await call('create_artboard', {
      name: '溪',
      styles: { width: '100px', height: '200px' },
    })
    const pdf = await call('export_combined_pdf', { nodeIds: [id, other.id] })
    files.push(pdf.path)
    const doc = await PDFDocument.load(readFileSync(pdf.path))
    assert.equal(doc.getPageCount(), 2)
    assert.ok(doc.getPage(0).getWidth() > doc.getPage(1).getWidth())
    assert.equal((await call('connection_status')).officialRequests, 0)
  } finally {
    await c.close()
    for (const path of files) {
      assert.equal(dirname(path), dir)
      unlinkSync(path)
    }
    if (files.length === 3) rmdirSync(dir)
  }
})
