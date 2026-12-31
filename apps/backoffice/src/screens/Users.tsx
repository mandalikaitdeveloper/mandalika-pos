import { useEffect, useReducer, useState } from 'react'
import { ApiError, fetchAllPages, type User, type CustomRole, type Outlet } from '@mandalika/api'
import { ChevronDown, Edit2, Users as UsersIcon, Shield, Plus, Trash2 } from 'lucide-react'
import { api } from '../api'
import { useAuth } from '../auth'
import { usePolledQuery } from '../hooks/usePolledQuery'
import { FULL_LIST_POLL_MS } from '../hooks/fullListPoll'
import { exportToCSV } from '../lib/csvUtils'
import { Button } from '../ui/Button'
import { Field, Input, ListSearch, Select } from '../ui/Field'
import { DataTable } from '../ui/DataTable'
import { ExportButton } from '../ui/ExportButton'
import { SlideOver } from '../ui/SlideOver'
import { useConfirm } from '../ui/ConfirmDialog'
import { useToast } from '../ui/Toast'
import { Card } from '../ui/Card'
import { Badge } from '../ui/Badge'
import { IconButton } from '../ui/IconButton'
import { EmptyState } from '../ui/EmptyState'
import { MessageStrip } from '../ui/MessageStrip'
import { TableSkeleton } from '../components/Skeleton'
import { Avatar } from '../ui/Avatar'
import { PageHeader } from '../ui/PageHeader'
import { Tabs } from '../ui/Tabs'
import { useScreenTabs } from '../lib/router/useScreenTabs'
import { PERMS, PermissionPicker } from './users/PermissionPicker'
import { AccessMatrix, ProfilePicker } from './users/ProfilePicker'
import { ACCESS_PROFILES, matchingProfile, applyProfile, type AccessProfile } from './users/accessProfiles'
import { accessLoss, lossConsequence, permissionChanges } from './users/permissionChanges'
import { AddUserModal, type NewUserForm } from './users/AddUserModal'
import { RoleModal } from './users/RoleModal'
import { ResetPasswordModal } from './users/ResetPasswordModal'
import { UNLOCK_PIN_NOTE, unlockReceivePin } from './users/unlockPin'
import { RolePicker } from './users/RolePicker'
import { formRights, keepsRights, rowRights, type UserRights } from './users/rights'
import { ROLE_LABEL, roleFormProblem, type Role } from './users/roles'
import { userColumns } from './users/userColumns'
import { errorText } from './users/formError'
import { renameError, renamePayload } from './users/displayName'
import { OutletCoverageField } from './users/OutletCoverageField'
import { EMPTY_COVERAGE, coverageError, coverageForRole, coverageFromUser, coveragePayload, outletLabel, type CoverageValue } from './users/coverage'

type EditUserState = {
  editingUser: User | null
  editName: string
  editRole: Role
  profile?: AccessProfile
  editPerms: string[]
  editCoverage: CoverageValue
  pin: string
  clearPin: boolean
}

type EditUserAction =
  | { type: 'OPEN_EDIT'; user: User }
  | { type: 'SET_NAME'; value: string }
  | { type: 'SET_PROFILE'; value?: AccessProfile }
  | { type: 'SET_ROLE'; value: Role }
  | { type: 'SET_PERMS'; value: string[] }
  | { type: 'TOGGLE_PERM'; perm: string }
  | { type: 'SET_COVERAGE'; value: CoverageValue }
  | { type: 'SET_PIN'; value: string }
  | { type: 'SET_CLEAR_PIN'; value: boolean }
  | { type: 'SAVED'; id: string; sent: Partial<UserRights> & { displayName?: string } }
  | { type: 'CLOSE' }

/** The home outlet an admin being edited already had, restored if the role is toggled away and back. */
const originalAdminHome = (u: User | null): string => (u?.role === 'admin' ? (u.outletId ?? '') : '')

const blankUser: NewUserForm = {
  displayName: '', email: '', password: '', role: 'cashier', coverage: EMPTY_COVERAGE, permissions: ['void_own_shift'],
}

