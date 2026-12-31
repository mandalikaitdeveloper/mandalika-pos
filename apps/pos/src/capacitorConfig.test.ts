import { afterEach, describe, expect, it, vi } from 'vitest'

// The config is read by `cap sync` in Node: it decides which servers the installed app's updater may call.
const load = async (appEnv: string, apiUrl: string) => {
  vi.resetModules()
  vi.stubEnv('VITE_APP_ENV', appEnv)
  vi.stubEnv('VITE_API_URL', apiUrl)
  return (await import('../capacitor.config')).default.plugins?.CapacitorUpdater
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the updater in the app file', () => {
  const staging = 'https://mandalika-pos-staging-1.asia-southeast2.run.app'
  it.each([
    ['staging', staging, `${staging}/api/v1/ota/check`],
    ['production', '', 'https://mandalika-pos-538849926142.asia-southeast2.run.app/api/v1/ota/check'],
  ])('%s checks our server and has no statistics or channel address', async (appEnv, apiUrl, updateUrl) => {
    const updater = await load(appEnv, apiUrl)
    expect(updater?.updateUrl).toBe(updateUrl)
    // Empty, not absent: an absent address falls back to the plugin's built-in one.
    expect(updater?.statsUrl).toBe('')
    expect(updater?.channelUrl).toBe('')
    // Updates keep arriving, and the plugin keeps deleting a failed bundle (see the config).
    expect(updater?.autoUpdate).toBe(true)
    expect(updater?.autoDeleteFailed).not.toBe(false)
  })
})
