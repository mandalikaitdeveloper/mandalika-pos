import type { components } from '@mandalika/api'
import { computeBundleFreed, type BundleAssignment, type BundleUnitRef } from './bundle'
import { bundleApplications, keyMatchesLine } from './pricing'

type CartItem = components['schemas']['CartItem']
type BundleConfig = NonNullable<components['schemas']['Promotion']['bundleConfig']>

/** A bottle a finished sale gave free or cheaper through a bundle. */
export interface BundleGift { productId: string; productName: string; variantSize: string; net: number; quantity: number }

/** Upper bound on the choices tried per slot and over all slots together. */
const MAX_CHOICES = 500

const unitKeys = (gifts: readonly Pick<BundleGift, 'productId' | 'variantSize' | 'net' | 'quantity'>[], withNet: boolean): string =>
  gifts
    .flatMap((g) => Array.from({ length: g.quantity }, () => JSON.stringify([g.productId, g.variantSize, withNet ? Math.round(g.net) : 0])))
    .sort()
    .join()

/** The ways to take `need` units out of the different bottles of one slot; the given bottles are taken first. */
function slotChoices(paid: readonly CartItem[], need: number, gifts: readonly BundleGift[]): BundleUnitRef[][] {
  const isGiven = (ref: BundleUnitRef) => gifts.some((g) => g.productId === ref.productId && g.variantSize === ref.variantSize)
  const kinds = new Map<string, { ref: BundleUnitRef; units: number }>()
  for (const c of paid) {
    const key = JSON.stringify([c.productId, c.variantSize])
    kinds.set(key, { ref: { productId: c.productId, variantSize: c.variantSize }, units: (kinds.get(key)?.units ?? 0) + c.quantity })
  }
  const ordered = [...kinds.values()].sort((a, b) => Number(isGiven(b.ref)) - Number(isGiven(a.ref)))
  const after = ordered.map((_, i) => ordered.slice(i + 1).reduce((n, k) => n + k.units, 0))
  const out: BundleUnitRef[][] = []
  const walk = (i: number, left: number, chosen: BundleUnitRef[]): void => {
    if (out.length >= MAX_CHOICES) return
    if (left === 0) { out.push(chosen); return }
    if (i >= ordered.length) return
    const { ref, units } = ordered[i]
    for (let take = Math.min(units, left); take >= Math.max(0, left - after[i]); take--) {
      walk(i + 1, left - take, [...chosen, ...Array.from({ length: take }, () => ref)])
    }
  }
  walk(0, need, [])
  return out
}

/**
 * The slot choice of a finished sale, worked out from the bottles it gave free or cheaper. `samePrice` is false when
 * the same bottles come out at another price than then. Undefined when no choice gives those bottles.
 */
export function assignmentForGifts(
  cfg: BundleConfig | null | undefined, paid: CartItem[], gifts: readonly BundleGift[],
): { assignment: BundleAssignment; samePrice: boolean } | undefined {
  const nApp = bundleApplications(cfg, paid)
  if (!cfg || nApp < 1) return undefined
  const slots = cfg.slots.map((slot) =>
    slotChoices(paid.filter((c) => keyMatchesLine(slot.productKeys, c.productId, c.variantSize)), nApp * slot.quantity, gifts))
  const tries = Math.min(slots.reduce((n, choices) => n * choices.length, 1), MAX_CHOICES)
  let otherPrice: BundleAssignment | undefined
  for (let t = 0; t < tries; t++) {
    let rest = t
    const assignment: BundleAssignment = {}
    slots.forEach((choices, i) => {
      assignment[i] = choices[rest % choices.length]
      rest = Math.floor(rest / choices.length)
    })
    const freed = computeBundleFreed(cfg, paid, assignment)
    if (!freed) continue
    if (unitKeys(freed, true) === unitKeys(gifts, true)) return { assignment, samePrice: true }
    if (!otherPrice && unitKeys(freed, false) === unitKeys(gifts, false)) otherPrice = assignment
  }
  return otherPrice && { assignment: otherPrice, samePrice: false }
}
