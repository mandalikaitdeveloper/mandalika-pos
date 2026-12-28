import type { StockCountMovedLine } from '@mandalika/api'
import { Button } from '../../ui/Button'
import { movedQuestion, type CountedWhen } from './movedLines'

interface MovedLineChoiceProps {
  line: StockCountMovedLine
  allSinceStart: boolean
  /** Product and size, so the buttons of several rows can be told apart. */
  label: string
  onAnswer: (when: CountedWhen) => void
  onRecount: () => void
}

/** The question in the row of a line whose stock moved: nothing is preselected. It fills its column without widening it. */
export function MovedLineChoice({ line, allSinceStart, label, onAnswer, onRecount }: MovedLineChoiceProps) {
  const q = movedQuestion(line, allSinceStart)
  return (
    <div role="group" aria-label={`Waktu hitung ${label}`} className="mt-2 w-0 min-w-full rounded-xl bg-warn-bg px-3 py-2 text-xs">
      <p role="alert" className="text-warn-strong">{q.question}</p>
      {q.hint && <p className="mt-1 font-bold text-warn-strong">{q.hint}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => onAnswer('after_movement')}>{q.after}</Button>
        <Button variant="secondary" size="sm" onClick={() => onAnswer('before_movement')}>{q.before}</Button>
        <Button variant="secondary" size="sm" onClick={onRecount}>Hitung ulang</Button>
      </div>
    </div>
  )
}
