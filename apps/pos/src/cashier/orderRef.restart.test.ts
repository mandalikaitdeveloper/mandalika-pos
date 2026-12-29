import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JournalOutboxStore, RECEIPT_ARCHIVE_KEY, SyncEngine, type ApiLike, type KV } from '@mandalika/sync'
import { CapacitorPreferencesKV } from '../../../../packages/sync/src/storage'
import { createFakeJournal, type FakeJournal } from '../../../../packages/sync/src/testFixtures/fakeJournal'
import { DEVICE_CODE_KEY } from './deviceCode'
import { createSaleNumber, raiseOrderSeqs, reserveOrderNo } from './orderRef'

// The receipt number counter against a storage that loses its last write: Android Preferences answers once the
// write is handed to the OS, so a tablet that stops right after the tap keeps the sale (journal) but not the counter.

const OUTLET = 'outlet-uuid-1'
const COUNTER = 'mandalika.pos.orderSeq.AA'

/** Preferences whose writes reach the disk only on {@link land}; {@link kill} drops the ones still on the way. */
function fakePreferences() {
  const disk = new Map<string, string>()
  let queue: [string, string | null][] = []
  return {
    plugin: {
      keys: async () => ({ keys: [...disk.keys()] }),
      get: async ({ key }: { key: string }) => ({ value: disk.get(key) ?? null }),
      set: async ({ key, value }: { key: string; value: string }) => void queue.push([key, value]),
      remove: async ({ key }: { key: string }) => void queue.push([key, null]),
    },
    land() {
      for (const [k, v] of queue) {
        if (v === null) disk.delete(k)
        else disk.set(k, v)
      }
      queue = []
    },
    kill() { queue = [] },
  }
}

type Body = { items: { idempotencyKey: string }[] }
const request = async (_m: string, _p: string, body: Body) => ({
  data: {
    processed: body.items.length, version: 0,
    results: body.items.map((i) => ({ idempotencyKey: i.idempotencyKey, status: 'ok', orderId: `srv-${i.idempotencyKey}` })),
  },
})
const api = { request: request as unknown as ApiLike['request'] }

let prefs = fakePreferences()
let journal: FakeJournal = createFakeJournal()

/** A start of the app: the storage read from disk and the journal from its file. */
async function boot() {
  journal = journal.restart()
  const kv = new CapacitorPreferencesKV(prefs.plugin)
  await kv.hydrate()
  const store = await JournalOutboxStore.open(journal.plugin, kv)
  const engine = new SyncEngine(api, {}, kv, { actor: null, outboxStore: store })
  await engine.rehydrate()
  return { kv: kv as KV, engine, store }
}
type Device = Awaited<ReturnType<typeof boot>>

async function setUp(code: string | null, counter: string) {
  const d = await boot()
  if (code) d.kv.set(DEVICE_CODE_KEY, JSON.stringify({ outletId: OUTLET, code }))
  d.kv.set(code ? `mandalika.pos.orderSeq.${code}` : 'mandalika.pos.orderSeq', counter)
  prefs.land()
}

const take = async (d: Device) => (await reserveOrderNo('BSD', d.engine.deviceId, OUTLET, d.kv, d.engine.usedOrderNumbers())).orderNo

async function sell(d: Device) {
  const orderNumber = await take(d)
  await d.engine.enqueue('order', { orderNumber, paymentMethod: 'cash', quotedTotal: 1000 })
  return orderNumber
}

async function sendAll(d: Device) {
  vi.stubGlobal('navigator', { onLine: true })
  await d.engine.flushNow()
  expect(d.engine.outbox.all()).toEqual([])
  vi.stubGlobal('navigator', { onLine: false })
}

// The last four digits: a one-character device tag can itself be a digit.
const seq = (orderNo: string) => Number(orderNo.slice(-4))

