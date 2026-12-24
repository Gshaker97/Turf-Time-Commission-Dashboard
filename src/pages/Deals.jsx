import { useState, useEffect, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Plus, Download, ChevronLeft, ChevronRight } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { fetchDeals, fetchUsers, fetchPayments, fetchTeamChanges, insertDeal, updateDeal, deleteDeal } from '../lib/db'
import { headIdSet, saleOwnerId, buildChangesByProfile, teamOfSale, teamLabel } from '../utils/team'
import FilterBar from '../components/FilterBar'
import KpiCard from '../components/KpiCard'
import DealTable, { dealNeedsReview } from '../components/DealTable'
import { duplicateDealIds } from '../utils/needsReview'
import { planSplit } from '../utils/splitDeal'
import { fmtDay } from '../utils/teamMove'
import { useAudit } from '../components/useAudit'
import { AuditControls } from '../components/AuditStrip'
import DealModal from '../components/DealModal'
import { calcDealCommissions, dealAmounts, fmt, isHidden, countsInTotals } from '../utils/commission'
import { getPresetRange } from '../utils/dateRanges'
import { toast } from '../lib/toast'
import { confirmDialog, promptDialog } from '../lib/dialog'
import { saveDealFields, isLockError } from '../lib/dealWrite'
import { SURFACE, Pill, PillGroup, SecondaryButton } from '../components/ui'

