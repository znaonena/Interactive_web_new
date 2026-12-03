import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { brotliCompress, gzip, constants } from 'node:zlib'
import { promisify } from 'node:util'

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)
const extensions = new Set(['.html', '.js', '.css', '.svg', '.wasm', '.task', '.tflite'])

async function filesIn(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(entry => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? filesIn(path) : [path]
  }))
  return nested.flat()
}

let originalBytes = 0
let brotliBytes = 0
let compressedCount = 0
for (const path of await filesIn('dist')) {
  if (!extensions.has(extname(path))) continue
  const input = await readFile(path)
  if (input.length < 4096) continue
  const [br, gz] = await Promise.all([
    brotli(input, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
    gzipAsync(input, { level: 6 }),
  ])
  if (br.length >= input.length * .95 && gz.length >= input.length * .95) continue
  originalBytes += input.length
  brotliBytes += Math.min(br.length, input.length)
  compressedCount++
  if (br.length < input.length * .95) await writeFile(`${path}.br`, br)
  if (gz.length < input.length * .95) await writeFile(`${path}.gz`, gz)
}
console.log(`Precompressed ${compressedCount} assets: ${(originalBytes / 1048576).toFixed(1)} MB → ${(brotliBytes / 1048576).toFixed(1)} MB (Brotli)`)
