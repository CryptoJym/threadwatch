import { readFile, writeFile, cp, mkdir, copyFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'

const out = resolve('dist')
const dest = join(out, 'public/threads')

await mkdir(dest, { recursive: true })
await copyFile('deploy/worker.mjs', join(out, 'worker.mjs'))
await copyFile('deploy/board-api.mjs', join(out, 'board-api.mjs'))

const wranglerSource = existsSync('deploy/wrangler.jsonc')
  ? 'deploy/wrangler.jsonc'
  : 'deploy/wrangler.example.jsonc'
const config = JSON.parse(await readFile(wranglerSource, 'utf8'))
await writeFile(join(out, 'wrangler.jsonc'), JSON.stringify(config, null, 2))

const local = { ...config }
delete local.routes
delete local.account_id
await writeFile(join(out, 'local.jsonc'), JSON.stringify(local, null, 2))

await cp('web/assets', dest, { recursive: true })
await copyFile(
  'node_modules/@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2',
  join(dest, 'jakarta.woff2'),
)
await copyFile(
  'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2',
  join(dest, 'mono.woff2'),
)

const js = await build({
  entryPoints: ['web/app.jsx'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  write: false,
  jsx: 'automatic',
})
const sheet = Buffer.concat(
  await Promise.all(['web/threadwatch.css', 'web/league.css', 'web/history.css'].map((p) => readFile(p))),
)
const script = js.outputFiles[0].contents
const hash = createHash('sha256').update(sheet).update(script).digest('hex').slice(0, 10)
await writeFile(join(dest, 'app.js'), script)
await writeFile(join(dest, 'app.css'), sheet)
await writeFile(
  join(dest, 'index.html'),
  (await readFile('web/index.html', 'utf8')).replaceAll('VERSION', hash),
)
console.log('Built Threadwatch dashboard', hash)

const review = join(dest, 'impact')
await mkdir(review, { recursive: true })
const impactJs = (
  await build({
    entryPoints: ['web/impact.jsx'],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    write: false,
    jsx: 'automatic',
  })
).outputFiles[0].contents
const impactCss = await readFile('web/impact.css')
const impactHash = createHash('sha256').update(impactJs).update(impactCss).digest('hex').slice(0, 10)
await writeFile(join(review, 'report.js'), impactJs)
await writeFile(join(review, 'report.css'), impactCss)
await writeFile(
  join(review, 'index.html'),
  (await readFile('web/impact.html', 'utf8')).replaceAll('VERSION', impactHash),
)
console.log('Built work comparison', impactHash)
