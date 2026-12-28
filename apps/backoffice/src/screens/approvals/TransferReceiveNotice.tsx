import type { ApprovalQueueItem } from '@mandalika/api'
import { fmtDateTime } from '../requisitions/requisitionStatus'
import { navigate } from '../../lib/router/navigate'
import { Button } from '../../ui/Button'
import { MessageStrip } from '../../ui/MessageStrip'
import { SlideOver } from '../../ui/SlideOver'
import { transferHash } from '../transfers/transferRoute'
import { approvalTypeLabel } from './approvalFilters'

/** A transfer count with a difference in the queue: what waits and where to read it. */
export function TransferReceiveNotice({ item, onClose }: { item: ApprovalQueueItem; onClose: () => void }) {
  return (
    <SlideOver open docked width="md" title={item.number || approvalTypeLabel(item.type)} subtitle={approvalTypeLabel(item.type)}
      onClose={onClose} footer={
        <SlideOver.Footer>
          <Button variant="secondary" onClick={onClose}>Kembali ke antrean</Button>
          <Button onClick={() => void navigate(transferHash({ kind: 'detail', id: item.id }))}>Buka Transfer</Button>
        </SlideOver.Footer>
      }>
      <div className="space-y-4 text-sm text-ink-700">
        <p>{item.locationName || '—'} · dihitung oleh {item.requestedByName ?? '—'} · {fmtDateTime(item.at)}</p>
        <MessageStrip tone="info">
          Penerimaan dengan selisih menunggu persetujuan. Stok tujuan belum bertambah. Keputusannya belum bisa diambil dari halaman ini.
        </MessageStrip>
      </div>
    </SlideOver>
  )
}