const initialEditUser: EditUserState = {
  editingUser: null,
  editName: '',
  editRole: 'cashier',
  editPerms: [],
  editCoverage: EMPTY_COVERAGE,
  pin: '',
  clearPin: false,
}

const editUserReducer = (state: EditUserState, action: EditUserAction): EditUserState => {
  switch (action.type) {
    case 'OPEN_EDIT':
      return {
        editingUser: action.user,
        profile: matchingProfile(action.user),
        editName: action.user.displayName,
        editRole: action.user.role as Role,
        editPerms: action.user.permissions || [],
        editCoverage: coverageFromUser(action.user),
        pin: '',
        clearPin: false,
      }
    case 'SET_NAME':
      return { ...state, editName: action.value }
    case 'SET_PROFILE': {
      if (!action.value) return { ...state, profile: undefined }
      const next = applyProfile(action.value, state.editRole, state.editCoverage, originalAdminHome(state.editingUser))
      return { ...state, profile: next.profile, editRole: next.role, editPerms: next.permissions, editCoverage: next.coverage }
    }
    case 'SET_ROLE':
      return { ...state, editRole: action.value, editCoverage: coverageForRole(state.editRole, action.value, state.editCoverage, originalAdminHome(state.editingUser)) }
    case 'SET_PERMS':
      return { ...state, editPerms: action.value }
    case 'TOGGLE_PERM':
      return {
        ...state,
        editPerms: state.editPerms.includes(action.perm)
          ? state.editPerms.filter((x) => x !== action.perm)
          : [...state.editPerms, action.perm],
      }
    case 'SET_COVERAGE':
      return { ...state, editCoverage: action.value }
    case 'SET_PIN':
      return { ...state, pin: action.value, clearPin: false }
    case 'SET_CLEAR_PIN':
      return { ...state, clearPin: action.value }
    // What was sent is the new base, never the server's answer: that can already hold somebody else's change.
    // The fields and the typed PIN stay.
    case 'SAVED':
      return state.editingUser?.id === action.id ? { ...state, editingUser: { ...state.editingUser, ...action.sent } } : state
    case 'CLOSE':
      return { ...state, editingUser: null, pin: '', clearPin: false }
    default:
      return state
  }
}

function EditIdentity({ user, name, error, onChange }: {
  user: User
  name: string
  error: string | null
  onChange: (value: string) => void
}) {
  const [renaming, setRenaming] = useState(false)
  return (
    <div className="flex items-center gap-3 border-b border-paper-2 pb-6">
      <Avatar user={user} className="size-12 bg-paper-1 text-base text-brand" />
      <div className="min-w-0 flex-1">
        {renaming ? (
          <Input label="Nama pengguna" autoFocus autoComplete="off" value={name} error={error}
            hint="Pesanan lama tetap memakai nama saat penjualan terjadi."
            onChange={e => onChange(e.target.value)} />
        ) : (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 wrap-anywhere text-base font-semibold">{name}</p>
            <IconButton label="Ubah nama" onClick={() => setRenaming(true)}>
              <Edit2 size={15} aria-hidden="true" />
            </IconButton>
          </div>
        )}
        <p className="wrap-anywhere text-sm text-ink-500">{user.email}</p>
      </div>
    </div>
  )
}

