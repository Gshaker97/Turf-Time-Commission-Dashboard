import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { CalendarRange, ChevronDown } from 'lucide-react'
import { PRESETS, presetLabel, matchPreset, rangeMatches } from '../utils/dateRanges'
import DateRangeFilter from './DateRangeFilter'
import { SURFACE, POPOVER } from './ui'

// One button that states the live range and folds the pills + custom From/To
// into a popover, per Keaton: "instead of them taking up real estate lets just
// hid them under a quick filter icon yeah?"
//
// It does NOT reimplement the pills — the popover renders the real
// DateRangeFilter, so preset matching, the Custom chip and the clear button
// are the same code the Dashboard has always used. This lives in components/
// rather than components/ui/ on purpose: a ui primitive importing a composed
// component would close the cycle ui/index → RangeButton → DateRangeFilter →
// ui/index.
//
// The panel is portalled to <body> and clamped into the viewport, the same way
// DateField's calendar is: positioning purely against the trigger puts the
// whole panel off-screen when the trigger sits below the fold.

const PANEL_W = 340
const EST_H = 190          // enough to decide whether to flip above

// Parsed from the string, never `new Date(iso)` — that reads as UTC midnight
// and renders as the day before west of Greenwich.
function shortDay(iso) {
  if (!iso || iso.length < 10) return ''
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return ''
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${names[m - 1]} ${d}`
}

export default function RangeButton({
  presets = PRESETS,
  value = {},
  onChange,
  label = 'Date range',
  className = '',
}) {
  const { preset, from, to } = value
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const btnRef = useRef(null)
  const panelRef = useRef(null)

  // Trust the caller's preset while its range still matches (This Week and
  // MTD coincide early in a month); otherwise derive it from the dates.
  const active = (preset && rangeMatches(preset, from, to)) ? preset : matchPreset(from, to)
  const text = active && active !== 'custom'
    ? presetLabel(active)
    : (from || to) ? `${shortDay(from) || '…'} – ${shortDay(to) || '…'}` : label

  useLayoutEffect(() => {
    if (!open) { setPos(null); return }
    const place = () => {
      const el = btnRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const below = vh - r.bottom
      const flip = below < EST_H && r.top > below
      setPos({
        left: Math.max(8, Math.min(r.left, vw - PANEL_W - 8)),
        top: flip ? undefined : r.bottom + 6,
        bottom: flip ? vh - r.top + 6 : undefined,
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btnRef.current?.focus() }
    }
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  // A PRESET closes the popover; editing a custom date does NOT, so the From
  // and To fields can both be set in one visit.
  const handle = (next) => {
    onChange?.(next)
    if (next.preset && next.preset !== 'custom') setOpen(false)
  }

  return (
    <>
      <button
        ref={btnRef}
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-label={`${label}: ${text}`}
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] md:min-h-0 md:h-9 rounded-xl text-[13px] font-semibold text-bank-tx hover:brightness-110 transition ${className}`}
        style={SURFACE.raise}
      >
        <CalendarRange size={14} className="text-bank-mu shrink-0" />
        <span className="whitespace-nowrap">{text}</span>
        <ChevronDown size={13} className="text-bank-fa shrink-0" />
      </button>
      {open && pos && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label={label}
          className="p-3"
          style={{ ...POPOVER, position: 'fixed', zIndex: 60, width: PANEL_W, maxWidth: 'calc(100vw - 16px)', ...pos }}
        >
          <DateRangeFilter presets={presets} from={from || ''} to={to || ''} preset={preset} onChange={handle} />
        </div>,
        document.body,
      )}
    </>
  )
}
