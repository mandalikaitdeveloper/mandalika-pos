import { KnownCustomers, Snapshot, getKV, type KV } from '@mandalika/sync'
import { HELD_ORDERS_KEY_PREFIX, HeldOrdersStore } from './heldOrders'
import { SPLIT_DRAFT_KEY_PREFIX, SplitDraftStore } from './splitDraft'

// What this tablet keeps of customers follows head office: the pull lists the ids of deleted customers, and
// they leave the customer memory and the held orders of every outlet. Expired entries leave the storage too.
// Never touched: the selected customer, the open cart, a split payment in progress, a correction and the queue.

/** Safe to repeat, so a stop in between heals at the next call. No list (an older server) forgets nobody. */
export function forgetDeletedCustomers(deletedIds: readonly string[] | undefined, kv: KV = getKV()): void {
  const known = new KnownCustomers(kv)
  known.prune()
  known.forget(deletedIds)
  const { discountCodes } = new Snapshot(kv).get() // of the same pull as the list
  for (const key of kv.keys?.() ?? []) {
    if (key.startsWith(HELD_ORDERS_KEY_PREFIX)) new HeldOrdersStore(kv, key).tidy(deletedIds, discountCodes)
    else if (key.startsWith(SPLIT_DRAFT_KEY_PREFIX)) void new SplitDraftStore(kv, key).forgetExpiredCustomer(discountCodes).catch(() => {})
  }
}

/** At start: the list of the stored snapshot. */
export function applyStoredDeletions(kv: KV): void {
  forgetDeletedCustomers(new Snapshot(kv).get().deletedCustomerIds, kv)
}

/** Customers on screen that were not deleted: a lookup result or a new customer may outlive the deletion. */
export function withoutDeleted<T extends { id: string }>(customers: T[], deletedIds: readonly string[] | undefined): T[] {
  return deletedIds?.length ? customers.filter((c) => !deletedIds.includes(c.id)) : customers
}
