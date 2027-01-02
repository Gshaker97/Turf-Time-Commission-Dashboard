// THE LEADER'S TEAM PAGE — "My Team", under the Card tab.
//
// Kept SEPARATE from the Dashboard (per Keaton) even though the two came out
// five blocks out of seven identical. Card is you and your people; Stats is
// the company.
//
// SCOPE DECIDES THE ROWS: a manager sees their reps, a director their teams,
// an admin the company. Tapping a team goes into it with a breadcrumb back;
// tapping a rep expands in place.
//
// THE ROW SUB-LINE IS `ran · closed · %`, never a headcount (per Keaton) —
// the single most valuable change in the design, because it separates two
// problems the old sub-line made identical. A rep running 36 appointments and
// closing 2 has a CLOSING problem; a rep running 19 and closing 1 has an
// ACTIVITY problem. One number cannot say which.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, ChevronDown, ChevronLeft } from 'lucide-react'
import { fetchCompanyDeals, fetchUsers, fetchTeamChanges, fetchLeads } from '../lib/db'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { activeDeals } from '../utils/commission'
import { buildPerformance } from '../utils/perfSummary.js'
import { headIdSet, buildChangesByProfile, teamOfSale, saleOwnerId, localDay } from '../utils/team.js'
import { closeRatioSide } from '../utils/salesRole.js'
import { teamFlags } from '../utils/teamFlags.js'
import { getPresetRange } from '../utils/dateRanges'
import DateRangeFilter from '../components/DateRangeFilter'
import { SURFACE, LoadingBlock, EmptyBlock } from '../components/ui'

const fmt = (n) => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
const pct = (r) => (r == null ? '—' : `${Math.round(r)}%`)
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const shortDay = (iso) => {
  if (!iso) return '—'
  const [, m, d] = String(iso).split('-').map(Number)
  return (m >= 1 && m <= 12) ? `${MON[m - 1]} ${d}` : '—'
}

// WHICH ran/closed A PERSON'S ROW SHOWS — `closeRatioSide` is the one rule,
// shared with the Dashboard and Advanced stats. Rolling our own expression
// here is exactly what made one person read two different Close ratios on two
// screens before 066. A GROUP is always the setting unit and never calls it.
function sides(row, isGroup) {
  if (isGroup) return { ran: row.setRan, closed: row.deals, rate: row.heldCloseRate, ranLabel: 'ran', of: 'held' }
  return closeRatioSide(row.role, row) === 'closer'
    ? { ran: row.ran, closed: row.closes, rate: row.closerCloseRate, ranLabel: 'ran', of: 'sat' }
    : { ran: row.setRan, closed: row.deals, rate: row.heldCloseRate, ranLabel: 'ran', of: 'held' }
}

// DECISION 8: at laptop width the sub-line becomes REAL COLUMNS with headers,
// EACH NAMING ITS OWN DENOMINATOR — which is what stops a rate being read
// without knowing what it is a rate of. The phone keeps the one packed line,
// because column headers are what it cannot afford.
const TeamHead = ({ onRep }) => (
  <div className="hidden xl:flex items-center gap-3 px-3.5 pb-1.5 text-[12px] font-bold uppercase tracking-wider text-bank-fa">
    <span className="w-5 flex-shrink-0" />
    <span className="flex-1 min-w-0">{onRep ? 'Rep' : 'Team'}</span>
    <span className="w-[104px] text-left flex-shrink-0">Appts ran</span>
    <span className="w-[104px] text-left flex-shrink-0">Closed</span>
    <span className="w-[116px] text-left flex-shrink-0">Close ratio</span>
    <span className="w-[112px] text-right flex-shrink-0">Revenue</span>
    <span className="w-3.5 flex-shrink-0" />
  </div>
)

function Row({ rank, name, sub, cols, value, flags = [], onClick, open, children, chevron }) {
  return (
    <div style={SURFACE.card} className="rounded-xl mb-2 overflow-hidden">
      <button onClick={onClick}
        className="w-full flex items-center gap-3 px-3.5 py-3 min-h-[44px] text-left hover:bg-bank-raise transition-colors">
        <span className="text-[13px] font-bold text-bank-fa tabular-nums w-5 flex-shrink-0">{rank}</span>
        <span className="flex-1 min-w-0">
          <span className="flex items-center gap-1.5">
            <span className="text-[14px] font-semibold text-bank-tx truncate">{name}</span>
            {/* BARE ICONS (per Keaton) — the line that explains each one lives
                in the expand, never on the row. */}
            {flags.map(f => <span key={f.key} title={f.line} className="text-[13px] leading-none flex-shrink-0">{f.icon}</span>)}
          </span>
          <span className="block text-[12px] text-bank-fa mt-0.5 tabular-nums xl:hidden">{sub}</span>
        </span>
        {cols && (
          <>
            {/* MEASURED COLUMNS, left-aligned and fixed in width, so the
                figures line up down the list — the same rule the Competitions
                board had to learn. Each carries its own denominator. */}
            <span className="hidden xl:block w-[104px] flex-shrink-0 text-[14px] text-bank-tx tabular-nums">{cols.ran}</span>
            <span className="hidden xl:block w-[104px] flex-shrink-0 text-[14px] text-bank-tx tabular-nums">{cols.closed}</span>
            <span className="hidden xl:block w-[116px] flex-shrink-0 text-[14px] tabular-nums">
              <span className="text-bank-tx">{cols.rate}</span>
              <span className="block text-[12px] text-bank-fa">{cols.rateOf}</span>
            </span>
          </>
        )}
        <span className={`text-[14px] font-bold text-bank-tx tabular-nums flex-shrink-0 ${cols ? 'xl:w-[112px] xl:text-right' : ''}`}>{value}</span>
        {chevron === 'into' ? <ChevronRight size={14} className="text-bank-fa flex-shrink-0" />
          : open ? <ChevronDown size={14} className="text-bank-fa flex-shrink-0" />
          : <ChevronRight size={14} className="text-bank-fa flex-shrink-0" />}
      </button>
      {open && children}
    </div>
  )
}

