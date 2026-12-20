import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { designServer } from './src/windows/windows-design.mjs'
const args = process.argv.slice(2)
const background = args.includes('--background-read')
if (background && args.length !== 1)
  throw Error('--background-read is read-only and must be used alone')
if (
  !background &&
  args.some((arg) => !['--allow-styles', '--windows-text', '--read-text'].includes(arg))
)
  throw Error('Use --background-read alone or supported foreground options')
const textWritable = args.includes('--windows-text')
if (textWritable && args.includes('--read-text'))
  throw Error('Choose --read-text or --windows-text')
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Requires x64 Windows')
const dotnet = join(process.env.ProgramFiles, 'dotnet', 'dotnet.exe')
const dll = fileURLToPath(
  new URL(
    './native/windows-design/bin/Release/net8.0-windows/PaperLocal.Design.dll',
    import.meta.url,
  ),
)
if (!existsSync(dotnet) || !existsSync(dll)) throw Error('Run npm run build:windows-design first')
function send(request) {
  if (args.includes('--allow-styles') && request.op === 'inspect')
    request = { ...request, op: 'inspectGeometry' }
  if (background && !['inspect', 'listVisible', 'captureVisible'].includes(request.op))
    throw Error('Background mode is read-only')
  return new Promise((resolve, reject) => {
    const fail = () =>
      reject(
        Error(
          background
            ? 'Cannot verify a unique visible Paper window and active design tab'
            : 'Unable to verify foreground Paper design',
        ),
      )
    const child = execFile(
      dotnet,
      [dll],
      { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, out) => {
        if (err) return fail()
        try {
          const answer = JSON.parse(out)
          if (answer.status === 'unverified') return fail()
          resolve(answer)
        } catch {
          fail()
        }
      },
    )
    child.stdin.on('error', fail)
    child.stdin.end(
      JSON.stringify(
        background && request.op !== 'captureVisible'
          ? {
              op: request.op === 'inspect' ? 'inspectVisible' : 'listVisible',
              fileId: request.fileId,
            }
          : request,
      ) + '\n',
    )
  })
}
const textAdapter =
  textWritable || args.includes('--read-text')
    ? (await import('./src/windows/windows-text.mjs')).windowsAdapter()
    : undefined
await designServer(send, {
  background,
  writable: args.includes('--allow-styles'),
  textAdapter,
  textWritable,
}).connect(new StdioServerTransport())
