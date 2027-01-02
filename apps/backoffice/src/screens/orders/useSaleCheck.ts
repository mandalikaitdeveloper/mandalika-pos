import { useRef, useState } from 'react'
import { api } from '../../api'
import { SALE_MARKS_CHANGED, submitSaleCheck, type SaleCheckFailure } from '../../lib/saleMarks'

/**
 * The check being written and sent. The order panel holds it, so that it knows when a check is on its way and the
 * typed reason and the answer survive a look at the refund or void form.
 */
export function useSaleCheck(id: string, blocked: boolean, reload: () => Promise<void>) {
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<SaleCheckFailure | null>(null)
  const [missing, setMissing] = useState(false)
  // Saved, though the sale on screen may still be the one from before (its reload failed or is still running).
  const [saved, setSaved] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)

  const send = async () => {
    if (sending || blocked) return
    if (!note.trim()) { setMissing(true); return }
    setSending(true)
    setFailure(null)
    const result = await submitSaleCheck(api, id, note)
    setSending(false)
    // The button was held during the send and the form may go now, so the focus moves to the section's heading.
    heading.current?.focus()
    if (result.ok) {
      setSaved(true)
      setNote('')
    } else {
      setFailure(result)
      if (!result.reload) return
    }
    await reload()
    window.dispatchEvent(new Event(SALE_MARKS_CHANGED))
  }

  return { note, setNote, sending, failure, missing, saved, heading, send }
}
