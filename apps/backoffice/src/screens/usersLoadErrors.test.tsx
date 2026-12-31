import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../testing/loadStates'

const h = vi.hoisted(() => ({ tab: 'users', forms: false }))
vi.mock('../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../testing/loadStates')).polled }))
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('../api', () => ({ api: {} }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin' } }) }))
vi.mock('../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ strip: [], tab: h.tab, setTab: () => {} }) }))
vi.mock('../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: false }), ConfirmDialog: () => null }))
vi.mock('../ui/Toast', () => ({ useToast: () => () => {} }))
// The forms can be opened, so that what they show is in the markup.
vi.mock('../ui/SlideOver', () => ({
  SlideOver: Object.assign(({ title, children }: { title: string; children: unknown }) => (h.forms ? <section data-title={title}>{children as never}</section> : null),
    { Footer: () => null }),
}))

import Users from './Users'

const role = { id: 'r1', name: 'Supervisor', permissions: [] }
const view = (tab: string) => {
  h.tab = tab
  return renderToStaticMarkup(<Users />)
}

beforeEach(() => {
  h.forms = false
  answer({ listUsers: { data: [] }, listCustomRoles: { data: [] }, listOutlets: { data: [] } })
})

describe('the custom roles', () => {
  it('say they did not load instead of saying there is none', () => {
    answer({ listCustomRoles: { error: 'gangguan' }, listOutlets: { data: [] } })
    const html = view('roles')
    expect(html).toContain('Daftar role gagal dimuat. gangguan')
    expect(html).not.toContain('Belum ada role kustom')
    expect(retry()).toEqual(['listCustomRoles'])
  })

  it('stay when a later load fails', () => {
    answer({ listCustomRoles: { data: [role], error: 'gangguan' }, listOutlets: { data: [] } })
    const html = view('roles')
    expect(html).toContain('Supervisor')
    expect(html).toContain('Daftar role gagal dimuat.')
  })

  it('are loading before the first answer', () => {
    answer({ listOutlets: { data: [] } })
    expect(view('roles')).not.toContain('Belum ada role kustom')
  })

  it('still say empty when there is none', () => {
    expect(view('roles')).toContain('Belum ada role kustom')
  })
})

const user = { id: 'u1', displayName: 'Sari', email: 's@x.test', role: 'cashier', permissions: [] }
/** The edit form and the add form. */
const forms = () => {
  h.forms = true
  return view('users').split('<section data-title=').slice(1)
    .filter((part) => !part.startsWith('"Buat Role')).map((part) => part.split('</section>')[0])
}

describe('the user forms without the outlet list', () => {
  it('offer no outlet choice, in the edit form and in the add form', () => {
    answer({ listUsers: { data: [] }, listCustomRoles: { data: [] }, listOutlets: { error: 'gangguan' } })
    const both = forms()
    expect(both).toHaveLength(2)
    for (const form of both) {
      expect(form).toContain('Daftar outlet gagal dimuat.')
      expect(form).not.toContain('Pilih outlet')
    }
  })

  it('offer it once the list is there', () => {
    for (const form of forms()) expect(form).toContain('Pilih outlet')
  })
})

describe('the user export', () => {
  const button = () => view('users').match(/<button type="button"[^>]*>Unduh CSV/)![0]

  it('waits for the outlet names', () => {
    answer({ listUsers: { data: [user] }, listCustomRoles: { data: [] }, listOutlets: { error: 'gangguan' } })
    expect(button()).toContain('disabled=""')
  })

  it('is offered with them', () => {
    answer({ listUsers: { data: [user] }, listCustomRoles: { data: [] }, listOutlets: { data: [] } })
    expect(button()).not.toContain('disabled=""')
  })
})

describe('the user list without the outlet list', () => {
  it('says the outlet names did not load and offers to try again', () => {
    answer({ listUsers: { data: [] }, listCustomRoles: { data: [] }, listOutlets: { error: 'gangguan' } })
    const html = view('users')
    expect(html).toContain('Daftar outlet gagal dimuat. gangguan')
    expect(retry()).toEqual(['listOutlets'])
  })

  it('says nothing when the outlets loaded', () => {
    expect(view('users')).not.toContain('gagal dimuat')
  })
})
