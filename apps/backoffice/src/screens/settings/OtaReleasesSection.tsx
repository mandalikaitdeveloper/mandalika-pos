import { useState } from 'react'
import type { OtaRelease, OtaReleaseList, Outlet } from '@mandalika/api'
import { api } from '../../api'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { fmtWib } from '../../lib/fmtWib'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DataTable, type Column } from '../../ui/DataTable'
import { Select } from '../../ui/Field'
import { MessageStrip } from '../../ui/MessageStrip'
import { useToast } from '../../ui/Toast'
import {
  apkText, openQuestion, pilotQuestion, releaseActions, releaseTypeText, STATUS, withdrawQuestion, type ReleaseAction,
} from './otaReleasesView'
import './otaReleases.css'

type Asking =
  | { kind: ReleaseAction; release: OtaRelease }
  | { kind: 'pilot'; outletId: string; outletName: string }

const ACTION_LABEL = { open: 'Buka untuk semua', withdraw: 'Tarik' } as const

function actionName(action: ReleaseAction, r: OtaRelease) {
  const which = `versi ${r.version}, APK ${apkText(r.nativeVersionCode)}`
  return action === 'open' ? `${ACTION_LABEL.open}: ${which}` : `${ACTION_LABEL.withdraw} ${which}`
}

function columns(all: OtaRelease[], ask: (a: Asking) => void): Column<OtaRelease>[] {
  return [
    { id: 'version', header: 'Versi', nowrap: true, cell: (r) => <span className="font-semibold">{r.version}</span> },
    { id: 'apk', header: 'APK', align: 'right', cell: (r) => apkText(r.nativeVersionCode) },
    { id: 'status', header: 'Status', cell: (r) => <Badge tone={STATUS[r.status].tone} dot>{STATUS[r.status].label}</Badge> },
    { id: 'type', header: 'Jenis', cell: (r) => releaseTypeText(r.releaseType) },
    { id: 'published', header: 'Diterbitkan', cell: (r) => <>
      <time dateTime={r.createdAt} className="block">{fmtWib(r.createdAt)} WIB</time>
      <span className="block text-xs text-ink-700">{r.createdByName ?? '—'}</span>
    </> },
    { id: 'commit', header: 'Commit', nowrap: true, cell: (r) => <span title={r.commitSha ?? undefined}>{r.commitSha?.slice(0, 7) ?? '—'}</span> },
    { id: 'checksum', header: 'Checksum', nowrap: true, cell: (r) => <span title={r.checksum}>{r.checksum.slice(0, 12)}</span> },
    { id: 'actions', header: 'Aksi', cell: (r) => (
      <div className="flex flex-wrap gap-2">
        {releaseActions(r, all).map((action) => (
          <Button key={action} size="sm" variant="secondary" aria-label={actionName(action, r)}
            onClick={() => ask({ kind: action, release: r })}>{ACTION_LABEL[action]}</Button>
        ))}
      </div>
    ) },
  ]
}

