/** What to check before a count (tablets, waiting receipts), shown inside its start, finish and submit dialogs. */
export function TabletNotice({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) return null
  return (
    <span role="note" className="mt-3 block space-y-1 rounded-xl bg-warn-bg px-3 py-2 text-xs text-warn-strong">
      {lines.map((line) => <span key={line} className="block">{line}</span>)}
    </span>
  )
}
