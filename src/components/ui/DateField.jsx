// ── DateField — the site's ONE date picker ──────────────────────────────────
// Replaces every native <input type="date">.
//
// Per Keaton: "the calendar selection tool is pretty old school and has poor
// function. When i click to a month for example, it then defaults to a date and
// i have to reopen it to select the date."
//
// That is Chrome's built-in picker: its month/year header is a <select>, and
// choosing from it COMMITS a date and CLOSES the popup — so picking a month is
// indistinguishable from picking a day, and you have to reopen to do the thing
// you actually meant. **NAVIGATING IS NOT CHOOSING. Only a day cell commits a
// value, and only a day cell closes the popover.** Every other control here —
// the arrows, the month grid, the year grid — moves the view and leaves it
// open. Do not wire any of them to onChange.
//
// It is a DROP-IN: it emits `{ target: { value } }` so the existing
// `onChange={e => set('sale_date', e.target.value)}` call sites are unchanged,
// and it takes value/defaultValue/min/max/disabled/className/style/aria-label/
// autoFocus/onBlur/onKeyDown like the input it replaced.
//
// DATES ARE PARSED FROM THE STRING, NEVER `new Date(iso)` — that parses as UTC
// midnight and renders as the day BEFORE west of Greenwich (see the timestamps
// note in CLAUDE.md). Every Date built here uses the local `(y, m, d)`
// constructor, which has no timezone in it.
import { useState, useEffect, useRef, useMemo, useCallback, useId } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { SURFACE, inputCls, inputStyle } from './index.jsx'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']
const MON = MONTHS.map(m => m.slice(0, 3))
const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

