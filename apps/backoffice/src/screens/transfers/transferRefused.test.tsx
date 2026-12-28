import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: undefined, error: 'Transfer ini di luar outlet yang Anda kelola.', loading: false, refetch: async () => {} }),
}))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin', outletId: null } }) }))
vi.mock('../../lib/router/navigate', () => ({ navigate: () => {} }))

import { TransferDetail } from './TransferDetail'
import { SourceStockEmpty } from './TransferForm'

describe('a refused transfer read', () => {
  it('shows the server message on the detail page, not a loading skeleton', () => {
    const html = renderToStaticMarkup(<TransferDetail id="t1" onBack={() => {}} />)
    expect(html).toContain('role="alert"')
    expect(html).toContain('Transfer ini di luar outlet yang Anda kelola.')
  })

  it('says the source stock did not load instead of saying there is none', () => {
    const failed = renderToStaticMarkup(<SourceStockEmpty error="lokasi di luar jangkauan" />)
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('Stok sumber gagal dimuat.')
    expect(failed).not.toContain('Tidak ada stok')
    expect(renderToStaticMarkup(<SourceStockEmpty error={null} />)).toContain('Tidak ada stok di sumber ini.')
  })
})