// Build + download a CSV from an array of rows (first row = header).
function downloadCsv(name, rows) {
  const csv = rows.map(r => r.map(c => {
    const s = String(c ?? '')
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }).join(',')).join('\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  URL.revokeObjectURL(url)
}

// Page-size choices for the deals list. 50 is the default: a month of deals
// fits on one page, and "All time" no longer renders every deal ever sold
// into one enormous table.
const PAGE_SIZES = [25, 50, 100, 200]
const PAGE_SIZE_KEY = 'tt_deals_page_size'

function Pager({ page, pageCount, pageSize, setPage, setPageSize, from, to, total }) {
  if (total === 0) return null
  const btn = 'h-11 min-w-[44px] md:h-8 md:min-w-8 px-2 rounded-lg text-[13px] font-semibold transition-colors disabled:opacity-30 disabled:cursor-default text-bank-mu hover:text-bank-tx hover:bg-bank-raise'
  // Window of page numbers around the current one, first/last always shown.
  const nums = []
  for (let p = 1; p <= pageCount; p++) {
    if (p === 1 || p === pageCount || Math.abs(p - page) <= 1) nums.push(p)
    else if (nums[nums.length - 1] !== '…') nums.push('…')
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1">
      <p className="text-[13px] text-bank-mu tabular-nums">
        Showing <span className="text-bank-tx">{from.toLocaleString()}–{to.toLocaleString()}</span> of <span className="text-bank-tx">{total.toLocaleString()}</span>
      </p>
      <div className="flex items-center gap-3 flex-wrap">
        {pageCount > 1 && (
          <div className="flex items-center gap-0.5 p-0.5 rounded-xl" style={SURFACE.well}>
            <button onClick={() => setPage(page - 1)} disabled={page <= 1} className={btn} aria-label="Previous page"><ChevronLeft size={14} /></button>
            {nums.map((n, i) => n === '…'
              ? <span key={`e${i}`} className="px-1 text-[13px] text-bank-fa">…</span>
              : <button key={n} onClick={() => setPage(n)} aria-current={n === page ? 'page' : undefined}
                  className={`${btn} tabular-nums ${n === page ? 'text-bank-gold-tx' : ''}`}
                  style={n === page ? SURFACE.raise : undefined}>{n}</button>)}
            <button onClick={() => setPage(page + 1)} disabled={page >= pageCount} className={btn} aria-label="Next page"><ChevronRight size={14} /></button>
          </div>
        )}
        <label className="flex items-center gap-1.5 text-[13px] text-bank-mu">
          Per page
          <select value={pageSize} onChange={e => setPageSize(Number(e.target.value))}
            className="h-11 md:h-8 px-2 rounded-lg text-[13px] text-bank-tx focus:outline-none"
            style={SURFACE.raise}>
            {PAGE_SIZES.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
    </div>
  )
}

function sortValue(d, key) {
  if (key === 'setter')         return d.setter?.name ?? ''
  if (key === 'closer')         return d.closer?.name ?? ''
  if (key === 'commission')     return calcDealCommissions(d).repCommission
  if (key === 'commission_pct') {
    const a = calcDealCommissions(d)
    return a.baseline > 0 ? a.repCommission / a.baseline : 0   // rep comm as a % of baseline
  }
  if (key === 'baseline_revenue' || key === 'job_price') return parseFloat(d[key]) || 0
  return d[key] ?? ''
}

export default function Deals() {
  const { profile, isAdmin } = useAuth()
  const { dataStartDate } = useSettings()

  const [deals,    setDeals]    = useState([])
  const [payments, setPayments] = useState([])
  const [users,    setUsers]    = useState([])
  const [teamChanges, setTeamChanges] = useState([])
  // Whose deals: '' = everything the viewer may see; 'mine' = a rep's own
  // deals or a manager's team; a head's id = that team (admins only).
  // null = "not chosen yet" so the role-based default below can apply once
  // the profile has loaded.
  const [scope, setScope] = useState(null)
  const [loading,  setLoading]  = useState(true)
  const [modal,    setModal]    = useState(false)
  const [editDeal, setEditDeal] = useState(null)

  const [repFilters,    setRepFilters]    = useState([])   // profile ids; empty = everyone
  const [search,        setSearch]        = useState('')
  const [statusFilter,  setStatusFilter]  = useState('')
  const [officeFilter,  setOfficeFilter]  = useState('')
  const [paymentFilter, setPaymentFilter] = useState('')
  const [dateField,     setDateField]     = useState('sale_date')  // which date the range applies to
  const [dateFrom,      setDateFrom]      = useState(getPresetRange('mtd').from)
  const [dateTo,        setDateTo]        = useState(getPresetRange('mtd').to)
  const [datePreset,    setDatePreset]    = useState('mtd')
  const setDateRange = (from, to, preset) => { setDateFrom(from); setDateTo(to); setDatePreset(preset) }
  const [sortKey,      setSortKey]      = useState('sale_date')
  const [sortDir,      setSortDir]      = useState('desc')

  // Pagination — the table renders one page; KPIs and Export still cover the
  // whole filtered set. Page size is remembered per browser.
  const [page, setPage] = useState(1)
  const [pageSize, setPageSizeState] = useState(() => {
    try { const n = Number(localStorage.getItem(PAGE_SIZE_KEY)); return PAGE_SIZES.includes(n) ? n : 50 } catch { return 50 }
  })
  const setPageSize = (n) => { setPageSizeState(n); try { localStorage.setItem(PAGE_SIZE_KEY, String(n)) } catch { /* ignore */ } }
  const tableTopRef = useRef(null)

  // Deep link from a bell notification: /deals?note=<dealId> opens that deal's
  // note thread (and clears filters that could hide the deal).
  const [searchParams] = useSearchParams()
  const noteDealId = searchParams.get('note')
  // Declared before its first use: a const read above its declaration is a
  // temporal-dead-zone throw the build cannot see (it white-screened Leads).
  const canStage = isAdmin || profile?.role === 'vp'
  const [reviewTab, setReviewTab] = useState('all')   // 'review' | 'all'
  useEffect(() => {
    if (!noteDealId || loading) return
    const d = deals.find(x => x.id === noteDealId)
    if (d) {
      setDateRange('', '', 'all')
      setSearch(d.deal_name || '')
      setStatusFilter(''); setOfficeFilter(''); setPaymentFilter(''); setRepFilters([])
      setScope('')   // a scoped view could hide the deal the bell pointed at
      if (canStage) setReviewTab('all')
    }
  }, [noteDealId, loading])

  useEffect(() => { load() }, [])

  // quiet=true refetches without flipping the loading flag, so the table
  // updates in place instead of blanking out to a "Loading…" placeholder.
  async function load(quiet = false) {
    if (!quiet) setLoading(true)
    const [{ data: d }, { data: p }, { data: u }, { data: tc }] = await Promise.all([
      fetchDeals(), fetchPayments(), fetchUsers(), fetchTeamChanges(),
    ])
    setDeals(d ?? []); setPayments(p ?? []); setUsers(u ?? []); setTeamChanges(tc ?? [])
    if (!quiet) setLoading(false)
  }

  // Patch one deal in local state — used for optimistic inline edits so the
  // change shows instantly without a round-trip + full reload.
  const patchDeal = (id, data) => setDeals(ds => ds.map(d => d.id === id ? { ...d, ...data } : d))

  // Inline edits (status, gold check, dates, dropdowns): show instantly, then
  // persist with a couple of quiet retries so a brief network blip doesn't
  // silently revert the change. Only resync (revert) if it truly won't save,
  // and say why instead of failing silently.
  async function persistInline(id, data) {
    patchDeal(id, data)
    for (let attempt = 0; ; attempt++) {
      const res = await updateDeal(id, data)
      if (!res?.error) return
      // A LOCKED pay run is a decision, not a flaky network — never retry it.
      // Offer the admin the override instead (migration 057).
      if (isLockError(res.error)) {
        const d = deals.find(x => x.id === id)
        const out = await saveDealFields(id, data, {
          isAdmin, payDate: d?.pay_date, dealName: d?.deal_name ? `"${d.deal_name}"` : 'This deal',
          what: 'this change',
        })
        if (out?.overridden) { toast.success('Saved — the lock override is logged on that pay run.'); return }
        if (!out?.error) return
        if (!out.cancelled) toast.error(out.error.message || 'The write was rejected.')
        load(true)
        return
      }
      if (attempt < 2) { await new Promise(r => setTimeout(r, 500 * (attempt + 1))); continue }
      toast.error('Could not save that change, so it was reverted:\n' + (res.error.message || 'network error') +
            '\n\nIf this keeps happening, reload the page (your session may have expired).')
      load(true)
      return
    }
  }

  const role = profile?.role
  // Rep-filter dropdowns hide ghost users from non-admins (their deals still show/count).
  const pickUsers = isAdmin ? users : users.filter(u => !u.ghost)

  // Team attribution — the SAME date-effective rule as the Dashboard's team
  // filter, so "Jordan's Team" lists the same deals on both pages.
  const usersById = useMemo(() => Object.fromEntries(users.map(u => [u.id, u])), [users])
  const headsSet  = useMemo(() => headIdSet(users), [users])
  const changesByProfile = useMemo(() => buildChangesByProfile(teamChanges), [teamChanges])
  const saleTeam = (d) => teamOfSale(saleOwnerId(d), d.sale_date, usersById, headsSet, changesByProfile)

  // Scope choices by role (per Keaton): admins pick any team; managers/
  // directors/VPs get All or My team; reps get My deals or All. Reps DEFAULT
  // to My deals — what the page always showed them — and opt into All.
  const scopeOptions = useMemo(() => {
    if (isAdmin) return [
      { value: '', label: 'All Teams' },
      ...users.filter(u => headsSet.has(u.id)).map(h => ({ value: h.id, label: teamLabel(h) })),
    ]
    if (role === 'rep') return [{ value: 'mine', label: 'My deals' }, { value: '', label: 'All deals' }]
    return [{ value: '', label: 'All deals' }, { value: 'mine', label: 'My team' }]
  }, [isAdmin, role, users, headsSet])
  const activeScope = scope ?? (role === 'rep' ? 'mine' : '')

  const filtered = useMemo(() => {
    let rows = [...deals]
    if (activeScope === 'mine') {
      rows = role === 'rep'
        ? rows.filter(d => d.setter_id === profile.id || d.closer_id === profile.id)   // deals I'm on
        : rows.filter(d => saleTeam(d) === profile.id)                                  // my team's deals
    } else if (activeScope) {
      rows = rows.filter(d => saleTeam(d) === activeScope)                              // a chosen team (admin)
    }
    // Any deal that ANY selected rep set or closed — "person A and person B".
    if (repFilters.length) rows = rows.filter(d => repFilters.includes(d.setter_id) || repFilters.includes(d.closer_id))
    if (search) {
      const q = search.toLowerCase()
      rows = rows.filter(d => d.deal_name?.toLowerCase().includes(q) || d.office?.toLowerCase().includes(q) || d.project_id?.toLowerCase().includes(q))
    }
    if (statusFilter)  rows = rows.filter(d => d.status === statusFilter)
    if (officeFilter)  rows = rows.filter(d => d.office === officeFilter)
    if (paymentFilter) rows = rows.filter(d => d.payment_method === paymentFilter)
    if (dateFrom)      rows = rows.filter(d => (d[dateField] ?? '') >= dateFrom)
    if (dateTo)        rows = rows.filter(d => (d[dateField] ?? '') && d[dateField] <= dateTo)
    rows.sort((a, b) => {
      let av = sortValue(a, sortKey), bv = sortValue(b, sortKey)
      if (typeof av === 'string') av = av.toLowerCase()
      if (typeof bv === 'string') bv = bv.toLowerCase()
      if (av !== bv) return sortDir === 'asc' ? (av < bv ? -1 : 1) : (av > bv ? -1 : 1)
      // Tie-breaker: most recently added on top.
      const ac = a.created_at ?? '', bc = b.created_at ?? ''
      return ac < bc ? 1 : ac > bc ? -1 : 0
    })
    return rows
  }, [deals, profile, role, activeScope, usersById, headsSet, changesByProfile, repFilters, search, statusFilter, officeFilter, paymentFilter, dateField, dateFrom, dateTo, sortKey, sortDir])

  // Staging workflow: VP/admin (who graduate deals) get a "Needs review" view —
  // every deal that needs SOMETHING: unverified commission, an undismissed
  // change alert (❗), or missing key fields (office/payment/people/dates).
  // Deliberately computed from ALL deals, not the filtered view — the worklist
  // ignores search/filters/date range so nothing needing attention can hide.
  // The page always lands on All deals; review is an explicit toggle.
  const needsReview = useMemo(
    () => canStage ? deals.filter(d => dealNeedsReview(d, dataStartDate)) : [],
    [deals, canStage, dataStartDate]
  )
  const onReview = canStage && reviewTab === 'review'
  // Flagged across EVERY loaded deal, not just the filtered page: a duplicate
  // whose twin is filtered out is still a duplicate, and the pair is usually
  // what you are hunting for.
  const dupeIds = useMemo(() => duplicateDealIds(deals), [deals])

  const shownDeals = onReview ? needsReview : filtered
  // Auditors (admin/Keaton) run the live audit + fixes; a plain VP sees it read-only.
  const isKeaton = profile?.email?.toLowerCase() === 'keaton@turftime.com' || profile?.name === 'Keaton Shaker'
  const canAudit = isAdmin || isKeaton

  // Any change to what's being listed starts back at page 1.
  useEffect(() => { setPage(1) },
    [reviewTab, activeScope, repFilters, search, statusFilter, officeFilter, paymentFilter, dateField, dateFrom, dateTo, sortKey, sortDir, pageSize])
  // A bell deep-link must land on the page that actually holds the deal.
  useEffect(() => {
    if (!noteDealId) return
    const i = shownDeals.findIndex(d => d.id === noteDealId)
    if (i >= 0) setPage(Math.floor(i / pageSize) + 1)
  }, [noteDealId, shownDeals, pageSize])

  const pageCount = Math.max(1, Math.ceil(shownDeals.length / pageSize))
  // Clamp rather than reset: deleting the last row on the final page should
  // show the new final page, not throw you back to the start.
  const curPage = Math.min(page, pageCount)
  const pageDeals = useMemo(
    () => shownDeals.slice((curPage - 1) * pageSize, curPage * pageSize),
    [shownDeals, curPage, pageSize])

  // The deal-audit checklist now renders INLINE on each Needs-review row. The
  // data is fetched once per page here; DealTable draws a strip under each row.
  const audit = useAudit({ deals: pageDeals, canAudit, enabled: onReview && !loading, onDealChanged: () => load(true) })
  const goToPage = (p) => {
    setPage(Math.min(Math.max(1, p), pageCount))
    // The pager sits below the table; after a click you want the top of the
    // NEW page, not the bottom of it. Instant — no motion to respect.
    tableTopRef.current?.scrollIntoView({ block: 'start' })
  }
  const pagerProps = {
    page: curPage, pageCount, pageSize, setPage: goToPage, setPageSize,
    from: shownDeals.length ? (curPage - 1) * pageSize + 1 : 0,
    to: Math.min(curPage * pageSize, shownDeals.length),
    total: shownDeals.length,
  }

  const kpis = useMemo(() => {
    let baseline = 0, totalComm = 0, totalJobPrice = 0, totalMarkupPct = 0
    // KPI totals exclude canceled jobs (they still appear in the table below so
    // they can be moved out of Canceled).
    const counted = shownDeals.filter(countsInTotals)
    for (const d of counted) {
      // Engine-derived so deductions and stored amounts are respected.
      const a = dealAmounts(d)
      baseline += a.baseline; totalComm += a.repCommission; totalJobPrice += a.job
      if (a.baseline > 0) totalMarkupPct += ((a.job - a.baseline) / a.baseline) * 100
    }
    const count = counted.length
    const total = shownDeals.length               // all deals in view, incl. canceled
    const canceled = total - count
    const canceledPct = total ? (canceled / total) * 100 : 0
    return { baseline, totalJobPrice, totalComm, count, total, canceled, canceledPct, avgDeal: count ? totalJobPrice/count : 0, avgBaseline: count ? baseline/count : 0, avgComm: count ? totalComm/count : 0, avgMarkupPct: count ? totalMarkupPct/count : 0 }
  }, [shownDeals])

  function handleSort(key, dir) {
    if (dir) { setSortKey(key); setSortDir(dir); return }   // explicit (from header menu)
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortKey(key); setSortDir('asc') }
  }

  // Attach the joined people objects the table renders (setter/closer/…names)
  // from the *_id fields in a save payload, so an optimistic row looks complete.
  const withJoins = (data) => ({
    ...data,
    setter:   users.find(u => u.id === data.setter_id)   ?? null,
    closer:   users.find(u => u.id === data.closer_id)   ?? null,
    manager:  users.find(u => u.id === data.manager_id)  ?? null,
    director: users.find(u => u.id === data.director_id) ?? null,
    vp:       users.find(u => u.id === data.vp_id)       ?? null,
  })

  async function handleSave(data) {
    if (editDeal) {
      // Optimistic edit — reflect the change immediately, then reconcile.
      setDeals(ds => ds.map(d => d.id === editDeal.id ? { ...d, ...withJoins(data) } : d))
      setModal(false); setEditDeal(null)
      const res = await saveDealFields(editDeal.id, data, {
        isAdmin, payDate: editDeal.pay_date,
        dealName: editDeal.deal_name ? `"${editDeal.deal_name}"` : 'This deal',
        what: 'these edits',
      })
      if (res?.overridden) toast.success('Saved — the lock override is logged on that pay run.')
      else if (res?.error && !res.cancelled) toast.error('Could not save this deal: ' + (res.error.message || 'unknown error'))
      load(true)
      return
    }
    // New deal — show it instantly with a temp id, then reload to swap in the
    // real persisted row (real id, server-side defaults, etc.).
    setDeals(ds => [{ ...withJoins(data), id: 'temp-' + Date.now(), created_at: new Date().toISOString() }, ...ds])
    setModal(false); setEditDeal(null)
    const res = await insertDeal(data, profile?.id)
    if (res?.error) toast.error('Could not save this deal: ' + (res.error.message || 'unknown error'))
    load(true)
  }

  // SPLIT a change alert into a second deal (per Keaton: "occasionally this
  // updated deal isnt actually a change order, its a secondary project sold
  // for this job… allow me to create it as a new deal, where i click that
  // button and it adds an entirely new deal separate from the original").
  //
  // ORDER MATTERS: insert first, clear the alert second. Clearing the ❗ with
  // nothing created would lose the second sale silently, which is the whole
  // failure this feature exists to prevent. A failed insert leaves the alert
  // up, so the choice is still there.
  async function handleSplitAlert(deal) {
    const plan = planSplit(deal, {
      names: deals.map(d => d.deal_name).filter(Boolean),
      projectIds: deals.map(d => d.project_id).filter(Boolean),
    })
    if (!plan) return false
    const { newDeal, originalPatch, summary } = plan
    const ok = await confirmDialog({
      tone: 'warn',
      title: 'Create the sheet’s new figures as a separate deal?',
      message: 'Use this when the sheet changed because a SECOND job was sold under the same project ID — not because this job’s price changed.',
      bullets: [
        `New deal "${summary.name}" — ${fmt(summary.baseline)} baseline, ${fmt(summary.jobPrice)} sale price, closing ${fmtDay(summary.saleDate, { year: true })}, in Deal Review.`,
        'It keeps the same setter, closer, overrides, office and payment method. No install date, no pay date and no gold check — set those once the second job is scheduled.',
        `"${summary.keptName}" is left exactly as it is — ${fmt(summary.keptBaseline)} baseline, same status, gold check kept. Only the ❗ clears.`,
        `The new deal’s project ID is ${summary.projectId}, so the sheet sync will never touch it: because one ArcSite project covers both jobs, its dates are yours to manage by hand.`,
      ],
      confirmLabel: 'Create the new deal',
    })
    if (!ok) return false
    const res = await insertDeal(newDeal, profile?.id)
    if (res?.error) {
      toast.error('Could not create the new deal, so nothing was changed: ' + (res.error.message || 'unknown error'))
      return false
    }
    await persistInline(deal.id, originalPatch)
    toast.success(`Created "${summary.name}". Add its install date and check its office when you have them.`)
    load(true)
    return true
  }

  async function handleDelete(id) {
    const d = deals.find(x => x.id === id)
    const ok = await confirmDialog({
      tone: 'danger',
      title: `Delete ${d?.deal_name ? `"${d.deal_name}"` : 'this deal'}?`,
      message: 'This cannot be undone.',
      bullets: [
        'Its revenue, commission and overrides disappear from every total.',
        'If the job is on the ArcSite sheet, the sync re-creates it within the minute — use Hide instead to keep it out for good.',
      ],
      confirmLabel: 'Delete deal',
    })
    if (!ok) return
    setDeals(ds => ds.filter(d => d.id !== id))   // optimistic remove
    const res = await deleteDeal(id)
    const deletedCount = Array.isArray(res?.data) ? res.data.length : 1
    if (res?.error || deletedCount === 0) {
      toast.error('Could not delete this deal — only an admin can delete deals. Sign in with the admin account to delete it, or have VP deletes enabled in the database.')
      load(true)                                   // bring the row back so the UI matches reality
    }
  }

  // HIDE (migration 052) — the honest alternative to deleting a job that isn't
  // ours to count. Delete does NOT work here: the sheet row survives, so the
  // sync re-creates the deal within the minute. Hiding keeps the row, which is
  // exactly what stops the re-import.
  // One write for the row-action flags (hide, contest exclusion). Goes through
  // saveDealFields so a LOCKED pay run offers the admin override (057) rather
  // than reporting a dead end — hiding or un-excluding a paid job has nothing
  // to do with its payout, but the lock trigger cannot know that.
  const writeDeal = (deal, patch, what) =>
    saveDealFields(deal.id, patch, {
      isAdmin, payDate: deal.pay_date,
      dealName: deal.deal_name ? `"${deal.deal_name}"` : 'This deal', what,
    })

  async function handleToggleHidden(deal) {
    const hide = !isHidden(deal)
    if (hide) {
      const why = await promptDialog({
        tone: 'warn',
        title: `Hide "${deal.deal_name}"?`,
        message: 'The record stays on this page so you can un-hide it at any time.',
        bullets: [
          'It stops counting toward revenue, KPIs, leaderboards, teams, competitions, records, goals, commissions and payroll.',
          'It drops out of the backup spreadsheet entirely.',
          'Because the row survives, the sheet sync will not re-create it.',
        ],
        label: 'Reason (optional)',
        placeholder: 'e.g. Tanner\u2019s job, came in under Keaton\u2019s ArcSite login',
        confirmLabel: 'Hide deal',
      })
      if (why === null) return   // cancelled
      const patch = { hidden: true, hidden_at: new Date().toISOString(), hidden_by: profile?.id ?? null, hidden_note: why.trim() || null }
      setDeals(ds => ds.map(d => (d.id === deal.id ? { ...d, ...patch } : d)))
      const res = await writeDeal(deal, patch, 'hiding this deal')
      if (res?.error) {
        if (!res.cancelled) toast.error(`Could not hide this deal — ${res.error.message || 'the write was rejected'}.`)
        load(true)
      } else {
        toast.success(`"${deal.deal_name}" is hidden — it counts toward nothing now.`)
      }
      return
    }
    const patch = { hidden: false, hidden_at: null, hidden_by: null, hidden_note: null }
    setDeals(ds => ds.map(d => (d.id === deal.id ? { ...d, ...patch } : d)))
    const res = await writeDeal(deal, patch, 'un-hiding this deal')
    if (res?.error) {
      if (!res.cancelled) toast.error(`Could not un-hide this deal — ${res.error.message || 'the write was rejected'}.`)
      load(true)
    } else {
      toast.success(`"${deal.deal_name}" counts again everywhere.`)
    }
  }

  // Export the deals currently in view (respects filters + the review tab) to a
  // clean, deal-per-row CSV.
  function exportDeals() {
    const cols = ['Deal', 'Status', 'Office', 'Closing Date', 'Install Date', 'Pay Date',
      'Payment', 'Setter', 'Closer', 'Baseline', 'Job Price', 'Rep Pool',
      'Rep Commission', 'Comm % (baseline)', 'Deduction', 'Verified', 'Project ID']
    const rows = [cols]
    for (const d of shownDeals) {
      const a = dealAmounts(d)
      const commPct = a.baseline > 0 ? (a.repCommission / a.baseline) * 100 : 0
      rows.push([
        d.deal_name || '', d.status || '', d.office || '',
        d.sale_date || '', d.install_date || '', d.pay_date || '',
        d.payment_method || '', d.setter?.name || '', d.closer?.name || '',
        a.baseline.toFixed(2), a.job.toFixed(2), (a.job - a.baseline).toFixed(2),
        a.repCommission.toFixed(2), commPct.toFixed(1) + '%',
        a.deduction > 0 ? a.deduction.toFixed(2) : '',
        d.commission_verified === true ? 'Yes' : 'No', d.project_id || '',
      ])
    }
    downloadCsv(`deals-${new Date().toISOString().slice(0, 10)}.csv`, rows)
  }

  return (
    <div className="space-y-3 pb-32 md:pb-20 max-w-[1400px] mx-auto" style={{ color: 'var(--tx)' }}>
      {!onReview && <FilterBar
        users={pickUsers}
        repFilters={repFilters}       setRepFilters={setRepFilters}
        search={search}               setSearch={setSearch}
        statusFilter={statusFilter}   setStatusFilter={setStatusFilter}
        officeFilter={officeFilter}   setOfficeFilter={setOfficeFilter}
        paymentFilter={paymentFilter} setPaymentFilter={setPaymentFilter}
        dateField={dateField}         setDateField={setDateField}
        dateFrom={dateFrom}           dateTo={dateTo}
        datePreset={datePreset}       setDateRange={setDateRange}
        scope={activeScope}           setScope={setScope}  scopeOptions={scopeOptions}
        recordCount={filtered.length}
      />}

      {/* KPI row — 2-col on mobile */}
      {/* Five across waits for `lg` — at `md` each tile has ~100px inside it,
          which clipped the "Commissions" label and TRUNCATED the money
          ("$40,500.00" → "$40,50…"). See the KpiFigure note on the pair. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <KpiCard label="Revenue"
          value={fmt(kpis.baseline)}       valueLabel="Baseline"
          value2={fmt(kpis.totalJobPrice)} value2Label="job price" />
        <KpiCard label="Commissions"   value={fmt(kpis.totalComm)} gold
          sub="Setter + closer, after deductions" />
        <KpiCard label="Deals"         value={kpis.total}
          sub={kpis.canceled > 0 ? `${kpis.canceled} canceled · ${kpis.canceledPct.toFixed(kpis.canceledPct < 10 ? 1 : 0)}%` : 'Matching these filters'} />
        <KpiCard label="Avg Comm" value={fmt(kpis.avgComm)} sub={`${kpis.avgMarkupPct.toFixed(1)}% markup`} />
        <div className="sm:col-span-2 md:col-span-1">
          <KpiCard label="Avg Deal"
            value={fmt(kpis.avgBaseline)} valueLabel="Baseline"
            value2={fmt(kpis.avgDeal)}    value2Label="job price" />
        </div>
      </div>

      {/* Staging tabs — VP/admin only. New & re-signed deals wait in "Needs
          review" until the commission gets its gold check, then they join
          All deals. */}
      {/* The tabs, the row count and Export share ONE row. They were three
          stacked blocks, and on a 13" laptop the first deal row sat at y 631
          of an 800px window — every row above the table was costing a deal. */}
      <div ref={tableTopRef} className="flex items-center gap-x-3 gap-y-2 flex-wrap scroll-mt-4">
        {canStage && (
          <>
          <PillGroup role="tablist">
            <Pill onClick={() => setReviewTab('review')} active={reviewTab === 'review'} className="flex items-center gap-1.5">
              Needs review
              {needsReview.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[12px] font-bold"
                  style={{ background: 'rgba(210,160,116,0.16)', color: 'var(--warn)', border: '1px solid rgba(210,160,116,0.4)' }}>
                  {needsReview.length}
                </span>
              )}
            </Pill>
            <Pill onClick={() => setReviewTab('all')} active={reviewTab === 'all'}>All deals</Pill>
          </PillGroup>
          {reviewTab === 'review' && <AuditControls audit={audit} canAudit={canAudit} />}
          {reviewTab === 'review' && (
            <span className="text-[13px] text-bank-mu">
              {needsReview.length
                ? 'Every deal needing anything — unverified, flagged ❗, or missing info. Search & filters don’t apply here.'
                : '🎉 Nothing to review — every deal is verified and complete.'}
            </span>
          )}
          </>
        )}

        <div className="flex items-center gap-3 ml-auto">
          <p className="text-[13px] text-bank-mu tabular-nums">
            {shownDeals.length > 0 && <>Showing <span className="text-bank-tx">{pagerProps.from.toLocaleString()}–{pagerProps.to.toLocaleString()}</span> of <span className="text-bank-tx">{shownDeals.length.toLocaleString()}</span></>}
          </p>
          <SecondaryButton onClick={exportDeals} disabled={!shownDeals.length}
            title={`Export all ${shownDeals.length.toLocaleString()} deals in view to a CSV — every page, not just this one`}>
            <Download size={14} /> Export CSV
          </SecondaryButton>
        </div>
      </div>

      <DealTable
        deals={pageDeals}
        openNotesId={noteDealId}
        payments={payments}
        profile={profile}
        users={pickUsers}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        repFilters={repFilters}       setRepFilters={setRepFilters}
        statusFilter={statusFilter}   setStatusFilter={setStatusFilter}
        officeFilter={officeFilter}   setOfficeFilter={setOfficeFilter}
        paymentFilter={paymentFilter} setPaymentFilter={setPaymentFilter}
        dateField={dateField}         setDateField={setDateField}
        dateFrom={dateFrom}           dateTo={dateTo}
        datePreset={datePreset}       setDateRange={setDateRange}
        onEdit={d => { setEditDeal(d); setModal(true) }}
        onDelete={handleDelete}
        onToggleHidden={isAdmin ? handleToggleHidden : undefined}
        onUpdate={persistInline}
        onSplit={isAdmin ? handleSplitAlert : null}
        dupeIds={dupeIds}
        loading={loading}
        audit={onReview ? audit : null}
        canAudit={canAudit}
      />

      {!loading && <Pager {...pagerProps} />}

      {/* FAB — creating deals is admin-only */}
      {isAdmin && (
        <button
          onClick={() => { setEditDeal(null); setModal(true) }}
          aria-label="New deal" title="New deal"
          className="fixed bottom-20 right-4 md:bottom-8 md:right-8 w-14 h-14 rounded-full flex items-center justify-center hover:brightness-105 hover:scale-105 transition-all z-40"
          style={{ background: 'var(--gold)', color: 'var(--gold-ink)', boxShadow: '0 18px 40px rgba(0,0,0,0.45)' }}
        >
          <Plus size={22} strokeWidth={2.5} />
        </button>
      )}

      {modal && (
        <DealModal
          deal={editDeal}
          users={users}
          existingDeals={deals}
          onSave={handleSave}
          onClose={() => { setModal(false); setEditDeal(null) }}
        />
      )}
    </div>
  )
}
