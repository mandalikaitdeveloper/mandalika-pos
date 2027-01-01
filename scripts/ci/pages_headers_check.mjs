// Checks the two finished web builds (`build:ci`): the header files and the two pages.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CLOUDINARY_HOSTS, POLICY_HEADER } from './pages_headers.mjs'

const NOT_THE_SERVER = ["'self'", 'data:', ...CLOUDINARY_HOSTS]

export function checkPagesBuild(root, env = {}) {
  const problems = []
  const backoffice = join(root, 'apps/backoffice/dist')

  const headers = join(backoffice, '_headers')
  if (!existsSync(headers)) {
    problems.push('the Backoffice build has no _headers file')
  } else {
    const policy = readFileSync(headers, 'utf8').split('\n').find((line) => line.trim().startsWith(`${POLICY_HEADER}:`))
    // 'data:' ends in a colon, so the directives are split at '; ' only, after the header name is cut off.
    const connect = policy?.slice(policy.indexOf(':') + 1).split('; ').find((part) => part.startsWith('connect-src '))
    if (!connect) {
      problems.push(`the Backoffice _headers file has no ${POLICY_HEADER} with connect-src`)
    } else {
      const assets = join(backoffice, 'assets')
      const scripts = (existsSync(assets) ? readdirSync(assets) : [])
        .filter((name) => name.endsWith('.js'))
        .map((name) => readFileSync(join(assets, name), 'utf8'))
      for (const server of connect.split(' ').slice(1).filter((entry) => !NOT_THE_SERVER.includes(entry))) {
        if (!scripts.some((text) => text.includes(server))) {
          problems.push(`the policy allows ${server}, but the Backoffice bundle does not use it`)
        }
      }
    }
  }

  for (const [app, dist] of [['Backoffice', 'apps/backoffice/dist'], ['POS', 'apps/pos/dist']]) {
    const index = join(root, dist, 'index.html')
    if (!existsSync(index)) {
      problems.push(`the ${app} build has no index.html`)
      continue
    }
    const html = readFileSync(index, 'utf8')
    for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
      const src = /\ssrc\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]
      if (!src) problems.push(`the ${app} index.html has an inline script`)
      else if (/^(https?:)?\/\//i.test(src)) problems.push(`the ${app} index.html loads an outside script: ${src}`)
    }
    if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) problems.push(`the ${app} index.html has an event attribute`)
  }

  if (env.CF_PAGES !== '1' && existsSync(join(root, 'apps/pos/dist/_headers'))) {
    problems.push('the POS bundle has a _headers file outside a Cloudflare Pages build')
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Another folder than the repository can be named, for the test of the exit code.
  const root = process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url))
  const problems = checkPagesBuild(root, process.env)
  for (const problem of problems) console.error(`pages headers check: ${problem}`)
  if (problems.length) process.exit(1)
  console.log('pages headers check: ok')
}
