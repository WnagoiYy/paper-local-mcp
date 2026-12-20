import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { designServer } from './src/windows/windows-design.mjs'
const args = process.argv.slice(2)
if (args.some((arg) => !['--allow-styles', '--windows-text', '--read-text'].includes(arg)))
  throw Error('Only --allow-styles, --read-text and --windows-text are supported')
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
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('Unable to verify foreground Paper design'))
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
    child.stdin.end(JSON.stringify(request) + '\n')
  })
}
const textAdapter =
  textWritable || args.includes('--read-text')
    ? (await import('./src/windows/windows-text.mjs')).windowsAdapter()
    : undefined
await designServer(send, {
  writable: args.includes('--allow-styles'),
  textAdapter,
  textWritable,
}).connect(new StdioServerTransport())
