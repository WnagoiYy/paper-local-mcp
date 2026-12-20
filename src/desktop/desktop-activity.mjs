import { z } from 'zod'
import { idSchema, nodeId } from '../design/node-id.mjs'

// Session markers shared only by desktop clients using the same host object.
// These are advisory. They do not lock any layer or change the Paper document.
const hosts = new WeakMap()
const ttl = 5 * 60 * 1000
function edited(name, data) {
  if (!data.finished || data.stopped) return []
  if (name === 'continue_artboard' && data.verifiedNameAndFields) return [data.nodeId]
  if (name === 'continue_insert') {
    if (data.verifiedStructure) return data.rootNodeIds ?? [data.rootNodeId]
    if (data.verifiedInline || data.verifiedLines || data.verifiedTypography)
      return data.snapshot?.nodes?.map((n) => n.id) ?? []
  }
  if (!data.verified) return []
  switch (name) {
    case 'continue_styles':
      return data.verifiedNodes.filter((n) => n.changes.length).map((n) => n.nodeId)
    case 'continue_text_content':
      return data.nodes?.filter((n) => n.changed).map((n) => n.nodeId) ?? []
    case 'continue_layers':
      return data.operation === 'delete_nodes' ? [] : data.nodes.map((n) => n.id)
    case 'continue_overrides':
      return data.results.filter((n) => n.override === 'cleared').map((n) => n.nodeId)
    case 'continue_shader_batch':
      return data.results.filter((n) => n.unchanged === false).map((n) => n.nodeId)
    default:
      return []
  }
}

export function desktopActivity(host, now = Date.now) {
  if (!hosts.has(host)) hosts.set(host, new Map())
  const group = hosts.get(host),
    own = new Map(),
    owner = Symbol()
  function prune() {
    const time = now()
    for (const [session, rows] of group) {
      for (const [id, record] of rows) if (record.expiresAt <= time) rows.delete(id)
      if (!rows.size) group.delete(session)
    }
  }
  function record(name, d) {
    const p = d.after
    if (!p?.page || !p.file || !p.layers?.length || !d.finished) return
    const ids = edited(name, d).filter((id) => idSchema.safeParse(id).success)
    if (!ids.length) return
    prune()
    const expiresAt = now() + ttl
    for (const id of ids) own.set(id, { nodeId: id, fileId: p.file, pageId: p.page, expiresAt })
    group.set(owner, own)
  }
  function list(p) {
    prune()
    const rows = []
    if (p.file && p.page && p.layers?.length) {
      const signature = nodeId(p, 0, 'scope').split('.')[3]
      for (const [session, records] of group)
        for (const r of records.values()) {
          if (r.fileId === p.file && r.pageId === p.page && r.nodeId.endsWith('.' + signature))
            rows.push({ ...r, mine: session === owner })
        }
    }
    return { scope: 'local-desktop-host', paperUpdated: false, rows }
  }
  function finish({ fileId, nodeIds }) {
    prune()
    const ids = nodeIds ? new Set(nodeIds) : null
    const released = [],
      remaining = []
    for (const [id, item] of own) {
      if (item.fileId !== fileId) continue
      if (ids && !ids.has(id)) remaining.push(id)
      else {
        own.delete(id)
        released.push(id)
      }
    }
    if (!own.size) group.delete(owner)
    return { fileId, scope: 'local-desktop-host', paperUpdated: false, released, remaining }
  }
  function register(tool, plain) {
    tool(
      'finish_working_on_nodes',
      'Release this session’s local work indicators in fileId, optionally limited to nodeIds. get_basic_info shows markers shared by clients in this host. No Paper collaboration indicators, input or document changes.',
      { fileId: plain, nodeIds: z.array(idSchema).min(1).max(1000).optional() },
      finish,
    )
  }
  return {
    record,
    list,
    finish,
    register,
    close: () => {
      group.delete(owner)
      own.clear()
    },
  }
}