const Fig = ({ k, v, sub }) => (
  <div>
    <div className="text-[9px] font-bold uppercase tracking-wider text-bank-fa">{k}</div>
    <div className="text-[15px] font-bold text-bank-tx tabular-nums mt-0.5">{v}</div>
    {sub && <div className="text-[11px] text-bank-fa mt-0.5">{sub}</div>}
  </div>
)

export default function Team() {
  const { profile, isAdmin } = useAuth()
  const { dataStartDate } = useSettings()
  const [deals, setDeals] = useState([])
  const [users, setUsers] = useState([])
  const [changes, setChanges] = useState([])
  const [leads, setLeads] = useState([])
  const [loading, setLoading] = useState(true)
  const [range, setRange] = useState(() => ({ ...getPresetRange('mtd'), preset: 'mtd' }))
  const [scope, setScope] = useState(null)      // a team key, or null for the team list
  const [openRep, setOpenRep] = useState(null)

  useEffect(() => {
    // COMPANY-WIDE on purpose: fetchCompanyDeals, never fetchDeals. The
    // restricted read shows a rep only their own deals, which would make this
    // page report one person's work as their whole team's — and the masked
    // feed is what keeps override money out of the browser.
    Promise.all([fetchCompanyDeals(), fetchUsers(), fetchTeamChanges(), fetchLeads()])
      .then(([{ data: d }, { data: u }, { data: tc }, { data: l }]) => {
        setDeals(activeDeals(d ?? []))
        setUsers(u ?? []); setChanges(tc ?? []); setLeads(l ?? [])
      })
      .finally(() => setLoading(false))
  }, [])

  const ctx = useMemo(() => ({
    usersById: Object.fromEntries(users.map(u => [u.id, u])),
    heads: headIdSet(users),
    changesByProfile: buildChangesByProfile(changes),
  }), [users, changes])

  const perf = useMemo(() => (users.length
    ? buildPerformance({ deals, leads, users, teamCtx: ctx, range })
    : null), [deals, leads, users, ctx, range])

  // The viewer's own team, as of the range end — the same date-effective rule
  // every other surface uses, so a rep who moved mid-range lands where their
  // deals do.
  // As-of the range end, or today when the range is open (All Time has no
  // `to`). Never an empty string: that would feed '' to teamOfSale and to the
  // flags as if it were a date.
  const asOf = range.to || localDay(new Date().toISOString())

  // teamOfSale is POSITIONAL — (ownerId, saleDate, usersById, heads,
  // changesByProfile). Handing it the context object as `usersById` makes
  // every lookup miss and reads everyone as Unassigned.
  const myTeamKey = useMemo(() => (profile?.id && users.length
    ? teamOfSale(profile.id, asOf, ctx.usersById, ctx.heads, ctx.changesByProfile)
    : null), [profile?.id, users, ctx, asOf])

  // A director, VP or admin sees the teams and drills in. Everyone else opens
  // straight onto their own team — there is nothing else for them to pick.
  const canSeeAll = isAdmin || profile?.role === 'director' || profile?.role === 'vp'
  const activeKey = scope || (canSeeAll ? null : myTeamKey)
  const team = activeKey ? perf?.teams.find(t => t.key === activeKey) : null

  const teamRows = useMemo(() => (perf?.teams || [])
    .filter(t => t.rows?.length || t.totals?.deals)
    .map(t => ({ ...t, ...t.totals }))
    .sort((a, b) => (b.revenue || 0) - (a.revenue || 0)), [perf])

  const repRows = useMemo(() => (team?.rows || [])
    // The same "has activity" rule the Dashboard's breakdown uses: appointment
    // work counts as activity, so a rep whose whole contribution in range was
    // appointments does not vanish from their own team.
    .filter(r => r.deals || r.leadCloses || r.revenue || r.commission || r.set || r.ran || r.closes)
    .filter(r => isAdmin || !r.ghost)
    .sort((a, b) => (b.revenue || 0) - (a.revenue || 0)), [team, isAdmin])

  const lastSaleOf = useMemo(() => {
    const m = {}
    for (const d of deals) {
      const owner = saleOwnerId(d)
      if (!owner || !d.sale_date) continue
      if (!m[owner] || d.sale_date > m[owner]) m[owner] = d.sale_date
    }
    return m
  }, [deals])

  if (loading) return <LoadingBlock />

  const title = team ? team.label : 'Teams'

  return (
    <div className="max-w-2xl mx-auto">
      <div className="flex items-center gap-2 mb-3">
        {team && canSeeAll && (
          <button onClick={() => { setScope(null); setOpenRep(null) }}
            className="flex items-center gap-1 text-[13px] font-semibold text-bank-fa hover:text-bank-tx min-h-[44px] md:min-h-0">
            <ChevronLeft size={14} />Teams
          </button>
        )}
        <h1 className="text-lg md:text-xl font-bold text-bank-tx">{title}</h1>
      </div>

      <DateRangeFilter from={range.from} to={range.to} preset={range.preset}
        onChange={(v) => { setRange(v); setOpenRep(null) }} className="mb-3" />

      {!team && teamRows.length > 0 && <TeamHead />}
      {!team && (
        teamRows.length === 0 ? <EmptyBlock>No team activity in this range.</EmptyBlock> :
        teamRows.map((t, i) => {
          const s = sides(t, true)
          return (
            <Row key={t.key} rank={i + 1} name={t.label} chevron="into"
              sub={`${s.ran} ran · ${s.closed} closed · ${pct(s.rate)}`}
              cols={{ ran: s.ran, closed: s.closed, rate: pct(s.rate), rateOf: `of ${s.ran} ${s.of}` }}
              value={fmt(t.revenue)}
              onClick={() => { setScope(t.key); setOpenRep(null) }} />
          )
        })
      )}

      {team && repRows.length > 0 && <TeamHead onRep />}
      {team && (
        repRows.length === 0 ? <EmptyBlock>No rep activity in this range.</EmptyBlock> :
        repRows.map((r, i) => {
          const s = sides(r, false)
          const open = openRep === r.id
          // Commission here is the rep's OWN share (setter + closer), which is
          // what buildPerformance returns — never plus overrides.
          const flags = teamFlags({
            repId: r.id, deals, todayISO: asOf, dataStartDate,
            closeRate: s.rate, prevCloseRate: r.prev ? sides(r.prev, false).rate : null,
            rosterStatus: r.rosterStatus,
          })
          return (
            <Row key={r.id} rank={i + 1} name={r.name} flags={flags} open={open}
              sub={`${s.ran} ran · ${s.closed} closed · ${pct(s.rate)}`}
              cols={{ ran: s.ran, closed: s.closed, rate: pct(s.rate), rateOf: `of ${s.ran} ${s.of}` }}
              value={fmt(r.revenue)}
              onClick={() => setOpenRep(open ? null : r.id)}>
              <div className="px-3.5 pb-3.5 pt-1" style={{ background: 'var(--bg)' }}>
                <div className="grid grid-cols-4 gap-3 py-3">
                  <Fig k="Set" v={r.set} />
                  <Fig k="Ran" v={s.ran} />
                  <Fig k="Closed" v={s.closed} />
                  <Fig k="Close" v={pct(s.rate)} sub={`of ${s.ran} ${s.of}`} />
                </div>
                <div className="grid grid-cols-3 gap-3 py-3 border-t border-bank-line">
                  <Fig k="Revenue" v={fmt(r.revenue)} />
                  <Fig k="Commission" v={fmt(r.commission)} />
                  <Fig k="Last sale" v={shortDay(lastSaleOf[r.id])} />
                </div>
                {flags.length > 0 && (
                  <div className="border-t border-bank-line pt-3 space-y-1">
                    {/* ONE LINE OF FACT with a number in it, never a paragraph
                        (per Keaton: "I dont want the red description"). */}
                    {flags.map(f => (
                      <p key={f.key} className="text-[12.5px] text-bank-mu">
                        <span className="mr-1.5">{f.icon}</span>{f.line}
                      </p>
                    ))}
                  </div>
                )}
                <div className="flex gap-2 pt-3">
                  <Link to={`/deals?rep=${r.id}`}
                    className="flex-1 text-center px-3 py-2 min-h-[44px] md:min-h-0 flex items-center justify-center rounded-lg text-[13px] font-semibold text-bank-mu hover:text-bank-tx transition-colors"
                    style={SURFACE.raise}>Deals</Link>
                  <Link to={`/leads?rep=${r.id}`}
                    className="flex-1 text-center px-3 py-2 min-h-[44px] md:min-h-0 flex items-center justify-center rounded-lg text-[13px] font-semibold text-bank-mu hover:text-bank-tx transition-colors"
                    style={SURFACE.raise}>Appointments</Link>
                </div>
              </div>
            </Row>
          )
        })
      )}
    </div>
  )
}
