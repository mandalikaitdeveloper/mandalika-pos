import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ChangeLogEntry } from '@mandalika/api'
import { ChangeBody } from './ChangeDetail'
import { EMPTIED, NO_DETAIL } from './changeLogView'

const entry: ChangeLogEntry = {
  id: 'e1', occurredAt: '2026-12-02T07:05:11Z', source: 'user', actorName: 'Rey', entityType: 'user', action: 'updated',
  entityLabel: 'Budi', changeCount: 2, changes: [
    { field: 'role', key: null, old: ['cashier'], new: ['manager'] },
    { field: 'permissions', key: null, old: ['view_reports'], new: ['manage_products'] },
  ],
}

describe('ChangeBody', () => {
  it('shows who, when, and each part before and after', () => {
    const html = renderToStaticMarkup(<ChangeBody entry={entry} />)
    for (const text of ['Budi', 'Pengguna', 'Diubah', 'Rey', '2026-12-02 14:05:11', 'Bagian', 'Sebelum', 'Sesudah', 'Peran', 'Kasir',
      'Manajer', 'Ditambah: Kelola Produk', 'Dihapus: Lihat Laporan']) expect(html).toContain(text)
    expect(html).not.toContain('yang disimpan')
  })

  it('says when fewer parts are kept than the row counts', () => {
    const html = renderToStaticMarkup(<ChangeBody entry={{ ...entry, changeCount: 205 }} />)
    expect(html).toContain('Hanya 2 dari 205 perubahan yang disimpan.')
  })

  it('says why a row has no parts', () => {
    const none = { ...entry, changes: [], changeCount: 0 }
    expect(renderToStaticMarkup(<ChangeBody entry={{ ...none, action: 'pin_set' }} />)).toContain(NO_DETAIL)
    const emptied = renderToStaticMarkup(<ChangeBody entry={{ ...none, entityType: 'discount_code', entityLabel: '' }} />)
    expect(emptied).toContain(EMPTIED)
    expect(emptied).not.toContain('<table')
  })
})
