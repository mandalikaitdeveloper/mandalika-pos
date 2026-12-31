import { beforeEach, describe, expect, it, vi } from 'vitest'

// No DOM here: the editor's state runs on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({
  state: [] as unknown[],
  at: 0,
  upload: vi.fn<(file: File) => Promise<string>>(async () => 'https://img/new.png'),
}))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (init: unknown) => {
    const i = h.at++
    if (!(i in h.state)) h.state[i] = typeof init === 'function' ? init() : init
    return [h.state[i], (v: unknown) => { h.state[i] = typeof v === 'function' ? v(h.state[i]) : v }]
  },
  useMemo: (make: () => unknown) => make(),
  useRef: (init: unknown) => ({ current: init }),
  useEffect: () => {},
}))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../lib/uploadImage', async (orig) => ({ ...(await orig<typeof import('../../lib/uploadImage')>()), uploadImage: h.upload }))

import { IMAGE_FILE_MESSAGE } from '../../lib/uploadImage'
import { useProductEditor } from './useProductEditor'

const editor = () => {
  h.at = 0
  // eslint-disable-next-line react-hooks/rules-of-hooks -- the stand-in hooks above need no component
  return useProductEditor({ productId: null, recipesEnabled: false, onSaved: () => {} })
}
const picture = (type = 'image/png') => new File(['x'], 'photo', { type })
const choose = (...files: File[]) =>
  editor().onImage({ target: { files, value: 'photo' } } as unknown as React.ChangeEvent<HTMLInputElement>)

beforeEach(() => {
  h.state = []
  h.upload.mockClear()
})

describe('product photos', () => {
  it('uploads none when one of the chosen files is wrong', async () => {
    await choose(picture(), picture('image/gif'))
    expect(h.upload).not.toHaveBeenCalled()
    expect(editor().imageErr).toBe(IMAGE_FILE_MESSAGE)
    expect(editor().err).toBeNull()
  })

  it('drops the message when a good photo is chosen next', async () => {
    await choose(picture('image/gif'))
    await choose(picture())
    expect(editor().imageErr).toBeNull()
    expect(editor().form.images).toEqual(['https://img/new.png'])
  })

  it('reports a failed upload at the photos too', async () => {
    h.upload.mockRejectedValueOnce(new Error('offline'))
    await choose(picture())
    expect(editor().imageErr).toBe('Gagal upload gambar.')
  })
})
