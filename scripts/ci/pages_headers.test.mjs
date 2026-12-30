import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  apiOrigin,
  backofficeHeaders,
  backofficePolicy,
  browserPosHeaders,
  browserPosPlugins,
  POLICY_HEADER,
} from './pages_headers.mjs'
import { checkPagesBuild } from './pages_headers_check.mjs'

const PROD_API = 'https://mandalika-pos-538849926142.asia-southeast2.run.app'
const STG_API = 'https://mandalika-pos-staging-538849926142.asia-southeast2.run.app'

const policy = (api) =>
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: https://res.cloudinary.com https://mandalikaperfume.co.id; font-src 'self'; " +
  `connect-src 'self' data: ${api}https://api.cloudinary.com https://res.cloudinary.com; ` +
  "frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

test('the policy names the server of the build and no other', () => {
  assert.equal(backofficePolicy(PROD_API), policy(`${PROD_API} `))
  assert.equal(backofficePolicy(STG_API), policy(`${STG_API} `))
  assert.ok(!backofficePolicy(PROD_API).includes(STG_API))
  assert.ok(!backofficePolicy(STG_API).includes(PROD_API))
})

test('the server address becomes an origin, the way the app reads it', () => {
  assert.equal(apiOrigin(`${PROD_API}/api/`), PROD_API)
  assert.equal(apiOrigin(`${STG_API}/`), STG_API)
  assert.equal(apiOrigin(undefined), 'http://localhost:8080') // the default in apps/backoffice/src/api.ts
  assert.equal(apiOrigin(''), '')
  assert.equal(backofficePolicy(''), policy(''))
  assert.throws(() => apiOrigin('mandalika.run.app'))
  assert.throws(() => apiOrigin('localhost:8080'))
})

test('the Backoffice file', () => {
  const text = backofficeHeaders(PROD_API)
  assert.equal(
    text,
    [
      '/*',
      '  X-Content-Type-Options: nosniff',
      '  X-Frame-Options: DENY',
      '  Referrer-Policy: strict-origin-when-cross-origin',
      '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
      '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
      `  Content-Security-Policy-Report-Only: ${policy(`${PROD_API} `)}`,
      '',
      '/',
      '  Cache-Control: no-cache',
      '',
      '/index.html',
      '  Cache-Control: no-cache',
      '',
    ].join('\n'),
  )
  assert.equal(text.split(POLICY_HEADER).length - 1, 1)
  for (const line of text.split('\n')) assert.ok(line.length <= 2000, 'Cloudflare limits a line to 2,000 characters')
})

test('only a Cloudflare Pages build of the POS gets the file', () => {
  assert.deepEqual(browserPosPlugins({}), [])
  assert.deepEqual(browserPosPlugins({ CF_PAGES: '0' }), [])
  assert.equal(browserPosPlugins({ CF_PAGES: '1' }).length, 1)
  const text = browserPosHeaders()
  assert.ok(!text.includes('Content-Security-Policy'))
  assert.ok(!text.includes('camera=()'), 'the web barcode scanner needs the camera')
  assert.ok(text.includes('camera=(self)'))
})

test('the plugin emits the file into the build', () => {
  const [plugin] = browserPosPlugins({ CF_PAGES: '1' })
  const emitted = []
  plugin.generateBundle.call({ emitFile: (file) => emitted.push(file) })
  assert.equal(plugin.apply, 'build')
  assert.deepEqual(emitted, [{ type: 'asset', fileName: '_headers', source: browserPosHeaders() }])
})

const HTML = '<!doctype html><html><head><script type="module" src="/assets/index.js"></script></head><body></body></html>'

// A finished build of both apps in a throwaway folder; `change` replaces or (with null) leaves out a file.
function check(t, change = {}, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pages-headers-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = {
    'apps/backoffice/dist/_headers': backofficeHeaders(PROD_API),
    'apps/backoffice/dist/index.html': HTML,
    'apps/backoffice/dist/assets/index.js': `const base="${PROD_API}"`,
    'apps/pos/dist/index.html': HTML,
    ...change,
  }
  for (const [name, content] of Object.entries(files)) {
    if (content === null) continue
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), content)
  }
  return checkPagesBuild(root, env)
}

test('a matching build passes', (t) => {
  assert.deepEqual(check(t), [])
  assert.deepEqual(check(t, { 'apps/backoffice/dist/_headers': backofficeHeaders('') }), [])
})

test('a missing file fails', (t) => {
  assert.equal(check(t, { 'apps/backoffice/dist/_headers': null }).length, 1)
})

test('a policy that names another server than the bundle fails', (t) => {
  assert.equal(check(t, { 'apps/backoffice/dist/_headers': backofficeHeaders(STG_API) }).length, 1)
})

test('inline scripts, outside scripts and event attributes fail', (t) => {
  for (const bad of [
    '<script>start()</script>',
    '<script src="https://stats.example/a.js"></script>',
    '<script src="//stats.example/a.js"></script>',
    '<body onload="start()">',
  ]) {
    assert.equal(check(t, { 'apps/backoffice/dist/index.html': HTML + bad }).length, 1, bad)
  }
})

test('the file in a normal POS bundle fails, and is expected on Cloudflare Pages', (t) => {
  const change = { 'apps/pos/dist/_headers': browserPosHeaders() }
  assert.equal(check(t, change).length, 1)
  assert.deepEqual(check(t, change, { CF_PAGES: '1' }), [])
})
