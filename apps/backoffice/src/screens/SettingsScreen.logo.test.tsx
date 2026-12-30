import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS, dirtyMarkers } from './settings/settingsDiff'

const h = vi.hoisted(() => ({
  fail: vi.fn(),
  upload: vi.fn<(file: File, folder?: string) => Promise<string>>(async () => 'https://img/logo.png'),
  onLogoFile: undefined as ((file: File) => Promise<void>) | undefined,
}))
vi.mock('./settings/useSettingsDraft', () => ({
  SAVED_MESSAGE: 'Tersimpan',
  useSettingsDraft: () => ({
    draft: DEFAULT_SETTINGS, setDraft: () => {}, changes: [], items: [], markers: dirtyMarkers([]), conflicts: [], resolve: () => {},
    status: { kind: 'idle' }, save: async () => true, discard: () => {}, fail: h.fail, loaded: true, loadError: null,
  }),
}))
vi.mock('../lib/router/useScreenTabs', () => ({
  useScreenTabs: () => ({ strip: [{ id: 'operasional', label: 'Operasional' }], tab: 'operasional', setTab: () => {} }),
}))
vi.mock('../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../lib/uploadImage', async (orig) => ({ ...(await orig<typeof import('../lib/uploadImage')>()), uploadImage: h.upload }))
vi.mock('./settings/OperasionalSection', () => ({
  OperasionalSection: (props: { onLogoFile: (file: File) => Promise<void> }) => {
    h.onLogoFile = props.onLogoFile
    return null
  },
}))

import { IMAGE_FILE_MESSAGE } from '../lib/uploadImage'
import SettingsScreen from './SettingsScreen'

const choose = async (type: string) => {
  renderToStaticMarkup(<SettingsScreen />)
  await h.onLogoFile!(new File(['x'], 'logo', { type }))
}

beforeEach(() => {
  h.fail.mockClear()
  h.upload.mockClear()
})

describe('SettingsScreen logo', () => {
  it('uploads to the folder of the settings page', async () => {
    await choose('image/png')
    expect(h.upload).toHaveBeenCalledWith(expect.any(File), 'mandalika-pos/settings')
  })

  it('says which files can be uploaded and uploads nothing else', async () => {
    await choose('image/gif')
    expect(h.fail).toHaveBeenCalledWith(IMAGE_FILE_MESSAGE)
    expect(h.upload).not.toHaveBeenCalled()
  })
})
