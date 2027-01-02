import { useState, useMemo, useRef, useEffect } from 'react'
import { ChevronUp, ChevronDown, Minus, Trophy, Copy, Check } from 'lucide-react'
import {
  COUNTED_AS, metricField, clubFor, nextClub,
  splitStandings, neighbourhood, standingsGaps, rankMovement,
  clubCrossings, recentCloses, recentlyHappened, rankPasses,
} from '../utils/standings'
import { shiftDay } from '../utils/competition'
import { PRESETS_BY_KEY } from '../utils/dateRanges'
import { fmt } from '../utils/commission'
import { salesRole } from '../utils/salesRole'
import { Card, Pill, PillGroup, SecondaryButton, SURFACE, plural } from './ui'
import RangeButton from './RangeButton'
import { copyTable } from '../lib/clipboard'

// The running standings board — the permanent company-wide scoreboard at the
// top of the Dashboard.
//
// Design: docs/superpowers/specs/2026-12-30-dashboard-leaderboard-design.md
//
// PRESENTATIONAL. Every rule lives in utils/standings.js; this file decides
// nothing about who is where. There is deliberately NO `scope` prop: the board
// is company-wide permanently (per Keaton, "standings stay company wide"), so
// it must not be able to accept a scope and drift into following the page's
// drill.
//
// There is also no sorting and no Commission column, per Keaton: "the goal of
// this isnt money, its competition". Both live on the existing Rep Leaderboard
// in the breakdown card below, which this does not touch.

const GOLD = 'var(--gold-tx)'

// Day-grained, because `sale_date` is a DATE column with no clock on it — an
// hours-ago figure would be invented.
function agoLabel(day, todayISO) {
  if (!day || !todayISO) return ''
  if (day === todayISO) return 'today'
  const [y1, m1, d1] = todayISO.split('-').map(Number)
  const [y2, m2, d2] = day.split('-').map(Number)
  const days = Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86400000)
  if (days === 1) return 'yesterday'
  if (days > 1) return `${days} days ago`
  return ''
}

function Move({ m }) {
  if (!m || !m.delta) return <Minus size={12} className="text-bank-fa" aria-label="no change" />
  const up = m.delta > 0
  const Icon = up ? ChevronUp : ChevronDown
  return (
    <span className="inline-flex items-center gap-0.5 tabular-nums"
      style={{ color: up ? 'var(--pos)' : 'var(--neg)' }}
      aria-label={`${up ? 'up' : 'down'} ${Math.abs(m.delta)}`}>
      <Icon size={13} />{Math.abs(m.delta)}
    </span>
  )
}

function ClubChip({ club }) {
  if (!club) return <span className="text-bank-fa text-[12px]">—</span>
  return (
    <span className="inline-block px-2 py-0.5 rounded-md text-[12px] font-bold whitespace-nowrap"
      style={{ color: GOLD, background: 'rgba(191,164,108,0.10)', border: '1px solid rgba(191,164,108,0.35)' }}>
      {club.name}
    </span>
  )
}

// Short labels below `sm`. "Total revenue" and "Set & self-gen" set side by
// side are wider than a 390px screen, which is why the two groups each took a
// full row of their own.
const SHORT = { total: 'Total', own: 'Self-gen' }

// "$300k Club" is the admin's own label and reads right in a column headed
// Club. On a one-line phone row the word is redundant — every chip in that
// slot is a club — and it costs ~26px of the name's width. Display-only and
// PHONE-ONLY: the desktop table, the gap lines and the export keep the name
// exactly as it was typed.
const shortClub = (name) => String(name || '').replace(/\s+club$/i, '')

// THE TWO FIXED COLUMNS ARE MEASURED, never constants. Club names are
// admin-typed and the money grows with the year, so a hard-coded width is
// only ever right for the values it was calibrated on.
//
// A hidden span carrying the cell's OWN classes cannot drift from the cell,
// and — unlike `canvas.measureText` — it honours `tabular-nums`, whose digits
// are WIDER than the proportional ones canvas reports. That exact mismatch
// clipped a figure on the Competitions board, so one mechanism is used here
// for both columns rather than two with a subtlety to remember.
const CLUB_CLS = 'text-[10.5px] font-bold whitespace-nowrap'
const MONEY_CLS = 'tabular-nums text-[16.5px] font-bold whitespace-nowrap'

