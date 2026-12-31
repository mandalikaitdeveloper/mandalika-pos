import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Outlet } from '@mandalika/api'
import { OutletCoverageField } from './OutletCoverageField'

const outlets = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }] as Outlet[]
const render = (role: 'admin' | 'manager' | 'cashier', value: Parameters<typeof OutletCoverageField>[0]['value']) =>
  renderToStaticMarkup(<OutletCoverageField role={role} value={value} onChange={() => {}} outlets={outlets} />)

describe('OutletCoverageField', () => {
  it('admin gets one optional outlet select, no radio or checklist', () => {
    const html = render('admin', { mode: 'all', homeId: '', outletIds: [] })
    expect(html).toContain('Semua Outlet (tanpa pembatasan)')
    expect(html.match(/<option/g)).toHaveLength(3)
    expect(html).not.toContain('type="radio"')
    expect(html).not.toContain('type="checkbox"')
  })
  it('cashier gets one required select without Semua Outlet', () => {
    const html = render('cashier', { mode: 'specific', homeId: '', outletIds: [] })
    expect(html).toContain('Pilih outlet')
    expect(html).not.toContain('Semua Outlet')
    expect(html).toContain('Pilih satu outlet untuk kasir.')
  })
  it('manager specific shows the checklist and Outlet utama limited to ticked outlets', () => {
    const html = render('manager', { mode: 'specific', homeId: 'b', outletIds: ['b'] })
    expect(html).toContain('Outlet tertentu')
    expect(html).toContain('Outlet utama')
    expect(html).toContain('1 dari 2 dipilih')
    expect(html).toContain('aria-label="Cari outlet"')
    expect(html.match(/<option/g)).toHaveLength(1)
  })
  it('manager with no choice shows the error; All hides the checklist', () => {
    expect(render('manager', { mode: 'none', homeId: '', outletIds: [] })).toContain('Pilih Semua Outlet atau minimal satu outlet.')
    expect(render('manager', { mode: 'all', homeId: '', outletIds: [] })).not.toContain('Outlet utama')
  })
})

describe('OutletCoverageField without the outlet list', () => {
  const values = {
    admin: { mode: 'all' as const, homeId: 'a', outletIds: [] },
    cashier: { mode: 'specific' as const, homeId: 'a', outletIds: ['a'] },
    manager: { mode: 'specific' as const, homeId: 'a', outletIds: ['a'] },
  }
  const without = (role: keyof typeof values, error: string | null) => renderToStaticMarkup(
    <OutletCoverageField role={role} value={values[role]} onChange={() => {}} outlets={undefined} error={error} onRetry={() => {}} />,
  )

  it.each(['admin', 'cashier', 'manager'] as const)('shows the %s neither every outlet nor none while it failed', (role) => {
    const html = without(role, 'gangguan')
    expect(html).toContain('Daftar outlet gagal dimuat. gangguan')
    expect(html).toContain('Coba lagi')
    expect(html).not.toContain('<select')
    expect(html).not.toContain('Semua Outlet (tanpa pembatasan)')
    expect(html).not.toContain('dipilih')
    expect(html).not.toContain('Belum ada outlet')
  })

  it.each(['admin', 'cashier', 'manager'] as const)('is loading for the %s before the list has answered', (role) => {
    const html = without(role, null)
    expect(html).toContain('Memuat daftar outlet')
    expect(html).not.toContain('<select')
    expect(html).not.toContain('dipilih')
    expect(html).not.toContain('gagal dimuat')
  })

  it('keeps a loaded list when a later load fails', () => {
    const html = renderToStaticMarkup(
      <OutletCoverageField role="admin" value={values.admin} onChange={() => {}} outlets={outlets} error="gangguan" />,
    )
    expect(html).toContain('Alpha')
    expect(html).not.toContain('gagal dimuat')
  })
})
