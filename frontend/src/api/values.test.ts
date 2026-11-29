import { describe, expect, it } from 'vitest'
import { formatDateValue, formatInstant, formatNumber, parseDateValue, parseNumberInput, shortURL, toInstant, validURL, zoned } from './values'
import { autoValue, isAuto, relationTargets, shownValue, sortable } from './databaseState'
import { freeName, storedOf } from '../components/PropertyEditors'
import type { Paper, PaperRef, Property, PropertyValue } from './types'

describe('date values', () => {
  it('reads the four forms and nothing else', () => {
    expect(parseDateValue('2026-12-10')).toEqual({ start: '2026-12-10', timed: false })
    expect(parseDateValue('2026-12-10T00:30Z')).toEqual({ start: '2026-12-10T00:30Z', timed: true })
    expect(parseDateValue('2026-12-10/2026-12-12')).toEqual({ start: '2026-12-10', end: '2026-12-12', timed: false })
    expect(parseDateValue('2026-12-10T00:30Z/2026-12-10T02:00Z')?.end).toBe('2026-12-10T02:00Z')
    expect(parseDateValue('2026-12-10/2026-12-12T09:00Z')).toBeUndefined()
    expect(parseDateValue('2026-12-10T09:30')).toBeUndefined()
  })

  it('shows times in the zone (spec 2.3)', () => {
    expect(formatDateValue('2026-12-10T00:30Z', 'Asia/Tokyo')).toBe('2026-12-10 09:30')
    expect(formatDateValue('2026-12-10/2026-12-12', 'Asia/Tokyo')).toBe('2026-12-10 → 2026-12-12')
    expect(formatDateValue('2026-12-10T00:30Z/2026-12-10T02:00Z', 'Asia/Tokyo')).toBe('2026-12-10 09:30 → 11:00')
    expect(formatInstant('2026-11-29T01:05:00Z', 'Asia/Tokyo')).toBe('2026/11/29 10:05')
  })

  it('turns a time in a zone into the UTC instant (T22)', () => {
    expect(toInstant('2026-12-15', '00:00', 'Asia/Tokyo')).toBe('2026-12-14T15:00Z')
    expect(toInstant('2026-07-01', '09:30', 'America/New_York')).toBe('2026-07-01T13:30Z')
    expect(toInstant('2026-01-01', '09:30', 'America/New_York')).toBe('2026-01-01T14:30Z')
    expect(zoned('2026-12-14T15:00Z', 'Asia/Tokyo')).toEqual({ date: '2026-12-15', time: '00:00' })
  })

  it('stores what the editor holds, refusing an end before the start (T23)', () => {
    const base = { start: '2026-12-15', startTime: '', end: '', endTime: '', hasEnd: false, timed: false }
    expect(storedOf(base, 'Asia/Tokyo')).toBe('2026-12-15')
    expect(storedOf({ ...base, timed: true, startTime: '00:00' }, 'Asia/Tokyo')).toBe('2026-12-14T15:00Z')
    expect(storedOf({ ...base, hasEnd: true, end: '2026-12-17' }, 'UTC')).toBe('2026-12-15/2026-12-17')
    expect(storedOf({ ...base, hasEnd: true, end: '2026-12-15' }, 'UTC')).toBe('2026-12-15')
    expect(storedOf({ ...base, hasEnd: true, end: '2026-12-14' }, 'UTC')).toBe('bad-end')
    expect(storedOf({ ...base, timed: true, startTime: '25:00' }, 'UTC')).toBeUndefined()
  })
})

describe('numbers and urls', () => {
  it('reads typed numbers without digit-group commas (T6, T7)', () => {
    expect(parseNumberInput('1,200')).toBe(1200)
    expect(parseNumberInput('-3.5')).toBe(-3.5)
    expect(parseNumberInput('1.2.3')).toBeUndefined()
    expect(parseNumberInput('abc')).toBeUndefined()
    expect(parseNumberInput('')).toBeUndefined()
    expect(formatNumber(1200, 'en')).toBe('1,200')
  })

  it('takes only http and https URLs with a host', () => {
    expect(validURL('https://example.com/a?b=1')).toBe(true)
    expect(validURL('javascript:alert(1)')).toBe(false)
    expect(validURL('example.com')).toBe(false)
    expect(validURL('https://')).toBe(false)
    expect(shortURL('https://example.com/specs')).toBe('example.com/specs')
  })
})

describe('values under the definitions', () => {
  const val = (value: unknown) => ({ value } as PropertyValue)
  const prop = (type: Property['type']): Property => ({ id: 'p', name: 'P', type })
  it('shows numbers, checked boxes and relations', () => {
    expect(shownValue(prop('number'), val(3))).toBe(3)
    expect(shownValue(prop('number'), val('3'))).toBeUndefined()
    expect(shownValue(prop('checkbox'), val(true))).toBe(true)
    expect(shownValue(prop('checkbox'), val(false))).toBeUndefined()
    expect(shownValue(prop('relation'), val(['a', 'b']))).toEqual(['a', 'b'])
    expect(shownValue(prop('created_at'), val('x'))).toBeUndefined()
  })

  it('keeps the relation targets the reader may see', () => {
    const a = { id: 'a', title: 'A' } as PaperRef
    expect(relationTargets(['a', 'hidden'], { a })).toEqual([a])
    expect(relationTargets(['hidden'], new Map())).toEqual([])
  })

  it('knows the automatic and sortable types', () => {
    expect(isAuto('created_by')).toBe(true)
    expect(isAuto('date')).toBe(false)
    expect(sortable('number')).toBe(true)
    expect(sortable('checkbox')).toBe(false)
    expect(sortable('created_by')).toBe(false)
    const item = { created_at: 'c', updated_at: 'u', created_by: { kind: 'system', user_id: '', name: 'papers' }, updated_by: { kind: 'human', user_id: 'x', name: 'X' } } as Paper
    expect(autoValue('created_at', item)).toBe('c')
    expect(autoValue('updated_by', item)).toEqual(item.updated_by)
  })

  it('names a shown column without taking another property name', () => {
    expect(freeName('Created by', ['Status'])).toBe('Created by')
    expect(freeName('Created by', ['Created by', 'Created by 2'])).toBe('Created by 3')
  })
})
