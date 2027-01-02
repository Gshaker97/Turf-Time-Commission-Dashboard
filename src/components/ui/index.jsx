import { useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDashed, Loader2, Lock, XCircle } from 'lucide-react'
import { onClickUnlessSelecting } from '../../utils/selection'

// ============================================================
// Private Bank building blocks (redesign/private-bank).
// Presentation ONLY: these take text, numbers and children and draw them with
// the tokens in src/index.css. No data, no fetching, no commission logic.
// var()-backed colours can't take Tailwind opacity modifiers, so the few
// translucent surfaces are spelled out once here.
// ============================================================

export const SURFACE = {
  card:  { background: 'var(--card)',  border: '1px solid var(--line)', boxShadow: 'var(--card-shadow)' },
  raise: { background: 'var(--raise)', border: '1px solid var(--line)' },
  well:  { background: 'var(--bg)',    border: '1px solid var(--line)' },
}
export const GOLD_WASH   = { background: 'rgba(191,164,108,0.10)', border: '1px solid rgba(191,164,108,0.35)' }
export const WARN_BORDER = 'rgba(210,160,116,0.45)'

// Amount colour: negatives read as deductions, paid money as "in the bank",
// everything else plain ivory. Gold is reserved for the one key number.
export const amountColor = (n, isPaid) => n < 0 ? 'var(--neg)' : isPaid ? 'var(--pos)' : 'var(--tx)'
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

// ── Card ────────────────────────────────────────────────────────────────────
export function Card({ as: Tag = 'div', className = '', style, padded = true, children, ...rest }) {
  return (
    <Tag className={`rounded-2xl ${padded ? 'p-4 md:p-5' : 'overflow-hidden'} ${className}`}
      style={{ ...SURFACE.card, ...style }} {...rest}>
      {children}
    </Tag>
  )
}

// ── Section header (title + one line of context, optional right slot) ───────
export function SectionHeader({ title, sub, right, id, className = '', divider = false }) {
  return (
    <div className={`flex items-start justify-between gap-3 flex-wrap ${divider ? 'px-4 py-3 border-b border-bank-line' : 'mb-3'} ${className}`}>
      <div className="min-w-0">
        <h2 id={id} className="text-[15px] font-bold text-bank-tx">{title}</h2>
        {sub && <p className="text-[13px] text-bank-mu mt-0.5">{sub}</p>}
      </div>
      {right}
    </div>
  )
}

// Small uppercase label used above a group of tiles.
export function Eyebrow({ children, className = '' }) {
  return <p className={`text-[13px] uppercase tracking-wider text-bank-fa font-semibold ${className}`}>{children}</p>
}

// ── Status chips ────────────────────────────────────────────────────────────
// Money-state chips: label + icon + colour, so each state reads without colour.
const STATUS = {
  projected: { label: 'Projected', Icon: CircleDashed,  cls: 'text-bank-mu', style: { border: '1px dashed var(--mu)' } },
  finalized: { label: 'Finalized', Icon: Lock,          cls: 'text-bank-tx', style: { border: '1px solid var(--tx)' } },
  paid:      { label: 'Paid',      Icon: CheckCircle2,  cls: '',             style: { color: 'var(--pos)', border: '1px solid transparent' }, fill: true },
  onhold:    { label: 'On hold',   Icon: AlertTriangle, cls: '',             style: { color: 'var(--warn)', border: '1px solid var(--warn)' } },
  canceled:  { label: 'Canceled',  Icon: XCircle,       cls: '',             style: { color: 'var(--neg)', border: '1px solid var(--neg)' } },
}
export function StatusChip({ kind, label }) {
  const s = STATUS[kind] || STATUS.projected
  const Icon = s.Icon
  return (
    <span className={`inline-flex items-center gap-1.5 text-[13px] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap ${s.cls}`} style={s.style}>
      <Icon size={s.fill ? 15 : 13} aria-hidden="true" style={s.fill ? { fill: 'var(--pos)', color: 'var(--card)' } : undefined} />
      {label || s.label}
    </span>
  )
}

// A raw deal-status pill. Colour comes from Settings (statusColor), exactly as
// before; the text label is always present so colour is never the only cue.
export function DealStatusChip({ status, statusColor }) {
  const color = statusColor ? statusColor(status) : 'var(--mu)'
  return (
    <span className="text-[12px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap flex-shrink-0"
      style={{ color, border: `1px solid ${color}55` }}>{status}</span>
  )
}

