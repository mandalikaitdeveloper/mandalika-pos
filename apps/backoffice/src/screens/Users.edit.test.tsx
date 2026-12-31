// The user form is opened with the row the server has now, not with the one the list showed.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '@mandalika/api'
import { find, mount } from '../testing/hookHarness'

// The fakes are set anew before each test.
const h = vi.hoisted(() => {
  type Call<A extends unknown[]> = ReturnType<typeof import('vitest').vi.fn<(...args: A) => Promise<unknown>>>
  return {
    list: [] as unknown[],
    getUser: null as unknown as Call<[id: string]>,
    updateUser: null as unknown as Call<[id: string, input: unknown]>,
    setPin: null as unknown as Call<[id: string, input: unknown]>,
    confirm: null as unknown as Call<[ask?: unknown]>,
    toast: null as unknown as Call<[message?: unknown]>,
    refetch: null as unknown as Call<[]>,
  }
})
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../testing/hookHarness')).hooks,
}))
vi.mock('../hooks/usePolledQuery', () => ({
  usePolledQuery: (fn: () => unknown) => ({
    data: String(fn).includes('listUsers') ? h.list : [], error: null, loading: false, refetch: h.refetch,
  }),
}))
vi.mock('../api', () => ({
  api: {
    getUser: (id: string) => h.getUser(id),
    updateUser: (id: string, input: unknown) => h.updateUser(id, input),
    setUserReceivePin: (id: string, input: unknown) => h.setPin(id, input),
  },
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin' } }) }))
vi.mock('../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ strip: [], tab: 'users', setTab: () => {} }) }))
vi.mock('../ui/ConfirmDialog', () => ({ useConfirm: () => h.confirm }))
vi.mock('../ui/Toast', () => ({ useToast: () => h.toast }))

import { ApiError } from '@mandalika/api'
import { Button } from '../ui/Button'
import { DataTable } from '../ui/DataTable'
import { Input } from '../ui/Field'
import { IconButton } from '../ui/IconButton'
import { MessageStrip } from '../ui/MessageStrip'
import { SlideOver } from '../ui/SlideOver'
import { PermissionPicker } from './users/PermissionPicker'
import Users from './Users'

type Props = Record<string, unknown>
interface El { type: unknown; props: Props }

const every = (tree: unknown, match: (el: El) => boolean): El[] => {
  if (Array.isArray(tree)) return tree.flatMap(t => every(t, match))
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return []
  const el = tree as El
  return [...(match(el) ? [el] : []), ...every(Object.values(el.props), match)]
}

const user = (id: string, permissions: string[], extra: Partial<User> = {}): User => ({
  id, displayName: `Nama ${id}`, email: `${id}@example.test`, role: 'cashier', outletId: 'o1', outletIds: ['o1'],
  allOutlets: false, permissions, createdAt: '2026-01-01T00:00:00Z', ...extra,
} as User)

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function screen() {
  const render = mount(() => Users())
  const columns = () => find(render(), DataTable)!.props.columns as Array<{ id: string; cell: (u: User) => unknown }>
  const rowButton = (u: User) =>
    every(columns().find(c => c.id === 'aksi')!.cell(u), el => el.type === IconButton && el.props.label === `Edit ${u.displayName}`)[0]
  const panel = () => find(render(), SlideOver)!
  const inPanel = (type: unknown) => every(panel(), el => el.type === type)[0]?.props
  return {
    render,
    rowButton,
    edit: async (u: User) => {
      (rowButton(u).props.onClick as () => void)()
      render()   // the harness runs the effect of the click on the next render
      await flush()
    },
    open: () => panel().props.open as boolean,
    name: () => (every(panel(), el => typeof el.type === 'function' && el.type.name === 'EditIdentity')[0]?.props.name) as string | undefined,
    perms: () => inPanel(PermissionPicker)?.selected as string[],
    toggle: (perm: string) => (inPanel(PermissionPicker)!.onToggle as (p: string) => void)(perm),
    rename: (value: string) =>
      (every(panel(), el => typeof el.type === 'function' && el.type.name === 'EditIdentity')[0].props.onChange as (v: string) => void)(value),
    pin: () => every(panel(), el => el.type === Input && el.props.label === 'PIN baru (opsional)')[0].props.value as string,
    typePin: (value: string) =>
      (every(panel(), el => el.type === Input && el.props.label === 'PIN baru (opsional)')[0].props.onChange as (e: unknown) => void)({ target: { value } }),
    save: async () => {
      (every(panel().props.footer, el => el.type === Button).at(-1)!.props.onClick as () => void)()
      await flush()
    },
    saveError: () => every(panel().props.footer, el => el.type === 'p' && el.props.role === 'alert')[0]?.props.children as string | undefined,
    pageError: () => every(render(), el => el.type === MessageStrip && el.props.tone === 'error')[0]?.props.children as string | undefined,
  }
}

beforeEach(() => {
  h.list = [user('u1', ['view_reports'])]
  h.getUser = vi.fn(async (id: string) => (h.list as User[]).find(u => u.id === id))
  h.updateUser = vi.fn(async (id: string) => user(id, []))
  h.setPin = vi.fn(async () => {})
  h.confirm = vi.fn(async () => ({ confirmed: true }))
  h.toast = vi.fn()
  h.refetch = vi.fn(async () => {})
})

describe('opening the user form', () => {
  it('shows the row read for it, not the row of the list', async () => {
    h.getUser = vi.fn(async () => user('u1', ['view_reports', 'view_dashboard'], { displayName: 'Nama Baru' }))
    const s = screen()
    await s.edit((h.list as User[])[0])
    expect(h.getUser).toHaveBeenCalledWith('u1')
    expect(s.perms()).toEqual(['view_reports', 'view_dashboard'])
    expect(s.name()).toBe('Nama Baru')
  })

  it('shows the wait on the button of that row', async () => {
    h.getUser = vi.fn(() => new Promise(() => {}))
    const s = screen()
    const u = (h.list as User[])[0]
    await s.edit(u)
    expect(s.rowButton(u).props).toMatchObject({ 'aria-disabled': true, 'aria-busy': true })
    // Not `disabled`, which would drop the keyboard focus. A second click asks for nothing.
    expect(s.rowButton(u).props.disabled).toBeFalsy()
    await s.edit(u)
    expect(h.getUser).toHaveBeenCalledTimes(1)
    expect(s.open()).toBe(false)
  })

  it('opens the last person clicked when an earlier answer comes late', async () => {
    h.list = [user('u1', ['view_reports']), user('u2', ['view_dashboard'])]
    const answers = new Map<string, (u: User) => void>()
    h.getUser = vi.fn((id: string) => new Promise<User>(resolve => answers.set(id, resolve)))
    const s = screen()
    const [a, b] = h.list as User[]
    await s.edit(a)
    await s.edit(b)
    answers.get('u2')!(b)
    await flush()
    answers.get('u1')!(a)
    await flush()
    expect(s.name()).toBe('Nama u2')
  })

  it.each([
    [new ApiError(404, 'not found'), 'Pengguna ini sudah tidak ada. Daftar diperbarui.'],
    [new ApiError(500, 'internal error'), 'Gagal membuka data pengguna. Coba lagi.'],
  ])('opens no form when the read fails (%#)', async (error, text) => {
    h.getUser = vi.fn(async () => { throw error })
    const s = screen()
    await s.edit((h.list as User[])[0])
    expect(s.open()).toBe(false)
    expect(s.pageError()).toBe(text)
    expect(h.refetch).toHaveBeenCalledTimes(error.status === 404 ? 1 : 0)
  })
})

describe('after a save', () => {
  const open = async () => {
    const s = screen()
    await s.edit((h.list as User[])[0])
    return s
  }

  it('keeps as base what was sent, not the answer, and keeps the typed PIN for the retry', async () => {
    // The answer can already hold what somebody else changed after the save.
    h.updateUser = vi.fn(async () => user('u1', ['manage_customers']))
    h.setPin = vi.fn().mockRejectedValueOnce(new Error('putus')).mockResolvedValue(undefined)
    const s = await open()
    s.toggle('view_dashboard')
    s.typePin('1234')
    await s.save()
    expect(s.saveError()).toBe('Akses tersimpan. Perubahan PIN belum terkonfirmasi. putus')
    expect(s.pin()).toBe('1234')
    expect(s.perms()).toEqual(['view_reports', 'view_dashboard'])

    await s.save()
    expect(h.updateUser).toHaveBeenCalledTimes(1)
    expect(h.setPin).toHaveBeenLastCalledWith('u1', { pin: '1234' })
    expect(h.toast).toHaveBeenLastCalledWith({ message: 'PIN penerimaan Nama u1 diperbarui', tone: 'ok' })
    expect(s.open()).toBe(false)
  })

  it('says only the PIN is unconfirmed when nothing else was sent', async () => {
    h.setPin = vi.fn(async () => { throw new Error('putus') })
    const s = await open()
    s.typePin('1234')
    await s.save()
    expect(h.updateUser).not.toHaveBeenCalled()
    expect(s.saveError()).toBe('Perubahan PIN belum terkonfirmasi. putus')
    expect(h.refetch).not.toHaveBeenCalled()
  })

  it('sends nothing when nothing differs, whatever order the boxes were ticked in', async () => {
    h.list = [user('u1', ['view_reports', 'view_dashboard'])]
    const s = await open()
    s.toggle('view_reports')
    s.toggle('view_reports')
    await s.save()
    expect(h.updateUser).not.toHaveBeenCalled()
    expect(h.setPin).not.toHaveBeenCalled()
    expect(h.toast).toHaveBeenLastCalledWith({ message: 'Tidak ada perubahan', tone: 'info' })
    expect(s.open()).toBe(false)
  })
})

describe('the question before access is taken away', () => {
  it.each([
    ['the list shows a right the form was not opened with', ['view_reports', 'view_dashboard'], ['view_reports'], 0],
    ['the list misses a right the form was opened with', ['view_reports'], ['view_reports', 'view_dashboard'], 1],
  ])('compares with the row of the form: %s', async (_name, listed, fresh, asked) => {
    h.list = [user('u1', listed)]
    h.getUser = vi.fn(async () => user('u1', fresh))
    const s = screen()
    await s.edit((h.list as User[])[0])
    s.toggle('view_reports')
    s.toggle('view_reports')
    if (fresh.includes('view_dashboard')) s.toggle('view_dashboard')
    else s.toggle('manage_customers')
    await s.save()
    expect(h.confirm).toHaveBeenCalledTimes(asked)
  })
})

describe('what a save sends', () => {
  const open = async () => {
    const s = screen()
    await s.edit((h.list as User[])[0])
    return s
  }
  const sent = (call: number) => h.updateUser.mock.calls[call][1] as Record<string, unknown>
  const rightsOf = (permissions: string[]) =>
    ({ role: 'cashier', permissions, outletId: 'o1', outletIds: ['o1'], allOutlets: false })

  it('names the rights of the row read for the form, not of the list', async () => {
    h.getUser = vi.fn(async () => user('u1', ['view_reports', 'view_dashboard']))
    const s = await open()
    s.toggle('view_transactions')
    await s.save()
    expect(sent(0)).toEqual({
      ...rightsOf(['view_reports', 'view_dashboard', 'view_transactions']),
      basedOn: rightsOf(['view_reports', 'view_dashboard']),
    })
  })

  it('sends the name alone for a rename', async () => {
    const s = await open()
    s.rename('Nama Baru')
    await s.save()
    expect(sent(0)).toEqual({ displayName: 'Nama Baru' })
    expect(h.toast).toHaveBeenLastCalledWith({ message: 'Nama diubah menjadi Nama Baru', tone: 'ok' })
  })

  it('bases the next save on what the last one sent', async () => {
    h.updateUser = vi.fn(async () => user('u1', ['manage_customers']))
    h.setPin = vi.fn(async () => { throw new Error('putus') })
    const s = await open()
    s.toggle('view_dashboard')
    s.typePin('1234')
    await s.save()
    s.toggle('view_transactions')
    await s.save()
    expect(sent(1).basedOn).toEqual(rightsOf(['view_reports', 'view_dashboard']))
  })

  it('keeps the base when only the name was stored', async () => {
    h.setPin = vi.fn(async () => { throw new Error('putus') })
    const s = await open()
    s.rename('Nama Baru')
    s.typePin('1234')
    await s.save()
    expect(s.saveError()).toBe('Nama tersimpan. Perubahan PIN belum terkonfirmasi. putus')
    s.toggle('view_dashboard')
    await s.save()
    expect(sent(1)).toEqual({ ...rightsOf(['view_reports', 'view_dashboard']), basedOn: rightsOf(['view_reports']) })
  })

  it('keeps the form and its base when the rights were changed meanwhile, and asks for the list again', async () => {
    const text = 'Akses pengguna ini baru saja diubah. Tutup formulir, lalu buka lagi untuk melihat akses terbaru.'
    h.updateUser = vi.fn(async () => { throw new ApiError(409, text) })
    const s = await open()
    s.toggle('view_dashboard')
    await s.save()
    expect(s.open()).toBe(true)
    expect(s.saveError()).toBe(text)
    expect(h.refetch).toHaveBeenCalledTimes(1)
    await s.save()
    expect(sent(1)).toEqual(sent(0))
  })
})
