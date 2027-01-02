import { ChevronRight } from 'lucide-react'
import { Modal } from '../../ui/Modal'
import { type ReactNode, useState } from 'react'
import { Card } from '../../ui/Card'
import { Select } from '../../ui/Field'
import { RankedList } from './components'
import { RANK_ORDER_OPTIONS, rankingView, type RankOrder } from './rankingView'

interface RankedProduct {
  name: string
  qty: number
}

interface ProductRankingProps {
  wide?: boolean
  salesWarning?: ReactNode
  top: readonly RankedProduct[]
  bottom: readonly RankedProduct[]
}

/** Keep the preview height stable while the full ranking is open. */
export function ProductRanking({ top, bottom, wide, salesWarning }: ProductRankingProps) {
  const [order, setOrder] = useState<RankOrder>('top')
  const [open, setOpen] = useState(false)
  const view = rankingView(top, bottom, order)
  const list = (items: readonly RankedProduct[]) => (
    <RankedList rows={items.map(p => ({ name: p.name, right: `${p.qty.toLocaleString('id-ID')} pcs` }))}
      empty="Belum ada penjualan" />
  )
  return (
    <Card className={wide ? 'overview-ranking overview-wide' : 'overview-ranking'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">Peringkat produk</h2>
        <Select aria-label="Urutan peringkat" className="w-auto lg:h-9" value={order} onChange={e => setOrder(e.target.value as RankOrder)}>
          {RANK_ORDER_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      </div>
      <div className="my-2 grow">{list(view.rows)}</div>
      {view.detailLabel && <div className="overview-foot">
        <button type="button" className="overview-link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {view.detailLabel}<ChevronRight aria-hidden="true" size={16} />
        </button>
      </div>}
      <Modal open={open} onClose={() => setOpen(false)} title="Peringkat produk"
        subtitle={order === 'top' ? 'Terlaris · Unit terjual per varian' : 'Terbawah · Unit terjual per varian'}>
        {salesWarning}
        {list(view.all)}
      </Modal>
    </Card>
  )
}