// ── Expandable row ──────────────────────────────────────────────────────────
// A clearly labelled row that opens to show its detail, so nothing has to be
// an always-open table. `right` renders before the chevron (amount, chip…).
export function Expandable({ title, meta, right, children, defaultOpen = false, tone, className = '', minH = 'min-h-[44px]', bodyStyle }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={`border-b border-bank-line last:border-0 ${className}`}>
      <button onClick={onClickUnlessSelecting(() => setOpen(o => !o))} aria-expanded={open}
        className={`w-full flex items-center gap-3 px-4 py-3 ${minH} text-left hover:bg-bank-raise transition-colors`}>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold truncate" style={{ color: tone || 'var(--tx)' }}>{title}</div>
          {meta && <div className="text-[13px] text-bank-mu mt-0.5 truncate">{meta}</div>}
        </div>
        {right}
        <ChevronDown size={16} className={`text-bank-fa flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div style={bodyStyle}>{children}</div>}
    </div>
  )
}

// ── KPI figure ──────────────────────────────────────────────────────────────
// One labelled number (optionally a second one beside it), a trend slot and a
// caption. `color` is for the one key number per screen (var(--gold-tx)).
// A LABELLED FIGURE — label, value, optional sub-line. Decision 3 asked for a
// shared row component across the Dashboard and the leader's team page; this
// is the part of that request which was a real duplicate. `Fig` on /team and
// `SumChip` on the Dashboard were the same five lines at two type sizes, which
// is how one card's labels end up a different size from another's.
//
// NOT merged, deliberately: the Dashboard's `RowCells` and the team page's
// `Row`. They look like the same idea and are not — `RowCells` emits two
// `<td>` elements for a table row, while `Row` is a standalone clickable CARD
// with a rank, flag icons, an expand and a chevron. An abstraction that
// renders either would be worse than two clear components, and the thing
// Decision 3 was protecting against — two definitions of the same FIGURE — is
// already prevented by `closeRatio`/`closeRatioSide`, which both call.
//
// `sm` is the in-expand figure, `md` the summary chip. The classes are exactly
// what each site rendered before, so nothing moved.
export function Figure({ label, value, sub, size = 'md' }) {
  const sm = size === 'sm'
  return (
    <div className="min-w-0">
      <div className={`${sm ? 'text-[9px]' : 'text-[10px]'} font-bold uppercase tracking-wider text-bank-fa`}>{label}</div>
      <div className={`${sm ? 'text-[15px]' : 'text-[17px] md:text-[19px]'} font-bold text-bank-tx tabular-nums ${sm ? 'mt-0.5' : 'leading-tight mt-0.5'}`}>{value}</div>
      {sub && <div className="text-[11px] text-bank-fa tabular-nums mt-0.5">{sub}</div>}
    </div>
  )
}

export function KpiFigure({ label, value, color, sub, trend, value2, valueLabel, value2Label, className = '', size = 'md' }) {
  const big = size === 'lg' ? 'text-[26px] md:text-[30px]' : 'text-[22px] md:text-2xl'
  return (
    <div style={{ ...SURFACE.card, borderRadius: 14 }} className={`p-4 min-w-0 ${className}`}>
      <div className="text-[13px] uppercase tracking-wider text-bank-fa font-semibold mb-1.5 leading-tight">{label}</div>
      <div className={`${big} font-bold leading-none truncate tabular-nums`} style={{ color: color || 'var(--tx)' }}>{value}</div>
      {value2 != null && (
        // THE SECOND FIGURE RIDES IN THE CAPTION, NOT AS A SECOND HEADLINE.
        // Two big figures side by side made this the tallest card in the row,
        // and because the row stretches to its tallest, the short cards were
        // left more than half empty — measured at 171px tall with 100px of
        // nothing in Commissions and in Deals. One headline plus a caption
        // brings the row from 171px to about 78px with both numbers intact.
        // Which figure is the headline follows convention #1: "revenue" is
        // ALWAYS baseline_revenue, and job price is the secondary figure.
        //
        // It WRAPS rather than truncates. The old pair carried `truncate` on
        // each figure, which rendered "$40,500.00" as "$40,50…" on an iPad —
        // a truncated number reads as a real, smaller one, which is the worst
        // way this can fail. The headline now has the whole tile to itself.
        <div className="text-[13px] text-bank-fa mt-1.5 tabular-nums">
          {valueLabel}
          {valueLabel && ' · '}
          <span className="text-bank-mu">{value2}</span>
          {value2Label && ` ${value2Label}`}
        </div>
      )}
      {trend && <div className="mt-1.5">{trend}</div>}
      {sub && <div className="text-[13px] text-bank-mu mt-1">{sub}</div>}
    </div>
  )
}

// ── Buttons ─────────────────────────────────────────────────────────────────
// Primary = the one gold action on a screen. Secondary = everything else.
export function PrimaryButton({ className = '', children, ...rest }) {
  return (
    <button className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl text-[13px] font-bold transition-colors hover:brightness-105 disabled:opacity-40 disabled:cursor-not-allowed ${className}`}
      style={{ background: 'var(--gold)', color: 'var(--gold-ink)' }} {...rest}>
      {children}
    </button>
  )
}
// `compact` is a REAL VARIANT, never a className override. Tailwind resolves a
// conflict like px-3 vs px-2 by STYLESHEET order, not by the order of the class
// attribute, so a caller passing `px-2 text-[12px]` silently LOST to the base
// `px-3 text-[13px]` — measured: computed padding 12px and font 13px, with both
// classes present. That is what made the Payroll row's Approve button 79px when
// its column was sized for ~57px, so the pair overflowed its box and painted
// over the status text. Same trap as `uppercase` on a header button.
// It keeps the 44px touch target on phones and only tightens from `md` up.
export function SecondaryButton({ className = '', active = false, compact = false, children, style, ...rest }) {
  const size = compact
    ? 'gap-1 px-2 py-2 min-h-[44px] md:min-h-0 md:py-1 text-[12px]'
    : 'gap-1.5 px-3 py-2 min-h-[44px] md:min-h-0 md:py-1.5 text-[13px]'
  return (
    <button className={`inline-flex items-center justify-center ${size} rounded-lg font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
      active ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx'} ${className}`}
      style={{ ...(active ? GOLD_WASH : SURFACE.raise), ...style }} {...rest}>
      {children}
    </button>
  )
}
// A pill in a segmented group (tabs, presets). Active = gold text on a raised pill.
export function Pill({ active, className = '', children, ...rest }) {
  return (
    <button aria-pressed={active}
      className={`px-3 py-2 min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:py-1.5 rounded-lg text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed border ${
        active ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx hover:bg-bank-raise border-transparent'} ${className}`}
      style={active ? SURFACE.raise : undefined} {...rest}>
      {children}
    </button>
  )
}
export function PillGroup({ className = '', children, ...rest }) {
  return (
    <div className={`inline-flex flex-wrap gap-1 p-1 rounded-xl max-w-full ${className}`} style={SURFACE.well} {...rest}>{children}</div>
  )
}

