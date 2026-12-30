import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UploadSignature } from '@mandalika/api'
import { api } from '../api'
import { IMAGE_FILE_MESSAGE, isUploadableImage, uploadImage } from './uploadImage'

vi.mock('../api', () => ({ api: { signUpload: vi.fn() } }))

const signUpload = vi.mocked(api.signUpload)
const fetchMock = vi.fn()
const MB5 = 5 * 1024 * 1024
const file = (type = 'image/png', size = 10) => new File([new Uint8Array(size)], 'logo', { type })
const permit: UploadSignature = { timestamp: 1700000000, signature: 'sig', apiKey: 'key', cloudName: 'demo', folder: 'mandalika-pos/settings' }
const fields = {
  allowed_formats: 'jpg,png,webp', folder: 'mandalika-pos/settings', overwrite: 'false',
  public_id: 'picture-1', timestamp: '1700000000',
}

// The form as sent: every entry in order, without the file's own content.
const sent = () => [...(fetchMock.mock.calls[0]?.[1] as { body: FormData }).body.entries()]
  .filter(([key]) => key !== 'file')
  .map(([key, value]) => `${key}=${String(value)}`)
  .sort()
const sentKeys = () => [...(fetchMock.mock.calls[0]?.[1] as { body: FormData }).body.keys()].sort()

beforeEach(() => {
  signUpload.mockReset()
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ secure_url: 'https://img/new.png' }) })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('uploadImage', () => {
  it('asks for a permit for its folder and says that it forwards the fields', async () => {
    signUpload.mockResolvedValue({ ...permit, fields })
    await expect(uploadImage(file(), 'mandalika-pos/settings')).resolves.toBe('https://img/new.png')
    expect(signUpload).toHaveBeenCalledWith({ folder: 'mandalika-pos/settings', forwardsFields: true })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.cloudinary.com/v1_1/demo/image/upload')
  })

  it('sends every signed field once', async () => {
    signUpload.mockResolvedValue({ ...permit, fields })
    await uploadImage(file(), 'mandalika-pos/settings')
    expect(sentKeys()).toEqual(['allowed_formats', 'api_key', 'file', 'folder', 'overwrite', 'public_id', 'signature', 'timestamp'])
    expect(sent()).toEqual([
      'allowed_formats=jpg,png,webp', 'api_key=key', 'folder=mandalika-pos/settings', 'overwrite=false',
      'public_id=picture-1', 'signature=sig', 'timestamp=1700000000',
    ])
  })

  it('forwards a field it does not know', async () => {
    signUpload.mockResolvedValue({ ...permit, fields: { ...fields, extra: 'x' } })
    await uploadImage(file())
    expect(sent()).toContain('extra=x')
  })

  it('sends timestamp and folder when the server returns no fields', async () => {
    signUpload.mockResolvedValue(permit)
    await uploadImage(file(), 'mandalika-pos/settings')
    expect(sent()).toEqual(['api_key=key', 'folder=mandalika-pos/settings', 'signature=sig', 'timestamp=1700000000'])
  })

  it.each([
    ['a GIF', file('image/gif')],
    ['a HEIC photo', file('image/heic')],
    ['a file of unknown type', file('')],
    ['a file over 5 MB', file('image/jpeg', MB5 + 1)],
  ])('refuses %s without asking for a permit', async (_, wrong) => {
    expect(isUploadableImage(wrong)).toBe(false)
    await expect(uploadImage(wrong)).rejects.toThrow(IMAGE_FILE_MESSAGE)
    expect(signUpload).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['image/jpeg', 'image/png', 'image/webp'])('accepts %s of exactly 5 MB', (type) => {
    expect(isUploadableImage(file(type, MB5))).toBe(true)
  })
})
