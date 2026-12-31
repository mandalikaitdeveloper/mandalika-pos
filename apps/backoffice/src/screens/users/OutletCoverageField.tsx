import { OutletChecklist } from '../../ui/OutletChecklist'
import type { Outlet } from '@mandalika/api'
import { Select, Field } from '../../ui/Field'
import { Button } from '../../ui/Button'
import { MessageStrip } from '../../ui/MessageStrip'
import { coverageError, setCoverageMode, toggleOutlet, type CoverageValue } from './coverage'
import type { Role } from './roles'

interface OutletCoverageFieldProps {
  role: Role
  specificOnly?: boolean
  displayName?: string
  value: CoverageValue
  onChange: (v: CoverageValue) => void
  /** Undefined until the list has loaded: no choice is shown then, and the stored one stays. */
  outlets: readonly Outlet[] | undefined
  /** Why the list could not be loaded. */
  error?: string | null
  onRetry?: () => void
}

function OutletsMissing({ error, onRetry }: Pick<OutletCoverageFieldProps, 'error' | 'onRetry'>) {
  if (!error) return <div role="status" aria-label="Memuat daftar outlet" className="h-10 animate-pulse rounded-md bg-paper-2" />
  return (
    <MessageStrip tone="error">
      Daftar outlet gagal dimuat. {error}{' '}
      <Button variant="secondary" size="sm" onClick={onRetry}>Coba lagi</Button>
    </MessageStrip>
  )
}

/** Outlet coverage of a user: one home outlet for a cashier, All or a ticked list (with a home) for a manager. An admin gets one optional outlet select (empty = every outlet). */
export function OutletCoverageField({ role, value, onChange, outlets, error: loadError, onRetry, displayName, specificOnly = false }: OutletCoverageFieldProps) {
  if (role === 'admin') {
    // A select without its options would show "Semua Outlet" for a user who has a home outlet.
    if (!outlets) return <OutletsMissing error={loadError} onRetry={onRetry} />
    return (
      <Select label="Outlet" value={value.homeId} onChange={(e) => onChange({ ...value, homeId: e.target.value })}>
        <option value="">Semua Outlet (tanpa pembatasan)</option>
        {outlets.map((o) => (
          <option key={o.id} value={o.id}>{o.name}</option>
        ))}
      </Select>
    )
  }
  const error = coverageError(role, value)
  if (role === 'cashier') {
    return (
      <div className="space-y-1">
        {outlets ? (
          <Select
            label="Outlet"
            value={value.homeId}
            onChange={(e) => onChange({ mode: 'specific', homeId: e.target.value, outletIds: e.target.value ? [e.target.value] : [] })}
          >
            <option value="">Pilih outlet</option>
            {outlets.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </Select>
        ) : <OutletsMissing error={loadError} onRetry={onRetry} />}
        {error && <p role="alert" className="text-[11px] text-danger">{error}</p>}
      </div>
    )
  }
  return <ManagerOutlets {...{ value, outlets, onChange, displayName, specificOnly, onRetry }} error={loadError} />
}

function ManagerOutlets({ value, outlets, onChange, displayName, specificOnly, error: loadError, onRetry }: Omit<OutletCoverageFieldProps, 'role'>) {
  const name = displayName?.trim().split(/\s+/)[0]
  const error = coverageError('manager', value)
  const ticked = outlets?.filter((o) => value.outletIds.includes(o.id)) ?? []
  return (
    <div className="space-y-4 border-t border-paper-2 pt-6">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="text-base font-semibold tracking-tight">Outlet penugasan</h3>
          {value.mode === 'specific' && outlets && (
            <span className="text-[13px] font-semibold text-brand" role="status">
              {ticked.length} dari {outlets.length} dipilih
            </span>
          )}
        </div>
        {value.mode === 'specific' && (
          <p className="mt-1 text-[13px] text-ink-500">Pilih minimal satu outlet untuk dikelola{name ? ' ' + name : ''}.</p>
        )}
      </div>
      {!specificOnly && (
        <Field label="Outlet">
          <div role="radiogroup" aria-label="Cakupan outlet" className="flex gap-4 text-sm text-ink-900">
            {(['all', 'specific'] as const).map((m) => (
              <label key={m} className="flex items-center gap-2">
                <input type="radio" name="outlet-coverage-mode" checked={value.mode === m} onChange={() => onChange(setCoverageMode(value, m))} />
                {m === 'all' ? 'Semua Outlet' : 'Outlet tertentu'}
              </label>
            ))}
          </div>
        </Field>
      )}
      {value.mode === 'specific' && !outlets && <OutletsMissing error={loadError} onRetry={onRetry} />}
      {value.mode === 'specific' && outlets && (
        <>
          <OutletChecklist label="Outlet yang dicakup" outlets={outlets} selected={value.outletIds}
            onToggle={id => onChange(toggleOutlet(value, id))} />
          {ticked.length > 0 && (
            <Select label={<>Outlet utama <span aria-hidden="true" className="text-danger">*</span></>} required
              hint={name ? `Outlet ini akan terbuka saat ${name} masuk.` : 'Outlet ini akan terbuka saat pengguna masuk.'}
              value={value.homeId} onChange={(e) => onChange({ ...value, homeId: e.target.value })}>
              {ticked.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </Select>
          )}
        </>
      )}
      {error && <p role="alert" className="text-xs text-danger">{specificOnly && !ticked.length ? 'Pilih minimal satu outlet.' : error}</p>}
    </div>
  )
}