// ── Loading / empty / error ─────────────────────────────────────────────────
export function LoadingBlock({ text = 'Loading…', className = '' }) {
  return (
    <div style={{ ...SURFACE.card, borderRadius: 14 }} className={`p-6 flex items-center justify-center gap-3 text-bank-mu text-[13px] ${className}`} role="status" aria-live="polite">
      <Loader2 size={16} className="animate-spin text-bank-fa" aria-hidden="true" /> {text}
    </div>
  )
}
export function EmptyBlock({ children, className = '' }) {
  return <div className={`px-4 py-8 text-bank-mu text-[13px] text-center ${className}`}>{children}</div>
}
export function ErrorBlock({ title = "Something went wrong", message, className = '' }) {
  return (
    <div style={{ ...SURFACE.card, borderRadius: 14, borderColor: 'var(--neg)' }} className={`p-5 flex items-start gap-3 ${className}`} role="alert">
      <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--neg)' }} aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-bank-tx">{title}</p>
        {message && <p className="text-[13px] text-bank-mu mt-0.5 break-words">{message}</p>}
      </div>
    </div>
  )
}

// ── Form controls ───────────────────────────────────────────────────────────
// Shared input / select / textarea look. 44px tall on phones, 36px on desktop.
export const inputCls = 'w-full px-3 py-2 min-h-[44px] md:min-h-0 md:h-9 rounded-lg text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none transition-colors disabled:opacity-40'
export const inputStyle = SURFACE.raise
export function Input({ className = '', style, ...rest }) {
  return <input {...rest} style={{ ...inputStyle, ...style }} className={`${inputCls} ${className}`} />
}
export function Select({ className = '', style, children, ...rest }) {
  return <select {...rest} style={{ ...inputStyle, ...style }} className={`${inputCls} ${className}`}>{children}</select>
}
export function TextArea({ className = '', style, ...rest }) {
  return <textarea {...rest} style={{ ...inputStyle, ...style }} className={`w-full px-3 py-2 rounded-lg text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none resize-y ${className}`} />
}
// Label above a form control.
export function FieldLabel({ children, className = '', htmlFor }) {
  return <label htmlFor={htmlFor} className={`block text-[13px] font-semibold text-bank-fa uppercase tracking-wide mb-1.5 ${className}`}>{children}</label>
}
// Small round icon button (row actions, close buttons). 44px on phones.
export function IconButton({ className = '', tone, children, style, ...rest }) {
  return (
    <button type="button"
      className={`inline-flex items-center justify-center rounded-lg min-w-[44px] min-h-[44px] md:min-w-0 md:min-h-0 md:p-1.5 text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors disabled:opacity-40 ${className}`}
      style={{ color: tone, ...style }} {...rest}>
      {children}
    </button>
  )
}
// Popover panel surface (header menus, pickers, tags).
export const POPOVER = { ...SURFACE.card, borderRadius: 12 }

// The site's one date picker. It lives in its own file (it is ~300 lines) and
// re-exports here so every call site can keep `import { ... } from './ui'`.
// The import cycle is safe: DateField only dereferences SURFACE/inputCls at
// RENDER time, never while its module body evaluates.
export { default as DateField, parseISO, formatISO, toISO } from './DateField.jsx'
