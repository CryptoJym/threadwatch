/** Build a private, offline copy from a validated aggregate snapshot. */
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
process.umask(0o077)
const [source, output] = process.argv.slice(2).map((p) => resolve(p))
if (!source || !output) throw new Error('Provide snapshot directory and private destination')
const doc = JSON.parse(await readFile(join(source, 'result.json'), 'utf8'))
if (doc.schema !== 1 || doc.spans?.length !== 4 || !doc.releases?.length) throw new Error('Incomplete snapshot')
await mkdir(output, { mode: 0o700, recursive: true })
const read = (name) => readFile(join('dist/public/threads', name))
let css = String(await read('impact/report.css'))
for (const f of ['jakarta.woff2', 'mono.woff2'])
  css = css.replaceAll('../' + f, 'data:font/woff2;base64,' + (await read(f)).toString('base64'))
const app = String(await read('impact/report.js')).replace(/<\/script/gi, '<\\/script')
let template = String(await read('impact/index.html'))
template = template
  .replace(/<link rel="icon"[^>]*>/, '')
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + css + '</style>')
  .replace(/<script type="module"[^>]*><\/script>/, '')
template = template.replace(
  '</body>',
  () =>
    '<script id="savedReport" type="application/json">' +
    JSON.stringify(doc).replaceAll('<', '\\u003c') +
    '</script>\n<script type="module">' +
    app +
    '</script>\n</body>',
)
await writeFile(join(output, 'index.html'), template)
for (const name of ['local-evidence.csv', 'production.csv', 'comparison.csv'])
  await copyFile(join(source, name), join(output, name))
console.log('Exported a self-contained review and three data tables.')
