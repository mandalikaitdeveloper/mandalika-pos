import { formatPoints } from './customerFinder'

/** How often an open checkout renews its hold; the server frees the points after 30 minutes. */
export const HOLD_RENEW_MS = 20 * 60 * 1000
export const HOLD_DELAY_MS = 400

/** The points of one sale: as asked, and once the server confirmed them, as held. */
export interface HoldWant {
  uuid: string
  /** The split payment's uuid while one is open (it is the sale's uuid then). */
  splitUuid: string | null
  customerId: string
  rate: number
  points: number
}
export type HeldPoints = HoldWant

/** The server takes a hold that has at least the points of the sale. */
export const holdCovers = (held: HeldPoints | null, want: Pick<HoldWant, 'uuid' | 'customerId' | 'rate' | 'points'>): boolean =>
  !!held && held.uuid === want.uuid && held.customerId === want.customerId && held.rate === want.rate && held.points >= want.points

/** The same test while the screen is drawn, where the cart's uuid is not read. */
export const holdCoversView = (held: HeldPoints | null, want: Pick<HoldWant, 'splitUuid' | 'customerId' | 'rate' | 'points'>): boolean =>
  !!held && held.splitUuid === want.splitUuid && holdCovers(held, { ...want, uuid: held.uuid })

/** What a refused hold does to the points of the sale, and what the cashier is told. */
export function holdRefusal(reason: string, available: number): { points: number; message: string } {
  if (reason === 'not_enough') return { points: available, message: `Saldo poin sekarang ${formatPoints(available)}. Jumlah poin disesuaikan, cek total.` }
  if (reason === 'rate_changed') return { points: 0, message: 'Nilai poin baru saja diubah. Perbarui data tablet, lalu tukar poin lagi.' }
  return { points: 0, message: 'Poin pelanggan ini belum bisa ditukar.' }
}
