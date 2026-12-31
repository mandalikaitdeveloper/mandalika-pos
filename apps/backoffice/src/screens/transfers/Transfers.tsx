import type { Outlet, Warehouse } from '@mandalika/api'
import { api } from '../../api'
import { useAuth } from '../../auth'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { navigate } from '../../lib/router/navigate'
import { useRoute } from '../../lib/router/useRoute'
import { TransferDetail } from './TransferDetail'
import { transferAccessOf } from './transferEnds'
import { TransferForm } from './TransferForm'
import { TransferList } from './TransferList'
import { transferHash, transferViewFromPath } from './transferRoute'

export function Transfers() {
  // The view lives in the path: #/inventori/transfer, /baru, /<id>.
  const view = transferViewFromPath(useRoute().path)
  const toList = () => void navigate(transferHash({ kind: 'list' }))
  const { user } = useAuth()
  // Locations for the create form and the list filter (loaded once at this level).
  const oq = usePolledQuery<Outlet[]>(() => api.listOutlets(), [])
  const wq = usePolledQuery<Warehouse[]>(() => api.listWarehouses(), [])

  if (view.kind === 'create') {
    return (
      <TransferForm
        outlets={oq.data ?? []}
        warehouses={wq.data ?? []}
        access={transferAccessOf(user)}
        locationError={oq.error ?? wq.error}
        onRetryLocations={() => { void oq.refetch(); void wq.refetch() }}
        onCancel={toList}
        onCreated={(id) => void navigate(transferHash({ kind: 'detail', id }), { replace: true })}
      />
    )
  }
  if (view.kind === 'detail') {
    return <TransferDetail id={view.id} onBack={toList} />
  }
  return (
    <TransferList
      outlets={oq.data ?? []}
      warehouses={wq.data ?? []}
      onCreate={() => void navigate(transferHash({ kind: 'create' }))}
      onOpen={(id) => void navigate(transferHash({ kind: 'detail', id }))}
    />
  )
}
