import { useEffect, useMemo, useRef, useState } from 'react'
import type { Ingredient, IngredientCategory } from '@mandalika/api'
import { Search } from 'lucide-react'
import { api } from '../../api'
import { loadAllIngredients } from '../../lib/loadAll'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { Button } from '../../ui/Button'
import { MessageStrip } from '../../ui/MessageStrip'
import { fieldClass } from '../../ui/Field'

/** The ingredient lists change rarely. */
const PICKER_POLL_MS = 600_000

interface Props {
  excludeIds: string[]
  onPick: (ing: Ingredient) => void
  /** Collapse the picker (Escape in the search input). Optional. */
  onClose?: () => void
}

export function RecipeIngredientPicker({ excludeIds, onPick, onClose }: Props) {
  const iq = usePolledQuery<Ingredient[]>(() => loadAllIngredients((page, limit) => api.listIngredients({ page, limit })), [], PICKER_POLL_MS, { retryFast: true })
  const cq = usePolledQuery<IngredientCategory[]>(() => api.listIngredientCategories(), [], PICKER_POLL_MS, { retryFast: true })
  const cats = cq.data ?? []
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Focus the search input once when the picker mounts (opens).
  useEffect(() => {
    searchInputRef.current?.focus()
  }, [])

  const results = useMemo(() => {
    const term = q.trim().toLowerCase()
    return (iq.data ?? []).filter((i) =>
      i.isActive &&
      !excludeIds.includes(i.id) &&
      (cat === '' || i.categoryId === cat) &&
      (term === '' || i.name.toLowerCase().includes(term) || (i.sku ?? '').toLowerCase().includes(term)),
    ).slice(0, 8)
  }, [iq.data, q, cat, excludeIds])

  return (
    <div className="rounded-xl border border-paper-2 bg-paper-1 p-2.5 space-y-2">
      {/* full-width search bar */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-700 pointer-events-none" />
        <input
          ref={searchInputRef}
          className={`${fieldClass} pl-9 bg-white`}
          placeholder="Cari bahan (nama / SKU)…"
          aria-label="Cari bahan"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onClose?.() } }}
        />
      </div>

      {/* category filter on its own row */}
      <select
        className={`${fieldClass} bg-white`}
        aria-label="Filter kategori bahan"
        value={cat}
        onChange={(e) => setCat(e.target.value)}
      >
        <option value="">Semua kategori</option>
        {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>

      {(iq.error ?? cq.error) && (
        <MessageStrip tone="error">
          {iq.error ? 'Daftar bahan gagal dimuat.' : 'Daftar kategori bahan gagal dimuat.'} {iq.error ?? cq.error}{' '}
          <Button variant="secondary" size="sm" onClick={() => {
            if (iq.error) void iq.refetch()
            if (cq.error) void cq.refetch()
          }}>Coba lagi</Button>
        </MessageStrip>
      )}

      {/* in-flow results list (no overlay; pushes content down) */}
      <div className="rounded-lg border border-paper-2 bg-white max-h-52 overflow-auto">
        {!iq.data ? (
          !iq.error && <p className="px-3 py-3 text-xs text-ink-700">Memuat bahan…</p>
        ) : results.length === 0 ? (
          <p className="px-3 py-3 text-xs text-ink-700">Tidak ada bahan cocok.</p>
        ) : (
          results.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => { onPick(i); setQ('') }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-paper-1 flex justify-between items-center border-b border-paper-2 last:border-0"
            >
              <span className="font-medium text-ink-900">{i.name}</span>
              <span className="text-ink-700 text-xs">{[i.sku, i.unit].filter(Boolean).join(' · ')}</span>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
