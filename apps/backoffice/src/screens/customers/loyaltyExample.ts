import { pointsPerThousandError, redemptionRateError } from '../../lib/inputRules'
import { BRAND } from '../../lib/brand'
import { formatCount } from '../../lib/countLabel'

const EXAMPLE_POINTS = 100
const EXAMPLE_PURCHASE = 100_000
const PERCENT = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 })

/** The two loyalty numbers in words with rupiah, or null while one of them is not allowed. */
export function loyaltyExample(pointsPerThousand: number, redemptionRate: number): string | null {
  if (pointsPerThousandError(pointsPerThousand) || redemptionRateError(redemptionRate)) return null
  const money = BRAND.currency.format
  const worth = (points: number) => Math.round(points * redemptionRate)
  // Whole points, as the server counts them.
  const earned = Math.trunc((EXAMPLE_PURCHASE / 1000) * pointsPerThousand)
  return `Contoh: ${EXAMPLE_POINTS} poin = potongan ${money(worth(EXAMPLE_POINTS))}. ` +
    `Belanja ${money(EXAMPLE_PURCHASE)} memberi ${formatCount(earned)} poin, senilai ${money(worth(earned))} ` +
    `(${PERCENT.format((worth(earned) / EXAMPLE_PURCHASE) * 100)}% dari belanja).`
}

/** The note on a product gift that a customer gets once a year. */
export function yearlyGiftHint(trigger: string, rewardType: string): string | undefined {
  if (rewardType !== 'product_reward' || (trigger !== 'birthday' && trigger !== 'anniversary')) return undefined
  return 'Satu kali per tahun untuk setiap pelanggan. Tanggal 29 Februari berlaku pada 1 Maret di tahun biasa.'
}
