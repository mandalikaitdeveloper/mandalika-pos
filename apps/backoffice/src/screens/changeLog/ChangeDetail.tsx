import type { ChangeLogEntry } from '@mandalika/api'
import { Button } from '../../ui/Button'
import { MessageStrip } from '../../ui/MessageStrip'
import { SlideOver } from '../../ui/SlideOver'
import { exportTime } from '../loginHistory/exportLoginHistory'
import { actionLabel, detailLines, rowLabel, summary, truncatedNote, typeLabel, whoLabel } from './changeLogView'

export function ChangeBody({ entry }: { entry: ChangeLogEntry }) {
  const lines = detailLines(entry)
  const note = truncatedNote(entry)
  return (
    <div className="change-detail">
      <h3>{rowLabel(entry)}</h3>
      <dl>
        <div><dt>Jenis</dt><dd>{typeLabel(entry.entityType)}</dd></div>
        <div><dt>Tindakan</dt><dd>{actionLabel(entry.action)}</dd></div>
        <div><dt>Oleh</dt><dd>{whoLabel(entry)}</dd></div>
        <div><dt>Waktu (WIB)</dt><dd>{exportTime(entry.occurredAt)}</dd></div>
      </dl>
      {note && <MessageStrip tone="info">{note}</MessageStrip>}
      {lines.length === 0 ? (
        <MessageStrip tone="info">{summary(entry).text}</MessageStrip>
      ) : (
        <table>
          <caption className="sr-only">Bagian yang berubah</caption>
          <thead>
            <tr><th scope="col">Bagian</th><th scope="col">Sebelum</th><th scope="col">Sesudah</th></tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <th scope="row">{line.label}</th>
                <td>{line.before}</td>
                <td>
                  {line.list ? (
                    <>
                      {line.list.added.length > 0 && <p>Ditambah: {line.list.added.join(', ')}</p>}
                      {line.list.removed.length > 0 && <p>Dihapus: {line.list.removed.join(', ')}</p>}
                    </>
                  ) : line.after}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export function ChangeDetail({ entry, onClose }: { entry: ChangeLogEntry; onClose: () => void }) {
  return (
    <SlideOver open docked width="lg" dirty={false} title="Detail perubahan" onClose={onClose}
      footer={
        <SlideOver.Footer>
          <Button variant="secondary" onClick={onClose}>Tutup detail</Button>
        </SlideOver.Footer>
      }
    >
      <ChangeBody entry={entry} />
    </SlideOver>
  )
}
