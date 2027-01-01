// Response headers of the two web apps on Cloudflare Pages, written to dist/_headers during `vite build`.

// Report-Only: the browser reports what falls outside the policy and blocks nothing.
export const POLICY_HEADER = 'Content-Security-Policy-Report-Only'
export const CLOUDINARY_HOSTS = ['https://api.cloudinary.com', 'https://res.cloudinary.com']
const LOCAL_API = 'http://localhost:8080' // the default in apps/backoffice/src/api.ts and apps/pos/src/api.ts

// Origin of the server the bundle talks to; '' means the site's own address.
export function apiOrigin(raw) {
  const value = raw ?? LOCAL_API
  if (value === '') return ''
  const url = new URL(value) // an unusable address stops the build
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('VITE_API_URL must be an http(s) address')
  return url.origin
}

const policyText = (directives) => directives.map((directive) => directive.filter(Boolean).join(' ')).join('; ')

// A new outside host must be added here first.
export function backofficePolicy(apiUrl) {
  return policyText([
    ['default-src', "'self'"],
    ['script-src', "'self'"],
    ['style-src', "'self'", "'unsafe-inline'"], // charts, drag and drop, the receipt preview
    ['img-src', "'self'", 'data:', 'https://res.cloudinary.com', 'https://mandalikaperfume.co.id'],
    ['font-src', "'self'"],
    // data: and res.cloudinary.com: pictures are fetched to build the surat jalan and the receipt logo
    ['connect-src', "'self'", 'data:', apiOrigin(apiUrl), ...CLOUDINARY_HOSTS],
    ['frame-src', "'self'"],
    ['object-src', "'none'"],
    ['base-uri', "'self'"], // the surat jalan as a picture resolves the fonts of the app's own CSS with a <base>
    ['form-action', "'self'"],
    ['frame-ancestors', "'none'"],
  ])
}

// The browser register: its own files, product pictures and its server. A new outside host must be added here first.
export function browserPosPolicy(apiUrl) {
  return policyText([
    ['default-src', "'self'"],
    ['script-src', "'self'"],
    ['style-src', "'self'", "'unsafe-inline'"],
    ['img-src', "'self'", 'data:', 'https://res.cloudinary.com'],
    ['font-src', "'self'"],
    ['connect-src', "'self'", apiOrigin(apiUrl)],
    ['frame-src', "'none'"],
    ['object-src', "'none'"],
    ['base-uri', "'none'"],
    ['form-action', "'self'"],
    ['frame-ancestors', "'none'"],
  ])
}

// The policy stands in the /* rule only: Cloudflare joins a repeated header with a comma.
export function backofficeHeaders(apiUrl) {
  return [
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    `  ${POLICY_HEADER}: ${backofficePolicy(apiUrl)}`,
    '',
    '/',
    '  Cache-Control: no-cache',
    '',
    '/index.html',
    '  Cache-Control: no-cache',
    '',
  ].join('\n')
}

// The camera stays allowed for the web barcode scanner.
export function browserPosHeaders(apiUrl) {
  return [
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: camera=(self), microphone=(), geolocation=()',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    `  ${POLICY_HEADER}: ${browserPosPolicy(apiUrl)}`,
    '',
  ].join('\n')
}

export function pagesHeaders(text) {
  return {
    name: 'pages-headers',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: text })
    },
  }
}

// Only a Cloudflare Pages build gets the file; the tablet bundle stays as it is.
export const browserPosPlugins = (env) => (env.CF_PAGES === '1' ? [pagesHeaders(browserPosHeaders(env.VITE_API_URL))] : [])
