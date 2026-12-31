import type { Outlet } from '@mandalika/api'
import { api } from '../../api'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { LocationEditor, type EditorProps } from './LocationEditor'
import { outletFormBody } from './outletBody'

export function OutletFormModal(props: EditorProps<Outlet>) {
  const settings = usePolledQuery(() => api.getAppSettings(), [], 600000, { retryFast: true })
  // Unknown until the settings have loaded: the form then names no number of days.
  const companyLead = settings.data ? settings.data.leadTimeDays ?? 3 : null

  return <LocationEditor {...props} kind="outlet" companyLead={companyLead} companyLeadError={settings.data ? null : settings.error}
    onRetryCompanyLead={() => void settings.refetch()} submit={async form => {
    const body = outletFormBody(form, form.code.trim().toUpperCase())
    if (props.editing) await api.updateOutlet(props.editing.id, body)
    else await api.createOutlet(body)
  }} />
}
