import { createHash } from 'node:crypto'

const digest = (text) =>
  createHash('sha256').update(text.replace(/\r\n?/g, '\n').replaceAll('\u00a0', ' ')).digest('hex')
const key = ({ fileId, pageId }, nodeId) => JSON.stringify([fileId, pageId, nodeId])

export function textReadback(now = Date.now) {
  const recent = new Map()
  function prune() {
    for (const [id, item] of recent) if (item.until <= now()) recent.delete(id)
  }
  return {
    record(documentId, result) {
      prune()
      const id = key(result, result.nodeId)
      recent.delete(id)
      if (recent.size >= 50) recent.delete(recent.keys().next().value)
      recent.set(id, {
        documentId,
        expected: digest(result.text),
        styles: result.textStyles,
        inline: result.textStyles && result.inlineStyles,
        until: now() + 900000,
      })
    },
    compare(documentId, result) {
      prune()
      for (const node of result.nodes ?? []) {
        const item = recent.get(key(result, node.id))
        if (!item) continue
        const available =
          node.editing === false &&
          node.textTruncated === false &&
          typeof node.textContent === 'string' &&
          (!item.styles || !!node.textStyles)
        node[item.styles ? 'styleReadback' : 'writeReadback'] = {
          observation: node.editing
            ? 'editor-active'
            : !available
              ? 'unavailable'
              : documentId === item.documentId
                ? 'same-document'
                : 'new-document',
          matches: available
            ? digest(node.textContent) === item.expected &&
              (!item.inline || JSON.stringify(item.inline) === JSON.stringify(node.inlineStyles)) &&
              (!item.styles ||
                Object.entries(item.styles).every(([k, v]) => node.textStyles[k] === v))
            : null,
          cloudSaveVerified: false,
        }
      }
    },
  }
}