function probeWidth(texts, className) {
  const list = (texts || []).map(t => String(t ?? '')).filter(Boolean)
  if (!list.length) return 0
  let w = 0
  try {
    const el = (probeWidth._el ||= (() => {
      const n = document.createElement('span')
      n.setAttribute('aria-hidden', 'true')
      n.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;white-space:nowrap'
      document.body.appendChild(n)
      return n
    })())
    el.className = className
    for (const t of list) { el.textContent = t; w = Math.max(w, el.getBoundingClientRect().width) }
    el.textContent = ''   // leave nothing stray in the document
  } catch { w = 0 }
  // No DOM (tests, SSR): estimate from length, erring wide.
  if (!w) w = list.reduce((m, t) => Math.max(m, t.length), 3) * 8
  return Math.ceil(w) + 2
}

const EDGE_FADE = 'linear-gradient(to right, transparent 0, #000 14px, #000 calc(100% - 14px), transparent 100%)'

const SEC = 'px-2 pt-3 pb-1 text-[11px] font-semibold text-bank-fa'

const TH = 'text-[11px] font-semibold text-bank-fa uppercase tracking-wide px-2 py-1.5 whitespace-nowrap'
const TD = 'px-2 py-2 text-[13px] whitespace-nowrap'

// The spec names three ranges for this board — "This Month / This Quarter /
// This Year, plus a custom from/to" — not the page's full preset row. A club
// is defined against a period, so offering Last Week here would offer a range
// no ladder can answer for.
const BOARD_PRESETS = ['mtd', 'this_quarter', 'ytd'].map(k => PRESETS_BY_KEY[k]).filter(Boolean)

