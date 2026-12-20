import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { openDesktop } from '../desktop.mjs'

// A local snapshot of the public names and top-level arguments. No Paper
// client, app or document is needed to inspect the in-memory tool catalogue.
export async function toolCoverage(stdioTools) {
  const load = (name) => readFileSync(new URL('../docs/' + name, import.meta.url), 'utf8')
  const spec = JSON.parse(load('tool-contract.json'))
  const rows = load('COVERAGE.md')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('| ' + String.fromCharCode(96)))
    .map((l) =>
      l
        .split('|')
        .slice(1, 3)
        .map((v) => v.trim()),
    )
  const labels = Object.fromEntries(rows.map(([n, label]) => [n.slice(1, -1), label]))
  assert.equal(rows.length, 49)
  assert.deepEqual(Object.keys(labels).sort(), Object.keys(spec).sort())
  const desktop = await openDesktop({}, { app: 'C:\\Fixture\\Paper.exe' })
  try {
    const listing = await desktop.client.listTools()
    assert.equal(listing.nextCursor, undefined)
    const summarize = (tools) => {
      const byName = new Map(tools.map((t) => [t.name, t.inputSchema]))
      const missing = [],
        needsAdapter = {}
      let matching = 0
      for (const [name, keys] of Object.entries(spec)) {
        const schema = byName.get(name)
        if (!schema) {
          missing.push(name)
          continue
        }
        const names = keys.map((k) => k.replace(/\?$/, ''))
        const absent = names.filter((k) => !Object.hasOwn(schema.properties ?? {}, k))
        const extraRequired = (schema.required ?? []).filter((k) => !keys.includes(k))
        if (absent.length || extraRequired.length) needsAdapter[name] = { absent, extraRequired }
        else matching++
      }
      return {
        registered: Object.keys(spec).length - missing.length,
        matchingTopLevel: matching,
        missing,
        needsAdapter,
      }
    }
    const host = summarize(listing.tools),
      local = summarize(stdioTools)
    const neither = host.missing.filter((n) => local.missing.includes(n))
    const unimplemented = Object.keys(labels).filter((n) => labels[n] === '未接入')
    assert.deepEqual(
      neither.sort(),
      unimplemented.sort(),
      'Review coverage when tools are added or removed',
    )
    return {
      desktop: host,
      stdio: local,
      neither,
      scope:
        'Tool names and top-level argument presence only. No type, execution or result equivalence implied.',
    }
  } finally {
    await desktop.close()
  }
}
