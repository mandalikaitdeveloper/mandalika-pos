import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// No DOM here: the form's state runs on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({
  state: [] as unknown[],
  at: 0,
  upload: vi.fn<(file: File, folder?: string) => Promise<string>>(async () => 'https://img/logo.png'),
}))
vi.mock('react', async (orig) => {
  const slot = (init: () => unknown) => {
    const i = h.at++
    if (!(i in h.state)) h.state[i] = init()
    return i
  }
  return {
    ...(await orig<typeof import('react')>()),
    useState: (init: unknown) => {
      const i = slot(() => init)
      return [h.state[i], (v: unknown) => { h.state[i] = typeof v === 'function' ? v(h.state[i]) : v }]
    },
    useRef: (init: unknown) => h.state[slot(() => ({ current: init }))],
  }
})
vi.mock('../../api', () => ({ api: {}, catalogueSignal: {} }))
vi.mock('../../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))
vi.mock('../../ui/ConfirmDialog', () => ({ ConfirmDialog: () => null, useConfirm: () => async () => ({ confirmed: true }) }))
vi.mock('../../ui/Toast', () => ({ useToast: () => () => {} }))
vi.mock('../../lib/uploadImage', async (orig) => ({ ...(await orig<typeof import('../../lib/uploadImage')>()), uploadImage: h.upload }))

import { IMAGE_FILE_MESSAGE } from '../../lib/uploadImage'
import { MessageStrip } from '../../ui/MessageStrip'
import { LocationEditor } from './LocationEditor'

type El = ReactElement<{ children?: unknown; footer?: unknown; type?: string; tone?: string; onChange?: (e: unknown) => Promise<void> }>
function find(node: unknown, pred: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, pred)).find(Boolean)
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined
  const el = node as El
  return pred(el) ? el : (find(el.props.footer, pred) ?? find(el.props.children, pred))
}

const render = (kind: 'outlet' | 'gudang') => {
  h.at = 0
  const shared = { editing: null, onClose: () => {}, onDone: () => {}, submit: async () => {} }
  return LocationEditor(kind === 'outlet' ? { ...shared, kind, companyLead: 7 } : { ...shared, kind })
}
const choose = async (kind: 'outlet' | 'gudang', type: string) => {
  const picker = find(render(kind), (el) => el.type === 'input' && el.props.type === 'file')!
  await picker.props.onChange!({ target: { files: [new File(['x'], 'logo', { type })], value: 'logo' } })
}
const error = (kind: 'outlet' | 'gudang') =>
  find(render(kind), (el) => el.type === MessageStrip && el.props.tone === 'error')?.props.children

beforeEach(() => {
  h.state = []
  h.upload.mockClear()
})

describe('logo of an outlet or warehouse', () => {
  it.each([['outlet', 'mandalika-pos/outlets'], ['gudang', 'mandalika-pos/warehouses']] as const)('of an %s goes to %s', async (kind, folder) => {
    await choose(kind, 'image/png')
    expect(h.upload).toHaveBeenCalledWith(expect.any(File), folder)
  })

  it('says which files can be uploaded and uploads nothing else', async () => {
    await choose('outlet', 'image/gif')
    expect(error('outlet')).toBe(IMAGE_FILE_MESSAGE)
    expect(h.upload).not.toHaveBeenCalled()
  })
})
