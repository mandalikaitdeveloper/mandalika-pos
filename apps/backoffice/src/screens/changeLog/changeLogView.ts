import type { ChangeLogEntry, ChangeLogField } from '@mandalika/api'
import { money } from '../products/bundleSettings'
import { fmtWib } from '../../lib/fmtWib'
import { LOYALTY_REWARD, LOYALTY_TRIGGER, LOYALTY_TYPE } from '../../lib/labels/loyalty'
import { PROMOTION_TYPE } from '../../lib/labels/promotion'
import { ROLE } from '../../lib/labels/role'
import type { LabelMap } from '../../lib/labels/types'
import { formatValue, settingLabel } from '../settings/settingsDiff'
import { permissionLabel } from '../users/permissionChanges'

/** What a row of a code says once its content went with a deleted customer. */
export const EMPTIED = 'Isi dihapus bersama data pelanggan'
/** What a row without any difference says, such as a password or PIN change. */
export const NO_DETAIL = 'Tanpa rincian'

const TYPE: Record<string, string> = {
  user: 'Pengguna', role: 'Role', product: 'Produk', outlet_price: 'Harga outlet', bundle_price: 'Harga bundle',
  promotion: 'Promosi', discount_code: 'Kode diskon', loyalty: 'Loyalitas', settings: 'Pengaturan', outlet: 'Outlet', warehouse: 'Gudang',
  receipt_template: 'Template struk', pos_layout: 'Tata letak kasir', customer: 'Pelanggan',
}
const ACTION: Record<string, string> = {
  created: 'Dibuat', updated: 'Diubah', deleted: 'Dihapus', password_reset: 'Password direset',
  password_changed: 'Password diganti sendiri', pin_set: 'PIN diatur', pin_cleared: 'PIN dihapus',
  pin_unlocked: 'Kunci PIN dibuka', imported: 'Impor CSV', bulk_created: 'Dibuat massal', assigned: 'Outlet dipindahkan',
  pulled: 'Ditarik dari ERP',
}

export const typeLabel = (type: string): string => TYPE[type] ?? type
export const actionLabel = (action: string): string => ACTION[action] ?? action
export const TYPE_OPTIONS = Object.entries(TYPE).map(([value, label]) => ({ value, label }))

/** Field names that read the same on every record. */
const FIELD: Record<string, string> = {
  name: 'Nama', email: 'Email', role: 'Peran', homeOutlet: 'Outlet utama', allOutlets: 'Semua Outlet',
  extraOutlets: 'Outlet tambahan', permissions: 'Izin', brand: 'Merek', category: 'Kategori', description: 'Deskripsi',
  sellable: 'Dijual', isActive: 'Aktif', isFeatured: 'Unggulan', isFavourite: 'Favorit', price: 'Harga', sku: 'SKU',
  barcode: 'Barcode', variantActive: 'Ukuran aktif', unavailable: 'Tidak dijual', priceGroup: 'Kelompok harga',
  type: 'Jenis', value: 'Nilai', minPurchase: 'Minimum belanja', products: 'Produk', variantKeys: 'Varian',
  variantSizes: 'Ukuran', outlets: 'Outlet', outlet: 'Outlet', combinable: 'Bisa digabung', combinableWith: 'Digabung dengan',
  activeFromHour: 'Jam mulai', activeToHour: 'Jam selesai', activeDays: 'Hari aktif', startDate: 'Tanggal mulai',
  endDate: 'Tanggal berakhir', codeOnly: 'Hanya dengan kode', autoApply: 'Otomatis diterapkan', rules: 'Aturan',
  code: 'Kode', promotion: 'Promosi', usageLimit: 'Batas pemakaian', perCustomerLimit: 'Batas per pelanggan',
  customerId: 'Pelanggan', enabled: 'Aktif', tierEnabled: 'Tingkatan member', pointsPerThousand: 'Poin per Rp 1.000 belanja',
  redemptionRate: 'Nilai 1 poin (Rp)', trigger: 'Pemicu', rewardType: 'Jenis hadiah', rewardValue: 'Nilai hadiah',
  rewardProductIds: 'Produk hadiah', campaignStartDate: 'Kampanye mulai', campaignEndDate: 'Kampanye berakhir',
  applicableProductIds: 'Produk berlaku', minimumSpend: 'Minimum belanja', address: 'Alamat', phone: 'Telepon',
  logoUrl: 'Logo', timezone: 'Zona waktu', leadTimeDays: 'Lead time', isDefault: 'Standar', paperWidth: 'Lebar kertas',
  content: 'Isi', pilotOutlet: 'Outlet pilot', count: 'Jumlah kode', fileName: 'Nama file', created: 'Baru',
  updated: 'Diperbarui', newCategories: 'Kategori baru', outletPrices: 'Harga outlet yang ikut terhapus',
  linkedCodes: 'Kode yang terhubung', mergedRecords: 'Data gabungan yang ikut terhapus', deactivated: 'Produk dinonaktifkan',
}
const SETTING: Record<string, string> = {
  paymentMethods: 'Metode pembayaran', receipt: 'Struk', documents: 'Dokumen', receiveApproverRoles: 'Penyetuju penerimaan transfer',
  waReceiptTemplate: 'Pesan WhatsApp struk', receiptPage: 'Halaman struk digital',
}
const SUB_KEY: Record<string, string> = { label: 'Nama', isEnabled: 'Aktif', isCash: 'Masuk laci kas' }