/** Tablet updates, admin only: the pilot outlet and the releases. Every change is saved at once. */
export function OtaReleasesSection() {
  const q = usePolledQuery<OtaReleaseList>(() => api.listOtaReleases(), [])
  const outlets = usePolledQuery<Outlet[]>(() => api.listOutlets(), [])
  const toast = useToast()
  const [asking, setAsking] = useState<Asking | null>(null)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)

  const releases = q.data?.releases ?? []
  const pilotId = q.data?.pilotOutletId ?? null
  const pilotName = q.data?.pilotOutletName ?? null
  const active = (outlets.data ?? []).filter((o) => o.isActive)

  const ask = (next: Asking | null) => {
    setRefusal(null)
    setAsking(next)
  }
  const change = async (call: () => Promise<unknown>, done: string) => {
    setBusy(true)
    setRefusal(null)
    try {
      await call()
      await q.refetch()
      setAsking(null)
      toast({ message: done, tone: 'ok' })
    } catch (e: unknown) {
      setRefusal(e instanceof Error ? e.message : 'Perubahan gagal disimpan.')
    } finally {
      setBusy(false)
    }
  }
  const savePilot = (outletId: string) => change(() => api.setOtaPilotOutlet(outletId), 'Outlet pilot disimpan.')
  const choosePilot = (outletId: string) => {
    const outlet = active.find((o) => o.id === outletId)
    if (!outlet) return
    if (releases.some((r) => r.status === 'pilot')) ask({ kind: 'pilot', outletId, outletName: outlet.name })
    else void savePilot(outletId)
  }
  const confirm = () => {
    if (!asking) return
    if (asking.kind === 'pilot') return savePilot(asking.outletId)
    const { id, version } = asking.release
    return asking.kind === 'open'
      ? change(() => api.openOtaRelease(id), `Versi ${version} dibuka untuk semua tablet.`)
      : change(() => api.withdrawOtaRelease(id), `Versi ${version} ditarik.`)
  }
  const question = asking && (asking.kind === 'pilot'
    ? pilotQuestion(releases.filter((r) => r.status === 'pilot'), asking.outletName, !!pilotId)
    : asking.kind === 'open' ? openQuestion(asking.release, pilotName) : withdrawQuestion(asking.release, pilotName))

  return (
    <section aria-labelledby="ota-releases-title" className="ota-releases space-y-4 text-sm">
      <div>
        <h2 id="ota-releases-title" className="text-base font-semibold">Rilis aplikasi</h2>
        <p className="text-ink-700">Rilis baru hanya sampai ke tablet outlet pilot. Setelah terbukti baik, buka untuk semua tablet.</p>
      </div>

      {q.data && <>
        <div className="max-w-xs">
          <Select label="Outlet pilot" hint="Disimpan langsung." value={pilotId ?? ''} disabled={busy}
            onChange={(e) => choosePilot(e.target.value)}>
            <option value="" disabled>Pilih outlet</option>
            {pilotId && !active.some((o) => o.id === pilotId) && (
              // Until the outlet list is there, nothing says the outlet is inactive.
              <option value={pilotId}>{outlets.data ? `${pilotName} (nonaktif)` : pilotName}</option>
            )}
            {active.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </div>
        {outlets.error && (
          <MessageStrip tone="error">
            Gagal memuat daftar outlet. {outlets.error}{' '}
            <Button variant="secondary" size="sm" onClick={() => void outlets.refetch()}>Coba lagi</Button>
          </MessageStrip>
        )}
        {!asking && refusal && <MessageStrip tone="error">{refusal}</MessageStrip>}
        {!pilotId && <MessageStrip tone="warning">
          Outlet pilot belum dipilih. Rilis baru tidak sampai ke tablet mana pun sampai outlet dipilih atau rilis dibuka untuk semua.
        </MessageStrip>}
        <MessageStrip tone="info">
          Tablet yang belum terhubung ke outlet, atau yang versinya belum mengirim outlet, hanya menerima rilis yang sudah dibuka untuk semua.
        </MessageStrip>
      </>}

      {releases.some((r) => r.status === 'unavailable') && <MessageStrip tone="info">
        Rilis berstatus Tidak ditawarkan menyimpan berkasnya di luar penyimpanan server ini, jadi tidak sampai ke tablet mana pun.
      </MessageStrip>}

      <DataTable caption="Rilis aplikasi" title="Daftar rilis" titleCount={q.data && releases.length}
        columns={columns(releases, ask)} rows={releases} rowKey={(r) => r.id} loading={q.loading && !q.data}
        error={q.error && (q.data ? 'Pembaruan gagal. Daftar masih menampilkan data terakhir. ' : 'Gagal memuat rilis aplikasi. ') + q.error}
        onRetry={() => void q.refetch()}
        empty={<p className="p-5 text-center text-ink-700">Belum ada rilis aplikasi. Rilis muncul di sini setelah diterbitkan.</p>}
      />

      {asking && question && (
        <ConfirmDialog open {...question} busy={busy} error={refusal}
          tone={asking.kind === 'withdraw' ? 'danger' : 'default'} initialFocus="cancel"
          onConfirm={confirm} onCancel={() => ask(null)} />
      )}
    </section>
  )
}
