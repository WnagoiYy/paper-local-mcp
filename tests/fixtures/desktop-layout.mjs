import { parseExpression } from '@babel/parser'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

// Read only static JSON attributes and literal text from the generated JSX.
// No generated code is evaluated in Node or in the browser.
export async function verifyDesktopLayout(markup, parent) {
  const source = markup.jsx
  function unpack(node) {
    if (node.type === 'JSXExpressionContainer')
      return JSON.parse(source.slice(node.expression.start, node.expression.end))
    const tag = node.openingElement.name.name
    assert.ok(['div', 'span'].includes(tag))
    const data = { tag, children: node.children.map(unpack) }
    for (const a of node.openingElement.attributes) {
      assert.ok(['id', 'style'].includes(a.name.name))
      data[a.name.name] = unpack(a.value)
    }
    return data
  }
  const tree = unpack(parseExpression(source, { plugins: ['jsx'] }))
  const browser = await chromium.launch({ headless: true, channel: 'msedge' })
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
    const boxes = await page.evaluate(
      ({ tree, factor }) => {
        function build(item) {
          if (typeof item === 'string') return document.createTextNode(item)
          const el = document.createElement(item.tag)
          el.id = item.id
          Object.assign(el.style, item.style)
          for (const child of item.children) el.append(build(child))
          return el
        }
        const root = build(tree)
        root.style.transformOrigin = '0 0'
        root.style.transform = 'scale(' + factor + ')'
        document.body.append(root)
        const ref = root.getBoundingClientRect()
        return Object.fromEntries(
          [root, ...root.querySelectorAll('[id]')].map((el) => {
            const r = el.getBoundingClientRect()
            return [el.id, [r.x - ref.x, r.y - ref.y, r.width, r.height]]
          }),
        )
      },
      { tree, factor: markup.layout.scale.screenPixelsPerCssPixel },
    )
    let count = 0,
      maxError = 0
    function compare(n) {
      if (!markup.layout.unmeasuredNodeIds.includes(n.id) && n.screenBounds) {
        assert.ok(boxes[n.id], 'Missing rendered element')
        const { x, y, width, height } = n.screenBounds
        const expected = [x - parent.screenBounds.x, y - parent.screenBounds.y, width, height]
        for (const [i, v] of boxes[n.id].entries())
          maxError = Math.max(maxError, Math.abs(v - expected[i]))
        count++
      }
      for (const child of n.children ?? []) compare(child)
    }
    compare(parent)
    assert.ok(count > 0)
    assert.ok(maxError <= 1, 'Screen layout deviation: ' + maxError)
    return { count, maxError }
  } finally {
    await browser.close()
  }
}
