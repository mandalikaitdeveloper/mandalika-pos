import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS, dirtyMarkers } from './settings/settingsDiff'
import { answer, retry } from '../testing/loadStates'

const failure = vi.hoisted(() => ({ text: '', reloads: 0 }))
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('./settings/useSettingsDraft', () => ({
  SAVED_MESSAGE: 'Tersimpan',
  useSettingsDraft: () => ({
    draft: DEFAULT_SETTINGS, setDraft: () => {}, changes: [], items: [], markers: dirtyMarkers([]), conflicts: [], resolve: () => {},
    status: { kind: 'idle' }, save: async () => true, discard: () => {}, fail: () => {}, loaded: false, loadError: failure.text,
    reload: async () => { failure.reloads++ },
  }),
}))
vi.mock('../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ strip: [], tab: null, setTab: () => {} }) }))
vi.mock('../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))

import SettingsScreen from './SettingsScreen'

describe('SettingsScreen load failure', () => {
  it('ends the reason with one full stop, whether it brings its own or not', () => {
    for (const text of ['Terjadi gangguan di server (ref t1).', 'pengaturan tidak bisa dibaca']) {
      failure.text = text
      const html = renderToStaticMarkup(<SettingsScreen />)
      expect(html).toContain(`Gagal memuat pengaturan: ${text.replace(/\.$/, '')}. Mencoba lagi otomatis.`)
    }
  })

  it('offers to try again at once', () => {
    failure.text = 'gangguan'
    answer({})
    renderToStaticMarkup(<SettingsScreen />)
    retry()
    expect(failure.reloads).toBe(1)
  })
})