export default function StandingsBoard({
  rows = [], prevRows = [], snapshots = [], deals = [], usersById,
  // No `isAdmin`: `leaderboard()` already drops ghost reps for non-admins
  // upstream, and the Copy export drops them for EVERYONE (a ghost never
  // leaves the building). An unused prop here would read as a gate that isn't.
  ladder = [], meId = null, todayISO = '',
  range = {}, onRangeChange, counted = 'total', onCountedChange,
  periodLabel = '', className = '',
}) {
  const [view, setView] = useState('me')
  // "if you just want to see your self-gen / set numbers against other closers
  // or setters that filter exists" — Keaton. Same rule as the existing
  // leaderboard's pills: STRICT equality, so a rep with no sales role set
  // shows under All only. `isSetterRole` answers a different question (it
  // treats unset as both) and would put everyone in every bucket.
  const [role, setRole] = useState('all')
  const [copied, setCopied] = useState(false)
  // ONE ROW OPEN AT A TIME. Letting several expand turns the panel back into
  // the three-line-per-rep wall this replaced; a single id also means tapping
  // a second rep closes the first with no bookkeeping.
  const [openRep, setOpenRep] = useState(null)
  // The ticker only revolves when the chips actually OVERFLOW. On a wide
  // screen with two of them, animating would scroll real content off and
  // leave a moving gap — motion for its own sake.
  const boxRef = useRef(null)
  const trackRef = useRef(null)
  const [roll, setRoll] = useState(null)
  const field = metricField(counted)
  const userOf = (id) => (usersById instanceof Map ? usersById.get(id) : usersById?.[id])

  // Filtered BEFORE the split, so a setters-only board ranks setters against
  // setters — which is the whole point of the filter. Club membership is a
  // threshold on your own revenue, so it is unaffected either way.
  const board = useMemo(
    () => role === 'all' ? rows : rows.filter(r => salesRole(userOf(r.id)?.sales_role) === role),
    [rows, role, usersById])
  const prevBoard = useMemo(
    () => role === 'all' ? prevRows : prevRows.filter(r => salesRole(userOf(r.id)?.sales_role) === role),
    [prevRows, role, usersById])
  const moneyLabel = (COUNTED_AS.find(c => c.key === counted) || COUNTED_AS[0]).label

  const { ranked, chasing } = useMemo(
    () => splitStandings(board, ladder, field), [board, ladder, field])
  const hood = useMemo(() => neighbourhood(ranked, meId), [ranked, meId])
  const gaps = useMemo(() => standingsGaps(ranked, meId, field, ladder), [ranked, meId, field, ladder])
  const moves = useMemo(() => rankMovement(board, prevBoard, field), [board, prevBoard, field])
  // "Recently" means the last week, not the whole board range — on a YTD
  // board an unbounded lookback surfaces "47 days ago" under a strip whose
  // entire job is to say what just happened.
  const since = todayISO ? shiftDay(todayISO, -7) : range.from
  const strip = useMemo(() => recentlyHappened({
    crossings: clubCrossings(snapshots, ladder, field),
    passes: rankPasses(snapshots, field),
    closes: recentCloses(deals, usersById, {
      from: since && range.from && since > range.from ? since : range.from,
      to: range.to, limit: 5,
    }),
  }), [snapshots, ladder, field, deals, usersById, range.from, range.to, since])

  // With no ladder configured there are no clubs to show and nothing to chase,
  // so the Club column and the chasing heading both have to say something else
  // — otherwise a live database on day one reads as a board full of dashes
  // under a heading naming a milestone that does not exist.
  const hasClubs = ladder.length > 0
  const clubW = useMemo(
    () => (hasClubs ? probeWidth(ladder.map(r => shortClub(r?.name)), CLUB_CLS) : 0),
    [hasClubs, ladder])
  // PINNED FROM BOTH SIDES. With only the club fixed, a wider figure on one
  // row pushed the club left by the difference — measured 200 against 210 —
  // because the name absorbs the slack and everything after it floats off the
  // right edge. Fixing the money too is what makes the club column straight.
  const moneyW = useMemo(
    () => probeWidth(rows.map(r => fmt(r[field])), MONEY_CLS),
    [rows, field])
  const colCount = hasClubs ? 8 : 7

  // "Around me" is only an option when the viewer is actually on the board.
  const canMe = Boolean(hood)
  const hoodCount = hood ? hood.leaders.length + hood.rows.length : 0
  const showing = canMe && view === 'me' ? 'me' : 'all'

  async function onCopy() {
    // No commission column — the board has none, and a paste that quietly
    // reintroduces pay undoes the point one screen later.
    const cols = ['#', 'Rep', 'Club', 'Set Deals', 'Self-Gen', 'Leads Closed', moneyLabel]
    const body = ranked.filter(r => !r.ghost).map((r, i) =>
      [i + 1, r.name, clubFor(Number(r[field]) || 0, ladder)?.name || '', r.setForOthers, r.selfGen, r.leadCloses, fmt(r[field])])
    if (await copyTable(cols, body, { rightFrom: 3 })) {
      setCopied(true); setTimeout(() => setCopied(false), 1800)
    }
  }

  const Row = ({ r, rank, mine }) => (
    <tr data-rep={r.id} data-me={mine || undefined} className={mine ? 'font-bold' : ''}
      style={mine ? { background: 'rgba(191,164,108,0.08)' } : undefined}>
      <td className={`${TD} tabular-nums text-bank-fa w-10`}>{rank}</td>
      <td className={`${TD} text-bank-tx`} style={mine ? { color: GOLD } : undefined}>
        {r.name}{mine && <span className="ml-1.5 text-[11px] font-bold" style={{ color: GOLD }}>you</span>}
      </td>
      {hasClubs && <td className={TD}><ClubChip club={clubFor(Number(r[field]) || 0, ladder)} /></td>}
      <td className={`${TD} w-14`}><Move m={moves.get(r.id)} /></td>
      <td className={`${TD} tabular-nums text-bank-mu text-right`}>{r.setForOthers ?? 0}</td>
      <td className={`${TD} tabular-nums text-bank-mu text-right`}>{r.selfGen ?? 0}</td>
      <td className={`${TD} tabular-nums text-bank-mu text-right`}>{r.leadCloses ?? 0}</td>
      <td className={`${TD} tabular-nums text-bank-tx text-right font-semibold`}>{fmt(r[field])}</td>
    </tr>
  )

  // Measure the ONE-SET width (the track holds two sets once it is rolling,
  // so divide) and roll only when it does not fit. Duration scales with the
  // width, which keeps the SPEED constant whether there are two chips or ten.
  useEffect(() => {
    const box = boxRef.current, track = trackRef.current
    if (!box || !track) { setRoll(null); return }
    const measure = () => {
      const one = track.scrollWidth / (track.classList.contains('tt-ticker') ? 2 : 1)
      setRoll(one > box.clientWidth + 4 ? `${Math.max(20, Math.round((one / 1000) * 18))}s` : null)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [strip])

  // PHONE ROWS. The table needs 640px, so below `md` every column from Set
  // Deals rightwards — including the money, the one figure this board exists
  // to show — sat outside the scroller with nothing on screen saying so. A
  // number you have to swipe sideways to find is worse than a smaller one.
  // Same answer the Deals page already gives: cards on a phone, table above.
  // PHONE ROWS. The table needs 640px, so below `lg` every column from Set
  // Deals rightwards — including the money, the one figure this board exists
  // to show — sat outside the scroller with nothing on screen saying so.
  //
  // ONE LINE PER REP, THE BREAKDOWN BEHIND A TAP (per Keaton: "hide the
  // individual stats behind a click when on a phone"). The club pill and the
  // counts could not share a line at 390px, so `flex-wrap` broke them apart
  // and a rep cost THREE lines — six reps filled the screen. The club is now
  // plain gold text on the name line and the counts are one tap away, which
  // is 68px per rep down to 44.
  const PhoneRow = ({ r, rank, mine }) => {
    const club = hasClubs ? clubFor(Number(r[field]) || 0, ladder) : null
    const m = moves.get(r.id)
    const open = openRep === r.id
    return (
      <div data-rep={r.id} data-me={mine || undefined} className="rounded-lg"
        style={mine ? { background: 'rgba(191,164,108,0.09)' } : undefined}>
        <button type="button" aria-expanded={open} aria-label={`${r.name}, ${fmt(r[field])}`}
          onClick={() => setOpenRep(open ? null : r.id)}
          className="w-full text-left flex items-center gap-1.5 px-2 py-1.5 min-h-[44px]">
          <span className="tabular-nums text-bank-fa text-[13px] w-5 shrink-0">{rank}</span>
          <span data-name className={`text-[13.5px] flex-1 min-w-0 truncate ${mine ? 'font-semibold' : 'text-bank-mu'}`}
            style={mine ? { color: GOLD } : undefined}>
            {r.name}{mine && <span className="ml-1.5 text-[11px] font-bold" style={{ color: GOLD }}>you</span>}
          </span>
          {hasClubs && (
            <span data-club className={`${CLUB_CLS} shrink-0 overflow-hidden`}
              style={{ color: GOLD, opacity: 0.85, width: clubW }}>
              {club ? shortClub(club.name) : ''}
            </span>
          )}
          <span data-money className={`${MONEY_CLS} shrink-0 text-right`}
            style={{ width: moneyW, color: mine || rank === 1 ? GOLD : undefined }}>
            {fmt(r[field])}
          </span>
          {/* ALWAYS RENDERED, never conditional: a control that appears on
              some rows only makes the money column jitter down the list —
              the fault already fixed once on the Deals page. */}
          <ChevronDown size={12} aria-hidden
            className={`shrink-0 text-bank-fa transition-transform ${open ? 'rotate-180' : ''}`}
            style={{ opacity: 0.55 }} />
        </button>
        {open && (
          <div className="px-2.5 pb-2 pl-9 flex items-center gap-2 flex-wrap text-[11.5px]">
            {m && m.delta !== 0 && <Move m={m} />}
            {/* "set deals", never bare "set" — Set means APPOINTMENTS on the
                funnel further down this same page. */}
            <span className="text-bank-fa">
              {plural(r.setForOthers ?? 0, 'set deal')} · {r.selfGen ?? 0} self-gen · {plural(r.leadCloses ?? 0, 'lead')} closed
            </span>
          </div>
        )}
      </div>
    )
  }

  // A GROUP, not a card: this board is already inside one, so the panels use
  // the nested-surface tone and the GAP BETWEEN THEM is the separation. That
  // is what replaced the rules — per Keaton, "these white lines and then the
  // '10 inbetween' separation i don't like".
  const Panel = ({ label, children }) => (
    <div data-standings-panel className="rounded-xl mb-2 last:mb-0 py-1"
      style={{ background: 'var(--raise)' }}>
      {label && (
        <p className="px-3 pt-1.5 pb-1 text-[10.5px] font-bold uppercase tracking-wider text-bank-fa">
          {label}
        </p>
      )}
      {children}
    </div>
  )

  // NO COUNT ON THE HEADING. "· 10 reps between ·" was replaced by
  // "Around you · 10 reps above" and Keaton rejected that too. THE RANK
  // JUMPING 3 → 14 ALREADY SAYS IT: a number that goes from 3 to 14 states
  // the gap and its size without a sentence, so the heading is just a name.
  const hoodLabel = 'Around you'

  const rankOf = (id) => ranked.findIndex(r => r.id === id) + 1

  return (
    <Card className={`space-y-3 ${className}`} data-standings-board>
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h2 className="text-[20px] md:text-[24px] font-bold text-bank-tx flex items-center gap-2">
            <Trophy size={18} style={{ color: GOLD }} /> Standings
          </h2>
          <p className="text-[13px] text-bank-mu mt-0.5">
            {role === 'all' ? 'Everyone' : role === 'setter' ? 'Setters' : 'Closers'}, company-wide{periodLabel ? ` · ${periodLabel}` : ''}
          </p>
        </div>
        {/* Laptop: range + metric sit top-right, as before. */}
        <div className="hidden sm:flex items-center gap-2 flex-wrap">
          <RangeButton presets={BOARD_PRESETS} value={range} onChange={onRangeChange} label="Standings range" />
          <PillGroup>
            {COUNTED_AS.map(c => (
              <Pill key={c.key} active={counted === c.key} onClick={() => onCountedChange?.(c.key)}>
                {c.label}
              </Pill>
            ))}
          </PillGroup>
        </div>
      </div>

      {/* PHONE: every control on ONE line. Two full-width pill blocks stacked
          above each other took a third of the screen before a single name was
          visible — per Keaton, "the toggle filter buttons are also way too big
          on the phone screen version… tucked away somehow but still obvious".
          Tucked means narrower, not hidden: all three stay on screen and
          keep a 44px touch target. */}
      <div className="flex sm:hidden items-center gap-1.5 text-[12px]">
        <RangeButton presets={BOARD_PRESETS} value={range} onChange={onRangeChange} label="Standings range"
          className="!px-2 !gap-1" />
        <PillGroup className="!p-0.5">
          {COUNTED_AS.map(c => (
            <Pill key={c.key} active={counted === c.key} onClick={() => onCountedChange?.(c.key)}
              className="!px-2 !text-[12px]">
              {SHORT[c.key] || c.label}
            </Pill>
          ))}
        </PillGroup>
      </div>

      {/* Recently happened */}
      {strip.length > 0 && (
        <div data-recent className="tt-ticker-box">
          <p className="text-[12px] text-bank-fa mb-1.5">Recently happened</p>
          {/* ONE LINE, SLOWLY REVOLVING, and still swipeable by hand. The
              track carries the chips TWICE and translates exactly -50%, so
              the loop is seamless instead of snapping back; the clone is
              aria-hidden so a screen reader hears each item once. It pauses
              on hover, focus and while a finger is down. Four chips wrapped
              onto four rows at 390px and pushed the board most of a screen
              down — per Keaton, "the shout outs up top here in the mobile
              view is horrible". */}
          <div ref={boxRef} className="overflow-x-auto -mx-1 px-1 pb-1"
      style={{
        scrollbarWidth: 'none',
        // Only while it actually rolls: a static strip has no cut edge to
        // soften, and fading the first chip then would just look faulty.
        ...(roll ? { maskImage: EDGE_FADE, WebkitMaskImage: EDGE_FADE } : null),
      }}>
            <div ref={trackRef}
              className={`flex gap-2 w-max ${roll ? 'tt-ticker' : ''}`}
              style={roll ? { '--tt-ticker-dur': roll } : undefined}>
              {(roll ? [false, true] : [false]).map(clone => (
                <div key={String(clone)} className="flex gap-2" aria-hidden={clone || undefined}>
                  {strip.map((e, i) => (
                    <span key={i} className="text-[12px] px-2 py-1 rounded-lg text-bank-mu shrink-0 whitespace-nowrap"
                      style={SURFACE.raise}>
                      <span className="text-bank-tx font-semibold">{e.who || 'Someone'}</span>
                      {e.kind === 'club' ? <> joined the <span style={{ color: GOLD }}>{e.what}</span></>
                        : e.kind === 'pass' ? <> passed {e.what}</>
                        : <> closed {e.what}</>}
                      <span className="text-bank-fa"> · {agoLabel(e.day, todayISO)}</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {ranked.length === 0 ? (
        <p className="text-[13px] text-bank-fa py-4">
          {role === 'all' ? 'No sales in this range yet.'
            : `No ${role === 'setter' ? 'setters' : 'closers'} with sales in this range.`}
        </p>
      ) : (
        <>
        {/* Phone: two panels with a gap between them, and NO RULES anywhere.
            `divide-y` used to draw a line between every row AND under each
            heading, which is what made the list read as a table. */}
        <div className="lg:hidden">
          {showing === 'all'
            ? <Panel>{ranked.map((r, i) => <PhoneRow key={r.id} r={r} rank={i + 1} mine={r.id === meId} />)}</Panel>
            : <>
                <Panel label={hood.rows.length > 0 ? 'Leaders' : null}>
                  {hood.leaders.map((r, i) => <PhoneRow key={r.id} r={r} rank={i + 1} mine={r.id === meId} />)}
                </Panel>
                {hood.rows.length > 0 && (
                  <Panel label={hoodLabel}>
                    {hood.rows.map(r => <PhoneRow key={r.id} r={r} rank={rankOf(r.id)} mine={r.id === meId} />)}
                  </Panel>
                )}
              </>}
        </div>
        <div className="hidden lg:block overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                <th className={`${TH} text-left`}>#</th>
                <th className={`${TH} text-left`}>Rep</th>
                {hasClubs && <th className={`${TH} text-left`}>Club</th>}
                <th className={`${TH} text-left`}>Move</th>
                <th className={`${TH} text-right`}>Set Deals</th>
                <th className={`${TH} text-right`}>Self-Gen</th>
                <th className={`${TH} text-right`}>Leads Closed</th>
                <th className={`${TH} text-right`}>{moneyLabel}</th>
              </tr>
            </thead>
            <tbody>
              {showing === 'all'
                ? ranked.map((r, i) => <Row key={r.id} r={r} rank={i + 1} mine={r.id === meId} />)
                : <>
                    {hood.rows.length > 0 && (
                      <tr><td colSpan={colCount} className={SEC}>Leaders</td></tr>)}
                    {hood.leaders.map((r, i) => <Row key={r.id} r={r} rank={i + 1} mine={r.id === meId} />)}
                    {hood.rows.length > 0 && (
                      <tr><td colSpan={colCount} className={SEC}>{hoodLabel}</td></tr>)}
                    {hood.rows.map(r => <Row key={r.id} r={r} rank={rankOf(r.id)} mine={r.id === meId} />)}
                  </>}
            </tbody>
          </table>
        </div>
        </>
      )}

      {/* The viewer's three gaps. A zero gap is "level with", never "$0.00 behind". */}
      {gaps && showing === 'me' && (
        <div className="flex gap-x-4 gap-y-1 flex-wrap text-[13px]" data-gaps>
          {gaps.above && (
            <span className="text-bank-mu">
              {gaps.level && gaps.toPass === 0
                ? <>Level with <span className="text-bank-tx font-semibold">{gaps.above.name}</span></>
                : <><span className="text-bank-tx font-semibold">{fmt(gaps.toPass)}</span> to pass {gaps.above.name}</>}
            </span>
          )}
          {gaps.below && (
            <span className="text-bank-mu">
              {gaps.behindBy === 0
                ? <><span className="text-bank-tx font-semibold">{gaps.below.name}</span> is level with you</>
                : <><span className="text-bank-tx font-semibold">{fmt(gaps.behindBy)}</span> ahead of {gaps.below.name}</>}
            </span>
          )}
          {gaps.toClub != null && (
            <span className="text-bank-mu">
              <span className="font-semibold" style={{ color: GOLD }}>{fmt(gaps.toClub)}</span>
              {' '}to {nextClub(Number(gaps.me?.[field]) || 0, ladder)?.name}
            </span>
          )}
        </div>
      )}

      {/* EXPAND, not a toggle. Around me is the default and the common case, so
          a two-state PillGroup spent a full control's worth of space telling
          everyone about a view most of them never pick. This is one quiet
          button that only appears when there is genuinely more to see — and it
          sits UNDER the rows, where what it expands actually is. */}
      {canMe && ranked.length > hoodCount && (
        <div>
          <button
            type="button"
            data-expand
            onClick={() => setView(showing === 'me' ? 'all' : 'me')}
            className="inline-flex items-center gap-1 text-[12px] text-bank-mu hover:text-bank-tx transition min-h-[44px] sm:min-h-0 sm:py-0.5"
          >
            {showing === 'me'
              ? <><ChevronDown size={13} /> Show all {ranked.length}</>
              : <><ChevronUp size={13} /> Back to around me</>}
          </button>
        </div>
      )}

      {/* Chasing their first club — no order, no ranks, never a bottom-N. */}
      {chasing.length > 0 && (
        <div className="pt-1" data-chasing style={{ borderTop: '1px solid var(--line)' }}>
          <p className="text-[12px] text-bank-fa mb-1.5 mt-2">
            {hasClubs ? 'Chasing their first club' : 'Everyone else'} · no order
          </p>
          <div className="flex gap-1.5 flex-wrap">
            {chasing.map(r => (
              <span key={r.id} className={`text-[12px] px-2 py-1 rounded-lg ${r.id === meId ? 'font-bold' : ''}`}
                style={r.id === meId
                  ? { ...SURFACE.raise, color: GOLD }
                  : { ...SURFACE.raise, color: 'var(--mu)' }}>
                {/* The gap shows on YOUR chip only. Printing everyone's lets a
                    reader sort the group by eye, which is the bottom-N again. */}
                {r.name}{r.id === meId && r.toGo != null && <span className="text-bank-fa"> · {fmt(r.toGo)} to go</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 pt-1 flex-wrap">
        {/* Setters against setters, closers against closers. */}
        <PillGroup className="!p-0.5">
          {[['all', 'All'], ['setter', 'Setters'], ['closer', 'Closers']].map(([k, lbl]) => (
            <Pill key={k} active={role === k} onClick={() => setRole(k)} className="!px-2.5 !text-[12px]">{lbl}</Pill>
          ))}
        </PillGroup>
        <SecondaryButton onClick={onCopy} compact className="ml-auto">
          {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy table</>}
        </SecondaryButton>
      </div>
    </Card>
  )
}
