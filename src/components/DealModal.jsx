import { useState, useEffect, useMemo } from 'react'
import { X, AlertTriangle, History, ChevronDown } from 'lucide-react'
import { format } from 'date-fns'
import { fetchDealHistory } from '../lib/db'
import { confirmDialog } from '../lib/dialog'
import { calcDealCommissions, cents, fmt, fmtPct, officeOverrideRate, managerDefaultRate } from '../utils/commission'
import { payDateFromInstall } from '../utils/dateRanges'
import { dealManagerId } from '../utils/team'
import { useSettings } from '../contexts/SettingsContext'
import { SURFACE, POPOVER, GOLD_WASH, FieldLabel, Input, Select, PrimaryButton, SecondaryButton, IconButton, DateField } from './ui'

const Field = ({ label, children }) => (
  <div>
    <FieldLabel>{label}</FieldLabel>
    {children}
  </div>
)

// Shared Private Bank form controls (44px tall on phones).
const inputStyle = SURFACE.well
const Inp = (props) => <Input {...props} style={inputStyle} />
const Sel = ({ children, ...props }) => <Select {...props} style={inputStyle}>{children}</Select>
const PANEL = { ...SURFACE.well, borderRadius: 14 }
const eyebrow = 'text-[13px] font-bold text-bank-fa uppercase tracking-wide'
const smallInput = 'px-2 py-2 min-h-[44px] md:min-h-0 rounded-lg text-[13px] text-bank-tx focus:outline-none disabled:opacity-40'
const SLIDER = 'flex-1 accent-[#bfa46c] min-h-[44px] md:min-h-0'