export function fieldLabel(entry: ChangeLogEntry, c: ChangeLogField): string {
  if (c.field === 'items') return typeLabel(entry.entityType)
  if (entry.entityType === 'settings') {
    const own = settingLabel(c.key ? `${c.field}.${c.key}` : c.field)
    if (own) return own
  }
  const base = (entry.entityType === 'settings' ? SETTING[c.field] : undefined) ?? FIELD[c.field] ?? c.field
  if (!c.key) return base
  const key = c.field === 'paymentMethods' ? c.key.split(' · ').map((part) => SUB_KEY[part] ?? part).join(' · ') : c.key
  return `${base} · ${key}`
}

export function whoLabel(entry: ChangeLogEntry): string {
  const name = entry.actorName
  switch (entry.source) {
    case 'import': return `${name || 'Pengguna'} (impor CSV)`
    case 'erp': return name ? `ERP (ditarik oleh ${name})` : 'ERP (jadwal)'
    case 'system': return 'Sistem'
    default: return name || 'Pengguna tidak diketahui'
  }
}

/** A code row emptied together with a deleted customer: nothing of it is left to name it by. */
const isEmptied = (e: ChangeLogEntry) => e.entityType === 'discount_code' && !e.entityLabel && e.changeCount === 0

export function rowLabel(entry: ChangeLogEntry): string {
  if (isEmptied(entry)) return typeLabel(entry.entityType)
  if (entry.entityLabel) return entry.entityLabel
  if (entry.entityType === 'discount_code') return entry.action === 'bulk_created' ? 'Tanpa awalan' : 'Kode pribadi'
  if (entry.entityType === 'customer') return 'Pelanggan dihapus'
  return typeLabel(entry.entityType)
}

const MONEY = new Set(['price', 'minPurchase', 'minimumSpend', 'roundingAmount'])
/** Texts someone typed: "true" in them is not a yes. */
const FREE_TEXT = new Set(['name', 'code', 'sku', 'barcode', 'description', 'brand', 'address', 'fileName', 'items', 'deactivated'])
const LISTS = new Set(['permissions', 'extraOutlets', 'unavailable', 'products', 'variantKeys', 'variantSizes', 'outlets',
  'combinableWith', 'activeDays', 'receiveApproverRoles', 'rewardProductIds', 'applicableProductIds'])
const DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab']
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

/** The codes of a loyalty rule, by field. */
const LOYALTY: Record<string, LabelMap<string>> = { type: LOYALTY_TYPE, trigger: LOYALTY_TRIGGER, rewardType: LOYALTY_REWARD }

type Side = 'old' | 'new'

const rupiah = (v: string) => (Number.isFinite(Number(v)) ? money(Number(v)) : v)

/** An amount that is rupiah or percent by the record's type. Only the row itself says the type, if it changed with it. */
function amount(entry: ChangeLogEntry, v: string, side: Side): string {
  const type = entry.changes.find((c) => c.field === 'type')?.[side]?.[0]
  if (type === 'fixed') return rupiah(v)
  if (type === 'percentage') return `${v}%`
  return v
}

function formatOne(entry: ChangeLogEntry, c: ChangeLogField, v: string, side: Side): string {
  if (MONEY.has(c.field)) return rupiah(v)
  if (c.field === 'value') return amount(entry, v, side)
  if (c.field === 'permissions') return permissionLabel(v)
  if (c.field === 'role' || c.field === 'receiveApproverRoles') return ROLE[v as keyof typeof ROLE]?.label ?? v
  if (c.field === 'activeDays') return DAYS[Number(v)] ?? v
  if (c.field === 'customerId') return `Pelanggan ${v.slice(0, 8)}`
  if (c.field === 'type' && (entry.entityType === 'promotion' || entry.entityType === 'discount_code')) {
    return PROMOTION_TYPE[v as keyof typeof PROMOTION_TYPE]?.label ?? v
  }
  if (entry.entityType === 'loyalty' && LOYALTY[c.field]) return LOYALTY[c.field][v]?.label ?? v
  if (entry.entityType === 'settings' && (c.field === 'roundingType' || c.field === 'roundingDirection')) return formatValue(c.field, v)
  if (FREE_TEXT.has(c.field)) return v
  if (v === 'true') return 'Ya'
  if (v === 'false') return 'Tidak'
  return ISO_TIME.test(v) ? fmtWib(v) : v
}

