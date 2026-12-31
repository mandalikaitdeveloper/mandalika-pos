/** The number behind a menu badge: null (unknown) only when nothing was ever loaded and the last try failed. */
export function badgeCount<T>(q: { data?: T; error: string | null }, zero: T): T | null {
  return q.data ?? (q.error ? null : zero)
}
