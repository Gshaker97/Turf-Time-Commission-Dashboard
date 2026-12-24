import { useState, useRef, useEffect } from 'react'
import { Search, ChevronDown, X, SlidersHorizontal } from 'lucide-react'
import DateRangeFilter from './DateRangeFilter'
import { RepPickList } from './RepMultiSelect'
import { DateField } from './ui'
import { DATE_FIELDS } from './DealTable'
import { useSettings } from '../contexts/SettingsContext'

// Private Bank tokens. Inputs and selects are 44px tall on phones, 36px on desktop.
const inputStyle = { background: 'var(--raise)', border: '1px solid var(--line)' }
const inputCls = 'h-11 md:h-9 rounded-lg text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none transition-colors px-3'

// Top bar for the Deals page.
//   Row 1: date-range preset pills (always visible, one click) + which date
//          they apply to + the SCOPE dropdown (whose deals you're looking at).
//   Row 2: the custom from → to range, search, and one "Filters" button
//          holding rep / status / office / payment.
//   Row 3: active-filter chips, so a filter set from a column header is
//          visible and undoable up here too — rendered only when one is set.
//
// THE FOUR FIELD SELECTS MOVED BEHIND ONE BUTTON because the bar had grown to
// four stacked rows and pushed the data off the screen: measured at 1280x800,
// the first deal row sat at y 631 of an 800px window — 79% chrome — with 2 of
// 12 rows visible. Three of those rows were the filters and a chip repeating
// what the pills already said. Folding the selects costs one click and takes
// the fold to roughly 330px.
//
// THE PRESET PILLS STAY WHERE THEY ARE. They were put on screen deliberately
// (per Keaton: quick-click like the Dashboard, no hidden sliders toggle), and
// hiding them is the change this file already reverted once. Only the four
// "All ___" selects fold — they occupy a full row to say nothing.
//
// `scopeOptions` is built by the page from the viewer's role — admins pick
// any team, managers get All / My team, reps get My deals / All — and the bar
// simply renders whatever it's handed.
export default function FilterBar({
  users = [],
  repFilters = [], setRepFilters,
  search, setSearch,
  statusFilter, setStatusFilter,
  officeFilter, setOfficeFilter,
  paymentFilter, setPaymentFilter,
  dateField, setDateField,
  dateFrom, dateTo,
  datePreset, setDateRange,
  scope, setScope, scopeOptions = [],
  recordCount,
}) {
  const { statusLabels, offices, paymentMethods } = useSettings()
  const reps = users.filter(u => ['rep','manager','director','vp'].includes(u.role))
  const repName = (id) => reps.find(r => r.id === id)?.name ?? '—'

  const clearAll = () => {
    setRepFilters([]); setStatusFilter(''); setOfficeFilter(''); setPaymentFilter('')
    setDateRange('', '', 'all')
  }
  // Just the four behind the button — the date range has its own controls and
  // its own Clear, so a "clear the filters" action must not wipe it as well.
  const clearFields = () => {
    setRepFilters([]); setStatusFilter(''); setOfficeFilter(''); setPaymentFilter('')
  }
  const fieldCount = repFilters.length + (statusFilter ? 1 : 0) + (officeFilter ? 1 : 0) + (paymentFilter ? 1 : 0)

  // Chips cover the filters that don't announce themselves. The date pills,
  // the from/to fields and the scope dropdown all show their own state, so
  // they're left out — a date chip was the third place on this bar saying the
  // same range, which is what made the old chip row pure repetition.
  const chips = []
  // One chip per selected rep, each removable on its own.
  for (const id of repFilters) chips.push({ key: `rep-${id}`, label: `Rep: ${repName(id)}`, clear: () => setRepFilters(repFilters.filter(r => r !== id)) })
  if (statusFilter)  chips.push({ key: 'status',  label: `Status: ${statusFilter}`,  clear: () => setStatusFilter('') })
  if (officeFilter)  chips.push({ key: 'office',  label: `Office: ${officeFilter}`,  clear: () => setOfficeFilter('') })
  if (paymentFilter) chips.push({ key: 'payment', label: `Payment: ${paymentFilter}`, clear: () => setPaymentFilter('') })

  return (
    <div className="rounded-2xl p-3 md:p-4 space-y-3 min-w-0" style={{ background: 'var(--card)', border: '1px solid var(--line)', boxShadow: 'var(--card-shadow)' }}>

      {/* Row 1 — date pills (Dashboard-style) + which date + scope */}
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-2">
        <DateRangeFilter
          from={dateFrom}
          to={dateTo}
          preset={datePreset}
          onChange={({ from, to, preset }) => setDateRange(from, to, preset)}
          count={recordCount}
          countLabel="deals"
          showCustom={false}
        />
        <div className="flex items-center gap-2 flex-wrap lg:flex-nowrap lg:self-start">
          <Select value={dateField} onChange={setDateField} minW="130px" title="Which date the range applies to">
            {DATE_FIELDS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
          </Select>
          {scopeOptions.length > 1 && (
            <Select value={scope} onChange={setScope} minW="140px" title="Whose deals to show">
              {scopeOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          )}
        </div>
      </div>

      {/* Row 2 — the custom range, search, and the rest behind one button */}
      <div className="flex flex-wrap gap-2 items-center">
        <div className="flex items-center gap-2 min-w-0">
          <DateField
            value={dateFrom || ''}
            onChange={e => setDateRange(e.target.value, dateTo, 'custom')}
            max={dateTo || undefined}
            style={inputStyle}
            aria-label="From date"
            placeholder="From"
            className="!w-[138px]"
          />
          <span className="text-bank-fa text-xs" aria-hidden="true">→</span>
          <DateField
            value={dateTo || ''}
            onChange={e => setDateRange(dateFrom, e.target.value, 'custom')}
            min={dateFrom || undefined}
            style={inputStyle}
            aria-label="To date"
            placeholder="To"
            className="!w-[138px]"
          />
          {(dateFrom || dateTo) && (
            <button onClick={() => setDateRange('', '', 'all')}
              className="text-[13px] min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 px-1 text-bank-mu hover:text-bank-tx underline">
              Clear
            </button>
          )}
        </div>

        <div className="relative flex-1 min-w-[200px]">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-bank-fa pointer-events-none" />
          <input
            value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search deal, address, ID…"
            style={inputStyle}
            className={`${inputCls} pl-8 pr-8 w-full`}
          />
          {search && (
            <button onClick={() => setSearch('')} title="Clear search"
              className="absolute right-1 top-1/2 -translate-y-1/2 p-2 md:p-1 rounded-full text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors">
              <X size={13} />
            </button>
          )}
        </div>

        <FieldFilters
          count={fieldCount}
          onClear={clearFields}
          reps={reps}
          repFilters={repFilters} setRepFilters={setRepFilters}
          statusFilter={statusFilter} setStatusFilter={setStatusFilter}
          officeFilter={officeFilter} setOfficeFilter={setOfficeFilter}
          paymentFilter={paymentFilter} setPaymentFilter={setPaymentFilter}
          statusLabels={statusLabels} offices={offices} paymentMethods={paymentMethods}
        />
      </div>

      {/* Row 3 — active-filter chips */}
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="hidden lg:inline text-[13px] uppercase tracking-wider text-bank-fa font-semibold">Filtered by</span>
          {chips.map(c => (
            <button key={c.key} onClick={c.clear}
              className="group inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 md:h-7 pl-2.5 pr-2 rounded-full text-[13px] text-bank-gold-tx transition-colors"
              style={{ background: 'rgba(191,164,108,0.10)', border: '1px solid rgba(191,164,108,0.35)' }}>
              {c.label}
              <X size={12} className="text-bank-fa group-hover:text-bank-gold-tx" />
            </button>
          ))}
          <button onClick={clearAll} className="text-[13px] min-h-[44px] md:min-h-0 px-1 text-bank-mu hover:text-bank-tx underline">Clear all</button>
        </div>
      )}
    </div>
  )
}

