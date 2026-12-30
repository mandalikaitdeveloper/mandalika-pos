import { describe, it, expect, vi } from 'vitest'
import type { NavBadge } from '../shell/navBadgeModel'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS, dirtyMarkers } from './settings/settingsDiff'

vi.mock('./settings/useSettingsDraft', () => ({
  SAVED_MESSAGE: 'Tersimpan',
  useSettingsDraft: () => ({
    draft: DEFAULT_SETTINGS, setDraft: () => {}, changes: [], items: [], markers: dirtyMarkers([]), conflicts: [], resolve: () => {},
    status: { kind: 'idle' }, save: async () => true, discard: () => {}, fail: () => {}, loaded: true, loadError: null,
  }),
}))
vi.mock('../lib/router/useScreenTabs', () => ({
  useScreenTabs: () => ({
    strip: [{ id: 'locations', label: 'Outlet & Gudang' }, { id: 'tabletPos', label: 'Tablet POS' }],
    tab: 'tabletPos',
    setTab: () => {},
  }),
}))
vi.mock('../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))
const auth = vi.hoisted(() => ({ role: 'admin' }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: auth.role } }) }))
vi.mock('./settings/TabletPosSection', () => ({ TabletPosSection: () => <section>tablet-pos-body</section> }))
vi.mock('./settings/OtaReleasesSection', () => ({ OtaReleasesSection: () => <section>ota-releases-body</section> }))

import SettingsScreen from './SettingsScreen'
import { NavBadgeContext } from '../shell/navBadges'

describe('SettingsScreen Tablet POS tab', () => {
  it('opening Tablet POS shows no dirty marker and no save bar', () => {
    const html = renderToStaticMarkup(<SettingsScreen />)
    expect(html).toContain('tablet-pos-body')
    expect(html).toContain('Tablet POS')
    expect(html).not.toContain('data-dirty')
    expect(html).not.toContain('data-testid="save-bar"')
  })

  it('shows the release list to an admin only', () => {
    expect(renderToStaticMarkup(<SettingsScreen />)).toContain('ota-releases-body')
    auth.role = 'manager'
    const html = renderToStaticMarkup(<SettingsScreen />)
    auth.role = 'admin'
    expect(html).toContain('tablet-pos-body')
    expect(html).not.toContain('ota-releases-body')
  })

  it('puts the number of tablets to look at on the tab', () => {
    const badge: NavBadge = { count: 2, tone: 'warn', label: '2 tablet perlu dicek' }
    const html = renderToStaticMarkup(
      <NavBadgeContext.Provider value={(id) => (id === 'settings' ? badge : null)}><SettingsScreen /></NavBadgeContext.Provider>,
    )
    expect(html).toContain('Tablet POS (2)')
    expect(renderToStaticMarkup(<SettingsScreen />)).not.toContain('Tablet POS (')
  })
})