const pad = (n) => String(n).padStart(2, '0')
export const toISO = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`

// Parse a plain YYYY-MM-DD. Returns null for anything else, INCLUDING a
// well-formed but impossible date (2026-02-31) — `new Date(2026, 1, 31)` rolls
// forward to March 3 rather than failing, so the round-trip is the check.
export function parseISO(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? '').trim())
  if (!m) return null
  const y = +m[1], mo = +m[2] - 1, d = +m[3]
  const probe = new Date(y, mo, d)
  if (probe.getFullYear() !== y || probe.getMonth() !== mo || probe.getDate() !== d) return null
  return { y, m: mo, d }
}

const todayISO = () => { const t = new Date(); return toISO(t.getFullYear(), t.getMonth(), t.getDate()) }

// "Nov 30, 2026" — built from the parts, so no timezone can shift it.
export function formatISO(s, { year = true } = {}) {
  const p = parseISO(s)
  if (!p) return ''
  return `${MON[p.m]} ${p.d}${year ? `, ${p.y}` : ''}`
}

const addDays = (p, n) => { const d = new Date(p.y, p.m, p.d + n); return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() } }
const addMonths = (p, n) => {
  const first = new Date(p.y, p.m + n, 1)
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return { y: first.getFullYear(), m: first.getMonth(), d: Math.min(p.d, last) }
}
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0
const outOfRange = (iso, min, max) => (min && cmp(iso, min) < 0) || (max && cmp(iso, max) > 0)

export default function DateField({
  value, defaultValue, onChange, min, max, disabled = false,
  placeholder = 'Pick a date', className = '', style, autoFocus = false,
  onBlur, onKeyDown, clearable = true, id, bare = false, icon = true,
  'aria-label': ariaLabel, ...rest
}) {
  // Controlled when `value` is passed, uncontrolled otherwise — the same
  // contract as the input this replaces, since two call sites use defaultValue.
  const isControlled = value !== undefined
  const [inner, setInner] = useState(defaultValue ?? '')
  const current = isControlled ? (value ?? '') : inner

  const [open, setOpen] = useState(false)
  const [view, setView] = useState('day')          // day | month | year
  const [cursor, setCursor] = useState(() => parseISO(current) || parseISO(todayISO()))
  const [pos, setPos] = useState(null)
  const btnRef = useRef(null)
  const popRef = useRef(null)
  const gridRef = useRef(null)
  const labelId = useId()

  const selected = parseISO(current)
  const today = todayISO()

  // Re-centre on the selected month each time it opens, so reopening never
  // strands you in whatever month you last browsed to.
  useEffect(() => {
    if (!open) return
    setCursor(parseISO(current) || parseISO(today))
    setView('day')
  }, [open])   // only on open — re-centring mid-edit would yank the view

  // Focus the grid ONCE when the day view appears, so the keyboard lands
  // somewhere useful — but never on a later re-render, which would steal focus
  // back from the Today / Clear buttons the moment the cursor moved.
  useEffect(() => { if (open && view === 'day') gridRef.current?.focus({ preventScroll: true }) }, [open, view])

  const place = useCallback(() => {
    const el = btnRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const H = 350, W = 290
    const below = window.innerHeight - r.bottom
    // Flip above when there isn't room below — a picker on the last row of a
    // table must not open off-screen with its day grid unreachable.
    const want = below < H + 12 && r.top > H + 12 ? r.top - H - 6 : r.bottom + 6
    // ...then CLAMP into the viewport regardless. A trigger can sit below the
    // fold (a long Settings page, a tall modal) and clicking it does not scroll
    // the page, so placing purely relative to the trigger put the whole
    // calendar off-screen — measured at top 1719 in a 1050px viewport.
    const top = Math.min(Math.max(8, want), Math.max(8, window.innerHeight - H - 8))
    const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - W - 8))
    setPos({ top, left, width: W })
  }, [])

  useEffect(() => {
    if (!open) return
    place()
    const onScroll = () => place()
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => { window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onScroll) }
  }, [open, place])

  // Click outside / Escape close. Escape returns focus to the trigger so the
  // keyboard user is not dumped at the top of the document.
  useEffect(() => {
    if (!open) return
    const onDown = (e) => {
      if (popRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return
      setOpen(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btnRef.current?.focus() }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])

  const emit = (iso) => {
    if (!isControlled) setInner(iso)
    onChange?.({ target: { value: iso } })
  }

  // THE ONLY committing action.
  const pickDay = (p) => {
    const iso = toISO(p.y, p.m, p.d)
    if (outOfRange(iso, min, max)) return
    emit(iso)
    setOpen(false)
    btnRef.current?.focus()
  }

  const grid = useMemo(() => {
    const first = new Date(cursor.y, cursor.m, 1)
    const lead = first.getDay()
    const days = new Date(cursor.y, cursor.m + 1, 0).getDate()
    const cells = []
    for (let i = 0; i < lead; i++) {
      const d = new Date(cursor.y, cursor.m, -(lead - 1 - i))
      cells.push({ y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), out: true })
    }
    for (let d = 1; d <= days; d++) cells.push({ y: cursor.y, m: cursor.m, d, out: false })
    while (cells.length % 7) {
      const d = new Date(cursor.y, cursor.m + 1, cells.length - lead - days + 1)
      cells.push({ y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), out: true })
    }
    return cells
  }, [cursor.y, cursor.m])

  const yearStart = Math.floor(cursor.y / 12) * 12

  const onGridKey = (e) => {
    const k = e.key
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[k]
    if (step !== undefined) { e.preventDefault(); setCursor(c => addDays(c, step)); return }
    if (k === 'PageUp')   { e.preventDefault(); setCursor(c => addMonths(c, e.shiftKey ? -12 : -1)); return }
    if (k === 'PageDown') { e.preventDefault(); setCursor(c => addMonths(c, e.shiftKey ? 12 : 1)); return }
    if (k === 'Home')     { e.preventDefault(); setCursor(c => ({ ...c, d: 1 })); return }
    if (k === 'End')      { e.preventDefault(); setCursor(c => ({ ...c, d: new Date(c.y, c.m + 1, 0).getDate() })); return }
    if (k === 'Enter' || k === ' ') { e.preventDefault(); pickDay(cursor) }
  }

  const shown = formatISO(current)
  const navBtn = 'w-8 h-8 rounded-lg flex items-center justify-center text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors disabled:opacity-30 disabled:pointer-events-none'

  const panel = open && pos && createPortal(
    <div ref={popRef} role="dialog" aria-modal="false" aria-labelledby={labelId}
      className="fixed z-[70] rounded-2xl p-2.5 select-none"
      style={{ top: pos.top, left: pos.left, width: pos.width, ...SURFACE.card, boxShadow: '0 18px 44px rgba(0,0,0,0.5)' }}>

      {/* Header — every control here NAVIGATES. None of them picks a date. */}
      <div className="flex items-center gap-1 mb-1.5">
        <button type="button" className={navBtn} aria-label={view === 'year' ? 'Previous years' : view === 'month' ? 'Previous year' : 'Previous month'}
          onClick={() => setCursor(c => view === 'day' ? addMonths(c, -1) : { ...c, y: c.y - (view === 'year' ? 12 : 1) })}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" id={labelId}
          className="flex-1 h-8 rounded-lg text-[13px] font-bold text-bank-tx hover:bg-bank-raise transition-colors"
          aria-label="Choose month or year"
          onClick={() => setView(v => v === 'day' ? 'month' : v === 'month' ? 'year' : 'day')}>
          {view === 'day' ? `${MONTHS[cursor.m]} ${cursor.y}`
            : view === 'month' ? cursor.y
            : `${yearStart} – ${yearStart + 11}`}
        </button>
        <button type="button" className={navBtn} aria-label={view === 'year' ? 'Next years' : view === 'month' ? 'Next year' : 'Next month'}
          onClick={() => setCursor(c => view === 'day' ? addMonths(c, 1) : { ...c, y: c.y + (view === 'year' ? 12 : 1) })}>
          <ChevronRight size={16} />
        </button>
      </div>

      {view === 'day' && (
        <>
          <div className="grid grid-cols-7 mb-0.5">
            {DOW.map((d, i) => <div key={i} className="h-6 flex items-center justify-center text-[11px] font-bold uppercase text-bank-fa">{d}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-0.5 outline-none" role="grid" tabIndex={0} onKeyDown={onGridKey}
            ref={gridRef}>
            {grid.map((c, i) => {
              const iso = toISO(c.y, c.m, c.d)
              const isSel = selected && iso === current
              const isToday = iso === today
              const isCursor = c.y === cursor.y && c.m === cursor.m && c.d === cursor.d
              const off = outOfRange(iso, min, max)
              return (
                <button key={i} type="button" role="gridcell" disabled={off}
                  aria-selected={!!isSel} aria-label={formatISO(iso)}
                  onClick={() => pickDay(c)}
                  className={`h-9 rounded-lg text-[13px] tabular-nums transition-colors disabled:opacity-25 disabled:pointer-events-none ${
                    isSel ? 'font-bold' : c.out ? 'text-bank-fa' : 'text-bank-tx hover:bg-bank-raise'}`}
                  style={{
                    ...(isSel ? { background: 'var(--gold)', color: 'var(--gold-ink)' } : null),
                    ...(!isSel && isToday ? { boxShadow: 'inset 0 0 0 1px var(--gold-tx)', color: 'var(--gold-tx)' } : null),
                    ...(!isSel && isCursor ? { boxShadow: 'inset 0 0 0 1px var(--line)' } : null),
                  }}>
                  {c.d}
                </button>
              )
            })}
          </div>
        </>
      )}

      {view === 'month' && (
        <div className="grid grid-cols-3 gap-1">
          {MON.map((m, i) => (
            <button key={m} type="button"
              // NAVIGATES ONLY — back to the day grid for that month, still open.
              onClick={() => { setCursor(c => ({ ...c, m: i, d: Math.min(c.d, new Date(c.y, i + 1, 0).getDate()) })); setView('day') }}
              className={`h-11 rounded-lg text-[13px] font-semibold transition-colors ${
                i === cursor.m ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx hover:bg-bank-raise'}`}
              style={i === cursor.m ? SURFACE.raise : undefined}>
              {m}
            </button>
          ))}
        </div>
      )}

      {view === 'year' && (
        <div className="grid grid-cols-3 gap-1">
          {Array.from({ length: 12 }, (_, i) => yearStart + i).map(y => (
            <button key={y} type="button"
              onClick={() => { setCursor(c => ({ ...c, y, d: Math.min(c.d, new Date(y, c.m + 1, 0).getDate()) })); setView('month') }}
              className={`h-11 rounded-lg text-[13px] font-semibold tabular-nums transition-colors ${
                y === cursor.y ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx hover:bg-bank-raise'}`}
              style={y === cursor.y ? SURFACE.raise : undefined}>
              {y}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-1 mt-2 pt-2" style={{ borderTop: '1px solid var(--line)' }}>
        <button type="button" onClick={() => pickDay(parseISO(today))}
          disabled={outOfRange(today, min, max)}
          className="px-2.5 h-8 rounded-lg text-[12px] font-semibold text-bank-gold-tx hover:bg-bank-raise transition-colors disabled:opacity-30 disabled:pointer-events-none">
          Today
        </button>
        {clearable && (
          <button type="button" onClick={() => { emit(''); setOpen(false) }}
            disabled={!current}
            className="px-2.5 h-8 rounded-lg text-[12px] font-semibold text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors disabled:opacity-30 disabled:pointer-events-none">
            Clear
          </button>
        )}
        <span className="ml-auto text-[12px] text-bank-fa pr-1">{shown || 'No date'}</span>
      </div>
    </div>, document.body)

  return (
    <>
      <button
        {...rest}
        ref={btnRef}
        id={id}
        type="button"
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        onBlur={(e) => {
          // Don't fire the caller's onBlur when focus moved INTO the popover —
          // the inline editors use onBlur to cancel, and cancelling the moment
          // the calendar opens would make the field impossible to use.
          if (popRef.current?.contains(e.relatedTarget)) return
          onBlur?.(e)
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) { e.preventDefault(); setOpen(true) }
          onKeyDown?.(e)
        }}
        // `bare` is a VARIANT, not a className override: a caller that needs its
        // own box (the Deals table's 112px amber cell) gets no base classes at
        // all, rather than a pile of `!` utilities fighting Tailwind's own
        // stylesheet order — the trap that made the Payroll buttons overflow.
        className={bare ? `text-left flex items-center gap-1.5 ${className}` : `${inputCls} text-left flex items-center gap-2 ${className}`}
        style={bare ? style : { ...inputStyle, ...style }}>
        {icon && <Calendar size={13} className="flex-shrink-0 text-bank-fa" />}
        <span className={`flex-1 min-w-0 truncate ${shown ? '' : 'text-bank-fa'}`}>{shown || placeholder}</span>
      </button>
      {panel}
    </>
  )
}

// A small clear affordance some call sites render themselves.
export function DateClear({ onClear, label = 'date' }) {
  return (
    <button type="button" onClick={onClear} title={`Clear ${label}`} aria-label={`Clear ${label}`}
      className="text-bank-fa hover:text-bank-neg transition-colors">
      <X size={12} />
    </button>
  )
}
