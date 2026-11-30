import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const PACKAGE_NAME = 'dsh-permission-remote'
const SEEDED = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
])

const browserPurity = {
  name: 'browser-purity',
  setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (args.kind === 'entry-point') return undefined
      if (args.path.startsWith('.') || args.path.startsWith('/')) return undefined
      if (SEEDED.has(args.path)) return { path: args.path, external: true }
      return { errors: [{ text: `browser bundle purity: "${args.path}" is not a platform-seeded module` }] }
    })
  },
}

const host = await build({
  entryPoints: [resolve(root, 'src/index.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  logLevel: 'silent',
})

const clientResult = await build({
  entryPoints: [resolve(root, 'src/client/index.tsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['chrome100'],
  jsx: 'automatic',
  external: [...SEEDED],
  logLevel: 'silent',
  plugins: [browserPurity],
})

const hostText = host.outputFiles?.[0]?.text
const clientBundled = clientResult.outputFiles?.[0]?.text
if (hostText === undefined || clientBundled === undefined) throw new Error('esbuild produced no bundle')
if (clientBundled.includes('ssh2')) throw new Error('ssh2 leaked into the browser bundle')
// ssh2 stays a real registry dependency so its own release track (and the
// profile's one-time build-script approval) keeps governing it. `packages:
// 'external'` is what keeps it a bare import; assert both halves of that — the
// specifier survives, and none of ssh2's own code came along for the ride.
//
// The inlining marker must be a string that survives esbuild from ssh2's own
// source. `removeListeners: function` does NOT: client.js declares it as
// `function removeListeners()`, and a bundled copy keeps that declaration. This
// was checked by bundling ssh2 on purpose (`packages` omitted) and confirming
// each marker flips.
const SSH2_SOURCE_MARKERS = [
  'function removeListeners()', // client.js
  'Unable to parse private key', // protocol/keyParser.js
]
const inlined = SSH2_SOURCE_MARKERS.filter(marker => hostText.includes(marker))
if (inlined.length > 0) {
  throw new Error(`ssh2 was inlined into the host bundle (found ${inlined.map(m => JSON.stringify(m)).join(', ')}); keep packages: 'external'`)
}
if (!/\bfrom ["']ssh2["']/.test(hostText)) {
  throw new Error('host bundle must import ssh2 as an external dependency')
}
if (hostText.includes('vendor/ssh2')) throw new Error('host bundle still points at the removed vendored ssh2')

const clientText = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(PACKAGE_NAME)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${clientBundled}
    return module.exports;
  }
});
`

await mkdir(resolve(root, 'lib'), { recursive: true })
await writeFile(resolve(root, 'lib/index.js'), hostText)
await writeFile(resolve(root, 'lib/client.js'), clientText)
// Keep the worker shim self-contained in lib; src/ remains the source of truth.
await copyFile(resolve(root, 'src', 'ptc-shim.mjs'), resolve(root, 'lib', 'ptc-shim.mjs'))
console.log(`wrote lib/index.js (${hostText.length} bytes)`)
console.log(`wrote lib/client.js (${clientText.length} bytes)`)
