// How values of number, url and date properties are read from input and
// shown. Times are stored as UTC instants ("YYYY-MM-DDTHH:MMZ") and shown in
// the user's time zone (docs/model.md, Databases).

/** A date value: its start and end ("YYYY-MM-DD", or an instant with a time), and whether it has a time. */
export interface DateValue {
  start: string
  end?: string
  timed: boolean
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/

/** Reads a stored date value; undefined when it has none of the four forms. */
export function parseDateValue(s: string | undefined): DateValue | undefined {
  if (!s) return undefined
  const [start, end, more] = s.split('/')
  if (more !== undefined || !start) return undefined
  const timed = INSTANT.test(start)
  if (!timed && !DATE.test(start)) return undefined
  if (end === undefined) return { start, timed }
  if (timed ? !INSTANT.test(end) : !DATE.test(end)) return undefined
  return { start, end, timed }
}

/** The stored form of a date value. */
export function formatDateValueStored(v: DateValue): string {
  return v.end && v.end !== v.start ? `${v.start}/${v.end}` : v.start
}

const parts = (iso: string, tz: string) => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}

/** The date and time ("YYYY-MM-DD", "HH:MM") an instant has in a time zone. */
export function zoned(iso: string, tz: string): { date: string; time: string } {
  return parts(iso, tz)
}

/** The UTC instant ("YYYY-MM-DDTHH:MMZ") of a date and time in a time zone. */
export function toInstant(date: string, time: string, tz: string): string {
  const wall = Date.parse(`${date}T${time}:00Z`)
  // The zone's offset at the instant, found from the wall time; two rounds
  // settle it across a change of offset.
  let at = wall
  for (let i = 0; i < 2; i++) {
    const z = parts(new Date(at).toISOString(), tz)
    const shown = Date.parse(`${z.date}T${z.time}:00Z`)
    at -= shown - wall
  }
  return `${new Date(at).toISOString().slice(0, 16)}Z`
}

/** How a date value reads: "2026-12-10", "2026-12-15 17:00", "2026-12-10 → 2026-12-12", or "2026-12-10 09:30 → 11:00". */
export function formatDateValue(s: string, tz: string): string {
  const v = parseDateValue(s)
  if (!v) return s
  if (!v.timed) return v.end ? `${v.start} → ${v.end}` : v.start
  const a = zoned(v.start, tz)
  const head = `${a.date} ${a.time}`
  if (!v.end) return head
  const b = zoned(v.end, tz)
  return b.date === a.date ? `${head} → ${b.time}` : `${head} → ${b.date} ${b.time}`
}

/** How an instant (created_at, updated_at) reads: "2026/11/29 10:05" in the time zone. */
export function formatInstant(iso: string, tz: string): string {
  if (Number.isNaN(Date.parse(iso))) return iso
  const z = parts(iso, tz)
  return `${z.date.replaceAll('-', '/')} ${z.time}`
}

/** A number typed by a person: digit-group commas are dropped; undefined when it is not a finite number. */
export function parseNumberInput(s: string): number | undefined {
  const t = s.trim().replaceAll(',', '')
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

/** How a number reads: with digit-group separators. */
export function formatNumber(n: number, lang: string): string {
  return new Intl.NumberFormat(lang, { maximumFractionDigits: 20 }).format(n)
}

/** Whether a text is a URL a url value may hold: http or https, with a host, one line, at most 2000 bytes. */
export function validURL(s: string): boolean {
  if (s === '' || /[\r\n]/.test(s) || new TextEncoder().encode(s).length > 2000) return false
  try {
    const u = new URL(s)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.host !== ''
  } catch {
    return false
  }
}

/** How a URL reads in a cell: without the scheme. */
export function shortURL(s: string): string {
  return s.replace(/^https?:\/\//i, '')
}
