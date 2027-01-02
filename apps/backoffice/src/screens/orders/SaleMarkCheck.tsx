import { useState } from 'react'
import type { Order } from '@mandalika/api'
import { format, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import { Check } from 'lucide-react'
import { api } from '../../api'
import { useAuth } from '../../auth'
import { canCheckSaleMarks } from '../../lib/navAccess'
import { SALE_MARKS_CHANGED, checkState, submitSaleCheck } from '../../lib/saleMarks'
import { Button } from '../../ui/Button'
import { Textarea } from '../../ui/Field'

interface Props {
  order: Order
  /** The typed reason, held by the panel so that it survives the refund and void forms. */
  note: string
  onNote: (note: string) => void
  /** The order is not known to be current, so nothing is sent. */
  blocked: boolean
  /** Load the order and the list again. */
  onDone: (result: { completed: boolean }) => Promise<void>
}

/** The check of a sale's price and gift marks by a second person: its state, or the form that closes them. */
export function SaleMarkCheck({ order, note, onNote, blocked, onDone }: Props) {
  const { user } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [missing, setMissing] = useState(false)
  const state = checkState(order)
  if (state === null) return null

  const send = async () => {
    if (busy || blocked) return
    if (!note.trim()) { setMissing(true); return }
    setBusy(true)
    setError('')
    const result = await submitSaleCheck(api, order.id, note)
    if (!result.ok) setError(result.message)
    if (result.ok || result.conflict) {
      if (result.ok) onNote('')
      await onDone({ completed: true })
      window.dispatchEvent(new Event(SALE_MARKS_CHANGED))
    }
    setBusy(false)
  }

  const form = () => {
    if (order.cashierId === user?.id) return <p>Tanda ini harus dicek orang lain karena Anda kasir transaksi ini.</p>
    if (!canCheckSaleMarks(user)) return <p>Belum dicek. Pemeriksaan butuh izin Batalkan Transaksi.</p>
    return <>
      <Textarea label="Alasan *" required value={note} maxLength={500} disabled={busy}
        error={missing && !note.trim() ? 'Alasan wajib diisi.' : undefined}
        hint="Nama, waktu, dan alasan Anda tersimpan dan tidak bisa diubah. Harga, total, dan stok tidak berubah."
        onChange={(e) => onNote(e.target.value)} />
      {blocked && <p className="text-[13px] text-ink-700">Tombol aktif setelah data terbaru transaksi ini dimuat.</p>}
      <Button variant="secondary" loading={busy} disabled={blocked} icon={<Check size={16} />} onClick={() => void send()}>
        Tandai sudah dicek
      </Button>
    </>
  }

  return (
    <section aria-label="Pemeriksaan" className="space-y-3 border-t border-paper-2 pt-4">
      <h3 className="text-base font-semibold">Pemeriksaan</h3>
      {/* Outside the form: after a conflict the sale is loaded again and the form is gone, the message stays. */}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {state === 'checked' && order.markCheck ? <>
        <p>
          Dicek oleh <strong>{order.markCheck.checkedByName || '—'}</strong>
          {' · '}{format(parseISO(order.markCheck.checkedAt), 'dd MMM yyyy HH:mm', { locale: idLocale })}
        </p>
        <p className="whitespace-pre-wrap">{order.markCheck.note}</p>
      </> : state === 'cancelled' ? <p>Transaksi dibatalkan, jadi tandanya tidak perlu dicek.</p> : form()}
    </section>
  )
}
