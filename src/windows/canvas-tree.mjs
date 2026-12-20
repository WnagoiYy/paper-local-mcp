import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { glob } from '../design/node-search.mjs'

export const canvasId = z.string().regex(/^wc1\.[0-9a-f-]{36}$/)
export const canvasIds = z.array(canvasId).min(1).max(100)
const entries = z
  .array(
    z.object({
      key: z.string().min(1).max(512),
      parent: z.number().int().nonnegative().nullable(),
      role: z.enum(['Group', 'Text', 'Image']),
      text: z.string().max(16384).nullable(),
      offscreen: z.boolean(),
    }),
  )
  .max(8192)
const scope =
  'Read-only desktop accessibility tree. Groups and text fragments may differ from Paper design nodes.'
export function canvasTree(now) {
  const sessions = new Map()
  function catalog(s, refresh = false) {
    const { fileId, pageId } = s.data
    const prior = sessions.get(fileId)
    if (!s.canvas) {
      sessions.delete(fileId)
      return
    }
    const digest = createHash('sha256')
      .update(JSON.stringify([s.view.session, pageId, s.canvas]))
      .digest('hex')
    if (prior && prior.digest === digest && prior.until > now()) return prior
    sessions.delete(fileId)
    if (!refresh) return
    const list = entries.parse(s.canvas)
    const seen = new Set(),
      byId = new Map(),
      roots = [],
      nodes = []
    for (const [i, e] of list.entries()) {
      if (
        seen.has(e.key) ||
        (e.parent !== null && e.parent >= i) ||
        (e.role === 'Text') !== (e.text !== null)
      )
        throw Error('Invalid canvas structure')
      seen.add(e.key)
      const parent = nodes[e.parent]
      const id = 'wc1.' + randomUUID()
      const node = {
        id,
        nodeId: id,
        parentId: parent?.id ?? null,
        role: e.role,
        offscreen: e.offscreen,
        readOnly: true,
        children: [],
        ...(e.text !== null && { textContent: e.text }),
      }
      nodes.push(node)
      byId.set(id, node)
      ;(parent ? parent.children : roots).push(node)
    }
    const batch = { fileId, pageId, digest, byId, nodes, roots, until: now() + 45000 }
    if (sessions.size >= 5) sessions.delete(sessions.keys().next().value)
    sessions.set(fileId, batch)
    return batch
  }
  function describe(node) {
    const { children, ...data } = node
    return { ...data, observedChildCount: children.length }
  }
  function info(s) {
    const b = catalog(s, true)
    if (!b) return { canvasAvailable: false }
    return {
      canvasAvailable: true,
      canvasRoots: b.roots.slice(0, 100).map(describe),
      canvasRootCount: b.roots.length,
      canvasNodeCount: b.nodes.length,
      canvasExpiresAt: b.until,
      canvasScope: scope,
    }
  }
  function read(s, a, method) {
    const b = catalog(s, method === 'find_nodes' && !a.nodeId)
    if (!b || a.fileId !== b.fileId || (a.pageId && a.pageId !== b.pageId))
      throw Error('Canvas unavailable or changed. Read get_basic_info again.')
    const get = (id) => {
      const n = b.byId.get(id)
      if (!n) throw Error('Unknown canvas reference. Read get_basic_info again.')
      return n
    }
    const base = { fileId: b.fileId, pageId: b.pageId, complete: false, scope, expiresAt: b.until }
    if (method === 'find_nodes') {
      if (
        a.filters?.length ||
        a.componentId !== undefined ||
        a.namePattern !== undefined ||
        a.textValue === undefined
      )
        throw Error('Canvas search accepts textValue only')
      const all = a.nodeId ? [get(a.nodeId)] : [...b.roots],
        matches = []
      for (const node of all) {
        all.push(...node.children)
        if (node.role === 'Text' && glob(a.textValue, node.textContent))
          matches.push(describe(node))
      }
      return {
        ...base,
        nodes: matches.slice(0, 100),
        total: matches.length,
        truncated: matches.length > 100,
      }
    }
    const targets = a.nodeIds.map(get)
    if (method === 'get_node_info') return { ...base, nodes: targets.map(describe) }
    const summary = method === 'get_tree_summary'
    let remaining = 500
    function visit(n, depth) {
      if (--remaining < 0) throw Error('Request fewer canvas nodes or a smaller depth')
      return {
        ...describe(n),
        ...(depth
          ? { children: n.children.map((c) => visit(c, depth - 1)) }
          : { depthLimited: !!n.children.length }),
      }
    }
    return {
      ...base,
      [summary ? 'summaries' : 'parents']: targets.map((n) =>
        visit(n, summary ? (a.depth ?? 3) : 1),
      ),
    }
  }
  return { info, read }
}
