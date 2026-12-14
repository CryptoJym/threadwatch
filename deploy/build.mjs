import { readFile, writeFile, cp, mkdir, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'

const args = process.argv.slice(2)
const cfgFlagIdx = args.indexOf('--config')
// Always read the sanitized example config by default so local deploy/wrangler.jsonc
// never leaks real Cloudflare IDs, routes, or emails into dist/.
const wranglerSource =
  cfgFlagIdx >= 0 && args[cfgFlagIdx + 1] ? args[cfgFlagIdx + 1] : 'deploy/wrangler.example.jsonc'

const out = resolve('dist')
const dest = join(out, 'public/threads')

await mkdir(dest, { recursive: true })
await copyFile('deploy/worker.mjs', join(out, 'worker.mjs'))
await copyFile('deploy/board-api.mjs', join(out, 'board-api.mjs'))
for (const mod of ['deploy/api-v1.mjs', 'deploy/league-engine.mjs']) {
  if (existsSync(mod)) await copyFile(mod, join(out, mod.replace('deploy/', '')))
}

const config = JSON.parse(await readFile(wranglerSource, 'utf8'))
await writeFile(join(out, 'wrangler.jsonc'), JSON.stringify(config, null, 2))

// Build local.jsonc from an explicit allowlist so custom --config keys or database names never leak.
const local = {
  $schema: config.$schema,
  name: 'threadwatch-local',
  compatibility_date: config.compatibility_date,
  workers_dev: false,
  preview_urls: false,
  main: config.main || 'worker.mjs',
  assets: config.assets,
  vars: {
    ALLOW_LOCAL_DEV: '1',
  },
  d1_databases: Array.isArray(config.d1_databases)
    ? config.d1_databases.map((db) => ({
        binding: db.binding,
        database_name: 'threadwatch-local',
        database_id: 'local-dev-only',
      }))
    : [],
}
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
await copyFile(
  'node_modules/@fontsource/chakra-petch/files/chakra-petch-latin-600-normal.woff2',
  join(dest, 'chakra-600.woff2'),
)
await copyFile(
  'node_modules/@fontsource/chakra-petch/files/chakra-petch-latin-700-normal.woff2',
  join(dest, 'chakra-700.woff2'),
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
  await Promise.all(
    [
      'web/threadwatch.css',
      'web/league.css',
      'web/history.css',
      'web/manager.css',
      'web/gamify.css',
      'web/atelier.css',
    ].map((p) => readFile(p)),
  ),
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