// Type-to-search person picker — replaces the setter/closer dropdowns, which
// got unusable as the roster grew. Shows the selected name; typing filters;
// click or Enter picks the top match. A hidden required input keeps native
// form validation working.
// Exported so My Card's admin "view as" uses THE SAME searchable picker
// rather than a fourth implementation — the roster outgrew dropdowns.
export function PersonPicker({ value, users = [], onChange, placeholder = 'Search rep…', required = false }) {
  const [open, setOpen]   = useState(false)
  const [query, setQuery] = useState('')
  const selected = users.find(u => u.id === value) || null
  const sorted = useMemo(() => [...users].sort((a, b) => (a.name || '').localeCompare(b.name || '')), [users])
  const q = query.trim().toLowerCase()
  const matches = q ? sorted.filter(u => (u.name || '').toLowerCase().includes(q)) : sorted
  const pick = (id) => { onChange(id); setOpen(false); setQuery('') }
  return (
    <div className="relative">
      <Input
        type="text"
        style={inputStyle}
        placeholder={placeholder}
        value={open ? query : (selected?.name || '')}
        onFocus={() => { setOpen(true); setQuery('') }}
        onChange={e => { setQuery(e.target.value); setOpen(true) }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); if (matches.length) pick(matches[0].id) }
          if (e.key === 'Escape') { setOpen(false); setQuery('') }
        }}
        onBlur={() => setTimeout(() => { setOpen(false); setQuery('') }, 150)}
      />
      {/* native required validation without blocking typing */}
      {required && <input tabIndex={-1} aria-hidden className="absolute inset-0 opacity-0 pointer-events-none" required value={value || ''} onChange={() => {}} />}
      {open && (
        <div className="absolute left-0 right-0 z-50 mt-1 overflow-y-auto"
          style={{ ...POPOVER, maxHeight: 240 }}>
          {matches.length === 0 ? (
            <p className="px-3 py-2 text-[13px] text-bank-mu">No one matches “{query}”.</p>
          ) : matches.map(u => (
            <button key={u.id} type="button"
              onMouseDown={e => { e.preventDefault(); pick(u.id) }}
              className="w-full text-left px-3 py-2 min-h-[44px] md:min-h-0 text-[13px] hover:bg-bank-raise transition-colors flex items-center justify-between gap-2">
              <span className={u.id === value ? 'text-bank-gold-tx font-semibold' : 'text-bank-tx'}>{u.name}</span>
              <span className="text-[12px] text-bank-fa uppercase">{u.role}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const BLANK = {
  deal_name: '', office: '', project_id: '', payment_method: '',
  sale_date: '', install_date: '', pay_date: '',
  setter_id: '', closer_id: '', setter_split_pct: '50',
  baseline_revenue: '', job_price: '',
  status: 'Deal Review',
  manager_id: '', manager_override_pct: '',
  director_id: '', director_override_pct: '',
  vp_id: '', vp_override_pct: '',
  deduction_amount: '', deduction_note: '',
  financed_amount: '', dealer_fee_pct: '',
  deduction_paid_by: 'closer', deduction_split_pct: '50',
  bonus_mode: 'amount', bonus_recipient: 'setter', bonus_split_pct: '50',
  bonus_company: '', bonus_manager: '', bonus_director: '', bonus_vp: '',
}
// Override % defaults come from the admin-configured rate schedule
// (Admin → Settings → Override Rates), picked by the DEAL'S SALE DATE so a
// rate change going forward never re-prices older deals. Falls back to the
// legacy rules (manager 3%; director/VP 5%, Tucson 3.75%) with no schedule.
const asPctStr = (fraction) => String(+((fraction || 0) * 100).toFixed(4))
const dirVpDefault = (office, saleDate) => asPctStr(officeOverrideRate({ office, sale_date: saleDate || null }))
const overrideDefaults = (office, saleDate) => ({
  manager_override_pct: asPctStr(managerDefaultRate(saleDate || null)),
  director_override_pct: dirVpDefault(office, saleDate),
  vp_override_pct: dirVpDefault(office, saleDate),
})

// ── Edit history (written by the 019 DB trigger) ────────────────
const H_LABELS = {
  deal_name: 'Name', status: 'Status', office: 'Office', payment_method: 'Payment',
  project_id: 'Project ID', sale_date: 'Sale date', install_date: 'Install date',
  pay_date: 'Pay date', setter_id: 'Setter', closer_id: 'Closer',
  manager_id: 'Manager', director_id: 'Director', vp_id: 'VP',
  baseline_revenue: 'Baseline', job_price: 'Job price', setter_split_pct: 'Setter split',
  manager_override_pct: 'Manager %', director_override_pct: 'Director %', vp_override_pct: 'VP %',
  setter_amount: 'Setter $', closer_amount: 'Closer $', manager_amount: 'Manager $',
  director_amount: 'Director $', vp_amount: 'VP $',
  deduction_amount: 'Deduction', deduction_note: 'Deduction note',
  deduction_paid_by: 'Deduction paid by', deduction_split_pct: 'Deduction split',
  bonus_recipient: 'Bonus to', bonus_split_pct: 'Bonus split',
  financed_amount: 'Financed', dealer_fee_pct: 'Dealer fee %',
  commission_verified: 'Gold check', notes: 'Notes',
}
const H_MONEY  = new Set(['baseline_revenue','job_price','setter_amount','closer_amount','manager_amount','director_amount','vp_amount','deduction_amount','financed_amount'])
const H_PCT    = new Set(['setter_split_pct','manager_override_pct','director_override_pct','vp_override_pct','dealer_fee_pct','deduction_split_pct','bonus_split_pct'])
const H_PEOPLE = new Set(['setter_id','closer_id','manager_id','director_id','vp_id'])

function DealHistory({ dealId, users }) {
  const [open, setOpen]       = useState(false)
  const [rows, setRows]       = useState(null)   // null = not loaded yet
  useEffect(() => {
    if (!open || rows !== null) return
    fetchDealHistory(dealId).then(({ data }) => setRows(data || []))
  }, [open, rows, dealId])

  const who = (id) => users.find(u => u.id === id)?.name ?? (id ? '—' : 'Sync / system')
  const val = (k, v) => {
    if (v === null || v === undefined || v === '') return '—'
    if (H_PEOPLE.has(k)) return users.find(u => u.id === v)?.name ?? '—'
    if (H_MONEY.has(k))  return fmt(v)
    if (H_PCT.has(k))    { const p = (Number(v) || 0) * 100; return (Number.isInteger(p) ? p : p.toFixed(2)) + '%' }
    if (k === 'commission_verified') return v ? 'verified' : 'not verified'
    const s = String(v)
    return s.length > 40 ? s.slice(0, 40) + '…' : s
  }

  return (
    <div className="rounded-xl overflow-hidden" style={PANEL}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="w-full flex items-center justify-between px-3 py-2.5 min-h-[44px] hover:bg-bank-raise transition-colors">
        <span className={`flex items-center gap-2 ${eyebrow}`}>
          <History size={13} /> Edit history
        </span>
        <ChevronDown size={14} className={`text-bank-fa transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="px-3 pb-3 max-h-56 overflow-y-auto">
          {rows === null ? (
            <p className="text-[13px] text-bank-mu py-2">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="text-[13px] text-bank-mu py-2">No history yet. (Changes are recorded once migration 019 is run.)</p>
          ) : rows.map(r => (
            <div key={r.id} className="py-2 border-t border-bank-line first:border-0">
              <p className="text-[13px] text-bank-mu">
                {format(new Date(r.changed_at), 'MMM d, yyyy · h:mm a')}
                <span className="text-bank-tx font-semibold"> · {who(r.changed_by)}</span>
              </p>
              {r.changes?._event === 'created' ? (
                <p className="text-[13px] text-bank-mu mt-0.5">Deal created</p>
              ) : (
                <div className="mt-0.5 space-y-0.5">
                  {Object.entries(r.changes || {}).map(([k, c]) => (
                    <p key={k} className="text-[13px] text-bank-mu">
                      <span className="text-bank-fa">{H_LABELS[k] || k}:</span>{' '}
                      <span className="text-bank-fa line-through">{val(k, c?.from)}</span>
                      <span className="text-bank-fa"> → </span>
                      <span className="text-bank-tx">{val(k, c?.to)}</span>
                    </p>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function DealModal({ deal, users = [], existingDeals = [], onSave, onClose }) {
  const { statusLabels, offices, paymentMethods, overrideExclusionItems } = useSettings()
  const [form, setForm] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  // Override exclusions: [{ item, amount }] — subcontracted items with no override.
  const [exRows, setExRows] = useState([])

  // Warn about a likely duplicate when creating a new deal whose name already
  // exists (case-insensitive). Editing an existing deal never flags.
  const duplicate = useMemo(() => {
    if (deal || !form.deal_name?.trim()) return null
    const n = form.deal_name.trim().toLowerCase()
    return existingDeals.find(d => (d.deal_name || '').trim().toLowerCase() === n) || null
  }, [deal, form.deal_name, existingDeals])

  useEffect(() => {
    setExRows(Array.isArray(deal?.override_exclusions)
      ? deal.override_exclusions.map(x => ({ item: x?.item || '', amount: x?.amount != null ? String(x.amount) : '' }))
      : [])
    if (deal) {
      setForm({
        ...BLANK, ...deal,
        setter_split_pct:      deal.setter_split_pct      != null ? (deal.setter_split_pct      * 100).toString() : '50',
        manager_override_pct:  deal.manager_override_pct  != null ? (deal.manager_override_pct  * 100).toString() : '',
        director_override_pct: deal.director_override_pct != null ? (deal.director_override_pct * 100).toString() : '',
        vp_override_pct:       deal.vp_override_pct       != null ? (deal.vp_override_pct       * 100).toString() : '',
        manager_id:  deal.manager_id  ?? '',
        director_id: deal.director_id ?? '',
        vp_id:       deal.vp_id       ?? '',
        payment_method:  deal.payment_method  ?? '',
        pay_date:        deal.pay_date         ?? '',
        deduction_amount: deal.deduction_amount != null ? String(deal.deduction_amount) : '',
        deduction_note:   deal.deduction_note   ?? '',
        financed_amount:  deal.financed_amount  != null ? String(deal.financed_amount) : '',
        dealer_fee_pct:   deal.dealer_fee_pct   != null ? (deal.dealer_fee_pct * 100).toString() : '',
        deduction_paid_by: deal.deduction_paid_by ?? 'closer',
        deduction_split_pct: deal.deduction_split_pct != null ? (deal.deduction_split_pct * 100).toString() : '50',
        // Bonuses are stored as resolved $. Show them back in % of baseline when
        // we can (most are entered as %); fall back to $ if baseline is unknown.
        ...(() => {
          const base = deal.baseline_revenue ? Number(deal.baseline_revenue) : 0
          const usePct = base > 0
          const show = (amt) => amt == null ? '' : String(usePct ? +(Number(amt) / base * 100).toFixed(4) : Number(amt))
          return {
            bonus_mode:      usePct ? 'pct' : 'amount',
            bonus_recipient: deal.bonus_recipient ?? 'setter',
            bonus_split_pct: deal.bonus_split_pct != null ? (deal.bonus_split_pct * 100).toString() : '50',
            bonus_company:   show(deal.bonus_company),
            bonus_manager:   show(deal.bonus_manager),
            bonus_director:  show(deal.bonus_director),
            bonus_vp:        show(deal.bonus_vp),
          }
        })(),
      })
    } else {
      setForm(BLANK)
    }
  }, [deal])

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  // Picking a setter/closer auto-fills a MISSING manager. The rule itself is
  // `dealManagerId` in utils/team.js — shared so this and the sync can never
  // disagree about who earns the override. Never overwrites a manager already
  // on the deal.
  const pickPerson = (field, id) => {
    setForm(f => {
      const next = { ...f, [field]: id }
      if (!next.manager_id) {
        const mgrId = dealManagerId(
          (uid) => users.find(u => u.id === uid) || null,
          { setterId: next.setter_id, closerId: next.closer_id },
        )
        if (mgrId) {
          next.manager_id = mgrId
          if (!next.manager_override_pct) next.manager_override_pct = asPctStr(managerDefaultRate(next.sale_date || null))
        }
      }
      return next
    })
  }

  // Switching the bonus entry unit (% ↔ $) converts the typed values so the
  // dollar effect stays the same.
  function setBonusMode(newMode) {
    setForm(f => {
      if (newMode === f.bonus_mode) return f
      const base = parseFloat(f.baseline_revenue) || 0
      const conv = (raw) => {
        const v = parseFloat(raw)
        if (!(v > 0) || base <= 0) return raw
        return newMode === 'pct' ? String(+(v / base * 100).toFixed(4)) : String(+(base * v / 100).toFixed(2))
      }
      return {
        ...f, bonus_mode: newMode,
        bonus_company: conv(f.bonus_company), bonus_manager: conv(f.bonus_manager),
        bonus_director: conv(f.bonus_director), bonus_vp: conv(f.bonus_vp),
      }
    })
  }

  // Setting/changing the install date auto-populates the pay date (Friday of
  // the following week). Clearing the install date leaves pay date untouched,
  // and the pay date stays manually editable.
  function setInstallDate(v) {
    // Setting an install date auto-fills the pay date; clearing it clears both.
    setForm(f => ({ ...f, install_date: v, pay_date: v ? payDateFromInstall(v) : '' }))
  }

  function handleOverrideId(idKey, pctKey, value) {
    // Picking a person fills the default % if blank; clearing to "None" zeroes
    // the % out (a rep with no manager shouldn't carry a stranded 3%).
    setForm(f => ({ ...f, [idKey]: value, [pctKey]: value ? (f[pctKey] || overrideDefaults(f.office, f.sale_date)[pctKey]) : '' }))
  }

  // Changing the office re-applies the office-driven default to any director/VP
  // override already assigned (manager stays put at its default).
  function handleOfficeChange(office) {
    setForm(f => ({
      ...f,
      office,
      director_override_pct: f.director_id ? dirVpDefault(office, f.sale_date) : f.director_override_pct,
      vp_override_pct:       f.vp_id       ? dirVpDefault(office, f.sale_date) : f.vp_override_pct,
    }))
  }

  // Parse a % field, defaulting to 50 ONLY when blank/invalid — NOT when 0
  // (so a 0% setter / 100% closer split is allowed; plain `|| 50` swallowed 0).
  const pctOr50 = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 50 }
  const splitPct = Math.min(100, Math.max(0, pctOr50(form.setter_split_pct)))
  // Let the split be set by typing a $ amount (back-calculated from the rep pool).
  const repPoolForm = Math.max((parseFloat(form.job_price) || 0) - (parseFloat(form.baseline_revenue) || 0), 0)
  const setterDollars = repPoolForm * splitPct / 100
  const closerDollars = repPoolForm * (100 - splitPct) / 100
  // While a $ box is focused, keep the RAW typed text — the displayed value is
  // otherwise recomputed from the split on every keystroke, which mangles
  // multi-digit entry ("1" → "1.00" → the next digit lands after the decimal).
  // On blur it snaps back to the computed amount.
  const [moneyEdit, setMoneyEdit] = useState(null)   // { which, text }
  function setSplitFromDollars(which, raw) {
    setMoneyEdit({ which, text: raw })
    if (repPoolForm <= 0) return
    const v = Math.max(0, parseFloat(String(raw).replace(/[$,]/g, '')) || 0)
    let sp = which === 'setter' ? (v / repPoolForm) * 100 : (1 - v / repPoolForm) * 100
    // Keep enough precision (4 decimals) that a typed $ amount round-trips to the
    // cent — rounding to 2 dropped custom splits off by a few dollars.
    set('setter_split_pct', Math.min(100, Math.max(0, sp)).toFixed(4))
  }
  const moneyValue = (which, computed) =>
    moneyEdit?.which === which ? moneyEdit.text : (repPoolForm > 0 ? computed.toFixed(2) : '')
  // Resolve a typed bonus contribution to dollars (% is of baseline).
  const baseForBonus = parseFloat(form.baseline_revenue) || 0
  // Override exclusions — subcontracted items (Electrical/Gas/Pergolas…) whose
  // price earns no override. Overrides compute off baseline − these amounts.
  const exclusionsTotal = exRows.reduce((s2, r2) => s2 + (parseFloat(r2.amount) || 0), 0)
  const overrideBaseForm = Math.max(baseForBonus - exclusionsTotal, 0)
  const resolveBonus = (raw) => {
    const v = parseFloat(raw) || 0
    if (v <= 0) return 0
    return form.bonus_mode === 'pct' ? baseForBonus * v / 100 : v
  }
  const bonus$ = {
    company:  resolveBonus(form.bonus_company),
    manager:  resolveBonus(form.bonus_manager),
    director: resolveBonus(form.bonus_director),
    vp:       resolveBonus(form.bonus_vp),
  }
  const preview  = calcDealCommissions({
    job_price:             parseFloat(form.job_price)        || 0,
    baseline_revenue:      parseFloat(form.baseline_revenue) || 0,
    setter_id:             form.setter_id,
    closer_id:             form.closer_id,
    setter_split_pct:      splitPct / 100,
    // Override amounts only count when their person is assigned, so the preview
    // must carry the ids too (not just the %s).
    manager_id:            form.manager_id  || null,
    director_id:           form.director_id || null,
    vp_id:                 form.vp_id       || null,
    manager_override_pct:  parseFloat(form.manager_override_pct)  / 100 || 0,
    director_override_pct: parseFloat(form.director_override_pct) / 100 || 0,
    vp_override_pct:       parseFloat(form.vp_override_pct)       / 100 || 0,
    override_exclusions:   exRows.map(r => ({ item: r.item, amount: parseFloat(r.amount) || 0 })),
    bonus_recipient:       form.bonus_recipient,
    bonus_company:         bonus$.company,
    bonus_manager:         bonus$.manager,
    bonus_director:        bonus$.director,
    bonus_vp:              bonus$.vp,
  })
  const bonusDollars = preview.bonus || 0

  // Financing dealer fee = financed amount × fee%. Counts as a deduction.
  const financed = parseFloat(form.financed_amount) || 0
  // Rounded the same way the engine rounds, or this live preview reads a cent
  // apart from the deal once it is saved — which is the drift this editor would
  // otherwise re-introduce one screen over.
  const dealerFee = cents(financed * (parseFloat(form.dealer_fee_pct) || 0) / 100)
  const totalDeduction = cents((parseFloat(form.deduction_amount) || 0) + dealerFee)
  const isSplitDeal = !!(form.setter_id && form.closer_id && form.setter_id !== form.closer_id)
  const setterName = users.find(u => u.id === form.setter_id)?.name || 'Setter'
  const closerName = users.find(u => u.id === form.closer_id)?.name || 'Closer'
  const dedSplit = Math.min(100, Math.max(0, pctOr50(form.deduction_split_pct)))  // setter's %
  // Mirror the engine: 'closer' and 'split' both need a DISTINCT closer — on a
  // solo deal the whole bonus falls back to the setter, so show that name.
  const bonusIsSplit = form.bonus_recipient === 'split' && isSplitDeal
  const bonusSplit = Math.min(100, Math.max(0, pctOr50(form.bonus_split_pct)))  // setter's %
  const recipName = (form.bonus_recipient === 'closer' && isSplitDeal) ? closerName : setterName
  // Per-role override $ (gross) for showing the live "5% → 4%" net as bonuses pull from it.
  const overrideGross = {
    manager:  form.manager_id  ? cents(overrideBaseForm * ((parseFloat(form.manager_override_pct)  || 0) / 100)) : 0,
    director: form.director_id ? cents(overrideBaseForm * ((parseFloat(form.director_override_pct) || 0) / 100)) : 0,
    vp:       form.vp_id       ? cents(overrideBaseForm * ((parseFloat(form.vp_override_pct)        || 0) / 100)) : 0,
  }
  // The contributor rows rendered in the Rep Bonus section.
  const bonusRows = [
    { key: 'bonus_company',  label: 'Company',  role: 'company',  id: true,            gross: null },
    { key: 'bonus_manager',  label: 'Manager',  role: 'manager',  id: !!form.manager_id,  gross: overrideGross.manager },
    { key: 'bonus_director', label: 'Director', role: 'director', id: !!form.director_id, gross: overrideGross.director },
    { key: 'bonus_vp',       label: 'VP',       role: 'vp',       id: !!form.vp_id,       gross: overrideGross.vp },
  ]

  // Loose equality for the changed-fields diff: '' / null / undefined are the
  // same "empty", numeric strings equal their numbers, objects compare by JSON.
  const sameVal = (a, b) => {
    const na = a === undefined || a === '' ? null : a
    const nb = b === undefined || b === '' ? null : b
    if (na === null || nb === null) return na === nb
    if (typeof na === 'object' || typeof nb === 'object') return JSON.stringify(na) === JSON.stringify(nb)
    const numish = (v) => typeof v === 'number' || /^-?\d*\.?\d+$/.test(String(v).trim())
    if (numish(na) && numish(nb)) return parseFloat(na) === parseFloat(nb)
    return String(na) === String(nb)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (duplicate && !await confirmDialog({
      tone: 'warn',
      title: `A deal named "${duplicate.deal_name}" already exists`,
      message: duplicate.sale_date ? `Sold ${duplicate.sale_date}.` : undefined,
      bullets: ['If this is a second job for the same customer, that is fine — ArcSite keys jobs by Project ID, not name.'],
      confirmLabel: 'Create it anyway',
    })) return
    setSaving(true)
    // bonus_mode is a UI-only toggle (not a column) — don't send it to the DB.
    const { bonus_mode: _bonusMode, ...formCols } = form
    await saveDeal({
      ...formCols,
      baseline_revenue:      parseFloat(form.baseline_revenue) || 0,
      job_price:             parseFloat(form.job_price) || 0,
      setter_split_pct:      form.setter_id !== form.closer_id ? Math.min(1, Math.max(0, pctOr50(form.setter_split_pct) / 100)) : null,
      manager_override_pct:  form.manager_id  && form.manager_override_pct  ? parseFloat(form.manager_override_pct)  / 100 : null,
      director_override_pct: form.director_id && form.director_override_pct ? parseFloat(form.director_override_pct) / 100 : null,
      vp_override_pct:       form.vp_id       && form.vp_override_pct       ? parseFloat(form.vp_override_pct)       / 100 : null,
      manager_id:  form.manager_id  || null,
      director_id: form.director_id || null,
      vp_id:       form.vp_id       || null,
      payment_method:   form.payment_method || null,
      pay_date:         form.pay_date || null,
      deduction_amount: form.deduction_amount !== '' ? Math.max(0, parseFloat(form.deduction_amount) || 0) : null,
      deduction_note:   form.deduction_note?.trim() || null,
      financed_amount:  form.financed_amount !== '' ? Math.max(0, parseFloat(form.financed_amount) || 0) : null,
      dealer_fee_pct:   form.dealer_fee_pct ? parseFloat(form.dealer_fee_pct) / 100 : null,
      deduction_paid_by: form.deduction_paid_by || 'closer',
      deduction_split_pct: Math.min(1, Math.max(0, pctOr50(form.deduction_split_pct) / 100)),
      // Subcontracted items that earn no override (null when none).
      override_exclusions: (() => {
        const clean = exRows
          .map(r => ({ item: String(r.item || '').trim(), amount: Math.max(0, parseFloat(r.amount) || 0) }))
          .filter(r => r.item && r.amount > 0)
        return clean.length ? clean : null
      })(),
      // Multi-source bonus, stored as resolved $ per source.
      bonus_company:   bonus$.company  > 0 ? bonus$.company  : null,
      bonus_manager:   bonus$.manager  > 0 ? bonus$.manager  : null,
      bonus_director:  bonus$.director > 0 ? bonus$.director : null,
      bonus_vp:        bonus$.vp       > 0 ? bonus$.vp       : null,
      bonus_recipient: bonusDollars > 0 ? form.bonus_recipient : null,
      // Setter's share, stored as a fraction — only meaningful for a split.
      bonus_split_pct: bonusDollars > 0 && form.bonus_recipient === 'split'
        ? Math.min(1, Math.max(0, pctOr50(form.bonus_split_pct) / 100)) : null,
    })
    setSaving(false)
  }

  // Saving an EDIT sends only the fields that actually changed. The modal used
  // to write every field back, so a save could stomp anything the sync (or an
  // inline edit) updated while the modal sat open — install dates and setters
  // silently reverted to the values the modal opened with.
  async function saveDeal(payload) {
    if (!deal) {
      // New deal — full payload, plus null stored amounts for completeness.
      await onSave({ ...payload, setter_amount: null, closer_amount: null, manager_amount: null, director_amount: null, vp_amount: null })
      return
    }
    const changed = {}
    for (const k of Object.keys(payload)) {
      if (!sameVal(payload[k], deal[k])) changed[k] = payload[k]
    }
    if (Object.keys(changed).length === 0) { onClose(); return }   // nothing to save
    // Money inputs changed → clear stored sheet amounts so the engine
    // recomputes from the new numbers (an unrelated edit — e.g. a date —
    // leaves stored amounts alone).
    const MONEY_KEYS = ['baseline_revenue', 'job_price', 'setter_id', 'closer_id', 'setter_split_pct',
      'manager_id', 'director_id', 'vp_id', 'manager_override_pct', 'director_override_pct', 'vp_override_pct',
      'deduction_amount', 'financed_amount', 'dealer_fee_pct', 'deduction_paid_by', 'deduction_split_pct',
      'override_exclusions', 'bonus_company', 'bonus_manager', 'bonus_director', 'bonus_vp', 'bonus_recipient', 'bonus_split_pct']
    if (MONEY_KEYS.some(k => k in changed)) {
      Object.assign(changed, { setter_amount: null, closer_amount: null, manager_amount: null, director_amount: null, vp_amount: null })
    }
    await onSave(changed)
  }

  // Override dropdowns list people by CURRENT role — but a deal keeps paying
  // whoever is stamped on it, so someone demoted since (e.g. a manager moved to
  // rep) must still appear as the assigned option on their old deals, or the
  // field would show blank and a re-save could silently knock them off the pay.
  const withAssigned = (list, id) => {
    if (!id || list.some(u => u.id === id)) return list
    const cur = users.find(u => u.id === id)
    return cur ? [...list, cur] : list
  }
  const managers  = withAssigned(users.filter(u => u.role === 'manager'),  form.manager_id)
  const directors = withAssigned(users.filter(u => u.role === 'director'), form.director_id)
  const vps       = withAssigned(users.filter(u => u.role === 'vp'),       form.vp_id)
  const showPreview = form.job_price && form.baseline_revenue

  const overrideRows = [
    { label: 'Manager',  idKey: 'manager_id',  pctKey: 'manager_override_pct',  list: managers,  role: 'manager' },
    { label: 'Director', idKey: 'director_id', pctKey: 'director_override_pct', list: directors, role: 'director' },
    { label: 'VP',       idKey: 'vp_id',       pctKey: 'vp_override_pct',       list: vps,       role: 'vp' },
  ]

  return (
    // Mobile: bottom sheet | Desktop: centered modal
    // z-[60] so the sheet covers the mobile bottom nav (z-50) and its sticky Save bar sits on the real bottom edge.
    <div className="fixed inset-0 z-[60] flex flex-col justify-end md:justify-center md:items-center md:p-4">
      <div className="absolute inset-0" style={{ background: 'rgba(0,0,0,0.62)', backdropFilter: 'blur(3px)' }} onClick={onClose} />

      <div
        className="relative w-full md:max-w-2xl h-[100dvh] md:h-auto md:max-h-[95dvh] rounded-none md:rounded-2xl overflow-y-auto flex flex-col"
        style={{ ...SURFACE.card, boxShadow: 'var(--card-shadow), 0 24px 60px rgba(0,0,0,0.55)', color: 'var(--tx)' }}
        role="dialog" aria-modal="true" aria-label={deal ? 'Edit Deal' : 'New Deal'}
      >

        {/* Header */}
        <div className="flex items-center justify-between px-4 md:px-6 py-3 md:py-4 sticky top-0 z-10"
          style={{ background: 'var(--card)', borderBottom: '1px solid var(--line)' }}>
          <h2 className="text-[15px] font-bold text-bank-tx">{deal ? 'Edit Deal' : 'New Deal'}</h2>
          <IconButton onClick={onClose} aria-label="Close"><X size={16} /></IconButton>
        </div>

        <form onSubmit={handleSubmit} className="p-4 md:p-6 space-y-4 md:space-y-5 flex-1 flex flex-col">

          {/* Row 1 — single col on mobile, 2-col on sm+ */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:gap-4">
            <Field label="Deal Name *">
              <Inp required value={form.deal_name} onChange={e => set('deal_name', e.target.value)} placeholder="Smith Residence" />
              {duplicate && (
                <p className="text-[13px] mt-1 flex items-center gap-1" style={{ color: 'var(--warn)' }}>
                  <AlertTriangle size={12} className="flex-shrink-0" /> A deal named “{duplicate.deal_name}” already exists{duplicate.sale_date ? ` (${duplicate.sale_date})` : ''}.
                </p>
              )}
            </Field>
            <Field label="Status">
              <Sel value={form.status} onChange={e => set('status', e.target.value)}>
                {statusLabels.map(s => <option key={s}>{s}</option>)}
              </Sel>
            </Field>
            <Field label="Sale Date *">
              <DateField value={form.sale_date} onChange={e => set('sale_date', e.target.value)} style={inputStyle} />
            </Field>
            <Field label="Install Date">
              <DateField value={form.install_date} onChange={e => setInstallDate(e.target.value)} style={inputStyle} />
            </Field>
            <Field label="Pay Date">
              <DateField value={form.pay_date} onChange={e => set('pay_date', e.target.value)} style={inputStyle} />
            </Field>
            <Field label="Office">
              <Sel value={form.office} onChange={e => handleOfficeChange(e.target.value)}>
                <option value="">Select office…</option>
                {offices.map(o => <option key={o}>{o}</option>)}
              </Sel>
            </Field>
            <Field label="Payment Method">
              <Sel value={form.payment_method} onChange={e => set('payment_method', e.target.value)}>
                <option value="">Select method…</option>
                {paymentMethods.map(m => <option key={m}>{m}</option>)}
              </Sel>
            </Field>
            <Field label="Project ID">
              <Inp value={form.project_id} onChange={e => set('project_id', e.target.value)} placeholder="SPX-1234" />
            </Field>
          </div>

          {/* Setter / Closer */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:gap-4">
            <Field label="Setter *">
              <PersonPicker required users={users} value={form.setter_id}
                placeholder="Type to search setter…" onChange={id => pickPerson('setter_id', id)} />
            </Field>
            <Field label="Closer *">
              <PersonPicker required users={users} value={form.closer_id}
                placeholder="Type to search closer…" onChange={id => pickPerson('closer_id', id)} />
            </Field>
          </div>

          {/* Split % */}
          {form.setter_id && form.closer_id && form.setter_id !== form.closer_id && (
            <div className="px-4 py-3 space-y-2" style={{ ...SURFACE.raise, borderRadius: 14 }}>
              <p className={eyebrow}>Commission Split</p>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                <span className="text-[13px] text-bank-mu sm:w-20 sm:text-right shrink-0">
                  Setter {splitPct.toFixed(0)}%
                </span>
                <input type="range" min="0" max="100" step="1" value={splitPct} aria-label="Setter split percent"
                  onChange={e => set('setter_split_pct', e.target.value)} className={SLIDER} />
                <span className="text-[13px] text-bank-mu sm:w-20 shrink-0">
                  Closer {(100-splitPct).toFixed(0)}%
                </span>
                <input type="number" min="0" max="100" step="any" value={form.setter_split_pct} aria-label="Setter split percent"
                  onChange={e => set('setter_split_pct', e.target.value)} placeholder="50"
                  className={`${smallInput} text-center w-16 shrink-0`} style={inputStyle} />
              </div>
              {/* Or type the dollar amount — the slider/% follow */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                <span className="text-[13px] text-bank-mu sm:w-20 sm:text-right shrink-0">Setter $</span>
                <input type="number" step="any" min="0" value={moneyValue('setter', setterDollars)} aria-label="Setter dollars"
                  onChange={e => setSplitFromDollars('setter', e.target.value)}
                  onFocus={e => e.target.select()} onBlur={() => setMoneyEdit(null)}
                  placeholder="—" disabled={repPoolForm <= 0}
                  className={`${smallInput} flex-1`} style={inputStyle} />
                <span className="text-[13px] text-bank-mu sm:w-20 sm:text-right shrink-0">Closer $</span>
                <input type="number" step="any" min="0" value={moneyValue('closer', closerDollars)} aria-label="Closer dollars"
                  onChange={e => setSplitFromDollars('closer', e.target.value)}
                  onFocus={e => e.target.select()} onBlur={() => setMoneyEdit(null)}
                  placeholder="—" disabled={repPoolForm <= 0}
                  className={`${smallInput} flex-1`} style={inputStyle} />
              </div>
              <p className="text-[13px] text-bank-mu">
                Type either $ amount — the other rep gets the rest of the {fmt(repPoolForm)} rep pool and the split % updates.
              </p>
            </div>
          )}

          {/* Revenue */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:gap-4">
            <Field label="Baseline Revenue ($) *">
              <Inp required type="number" min="0" step="0.01" value={form.baseline_revenue}
                onChange={e => set('baseline_revenue', e.target.value)} placeholder="5000" />
            </Field>
            <Field label="Job Price ($) *">
              <Inp required type="number" min="0" step="0.01" value={form.job_price}
                onChange={e => set('job_price', e.target.value)} placeholder="9000" />
            </Field>
          </div>

          {/* Commission preview */}
          {showPreview && (
            <div className="p-3 md:p-4" style={{ ...SURFACE.raise, borderRadius: 14 }}>
              <p className={`${eyebrow} mb-3`}>Commission Preview</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 md:gap-3 text-center">
                {[
                  ['Gross Comm', fmt(preview.repCommission)],
                  [`Setter (${form.setter_id===form.closer_id?'100':splitPct.toFixed(0)}%)`, fmt(preview.setterAmt)],
                  [`Closer (${form.setter_id===form.closer_id?'0':(100-splitPct).toFixed(0)}%)`, fmt(preview.closerAmt)],
                  ['Rep Comm %', fmtPct(preview.commPct)],
                ].map(([lbl, val]) => (
                  <div key={lbl}>
                    <p className="text-[13px] text-bank-fa mb-0.5 leading-tight">{lbl}</p>
                    <p className="text-[15px] md:text-[16px] font-bold text-bank-tx tabular-nums">{val}</p>
                  </div>
                ))}
              </div>
              {(preview.managerAmt > 0 || preview.directorAmt > 0 || preview.vpAmt > 0) && (
                <div className="mt-3 pt-3 border-t border-bank-line">
                  <div className="flex items-center justify-between mb-2">
                    <p className={eyebrow}>Overrides</p>
                    <span className="text-[13px] font-bold text-bank-tx tabular-nums">Gross {fmt(preview.overrides)}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {[['Mgr', preview.managerAmt], ['Dir', preview.directorAmt], ['VP', preview.vpAmt]].map(([lbl, val]) => (
                      <div key={lbl}>
                        <p className="text-[13px] text-bank-fa mb-0.5">{lbl} Override</p>
                        <p className="text-[13px] font-semibold text-bank-mu tabular-nums">{fmt(val)}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Deduction */}
          <div className="px-4 py-3 space-y-3" style={{ ...SURFACE.raise, borderRadius: 14 }}>
            <div className="flex items-center justify-between">
              <p className={eyebrow}>Deduction</p>
              {totalDeduction > 0 && (
                <span className="text-[13px] font-bold tabular-nums" style={{ color: 'var(--neg)' }}>−{fmt(totalDeduction)}</span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3">
              <Field label="Amount ($)">
                <Inp type="number" min="0" step="0.01" value={form.deduction_amount}
                  onChange={e => set('deduction_amount', e.target.value)} placeholder="0.00" />
              </Field>
              <Field label="Description">
                <Inp value={form.deduction_note} onChange={e => set('deduction_note', e.target.value)}
                  placeholder="What is this deduction for?" />
              </Field>
            </div>

            {/* Dealer fee — a % of the financed amount */}
            <div className="pt-3 border-t border-bank-line">
              <p className={`${eyebrow} mb-2`}>Dealer Fee</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="Financed amount ($)">
                  <Inp type="number" min="0" step="0.01" value={form.financed_amount}
                    onChange={e => set('financed_amount', e.target.value)} placeholder="0.00" />
                </Field>
                <Field label="Dealer fee %">
                  <Inp type="number" min="0" max="100" step="any" value={form.dealer_fee_pct}
                    onChange={e => set('dealer_fee_pct', e.target.value)} placeholder="0" />
                </Field>
                <Field label="Dealer fee">
                  <div className="px-3 py-2 min-h-[44px] md:min-h-0 md:h-9 flex items-center rounded-lg text-[13px] font-semibold tabular-nums" style={inputStyle}>
                    <span style={{ color: dealerFee > 0 ? 'var(--neg)' : 'var(--fa)' }}>
                      {dealerFee > 0 ? `−${fmt(dealerFee)}` : '—'}
                    </span>
                  </div>
                </Field>
              </div>
            </div>

            {/* Who pays the deduction — split deals only */}
            {isSplitDeal && totalDeduction > 0 && (
              <div className="pt-3 border-t border-bank-line">
                <p className={`${eyebrow} mb-2`}>Who pays the deduction?</p>
                <div className="inline-flex w-full rounded-lg overflow-hidden p-1 gap-1" style={SURFACE.well} role="group" aria-label="Who pays the deduction">
                  {[['closer', closerName], ['setter', setterName], ['split', 'Split']].map(([v, label]) => (
                    <button key={v} type="button" onClick={() => set('deduction_paid_by', v)} aria-pressed={form.deduction_paid_by === v}
                      className={`flex-1 px-2 py-2 min-h-[44px] md:min-h-0 rounded-md text-[13px] font-semibold truncate transition-colors ${form.deduction_paid_by === v ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx'}`}
                      style={form.deduction_paid_by === v ? GOLD_WASH : undefined}>
                      {label}
                    </button>
                  ))}
                </div>
                {form.deduction_paid_by === 'split' && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 mt-3">
                    <span className="text-[13px] text-bank-mu sm:w-28 sm:text-right shrink-0 truncate">{setterName} {dedSplit}%</span>
                    <input type="range" min="0" max="100" step="1" value={dedSplit} aria-label="Deduction split percent"
                      onChange={e => set('deduction_split_pct', e.target.value)} className={SLIDER} />
                    <span className="text-[13px] text-bank-mu sm:w-28 shrink-0 truncate">{closerName} {100 - dedSplit}%</span>
                  </div>
                )}
                <p className="text-[13px] text-bank-mu mt-1.5">
                  {form.deduction_paid_by === 'split'
                    ? `${setterName} pays ${fmt(totalDeduction * dedSplit / 100)} · ${closerName} pays ${fmt(totalDeduction * (100 - dedSplit) / 100)}`
                    : `${form.deduction_paid_by === 'setter' ? setterName : closerName} pays the full ${fmt(totalDeduction)}`}
                </p>
              </div>
            )}
          </div>

          {/* Override chain */}
          <div>
            <p className={`${eyebrow} mb-3`}>Override Chain</p>
            <div className="space-y-3">
              {overrideRows.map(({ label, idKey, pctKey, list, role }) => {
                // When a bonus pulls from this role, show its net (post-bonus) take.
                const give = form[idKey] ? Math.min(overrideGross[role], bonus$[role]) : 0
                const netAmt = Math.max(0, overrideGross[role] - give)
                const netPct = baseForBonus > 0 ? netAmt / baseForBonus * 100 : 0
                return (
                <div key={label} className="flex flex-col sm:flex-row gap-2 sm:gap-3 sm:items-end">
                  <div className="flex-1 min-w-0">
                    <Field label={label}>
                      <Sel value={form[idKey]} onChange={e => handleOverrideId(idKey, pctKey, e.target.value)}>
                        <option value="">None</option>
                        {list.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </Sel>
                    </Field>
                  </div>
                  <div className="sm:w-28">
                    <Field label="Override %">
                      <Inp type="number" min="0" max="100" step="any"
                        value={form[pctKey]} onChange={e => set(pctKey, e.target.value)}
                        placeholder="0" />
                    </Field>
                    {give > 0 && (
                      <p className="text-[13px] mt-1 leading-tight" style={{ color: 'var(--warn)' }}>
                        −{fmt(give)} bonus → nets {fmt(netAmt)} ({netPct.toFixed(2)}%)
                      </p>
                    )}
                  </div>
                </div>
                )
              })}
            </div>
          </div>

          {/* Override exclusions — subcontracted items (Electrical, Gas,
              Pergolas…) whose price earns no override. Baseline/job price
              stay the same; overrides compute off baseline − these amounts. */}
          <div>
            <p className={`${eyebrow} mb-1`}>Override Exclusions <span className="text-bank-fa normal-case font-medium">· subcontracted items, no override on these</span></p>
            <p className="text-[13px] text-bank-mu mb-3">Baseline &amp; job price don't change — the override % just applies to baseline minus these amounts.</p>
            <div className="space-y-2">
              {exRows.map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Sel value={r.item} onChange={e => setExRows(rs => rs.map((x, j) => j === i ? { ...x, item: e.target.value } : x))}>
                    <option value="">Select item…</option>
                    {overrideExclusionItems.map(it => <option key={it} value={it}>{it}</option>)}
                    {r.item && !overrideExclusionItems.includes(r.item) && <option value={r.item}>{r.item}</option>}
                  </Sel>
                  <Input type="number" min="0" step="0.01" value={r.amount} placeholder="Price $" aria-label="Excluded item price"
                    onChange={e => setExRows(rs => rs.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))}
                    style={inputStyle} className="!w-32 flex-shrink-0" />
                  <IconButton onClick={() => setExRows(rs => rs.filter((_, j) => j !== i))} title="Remove item" aria-label="Remove item" className="flex-shrink-0">
                    <X size={14} />
                  </IconButton>
                </div>
              ))}
            </div>
            <SecondaryButton type="button" onClick={() => setExRows(rs => [...rs, { item: '', amount: '' }])} className="mt-2">
              + Add excluded item
            </SecondaryButton>
            {exclusionsTotal > 0 && (
              <p className="text-[13px] text-bank-mu mt-2">
                Override base: <span className="text-bank-tx font-semibold">{fmt(overrideBaseForm)}</span>
                <span className="text-bank-fa"> (baseline {fmt(baseForBonus)} − {fmt(exclusionsTotal)} excluded)</span>
                {baseForBonus > 0 && (
                  <span style={{ color: 'var(--warn)' }}> · effective: {['manager', 'director', 'vp'].map(role => {
                    const entered = parseFloat(form[`${role}_override_pct`]) || 0
                    return entered > 0 && form[`${role}_id`] ? `${role === 'vp' ? 'VP' : role[0].toUpperCase() + role.slice(1)} ${(entered * overrideBaseForm / baseForBonus).toFixed(2)}%` : null
                  }).filter(Boolean).join(' · ') || '—'}</span>
                )}
              </p>
            )}
          </div>

          {/* Rep bonus — several roles can chip in (each % of baseline or $),
              pulled from their override; 'Company' is an extra from nobody. */}
          <div>
            <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
              <p className={eyebrow}>Rep Bonus <span className="text-bank-fa normal-case font-medium">· optional, chip in from anyone</span></p>
              <div className="flex items-end gap-2">
                <Field label="Enter as">
                  <Sel value={form.bonus_mode} onChange={e => setBonusMode(e.target.value)}>
                    <option value="amount">$ amount</option>
                    <option value="pct">% of baseline</option>
                  </Sel>
                </Field>
                <Field label="Bonus to">
                  {/* A saved 'split' on a deal that has since gone solo displays as
                      the setter — that's who the engine pays it to anyway. */}
                  <Sel value={form.bonus_recipient === 'split' && !isSplitDeal ? 'setter' : form.bonus_recipient}
                    onChange={e => set('bonus_recipient', e.target.value)}>
                    <option value="setter">{setterName}</option>
                    <option value="closer">{closerName}</option>
                    {/* Splitting needs two people — on a solo deal there's no one to split with. */}
                    {isSplitDeal && <option value="split">Split between both</option>}
                  </Sel>
                </Field>
              </div>
            </div>
            <div className="space-y-2">
              {bonusRows.map(({ key, label, role, id, gross }) => {
                const give = id ? (role === 'company' ? bonus$.company : Math.min(gross, bonus$[role])) : 0
                const netPct = baseForBonus > 0 ? Math.max(0, (gross - give)) / baseForBonus * 100 : 0
                const over = role !== 'company' && id && bonus$[role] > gross + 0.005
                return (
                  <div key={key} className="flex items-center gap-2">
                    <span className="w-16 text-[13px] font-medium text-bank-mu flex-shrink-0">{label}</span>
                    <div className="w-24 flex-shrink-0">
                      <Inp type="number" min="0" step="any" value={form[key]} disabled={!id}
                        onChange={e => set(key, e.target.value)} placeholder="0" />
                    </div>
                    <span className="text-[13px] text-bank-mu min-w-0 flex-1">
                      {role === 'company'
                        ? (give > 0 ? <span>extra <span className="text-bank-tx font-semibold">+{fmt(give)}</span> (from nobody)</span> : 'an extra on top, from nobody')
                        : !id ? 'no one assigned'
                        : <>override {fmt(gross)} {give > 0 && <span className="text-bank-tx">→ {fmt(Math.max(0, gross - give))} ({netPct.toFixed(1)}%)</span>}
                            {over && <span style={{ color: 'var(--warn)' }}> · only has {fmt(gross)}; capped</span>}</>}
                    </span>
                  </div>
                )
              })}
            </div>
            {/* Split slider — same control as the deduction split, so the two
                splits read and behave identically. Setter on the left. */}
            {bonusIsSplit && (
              <div className="mt-3 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3">
                <span className="text-[13px] text-bank-mu sm:w-28 sm:text-right shrink-0 truncate">{setterName} {bonusSplit}%</span>
                <input type="range" min="0" max="100" step="1" value={bonusSplit} aria-label="Bonus split percent"
                  onChange={e => set('bonus_split_pct', e.target.value)} className={SLIDER} />
                <span className="text-[13px] text-bank-mu sm:w-28 shrink-0 truncate">{closerName} {100 - bonusSplit}%</span>
              </div>
            )}
            {bonusDollars > 0 && (
              <div className="mt-2.5 pt-2.5 border-t border-bank-line space-y-1">
                <p className="text-[13px]">
                  {bonusIsSplit ? (
                    <>
                      <span className="text-bank-mu">Total bonus:</span> <span className="font-bold text-bank-tx">+{fmt(bonusDollars)}</span>
                      <span className="text-bank-mu"> · {setterName} </span><span className="font-semibold text-bank-tx">+{fmt(preview.bonusSetter)}</span>
                      <span className="text-bank-mu"> · {closerName} </span><span className="font-semibold text-bank-tx">+{fmt(preview.bonusCloser)}</span>
                    </>
                  ) : (
                    <><span className="text-bank-mu">Total bonus to {recipName}:</span> <span className="font-bold text-bank-tx">+{fmt(bonusDollars)}</span></>
                  )}
                </p>
                <p className="text-[13px]">
                  <span className="text-bank-mu">Total mgmt override:</span>{' '}
                  <span className="text-bank-fa line-through">{fmt(overrideGross.manager + overrideGross.director + overrideGross.vp)}</span>{' '}
                  <span className="font-bold text-bank-tx">→ {fmt(preview.manager + preview.director + preview.vp)}</span>
                  <span style={{ color: 'var(--warn)' }}> (−{fmt(preview.bonusFrom.manager + preview.bonusFrom.director + preview.bonusFrom.vp)})</span>
                </p>
              </div>
            )}
          </div>

          {deal?.id && <DealHistory dealId={deal.id} users={users} />}

          {/* Actions — on phones this bar sticks to the bottom of the sheet */}
          <div className="sticky bottom-0 -mx-4 md:mx-0 px-4 md:px-0 pt-3 pb-3 md:pb-0 mt-auto flex gap-3 md:static"
            style={{ background: 'var(--card)', borderTop: '1px solid var(--line)', paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
            <PrimaryButton type="submit" disabled={saving} className="flex-1 py-3 text-[14px]">
              {saving ? 'Saving…' : deal ? 'Save Changes' : 'Create Deal'}
            </PrimaryButton>
            <SecondaryButton type="button" onClick={onClose} className="px-6 min-h-[44px]">
              Cancel
            </SecondaryButton>
          </div>
        </form>
      </div>
    </div>
  )
}
