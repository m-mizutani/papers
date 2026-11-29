import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import { asPeople, autoValue, chosenElements, ELEMENT_COLORS, isAuto, relationTargets } from '../api/databaseState'
import type { AutoPropertyType, Element, Paper, PaperRef, Property, PropertyType, Value } from '../api/types'
import { formatDateValue, formatDateValueStored, formatInstant, formatNumber, parseDateValue, parseNumberInput, shortURL, toInstant, validURL, zoned } from '../api/values'
import { useTranslation, type MsgKey } from '../i18n'
import { Popover, type Anchor } from '../ui/Popover'
import { isEnter } from '../utils/keyboard'
import { paperIcon } from '../utils/icon'
import { userTimeZone } from '../utils/timezone'
import { ActorMention, PeopleView } from './UserMention'
import { NO_AUTOFILL } from '../utils/autofill'

// Editors of property values and definitions, shared by the database table
// and the property panel of an item. Values are written as element ids;
// element texts and colours live only in the property definition.

export const TYPE_ICON: Record<PropertyType, string> = {
  text: 'T', number: '#', checkbox: '☑', url: '↗', date: '▦', select: '◉', multi_select: '☰', person: '☺', relation: '⇢',
  created_at: '◷', created_by: '☺', updated_at: '◷', updated_by: '☺',
}
export const TYPE_LABEL: Record<PropertyType, MsgKey> = {
  text: 'propText', number: 'propNumber', checkbox: 'propCheckbox', url: 'propURL', date: 'propDate', select: 'propSelect',
  multi_select: 'propMultiSelect', person: 'propPerson', relation: 'propRelation',
  created_at: 'propCreatedAt', created_by: 'propCreatedBy', updated_at: 'propUpdatedAt', updated_by: 'propUpdatedBy',
}
/** The types people add, in the order of the tiles: by column (text-like, choices, others). */
export const ADDABLE_TYPES: PropertyType[] = ['text', 'number', 'url', 'select', 'multi_select', 'checkbox', 'date', 'person', 'relation']
/** The types papers fills in, in the order of the switches. */
export const AUTO_TYPES: AutoPropertyType[] = ['created_at', 'created_by', 'updated_at', 'updated_by']
const COLOR_LABEL: Record<(typeof ELEMENT_COLORS)[number], MsgKey> = {
  gray: 'colorGray', brown: 'colorBrown', orange: 'colorOrange', yellow: 'colorYellow', green: 'colorGreen',
  blue: 'colorBlue', purple: 'colorPurple', pink: 'colorPink', red: 'colorRed',
}

export function Chip({ el, onRemove }: { el: Element; onRemove?: () => void }) {
  const { t } = useTranslation()
  return (
    <span className={`chip c-${el.color}`}>
      {el.value}
      {onRemove && <button type="button" className="x" aria-label={t('unchoose')} onClick={(e) => { e.stopPropagation(); onRemove() }}>✕</button>}
    </span>
  )
}

/** How a value reads in a cell or the panel. Links (url, relation) do not bubble a press to the cell. */
export function ValueView({ ws, prop, value, papers }: { ws?: string; prop: Property; value: Value | undefined; papers?: Record<string, PaperRef> | Map<string, PaperRef> }) {
  const { lang } = useTranslation()
  if (value === undefined) return null
  if (prop.type === 'select' || prop.type === 'multi_select') {
    return <span className="chips">{chosenElements(prop, value).map((e) => <Chip key={e.id} el={e} />)}</span>
  }
  if (prop.type === 'person') return <PeopleView people={asPeople(value)} />
  if (prop.type === 'number' && typeof value === 'number') return <span className="vt num">{formatNumber(value, lang)}</span>
  if (prop.type === 'checkbox') return <CheckMark on={value === true} />
  if (prop.type === 'url' && typeof value === 'string') {
    return <a className="vt link" href={value} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{shortURL(value)}</a>
  }
  if (prop.type === 'relation') {
    const refs = relationTargets(value, papers ?? {})
    if (refs.length === 0) return null
    return (
      <span className="chips">
        {refs.map((r) => (
          <Link key={r.id} className="chip c-gray rel" to={`/ws/${ws ?? r.workspace_id}/p/${r.id}`} onClick={(e) => e.stopPropagation()}>
            <span aria-hidden>{paperIcon(r)}</span><span className="rt">{r.title || '…'}</span>
          </Link>
        ))}
      </span>
    )
  }
  if (prop.type === 'date' && typeof value === 'string') return <span className="vt">{formatDateValue(value, userTimeZone())}</span>
  return <span className="vt">{String(value)}</span>
}

