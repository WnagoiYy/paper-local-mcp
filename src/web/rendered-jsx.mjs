import { z } from 'zod'
import { observedJSX } from '../export/observed-markup.mjs'
import { exportNodeModule } from '../export/node-module.mjs'
import { webAssetUrl } from '../export/fill-image.mjs'
import { spansSchema, exportRuns, inlineBody } from './inline-export.mjs'

const nodeId = z.string().regex(/^[\w.@%\[\]-]{1,256}$/)
const keys = new Set(
  'display position left top width height boxSizing padding margin border borderRadius backgroundColor color opacity overflow transform transformOrigin boxShadow flexDirection flexWrap flexGrow flexShrink alignItems alignSelf justifyContent gap rowGap columnGap fontFamily fontSize fontWeight fontStyle lineHeight letterSpacing textAlign whiteSpace textDecoration'.split(
    ' ',
  ),
)
for (const name of [
  'backgroundPosition',
  'backgroundSize',
  'backgroundRepeat',
  'backgroundOrigin',
  'backgroundClip',
])
  keys.add(name)
const row = z
  .object({
    id: nodeId,
    parentId: nodeId.nullable(),
    name: z.string().max(200),
    text: z.string().max(16384).optional(),
    spans: spansSchema.optional(),
    inlineOmitted: z.boolean().optional(),
    asset: z.boolean(),
    imageUrl: z.string().max(400).optional(),
    style: z.record(z.string().max(512)),
  })
  .strict()

// The extension sends data only. Rebuild the tree locally without accepting markup,
// arbitrary component references, CSS URLs or code from the paired page.
export function renderedJSX(packet, args, react, linkPublicImages = false) {
  const { fileId, pageId, rows } = z
    .object({ fileId: z.string(), pageId: z.string(), rows: z.array(row).min(1).max(200) })
    .parse(packet)
  if (
    fileId !== args.fileId ||
    (args.pageId && pageId !== args.pageId) ||
    rows[0].id !== args.nodeId
  )
    throw Error('Wrong export target')
  const tree = new Map(),
    omittedInlineStyleNodes = [],
    linkedImageNodes = [],
    assets = []
  for (const item of rows) {
    const parent = tree.get(item.parentId)
    if (
      tree.has(item.id) ||
      (tree.size === 0 ? item.parentId !== null : !parent || parent.text !== undefined)
    )
      throw Error('Invalid export hierarchy')
    const style = {}
    for (const [k, v] of Object.entries(item.style)) {
      if (!keys.has(k) || /[;{}<>\\]|(?:url|image-set|expression)\s*\(/i.test(v))
        throw Error('Unsupported style in rendered subtree')
      style[k] = v
    }
    if (item.imageUrl) {
      if (!linkPublicImages) throw Error('Image links are only available in public page mode')
      const url = webAssetUrl(item.imageUrl, fileId)
      style.backgroundImage = 'url("' + url + '")'
      linkedImageNodes.push(item.id)
    }
    if (!parent && !args.includeRootPositioning) {
      delete style.left
      delete style.top
      style.position = 'relative'
    }
    if (item.asset) assets.push(item.id)
    if (item.text?.includes('\n') && ['normal', 'nowrap'].includes(style.whiteSpace))
      style.whiteSpace = style.whiteSpace === 'nowrap' ? 'pre' : 'pre-wrap'
    if (item.inlineOmitted) omittedInlineStyleNodes.push(item.id)
    const n = {
      id: item.id,
      row: { type: item.text === undefined ? 'unknown' : 'text', name: item.name || item.id },
      style,
      props: {},
      text: item.text,
      textRuns: item.spans && !item.inlineOmitted ? exportRuns(item.text, item.spans) : undefined,
      children: [],
    }
    tree.set(item.id, n)
    parent?.children.push(n)
  }
  const root = tree.get(args.nodeId)
  const result = react
    ? exportNodeModule(root, args.styles)
    : observedJSX(root, { styles: args.styles, layerNames: false })
  return {
    ...result,
    fileId,
    pageId,
    nodeId: args.nodeId,
    complete: false,
    omittedInlineStyleNodes,
    ...(!react &&
      root.textRuns?.length && { innerHtml: inlineBody(root.text, root.textRuns, root.style) }),
    omittedAssetNodes: assets,
    linkedImageNodes,
    coverage:
      'Rendered marked nodes and computed CSS only. Unmarked wrappers, media, vector paths, components, font files and unmounted descendants may be missing.',
  }
}