export default function Users() {
  const { user: me } = useAuth()
  const toast = useToast()
  const confirm = useConfirm()
  const uq = usePolledQuery<User[]>(() => fetchAllPages((page, limit) => api.listUsers(page, limit)), [], FULL_LIST_POLL_MS)
  const rq = usePolledQuery<CustomRole[]>(() => api.listCustomRoles(), [])
  const oq = usePolledQuery<Outlet[]>(() => api.listOutlets(), [])
  const users = uq.data ?? []
  const roles = rq.data ?? []
  const outlets = oq.data ?? []
  const outletNameOf = (id: string) => outlets.find((o) => o.id === id)?.name ?? '—'
  const { strip: tabStrip, tab: routedTab, setTab } = useScreenTabs<'users' | 'roles'>('users', me)
  const tab = routedTab ?? 'users'

  const [editUser, dispatch] = useReducer(editUserReducer, initialEditUser)
  const { editingUser, editName, editRole, editPerms, editCoverage, pin, clearPin } = editUser
  const [busy, setBusy] = useState(false)
  const [resetTarget, setResetTarget] = useState<User | null>(null)
  const [resetNotice, setResetNotice] = useState<string | null>(null)
  const [unlockNote, setUnlockNote] = useState<{ ok: boolean; message: string } | null>(null)
  const [unlocking, setUnlocking] = useState(false)
  // The row being read for the form. A newer click, or anything that drops it, makes the older answer late.
  const [opening, setOpening] = useState<{ id: string } | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [profileFilter, setProfileFilter] = useState('')
  const [pinOpen, setPinOpen] = useState(false)
  const term = search.trim().toLocaleLowerCase('id')
  const filteredUsers = users.filter(u =>
    (!profileFilter || (matchingProfile(u)?.id ?? 'manual') === profileFilter) &&
    (!term || [u.displayName, u.email].some(text => text?.toLocaleLowerCase('id').includes(term))),
  )
  const activeProfile = ACCESS_PROFILES.find(p => p.id === profileFilter)?.label ?? 'Manual'
  const resetFilters = () => { setSearch(''); setProfileFilter('') }
  const nameError = renameError(editingUser?.displayName ?? '', editName)
  const pinError = !clearPin && pin && pin.length < 4 ? 'Masukkan 4–8 digit.' : null

  const [matrixOpen, setMatrixOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [nf, setNf] = useState<NewUserForm>(blankUser)

  const [roleOpen, setRoleOpen] = useState(false)
  const [editingRole, setEditingRole] = useState<CustomRole | null>(null)
  const [roleForm, setRoleForm] = useState({ name: '', permissions: [] as string[] })
  const [delRole, setDelRole] = useState<CustomRole | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [addError, setAddError] = useState<string | null>(null)
  const [roleError, setRoleError] = useState<string | null>(null)

  // The form is opened with the row the server has now, never with the row of the list.
  const refetchUsers = uq.refetch
  useEffect(() => {
    if (!opening) return
    let late = false
    api.getUser(opening.id).then(
      (fresh) => {
        if (late) return
        setOpening(null)
        setPinOpen(false)
        setUnlockNote(null)
        setSaveError(null)
        dispatch({ type: 'OPEN_EDIT', user: fresh })
      },
      (e: unknown) => {
        if (late) return
        setOpening(null)
        const gone = e instanceof ApiError && e.status === 404
        setOpenError(gone ? 'Pengguna ini sudah tidak ada. Daftar diperbarui.' : 'Gagal membuka data pengguna. Coba lagi.')
        if (gone) void refetchUsers()
      },
    )
    return () => { late = true }
  }, [opening, refetchUsers])
  const rights = formRights(editRole, editPerms, editCoverage)
  const editDirty = !!editingUser && (
    editName !== editingUser.displayName || !!pin || clearPin || !keepsRights(editingUser, rights)
  )
  const addDirty = JSON.stringify(nf) !== JSON.stringify(blankUser)
  const cancelForm = async (dirty: boolean, close: () => void) => {
    if (busy) return
    if (dirty && !(await confirm({
      title: 'Buang perubahan?', consequence: 'Perubahan yang belum disimpan akan hilang.',
      confirmLabel: 'Buang perubahan', cancelLabel: 'Lanjut edit', tone: 'danger',
    })).confirmed) return
    close()
  }
  const closeEdit = () => { if (!busy) dispatch({ type: 'CLOSE' }) }
  const closeAdd = () => {
    if (busy) return
    setNf(blankUser)
    setAddOpen(false)
  }

  // Compared with the row the form is based on: read when it was opened, then what was last sent. Everything an
  // edit takes away is listed in one confirmation, whichever way it was made: a profile, a template, unticked boxes,
  // another role, fewer outlets. An admin stores no permission list, so demoting one is always asked.
  const latest = editingUser
  const loss = latest ? accessLoss(latest, { role: editRole, permissions: editPerms, coverage: editCoverage }, outletNameOf) : null
  // A profile hides the permission list, so the form says what it removes and adds.
  const presetChanges = latest && editUser.profile
    ? {
        ...(editRole === 'admin' ? { removed: [], added: [] } : permissionChanges(latest.permissions ?? [], editPerms)),
        outlets: loss?.outlets, allOutlets: loss?.allOutlets, demoted: loss?.demoted, backoffice: loss?.backoffice,
      }
    : undefined

  const saveUser = async () => {
    if (!editingUser || busy || pinError || nameError || coverageError(editRole, editCoverage)) return
    setOpening(null)
    if (loss?.any && !(await confirm({
      title: `Lepas akses dari ${editingUser.displayName}?`, consequence: lossConsequence(loss),
      confirmLabel: 'Simpan dan lepas akses', cancelLabel: 'Kembali', tone: 'danger',
    })).confirmed) return
    const rename = renamePayload(editingUser.displayName, editName)
    // Rights go only when they were changed here, with the ones they are based on: a rename must not send them, and
    // the server refuses to undo a change made since the form was opened.
    const newRights = !keepsRights(editingUser, rights)
    const send = newRights || !!rename.displayName
    setBusy(true)
    setSaveError(null)
    let accessSaved = false
    try {
      if (send) {
        const sent = { ...rename, ...(newRights ? rights : {}) }
        await api.updateUser(editingUser.id, newRights ? { ...sent, basedOn: rowRights(editingUser) } : sent)
        dispatch({ type: 'SAVED', id: editingUser.id, sent })
      }
      accessSaved = true
      if (clearPin) {
        await api.setUserReceivePin(editingUser.id, { clear: true })
      } else if (pin) {
        await api.setUserReceivePin(editingUser.id, { pin })
      }
      dispatch({ type: 'CLOSE' })
      if (send) {
        toast({
          message: rename.displayName
            ? `Nama diubah menjadi ${rename.displayName}${newRights ? '; akses disimpan' : ''}`
            : `Akses ${editingUser.displayName} disimpan`,
          tone: 'ok',
        })
      } else if (pin || clearPin) {
        toast({ message: `PIN penerimaan ${editingUser.displayName} ${clearPin ? 'dihapus' : 'diperbarui'}`, tone: 'ok' })
      } else {
        toast({ message: 'Tidak ada perubahan', tone: 'info' })
      }
    } catch (e: unknown) {
      if (accessSaved) {
        setPinOpen(true)
        const stored = newRights ? 'Akses tersimpan. ' : send ? 'Nama tersimpan. ' : ''
        setSaveError(`${stored}Perubahan PIN belum terkonfirmasi. ${errorText(e, 'Coba lagi.')}`)
      } else {
        setSaveError(errorText(e, 'Gagal menyimpan. Coba lagi.'))
        // Refused because of somebody else's change: the list should show it.
        if (e instanceof ApiError && e.status === 409) void uq.refetch()
      }
    } finally {
      setBusy(false)
      if (send && accessSaved) await uq.refetch()
    }
  }

  const unlockPin = async () => {
    if (!editingUser || unlocking) return
    setUnlocking(true)
    setUnlockNote(null)
    try {
      setUnlockNote(await unlockReceivePin(api, editingUser.id))
    } finally {
      setUnlocking(false)
    }
  }

  const addUser = async () => {
    if (busy || !nf.displayName.trim() || !nf.email.trim() || !nf.password || coverageError(nf.role, nf.coverage)) return
    setBusy(true)
    setAddError(null)
    try {
      await api.createUser({
        email: nf.email.trim(),
        password: nf.password,
        displayName: nf.displayName.trim(),
        role: nf.role,
        ...coveragePayload(nf.role, nf.coverage),
        permissions: nf.permissions,
      })
      setAddOpen(false)
      toast({ message: `Pengguna ${nf.displayName.trim()} ditambahkan`, tone: 'ok' })
      setNf(blankUser)
      await uq.refetch()
    } catch (e: unknown) {
      setAddError(errorText(e, 'Gagal menambah pengguna. Coba lagi.'))
    } finally {
      setBusy(false)
    }
  }

  const saveRole = async () => {
    const problem = roleFormProblem(roleForm)
    if (problem) {
      setRoleError(problem)
      return
    }
    setBusy(true)
    setRoleError(null)
    try {
      if (editingRole) await api.updateCustomRole(editingRole.id, roleForm)
      else await api.createCustomRole(roleForm)
      setRoleOpen(false)
      toast({ message: `Role ${roleForm.name.trim()} disimpan`, tone: 'ok' })
      await rq.refetch()
    } catch (e: unknown) {
      setRoleError(errorText(e, 'Gagal menyimpan role. Coba lagi.'))
    } finally {
      setBusy(false)
    }
  }

  const askDeleteRole = (r: CustomRole) => {
    setDeleteError(null)
    setDelRole(r)
  }

  const deleteRole = async () => {
    if (!delRole || deleting) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await api.deleteCustomRole(delRole.id)
      setDelRole(null)
      await rq.refetch()
    } catch (e: unknown) {
      setDeleteError(errorText(e, 'Gagal menghapus role. Coba lagi.'))
    } finally {
      setDeleting(false)
    }
  }

  const columns = userColumns({
    me,
    outlets,
    openingId: opening?.id,
    onResetPassword: (u) => {
      setOpening(null)
      setResetTarget(u)
    },
    onEdit: (u) => {
      if (busy) return
      setOpenError(null)
      setOpening({ id: u.id })
    },
  })
  const exportUsers = () =>
    exportToCSV(
      filteredUsers.map((u) => ({ Nama: u.displayName, Email: u.email, Role: ROLE_LABEL[u.role as Role] ?? u.role, Outlet: outletLabel(u, outletNameOf), Permissions: (u.permissions || []).join(';'), Terdaftar: u.createdAt?.slice(0, 10) || '' })),
      'pengguna_mandalika',
    )

  return (
    <div className="bo-worklist bo-users p-6 space-y-5">
      <PageHeader
        title="Pengguna"
        tabs={<Tabs variant="underline" label="Tampilan pengguna" value={tab} onChange={setTab} tabs={tabStrip} />}
        actions={
          <>
            <Button variant="ghost" onClick={() => setMatrixOpen(true)}>Matriks akses</Button>
            {tab === 'users' && (
              <Button icon={<Plus className="w-4 h-4" />} onClick={() => { setOpening(null); setAddError(null); setAddOpen(true) }}>
                Tambah
              </Button>
            )}
            {tab === 'roles' && (
              <Button icon={<Plus className="w-4 h-4" />} onClick={() => { setRoleError(null); setEditingRole(null); setRoleForm({ name: '', permissions: [] }); setRoleOpen(true) }}>
                Buat Role
              </Button>
            )}
          </>
        }
      />

      {matrixOpen && <AccessMatrix onClose={() => setMatrixOpen(false)} />}

      {resetNotice && (
        <MessageStrip tone="success" onClose={() => setResetNotice(null)}>{resetNotice}</MessageStrip>
      )}

      {openError && (
        <MessageStrip tone="error" onClose={() => setOpenError(null)}>{openError}</MessageStrip>
      )}

      {tab === 'users' && (
        <>
          <div role="search" aria-label="Filter pengguna" className="grid items-end gap-4 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,29rem)_minmax(0,20rem)_auto]">
            <ListSearch label="Cari pengguna" placeholder="Nama atau email" value={search} onChange={setSearch} showLabel />
            <Select label="Profil akses" value={profileFilter} onChange={event => setProfileFilter(event.target.value)}>
              <option value="">Semua profil</option>
              {ACCESS_PROFILES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
              <option value="manual">Manual</option>
            </Select>
            {(term || profileFilter) && <Button className="justify-self-start" variant="ghost" onClick={resetFilters}>Atur ulang filter</Button>}
          </div>
          <span role="status" className="sr-only">{uq.data && `${filteredUsers.length} pengguna`}</span>
          {oq.error && (
            <MessageStrip tone="error">
              Daftar outlet gagal dimuat. {oq.error}{' '}
              <Button variant="secondary" size="sm" onClick={() => void oq.refetch()}>Coba lagi</Button>
            </MessageStrip>
          )}
          <DataTable
            caption="Daftar pengguna"
            title="Daftar pengguna"
            titleCount={uq.data ? filteredUsers.length : undefined}
            titleActions={
              <ExportButton rowCount={uq.data ? filteredUsers.length : null}
                filterSummary={[profileFilter ? activeProfile : 'Semua profil', search.trim()].filter(Boolean)}
                disabled={!!uq.error || !uq.data || !oq.data} onExport={exportUsers} />
            }
            columns={columns}
            rows={filteredUsers}
            rowKey={(u) => u.id}
            loading={uq.loading && !uq.data}
            error={uq.error ? `Gagal memuat pengguna. ${uq.error}` : null}
            onRetry={() => void uq.refetch()}
            empty={term || profileFilter
              ? <EmptyState icon={<UsersIcon />} title="Pengguna tidak ditemukan"
                  action={<Button variant="secondary" onClick={resetFilters}>Atur ulang filter</Button>} />
              : <EmptyState icon={<UsersIcon />} title="Belum ada pengguna" />}
          />
        </>
      )}

      {tab === 'roles' && (
        <div className="space-y-3">
          {rq.error && (
            <MessageStrip tone="error">
              Daftar role gagal dimuat. {rq.error}{' '}
              <Button variant="secondary" size="sm" onClick={() => void rq.refetch()}>Coba lagi</Button>
            </MessageStrip>
          )}
          {roles.length === 0 && !rq.data ? (rq.error ? null : <TableSkeleton />) : roles.length === 0 && rq.error ? null : roles.length === 0 ? (
            <Card>
              <EmptyState icon={<Shield />} title="Belum ada role kustom" />
            </Card>
          ) : (
            <Card className="divide-y divide-paper-2">
              {roles.map((r) => (
                <div key={r.id} className="px-5 py-4 flex items-center gap-3">
                  <div className="flex-1">
                    <p className="font-bold text-ink-900">{r.name}</p>
                    <p className="text-xs text-ink-500 mt-0.5">{r.permissions.length} izin akses aktif</p>
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {r.permissions.slice(0, 4).map((p) => (
                        <Badge key={p} tone="neutral">{PERMS[p]?.label || p}</Badge>
                      ))}
                      {r.permissions.length > 4 && <span className="text-xs text-ink-500 font-bold">+{r.permissions.length - 4} lagi</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <IconButton label={`Edit role ${r.name}`} onClick={() => { setRoleError(null); setEditingRole(r); setRoleForm({ name: r.name, permissions: [...r.permissions] }); setRoleOpen(true) }}><Edit2 className="w-4 h-4" /></IconButton>
                    <IconButton tone="danger" label={`Hapus role ${r.name}`} onClick={() => askDeleteRole(r)}><Trash2 className="w-4 h-4" /></IconButton>
                  </div>
                </div>
              ))}
            </Card>
          )}
        </div>
      )}

      <SlideOver
        open={!!editingUser}
        onClose={closeEdit}
        dirty={editDirty && !busy}
        docked
        title="Edit akses"
        footer={
          <>
            {saveError && <p role="alert" className="mb-3 text-sm text-danger">{saveError}</p>}
            <SlideOver.Footer>
              <Button variant="ghost" className="border border-paper-2" disabled={busy} onClick={() => cancelForm(editDirty, closeEdit)}>Batal</Button>
              <Button loading={busy} disabled={!!coverageError(editRole, editCoverage) || !!nameError || !!pinError} onClick={saveUser}>{busy ? 'Menyimpan…' : 'Simpan perubahan'}</Button>
            </SlideOver.Footer>
          </>
        }
      >
        <fieldset disabled={busy} aria-busy={busy} className="min-w-0 space-y-6">
          {editingUser && (
            <EditIdentity user={editingUser} name={editName} error={nameError}
              onChange={value => dispatch({ type: 'SET_NAME', value })} />
          )}
          <ProfilePicker profile={editUser.profile} changes={presetChanges} onChange={value => dispatch({ type: 'SET_PROFILE', value })} />
          {!editUser.profile && <Field label="Role">
            <RolePicker value={editRole} onChange={(r) => dispatch({ type: 'SET_ROLE', value: r })} />
          </Field>}
          <OutletCoverageField displayName={editName} specificOnly={!!editUser.profile} role={editRole} value={editCoverage} onChange={(value) => dispatch({ type: 'SET_COVERAGE', value })} outlets={oq.data} error={oq.error} onRetry={() => void oq.refetch()} />
          {!editUser.profile && editRole !== 'admin' && roles.length > 0 && (
            <Field label="Terapkan Template">
              <div className="flex gap-2 flex-wrap">
                {roles.map((r) => (
                  <Button key={r.id} variant="ghost" size="sm" onClick={() => dispatch({ type: 'SET_PERMS', value: r.permissions })}>{r.name}</Button>
                ))}
              </div>
            </Field>
          )}
          {!editUser.profile && editRole !== 'admin' && (
            <Field label="Izin akses">
              <PermissionPicker selected={editPerms} onToggle={(p) => dispatch({ type: 'TOGGLE_PERM', perm: p })} />
            </Field>
          )}
          <div className="border-t border-paper-2 pt-3">
            <button type="button" aria-expanded={pinOpen} aria-controls="receive-pin"
              className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-sm font-semibold"
              onClick={() => setPinOpen(open => !open)}>
              PIN penerimaan transfer
              <ChevronDown aria-hidden="true" size={16} className={pinOpen ? 'rotate-180' : ''} />
            </button>
            {!pinOpen && (pin || clearPin) && (
              <p className={pinError ? 'text-danger' : 'text-ink-500'}>{pinError ?? (clearPin ? 'PIN akan dihapus.' : 'PIN akan diganti.')}</p>
            )}
            <div id="receive-pin" hidden={!pinOpen} className="space-y-3">
              <Input label="PIN baru (opsional)" type="password" autoComplete="new-password"
                inputMode="numeric" maxLength={8} placeholder="4–8 digit" error={pinError}
                value={pin} disabled={clearPin}
                onChange={e => dispatch({ type: 'SET_PIN', value: e.target.value.replace(/\D/g, '') })} />
              <label className="mt-1 flex items-center gap-2 text-sm text-ink-700">
                <input type="checkbox" checked={clearPin} onChange={(e) => dispatch({ type: 'SET_CLEAR_PIN', value: e.target.checked })} />
                Hapus PIN
              </label>
              <div className="mt-2 flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => void unlockPin()} disabled={unlocking}>
                  {unlocking ? 'Membuka…' : 'Buka kunci PIN'}
                </Button>
                {unlockNote && (
                  <span role="status" className={`text-xs ${unlockNote.ok ? 'text-ok' : 'text-danger'}`}>{unlockNote.message}</span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-ink-700">{UNLOCK_PIN_NOTE}</p>
            </div>
          </div>
        </fieldset>
      </SlideOver>

      {resetTarget && (
        <ResetPasswordModal
          key={resetTarget.id}
          user={resetTarget}
          onClose={() => setResetTarget(null)}
          onDone={(u) => {
            setResetTarget(null)
            setResetNotice(`Kata sandi ${u.displayName} berhasil direset`)
          }}
        />
      )}

      <AddUserModal
        open={addOpen}
        onClose={closeAdd}
        dirty={addDirty}
        onCancel={() => cancelForm(addDirty, closeAdd)}
        nf={nf}
        setNf={setNf}
        busy={busy}
        outlets={oq.data}
        outletsError={oq.error}
        onRetryOutlets={() => void oq.refetch()}
        error={addError}
        onSave={addUser}
      />

      <RoleModal
        open={roleOpen}
        onClose={() => setRoleOpen(false)}
        editingRole={editingRole}
        roleForm={roleForm}
        setRoleForm={setRoleForm}
        busy={busy}
        error={roleError}
        onSave={saveRole}
        delRole={delRole}
        deleteError={deleteError}
        deleting={deleting}
        onCloseDelete={() => setDelRole(null)}
        onConfirmDelete={() => void deleteRole()}
      />
    </div>
  )
}
