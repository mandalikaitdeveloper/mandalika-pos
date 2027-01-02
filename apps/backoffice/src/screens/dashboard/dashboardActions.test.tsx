import { renderToStaticMarkup } from 'react-dom/server'
import { ClipboardList } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { NavBadgeContext } from '../../shell/navBadges'
import { DashboardActions } from './OverviewCards'

vi.mock('../../lib/router/Link', () => ({ Link: ({ children }: { children: unknown }) => <a>{children as string}</a> }))

describe('DashboardActions', () => {
  it('says that a count is not known, in a neutral badge', () => {
    const model = {
      actionTitle: 'Perlu tindakan',
      actions: [{ key: 'approvals', id: 'approvals', icon: ClipboardList, title: 'Persetujuan', detail: 'd', to: '/x' }],
    } as unknown as Parameters<typeof DashboardActions>[0]['model']
    const html = renderToStaticMarkup(
      <NavBadgeContext value={() => ({ count: null, tone: 'neutral', label: 'x' })}><DashboardActions model={model} /></NavBadgeContext>,
    )
    expect(html).toContain('Belum diketahui')
    expect(html).not.toContain('bg-danger-bg')
  })

  it('gives the Stok Minus card its own number, not the Laporan one, and other report cards none', () => {
    const card = (key: string, title: string) => ({ key, id: 'reports', icon: ClipboardList, title, detail: 'd', to: '/' + key })
    const model = {
      actionTitle: 'Perlu tindakan', actions: [card('oversell', 'Stok minus'), card('refund', 'Refund')],
    } as unknown as Parameters<typeof DashboardActions>[0]['model']
    const html = renderToStaticMarkup(
      <NavBadgeContext value={(id) => ({ count: id === 'oversell' ? 3 : 5, tone: 'warn', label: 'x' })}>
        <DashboardActions model={model} />
      </NavBadgeContext>,
    )
    const [oversell, refund] = html.split('</li>')
    expect(oversell).toContain('>3<')
    expect(oversell).not.toContain('>5<')
    expect(refund).not.toMatch(/>[35]</)
  })
})
