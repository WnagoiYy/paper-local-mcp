import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
export async function openLocal(env = {}) {
  const c = new Client({ name: 'paper-local-check', version: '2.0.0' })
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
      env: { ...process.env, ...env },
    }),
  )
  return c
}
export async function invoke(c, name, args = {}) {
  const result = await c.callTool({ name, arguments: args })
  if (result.isError)
    throw Error(
      result.content
        .map((b) => b.text)
        .join(' ')
        .slice(0, 400),
    )
  return result.content
    .map((b) => {
      if (b.type === 'image') return Buffer.from(b.data, 'base64')
      try {
        return JSON.parse(b.text)
      } catch {
        return b.text
      }
    })
    .at(-1)
}

// Pin calls to this import, even when another inspection replaces it.
export async function importInspection(client, packet) {
  const info = await invoke(client, 'desktop_import', { packet })
  const { fileId, inspectionId } = info
  return {
    info,
    read(name, args = {}) {
      if (
        ![
          'get_basic_info',
          'get_node_info',
          'get_children',
          'get_computed_styles',
          'get_tree_summary',
          'get_jsx',
          'export_jsx',
          'find_nodes',
        ].includes(name)
      )
        throw Error('Use an inspection read tool')
      return invoke(client, name, { ...args, fileId, inspectionId })
    },
    prepare(name, items) {
      if (name === 'write_jsx' || name === 'write_html')
        return invoke(client, name, { ...items, fileId, inspectionId, prepareOnly: true })
      const key = new Map([
        ['update_styles', 'updates'],
        ['set_text_content', 'updates'],
        ['rename_nodes', 'updates'],
        ['duplicate_nodes', 'nodes'],
        ['move_nodes', 'moves'],
        ['delete_nodes', 'nodeIds'],
        ['reset_overrides', 'nodeIds'],
        ['update_props', 'updates'],
      ]).get(name)
      if (!key) throw Error('Unsupported inspection edit')
      return invoke(client, name, { fileId, inspectionId, prepareOnly: true, [key]: items })
    },
    forget: () => invoke(client, 'desktop_forget', { inspectionId }),
  }
}