/** Whether a property's value shows nothing (the cell shows "―"). */
export function showsNothing(prop: Property, value: Value | undefined, papers?: Record<string, PaperRef> | Map<string, PaperRef>): boolean {
  if (value === undefined) return true
  return prop.type === 'relation' && relationTargets(value, papers ?? {}).length === 0
}

/** A checkbox's mark: checked or not. */
export function CheckMark({ on }: { on: boolean }) {
  const { t } = useTranslation()
  return <span className={`cbx${on ? ' on' : ''}`} role="img" aria-label={on ? t('checked') : t('unchecked')}>{on ? '✓' : ''}</span>
}

/** What an automatic property shows for an item: the time in the user's zone, or the writer. */
export function AutoValueView({ prop, item }: { prop: Property; item: Paper }) {
  if (!isAuto(prop.type)) return null
  const v = autoValue(prop.type, item)
  if (typeof v === 'string') return <span className="vt auto">{formatInstant(v, userTimeZone())}</span>
  return <span className="vt auto"><ActorMention actor={v} /></span>
}

/**
 * A number, url or text value typed in place: Enter or a press outside
 * commits; a number or url that is not valid stays open, marked, with the
 * reason; Escape leaves it as it was.
 */
export function ValueInput({ prop, initial, className, onCommit, onCancel }: {
  prop: Property
  initial: string
  className: string
  onCommit: (v: Value | null) => void
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(initial)
  const [bad, setBad] = useState(false)
  const done = useRef(false)
  const read = (): { ok: boolean; v: Value | null } => {
    const s = draft.trim()
    if (s === '') return { ok: true, v: null }
    if (prop.type === 'number') {
      const n = parseNumberInput(s)
      return n === undefined ? { ok: false, v: null } : { ok: true, v: n }
    }
    if (prop.type === 'url') return validURL(s) ? { ok: true, v: s } : { ok: false, v: null }
    return { ok: true, v: draft }
  }
  const commit = () => {
    if (done.current) return
    const r = read()
    if (!r.ok) { setBad(true); return }
    done.current = true
    onCommit(r.v)
  }
  return (
    <span className="vin">
      <input {...NO_AUTOFILL} className={`${className}${bad ? ' bad' : ''}`} autoFocus value={draft} aria-label={prop.name} aria-invalid={bad || undefined}
        inputMode={prop.type === 'number' ? 'decimal' : prop.type === 'url' ? 'url' : undefined}
        onChange={(e) => { setDraft(e.target.value.replace(/\n/g, '')); setBad(false) }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (isEnter(e)) { e.preventDefault(); commit() }
          if (e.key === 'Escape') { e.preventDefault(); done.current = true; onCancel() }
        }} />
      {bad && <span className="cellerr" role="alert">{prop.type === 'number' ? t('enterNumber') : t('enterURL')}</span>}
    </span>
  )
}

/** The text a number, url or text value starts editing from. */
export function inputText(prop: Property, v: Value | undefined): string {
  if (v === undefined) return ''
  if (prop.type === 'number' && typeof v === 'number') return String(v)
  return typeof v === 'string' ? v : ''
}

/** Types edited in place, in a text field. */
export const typedInPlace = (t: PropertyType) => t === 'text' || t === 'number' || t === 'url'

/** What the element picker asks of the page that writes. */
export interface ElementActions {
  /** Creates an element and chooses it, in one batch. */
  create: (value: string) => void
  update: (el: Element, change: { value?: string; color?: string }) => void
  remove: (el: Element) => void
  move: (el: Element, after: string | undefined) => void
}