// The four field filters, behind one button that carries how many are on.
// The count is the thing the old chip row was really for at a glance; the
// chips below the bar still name them once any are set.
function FieldFilters({
  count, onClear, reps,
  repFilters, setRepFilters,
  statusFilter, setStatusFilter,
  officeFilter, setOfficeFilter,
  paymentFilter, setPaymentFilter,
  statusLabels, offices, paymentMethods,
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false) }
    const onKey  = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  return (
    <div className="relative" ref={wrap}>
      <button
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        title="Rep, status, office and payment"
        style={{ ...inputStyle, ...(count > 0 ? { borderColor: 'rgba(191,164,108,0.45)' } : null) }}
        className={`${inputCls} inline-flex items-center gap-2 ${count > 0 ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx'}`}
      >
        <SlidersHorizontal size={14} />
        Filters
        {count > 0 && (
          <span className="tabular-nums text-[12px] font-bold px-1.5 rounded-full"
            style={{ background: 'rgba(191,164,108,0.18)', color: 'var(--gold-tx)' }}>{count}</span>
        )}
        <ChevronDown size={13} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute right-0 z-30 mt-1 w-[260px] rounded-xl p-3 space-y-3"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', boxShadow: 'var(--card-shadow)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[13px] uppercase tracking-wider text-bank-fa font-semibold">Filters</span>
            {count > 0 && <button onClick={onClear} className="text-[13px] text-bank-mu hover:text-bank-tx underline">Clear</button>}
          </div>

          <div>
            <p className="text-[13px] text-bank-mu mb-1">Reps</p>
            <div className="max-h-[180px] overflow-y-auto rounded-lg" style={{ background: 'var(--bg)', border: '1px solid var(--line)' }}>
              <RepPickList users={reps} value={repFilters} onChange={setRepFilters} />
            </div>
          </div>

          <PanelSelect label="Status" value={statusFilter} onChange={setStatusFilter} all="All Statuses" options={statusLabels} />
          <PanelSelect label="Office" value={officeFilter} onChange={setOfficeFilter} all="All Offices" options={offices} />
          <PanelSelect label="Payment" value={paymentFilter} onChange={setPaymentFilter} all="All Payments" options={paymentMethods} />
        </div>
      )}
    </div>
  )
}

function PanelSelect({ label, value, onChange, all, options = [] }) {
  return (
    <div>
      <p className="text-[13px] text-bank-mu mb-1">{label}</p>
      <Select value={value} onChange={onChange} minW="100%">
        <option value="">{all}</option>
        {options.map(o => <option key={o} value={o}>{o}</option>)}
      </Select>
    </div>
  )
}

function Select({ value, onChange, minW, title, children }) {
  return (
    <div className="relative">
      {/* appearance-none hides the browser's own arrow — otherwise it draws
          underneath our chevron and shows as a faint second one. */}
      <select value={value} onChange={e => onChange(e.target.value)} title={title}
        style={{ ...inputStyle, minWidth: minW }} className={`${inputCls} pr-8 appearance-none w-full`}>
        {children}
      </select>
      <ChevronDown size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-bank-fa pointer-events-none" />
    </div>
  )
}
