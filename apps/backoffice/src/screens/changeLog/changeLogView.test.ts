import { describe, expect, it } from 'vitest'
import type { ChangeLogEntry, ChangeLogField } from '@mandalika/api'
import loyaltyForm from '../customers/LoyaltyRateFields.tsx?raw'
import {
  actionLabel, detailLines, EMPTIED, fieldLabel, listDiff, NO_DETAIL, rowLabel, summary, truncatedNote, TYPE_OPTIONS, typeLabel, whoLabel,
} from './changeLogView'

const CUSTOMER = '3f2a9c1e-0000-4000-8000-000000000001'

const entry = (over: Partial<ChangeLogEntry> = {}): ChangeLogEntry => ({
  id: 'e1', occurredAt: '2026-12-02T07:05:11Z', source: 'user', actorName: 'Rey', entityType: 'product', action: 'updated',
  entityLabel: 'Sunset', changeCount: over.changes?.length ?? 0, changes: [], ...over,
})
const change = (field: string, old: string[] | null, next: string[] | null, key?: string): ChangeLogField =>
  ({ field, key: key ?? null, old, new: next })
/** The "before" and "after" texts of the only change of a row. */
const sides = (over: Partial<ChangeLogEntry>, c: ChangeLogField) => {
  const [line] = detailLines(entry({ ...over, changes: [c] }))
  return [line.before, line.after]
}

describe('labels', () => {
  it('names every kind, and offers each once in Jenis', () => {
    const types = ['user', 'role', 'product', 'outlet_price', 'bundle_price', 'promotion', 'discount_code', 'loyalty', 'settings',
      'outlet', 'warehouse', 'receipt_template', 'pos_layout', 'customer']
    expect(types.map(typeLabel)).toEqual(['Pengguna', 'Role', 'Produk', 'Harga outlet', 'Harga bundle', 'Promosi', 'Kode diskon',
      'Loyalitas', 'Pengaturan', 'Outlet', 'Gudang', 'Template struk', 'Tata letak kasir', 'Pelanggan'])
    expect(TYPE_OPTIONS.map((o) => o.value)).toEqual(types)
  })

  it('names every action', () => {
    expect(['created', 'updated', 'deleted', 'password_reset', 'password_changed', 'pin_set', 'pin_cleared', 'pin_unlocked',
      'imported', 'bulk_created', 'assigned', 'pulled'].map(actionLabel)).toEqual(['Dibuat', 'Diubah', 'Dihapus', 'Password direset',
      'Password diganti sendiri', 'PIN diatur', 'PIN dihapus', 'Kunci PIN dibuka', 'Impor CSV', 'Dibuat massal', 'Outlet dipindahkan',
      'Ditarik dari ERP'])
  })

  it('reads the codes of a loyalty rule as the screen that edits it does', () => {
    const rule = { entityType: 'loyalty' }
    expect(sides(rule, change('trigger', ['birthday'], ['first_registration'])))
      .toEqual(['Ulang Tahun Member', 'Registrasi Pertama'])
    expect(sides(rule, change('rewardType', ['set_points'], ['multiply_points'])))
      .toEqual(['Set Poin (langsung diberi)', 'Pengali Poin (multiplier)'])
    expect(sides(rule, change('type', ['always_on'], ['campaign']))).toEqual(['Always-On', 'Campaign'])
    expect(sides(rule, change('trigger', null, ['lunar_new_year']))).toEqual(['-', 'lunar_new_year'])
  })

  it('names the two loyalty rates with the words of the form', () => {
    for (const field of ['pointsPerThousand', 'redemptionRate']) {
      expect(loyaltyForm).toContain(`label="${fieldLabel(entry({ entityType: 'loyalty' }), change(field, null, null))}"`)
    }
  })

  it('shows an unknown type, action or field as it is', () => {
    expect(typeLabel('planet')).toBe('planet')
    expect(actionLabel('archived')).toBe('archived')
    expect(fieldLabel(entry(), change('colour', null, ['red']))).toBe('colour')
    expect(sides({}, change('colour', ['blue'], ['red']))).toEqual(['blue', 'red'])
  })

  it('names fields by the record they belong to, with their sub-keys', () => {
    expect(fieldLabel(entry(), change('price', null, null, '30ml'))).toBe('Harga · 30ml')
    expect(fieldLabel(entry({ entityType: 'settings' }), change('taxRate', null, null))).toBe('Tarif pajak')
    expect(fieldLabel(entry({ entityType: 'settings' }), change('receipt', null, null, 'showTax'))).toBe('Struk: pajak')
    expect(fieldLabel(entry({ entityType: 'settings' }), change('documents', null, null, 'phone'))).toBe('Telepon dokumen')
    expect(fieldLabel(entry({ entityType: 'settings' }), change('paymentMethods', null, null, 'qris · isEnabled')))
      .toBe('Metode pembayaran · qris · Aktif')
    expect(fieldLabel(entry({ entityType: 'outlet' }), change('leadTimeDays', null, null))).toBe('Lead time')
    expect(fieldLabel(entry({ entityType: 'outlet', action: 'pulled' }), change('items', null, null))).toBe('Outlet')
  })

  it('says who, by where the change came from', () => {
    expect(whoLabel(entry())).toBe('Rey')
    expect(whoLabel(entry({ source: 'import' }))).toBe('Rey (impor CSV)')
    expect(whoLabel(entry({ source: 'erp' }))).toBe('ERP (ditarik oleh Rey)')
    expect(whoLabel(entry({ source: 'erp', actorName: '' }))).toBe('ERP (jadwal)')
    expect(whoLabel(entry({ source: 'system', actorName: '' }))).toBe('Sistem')
  })

  it('names a row without a label', () => {
    const code = { entityType: 'discount_code', entityLabel: '', changes: [change('count', null, ['200'])] }
    expect(rowLabel(entry({ ...code, action: 'bulk_created' }))).toBe('Tanpa awalan')
    expect(rowLabel(entry(code))).toBe('Kode pribadi')
    expect(rowLabel(entry({ entityType: 'customer', entityLabel: '', action: 'deleted' }))).toBe('Pelanggan dihapus')
    expect(rowLabel(entry({ entityType: 'settings', entityLabel: '' }))).toBe('Pengaturan')
  })

  it('recognises a code row emptied with a deleted customer before any other name', () => {
    for (const action of ['bulk_created', 'updated']) {
      const emptied = entry({ entityType: 'discount_code', entityLabel: '', action })
      expect(rowLabel(emptied)).toBe('Kode diskon')
      expect(summary(emptied)).toEqual({ text: EMPTIED, more: 0 })
    }
    // Any other row without changes is not one of these.
    expect(summary(entry({ entityType: 'customer', entityLabel: '', action: 'deleted' }))).toEqual({ text: NO_DETAIL, more: 0 })
    expect(summary(entry({ entityType: 'user', action: 'pin_set' }))).toEqual({ text: NO_DETAIL, more: 0 })
  })
})

