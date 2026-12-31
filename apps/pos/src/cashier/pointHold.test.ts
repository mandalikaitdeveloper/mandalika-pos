import { describe, expect, it } from 'vitest'
import { holdCovers, holdCoversView, holdRefusal, type HoldWant } from './pointHold'

const held: HoldWant = { uuid: 'u1', splitUuid: null, customerId: 'c1', rate: 100, points: 200 }

describe('holdCovers', () => {
  it('covers this sale up to the held number, as the server does', () => {
    expect(holdCovers(held, held)).toBe(true)
    expect(holdCovers(held, { ...held, points: 150 })).toBe(true)
    expect(holdCovers(held, { ...held, points: 201 })).toBe(false)
  })
  it.each([{ uuid: 'u2' }, { customerId: 'c2' }, { rate: 50 }])('does not cover another %o', (other) => {
    expect(holdCovers(held, { ...held, ...other })).toBe(false)
  })
  it('covers nothing before the server answered', () => {
    expect(holdCovers(null, held)).toBe(false)
  })
  it('stands the split uuid for the sale while the screen is drawn', () => {
    expect(holdCoversView(held, held)).toBe(true)
    expect(holdCoversView(held, { ...held, splitUuid: 's1' })).toBe(false)
  })
})

describe('holdRefusal', () => {
  it('lowers the points to what is there, else takes them off', () => {
    expect(holdRefusal('not_enough', 1500)).toEqual({ points: 1500, message: 'Saldo poin sekarang 1.500. Jumlah poin disesuaikan, cek total.' })
    expect(holdRefusal('rate_changed', 0)).toEqual({ points: 0, message: 'Nilai poin baru saja diubah. Perbarui data tablet, lalu tukar poin lagi.' })
    for (const reason of ['loyalty_off', 'customer_unavailable']) {
      expect(holdRefusal(reason, 0)).toEqual({ points: 0, message: 'Poin pelanggan ini belum bisa ditukar.' })
    }
  })
})
