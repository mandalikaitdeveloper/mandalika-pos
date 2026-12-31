import { describe, expect, it } from 'vitest'
import { loyaltyExample, yearlyGiftHint } from './loyaltyExample'

// The currency format puts a no-break space after "Rp".
const plain = (s: string | null) => s?.replace(/\u00a0/g, ' ')

describe('loyaltyExample', () => {
  it('says what points are worth and what a purchase gives', () => {
    expect(plain(loyaltyExample(1, 100))).toBe(
      'Contoh: 100 poin = potongan Rp 10.000. Belanja Rp 100.000 memberi 100 poin, senilai Rp 10.000 (10% dari belanja).',
    )
    expect(plain(loyaltyExample(0.5, 50))).toBe(
      'Contoh: 100 poin = potongan Rp 5.000. Belanja Rp 100.000 memberi 50 poin, senilai Rp 2.500 (2,5% dari belanja).',
    )
    expect(plain(loyaltyExample(1, 1))).toBe(
      'Contoh: 100 poin = potongan Rp 100. Belanja Rp 100.000 memberi 100 poin, senilai Rp 100 (0,1% dari belanja).',
    )
  })

  it('counts whole points only, as the server does', () => {
    expect(plain(loyaltyExample(0.015, 100))).toContain('memberi 1 poin, senilai Rp 100 ')
  })

  it('gives no example while a number is not allowed', () => {
    for (const [perThousand, rate] of [[0, 100], [NaN, 100], [1001, 100], [1, 0.5], [1, NaN], [1, 100001]]) {
      expect(loyaltyExample(perThousand, rate), `${perThousand}/${rate}`).toBeNull()
    }
  })
})

describe('yearlyGiftHint', () => {
  it('is there for a birthday or anniversary product gift only', () => {
    for (const trigger of ['birthday', 'anniversary']) {
      expect(yearlyGiftHint(trigger, 'product_reward')).toBe(
        'Satu kali per tahun untuk setiap pelanggan. Tanggal 29 Februari berlaku pada 1 Maret di tahun biasa.',
      )
      expect(yearlyGiftHint(trigger, 'set_points')).toBeUndefined()
    }
    expect(yearlyGiftHint('member_day', 'product_reward')).toBeUndefined()
  })
})