describe('values', () => {
  it('writes money as rupiah and flags as Ya or Tidak', () => {
    expect(sides({}, change('price', ['100000'], ['120000'], '30ml'))).toEqual(['Rp 100.000', 'Rp 120.000'])
    expect(sides({ entityType: 'promotion' }, change('minPurchase', null, ['50000']))).toEqual(['-', 'Rp 50.000'])
    expect(sides({ entityType: 'settings' }, change('roundingAmount', ['500'], ['1000']))).toEqual(['Rp 500', 'Rp 1.000'])
    expect(sides({}, change('isActive', ['true'], ['false']))).toEqual(['Ya', 'Tidak'])
    expect(sides({}, change('name', ['true'], ['false']))).toEqual(['true', 'false'])
  })

  it('writes a value as rupiah or percent only when the row says which it is', () => {
    const promo = { entityType: 'promotion' }
    expect(sides(promo, change('value', ['10'], ['15']))).toEqual(['10', '15'])
    const [type, value] = detailLines(entry({ ...promo, changes: [change('type', ['percentage'], ['fixed']), change('value', ['10'], ['15000'])] }))
    expect([type.before, type.after]).toEqual(['Persentase', 'Nominal'])
    expect([value.before, value.after]).toEqual(['10%', 'Rp 15.000'])
  })

  it('writes rights, roles, days, dates, content and customers in words', () => {
    expect(sides({ entityType: 'user' }, change('role', ['cashier'], ['manager']))).toEqual(['Kasir', 'Manajer'])
    expect(sides({ entityType: 'settings' }, change('receiveApproverRoles', null, ['manager']))).toEqual(['-', 'Manajer'])
    expect(sides({ entityType: 'promotion' }, change('activeDays', null, ['0', '1']))).toEqual(['-', 'Min, Sen'])
    expect(sides({ entityType: 'promotion' }, change('startDate', null, ['2026-12-02T07:05:00+00:00'])))
      .toEqual(['-', '02 Des 2026 · 14:05'])
    expect(sides({ entityType: 'pos_layout' }, change('content', ['0a1b2c3d'], ['4e5f6a7b']))).toEqual(['-', 'Isi diubah'])
    expect(sides({ entityType: 'discount_code' }, change('customerId', null, [CUSTOMER]))).toEqual(['-', 'Pelanggan 3f2a9c1e'])
  })

  it('reads an empty side of an outlet assignment as the default', () => {
    const assigned = { entityType: 'receipt_template', action: 'assigned', entityLabel: '' }
    expect(sides(assigned, change('outlet', null, ['Struk Kecil'], 'BSD (BSD)'))).toEqual(['Standar', 'Struk Kecil'])
    expect(sides(assigned, change('outlet', ['Struk Kecil'], null, 'BSD (BSD)'))).toEqual(['Struk Kecil', 'Standar'])
    expect(sides({}, change('sku', ['A'], null, '30ml'))).toEqual(['A', '-'])
  })

  it('lists what was added to and removed from a list, also for one item', () => {
    expect(listDiff(['a', 'b'], ['b', 'c'])).toEqual({ added: ['c'], removed: ['a'] })
    const [rights] = detailLines(entry({ entityType: 'user', changes: [change('permissions', ['view_reports'], ['manage_products'])] }))
    expect(rights.list).toEqual({ added: ['Kelola Produk'], removed: ['Lihat Laporan'] })
    expect(detailLines(entry({ changes: [change('name', ['A'], ['B'])] }))[0].list).toBeUndefined()
  })

  it('takes a missing side or key the same as null', () => {
    const [line] = detailLines(entry({ changes: [{ field: 'name', new: ['B'] }] }))
    expect([line.label, line.before, line.after]).toEqual(['Nama', '-', 'B'])
  })
})

