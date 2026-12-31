import type { LoyaltyCondition } from '@mandalika/types'
import type { LabelMap } from './types'

export const LOYALTY_TYPE = {
  always_on: { label: 'Always-On', tone: 'promo' },
  campaign: { label: 'Campaign', tone: 'neutral' },
} as const satisfies LabelMap<LoyaltyCondition['type']>

export const LOYALTY_TRIGGER = {
  first_registration: { label: 'Registrasi Pertama', tone: 'neutral' },
  birthday: { label: 'Ulang Tahun Member', tone: 'neutral' },
  anniversary: { label: 'Hari Jadi Member', tone: 'neutral' },
  double_date: { label: 'Double Date (tgl = bln)', tone: 'neutral' },
  member_day: { label: 'Member Day (hari tertentu)', tone: 'neutral' },
  product_purchase: { label: 'Pembelian Produk Tertentu', tone: 'neutral' },
  spending_threshold: { label: 'Capai Target Belanja', tone: 'neutral' },
} as const satisfies LabelMap<LoyaltyCondition['trigger']>

export const LOYALTY_REWARD = {
  set_points: { label: 'Set Poin (langsung diberi)', tone: 'reward' },
  multiply_points: { label: 'Pengali Poin (multiplier)', tone: 'reward' },
  product_reward: { label: 'Reward Produk Gratis', tone: 'reward' },
} as const satisfies LabelMap<LoyaltyCondition['rewardType']>