beforeEach(() => {
  prefs = fakePreferences()
  journal = createFakeJournal()
  vi.stubGlobal('navigator', { onLine: false })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** Three sales, each followed at once by a stop that loses the counter write. */
async function threeStops() {
  const numbers: string[] = []
  for (let i = 0; i < 3; i++) {
    numbers.push(await sell(await boot()))
    prefs.kill()
  }
  return numbers
}

describe('a receipt number is never given again', () => {
  it('after three stops right after the tap and everything sent, the next sale gets a new number', async () => {
    await setUp('AA', '7')
    expect(await threeStops()).toEqual(['BSD-AA0008', 'BSD-AA0009', 'BSD-AA0010'])
    const d = await boot()
    expect(d.kv.get(COUNTER)).toBe('7')
    await sendAll(d)
    expect(await take(d)).toBe('BSD-AA0011')
  })

  it('the start step repairs the counter, so it holds after the receipts are gone', async () => {
    await setUp('AA', '7')
    await threeStops()
    const d = await boot()
    await raiseOrderSeqs(d.kv, d.engine.usedOrderNumbers())
    prefs.land()
    await sendAll(d)
    await d.store.kv.setDurable(RECEIPT_ARCHIVE_KEY, '[]')
    const after = await boot()
    expect(after.engine.usedOrderNumbers()).toEqual([])
    expect(await take(after)).toBe('BSD-AA0011')
  })

  it('counts the replacement sale of a void', async () => {
    await setUp('AA', '7')
    const d = await boot()
    const orderNumber = await take(d)
    await d.engine.enqueue('void', {
      orderId: 'srv-old', orderNumber: 'BSD-AA0007',
      replacement: { orderUuid: '11111111-2222-4333-8444-555555555555', orderNumber, paymentMethod: 'cash', quotedTotal: 1000 },
    })
    prefs.kill()
    const after = await boot()
    await sendAll(after)
    expect(seq(await take(after))).toBe(9)
  })

  // Device ids whose fallback tag is the letter P and the digit 7.
  it.each([['a', 'P'], ['+', '7']])('holds without a device code too (device id %s, tag %s)', async (deviceId, tag) => {
    await prefs.plugin.set({ key: 'mandalika.pos.deviceId', value: deviceId })
    prefs.land()
    await setUp(null, '7')
    const numbers = await threeStops()
    expect(numbers[0]).toBe(`BSD-${tag}0008`)
    expect(numbers.map(seq)).toEqual([8, 9, 10])
    const d = await boot()
    await sendAll(d)
    expect(seq(await take(d))).toBe(11)
  })

  it('a code registered only after the start is numbered above the receipts that carry it', async () => {
    const d = await boot()
    await d.engine.enqueue('order', { orderNumber: 'BSD-AB0020', paymentMethod: 'cash', quotedTotal: 1000 })
    await sendAll(d)
    d.kv.set(DEVICE_CODE_KEY, JSON.stringify({ outletId: OUTLET, code: 'AB' }))
    expect(await take(d)).toBe('BSD-AB0021')
  })
})

describe('raiseOrderSeqs', () => {
  it('raises each counter to its highest number, never lowers one and ignores other formats', async () => {
    const d = await boot()
    d.kv.set(COUNTER, '30')
    d.kv.set('mandalika.pos.orderSeq.AB', '2')
    const set = vi.spyOn(d.kv, 'setDurable')
    await raiseOrderSeqs(d.kv, ['BSD-AA0012', 'BSD-AB0009', 'OUT-AB0005', 'BSD-70004', 'BSD-A0006', 'ORD-1', 'BSD-AA', 'x'])
    expect(d.kv.get(COUNTER)).toBe('30')
    expect(d.kv.get('mandalika.pos.orderSeq.AB')).toBe('9')
    expect(d.kv.get('mandalika.pos.orderSeq')).toBe('6')
    expect(set.mock.calls.map(([k]) => k).sort()).toEqual(['mandalika.pos.orderSeq', 'mandalika.pos.orderSeq.AB'])
  })

  it('a failed write leaves the other counters raised, keeps the number for this start and reports the error', async () => {
    const d = await boot()
    const boom = new Error('disk full')
    const write = d.kv.setDurable.bind(d.kv)
    vi.spyOn(d.kv, 'setDurable').mockImplementation(async (k, v) => {
      if (k === COUNTER) throw boom
      await write(k, v)
    })
    await expect(raiseOrderSeqs(d.kv, ['BSD-AA0012', 'BSD-AB0009'])).rejects.toBe(boom)
    expect(d.kv.get(COUNTER)).toBe('12')
    expect(d.kv.get('mandalika.pos.orderSeq.AB')).toBe('9')
  })
})

// A write the journal refused (the storage is full). The same sale tried again keeps its number: it has the same
// uuid, so the same idempotency key, and can only ever be one sale.
describe('a sale the tablet refused to store', () => {
  const SALE = '22222222-2222-4333-8444-555555555555'
  const OTHER = '33333333-2222-4333-8444-555555555555'

  /** The sale gate's two steps, as CashierScreen runs them. */
  async function attempt(d: Device, held: ReturnType<typeof createSaleNumber>, saleUuid: string) {
    const orderNumber = held.again(saleUuid) ?? (await take(d))
    held.keep(saleUuid, orderNumber)
    await d.engine.enqueue('order', { orderNumber, paymentMethod: 'cash', quotedTotal: 1000 }, saleUuid)
    held.clear()
    return orderNumber
  }
  const stored = (d: Device) => d.engine.outbox.all().map((i) => i.payload.orderNumber)

  async function refused(readAllFails: boolean) {
    await setUp('AA', '7')
    const d = await boot()
    const held = createSaleNumber()
    journal.ctl.mode = 'reject'
    journal.ctl.readAllFails = readAllFails
    await expect(attempt(d, held, SALE)).rejects.toThrow()
    journal.ctl.mode = 'ok'
    journal.ctl.readAllFails = false
    return { d, held }
  }

  it.each([false, true])('keeps the number for the next try (journal unreadable after the failure: %s)', async (readAllFails) => {
    const { d, held } = await refused(readAllFails)
    expect(await attempt(d, held, SALE)).toBe('BSD-AA0008')
    expect(stored(d)).toEqual(['BSD-AA0008'])
    expect(await take(d)).toBe('BSD-AA0009')
  })

  it('leaves a gap when another cart is sold instead', async () => {
    const { d, held } = await refused(false)
    expect(await attempt(d, held, OTHER)).toBe('BSD-AA0009')
  })

  it('leaves a gap after a restart', async () => {
    await refused(false)
    prefs.land()
    expect(await attempt(await boot(), createSaleNumber(), SALE)).toBe('BSD-AA0009')
  })

  // The first write lands unseen, a second refusal reads the row back, and the third try must still name the
  // number that is stored: the queue keeps the item it already has under this key.
  it('shows the stored number when a refused write turns out to be stored', async () => {
    await setUp('AA', '7')
    const d = await boot()
    const held = createSaleNumber()
    journal.ctl.failAt = 'afterCommit'
    journal.ctl.readAllFails = true
    await expect(attempt(d, held, SALE)).rejects.toThrow()
    journal.ctl.readAllFails = false
    journal.ctl.mode = 'reject'
    await expect(attempt(d, held, SALE)).rejects.toThrow()
    journal.ctl.mode = 'ok'
    expect(stored(d)).toEqual(['BSD-AA0008'])
    expect(await attempt(d, held, SALE)).toBe('BSD-AA0008')
    expect(stored(d)).toEqual(['BSD-AA0008'])
  })
})