/** The content of a new or a deleted record: it did not change. */
const oneSidedContent = (c: ChangeLogField) => c.field === 'content' && (!c.old?.length || !c.new?.length)

/** One side of a change in words. An empty side of an outlet assignment is the default template or layout. */
function sideText(entry: ChangeLogEntry, c: ChangeLogField, side: Side): string {
  const values = c[side]
  if (!values?.length) return entry.action === 'assigned' ? 'Standar' : '-'
  // The content of a template or layout is kept as a fingerprint: only that it changed, or was there, is worth showing.
  if (c.field === 'content') {
    if (oneSidedContent(c)) return 'Ada isi'
    return side === 'new' ? 'Isi diubah' : '-'
  }
  return values.map((v) => formatOne(entry, c, v, side)).join(', ')
}

export function listDiff(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  return { added: after.filter((v) => !before.includes(v)), removed: before.filter((v) => !after.includes(v)) }
}

export interface DetailLine {
  id: string
  label: string
  before: string
  after: string
  /** Set for a list: what it gained and lost, in words. */
  list?: { added: string[]; removed: string[] }
}

export function detailLines(entry: ChangeLogEntry): DetailLine[] {
  return entry.changes.map((c, i) => {
    // Numbered: two records of one name give two changes of one field and key.
    const line: DetailLine = {
      id: `${i}|${c.field}|${c.key ?? ''}`, label: fieldLabel(entry, c),
      before: sideText(entry, c, 'old'), after: sideText(entry, c, 'new'),
    }
    if (!LISTS.has(c.field)) return line
    const diff = listDiff(c.old ?? [], c.new ?? [])
    // Lists that differ in their ids alone read the same by name: both sides are shown then.
    if (!diff.added.length && !diff.removed.length) return line
    return {
      ...line,
      list: {
        added: diff.added.map((v) => formatOne(entry, c, v, 'new')),
        removed: diff.removed.map((v) => formatOne(entry, c, v, 'old')),
      },
    }
  })
}

export const listText = ({ added, removed }: { added: string[]; removed: string[] }): string =>
  [added.length && `Ditambah: ${added.join(', ')}`, removed.length && `Dihapus: ${removed.join(', ')}`].filter(Boolean).join('; ')

/** The items of an ERP pull: one stored change that names them, while the row's count is the number of items. */
const PULL_NAMES = 2
function pulledText(entry: ChangeLogEntry, c: ChangeLogField): string {
  const names = c.new ?? []
  const what = c.field === 'deactivated' ? 'produk dinonaktifkan' : typeLabel(entry.entityType).toLowerCase()
  const more = entry.changeCount > PULL_NAMES ? ', …' : ''
  return `${entry.changeCount} ${what}: ${names.slice(0, PULL_NAMES).join(', ')}${more}`
}

/** The first difference of a row, and how many others there are. */
export function summary(entry: ChangeLogEntry): { text: string; more: number } {
  if (isEmptied(entry)) return { text: EMPTIED, more: 0 }
  const at = entry.changes.findIndex((c) => !oneSidedContent(c))
  const first = entry.changes[at]
  if (!first) return { text: NO_DETAIL, more: 0 }
  if (entry.action === 'pulled') return { text: pulledText(entry, first), more: 0 }
  const line = detailLines(entry)[at]
  const oneSided = entry.action !== 'assigned' && (!first.old?.length || !first.new?.length)
  const value = line.list ? listText(line.list)
    : first.field === 'content' ? 'diubah'
    : oneSided ? (first.new?.length ? line.after : line.before)
    : `${line.before} → ${line.after}`
  return { text: `${line.label}: ${value}`, more: Math.max(0, entry.changeCount - 1) }
}

/** What to say when a row holds fewer than it counts; '' when it holds everything. */
export function truncatedNote(entry: ChangeLogEntry): string {
  const pulled = entry.action === 'pulled'
  const kept = pulled ? (entry.changes[0]?.new?.length ?? 0) : entry.changes.length
  if (entry.changeCount <= kept) return ''
  return `Hanya ${kept} dari ${entry.changeCount} ${pulled ? 'nama' : 'perubahan'} yang disimpan.`
}
