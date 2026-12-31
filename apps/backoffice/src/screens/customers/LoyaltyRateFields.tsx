import { Input } from '../../ui/Field'
import {
  MAX_REDEMPTION_RATE, MIN_REDEMPTION_RATE, pointsPerThousandError, redemptionRateError,
} from '../../lib/inputRules'
import { BRAND } from '../../lib/brand'
import { loyaltyExample } from './loyaltyExample'

const EXACT = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4 })

interface LoyaltyRateFieldsProps {
  pointsPerThousand: number
  redemptionRate: number
  /** The point value the server holds. An older one can be below the limit. */
  storedRate: number
  onChange: (patch: { pointsPerThousand?: number; redemptionRate?: number }) => void
}

const typed = (text: string) => (text === '' ? NaN : Number(text))
const shown = (v: number) => (Number.isNaN(v) ? '' : v)

/** The two numbers of the points programme: points earned per Rp1.000 and the rupiah value of one point. */
export function LoyaltyRateFields({ pointsPerThousand, redemptionRate, storedRate, onChange }: LoyaltyRateFieldsProps) {
  const range = `${BRAND.currency.format(MIN_REDEMPTION_RATE)} sampai ${BRAND.currency.format(MAX_REDEMPTION_RATE)}`
  const isStoredTooLow = redemptionRate === storedRate && storedRate < MIN_REDEMPTION_RATE
  const example = loyaltyExample(pointsPerThousand, redemptionRate)
  return (
    <>
      <Input
        label="Poin per Rp 1.000 belanja"
        type="number"
        min={0}
        value={shown(pointsPerThousand)}
        error={pointsPerThousandError(pointsPerThousand)}
        onChange={(e) => onChange({ pointsPerThousand: typed(e.target.value) })}
      />
      <Input
        label="Nilai 1 poin (Rp)"
        type="number"
        min={MIN_REDEMPTION_RATE}
        value={shown(redemptionRate)}
        // Rupiah shows no decimals, and a stored value below the limit is a fraction.
        error={isStoredTooLow
          ? `Nilai tersimpan Rp ${EXACT.format(storedRate)} di bawah batas. Isi ${range}.`
          : redemptionRateError(redemptionRate)}
        hint={`${range} per poin.${example ? ` ${example}` : ''}`}
        onChange={(e) => onChange({ redemptionRate: typed(e.target.value) })}
      />
    </>
  )
}
