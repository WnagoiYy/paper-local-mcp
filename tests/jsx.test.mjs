import { openLocal, invoke } from '../client.mjs'
import { paperExport } from '../src/server/jsx.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
test('Paper export only accepts a single static return', () => {
  const sample =
    '/**\n * from Paper\n * https://app.paper.design/file/example/page/node\n */\nexport default function () {return (<div>Hello</div>)}'
  assert.equal(paperExport(sample).jsx, '<div>Hello</div>')
  assert.throws(() => paperExport('unrelated clipboard'))
  assert.throws(() => paperExport(sample.replace('return', 'fn();return')))
})
test('offline JSX, review, fix and readback', async () => {
  const c = await openLocal({ PAPER_LOCAL_OFFLINE: '1', PAPER_LOCAL_DB: ':memory:' })
  const call = (name, args) => invoke(c, name, args)
  try {
    assert.equal((await call('connection_status')).liveTools, 0)
    await assert.rejects(call('get_basic_info', { backend: 'paper' }))
    const board = await call('create_artboard', {
      name: '检测',
      styles: { width: '320px', height: '50px', backgroundColor: '#ffffff', overflow: 'hidden' },
    })
    const write = (jsx) =>
      call('write_jsx', { targetNodeId: board.id, mode: 'insert-children', jsx })
    for (const s of [
      '<div>{process.exit(1)}</div>',
      '<img src="file:///test"/>',
      '<div style={{background:"url(https://example.com)"}}/>',
      '<div {...props}/>',
      '<div onClick="bad"/>',
    ])
      await assert.rejects(write(s))
    const { nodes } = await write(
      '<><div layerName="标题" style={{color:"#eeeeee",fontSize:10,lineHeight:"8px",height:90,flexShrink:0}}>测 &amp; 试</div><div>正文</div></>',
    )
    assert.equal(nodes[0].name, '标题')
    assert.equal(nodes[0].text, '测 & 试')
    const fonts = await call('get_font_family_info', {
      familyNames: ['Arial', 'PaperMissingFont1234567'],
    })
    assert.ok(fonts.fontsPerFamily.Arial.available)
    assert.ok(fonts.fontsPerFamily.Arial.matchedLocalName)
    assert.equal(fonts.fontsPerFamily.PaperMissingFont1234567.directNameMatch, false)
    assert.ok(Array.isArray(fonts.fontsPerFamily.Arial.groups))
    assert.deepEqual(fonts.fontsPerFamily.PaperMissingFont1234567.styles, [])
    assert.equal(fonts.fontsPerFamily.PaperMissingFont1234567.available, false)
    const measured = await call('get_computed_styles', { nodeIds: [nodes[0].id, board.id] })
    assert.equal(measured.styles[board.id].width, '320px')
    assert.equal(measured.styles[nodes[0].id].fontSize, '10px')
    const review = async () => {
      const res = await c.callTool({ name: 'review_design', arguments: { nodeId: board.id } })
      assert.equal(res.content[1]?.type, 'image', res.content[0].text)
      return JSON.parse(res.content[0].text).issues.map((i) => i.kind)
    }
    const issues = await review()
    console.log('review before', issues)
    for (const kind of ['low-contrast', 'small-type', 'line-height', 'vertical-overflow'])
      assert.ok(issues.includes(kind))
    await call('update_styles', {
      updates: [
        { nodeIds: [board.id], styles: { height: 'fit-content' } },
        { nodeIds: [nodes[0].id], styles: { fontSize: 18, lineHeight: '24px', color: '#142A20' } },
      ],
    })
    assert.deepEqual(await review(), [])
    const { jsx } = await call('get_jsx', { nodeId: nodes[0].id })
    assert.equal((await write(jsx)).nodes[0].text, '测 & 试')
    const real = '<div layer-name="Morning"><span>日出 06:52</span></div>'
    assert.match(JSON.stringify(await write(real)), /日出 06:52/)
    assert.equal((await call('connection_status')).officialRequests, 0)
  } finally {
    await c.close()
  }
})
