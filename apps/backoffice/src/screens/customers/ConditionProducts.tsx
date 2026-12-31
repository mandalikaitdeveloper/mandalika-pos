import type { Product } from '@mandalika/api'
import { Button } from '../../ui/Button'
import { MessageStrip } from '../../ui/MessageStrip'
import { ProductVariantPicker } from './ProductVariantPicker'

interface ConditionProductsProps {
  /** False until the product list has answered. */
  loaded: boolean
  products: Product[]
  error: string | null
  onRetry: () => void
  value: string[]
  onChange: (next: string[]) => void
}

/** The products of a loyalty condition: an unloaded list is loading or failed, never empty. */
export function ConditionProducts({ loaded, products, error, onRetry, value, onChange }: ConditionProductsProps) {
  return (
    <div className="space-y-2">
      {error && (
        <MessageStrip tone="error">
          Daftar produk gagal dimuat. {error}{' '}
          <Button variant="secondary" size="sm" onClick={onRetry}>Coba lagi</Button>
        </MessageStrip>
      )}
      {loaded
        ? <ProductVariantPicker products={products} value={value} onChange={onChange} />
        : !error && <p role="status" className="text-sm text-ink-500">Memuat produk…</p>}
    </div>
  )
}