describe('the content of a template or a layout', () => {
  const row = (action: string, old: string[] | null, next: string[] | null) => entry({
    entityType: 'receipt_template', action, changes: [change('content', old, next), change('name', old && ['Kecil'], next && ['Kecil Baru'])],
  })

  it('says it changed only when there was one before and after', () => {
    const updated = row('updated', ['0a1b'], ['2c3d'])
    expect(summary(updated)).toEqual({ text: 'Isi: diubah', more: 1 })
    expect(detailLines(updated)[0]).toMatchObject({ before: '-', after: 'Isi diubah' })
  })

  it('leaves it out of the summary of a new or a deleted one, and calls it neither in the detail', () => {
    const created = row('created', null, ['2c3d'])
    expect(summary(created)).toEqual({ text: 'Nama: Kecil Baru', more: 1 })
    expect(detailLines(created)[0]).toMatchObject({ before: '-', after: 'Ada isi' })
    const deleted = row('deleted', ['0a1b'], null)
    expect(summary(deleted)).toEqual({ text: 'Nama: Kecil', more: 1 })
    expect(detailLines(deleted)[0]).toMatchObject({ before: 'Ada isi', after: '-' })
  })
})

describe('rows with alike texts', () => {
  it('shows both sides of a list whose names did not change, such as two outlets of one name', () => {
    const same = entry({ entityType: 'promotion', changes: [change('outlets', ['BSD'], ['BSD'])] })
    const [line] = detailLines(same)
    expect([line.before, line.after, line.list]).toEqual(['BSD', 'BSD', undefined])
    expect(summary(same).text).toBe('Outlet: BSD → BSD')
  })

  it('gives every line its own id', () => {
    const twice = [change('price', ['1'], ['2'], 'Sunset 30ml'), change('price', ['3'], ['4'], 'Sunset 30ml')]
    const ids = detailLines(entry({ changes: twice })).map((l) => l.id)
    expect(new Set(ids).size).toBe(2)
  })
})

describe('summary', () => {
  it('shows the first difference and counts the rest', () => {
    const changes = [change('name', ['A'], ['B']), change('price', ['1000'], ['2000'], '30ml'), change('price', null, ['3000'], '50ml')]
    expect(summary(entry({ changes }))).toEqual({ text: 'Nama: A → B', more: 2 })
  })

  it('shows one side for a new or a deleted record', () => {
    expect(summary(entry({ action: 'created', changes: [change('name', null, ['B'])] })).text).toBe('Nama: B')
    expect(summary(entry({ action: 'deleted', changes: [change('name', ['A'], null)] })).text).toBe('Nama: A')
  })

  it('shows what a list gained and lost', () => {
    const changes = [change('permissions', ['view_reports'], ['manage_products'])]
    expect(summary(entry({ entityType: 'user', changes })).text).toBe('Izin: Ditambah: Kelola Produk; Dihapus: Lihat Laporan')
  })

  it('counts the items of an ERP pull as items, not as changes', () => {
    const pulled = entry({ source: 'erp', action: 'pulled', changes: [change('items', null, ['A1 Satu', 'B2 Dua', 'C3 Tiga'])], changeCount: 3 })
    expect(summary(pulled)).toEqual({ text: '3 produk: A1 Satu, B2 Dua, …', more: 0 })
    expect(truncatedNote(pulled)).toBe('')
    expect(truncatedNote({ ...pulled, changeCount: 412 })).toBe('Hanya 3 dari 412 nama yang disimpan.')
    const off = entry({ action: 'pulled', changes: [change('deactivated', null, ['A1'])], changeCount: 1 })
    expect(summary(off).text).toBe('1 produk dinonaktifkan: A1')
    // Names of a pull are not something a list gained.
    const [names] = detailLines(off)
    expect([names.before, names.after, names.list]).toEqual(['-', 'A1', undefined])
  })

  it('says when not every change was kept', () => {
    const changes = [change('name', ['A'], ['B'])]
    expect(truncatedNote(entry({ changes }))).toBe('')
    expect(truncatedNote(entry({ changes, changeCount: 340 }))).toBe('Hanya 1 dari 340 perubahan yang disimpan.')
  })
})
