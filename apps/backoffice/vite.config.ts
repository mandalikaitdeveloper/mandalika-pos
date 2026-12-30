import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { assertAppEnv } from '../../scripts/ci/app_env_guard.mjs'
import { backofficeHeaders, pagesHeaders } from '../../scripts/ci/pages_headers.mjs'

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  // A build must not mix environments (staging build with production's server, or the reverse).
  if (command === 'build') assertAppEnv({ appEnv: env.VITE_APP_ENV, apiUrl: env.VITE_API_URL })
  // The Cloudflare response headers are written from the same server address as the bundle.
  const headers = command === 'build' ? [pagesHeaders(backofficeHeaders(env.VITE_API_URL))] : []
  return { plugins: [react(), tailwindcss(), ...headers], server: { port: 5174 } }
})
