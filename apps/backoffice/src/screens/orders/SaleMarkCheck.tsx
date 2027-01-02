import type { Order } from '@mandalika/api'
import { format, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import { Check } from 'lucide-react'
import { useAuth } from '../../auth'
import { canCheckSaleMarks } from '../../lib/navAccess'
import { checkState } from '../../lib/saleMarks'
import { Button } from '../../ui/Button'
import { Textarea } from '../../ui/Field'
import type { useSaleCheck } from './useSaleCheck'

interface Props {
  order: Order
  check: ReturnType<typeof useSaleCheck>
  /** The order is not known to be current, so nothing is sent. */
  blocked: boolean
}

/** The check of a sale's price and gift marks by a second person: its state, or the form that closes them. */
export function SaleMarkCheck({ order, check, blocked }: Props) {
  const { user } = useAuth()
  const { note, setNote, sending, failure, missing, saved, heading, send } = check
  const state = checkState(order)
  if (state === null) return null
  // A conflict explains why the sale changed; any other failure says nothing once the sale is no longer open.
  const error = failure && (failure.conflict || state === 'open') ? failure.message : ''

  const form = () => {
    if (order.cashierId === user?.id) return <p>Tanda ini harus dicek orang lain karena Anda kasir transaksi ini.</p>
    if (!canCheckSaleMarks(user)) return <p>Belum dicek. Pemeriksaan butuh izin Batalkan Transaksi.</p>
    return <>
      <Textarea label="Alasan *" required value={note} maxLength={500} disabled={sending}
        error={missing && !note.trim() ? 'Alasan wajib diisi.' : undefined}
        hint="Nama, waktu, dan alasan Anda tersimpan dan tidak bisa diubah. Harga, total, dan stok tidak berubah."
        onChange={(e) => setNote(e.target.value)} />
      {blocked && <p className="text-[13px] text-ink-700">Tombol aktif setelah data terbaru transaksi ini dimuat.</p>}
      <Button variant="secondary" loading={sending} disabled={blocked} icon={<Check size={16} />} onClick={() => void send()}>
        Tandai sudah dicek
      </Button>
    </>
  }

  return (
    <section aria-label="Pemeriksaan" className="space-y-3 border-t border-paper-2 pt-4">
      <h3 ref={heading} tabIndex={-1} className="text-base font-semibold focus:outline-none">Pemeriksaan</h3>
      {/* Outside the form: after a conflict the sale is loaded again and the form is gone, the message stays. */}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {/* Always there, so that a result that appears in it is read out. */}
      <div role="status" className="space-y-3">
        {state === 'checked' && order.markCheck ? <>
          <p>
            Dicek oleh <strong>{order.markCheck.checkedByName || '—'}</strong>
            {' · '}{format(parseISO(order.markCheck.checkedAt), 'dd MMM yyyy HH:mm', { locale: idLocale })}
          </p>
          <p className="whitespace-pre-wrap">{order.markCheck.note}</p>
        </> : state === 'cancelled' ? <p>Transaksi dibatalkan, jadi tandanya tidak perlu dicek.</p>
          : saved && <p>Pemeriksaan tersimpan.</p>}
      </div>
      {state === 'open' && !saved && form()}
    </section>
  )
}