/** Chooses (or creates) elements of a select or multi_select property. */
export function ElementPicker({ prop, value, anchor, onChange, actions, onClose }: {
  prop: Property
  value: Value | undefined
  anchor: Anchor
  onChange: (v: Value | null) => void
  actions: ElementActions
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const [edit, setEdit] = useState<{ el: Element; anchor: HTMLElement } | null>(null)
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const multi = prop.type === 'multi_select'
  const chosen = chosenElements(prop, value)
  const elements = prop.elements ?? []
  const shown = elements.filter((e) => e.value.toLowerCase().includes(q.trim().toLowerCase()))
  const exact = elements.some((e) => e.value === q.trim())
  const canCreate = q.trim() !== '' && !exact
  const count = shown.length + (canCreate ? 1 : 0)

  const choose = (el: Element) => {
    if (multi) {
      const ids = chosen.map((e) => e.id)
      const next = ids.includes(el.id) ? ids.filter((id) => id !== el.id) : [...ids, el.id]
      onChange(next.length ? next : null)
      setQ('')
    } else {
      onChange(chosen[0]?.id === el.id ? null : el.id)
      onClose()
    }
  }
  const create = () => {
    if (!canCreate) return
    actions.create(q.trim())
    setQ('')
    if (!multi) onClose()
  }
  const unchoose = (el: Element) => {
    const next = chosen.filter((e) => e.id !== el.id).map((e) => e.id)
    onChange(multi ? (next.length ? next : null) : null)
  }

  return (
    <Popover anchor={anchor} onClose={() => { if (!edit) onClose() }} className="dbpop" label={t('chooseOrCreate')}>
      <div className="tagin">
        {chosen.map((e) => <Chip key={e.id} el={e} onRemove={() => unchoose(e)} />)}
        <input {...NO_AUTOFILL} autoFocus value={q} aria-label={t('chooseOrCreate')}
          onChange={(e) => { setQ(e.target.value); setHi(0) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, count - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
            else if (e.key === 'Backspace' && q === '') { const last = chosen[chosen.length - 1]; if (last) unchoose(last) }
            else if (isEnter(e)) {
              e.preventDefault()
              const el = shown[hi]
              if (el) choose(el)
              else create()
            }
          }} />
      </div>
      <div className="hd">{t('chooseOrCreate')}</div>
      <div role="listbox" aria-multiselectable={multi}>
        {shown.map((el, i) => (
          <div key={el.id} role="option" aria-selected={chosen.some((c) => c.id === el.id)}
            className={`opt${i === hi ? ' hi' : ''}${over === el.id && drag && drag !== el.id ? ' drop' : ''}`}
            draggable onDragStart={() => setDrag(el.id)} onDragEnd={() => { setDrag(null); setOver(null) }}
            onDragOver={(e) => { e.preventDefault(); setOver(el.id) }}
            onDrop={(e) => {
              e.preventDefault()
              const moved = elements.find((x) => x.id === drag)
              if (moved && moved.id !== el.id) {
                // Dropped on an element: the moved one goes just before it.
                const rest = elements.filter((x) => x.id !== moved.id)
                actions.move(moved, rest[rest.findIndex((x) => x.id === el.id) - 1]?.id)
              }
              setDrag(null)
              setOver(null)
            }}
            onMouseMove={() => setHi(i)} onClick={() => choose(el)}>
            <span className="grip" aria-hidden>⋮⋮</span>
            <Chip el={el} />
            <button type="button" className="dots" aria-label={t('more')} onClick={(e) => { e.stopPropagation(); setEdit({ el, anchor: e.currentTarget }) }}>⋯</button>
          </div>
        ))}
        {canCreate && (
          <button type="button" className={`opt${hi === shown.length ? ' hi' : ''}`} onMouseMove={() => setHi(shown.length)} onClick={create}>
            {t('createElement')} <Chip el={{ id: '', value: q.trim(), color: 'gray' }} /><span className="k">Enter</span>
          </button>
        )}
      </div>
      {edit && (
        <ElementEditor el={edit.el} anchor={edit.anchor} taken={elements.filter((e) => e.id !== edit.el.id).map((e) => e.value)}
          onChange={(change) => actions.update(edit.el, change)}
          onDelete={() => { actions.remove(edit.el); setEdit(null) }}
          onClose={() => setEdit(null)} />
      )}
    </Popover>
  )
}

/** Renames, recolours or deletes one element. */
function ElementEditor({ el, anchor, taken, onChange, onDelete, onClose }: {
  el: Element
  anchor: Anchor
  taken: string[]
  onChange: (change: { value?: string; color?: string }) => void
  onDelete: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState(el.value)
  const [color, setColor] = useState(el.color)
  const dup = taken.includes(value.trim())
  const commit = () => {
    const v = value.trim()
    if (v && v !== el.value && !dup) onChange({ value: v })
  }
  return (
    <Popover anchor={anchor} onClose={() => { commit(); onClose() }} className="dbpop" label={el.value}>
      <input {...NO_AUTOFILL} className="inp" autoFocus value={value} aria-label={t('colName')}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (isEnter(e)) { e.preventDefault(); commit() } }} />
      {dup && <p className="err">{t('duplicateElementValue')}</p>}
      <div className="hd">{t('color')}</div>
      {ELEMENT_COLORS.map((c) => (
        <button key={c} type="button" className={`opt${c === color ? ' on' : ''}`} onClick={() => { setColor(c); onChange({ color: c }) }}>
          <span className={`swatch chip c-${c}`} aria-hidden />{t(COLOR_LABEL[c])}{c === color && <span className="k">✓</span>}
        </button>
      ))}
      <div className="msep" />
      <button type="button" className="opt" style={{ color: 'var(--danger)' }} onClick={onDelete}>🗑 {t('deleteElement')}</button>
    </Popover>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`
const DAY = /^\d{4}-\d{2}-\d{2}$/
const HM = /^([01]\d|2[0-3]):[0-5]\d$/

/** What the date editor holds: the start and end as the user sees them (dates and times in their zone). */
interface DateDraft {
  start: string
  startTime: string
  end: string
  endTime: string
  hasEnd: boolean
  timed: boolean
}

function draftOf(value: string | undefined, tz: string): DateDraft {
  const v = parseDateValue(value)
  if (!v) return { start: '', startTime: '', end: '', endTime: '', hasEnd: false, timed: false }
  if (!v.timed) return { start: v.start, startTime: '', end: v.end ?? '', endTime: '', hasEnd: !!v.end, timed: false }
  const a = zoned(v.start, tz)
  const b = v.end ? zoned(v.end, tz) : undefined
  return { start: a.date, startTime: a.time, end: b?.date ?? '', endTime: b?.time ?? '', hasEnd: !!b, timed: true }
}

/** The stored value of a draft; 'bad-end' when the end comes before the start; undefined while it is incomplete. */
export function storedOf(d: DateDraft, tz: string): string | 'bad-end' | undefined {
  if (!DAY.test(d.start) || (d.timed && !HM.test(d.startTime))) return undefined
  const start = d.timed ? toInstant(d.start, d.startTime, tz) : d.start
  if (!d.hasEnd) return start
  if (!DAY.test(d.end) || (d.timed && !HM.test(d.endTime))) return undefined
  const end = d.timed ? toInstant(d.end, d.endTime, tz) : d.end
  if (end < start) return 'bad-end'
  return formatDateValueStored({ start, end, timed: d.timed })
}

/** A switch: a labelled on/off control. */
export function Switch({ on, label, hideLabel, onChange, disabled }: { on: boolean; label: string; hideLabel?: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={hideLabel ? label : undefined} className={`toggle${on ? ' on' : ''}`} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="track" aria-hidden><span className="knob" /></span>{!hideLabel && label}
    </button>
  )
}

/**
 * A date: fields for the start (and the end of a period), times when the
 * value has them, and a month to pick from. The switches change the form
 * of the value and save it at once.
 */
export function DateEditor({ value, anchor, onChange, onClose }: {
  value: string | undefined
  anchor: Anchor
  onChange: (v: string | null) => void
  onClose: () => void
}) {
  const { t, lang } = useTranslation()
  const tz = userTimeZone()
  const [d, setD] = useState<DateDraft>(() => draftOf(value, tz))
  const [focus, setFocus] = useState<'start' | 'end'>('start')
  const [badEnd, setBadEnd] = useState(false)
  const shownDay = DAY.test(d.start) ? new Date(`${d.start}T00:00:00`) : new Date()
  const [month, setMonth] = useState({ y: shownDay.getFullYear(), m: shownDay.getMonth() })
  const days = useMemo(() => {
    const first = new Date(month.y, month.m, 1).getDay()
    const n = new Date(month.y, month.m + 1, 0).getDate()
    return [...Array(first).fill(0), ...Array.from({ length: n }, (_, i) => i + 1)] as number[]
  }, [month])
  const weekdays = lang === 'ja' ? ['日', '月', '火', '水', '木', '金', '土'] : ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
  const title = lang === 'ja' ? `${month.y}年${month.m + 1}月` : new Date(month.y, month.m, 1).toLocaleDateString('en', { year: 'numeric', month: 'long' })
  const shift = (n: number) => setMonth(({ y, m }) => ({ y: m + n < 0 ? y - 1 : m + n > 11 ? y + 1 : y, m: (m + n + 12) % 12 }))

  /** Takes a new draft and saves it when it is a complete value. */
  const emit = (next: DateDraft) => {
    setD(next)
    const s = storedOf(next, tz)
    setBadEnd(s === 'bad-end')
    if (s === undefined || s === 'bad-end') return
    if (s !== value) onChange(s)
  }
  const today = () => {
    const n = new Date()
    return ymd(n.getFullYear(), n.getMonth(), n.getDate())
  }
  const pick = (day: string) => {
    if (focus === 'end' && d.hasEnd) {
      emit({ ...d, end: day })
      return
    }
    const next = { ...d, start: day, startTime: d.timed && !d.startTime ? '00:00' : d.startTime }
    if (!d.hasEnd && !d.timed) {
      onChange(day)
      onClose()
      return
    }
    emit(next)
    if (d.hasEnd) setFocus('end')
  }
  const inRange = (day: string) => (d.hasEnd && DAY.test(d.start) && DAY.test(d.end) ? d.start <= day && day <= d.end : day === d.start)
  const field = (which: 'start' | 'end') => {
    const date = which === 'start' ? d.start : d.end
    const time = which === 'start' ? d.startTime : d.endTime
    return (
      <div className="drow">
        <input {...NO_AUTOFILL} className={`inp${which === 'end' && badEnd ? ' bad' : ''}`} autoFocus={which === 'start'} value={date} placeholder="YYYY-MM-DD"
          aria-label={which === 'start' ? (d.hasEnd ? t('startDate') : t('propDate')) : t('endDate')} aria-invalid={(which === 'end' && badEnd) || undefined}
          onFocus={() => setFocus(which)}
          onChange={(e) => emit(which === 'start' ? { ...d, start: e.target.value.trim() } : { ...d, end: e.target.value.trim() })}
          onKeyDown={(e) => { if (isEnter(e)) { e.preventDefault(); if (date.trim() === '' && which === 'start') onChange(null); onClose() } }} />
        {d.timed && (
          <input {...NO_AUTOFILL} className={`inp tm${which === 'end' && badEnd ? ' bad' : ''}`} value={time} placeholder="HH:MM" inputMode="numeric"
            aria-label={`${which === 'start' ? (d.hasEnd ? t('startDate') : t('propDate')) : t('endDate')} · ${t('timeOfDay')}`}
            onFocus={() => setFocus(which)}
            onChange={(e) => emit(which === 'start' ? { ...d, startTime: e.target.value.trim() } : { ...d, endTime: e.target.value.trim() })}
            onKeyDown={(e) => { if (isEnter(e)) { e.preventDefault(); onClose() } }} />
        )}
      </div>
    )
  }
  return (
    <Popover anchor={anchor} onClose={onClose} className="dbpop" label={t('propDate')}>
      {field('start')}
      {d.hasEnd && field('end')}
      {badEnd && <p className="err">{t('endBeforeStart')}</p>}
      <div className="calhead">
        <button type="button" aria-label="‹" onClick={() => shift(-1)}>‹</button>
        <span>{title}</span>
        <button type="button" aria-label="›" onClick={() => shift(1)}>›</button>
      </div>
      <div className="cal">
        {weekdays.map((w) => <span key={w} className="h">{w}</span>)}
        {days.map((n, i) => (n === 0 ? <span key={`b${i}`} /> : (
          <button key={n} type="button" className={inRange(ymd(month.y, month.m, n)) ? 'on' : ''} onClick={() => pick(ymd(month.y, month.m, n))}>{n}</button>
        )))}
      </div>
      <div className="switches">
        <Switch on={d.hasEnd} label={t('endDate')} onChange={(on) => {
          const start = d.start || today()
          emit({ ...d, start, startTime: d.timed && !d.startTime ? '00:00' : d.startTime, hasEnd: on, end: on ? (d.end || start) : '', endTime: on ? (d.endTime || d.startTime || '00:00') : '' })
          if (on) setFocus('end')
        }} />
        <Switch on={d.timed} label={t('includeTime')} onChange={(on) => {
          const start = d.start || today()
          emit({ ...d, start, end: d.hasEnd ? (d.end || start) : d.end, timed: on, startTime: on ? (d.startTime || '00:00') : '', endTime: on && d.hasEnd ? (d.endTime || '00:00') : '' })
        }} />
        {d.timed && <p className="tzn">{t('timesIn', { zone: tz })}</p>}
      </div>
      <button type="button" className="opt" style={{ color: 'var(--fg-3)' }} onClick={() => { onChange(null); onClose() }}>{t('clearValue')}</button>
    </Popover>
  )
}

/** Papers of the workspace matching q (the workspace search, one entry per paper), asked 200 ms after the last change. */
function usePaperSearch(ws: string, q: string): { papers: PaperRef[]; state: 'idle' | 'loading' | 'ok' | 'error' } {
  const [res, setRes] = useState<{ papers: PaperRef[]; state: 'idle' | 'loading' | 'ok' | 'error' }>({ papers: [], state: 'idle' })
  const seq = useRef(0)
  useEffect(() => {
    const n = ++seq.current
    if (q.trim() === '') {
      setRes({ papers: [], state: 'idle' })
      return
    }
    setRes((r) => ({ papers: r.papers, state: 'loading' }))
    const timer = window.setTimeout(() => {
      api.search(ws, q.trim()).then((hits) => {
        if (n !== seq.current) return
        const seen = new Set<string>()
        const papers: PaperRef[] = []
        for (const h of hits) {
          if (!seen.has(h.paper.id)) { seen.add(h.paper.id); papers.push(h.paper) }
        }
        setRes({ papers, state: 'ok' })
      }, () => { if (n === seq.current) setRes({ papers: [], state: 'error' }) })
    }, 200)
    return () => window.clearTimeout(timer)
  }, [ws, q])
  return res
}

/** Chooses papers of the workspace: the chosen ones as chips, and a search to add more. */
export function PaperChooser({ ws, chosen, max, onChange }: {
  ws: string
  chosen: PaperRef[]
  max: number
  onChange: (next: PaperRef[]) => void
}) {
  const { t } = useTranslation()
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const { papers, state } = usePaperSearch(ws, q)
  const shown = papers.filter((p) => !chosen.some((c) => c.id === p.id))
  const pick = (p: PaperRef) => {
    if (chosen.length >= max) return
    onChange([...chosen, p])
    setQ('')
    setHi(0)
  }
  return (
    <>
      <div className="tagin">
        {chosen.map((c) => (
          <span key={c.id} className="chip c-gray rel">
            <span aria-hidden>{paperIcon(c)}</span><span className="rt">{c.title || t('untitled')}</span>
            <button type="button" className="x" aria-label={t('unchoose')} onClick={() => onChange(chosen.filter((x) => x.id !== c.id))}>✕</button>
          </span>
        ))}
        <input {...NO_AUTOFILL} autoFocus value={q} aria-label={t('searchPapers')} placeholder={chosen.length ? '' : t('searchPapers')}
          onChange={(e) => { setQ(e.target.value); setHi(0) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, Math.max(shown.length - 1, 0))) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
            else if (e.key === 'Backspace' && q === '' && chosen.length) onChange(chosen.slice(0, -1))
            else if (isEnter(e)) {
              e.preventDefault()
              const p = shown[hi]
              if (p) pick(p)
            }
          }} />
      </div>
      <div role="listbox" aria-label={t('searchPapers')}>
        {shown.map((p, i) => (
          <button key={p.id} type="button" role="option" aria-selected={i === hi} className={`opt${i === hi ? ' hi' : ''}`} onMouseMove={() => setHi(i)} onClick={() => pick(p)}>
            <span aria-hidden>{paperIcon(p)}</span><span className="vt">{p.title || t('untitled')}</span>
          </button>
        ))}
        {state === 'ok' && shown.length === 0 && <p className="note">{t('noMatchingPapers')}</p>}
      </div>
    </>
  )
}

/** The editor of a relation value: the papers it points to and a search to add more; each change is saved at once. */
export function RelationEditor({ ws, label, chosen, anchor, onChange, onClose }: {
  ws: string
  label: string
  chosen: PaperRef[]
  anchor: Anchor
  onChange: (next: PaperRef[]) => void
  onClose: () => void
}) {
  return (
    <Popover anchor={anchor} onClose={onClose} className="dbpop" label={label}>
      <PaperChooser ws={ws} chosen={chosen} max={50} onChange={onChange} />
    </Popover>
  )
}

/** A free name for a new property: the wanted one, or it with a number. */
export function freeName(want: string, names: string[]): string {
  if (!names.includes(want)) return want
  for (let i = 2; ; i++) if (!names.includes(`${want} ${i}`)) return `${want} ${i}`
}

/**
 * Adds a property (a name and one of nine types, as tiles that all show
 * without scrolling), or shows and hides the created and updated columns.
 */
export function AddPropertyPopover({ anchor, names, props, onAdd, onShowAuto, onHideAuto, onClose }: {
  anchor: Anchor
  names: string[]
  props: Property[]
  onAdd: (name: string, type: PropertyType) => void
  onShowAuto: (name: string, type: AutoPropertyType) => void
  onHideAuto: (prop: Property) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<'new' | 'auto'>('new')
  const [name, setName] = useState('')
  const [type, setType] = useState<PropertyType>('text')
  const dup = names.includes(name.trim())
  const ok = name.trim() !== '' && !dup
  const add = () => {
    if (!ok) return
    onAdd(name.trim(), type)
    onClose()
  }
  const step = (n: number) => {
    const i = ADDABLE_TYPES.indexOf(type)
    setType(ADDABLE_TYPES[Math.max(0, Math.min(ADDABLE_TYPES.length - 1, i + n))] ?? type)
  }
  return (
    <Popover anchor={anchor} onClose={onClose} className="dbpop addprop" label={t('addProperty')}>
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'new'} className={tab === 'new' ? 'on' : ''} onClick={() => setTab('new')}>{t('tabNewProperty')}</button>
        <button type="button" role="tab" aria-selected={tab === 'auto'} className={tab === 'auto' ? 'on' : ''} onClick={() => setTab('auto')}>{t('tabAutoColumns')}</button>
      </div>
      {tab === 'new' && (
        <>
          <input {...NO_AUTOFILL} className="inp" autoFocus value={name} placeholder={t('propertyName')} aria-label={t('propertyName')}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              const el = e.currentTarget
              const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length
              const atStart = el.selectionStart === 0 && el.selectionEnd === 0
              if (e.key === 'ArrowDown') { e.preventDefault(); step(1) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1) }
              else if (e.key === 'ArrowRight' && atEnd) { e.preventDefault(); step(3) }
              else if (e.key === 'ArrowLeft' && atStart) { e.preventDefault(); step(-3) }
              else if (isEnter(e)) { e.preventDefault(); add() }
            }} />
          {dup && <p className="err">{t('duplicatePropertyName')}</p>}
          <div className="typegrid" role="radiogroup" aria-label={t('propertyType')}>
            {ADDABLE_TYPES.map((ty) => (
              <button key={ty} type="button" role="radio" aria-checked={ty === type} className={ty === type ? 'on' : ''} onClick={() => setType(ty)}>
                <span className="ti" aria-hidden>{TYPE_ICON[ty]}</span>{t(TYPE_LABEL[ty])}
              </button>
            ))}
          </div>
          <div className="acts">
            <button type="button" className="btn ghost sm" onClick={onClose}>{t('cancel')}</button>
            <button type="button" className="btn primary sm" disabled={!ok} onClick={add}>{t('addAction')}</button>
          </div>
        </>
      )}
      {tab === 'auto' && (
        <>
          <div className="autolist">
            {AUTO_TYPES.map((ty) => {
              const shown = props.find((p) => p.type === ty)
              const label = t(TYPE_LABEL[ty])
              return (
                <div key={ty} className="autorow">
                  <span className="ti" aria-hidden>{TYPE_ICON[ty]}</span>
                  <span className="nm">{shown?.name ?? label}</span>
                  <Switch on={!!shown} label={shown?.name ?? label} hideLabel onChange={(on) => (on ? onShowAuto(freeName(label, names), ty) : shown && onHideAuto(shown))} />
                </div>
              )
            })}
          </div>
          <p className="note">{t('autoColumnsNote')}</p>
        </>
      )}
    </Popover>
  )
}

/** A column header's menu: rename in place, move, delete (or hide, for a column papers fills in). */
export function ColumnMenu({ prop, anchor, names, canLeft, canRight, onRename, onMove, onDelete, onHide, onClose }: {
  prop: Property
  anchor: Anchor
  names: string[]
  canLeft: boolean
  canRight: boolean
  onRename: (name: string) => void
  onMove: (dir: -1 | 1) => void
  onDelete: () => void
  onHide: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(prop.name)
  const dup = name.trim() !== prop.name && names.includes(name.trim())
  const commit = () => {
    const n = name.trim()
    if (n && n !== prop.name && !dup) onRename(n)
  }
  const auto = isAuto(prop.type)
  return (
    <Popover anchor={anchor} onClose={() => { commit(); onClose() }} className="dbpop" label={prop.name}>
      <input {...NO_AUTOFILL} className="inp" autoFocus value={name} aria-label={t('propertyName')}
        onChange={(e) => setName(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (isEnter(e)) { e.preventDefault(); commit(); onClose() } }} />
      {dup && <p className="err">{t('duplicatePropertyName')}</p>}
      <div className="hd">{auto ? t('autoColumnHeading', { type: t(TYPE_LABEL[prop.type]), note: t('filledAutomatically') }) : t(TYPE_LABEL[prop.type])}</div>
      <button type="button" className="opt" disabled={!canLeft} onClick={() => { onMove(-1); onClose() }}>← {t('moveLeft')}</button>
      <button type="button" className="opt" disabled={!canRight} onClick={() => { onMove(1); onClose() }}>→ {t('moveRight')}</button>
      <div className="msep" />
      {auto
        ? <button type="button" className="opt" onClick={() => { onClose(); onHide() }}>◌ {t('hideColumn')}</button>
        : <button type="button" className="opt" style={{ color: 'var(--danger)' }} onClick={() => { onClose(); onDelete() }}>🗑 {t('deleteProperty')}</button>}
    </Popover>
  )
}
