import { readFile, writeFile, cp, mkdir, copyFile, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { build, transform } from 'esbuild'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

const args = process.argv.slice(2)
const cfgFlagIdx = args.indexOf('--config')
// Always read the sanitized example config by default so local deploy/wrangler.jsonc
// never leaks real Cloudflare IDs, routes, or emails into dist/.
const wranglerSource =
  cfgFlagIdx >= 0 && args[cfgFlagIdx + 1] ? args[cfgFlagIdx + 1] : 'deploy/wrangler.example.jsonc'

const out = resolve('dist')
const dest = join(out, 'public/threads')

await mkdir(dest, { recursive: true })
await rm(join(dest, 'chunks'), { recursive: true, force: true })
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

/**
 * Scan web/ source files to determine the exact Phosphor icon weights actually referenced
 * per icon (defaulting to regular + any dynamically rendered weight), then strip unused
 * weight definitions at bundle time (~105 KB savings with zero visual change).
 */
async function collectPhosphorWeights() {
  const files = (await readdir('web')).filter((f) => /\.(jsx|mjs|js)$/.test(f))
  const perIcon = new Map()
  for (const f of files) {
    const src = await readFile(join('web', f), 'utf8')
    const dynWeights = [...src.matchAll(/<(?:Icon|Ico|Device)\b[^>]*weight=['"]([a-z]+)['"]/g)].map((x) => x[1])
    for (const imp of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@phosphor-icons\/react['"]/g)) {
      const names = imp[1]
        .split(',')
        .map((s) => s.trim().split(/\s+as\s+/)[0])
        .filter(Boolean)
      for (const name of names) {
        if (!perIcon.has(name)) perIcon.set(name, new Set(['regular']))
        for (const w of dynWeights) perIcon.get(name).add(w)
        for (const m of src.matchAll(new RegExp('<' + name + '\\b[^>]*weight=[\'"]([a-z]+)[\'"]', 'g'))) {
          perIcon.get(name).add(m[1])
        }
      }
    }
  }
  return perIcon
}

function prunePhosphorDef(code, keepSet) {
  const mapIdx = code.indexOf('new Map([')
  const endIdx = code.lastIndexOf(']);')
  if (mapIdx < 0 || endIdx < 0) return code
  const head = code.slice(0, mapIdx + 'new Map(['.length)
  const body = code.slice(mapIdx + 'new Map(['.length, endIdx)
  const tail = code.slice(endIdx)
  const entries = []
  let depth = 0
  let start = -1
  let inStr = false
  let quote = ''
  let esc = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (inStr) {
      if (esc) {
        esc = false
        continue
      }
      if (ch === '\\') {
        esc = true
        continue
      }
      if (ch === quote) inStr = false
      continue
    }
    if (ch === '"' || ch === "'") {
      inStr = true
      quote = ch
      continue
    }
    if (ch === '[' || ch === '(' || ch === '{') {
      if (depth === 0 && ch === '[') start = i
      depth++
    } else if (ch === ']' || ch === ')' || ch === '}') {
      depth--
      if (depth === 0 && ch === ']' && start >= 0) {
        entries.push(body.slice(start, i + 1))
        start = -1
      }
    }
  }
  const kept = entries.filter((entry) => {
    const m = entry.match(/^\[\s*['"]([a-z]+)['"]/)
    return !m || keepSet.has(m[1])
  })
  return kept.length ? head + kept.join(',') + tail : code
}

const perIconWeights = await collectPhosphorWeights()
const phosphorPrunePlugin = {
  name: 'phosphor-weight-prune',
  setup(b) {
    b.onLoad({ filter: /@phosphor-icons\/react\/dist\/defs\/[A-Za-z0-9]+\.es\.js$/ }, async (loadArgs) => {
      const iconName = loadArgs.path.split('/').pop().replace('.es.js', '')
      const keep = perIconWeights.get(iconName) || new Set(['regular', 'bold', 'fill', 'duotone'])
      const code = await readFile(loadArgs.path, 'utf8')
      return { contents: prunePhosphorDef(code, keep), loader: 'js' }
    })
  },
}

const js = await build({
  entryPoints: { app: 'web/app.jsx' },
  bundle: true,
  splitting: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  outdir: dest,
  entryNames: '[name]',
  chunkNames: 'chunks/[name]-[hash]',
  jsx: 'automatic',
  plugins: [phosphorPrunePlugin],
  write: true,
})

const rawSheet = Buffer.concat(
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
const minCss = await transform(rawSheet.toString('utf8'), { loader: 'css', minify: true })
const sheet = Buffer.from(minCss.code, 'utf8')
const entryScript = await readFile(join(dest, 'app.js'))
const entryText = entryScript.toString('utf8')
const staticChunks = [...new Set([...entryText.matchAll(/from"\.\/(chunks\/[^"]+\.js)"/g)].map((m) => m[1]))]
const preloads = staticChunks
  .map((c) => `<link rel="modulepreload" href="/threads/${c}"/>`)
  .join('\n')
const hash = createHash('sha256').update(sheet).update(entryScript).digest('hex').slice(0, 10)
await writeFile(join(dest, 'app.css'), sheet)
const rawHtml = (await readFile('web/index.html', 'utf8')).replaceAll('VERSION', hash)
const finalHtml = preloads ? rawHtml.replace('</head>', `${preloads}\n</head>`) : rawHtml
await writeFile(join(dest, 'index.html'), finalHtml)
console.log(
  `Built Threadwatch dashboard ${hash} (app.js ${(entryScript.length / 1024).toFixed(1)} KB raw / ${(gzipSync(entryScript).length / 1024).toFixed(1)} KB gz, app.css ${(sheet.length / 1024).toFixed(1)} KB raw / ${(gzipSync(sheet).length / 1024).toFixed(1)} KB gz)`,
)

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
    plugins: [phosphorPrunePlugin],
  })
).outputFiles[0].contents
const impactCssRaw = await readFile('web/impact.css', 'utf8')
const impactCss = Buffer.from((await transform(impactCssRaw, { loader: 'css', minify: true })).code, 'utf8')
const impactHash = createHash('sha256').update(impactJs).update(impactCss).digest('hex').slice(0, 10)
await writeFile(join(review, 'report.js'), impactJs)
await writeFile(join(review, 'report.css'), impactCss)
await writeFile(
  join(review, 'index.html'),
  (await readFile('web/impact.html', 'utf8')).replaceAll('VERSION', impactHash),
)
console.log('Built work comparison', impactHash)
