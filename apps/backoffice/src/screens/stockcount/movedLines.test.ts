import { describe, expect, it } from 'vitest'
import { ApiError, type StockCountMovedLine } from '@mandalika/api'
import { afterRefusal, isOpenQuestion, movedFields, movedLinesFrom, movedMoment, movedQuestion } from './movedLines'

const at = (h: number, m = 0, day = 10) => new Date(2026, 4, day, h, m).toISOString()
const line = (over: Partial<StockCountMovedLine> = {}): StockCountMovedLine => ({
  productId: 'p', variantSize: '30ml', movedQty: -2, firstMovedAt: at(9), lastMovedAt: at(9), movementCount: 1, movementSeq: 41, ...over,
})
const now = new Date(2026, 4, 10, 17)

describe('movedFields', () => {
  it('always sends movementSeen, 0 when nothing is known', () => {
    expect(movedFields(undefined, 8)).toEqual({ movementSeen: 0 })
  })
  it('sends countedWhen only for an answered question about the same number', () => {
    expect(movedFields({ line: line(), value: 8 }, 8)).toEqual({ movementSeen: 41 })
    expect(movedFields({ line: line(), value: 8, when: 'before_movement' }, 8)).toEqual({ movementSeen: 41, countedWhen: 'before_movement' })
    expect(movedFields({ line: line(), value: 8, when: 'before_movement' }, 9)).toEqual({ movementSeen: 41 })
  })
})

describe('movedLinesFrom', () => {
  const body = { error: 'x', data: { code: 'count_line_moved', lines: [line()] } }
  it('reads only the 409 of a moved line', () => {
    expect(movedLinesFrom(new ApiError(409, 'x', 'http', body))).toHaveLength(1)
    expect(movedLinesFrom(new ApiError(409, 'x', 'http', { error: 'x' }))).toBeNull()
    expect(movedLinesFrom(new ApiError(400, 'x', 'http', body))).toBeNull()
    expect(movedLinesFrom(new Error('x'))).toBeNull()
  })
})

describe('afterRefusal', () => {
  it('keeps an answer given while the unanswered save was on its way', () => {
    const answered = { line: line(), value: 8, when: 'after_movement' as const }
    expect(afterRefusal(answered, line(), 8, undefined).when).toBe('after_movement')
  })
  it('asks again after a newer movement, another number or a refused answer', () => {
    const answered = { line: line(), value: 8, when: 'after_movement' as const }
    expect(afterRefusal(answered, line({ movementSeq: 42 }), 8, undefined).when).toBeUndefined()
    expect(afterRefusal(answered, line(), 7, undefined).when).toBeUndefined()
    expect(afterRefusal(answered, line(), 8, 'after_movement').when).toBeUndefined()
  })
})

describe('isOpenQuestion', () => {
  it('is open only while unanswered and the field still holds the asked number', () => {
    expect(isOpenQuestion({ line: line(), value: 8 }, 8)).toBe(true)
    expect(isOpenQuestion({ line: line(), value: 8 }, 9)).toBe(false)
    expect(isOpenQuestion({ line: line(), value: 8 }, undefined)).toBe(false)
    expect(isOpenQuestion({ line: line(), value: 8, when: 'after_movement' }, 8)).toBe(false)
    expect(isOpenQuestion(undefined, 8)).toBe(false)
  })
})

describe('movedQuestion', () => {
  it('asks before or after one movement', () => {
    const q = movedQuestion(line(), true, now)
    expect(q.question).toBe('Stok bergerak -2 sejak opname dimulai, terakhir 09.00. Kapan rak ini dihitung?')
    expect([q.after, q.before, q.hint]).toEqual(['Setelah itu', 'Sebelum itu', null])
  })
  it('says that neither answer fits a count between several movements', () => {
    const q = movedQuestion(line({ movementCount: 3, movedQty: 0, lastMovedAt: at(14, 5) }), true, now)
    expect(q.question).toBe('Stok bergerak 3 kali (jumlah bersih 0) sejak opname dimulai, antara 09.00 dan 14.05. Kapan rak ini dihitung?')
    expect([q.after, q.before]).toEqual(['Setelah yang terakhir', 'Sebelum yang pertama'])
    expect(q.hint).toContain('di antara')
    expect(q.hint).toContain('Hitung ulang')
  })
  it('does not call a part of the movements all of them since the start', () => {
    expect(movedQuestion(line(), false, now).question).toBe('Stok bergerak -2, terakhir 09.00. Kapan rak ini dihitung?')
  })
  it('names the date of a movement of another day', () => {
    expect(movedMoment(at(23, 30, 9), now)).toBe('09 Mei 23.30')
    expect(movedMoment(at(8, 5), now)).toBe('08.05')
  })
})
