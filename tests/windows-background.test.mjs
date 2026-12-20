import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { designServer } from '../src/windows/windows-design.mjs'
import { invoke } from '../client.mjs'
import { parse } from '@babel/parser'
import { verifyDesktopLayout } from './fixtures/desktop-layout.mjs'

test('background inspection cannot register mutation or text adapters', () => {
  for (const opt of [{ writable: true }, { textAdapter: {} }, { textWritable: true }])
    assert.throws(() => designServer(() => {}, { background: true, ...opt }), /read-only/)
})

test(
  'inspect mounted Paper tabs without focus or writes',
  { skip: process.env.PAPER_DESKTOP_TEST !== '1' || process.platform !== 'win32', timeout: 240000 },
  async (t) => {
    const client = new Client({ name: 'paper-local-background-test', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          fileURLToPath(new URL('../windows-design-server.mjs', import.meta.url)),
          '--background-read',
        ],
      }),
    )
    t.after(() => client.close())
    const names = (await client.listTools()).tools.map((x) => x.name)
    assert.ok(names.includes('get_screenshot'))
    assert.ok(!names.includes('update_styles') && !names.includes('set_text_content'))
    const call = (name, args) => invoke(client, name, args)
    const active = await call('get_basic_info')
    const { files } = await call('list_resources')
    assert.ok(files.some((f) => f.fileId === active.fileId && f.pageId === active.pageId))
    let rows = 0
    for (const { fileId, pageId } of files.slice(0, 5)) {
      if (files.filter((f) => f.fileId === fileId).length !== 1) continue
      const target = { fileId, pageId }
      const info = await call('get_basic_info', target)
      assert.equal(info.writable, false)
      assert.equal(info.background, true)
      if (info.canvasRoots?.length) {
        const nodeIds = info.canvasRoots.slice(0, 10).map((n) => n.nodeId)
        const { parents } = await call('get_children', { fileId, nodeIds })
        const { summaries } = await call('get_tree_summary', {
          fileId,
          nodeIds,
          depth: info.canvasNodeCount <= 500 ? 10 : 2,
        })
        assert.deepEqual(
          parents.map((n) => n.children.map((c) => c.id)),
          summaries.map((n) => n.children.map((c) => c.id)),
        )
        for (const parent of parents)
          for (const child of parent.children) assert.equal(child.parentId, parent.id)
        const hits = await call('find_nodes', { fileId, textValue: '*' })
        if (hits.nodes.length) {
          const [leaf] = hits.nodes
          const check = await call('get_node_info', { fileId, nodeIds: [leaf.id] })
          assert.equal(check.nodes[0].textContent, leaf.textContent)
          if (info.canvasTypographyCount) {
            const styled = hits.nodes.find((n) => n.styles?.fontFamily)
            assert.ok(styled)
            const read = await call('get_computed_styles', { fileId, nodeIds: [styled.id] })
            assert.deepEqual(read.nodes[0].styles, styled.styles)
            assert.deepEqual(read.nodes[0].screenBounds, styled.screenBounds)
            const family = await call('find_nodes', {
              fileId,
              filters: [{ styleName: 'fontFamily', styleValue: styled.styles.fontFamily }],
            })
            assert.ok(family.total > 0)
            const font = styled.styles.fontFamily
            assert.ok(info.fontFamilies.includes(font) || info.fontFamiliesTruncated)
            const report = await call('get_font_family_info', { fileId, familyNames: [font] })
            assert.equal(report.observedFamilies[font].fragmentCount, family.total)
            assert.equal(typeof report.fontsPerFamily[font].available, 'boolean')
            const branch = { fileId, nodeId: nodeIds[0] }
            const markup = await call('get_jsx', branch)
            const component = await call('export_jsx', branch)
            assert.ok(markup.count >= parents[0].children.length + 1)
            assert.equal(markup.count, component.count)
            parse(component.code, { sourceType: 'module', plugins: ['jsx'] })
            assert.deepEqual(component.layout, markup.layout)
            if (info.canvasScale && parents[0].estimatedBounds) {
              assert.equal(markup.layout.mode, 'estimated')
              const comparison = await verifyDesktopLayout(markup, summaries[0])
              console.log(
                'Measured boxes',
                markup.layout.measured,
                'compared',
                comparison.count,
                'max pixel deviation',
                comparison.maxError,
              )
            }
            console.log(
              'Typography',
              info.canvasTypographyCount,
              'bounds',
              info.canvasBoundsCount,
              'family matches',
              family.total,
              'JSX elements',
              markup.count,
            )
          }
        }
        console.log(
          'Canvas elements',
          info.canvasNodeCount,
          'direct children',
          parents.map((n) => n.children.length),
          'text fragments',
          hits.total,
        )
      }
      const selection = await call('get_selection', target)
      assert.equal(selection.fileId, fileId)
      assert.equal(selection.pageId, pageId)
      if (selection.nodeIds.length) {
        const args = { fileId, nodeIds: selection.nodeIds }
        const [selected] = selection.nodes
        const [node] = (await call('get_node_info', args)).nodes
        assert.equal(node.nodeId, selected.id)
        assert.equal(node.name, selected.name)
        assert.deepEqual(node.props, selected.props)
        const [css] = (await call('get_computed_styles', args)).nodes
        if (node.props.flexDirection)
          assert.equal(css.styles.flexDirection, node.props.flexDirection)
        if (node.isInstance) assert.ok(node.instanceLabel)
        if (selection.canvasCandidate && selection.hierarchySource === 'unknown') {
          const match = selection.canvasCandidate
          assert.equal(match.identityVerified, false)
          assert.equal(match.readOnly, true)
          const [parent] = (await call('get_children', args)).parents
          const [summary] = (await call('get_tree_summary', { ...args, depth: 2 })).summaries
          const [direct] = (await call('get_children', { fileId, nodeIds: [match.nodeId] })).parents
          assert.deepEqual(parent, direct)
          assert.equal(summary.id, match.nodeId)
          assert.equal(parent.children.length, match.observedChildCount)
          const scoped = await call('find_nodes', { fileId, nodeId: selected.id, textValue: '*' })
          const branch = await call('find_nodes', { fileId, nodeId: match.nodeId, textValue: '*' })
          assert.equal(scoped.selectionId, selected.id)
          assert.deepEqual(scoped.nodes, branch.nodes)
          assert.equal(scoped.total, branch.total)
          console.log('Selection text fragments', scoped.total)
          if (
            !node.props.fontSize &&
            match.observedChildCount &&
            selection.canvasNodeCount <= 500
          ) {
            const request = { fileId, nodeId: selected.id, includeCanvasCandidate: true }
            const markup = await call('get_jsx', request)
            const react = await call('export_jsx', request)
            assert.deepEqual(markup.canvasCandidate, match)
            assert.equal(react.count, markup.count)
            assert.ok(markup.count > match.observedChildCount)
            parse(react.code, { sourceType: 'module', plugins: ['jsx'] })
            const comparison = await verifyDesktopLayout(markup, summary)
            console.log(
              'Combined selection export',
              markup.count,
              'compared',
              comparison.count,
              'max pixel deviation',
              comparison.maxError,
            )
          }
          console.log('Selection geometry checks', match.checks, 'children', parent.children.length)
        }
        console.log(
          'Selected inspector fields',
          Object.keys(node.props).length,
          'instance',
          !!node.isInstance,
        )
      }
      await assert.rejects(
        call('get_basic_info', { fileId, pageId: pageId === 'other' ? 'other2' : 'other' }),
        /mismatch/,
      )
      const found = await call('find_nodes', { ...target, namePattern: '*' })
      if (!info.visibleLayers.length) continue
      // Layout rendering can outlast the earlier get_basic_info row references.
      const nodeIds = found.nodes.map((n) => n.nodeId)
      assert.equal(nodeIds.length, info.visibleLayers.length)
      assert.ok(found.total >= nodeIds.length)
      const result = await call('get_node_info', { fileId, nodeIds })
      assert.deepEqual(
        result.nodes.map((n) => n.name),
        info.visibleLayerNames.slice(0, 100),
      )
      rows += result.nodes.length
      if (info.hierarchySource === 'unknown') {
        for (const method of ['get_children', 'get_tree_summary'])
          await assert.rejects(
            call(method, { fileId, nodeIds: [nodeIds[0]] }),
            /Hierarchy unavailable/,
          )
      }
    }
    assert.equal((await call('get_basic_info')).fileId, active.fileId)
    console.log('Mounted design tabs', files.length, 'verified rows', rows)
  },
)
