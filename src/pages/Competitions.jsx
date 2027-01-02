import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Trophy, Plus, Pencil, Trash2, ChevronDown, Download, Copy, Check, Ban, Gift,
  Image as ImageIcon, Maximize2, X, Pin, PinOff, ArrowUp, ArrowDown, Clock,
  BookOpen, History, Crown, Medal, Swords,
} from 'lucide-react'
import { format } from 'date-fns'
import { toPng, toBlob } from 'html-to-image'
import { useAuth } from '../contexts/AuthContext'
import { fetchCompetitions, fetchCompanyDeals, fetchUsers, fetchTeamChanges, fetchLeads, insertCompetition, updateCompetition, deleteCompetition, updateDeal, respondToCallout, approveCallout } from '../lib/db'
import { copyTable } from '../lib/clipboard'
import {
  competitionStandings, competitionStatus, competitionEntryDeals,
  compRounds, roundStatus, roundStandings, roundWinner,
  typeLabel, metricLabel, creditLabel, fmtScore, perRepComp,
  isLocker, compTiers, compCountdown, standingsMovement, compPace, myEntryMatcher,
  isOrgGoal, orgContributors, compDateRange, isRateMetric, rateSub,
  exclusionFacts, myExcludedDeals,
  wonRaces, recentWins, winsBoard, raceLabel, winnerNames, shiftDay,
  compPrizes, prizeForRank, placeLabel, prizeBoundaryTies,
  buildBracket,
} from '../utils/competition'
import {
  isCallout, calloutState, calloutIsRunning, calloutsAwaitingMe,
  calloutsAwaitingApproval, calloutLine,
} from '../utils/callout'
import { clubLadder, clubProgress, clubLadderView, activeEntrants } from '../utils/standings'
import { buildPerformance } from '../utils/perfSummary'
import { leaderboard, COMPANY } from '../utils/scorecard'
import { headIdSet, teamKeyFor, buildChangesByProfile } from '../utils/team'
import { fmt } from '../utils/commission'
import { buildRecordBook, personalBestWatch, pbPeriodKey, pbPeriodLabel, PB_PERIODS } from '../utils/records'
import { onClickUnlessSelecting } from '../utils/selection'
import { useSettings } from '../contexts/SettingsContext'
import CompetitionModal from '../components/CompetitionModal'
import CalloutModal from '../components/CalloutModal'
import BracketBoard from '../components/BracketBoard'
import { toast } from '../lib/toast'
import { confirmDialog, promptDialog } from '../lib/dialog'
import { MyLocker, LockerGrid } from '../components/PrizeLocker'
import { SURFACE, GOLD_WASH, Card, Pill, PillGroup, PrimaryButton, SecondaryButton, IconButton, LoadingBlock, EmptyBlock } from '../components/ui'

// LOCAL date, never UTC — .toISOString() flips to tomorrow at 5pm Arizona,
// which ended rounds/comps 7 hours early.
const todayISO = () => format(new Date(), 'yyyy-MM-dd')
// A plain date column rendered as a day. NOON, not midnight: `new Date('2027-
// 03-31')` is UTC midnight and prints as the 30th in Arizona.
const fmtDay = (d) => d ? format(new Date(d + 'T12:00:00'), 'MMM d') : '—'
const fmtRange = (a, b) => {
  const f = (d) => d ? format(new Date(d + 'T12:00:00'), 'MMM d') : null
  if (!a && !b) return 'No date range'
  if (a && b) return `${f(a)} – ${f(b)}`
  return a ? `From ${f(a)}` : `Through ${f(b)}`
}
// Status tones on the palette; the label is always printed beside the colour.
const STATUS = {
  active:   { label: 'Active',   color: '#a9c4b2' },
  upcoming: { label: 'Upcoming', color: '#d2a074' },
  ended:    { label: 'Ended',    color: '#8c8a84' },
}
// Medals are emoji; the rank number itself stays neutral (gold is the viewer's own score).
const RANK_COLOR = { 1: '#ede7da', 2: '#a19e97', 3: '#a19e97' }
const POS = 'var(--pos)', WARN = 'var(--warn)', NEG = 'var(--neg)'
const WELL = { ...SURFACE.well, borderRadius: 12 }

const initialsOf = (name) => String(name || '').trim().split(/\s+/).slice(0, 2)
  .map(w => w[0] || '').join('').toUpperCase() || '?'

// ── The two figures at the end of a standings row ─────────────────────────
// ONE rule, used by the renderer AND by the width measurement below, so the
// column can never be sized from a string the row does not print.
function scoreParts(e, comp) {
  const perRep = perRepComp(comp)
  const primary = fmtScore(e.score, comp.metric, perRep)
  let sub = ''
  if (perRep) {
    if (!e.manual) sub = `${fmtScore(e.total, comp.metric)} ÷ ${e.count} rep${e.count === 1 ? '' : 's'}`
  } else if (isRateMetric(comp.metric)) {
    // A rate's second figure is the counts behind it, never money.
    sub = rateSub(e, comp)
  } else if (comp.metric === 'deals' && e.revenue > 0) {
    sub = fmt(e.revenue)
  }
  return { primary, sub }
}

// THE TRAILING FIGURES ARE COLUMNS, not whatever width each row's own text
// happens to need (per Keaton: "I like symmetry… i want those to be in
// line"). Laid out by content, "1 deal · $6,768.88" and "0.5 deals ·
// $1,997.68" start at different x on every row, so nothing down the board
// lines up.
//
// Widths are MEASURED from the real strings in THIS card, because a
// per-character constant is only ever right for the characters it was
// calibrated on and these cells mix digits with words ("deals", "÷ 4 reps").
//
// MEASURED THROUGH THE REAL LAYOUT, not `canvas.measureText` — which is what
// Payroll's status column uses and is wrong here. Canvas has no
// `font-variant-numeric`, so it reports PROPORTIONAL digit widths while these
// cells render `tabular-nums`, whose digits are wider: "· $10,400.00" measured
// 79px and rendered 82, clipping the last glyph at every window size. A hidden
// probe span carrying the cell's own classes cannot drift from the cell.
let _probe = null
function probeWidth(text, className, style) {
  if (typeof document === 'undefined' || !document.body) return String(text).length * 8  // tests: err wide
  if (!_probe) {
    _probe = document.createElement('span')
    _probe.setAttribute('aria-hidden', 'true')
    Object.assign(_probe.style, {
      position: 'absolute', left: '-9999px', top: '0',
      visibility: 'hidden', whiteSpace: 'nowrap', pointerEvents: 'none',
    })
    document.body.appendChild(_probe)
  }
  _probe.className = className || ''
  _probe.style.fontSize = style?.fontSize ?? ''
  _probe.style.fontWeight = style?.fontWeight ?? ''
  _probe.textContent = String(text)
  const w = _probe.getBoundingClientRect().width
  _probe.textContent = ''   // leave no stray text in the document
  return w
}
const LIVE_SCORE = { className: 'text-[13px] font-bold tabular-nums' }
const LIVE_SUB   = { className: 'text-[13px] tabular-nums' }
// THE COLUMNS ARE LEFT-ALIGNED, not right (per Keaton: "the 0.5 deals and 1
// deal dont start in the same place"). Right-aligned, a fixed-width column
// lines up the BOX while the text inside still begins wherever its own length
// puts it — and on a deals contest neither end matches, because "1 deal" and
// "0.5 deals" differ in the number AND the word. Left-aligned, every figure
// starts on one x and the "· $…" beside it does too.
//
// Returned as a MINIMUM, never a fixed width. If a web font lands after the
// measurement, or a value turns out a pixel wider than probed, the cell grows
// and that one row sits slightly out of line — which is recoverable. A fixed
// width would clip the figure instead, and a truncated number is worse than
// no number.
function scoreCols(standings, comp, scoreDesc = LIVE_SCORE, subDesc = LIVE_SUB) {
  let score = 0, sub = 0
  for (const e of standings) {
    const p = scoreParts(e, comp)
    score = Math.max(score, probeWidth(p.primary, scoreDesc.className, scoreDesc.style))
    if (p.sub) sub = Math.max(sub, probeWidth(`· ${p.sub}`, subDesc.className, subDesc.style))
  }
  return { score: Math.ceil(score) + 1, sub: sub ? Math.ceil(sub) + 1 : 0 }
}

// ── Movement: places gained or lost since last week ───────────────────────
// The arrow is what makes a board read as a race instead of a table. The
// engine only returns an entry when the comparison is honest, so "no arrow"
// and "flat" are different things and look different.
function Movement({ move, size = 12 }) {
  if (!move) return null
  const { delta } = move
  if (!delta) {
    return <span className="text-bank-fa tabular-nums" style={{ fontSize: size }} title="Same place as last week">—</span>
  }
  const up = delta > 0
  const Icon = up ? ArrowUp : ArrowDown
  const n = Math.abs(delta)
  return (
    <span className="inline-flex items-center gap-[1px] font-bold tabular-nums whitespace-nowrap"
      style={{ fontSize: size, color: up ? POS : NEG }}
      title={`${up ? 'Up' : 'Down'} ${n} ${n === 1 ? 'place' : 'places'} since last week — was #${move.prevRank}`}>
      <Icon size={size - 1} strokeWidth={3} />{n}
    </span>
  )
}

// ── Countdown ─────────────────────────────────────────────────────────────
// A date range says when a contest ends; it does not say how long is left,
// which is the thing that makes anyone move. `days: 0` is the LAST DAY — the
// most urgent state of all, so it must never render as "over".
function Countdown({ comp, big = false }) {
  const c = compCountdown(comp, todayISO())
  if (!c) return null
  const last = c.kind === 'left' && c.days === 0
  const label = c.kind === 'until'
    ? (c.days === 0 ? 'starts today' : c.days === 1 ? 'day to go' : 'days to go')
    : last ? 'last day' : c.days === 1 ? 'day left' : 'days left'
  const tone = last ? WARN : 'var(--gold-tx)'
  if (!big) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold whitespace-nowrap" style={{ color: tone }}>
        <Clock size={12} />{last ? 'Last day' : `${c.days} ${label}`}
      </span>
    )
  }
  return (
    <div className="px-4 py-2 rounded-xl text-center flex-shrink-0" style={{ ...SURFACE.raise, minWidth: 104 }}>
      {last ? (
        <div className="text-[19px] font-extrabold leading-tight" style={{ color: tone }}>Last day</div>
      ) : (
        <>
          <div className="text-[30px] font-extrabold leading-none tabular-nums" style={{ color: tone }}>{c.days}</div>
          <div className="text-[12px] font-semibold uppercase tracking-wide text-bank-mu mt-0.5">{label}</div>
        </>
      )}
      <div className="text-[12px] text-bank-fa mt-0.5">
        {c.kind === 'until' ? `Starts ${fmtDay(comp.start_date)}` : `Ends ${fmtDay(comp.end_date)}`}
      </div>
    </div>
  )
}

// A rung prints in ITS OWN metric (067) — a ladder may mix dollars and deal
// counts, so `comp.metric` is no longer the unit of every number on it.
const tierScore = (t, perRep) => fmtScore(t.at, t.metric, perRep)
// Has this entrant cleared this rung? Against the rung's own metric, never
// the entrant's headline score, which is only in the competition's metric.
const clearedTier = (e, t) => Number(e?.scores?.[t.metric] ?? e?.score ?? 0) >= t.at

// ── The stake, stated once and loud (migration 064) ───────────────────────
// Before this column a plain race's prize lived inside the Rules paragraph,
// so nothing could read it out and no contest said what it was for.
function StakeBand({ comp }) {
  const prize = String(comp.prize || '').trim()
  const tiers = isLocker(comp) ? compTiers(comp) : []
  const perRep = perRepComp(comp)
  const target = comp.goal_mode === 'target' ? Number(comp.goal_target) || 0 : 0
  const { places, last } = compPrizes(comp)
  if (!prize && !tiers.length && !places.length && !last) return null
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 rounded-xl"
      style={{ background: 'color-mix(in srgb, var(--gold) 10%, transparent)',
               border: '1px solid color-mix(in srgb, var(--gold) 35%, transparent)' }}>
      <Gift size={14} className="text-bank-gold-tx flex-shrink-0" />
      {prize
        ? <span className="text-[14px] font-bold text-bank-tx min-w-0">{prize}</span>
        : <span className="text-[14px] font-bold text-bank-tx min-w-0">{tiers.length} prizes to win</span>}
      {prize && tiers.length > 0 && (
        <span className="text-[13px] text-bank-mu">
          top of {tiers.length} prizes · first at {tierScore(tiers[0], perRep)}
        </span>
      )}
      {target > 0 && <span className="text-[13px] text-bank-mu">at {fmtScore(target, comp.metric, perRep)}</span>}
      {/* BOTH ENDS SHOW ON THE CARD (7f). Short by nature — a prize table is
          two to four rows, unlike a fifteen-rung ladder — so it wraps in place
          rather than hiding behind a collapse. */}
      {(places.length > 0 || last) && (
        <span className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 border-t mt-1"
          style={{ borderColor: 'color-mix(in srgb, var(--gold) 20%, transparent)' }}>
          {places.map(p => (
            <span key={p.place} className="text-[13px] text-bank-mu">
              <b className="text-bank-gold-tx">{placeLabel(p.place)}</b> {p.prize}
            </span>
          ))}
          {last && (
            <span className="text-[13px] text-bank-fa">
              <b>Last</b> {last.prize}
            </span>
          )}
        </span>
      )}
    </div>
  )
}

// ── The contest TILE (Decision 7g) ───────────────────────────────
// Keaton picked this from three mocked shapes: the one where THE PRIZE IS THE
// PICTURE. Four to six contests now cost 504-714px against 5,220px of stacked
// full cards, and you reach one board at a time instead of scrolling past four.
//
// A tile carries the TOP prize only — measured, two-across leaves ~159px of
// text and "Steak dinner + Half-day Friday" needs ~200px. The full prize list
// is on the board, which is one tap away.
//
// The photo is already stored: migration 067 put an `image` on every locker
// rung and nothing on the page ever showed it. Where none is set the tile falls
// back to an icon — ONE layout in two states, never two layouts. 067 caps those
// photos at 128px/~8KB because fifteen ride in one row, so they are soft when
// stretched; the upgrade 067 already names (Supabase Storage, `image` holds a
// URL) changes nothing here.
function tilePhoto(comp) {
  for (const t of compTiers(comp)) if (t.image) return t.image
  return null
}
// The one prize a tile can show: the contest's own stake, else the top rung's.
function tilePrize(comp) {
  const p = String(comp.prize || '').trim()
  if (p) return p
  // A contest given a prize TABLE (7f) but no headline stake still has
  // something to show: the top place is the stake it is selling.
  const { places } = compPrizes(comp)
  if (places.length) return places[0].prize
  const tiers = compTiers(comp)
  for (const t of tiers) if (String(t.prize || '').trim()) return String(t.prize).trim()
  return ''
}

function CompTile({ comp, standings, mine, open, onOpen }) {
  const range = compDateRange(comp, todayISO())
  const c = compCountdown(comp, todayISO())
  // The badge turns gold when a contest is nearly over, so urgency survives
  // without spending the badge on a number (Keaton chose dates over a count).
  const urgent = c?.kind === 'left' && c.days <= 3
  const photo = tilePhoto(comp)
  const prize = tilePrize(comp)
  const perRep = perRepComp(comp)
  return (
    <button onClick={() => onOpen(open ? null : comp.id)}
      aria-expanded={open}
      className="text-left rounded-2xl overflow-hidden transition-colors w-full"
      style={{ ...SURFACE.card,
               border: open ? '1px solid color-mix(in srgb, var(--gold) 55%, transparent)'
                            : '1px solid var(--line)' }}>
      <div className="h-[76px] w-full flex items-center justify-center overflow-hidden"
        style={{ background: photo ? 'var(--raise)' : GOLD_WASH }}>
        {photo
          ? <img src={photo} alt="" className="w-full h-full object-cover" />
          : <Trophy size={26} className="text-bank-gold-tx opacity-70" />}
      </div>
      <div className="px-3 py-2.5 min-w-0">
        <p className="text-[13px] font-bold text-bank-tx leading-snug line-clamp-2 break-words">{comp.name}</p>
        {prize && (
          <p className="mt-1 text-[12px] text-bank-gold-tx font-semibold leading-snug line-clamp-1 break-words">
            {prize}
          </p>
        )}
        {range && (
          <p className="mt-1.5 text-[12px] font-semibold tabular-nums whitespace-nowrap"
            style={{ color: urgent ? 'var(--gold-tx)' : 'var(--fa)' }}>{range}</p>
        )}
        <p className="mt-1 text-[12px] text-bank-mu tabular-nums whitespace-nowrap">
          {mine
            ? <>#{mine.rank} of {standings.length} · {fmtScore(mine.score, comp.metric, perRep)}</>
            : <>{standings.length} {standings.length === 1 ? 'entrant' : 'entrants'}</>}
        </p>
      </div>
    </button>
  )
}

// ── Podium: the top three as an event, not as the first three table rows ──
// Only drawn when there ARE three — a two-horse race on a podium looks like a
// mistake. An admin can still drill into these entrants: a tile opens that
// entrant's full row beneath, so nothing the list offers is lost up here.
function Podium({ top3, comp, isMineFn, movement, onDrill, drillable }) {
  const perRep = perRepComp(comp)
  const order = [top3[1], top3[0], top3[2]]      // 2nd · 1st · 3rd
  const MEDAL = { 1: '🥇', 2: '🥈', 3: '🥉' }
  return (
    <div className="mt-3 grid grid-cols-3 gap-2.5 items-end">
      {order.map(e => {
        const mine = isMineFn(e)
        const first = e.rank === 1
        const lock = e.locker
        return (
          <button key={e.id} type="button" disabled={!drillable}
            onClick={drillable ? () => onDrill(e.id) : undefined}
            className={`rounded-xl p-3 text-center ${first ? '' : 'mt-5'} ${drillable ? 'cursor-pointer hover:bg-bank-raise' : 'cursor-default'} transition-colors`}
            style={first || mine
              ? { background: 'color-mix(in srgb, var(--gold) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--gold) 45%, transparent)' }
              : { ...SURFACE.raise }}
            title={drillable ? 'Click to verify the deals counted' : undefined}>
            <div className="text-[20px] leading-none">{MEDAL[e.rank]}</div>
            <div className="mx-auto mt-2 w-10 h-10 rounded-full flex items-center justify-center text-[13px] font-bold"
              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: first || mine ? 'var(--gold-tx)' : 'var(--mu)' }}>
              {initialsOf(e.name)}
            </div>
            <div className="mt-2 text-[14px] font-bold text-bank-tx truncate">{e.name}</div>
            {mine && <div className="text-[12px] text-bank-gold-tx">you</div>}
            <div className={`mt-1.5 font-extrabold tabular-nums ${first ? 'text-[22px]' : 'text-[18px]'}`}
              style={{ color: first || mine ? 'var(--gold-tx)' : 'var(--tx)' }}>
              {fmtScore(e.score, comp.metric, perRep)}
            </div>
            <div className="mt-1 flex items-center justify-center gap-2">
              {lock && lock.total > 0 && (
                <span className="text-[12px] font-semibold text-bank-mu tabular-nums">{lock.unlocked} / {lock.total}</span>
              )}
              {e.earned && <span className="text-[12px]" style={{ color: POS }}>🎉</span>}
              <Movement move={movement.get(e.id)} />
            </div>
            {lock && lock.total > 0 && (
              <div className="mt-1.5 flex justify-center gap-[2px]" aria-hidden="true">
                {Array.from({ length: lock.total }, (_, i) => (
                  <span key={i} className="w-[7px] h-[7px] rounded-[2px]"
                    style={{ background: i < lock.unlocked ? 'var(--gold)' : 'var(--line)' }} />
                ))}
              </div>
            )}
          </button>
        )
      })}
    </div>
  )
}

// The prize ladder for a locker competition (goal_mode 'locker').
// Rungs read TOP-DOWN, biggest prize first — a ladder is read as something to
// climb, and the headline prize is what the contest is actually selling.
function PrizeLadder({ comp, standings, myEntry }) {
  const [open, setOpen] = useState(false)
  const tiers = useMemo(() => compTiers(comp), [comp])
  if (!tiers.length) {
    return (
      <p className="mt-3 text-[13px] text-bank-mu px-3 py-2 rounded-xl" style={WELL}>
        No prizes set up yet — edit the competition to add the ladder.
      </p>
    )
  }
  const perRep = perRepComp(comp)
  const mine = myEntry?.locker || null
  // How many people have already cleared each rung. On a locker everyone who
  // reaches a tier earns it (per Keaton, no first-come), so this is a count,
  // never a claim — nothing is ever shown as "gone".
  const reachedBy = (t) => standings.filter(e => clearedTier(e, t)).length

  return (
    <div className="mt-3 rounded-xl overflow-hidden" style={WELL}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="w-full flex items-center gap-2 px-3 py-2 min-h-[44px] md:min-h-0 text-left hover:bg-bank-raise transition-colors">
        <Gift size={13} className="text-bank-gold-tx flex-shrink-0" />
        <span className="text-[13px] font-semibold text-bank-tx">
          {tiers.length} prize{tiers.length === 1 ? '' : 's'}
        </span>
        <span className="text-[13px] text-bank-fa min-w-0 truncate">
          {tierScore(tiers[0], perRep)} → {tierScore(tiers[tiers.length - 1], perRep)}
        </span>
        {mine && <span className="ml-auto text-[13px] font-semibold" style={{ color: 'var(--gold-tx)' }}>
          you: {mine.unlocked} / {mine.total}
        </span>}
        <ChevronDown size={12} className={`text-bank-fa flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''} ${mine ? '' : 'ml-auto'}`} />
      </button>
      {open && (
        <div className="border-t border-bank-line">
          {[...tiers].reverse().map((t, i) => {
            const idx = tiers.length - 1 - i            // rung number, 0-based from the bottom
            // PER RUNG, NOT BY POSITION (067). `unlocked` is a COUNT; with a
            // metric per prize it says nothing about WHICH rungs are met, so
            // `unlocked > idx` would light up the wrong rows the moment a
            // ladder mixes dollars and deal counts.
            const got = myEntry ? clearedTier(myEntry, t) : false
            const isNext = mine?.next ? mine.next.id === t.id : false
            const n = reachedBy(t)
            return (
              <div key={t.id || idx}
                className="flex items-center gap-2.5 px-3 py-1.5 border-t border-bank-line first:border-t-0"
                style={got ? { background: 'color-mix(in srgb, var(--gold) 8%, transparent)' }
                  : isNext ? { background: 'color-mix(in srgb, var(--warn) 9%, transparent)', boxShadow: 'inset 3px 0 0 var(--warn)' }
                  : undefined}>
                <span className="w-[62px] flex-shrink-0 text-right text-[13px] font-semibold tabular-nums"
                  style={{ color: got ? 'var(--gold-tx)' : 'var(--fa)' }}>
                  {tierScore(t, perRep)}
                </span>
                <span className={`flex-1 min-w-0 truncate text-[13px] ${got || isNext ? 'text-bank-tx font-semibold' : 'text-bank-mu'}`}>
                  {t.prize || <span className="text-bank-fa italic">unnamed prize</span>}
                </span>
                {isNext && mine?.toGo > 0 && (
                  <span className="text-[13px] font-semibold whitespace-nowrap" style={{ color: WARN }}>
                    {fmtScore(mine.toGo, mine.next?.metric || comp.metric, perRep)} to go
                  </span>
                )}
                <span className="text-[13px] text-bank-fa whitespace-nowrap flex-shrink-0 tabular-nums"
                  title={`${n} ${n === 1 ? 'person has' : 'people have'} reached this`}>
                  {n > 0 ? `${n} ✓` : '—'}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function StandRow({ e, comp, deals, users, canManage, mine, teamCtx, onToggleComp, move = null, pace = null, startOpen = false, bar = 0, cols = null, showBar = false, showMove = false, fieldSize = 0 }) {
  const metric = comp.metric
  // Team Average: the score is an AVERAGE (total ÷ rep count), so the row
  // shows the math under it instead of the deals-type revenue sub-line.
  const perRep = perRepComp(comp)
  const [open, setOpen] = useState(startOpen)
  const rc = RANK_COLOR[e.rank]
  const hasTarget = e.target > 0
  const lock = e.locker
  // Admins can drill into a (computed, non-manual) entry to verify its deals.
  const clickable = canManage && !e.manual
  const entryDeals = useMemo(
    () => (open ? competitionEntryDeals(comp, e.id, deals, users, { teamCtx }) : []),
    [open, comp, e.id, deals, users, teamCtx]
  )
  const fmtDate = (d) => d ? format(new Date(d + 'T12:00:00'), 'MMM d') : '—'
  // Deals that actually scored — canceled, hidden and contest-excluded ones
  // are listed but worth 0, so none of them belongs in this count.
  const counted = entryDeals.filter(x => !x.canceled && !x.excluded && !x.hidden).length
  // Same helper the column widths were measured from, so the two agree.
  const parts = scoreParts(e, comp)

  return (
    <div className="rounded-xl" style={mine ? GOLD_WASH : undefined}>
      <div className={`flex items-center gap-3 px-3 py-2 min-h-[44px] rounded-xl ${clickable ? 'cursor-pointer hover:bg-bank-raise' : ''}`}
        onClick={clickable ? onClickUnlessSelecting(() => setOpen(o => !o)) : undefined}
        title={clickable ? 'Click to verify the deals counted' : undefined}>
        <span className="w-6 text-center text-[13px] font-bold flex-shrink-0" style={{ color: rc || 'var(--mu)' }}>
          {e.rank <= 3 ? ['🥇', '🥈', '🥉'][e.rank - 1] : e.rank}
        </span>
        <span className="flex-1 min-w-0 truncate text-[13px] text-bank-tx">{e.name}{mine && <span className="text-bank-gold-tx text-[13px]"> · you</span>}</span>
        {/* BADGES SIT BEFORE THE COLUMNS, inside the flexible space. They are
            variable-width and only on some rows, so anything after them
            would be pushed a different distance on every row — which is the
            raggedness the fixed columns below exist to remove. */}
        {e.manual && <span className="text-[12px] uppercase text-bank-fa tracking-wide flex-shrink-0">manual</span>}
        {/* WHAT THIS ROW IS IN LINE FOR (7f). In the badge zone with the
            others because it is variable-width and only on some rows —
            anything after it would push the fixed columns a different
            distance on every row. Hidden below `sm`: on a phone the name and
            the figure are what the row is for. */}
        {(() => {
          const pz = prizeForRank(e.rank, fieldSize, comp)
          if (!pz) return null
          return (
            <span className="hidden sm:inline-flex items-center gap-1 text-[12px] font-semibold flex-shrink-0 max-w-[40%] truncate"
              style={{ color: pz.isLast ? 'var(--fa)' : 'var(--gold-tx)' }}
              title={`${placeLabel(pz.place)}: ${pz.prize}`}>
              <Gift size={11} className="flex-shrink-0" /> {pz.prize}
            </span>
          )
        })()}
        {e.earned && (
          <span className="text-[12px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full flex-shrink-0"
            style={{ color: POS, border: '1px solid rgba(169,196,178,0.45)' }}>🎉 Earned</span>
        )}
        {/* ── Fixed columns from here down. Every slot is ALWAYS rendered
            once its card uses it, empty where a row has nothing, so the
            figures line up down the whole board. ── */}
        {/* How far they are behind the leader. Full-width card only. */}
        {showBar && (
          <span className="hidden md:block w-20 h-[5px] rounded-full flex-shrink-0 overflow-hidden" style={{ background: 'var(--raise)' }} aria-hidden="true">
            <span className="block h-full rounded-full" style={{ width: `${Math.round(Math.max(0, bar) * 100)}%`, background: mine ? 'var(--gold)' : 'var(--mu)' }} />
          </span>
        )}
        {showMove && <span className="w-7 text-right flex-shrink-0"><Movement move={move} /></span>}
        {/* The viewer's own score is the one gold number on this page. */}
        <span className="text-[13px] font-bold whitespace-nowrap tabular-nums flex-shrink-0"
          style={{ color: mine ? 'var(--gold-tx)' : 'var(--tx)', minWidth: cols?.score }}>
          {parts.primary}
        </span>
        {cols?.sub > 0 && (
          <span className="text-[13px] text-bank-mu whitespace-nowrap tabular-nums flex-shrink-0" style={{ minWidth: cols.sub }}>
            {parts.sub ? `· ${parts.sub}` : ''}
          </span>
        )}
        {/* Always a slot, never a conditional icon: a manual row has no
            drill-down, and without the spacer its figures would sit 12px
            right of everyone else's. */}
        <span className="w-3 flex-shrink-0">
          {clickable && <ChevronDown size={12} className={`text-bank-fa transition-transform ${open ? 'rotate-180' : ''}`} />}
        </span>
      </div>
      {hasTarget && (
        <div className="px-3 pb-2 -mt-0.5 flex items-center gap-2">
          <span className="w-6 flex-shrink-0" />
          <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--raise)' }}>
            <div className="h-full rounded-full transition-all"
              style={{ width: `${(e.progress || 0) * 100}%`, background: e.earned ? POS : 'var(--tx)' }} />
          </div>
          <span className="text-[13px] text-bank-mu whitespace-nowrap">of {fmtScore(e.target, metric, perRep)}</span>
        </div>
      )}
      {/* PRIZE LOCKER: pips for what they have, and the ONE thing they are
          chasing. The bar measures the climb to the NEXT rung, not across the
          whole ladder, or it would barely move near the top where the good
          prizes are. Named, because "3 to go" means nothing without the prize. */}
      {lock && lock.total > 0 && (
        <div className="px-3 pb-2 -mt-0.5 flex items-center gap-2 flex-wrap">
          <span className="w-6 flex-shrink-0" />
          <span className="flex items-center gap-[2px] flex-shrink-0" aria-hidden="true"
            title={`${lock.unlocked} of ${lock.total} prizes`}>
            {Array.from({ length: lock.total }, (_, i) => (
              <span key={i} className="w-[9px] h-[9px] rounded-[2px]"
                style={{ background: i < lock.unlocked ? 'var(--gold)' : 'var(--raise)' }} />
            ))}
          </span>
          <span className="text-[13px] font-semibold whitespace-nowrap" style={{ color: 'var(--gold-tx)' }}>
            {lock.unlocked}<span className="text-bank-fa font-normal"> / {lock.total}</span>
          </span>
          {lock.next ? (
            <span className="text-[13px] text-bank-mu min-w-0 truncate">
              {fmtScore(lock.toGo, metric, perRep)} to {lock.next.prize || 'the next prize'}
            </span>
          ) : (
            <span className="text-[13px]" style={{ color: POS }}>Every prize taken</span>
          )}
        </div>
      )}
      {/* PACE — only on the viewer's own row. "How many will I actually get?"
          is the question a ladder provokes, and the gap to the next rung does
          not answer it. Projected from the part of the window already run. */}
      {pace && mine && (
        <div className="px-3 pb-2 -mt-0.5 flex items-center gap-2">
          <span className="w-6 flex-shrink-0" />
          <span className="text-[13px] text-bank-mu">
            {lock && lock.total > 0 ? (
              <>At this pace you finish on <span className="font-semibold text-bank-tx">{pace.paceUnlocked} of {pace.tiers} prizes</span></>
            ) : pace.onPace != null ? (
              <>At this pace you finish at <span className="font-semibold text-bank-tx">{fmtScore(pace.projected, metric, perRep)}</span>
                {' · '}<span style={{ color: pace.onPace ? POS : WARN }}>{pace.onPace ? 'ahead of the goal' : 'short of the goal'}</span></>
            ) : (
              <>At this pace you finish at <span className="font-semibold text-bank-tx">{fmtScore(pace.projected, metric, perRep)}</span></>
            )}
          </span>
        </div>
      )}
      {open && (
        <div className="mx-3 mb-2 p-2" style={WELL}>
          {entryDeals.length === 0 ? (
            <p className="text-[13px] text-bank-mu px-1 py-1.5">No deals in this window.</p>
          ) : (
            <>
              <div className="flex items-center justify-between px-1 pb-1.5 mb-1 border-b border-bank-line text-[13px] font-bold uppercase tracking-wide text-bank-fa">
                <span>{counted} deal{counted === 1 ? '' : 's'} counted</span>
                <span>Counts toward score</span>
              </div>
              {entryDeals.map(({ deal, value, credit, contribution, canceled, excluded, hidden }) => {
                const personName = (joined, id) => joined?.name ?? users.find(u => u.id === id)?.name ?? '—'
                // Canceled / contest-excluded / hidden all score 0 and all read
                // the same way: struck out, with a badge saying which it is.
                const dead = canceled || excluded || hidden
                return (
                  <div key={deal.id} className={`px-1 py-1 ${dead ? 'opacity-60' : ''}`}>
                    <div className="flex items-center gap-2 text-[13px]">
                      <span className={`flex-1 min-w-0 truncate ${dead ? 'line-through text-bank-fa' : 'text-bank-tx'}`}>{deal.deal_name || '—'}</span>
                      {canceled && <span className="text-[12px] font-bold uppercase tracking-wide whitespace-nowrap" style={{ color: NEG }}>canceled</span>}
                      {hidden && !canceled && <span className="text-[12px] font-bold uppercase tracking-wide text-bank-fa whitespace-nowrap">hidden</span>}
                      {excluded && !canceled && !hidden && (
                        <span className="text-[12px] font-bold uppercase tracking-wide whitespace-nowrap" style={{ color: WARN }}
                          title={deal.comp_excluded_note || 'Pulled out of every competition'}>excluded</span>
                      )}
                      {credit !== 1 && <span className="whitespace-nowrap text-bank-fa">{Math.round(credit * 100)}%</span>}
                      {metric === 'deals' && (
                        <span className={`whitespace-nowrap ${dead ? 'line-through text-bank-fa' : 'text-bank-mu'}`}>{fmt(Number(deal.baseline_revenue) || 0)}</span>
                      )}
                      <span className={`font-semibold whitespace-nowrap w-20 text-right tabular-nums ${dead ? 'line-through' : 'text-bank-tx'}`} style={dead ? { color: NEG, opacity: 0.7 } : undefined}>
                        {fmtScore(dead ? value * credit : contribution, metric)}
                      </span>
                      {/* Exclude / put back — this is where the need shows up
                          (per Keaton), so the toggle lives here and not only
                          in the deal editor. Canceled/hidden deals already
                          count nowhere, so there is nothing to exclude. */}
                      {canManage && onToggleComp && !canceled && !hidden ? (
                        <IconButton
                          onClick={(ev) => { ev.stopPropagation(); onToggleComp(deal) }}
                          title={excluded
                            ? 'Put this deal back into every competition'
                            : 'Exclude this deal from every competition (it still pays commission)'}
                          aria-label={excluded ? 'Put this deal back into every competition' : 'Exclude this deal from every competition'}
                          tone={excluded ? WARN : undefined} className="flex-shrink-0 md:!p-1">
                          <Ban size={12} />
                        </IconButton>
                      ) : <span className="w-[22px] flex-shrink-0" />}
                    </div>
                    <p className="text-[13px] text-bank-fa truncate">
                      Set: {personName(deal.setter, deal.setter_id)} · Closed: {personName(deal.closer, deal.closer_id)}
                      {' '}· Sold {fmtDate(deal.sale_date)} · Install {fmtDate(deal.install_date)}
                      {excluded && deal.comp_excluded_note ? ` · excluded: ${deal.comp_excluded_note}` : ''}
                    </p>
                  </div>
                )
              })}
              <div className="flex items-center justify-between px-1 pt-1.5 mt-1 border-t border-bank-line text-[13px]">
                <span className="font-bold text-bank-fa uppercase tracking-wide text-[13px]">{perRep ? 'Average' : 'Total'}</span>
                <span className="font-bold text-bank-tx tabular-nums">
                  {perRep && <span className="text-bank-mu font-semibold">{fmtScore(e.total, metric)} ÷ {e.count} rep{e.count === 1 ? '' : 's'} = </span>}
                  {fmtScore(e.score, metric, perRep)}
                  {!perRep && metric === 'deals' && (
                    <span className="text-bank-mu font-semibold"> · {fmt(entryDeals.reduce((s, x) => s + ((x.canceled || x.excluded || x.hidden) ? 0 : (Number(x.deal.baseline_revenue) || 0) * x.credit), 0))}</span>
                  )}
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

const ROUND_ST = { active: '#a9c4b2', upcoming: '#d2a074', ended: '#8c8a84' }

// ── THE COMPANY GOAL (type 'org') ──────────────────────────────────────────
// One entrant means there is no board to rank, so the card leads with the one
// thing it is about: how far along the company is. Everything a standings row
// would have carried — the figure, the bar, the gap, the pace — moves up here
// at a size you can read across a room, because this card gets put on a TV.
function OrgProgress({ comp, entry, pace, wide }) {
  const target = comp.goal_mode === 'target' ? Number(comp.goal_target) || 0 : 0
  const score = entry?.score ?? 0
  const pct = target > 0 ? Math.min(100, (score / target) * 100) : 0
  const left = Math.max(0, target - score)
  const hit = target > 0 && score >= target
  return (
    <div className="mt-3 rounded-xl p-3 md:p-4" style={{ ...SURFACE.well }}>
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <p className="text-[12px] uppercase tracking-wider text-bank-fa font-semibold">Everyone, together</p>
          <p className={`font-bold leading-none tabular-nums mt-1 ${wide ? 'text-[34px] md:text-[44px]' : 'text-[26px]'}`}
            style={{ color: 'var(--gold-tx)' }}>
            {fmtScore(score, comp.metric)}
          </p>
          {target > 0 && (
            <p className="text-[13px] text-bank-mu mt-1 tabular-nums">of {fmtScore(target, comp.metric)}</p>
          )}
        </div>
        {target > 0 && (
          <div className="text-right">
            <p className={`font-bold leading-none tabular-nums ${wide ? 'text-[26px] md:text-[30px]' : 'text-[20px]'}`}
              style={{ color: hit ? POS : 'var(--tx)' }}>{pct.toFixed(1)}%</p>
            <p className="text-[13px] mt-1 tabular-nums" style={{ color: hit ? POS : 'var(--mu)' }}>
              {hit ? '🎉 Goal hit' : `${fmtScore(left, comp.metric)} to go`}
            </p>
          </div>
        )}
      </div>
      {target > 0 && (
        <div className="h-2.5 rounded-full overflow-hidden mt-3" style={{ background: 'var(--raise)' }}>
          <div className="h-full rounded-full transition-[width] duration-500"
            style={{ width: `${pct}%`, background: hit ? POS : 'var(--gold)' }} />
        </div>
      )}
      {/* Pace is the one thing a bar cannot say: at this rate, does it land?
          Shown for everyone here, not just the viewer's own row, because on a
          company goal everyone's row IS this row. */}
      {pace && (
        <p className="text-[13px] text-bank-fa mt-2 tabular-nums">
          At this pace: {fmtScore(pace.projected, comp.metric)} by the end
          {target > 0 && (pace.onPace
            ? <span style={{ color: POS }}> · on pace</span>
            : <span style={{ color: 'var(--warn)' }}> · behind pace</span>)}
        </p>
      )}
    </div>
  )
}

// WHO PUT WHAT INTO IT (per Keaton: show contributors). Owner-credited, which
// is the only attribution where the rows add up to the figure above them —
// `personScore` can count one deal on two rows under a credit mode, and a
// list that doesn't sum to the total it sits under is worse than no list.
function Contributors({ comp, deals, users, opts, open, onToggle }) {
  const rows = useMemo(() => orgContributors(deals, users, comp, opts), [comp, deals, users, opts])
  if (rows.length === 0) return null
  const top = rows[0]?.score || 0
  const shown = open ? rows : rows.slice(0, 5)
  return (
    <div className="mt-3">
      <button onClick={onToggle}
        className="w-full flex items-center justify-between gap-2 px-1 py-1.5 min-h-[44px] md:min-h-0 text-left">
        <span className="text-[12px] uppercase tracking-wider text-bank-fa font-semibold">
          Who&rsquo;s put it there · {rows.length}
        </span>
        <span className="text-[13px] text-bank-mu flex items-center gap-1">
          {open ? 'Show top 5' : `Show all ${rows.length}`}
          <ChevronDown size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>
      <div className="space-y-0.5">
        {shown.map(r => (
          <div key={r.id} className="flex items-center gap-3 px-3 py-1.5 rounded-lg" style={SURFACE.card}>
            <span className="text-[13px] text-bank-tx truncate flex-1 min-w-0">{r.name}</span>
            <div className="hidden sm:block w-[90px] h-1.5 rounded-full overflow-hidden flex-shrink-0" style={{ background: 'var(--raise)' }}>
              <div className="h-full rounded-full" style={{ width: `${top > 0 ? (r.score / top) * 100 : 0}%`, background: 'var(--gold)' }} />
            </div>
            <span className="text-[13px] font-semibold text-bank-tx tabular-nums text-right w-[104px] flex-shrink-0">
              {fmtScore(r.score, comp.metric)}
            </span>
            <span className="text-[13px] text-bank-fa tabular-nums text-right w-[56px] flex-shrink-0">
              {r.count} {r.count === 1 ? 'deal' : 'deals'}
            </span>
          </div>
        ))}
      </div>
      <p className="text-[13px] text-bank-fa mt-1.5 px-1">
        Each deal is credited to whoever owns it — the setter, or the closer when no setter is
        recorded — so these add up to the company total exactly.
      </p>
    </div>
  )
}

function CompetitionCard({ comp, deals, users, leads = [], profileId, canManage, isAdmin, teamCtx, onEdit, onDelete, onExport, onCopy, onRoundWinner, onMatchWinner, onToggleComp, copied, exporting, wide = false, canFeature = false, featured = false, onFeature, onPresent }) {
  // EVERY entrant is listed by default (per Keaton: "show me everyone's scores
  // for the competition, not just the people that earned it"). It used to show
  // the top 5 behind a "Show all N" link — and on a TARGET contest the top of
  // the board is exactly the people who already earned it, so the card read as
  // a list of winners with everyone else invisible. The toggle now collapses
  // instead of expanding.
  const [open, setOpen] = useState(true)
  const [conOpen, setConOpen] = useState(false)
  const ghostIds = useMemo(() => new Set(users.filter(u => u.ghost).map(u => u.id)), [users])
  const opts = useMemo(() => ({ hiddenIds: isAdmin ? null : ghostIds, teamCtx, leads }), [isAdmin, ghostIds, teamCtx, leads])

  // Rounds: default view = the currently active round, else Overall. Every
  // round is a fresh race; Overall spans the whole competition window.
  // THE BRACKET (7b). Built from the contest, not the displayed round — the
  // board shows every round itself, with its own path control.
  const bracket = useMemo(
    () => buildBracket(comp, deals, users, opts, todayISO()),
    [comp, deals, users, opts])
  const rounds = compRounds(comp)
  const [roundSel, setRoundSel] = useState(null)
  const activeRound = rounds.find(r => roundStatus(r, todayISO()) === 'active')
  const sel = roundSel ?? (activeRound?.id ?? 'overall')
  const selRound = rounds.find(r => r.id === sel) || null

  const lockerTiers = useMemo(() => (isLocker(comp) ? compTiers(comp) : []), [comp])

  const standings = useMemo(
    () => selRound
      ? roundStandings(comp, selRound, deals, users, opts)
      : competitionStandings(comp, deals, users, opts),
    [comp, selRound, deals, users, opts]
  )
  // The comp used for drill-downs must carry the displayed window. Memoized:
  // a fresh object every render would re-run the movement comparison (two full
  // standings passes) on every keystroke anywhere on the page.
  const dispComp = useMemo(
    () => (selRound ? { ...comp, start_date: selRound.start, end_date: selRound.end, manual_scores: {} } : comp),
    [comp, selRound])
  const status = competitionStatus(comp, todayISO())
  const st = STATUS[status]
  const me = users.find(u => u.id === profileId)
  const myTeamKey = me ? teamKeyFor(me, teamCtx?.heads ?? new Set()) : null
  // One shared rule for "is this row mine" (myEntryMatcher) — it was three
  // copies, and My Card's had drifted: it never matched a squad side.
  const isMine = useMemo(
    () => myEntryMatcher(comp, profileId, myTeamKey, me?.manager_id ?? null),
    [comp, profileId, myTeamKey, me?.manager_id])
  const myEntry = standings.find(isMine)
  // Movement against the DISPLAYED window, so a round compares within itself.
  const movement = useMemo(
    () => standingsMovement(dispComp, deals, users, opts, todayISO()),
    [dispComp, deals, users, opts])
  // Pace is only ever shown on the viewer's own row, and only for the whole
  // contest — a round is too short a sample to project anything from.
  const myPace = useMemo(
    () => (!selRound && myEntry ? compPace(comp, myEntry.score, todayISO()) : null),
    [comp, selRound, myEntry])
  const leader = standings[0]
  const shareOf = (e) => (leader && leader.score > 0 ? Math.max(0, e.score / leader.score) : 0)
  // Measured once per card, from the strings these rows will actually print,
  // so every figure lines up in a column down the whole board.
  const cols = useMemo(() => scoreCols(standings, dispComp), [standings, dispComp])
  // A slot is reserved only when the card uses it at all — an empty 28px
  // movement column on a contest with no arrows anywhere is just a gap.
  const showBar = wide && !!leader && leader.score > 0
  const showMove = movement.size > 0
  // `fieldSize` rides with the column widths so all four StandRow call sites
  // get it at once — last place (7f) cannot be known from a rank alone.
  const rowCols = { cols, showBar, showMove, fieldSize: standings.length }

  // A podium needs three: two entrants on a podium reads as a bug. Only the
  // full-width card has the room, and only when the whole board is showing.
  const podium = wide && open && standings.length >= 3 ? standings.slice(0, 3) : null
  // Drilling into a podium entrant opens that entrant's real row below it, so
  // the top three keep the verification the list rows have always had.
  const [drillId, setDrillId] = useState(null)
  const drillEntry = drillId ? standings.find(e => e.id === drillId) : null
  const top = open ? (podium ? standings.slice(3) : standings) : standings.slice(0, 5)
  const selWinner = selRound && roundStatus(selRound, todayISO()) === 'ended'
    ? roundWinner(comp, selRound, deals, users, opts) : null

  return (
    <Card padded={false}>
      <div className="p-4">
        {/* Phones stack the manage icons under the title so the copy keeps its width. */}
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-2 md:gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className={`font-bold text-bank-tx truncate ${wide ? 'text-[26px] md:text-[30px] tracking-[-0.02em]' : 'text-[15px]'}`}>{comp.name}</h3>
              <span className="text-[12px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ color: st.color, border: `1px solid ${st.color}66` }}>{st.label}</span>
              {isLocker(comp) && (
                <span className="text-[12px] font-semibold uppercase tracking-wide text-bank-fa whitespace-nowrap">Prize locker</span>
              )}
              {/* On a compact card the clock rides beside the title; the wide
                  card gives it its own block on the right. */}
              {!wide && <Countdown comp={comp} />}
            </div>
            <p className="text-[13px] text-bank-mu mt-0.5">
              {typeLabel(comp.type)} · {metricLabel(comp.metric)} · {fmtRange(comp.start_date, comp.end_date)}
            </p>
            <p className="text-[13px] text-bank-fa mt-0.5">
              {creditLabel(comp.credit_mode)}
              {comp.goal_mode === 'target' && comp.goal_target ? ` · Goal ${fmtScore(Number(comp.goal_target), comp.metric, perRepComp(comp))}` : ''}
              {perRepComp(comp) && (comp.excluded_ids || []).length > 0 && (
                <span title={(comp.excluded_ids || []).map(id => users.find(u => u.id === id)).filter(u => u && (isAdmin || !u.ghost)).map(u => u.name).join(', ')}>
                  {` · ${comp.excluded_ids.length} rep${comp.excluded_ids.length === 1 ? '' : 's'} excluded`}
                </span>
              )}
            </p>
            {comp.description && <p className="text-[13px] text-bank-mu mt-1.5">{comp.description}</p>}
          </div>
          <div className="flex items-start gap-3 flex-shrink-0">
            {wide && <Countdown comp={comp} big />}
            <div className="flex items-center gap-0.5 -mr-1">
              {/* PRESENT — a live board on a TV or a shared screen. Everyone
                  gets it: a rep showing their own team is the same need.
                  The expand arrows alone, in with the other row actions (per
                  Keaton: "more subtle but still available and obvious") — a
                  labelled button sat above the icon row and was the loudest
                  thing in the header after the contest's own name. */}
              {onPresent && standings.length > 0 && (
                <IconButton onClick={() => onPresent(comp)}
                  title="Present — full screen for a meeting"
                  aria-label="Present this board full screen">
                  <Maximize2 size={14} />
                </IconButton>
              )}
              {canManage && (
                <>
                  {canFeature && (
                    <IconButton onClick={() => onFeature(featured ? null : comp.id)}
                      tone={featured ? 'var(--gold-tx)' : undefined}
                      title={featured ? 'Unpin — put it back in the grid' : 'Pin to the top, full width'}
                      aria-label={featured ? 'Unpin this competition' : 'Pin this competition to the top'}>
                      {featured ? <PinOff size={14} /> : <Pin size={14} />}
                    </IconButton>
                  )}
                  <IconButton onClick={() => onCopy(comp)} disabled={exporting} tone={copied ? POS : undefined} title="Copy standings image to clipboard (paste into Canva)" aria-label="Copy standings image">{copied ? <Check size={14} /> : <Copy size={14} />}</IconButton>
                  <IconButton onClick={() => onExport(comp)} disabled={exporting} title="Download standings as an image (PNG)" aria-label="Download standings image"><Download size={14} /></IconButton>
                  <IconButton onClick={() => onEdit(comp)} title="Edit" aria-label="Edit competition"><Pencil size={14} /></IconButton>
                  <IconButton onClick={() => onDelete(comp)} title="Delete" aria-label="Delete competition" className="hover:!text-bank-neg"><Trash2 size={14} /></IconButton>
                </>
              )}
            </div>
          </div>
        </div>

        {/* What they are playing for. */}
        <StakeBand comp={comp} />

        {/* Rounds strip — pick which round's race to view (fresh scores each) */}
        {/* A BRACKET HAS ITS OWN PATH, so the 038 round chips are suppressed —
            two rows of round pills on one card, each selecting a round, is
            unreadable, and the chips switch a standings LIST the board
            replaces. The rounds still date the knockout stages; the path is
            what selects one. */}
        {rounds.length > 0 && !bracket && (
          <div className="mt-3">
            <div className="flex flex-wrap gap-1.5">
              <button onClick={() => setRoundSel('overall')} aria-pressed={sel === 'overall'}
                className={`px-2.5 py-1 min-h-[44px] md:min-h-0 rounded-full text-[13px] font-semibold transition-colors ${sel === 'overall' ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx'}`}
                style={sel === 'overall' ? GOLD_WASH : { border: '1px solid var(--line)' }}>
                Overall
              </button>
              {rounds.map(r => {
                const rs = roundStatus(r, todayISO())
                const w = rs === 'ended' ? roundWinner(comp, r, deals, users, opts) : null
                const on = sel === r.id
                return (
                  <button key={r.id} onClick={() => setRoundSel(r.id)} aria-pressed={on}
                    className={`px-2.5 py-1 min-h-[44px] md:min-h-0 rounded-full text-[13px] font-semibold transition-colors ${on ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx'}`}
                    style={on ? GOLD_WASH : { border: `1px solid ${ROUND_ST[rs]}66` }}
                    title={`${fmtRange(r.start, r.end)}${r.prize ? ` · ${r.prize}` : ''}`}>
                    {r.name}{rs === 'active' && !on ? ' ·' : ''}{w ? ` 🏆 ${w.name.split(' ')[0]}` : ''}
                  </button>
                )
              })}
            </div>
            {selRound && (
              <div className="mt-2 px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]" style={WELL}>
                <span className="font-bold text-bank-tx">{selRound.name}</span>
                <span className="text-bank-mu">{fmtRange(selRound.start, selRound.end)}</span>
                <span className="font-semibold" style={{ color: ROUND_ST[roundStatus(selRound, todayISO())] }}>
                  {STATUS[roundStatus(selRound, todayISO())].label}
                </span>
                {selRound.prize && <span style={{ color: WARN }}>🎁 {selRound.prize}</span>}
                {selWinner && (
                  <span className="text-bank-mu">🏆 <span className="font-semibold text-bank-tx">{selWinner.name}</span>
                    {selWinner.overridden && <span className="text-bank-fa"> (set by admin)</span>}
                  </span>
                )}
                {canManage && selRound && roundStatus(selRound, todayISO()) === 'ended' && (
                  <select value={selRound.winner_id ?? ''}
                    onChange={e => onRoundWinner(comp, selRound.id, e.target.value || null)}
                    style={SURFACE.raise} aria-label="Round winner"
                    className="ml-auto px-2 py-1 min-h-[44px] md:min-h-0 rounded-lg text-[13px] text-bank-tx focus:outline-none"
                    title="Override the round winner (ties, adjustments)">
                    <option value="">Winner: auto</option>
                    {standings.map(s => <option key={s.id} value={s.id}>Winner: {s.name}</option>)}
                  </select>
                )}
              </div>
            )}
          </div>
        )}

        {/* THE LADDER — what the prizes actually are. The standings rows say
            how far along each person is; this says what they are climbing
            toward, which is the whole point of a locker and the one thing a
            rank cannot tell you. Collapsed by default: 15 rungs above the
            board would push every name off the screen. */}
        {/* The top three as an event. Full-width card only — and only from
            `sm` up: MEASURED at 320–430px, three tiles across leave ~90px for
            money and clip "$27,700.00" (needs 126px) to a smaller, wrong-
            looking figure. A truncated number is worse than no number, so on
            a phone the top three stay ordinary rows and the podium is a
            wide-screen flourish. Either way all three are on screen. */}
        {podium && (
          <>
            <div className="hidden sm:block">
              <Podium top3={podium} comp={dispComp} isMineFn={isMine} movement={movement}
                drillable={canManage} onDrill={(id) => setDrillId(d => (d === id ? null : id))} />
            </div>
            <div className="sm:hidden mt-3 space-y-0.5">
              {podium.map(e => (
                <StandRow key={e.id} e={e} comp={dispComp} deals={deals} users={users} canManage={canManage}
                  mine={isMine(e)} teamCtx={teamCtx} onToggleComp={onToggleComp}
                  move={movement.get(e.id)} pace={myPace} bar={shareOf(e)} {...rowCols} showBar={false} />
              ))}
            </div>
          </>
        )}
        {podium && drillEntry && (
          <div className="mt-2">
            <StandRow key={drillEntry.id} e={drillEntry} comp={dispComp} deals={deals} users={users}
              canManage={canManage} mine={isMine(drillEntry)} teamCtx={teamCtx} onToggleComp={onToggleComp}
              move={movement.get(drillEntry.id)} pace={myPace} startOpen bar={shareOf(drillEntry)} {...rowCols} />
          </div>
        )}

        {/* A BRACKET REPLACES THE RANKED LIST (7b) — a knockout has no
            standings, it has pairings, and showing both would invite the
            question of which one decides it. The board reads entirely off
            `buildBracket`. */}
        {bracket && (
          <div className="mt-2 pt-3 border-t border-bank-line">
            <BracketBoard bracket={bracket} comp={dispComp}
              onSetWinner={canManage && onMatchWinner ? ((key, id) => onMatchWinner(comp, key, id)) : null} />
          </div>
        )}

        {isLocker(comp) && <PrizeLadder comp={comp} standings={standings} myEntry={myEntry} />}

        {/* The locker drawn as prizes (067). A rep who is IN the contest gets
            their own chain of rings; an admin gets the whole roster. An admin
            who is also an entrant gets both — their locker first, because
            they opened the page as a person before they opened it as a boss. */}
        {isLocker(comp) && lockerTiers.length > 0 && (
          <>
            {myEntry && <MyLocker tiers={lockerTiers} entry={myEntry} standings={standings} perRep={perRepComp(comp)} />}
            {/* A company goal has ONE entrant, so the admin grid would be a
                one-row table of the chain already drawn above it. */}
            {isAdmin && !isOrgGoal(comp) && <LockerGrid tiers={lockerTiers} standings={standings} perRep={perRepComp(comp)} />}
          </>
        )}

        {/* A COMPANY GOAL HAS NO BOARD. One entrant cannot be ranked, so the
            standings list is replaced by the progress the whole card is about
            and then by who has put what into it. */}
        {isOrgGoal(comp) ? (
          <>
            <OrgProgress comp={dispComp} entry={standings[0]} pace={myPace} wide={wide} />
            <Contributors comp={dispComp} deals={deals} users={users} opts={opts}
              open={conOpen} onToggle={() => setConOpen(o => !o)} />
          </>
        ) : (
        <>
        {/* Standings — EVERY entrant, still. */}
        <div className="mt-3 space-y-0.5">
          {standings.length === 0 ? (
            <p className="text-[13px] text-bank-mu px-3 py-2">No participants yet.</p>
          ) : (
            top.map(e => (
              <StandRow key={e.id} e={e} comp={dispComp} deals={deals} users={users} canManage={canManage}
                mine={isMine(e)} teamCtx={teamCtx} onToggleComp={onToggleComp}
                move={movement.get(e.id)} pace={myPace} bar={shareOf(e)} {...rowCols} />
            ))
          )}
          {/* A TIE ACROSS A PRIZE BOUNDARY IS NAMED, NOT RESOLVED (7f). The
              board numbers rows 1..n for display and sorts equal scores in
              entrant order, so handing one of two tied reps the 1st prize and
              the other the 2nd comes down to `participant_ids` order. A prize
              table is a payout and only a person can split it. */}
          {prizeBoundaryTies(standings, dispComp, todayISO()).map((t, i) => (
            <p key={i} className="text-[13px] px-3 py-1.5" style={{ color: WARN }}>
              {t.names.length > 2
                ? `${t.names.slice(0, -1).join(', ')} and ${t.names[t.names.length - 1]}`
                : t.names.join(' and ')} are tied for{' '}
              {t.places.map(placeLabel).join(' / ')} — decide who takes which prize.
            </p>
          ))}

          {/* If the viewer is outside the visible top and not shown, pin their row */}
          {!open && myEntry && myEntry.rank > 5 && (
            <>
              <p className="text-center text-bank-fa text-[13px]">···</p>
              <StandRow e={myEntry} comp={dispComp} deals={deals} users={users} canManage={canManage} mine teamCtx={teamCtx}
                onToggleComp={onToggleComp} move={movement.get(myEntry.id)} pace={myPace} bar={shareOf(myEntry)} {...rowCols} />
            </>
          )}
        </div>

        {(standings.length > 5 || comp.rules) && (
          <button onClick={() => setOpen(o => !o)} aria-expanded={open}
            className="mt-2 flex items-center gap-1 text-[13px] text-bank-mu hover:text-bank-tx transition-colors min-h-[44px] md:min-h-0">
            <ChevronDown size={13} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
            {standings.length > 5
              ? (open ? 'Show top 5 only' : `Show all ${standings.length}`)
              : (open ? 'Hide details' : 'Details')}
          </button>
        )}
        </>
        )}

        {/* EXCLUSIONS, on the rep's side (per Keaton: "I'd want the
            exclusions listed in the competition details for the reps to see as
            well so there's disputes"). Collapsed to one line by default — the
            heading matters less than two things inside it: the rules stated as
            FACTS, and an amber line naming THEIR OWN excluded deal. A rep
            almost never disputes the policy; they dispute where their deal
            went. */}
        <ExclusionNote comp={dispComp} deals={deals} profileId={profileId} />

        {open && comp.rules && (
          <div className="mt-3 p-3 text-[13px] text-bank-mu leading-snug" style={WELL}>
            <p className="text-[13px] font-bold uppercase tracking-wide text-bank-fa mb-1">Rules</p>
            {comp.rules}
          </div>
        )}
      </div>
    </Card>
  )
}

// A clean, share-ready render of one competition's standings — same look as the
// live card, minus the admin buttons / drill-downs — captured to a PNG for
// dropping into Canva, slides, etc. Rendered off-screen only while exporting.
const exHeadCol  = '#8c8a84'
// One line, expandable, plus the viewer's own excluded deal in amber.
// ── The winning moment (Decision 7h) ──────────────────────────────────────
// Keaton's second complaint: "When someone wins nothing happens other than we
// can see it." This is part one — the winner rides at the top of the page for
// a week, with their score and what they won.
//
// It renders on the Live tab even when NOTHING is live, which is the case it
// exists for: the contest that just ended is exactly the one whose winner has
// not been announced, and that tab would otherwise read "no live competitions"
// on the very day someone won.
//
// NOT DISMISSIBLE, unlike the Dashboard's record banners. Those were an alert
// about a problem and Keaton killed them twice; this is recognition, and
// recognition only works if other people see it. It expires by itself after a
// week, so it can never become a permanent fixture.
function WinnerBanner({ races }) {
  if (!races.length) return null
  return (
    <div className="space-y-2 mb-3">
      {races.map(r => {
        const perRep = perRepComp(r.comp)
        const prize = String(r.prize || '').trim()
        return (
          <div key={r.key} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3.5 py-3 rounded-xl"
            style={GOLD_WASH}>
            <Crown size={16} className="text-bank-gold-tx flex-shrink-0" />
            <span className="text-[14px] font-bold text-bank-tx">
              {winnerNames(r.winner)} {r.winner.tied ? 'tied' : 'won'} {raceLabel(r)}
            </span>
            <span className="text-[13px] font-semibold text-bank-mu tabular-nums">
              {fmtScore(r.winner.score, r.comp.metric, perRep)}
            </span>
            {prize && (
              <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-bank-gold-tx">
                <Gift size={13} /> {prize}
              </span>
            )}
            <span className="text-[12px] text-bank-fa ml-auto tabular-nums">{fmtDay(r.end)}</span>
          </div>
        )
      })}
    </div>
  )
}

// Part three — RECORDED. Every contest ever won, with its prize, plus a
// most-wins board. The tally is what makes winning cumulative: a contest that
// ends and vanishes is worth less than one that adds to something you keep.
//
// It computes inside this component ON PURPOSE. `wonRaces` with no `sinceISO`
// is one standings build per finished race, and a year of weekly rounds is 52
// of them — mounting only on the Records tab is what keeps that off the Live
// tab, where the banner asks for a week instead.
function HallOfFame({ comps, deals, users, leads, isAdmin, ghostIds, teamCtx }) {
  const [all, setAll] = useState(false)
  const today = todayISO()
  const races = useMemo(
    () => wonRaces(comps, deals, users, { teamCtx, leads }, today),
    [comps, deals, users, leads, teamCtx, today])
  // A GHOST'S WIN IS HIDDEN WHOLE, never reassigned. Standings are computed
  // with no `hiddenIds` (dropping their row would renumber the board and
  // announce the runner-up as the winner), so suppression happens here: a
  // non-admin simply does not see that race. A gap is what ghosting means.
  const visible = useMemo(
    () => isAdmin ? races : races.filter(r => !r.winner.entries.some(e => ghostIds.has(e.id))),
    [races, isAdmin, ghostIds])
  const board = useMemo(
    () => winsBoard(visible, users, { hiddenIds: isAdmin ? null : ghostIds }),
    [visible, users, isAdmin, ghostIds])
  const shown = all ? visible : visible.slice(0, 10)

  if (!visible.length) return (
    <Card padded={false} className="mt-3">
      <div className="px-4 pt-3.5 pb-1 flex items-center gap-2">
        <Crown size={15} className="text-bank-gold-tx" />
        <h3 className="text-[14px] font-bold text-bank-tx">Hall of Fame</h3>
      </div>
      <EmptyBlock className="py-8">No contest has been won yet.</EmptyBlock>
    </Card>
  )

  return (
    <Card padded={false} className="mt-3">
      <div className="px-4 pt-3.5 pb-2 flex items-center gap-2">
        <Crown size={15} className="text-bank-gold-tx" />
        <h3 className="text-[14px] font-bold text-bank-tx">Hall of Fame</h3>
        <span className="text-[12px] text-bank-fa tabular-nums">
          {visible.length} {visible.length === 1 ? 'win' : 'wins'}
        </span>
      </div>

      {/* MOST WINS. A board of PEOPLE: a team or a 3v3 side win is credited to
          its members, because a side id is generated per contest and a tally
          keyed on it could never add up across two contests. */}
      <div className="px-4 pb-3">
        <div className="text-[12px] font-bold text-bank-mu uppercase tracking-wide mb-1.5">Most wins</div>
        <div className="space-y-1">
          {board.slice(0, 8).map((row, i) => (
            <div key={row.id} className="flex items-center gap-2.5 py-1">
              <span className="w-5 text-[13px] font-bold tabular-nums flex-shrink-0"
                style={{ color: i < 3 ? RANK_COLOR[i + 1] : 'var(--fa)' }}>{i + 1}</span>
              {i === 0 ? <Medal size={13} className="text-bank-gold-tx flex-shrink-0" />
                       : <span className="w-[13px] flex-shrink-0" />}
              <span className="text-[13px] font-semibold text-bank-tx truncate min-w-0">{row.name}</span>
              <span className="text-[13px] font-bold text-bank-tx tabular-nums ml-auto flex-shrink-0">
                {row.wins}
              </span>
              {/* A win you set up yourself is not the same as one you were put
                  in — stated, not policed. */}
              {row.callouts > 0 && (
                <span className="text-[12px] text-bank-fa tabular-nums flex-shrink-0 w-[92px] text-right">
                  {row.callouts} own call-out{row.callouts === 1 ? '' : 's'}
                </span>
              )}
              {row.callouts === 0 && <span className="w-[92px] flex-shrink-0" />}
            </div>
          ))}
        </div>
      </div>

      <div className="px-4 pb-3.5 border-t border-bank-line pt-3">
        <div className="text-[12px] font-bold text-bank-mu uppercase tracking-wide mb-1.5">Every win</div>
        <div className="space-y-1">
          {shown.map(r => {
            const prize = String(r.prize || '').trim()
            return (
              <div key={r.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1">
                <span className="text-[13px] font-semibold text-bank-tx">{winnerNames(r.winner)}</span>
                <span className="text-[13px] text-bank-mu min-w-0">{raceLabel(r)}</span>
                {r.comp?.kind === 'callout' && (
                  <span className="text-[11px] font-semibold text-bank-fa">call-out</span>
                )}
                {prize && (
                  <span className="inline-flex items-center gap-1 text-[12px] text-bank-gold-tx">
                    <Gift size={11} /> {prize}
                  </span>
                )}
                <span className="text-[12px] text-bank-fa tabular-nums ml-auto">{fmtDay(r.end)}</span>
              </div>
            )
          })}
        </div>
        {visible.length > 10 && (
          <button onClick={() => setAll(v => !v)}
            className="mt-2 text-[12px] font-semibold text-bank-gold-tx hover:underline">
            {all ? 'Show the last 10 only' : `Show all ${visible.length}`}
          </button>
        )}
      </div>
    </Card>
  )
}

// ── The revenue clubs (Decision 7j) ───────────────────────────────────────
// Per Keaton, asked whether clubs and the prize locker should merge: "I say the
// clubs are in there as a standing thing and I'd probably want to include
// prizes on them with only some of the higher tiers."
//
// NOTHING MERGED. The clubs keep their own semantics — the HIGHEST rung
// cleared, company-wide revenue, no exclusions, never a count — and gain the
// one thing they were missing. Making them a permanent locker contest was
// considered and rejected: a contest can be deleted, has a countdown, appears
// in Live and carries exclusions, all wrong for a standing recognition tier,
// and it would need four flags saying "this contest isn't really a contest".
//
// It is THE ONE CONTEST THAT NEVER ENDS, so where every other card carries a
// date range this one says "all year" — a countdown would be meaningless.
function ClubsTile({ ladder, rows, me, open, onOpen }) {
  if (!ladder.length) return null
  const val = (r) => Number(r?.totalRevenue ?? 0)
  const mine = rows.find(r => String(r.id) === String(me))
  const prog = clubProgress(val(mine), ladder)
  const view = clubLadderView(val(mine), ladder)
  // A COUNT OF WHO HAS REACHED EACH RUNG, never a claim on it — the locker's
  // own rule ("No, no first come"): four reps at $100k is four prizes.
  const reached = (at) => rows.filter(r => val(r) >= at).length

  return (
    <Card padded={false} className="mb-3 overflow-hidden">
      <button onClick={onOpen} aria-expanded={open}
        className="w-full text-left px-4 py-3.5 hover:opacity-90" style={GOLD_WASH}>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <Trophy size={16} className="text-bank-gold-tx flex-shrink-0" />
          <h2 className="text-[17px] sm:text-[19px] font-bold text-bank-tx">Revenue Clubs</h2>
          <span className="text-[12px] font-bold uppercase tracking-wider px-2 py-[2px] rounded-full"
            style={{ ...SURFACE.raise, borderRadius: 999 }}>all year</span>
          <span className="ml-auto text-[13px] text-bank-mu">
            {prog.club
              ? <><b className="text-bank-gold-tx">{prog.club.name}</b>{prog.next ? ` · ${fmt(prog.toGo)} to ${prog.next.name}` : ' · top of the ladder'}</>
              : prog.next ? `${fmt(prog.toGo)} to your first club` : ''}
          </span>
          <ChevronDown size={15} className={`text-bank-fa transition-transform ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>

      {open && (
        <div className="px-4 py-3.5">
          {/* ── THE WHOLE YEAR IN A LINE (Decision 8) ────────────────────────
              At laptop width the ladder runs LEFT TO RIGHT, which is the one
              thing a phone cannot draw. Cleared rungs are ticked, the one they
              are chasing is ringed, and a rung that pays carries the gift icon.

              IT READS SMALLEST-FIRST, WHICH IS THE OPPOSITE OF THE LIST BELOW,
              AND BOTH ARE DELIBERATE. Vertically the big prizes go on top, per
              Keaton's call on the locker ("smaller prizes on bottom and they
              scroll up to see the bigger items"); horizontally left-to-right
              IS the climb, so the top of the ladder belongs on the right. Do
              not "fix" one to match the other. */}
          <ol className="hidden xl:flex items-stretch gap-1.5 mb-3" aria-label="Club ladder">
            {[...view].reverse().map(r => (
              <li key={r.at} className="flex-1 min-w-0 text-center">
                <div className="flex items-center justify-center h-6">
                  {/* THREE STATES, THREE SHAPES — not three shades. Cleared is
                      FILLED and ticked; the one being chased is a thick ring
                      over a gold wash; a rung that merely pays is a thin
                      outline. A 2px gold border meant BOTH of the last two,
                      which is the hue-alone failure the gold seal had to
                      learn, one card over. */}
                  <span className="inline-flex items-center justify-center w-6 h-6 rounded-full flex-shrink-0"
                    style={r.cleared
                      ? { background: 'var(--gold)', color: 'var(--bg)' }
                      : r.isNext
                      ? { ...GOLD_WASH, border: '3px solid var(--gold)' }
                      : { border: `1px solid ${r.prize ? 'var(--gold)' : 'var(--line)'}`, opacity: r.prize ? 1 : 0.55 }}>
                    {r.cleared && <Check size={13} strokeWidth={3} aria-hidden="true" />}
                  </span>
                </div>
                {/* The connector sits UNDER the pips rather than between them,
                    so a rung's own column keeps a fixed width and the names
                    below line up — a bar drawn between pips makes every column
                    a different size. */}
                <div className="h-[3px] mt-1 rounded-full"
                  style={{ background: r.cleared ? 'var(--gold)' : 'var(--line)' }} />
                <p className={`mt-1.5 text-[13px] font-semibold truncate ${r.cleared ? 'text-bank-gold-tx' : r.isNext ? 'text-bank-tx' : 'text-bank-mu'}`}
                  title={r.name}>{r.name}</p>
                <p className="text-[13px] text-bank-fa tabular-nums">{fmt(r.at)}</p>
                {r.prize && (
                  <p className="text-[13px] text-bank-gold-tx flex items-center justify-center gap-1 min-w-0" title={r.prize}>
                    <Gift size={11} className="flex-shrink-0" aria-hidden="true" /><span className="truncate">{r.prize}</span>
                  </p>
                )}
                <p className="text-[13px] text-bank-mu tabular-nums">{reached(r.at)} in</p>
              </li>
            ))}
          </ol>

          {/* The phone shape, unchanged — BIGGEST-FIRST, per Keaton. */}
          <div className="space-y-1.5 xl:hidden">
          {view.map(r => (
            <div key={r.at} className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 py-1.5 border-t border-bank-line first:border-t-0 first:pt-0">
              {/* An OUTLINED pip marks a rung that pays; a filled one is
                  cleared. Fill and shape, never hue alone. */}
              <span className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                style={r.cleared
                  ? { background: 'var(--gold)' }
                  : { border: `2px solid ${r.prize ? 'var(--gold)' : 'var(--line)'}` }} />
              <span className={`text-[14px] font-semibold ${r.cleared ? 'text-bank-gold-tx' : 'text-bank-tx'}`}>
                {r.name}
              </span>
              <span className="text-[13px] text-bank-fa tabular-nums">{fmt(r.at)}</span>
              {/* A rung with no prize renders as a name and a dash — never a
                  blank where a prize would be, which reads as a missing one. */}
              <span className="text-[13px] flex items-center gap-1 min-w-0">
                {r.prize
                  ? <><Gift size={12} className="text-bank-gold-tx flex-shrink-0" /><span className="text-bank-gold-tx">{r.prize}</span></>
                  : <span className="text-bank-fa">—</span>}
              </span>
              <span className="ml-auto flex items-center gap-2.5 text-[13px]">
                {r.isNextPrize && !r.cleared && (
                  <span className="text-bank-gold-tx font-semibold">{fmt(r.toGo)} to go</span>
                )}
                <span className="text-bank-mu tabular-nums">{reached(r.at)} in</span>
              </span>
            </div>
          ))}
          </div>
          <p className="text-[13px] text-bank-fa pt-1.5">
            Counted on revenue sold this year. You keep a club once you reach it — nobody is pushed out by
            someone overtaking them, and everyone who reaches a prize rung earns it.
          </p>
        </div>
      )}
    </Card>
  )
}

// ── Call-outs needing an answer (Decision 7a) ─────────────────────────────
// "Anything needing an answer sits above the contests" — a call-out waiting on
// you is an ACTION, not a standing, and it is the one notification that writes
// itself: somebody challenged you, by name.
function CalloutInbox({ callouts, users, onRespond, busyId }) {
  if (!callouts.length) return null
  const nameOf = (id) => users.find(u => u.id === id)?.name || 'Someone'
  return (
    <div className="space-y-2 mb-3">
      {/* ONE BAR WITH ITS BUTTONS INLINE at laptop width (Decision 8) — a
          call-out waiting on you is one short question, and three stacked rows
          for it is the vertical budget this pass exists to give back. */}
      {callouts.map(c => (
        <div key={c.id} className="px-3.5 py-3 rounded-xl xl:flex xl:items-center xl:gap-3" style={GOLD_WASH}>
          <div className="xl:flex-1 xl:min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Swords size={15} className="text-bank-gold-tx flex-shrink-0" />
            <span className="text-[14px] font-bold text-bank-tx">
              {nameOf(c.created_by)} called you out
            </span>
            <span className="text-[13px] text-bank-mu">{c.name}</span>
            <span className="text-[13px] text-bank-mu">
              · most {metricLabel(c.metric).toLowerCase()} · {compDateRange(c, todayISO()) || fmtRange(c.start_date, c.end_date)}
            </span>
          </div>
          {String(c.prize || '').trim() && (
            <p className="text-[13px] text-bank-gold-tx mt-1 flex items-center gap-1">
              <Gift size={12} /> {c.prize}
            </p>
          )}
          </div>
          <div className="flex gap-2 mt-2.5 xl:mt-0 xl:flex-shrink-0">
            <PrimaryButton onClick={() => onRespond(c, true)} disabled={busyId === c.id}
              className="px-3 py-2 min-h-[44px] md:min-h-0">
              <Check size={14} /> I'm in
            </PrimaryButton>
            {/* DECLINING IS QUIET — per Keaton, "a public decline means nobody
                ever declines, which means people avoid being called out at
                all." 069's read policy is what enforces it; this just does not
                make a performance of the button. */}
            <SecondaryButton onClick={() => onRespond(c, false)} disabled={busyId === c.id}
              className="px-3 py-2 min-h-[44px] md:min-h-0">
              No thanks
            </SecondaryButton>
          </div>
        </div>
      ))}
    </div>
  )
}

// The admin gate. Keaton reversed an earlier "no approval needed" to "It needs
// admin approval for now" — "for now", which is why it is a SETTING
// (`callout_requires_approval`) rather than a branch.
//
// ACCEPT FIRST, APPROVE SECOND: the other order has an admin reviewing
// challenges that then get declined.
function CalloutApprovals({ callouts, users, onApprove, busyId }) {
  if (!callouts.length) return null
  const nameOf = (id) => users.find(u => u.id === id)?.name || 'Someone'
  return (
    <Card padded={false} className="mb-3">
      <div className="px-4 pt-3.5 pb-2 flex items-center gap-2">
        <Swords size={15} className="text-bank-gold-tx" />
        <h3 className="text-[14px] font-bold text-bank-tx">Call-outs to approve</h3>
        <span className="text-[12px] text-bank-fa tabular-nums">{callouts.length}</span>
      </div>
      <div className="px-4 pb-3.5 space-y-2">
        {callouts.map(c => (
          <div key={c.id} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-1.5 border-t border-bank-line first:border-t-0 pt-2.5 first:pt-0">
            <span className="text-[13px] font-semibold text-bank-tx">{c.name}</span>
            <span className="text-[13px] text-bank-mu min-w-0">
              {nameOf(c.created_by)} · most {metricLabel(c.metric).toLowerCase()} · {fmtRange(c.start_date, c.end_date)}
            </span>
            {String(c.prize || '').trim() && (
              <span className="text-[13px] text-bank-gold-tx inline-flex items-center gap-1">
                <Gift size={11} /> {c.prize}
              </span>
            )}
            <span className="flex gap-2 ml-auto">
              <PrimaryButton onClick={() => onApprove(c, true)} disabled={busyId === c.id}
                className="px-3 py-1.5 min-h-[44px] md:min-h-0">Approve</PrimaryButton>
              <SecondaryButton onClick={() => onApprove(c, false)} disabled={busyId === c.id}
                className="px-3 py-1.5 min-h-[44px] md:min-h-0">Refuse</SecondaryButton>
            </span>
          </div>
        ))}
      </div>
    </Card>
  )
}

// A challenger's own challenge, still waiting. Without this their call-out
// simply vanishes from the page after they send it — it is not live yet and it
// is not in anyone's inbox but the people they called out.
function MyPendingCallouts({ callouts, users, profileId }) {
  if (!callouts.length) return null
  const nameOf = (id) => users.find(u => u.id === id)?.name || null
  return (
    <div className="space-y-1 mb-3">
      {callouts.map(c => (
        <p key={c.id} className="text-[13px] px-3.5 py-2 rounded-xl text-bank-mu" style={SURFACE.well}>
          <Swords size={12} className="inline mr-1.5 text-bank-fa" />
          <b className="text-bank-tx">{c.name}</b> — {calloutLine(c, nameOf, profileId)}
        </p>
      ))}
    </div>
  )
}

function ExclusionNote({ comp, deals, profileId }) {
  const [open, setOpen] = useState(false)
  const facts = useMemo(() => exclusionFacts(comp), [comp])
  const mine = useMemo(() => myExcludedDeals(comp, deals, profileId), [comp, deals, profileId])
  // A contest with nothing but the always-on rule and nothing of the viewer's
  // excluded says nothing — one line of boilerplate on every card is noise.
  if (facts.length <= 1 && mine.length === 0) return null
  return (
    <div className="mt-3">
      <button onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="flex items-center gap-1 text-[13px] text-bank-mu hover:text-bank-tx transition-colors min-h-[44px] md:min-h-0">
        <ChevronDown size={13} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        Exclusions{facts.length > 1 ? ` · ${facts.length - 1} rule${facts.length === 2 ? '' : 's'}` : ''}
      </button>
      {mine.length > 0 && (
        <p className="text-[13px] mt-1" style={{ color: 'var(--warn)' }}>
          {mine.length === 1
            ? `1 of your deals is excluded. ${mine[0].deal.customer_name || 'Deal'} — ${fmt(Number(mine[0].deal.baseline_revenue) || 0)}, ${mine[0].reason}.`
            : `${mine.length} of your deals are excluded — open this for the list.`}
        </p>
      )}
      {open && (
        <div className="mt-1.5 p-3 text-[13px] text-bank-mu leading-snug space-y-1" style={WELL}>
          {facts.map((f, i) => <p key={i}>{f}</p>)}
          {mine.length > 1 && (
            <div className="pt-1.5 space-y-0.5" style={{ borderTop: '1px solid var(--line)' }}>
              {mine.map(m => (
                <p key={m.deal.id} style={{ color: 'var(--warn)' }}>
                  {m.deal.customer_name || 'Deal'} — {fmt(Number(m.deal.baseline_revenue) || 0)}, {m.reason}.
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function CompetitionExportCard({ comp, deals, users, ghostIds, teamCtx, leads = [] }) {
  // Hide ghost names (this image is a team-facing artifact, like what non-admins see).
  const standings = competitionStandings(comp, deals, users, { hiddenIds: ghostIds, teamCtx, leads })
  const perRep = perRepComp(comp)
  // This card renders at its own sizes (14px bold / 12px), so it measures
  // with its own fonts rather than borrowing the live card's numbers.
  const exCols = scoreCols(standings, comp,
    { style: { fontSize: '14px', fontWeight: 700 } },
    { style: { fontSize: '12px', fontWeight: 400 } })
  const status = competitionStatus(comp, todayISO())
  const st = STATUS[status]
  return (
    <div style={{ width: 880, background: '#131416', padding: 28, fontFamily: 'Inter, Arial, sans-serif' }}>
      <div style={{ background: '#1c1e21', border: '1px solid #2c2f33', borderRadius: 16, padding: 24 }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 4 }}>
          <span style={{ fontSize: 22 }}>🏆</span>
          <h3 style={{ fontSize: 22, fontWeight: 800, color: '#ede7da', margin: 0 }}>{comp.name}</h3>
          <span style={{ fontSize: 11, fontWeight: 600, color: st.color, border: `1px solid ${st.color}40`, borderRadius: 999, padding: '2px 10px' }}>{st.label}</span>
        </div>
        <p style={{ fontSize: 13, color: '#a19e97', margin: '2px 0 0' }}>
          {typeLabel(comp.type)} · {metricLabel(comp.metric)} · {fmtRange(comp.start_date, comp.end_date)}
        </p>
        <p style={{ fontSize: 11, color: exHeadCol, margin: '2px 0 0' }}>
          {creditLabel(comp.credit_mode)}
          {comp.goal_mode === 'target' && comp.goal_target ? ` · Goal ${fmtScore(Number(comp.goal_target), comp.metric, perRep)}` : ''}
          {perRep && (comp.excluded_ids || []).length > 0 ? ` · ${comp.excluded_ids.length} rep${comp.excluded_ids.length === 1 ? '' : 's'} excluded` : ''}
        </p>
        {comp.description && <p style={{ fontSize: 13, color: '#a19e97', margin: '8px 0 0' }}>{comp.description}</p>}

        {/* Standings (full) */}
        <div style={{ marginTop: 16 }}>
          {standings.length === 0 ? (
            <p style={{ fontSize: 13, color: exHeadCol, padding: '8px 0' }}>No participants yet.</p>
          ) : standings.map(e => {
            const rc = RANK_COLOR[e.rank]
            const hasTarget = e.target > 0
            return (
              <div key={e.id} style={{ marginBottom: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 12px', borderRadius: 8, background: e.rank <= 3 ? '#23262a' : '#131416' }}>
                  <span style={{ width: 28, textAlign: 'center', fontSize: 15, fontWeight: 700, color: rc || '#a19e97' }}>
                    {e.rank <= 3 ? ['🥇', '🥈', '🥉'][e.rank - 1] : e.rank}
                  </span>
                  <span style={{ flex: 1, fontSize: 14, color: '#ede7da', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</span>
                  {e.earned && <span style={{ fontSize: 11, fontWeight: 700, color: '#a9c4b2', border: '1px solid #a9c4b2', borderRadius: 999, padding: '2px 8px' }}>🎉 Earned</span>}
                  {/* Same measured columns as the live card — this is the
                      image that gets pasted into a slide, so it is the one
                      that most needs the figures to line up. */}
                  <span style={{ minWidth: exCols.score, fontSize: 14, fontWeight: 700, color: '#ede7da', whiteSpace: 'nowrap', flexShrink: 0 }}>
                    {scoreParts(e, comp).primary}
                  </span>
                  {exCols.sub > 0 && (
                    <span style={{ minWidth: exCols.sub, fontSize: 12, color: '#a19e97', whiteSpace: 'nowrap', flexShrink: 0 }}>
                      {scoreParts(e, comp).sub ? `· ${scoreParts(e, comp).sub}` : ''}
                    </span>
                  )}
                </div>
                {hasTarget && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 12px 6px' }}>
                    <span style={{ width: 28, flexShrink: 0 }} />
                    <div style={{ flex: 1, height: 6, borderRadius: 999, background: '#23262a', overflow: 'hidden' }}>
                      <div style={{ height: '100%', width: `${Math.min((e.progress || 0) * 100, 100)}%`, background: e.earned ? '#a9c4b2' : '#ede7da', borderRadius: 999 }} />
                    </div>
                    <span style={{ fontSize: 10, color: exHeadCol, whiteSpace: 'nowrap' }}>of {fmtScore(e.target, comp.metric, perRep)}</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Footer / branding */}
        <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid #2c2f33', display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: '#bfa46c', letterSpacing: 0.5 }}>TURF TIME</span>
          <span style={{ fontSize: 11, color: exHeadCol }}>{format(new Date(), 'MMM d, yyyy')}</span>
        </div>
      </div>
    </div>
  )
}

// ── PRESENT MODE ──────────────────────────────────────────────────────────
// A live board for a meeting, at a size a room can read, with nothing else on
// screen. The copy-image button already existed for pasting standings into
// Canva; a PNG is a snapshot of a moment, and this is the same board still
// updating while you talk over it.
function PresentOverlay({ comp, standings, movement, onClose }) {
  useEffect(() => {
    const onKey = (ev) => { if (ev.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])
  const perRep = perRepComp(comp)
  const prize = String(comp.prize || '').trim()
  // The type scales to the size of the field, so a twenty-person board still
  // lands on one screen instead of scrolling out of sight mid-meeting.
  const dense = standings.length > 12
  const MEDAL = { 1: '🥇', 2: '🥈', 3: '🥉' }
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto" style={{ background: 'var(--bg)' }}
      role="dialog" aria-modal="true" aria-label={`${comp.name} standings`}>
      <div className="max-w-[1100px] mx-auto px-6 md:px-10 py-8 md:py-10">
        <div className="flex items-start justify-between gap-6">
          <div className="min-w-0">
            <h2 className="text-[34px] md:text-[44px] font-extrabold text-bank-tx leading-none tracking-[-0.02em]">{comp.name}</h2>
            <p className="text-[15px] md:text-[17px] text-bank-mu mt-2">
              {typeLabel(comp.type)} · {metricLabel(comp.metric)} · {fmtRange(comp.start_date, comp.end_date)}
            </p>
            {prize && (
              <p className="text-[17px] md:text-[20px] font-bold mt-2 flex items-center gap-2" style={{ color: 'var(--gold-tx)' }}>
                <Gift size={18} /> {prize}
              </p>
            )}
          </div>
          <div className="flex items-start gap-3 flex-shrink-0">
            <Countdown comp={comp} big />
            <IconButton onClick={onClose} title="Close (Esc)" aria-label="Close present mode"><X size={16} /></IconButton>
          </div>
        </div>

        <div className="mt-7 md:mt-9">
          {standings.map(e => {
            const lock = e.locker
            return (
              <div key={e.id} className={`flex items-center gap-4 border-b border-bank-line ${dense ? 'py-2' : 'py-3'}`}>
                <span className={`flex-shrink-0 text-center font-bold tabular-nums ${dense ? 'text-[20px] w-10' : 'text-[26px] w-12'}`}
                  style={{ color: RANK_COLOR[e.rank] || 'var(--mu)' }}>
                  {e.rank <= 3 ? MEDAL[e.rank] : e.rank}
                </span>
                <span className={`flex-1 min-w-0 truncate font-semibold text-bank-tx ${dense ? 'text-[19px]' : 'text-[24px]'}`}>{e.name}</span>
                {lock && lock.total > 0 && (
                  <span className="hidden md:flex items-center gap-[3px] flex-shrink-0" aria-hidden="true">
                    {Array.from({ length: lock.total }, (_, i) => (
                      <span key={i} className={dense ? 'w-[9px] h-[9px]' : 'w-[11px] h-[11px]'} style={{ borderRadius: 3, background: i < lock.unlocked ? 'var(--gold)' : 'var(--line)' }} />
                    ))}
                  </span>
                )}
                {lock && lock.total > 0 && (
                  <span className={`flex-shrink-0 font-semibold tabular-nums text-bank-mu ${dense ? 'text-[16px]' : 'text-[19px]'}`}>
                    {lock.unlocked}/{lock.total}
                  </span>
                )}
                {e.earned && <span className={dense ? 'text-[16px]' : 'text-[19px]'} style={{ color: POS }}>🎉</span>}
                <span className="flex-shrink-0 w-10 text-right"><Movement move={movement.get(e.id)} size={dense ? 14 : 17} /></span>
                <span className={`flex-shrink-0 text-right font-extrabold tabular-nums text-bank-tx ${dense ? 'text-[20px]' : 'text-[26px]'}`}>
                  {fmtScore(e.score, comp.metric, perRep)}
                </span>
              </div>
            )
          })}
        </div>
        <p className="mt-6 text-[13px] text-bank-fa">Esc to close · arrows show places gained since last week</p>
      </div>
    </div>
  )
}

// ── YOUR SPOT ─────────────────────────────────────────────────────────────
// A rep opens this page to ask one thing: where am I. Before this they had to
// hunt for their own name on every board, and on a target contest the top of
// the board is the people who have already won, so they were scrolling.
// One row per LIVE contest they are actually in; nothing when that is none.
function YourSpot({ comps, deals, users, profile, teamCtx, isAdmin, ghostIds, leads = [] }) {
  const rows = useMemo(() => {
    if (!profile?.id) return []
    const hiddenIds = isAdmin ? null : ghostIds
    const opts = { hiddenIds, teamCtx, leads }
    const me = users.find(u => u.id === profile.id)
    const myTeamKey = me ? teamKeyFor(me, teamCtx?.heads ?? new Set()) : null
    const out = []
    for (const c of comps) {
      const standings = competitionStandings(c, deals, users, opts)
      const mine = standings.find(myEntryMatcher(c, profile.id, myTeamKey, me?.manager_id ?? null))
      if (!mine) continue
      const ahead = mine.rank > 1 ? standings[mine.rank - 2] : null
      out.push({
        comp: c, mine, count: standings.length, ahead,
        gap: ahead ? ahead.score - mine.score : 0,
        move: standingsMovement(c, deals, users, opts, todayISO()).get(mine.id) || null,
        pace: compPace(c, mine.score, todayISO()),
      })
    }
    return out
  }, [comps, deals, users, profile, teamCtx, isAdmin, ghostIds, leads])

  if (!rows.length) return null
  const me = users.find(u => u.id === profile?.id)
  return (
    <div className="mb-3 rounded-2xl overflow-hidden"
      style={{ background: 'color-mix(in srgb, var(--gold) 7%, var(--card))',
               border: '1px solid color-mix(in srgb, var(--gold) 32%, transparent)' }}>
      <div className="flex items-center gap-3 px-4 pt-3.5 pb-2">
        <span className="w-9 h-9 rounded-full flex items-center justify-center text-[13px] font-bold flex-shrink-0"
          style={{ background: 'var(--card)', border: '1px solid color-mix(in srgb, var(--gold) 45%, transparent)', color: 'var(--gold-tx)' }}>
          {initialsOf(me?.name)}
        </span>
        <div className="min-w-0">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-bank-fa">Your spot</p>
          <p className="text-[14px] font-bold text-bank-tx truncate">{me?.name || 'You'}</p>
        </div>
      </div>
      <div className="px-4 pb-3.5">
        {rows.map(({ comp, mine, count, ahead, gap, move, pace }) => {
          const perRep = perRepComp(comp)
          const lock = mine.locker
          return (
            <div key={comp.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 border-t border-bank-line first:border-t-0">
              <span className="text-[13px] font-semibold text-bank-tx min-w-0 flex-1 truncate">{comp.name}</span>
              {/* A COMPANY GOAL HAS NO RANK. One entrant made this read
                  "#1 of 1", which is true and says nothing — and the arrow
                  beside it would be movement against a field of one. */}
              <span className="flex items-center gap-2 whitespace-nowrap">
                {isOrgGoal(comp) ? (
                  <span className="text-[13px] font-semibold" style={{ color: 'var(--gold-tx)' }}>Everyone</span>
                ) : (
                  <>
                    <span className="text-[15px] font-extrabold tabular-nums" style={{ color: 'var(--gold-tx)' }}>#{mine.rank}</span>
                    <span className="text-[13px] text-bank-fa tabular-nums">of {count}</span>
                    <Movement move={move} size={13} />
                  </>
                )}
              </span>
              <span className="text-[14px] font-bold text-bank-tx whitespace-nowrap tabular-nums">
                {fmtScore(mine.score, comp.metric, perRep)}
              </span>
              {lock && lock.total > 0 && (
                <span className="text-[13px] font-semibold whitespace-nowrap tabular-nums" style={{ color: 'var(--gold-tx)' }}>
                  {lock.unlocked}<span className="text-bank-fa font-normal"> / {lock.total} prizes</span>
                </span>
              )}
              {/* On a company goal there is nobody to be ahead of or behind,
                  so the gap is to the GOAL. Without this it read "out in
                  front" of a field of one. */}
              {isOrgGoal(comp)
                ? (mine.earned
                    ? <span className="text-[13px] whitespace-nowrap" style={{ color: POS }}>🎉 goal hit</span>
                    : <span className="text-[13px] text-bank-mu whitespace-nowrap tabular-nums">
                        {fmtScore(Math.max(0, (Number(comp.goal_target) || 0) - mine.score), comp.metric)} to go, together
                      </span>)
                : mine.earned
                ? <span className="text-[13px] whitespace-nowrap" style={{ color: POS }}>🎉 all of it</span>
                : lock?.next
                  ? <span className="text-[13px] text-bank-mu min-w-0 truncate">{fmtScore(lock.toGo, comp.metric, perRep)} to {lock.next.prize || 'the next prize'}</span>
                  : ahead
                    // A zero gap is a TIE, not "$0.00 behind" — which is what
                    // it read as for every rep on a board where nobody has
                    // scored yet, i.e. the first week of every contest.
                    ? gap > 0
                      ? <span className="text-[13px] text-bank-mu min-w-0 truncate">
                          {fmtScore(gap, comp.metric, perRep)} behind {ahead.name}
                          {/* THE WHOLE POINT OF 7f: "$3,100 behind 2nd" only
                              means something when 2nd is worth something. */}
                          {(() => {
                            const pz = prizeForRank(ahead.rank, count, comp)
                            return pz ? <span className="text-bank-gold-tx"> · {placeLabel(pz.place)} takes {pz.prize}</span> : null
                          })()}
                        </span>
                      : <span className="text-[13px] text-bank-mu min-w-0 truncate">level with {ahead.name}</span>
                    : <span className="text-[13px] whitespace-nowrap" style={{ color: POS }}>out in front</span>}
              {pace && (
                <span className="text-[13px] text-bank-fa whitespace-nowrap">
                  {lock && lock.total > 0
                    ? `pace: ${pace.paceUnlocked} of ${pace.tiers}`
                    : `pace: ${fmtScore(pace.projected, comp.metric, perRep)}`}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const slugName = (s) => String(s || 'competition').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'competition'

// One record tile: value (ivory; the `teal` prop is the legacy rep flag), holder, when — plus a
// live chip when the current period is chasing (watch) or beating (new) it.
function RecordTile({ label, value, holder, when, teal, rec, metric }) {
  const fmtVal = (v) => metric === 'deals' ? `${v} deal${v === 1 ? '' : 's'}` : fmt(v)
  // WHO is chasing it. The chip used to say only that a record was falling,
  // which left you guessing whose (per Keaton) — and the name above it is the
  // CURRENT HOLDER, who is often not the one beating it. `pickEntityRecord`
  // already resolves the running period's leader; company records carry no
  // name because the holder is the company.
  const chaser = rec?.current?.holderName ? `${rec.current.holderName}, ` : ''
  const chip = rec?.status === 'new'
    ? `🔥 NEW RECORD — ${chaser}${fmtVal(rec.current.value)} in progress`
    : rec?.status === 'watch'
      ? `🔥 RECORD WATCH — ${chaser}${fmtVal(rec.current.value)} so far`
      : null
  return (
    <div className="rounded-xl p-3 relative" style={SURFACE.raise}>
      <p className="text-[13px] font-semibold uppercase tracking-wide text-bank-fa pr-2 leading-tight">{label}</p>
      <p className={`text-[18px] font-extrabold mt-1 leading-tight tabular-nums text-bank-tx`} data-rep={teal ? 1 : undefined}>
        {value != null ? fmtVal(value) : '—'}
      </p>
      {holder && <p className="text-[13px] text-bank-mu mt-0.5"><span className="font-semibold text-bank-tx">{holder}</span></p>}
      {when && <p className="text-[13px] text-bank-fa mt-0.5">{when}</p>}
      {chip && (
        <p className="text-[12px] font-extrabold tracking-wide mt-1.5 px-2 py-0.5 rounded-full inline-block"
          style={{ color: WARN, border: '1px solid rgba(210,160,116,0.45)', background: 'rgba(210,160,116,0.10)' }}>
          {chip}
        </p>
      )}
    </div>
  )
}

// One person's own record, live. `status: 'new'` = already past their best
// this period, `'watch'` = closing in on it. The mark they are chasing is
// always printed beside it — "a personal best" means nothing without the
// number it beat.
function PersonalBestRow({ r }) {
  const isNew = r.status === 'new'
  const val = (v) => (r.unit === 'deals' ? `${v} deal${v === 1 ? '' : 's'}` : fmt(v))
  return (
    <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl"
      style={isNew
        ? { background: 'rgba(210,160,116,0.10)', border: '1px solid rgba(210,160,116,0.4)' }
        : SURFACE.raise}>
      <span className="text-[13px] flex-shrink-0">{isNew ? '\u{1F525}' : '\u2191'}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-bank-tx truncate">{r.name}</span>
        <span className="block text-[13px] text-bank-mu truncate">
          {r.title} · {r.periodLabel}
        </span>
      </span>
      <span className="text-right flex-shrink-0">
        <span className="block text-[13px] font-extrabold tabular-nums"
          style={{ color: isNew ? WARN : 'var(--tx)' }}>{val(r.value)}</span>
        <span className="block text-[13px] text-bank-mu tabular-nums">
          {isNew ? `past ${val(r.best)} · ${r.bestLabel}`
            : r.value >= r.best ? `matched ${val(r.best)} · ${r.bestLabel}`
            : `${Math.round(r.pct * 100)}% of ${val(r.best)} · ${r.bestLabel}`}
        </span>
      </span>
    </div>
  )
}

// The all-time Record Book — company bests (with live record-watch) + rep
// bests. Sits at the bottom of the page; visible to everyone.
function RecordBook({ deals, users, isAdmin, dataStartDate, teamCtx }) {
  const book = useMemo(
    () => buildRecordBook(deals, { users, isAdmin, dataStartDate, todayISO: todayISO(), teamCtx }),
    [deals, users, isAdmin, dataStartDate, teamCtx]
  )
  // A SECOND book built as a non-admin, used ONLY for the export. It reuses
  // the engine's own ghost rule (records.js drops a ghost's deals from the rep
  // buckets entirely when isAdmin is false, so the next-best non-ghost holds
  // the record) rather than stripping names here. The export leaves the
  // building, so a ghost never rides along even for an admin who sees them on
  // screen — same rule as the Dashboard leaderboard's copy.
  const shareBook = useMemo(
    () => (isAdmin
      ? buildRecordBook(deals, { users, isAdmin: false, dataStartDate, todayISO: todayISO(), teamCtx })
      : book),
    [deals, users, isAdmin, dataStartDate, teamCtx, book]
  )
  // Who is beating or closing in on THEIR OWN best — a different question
  // from the company-wide rep records above, which the same two or three
  // people hold forever (per Keaton: "highlight who's having a break out
  // performance and on cusp of setting a personal record or did").
  // Week | Month | Quarter, stepped back by `pbBack` (0 = the live one).
  // Five days into a month nobody is near their best, so reviewing the month
  // that just ENDED is the common case (per Keaton).
  const [pbPeriod, setPbPeriod] = useState('month')
  const [pbBack, setPbBack] = useState(0)
  const pbWatch = useMemo(
    () => personalBestWatch(deals, {
      users, isAdmin, dataStartDate, todayISO: todayISO(), period: pbPeriod, offset: pbBack }),
    [deals, users, isAdmin, dataStartDate, pbPeriod, pbBack]
  )
  // Ghost-free copy for the export, same rule as shareBook.
  const sharePb = useMemo(
    () => (isAdmin
      ? personalBestWatch(deals, {
          users, isAdmin: false, dataStartDate, todayISO: todayISO(), period: pbPeriod, offset: pbBack })
      : pbWatch),
    [deals, users, isAdmin, dataStartDate, pbPeriod, pbBack, pbWatch]
  )
  const pbLabel = pbPeriodLabel(pbPeriod, pbPeriodKey(pbPeriod, todayISO(), pbBack))
  // Render whenever there is ANY rep history, NOT just when the chosen
  // period has rows. Gating on the rows unmounted the whole section the
  // moment you picked a period with none — taking the control that got you
  // there with it, with no way back. A feature that hides itself on an empty
  // day is also undiscoverable; the empty state says what it means instead.
  const [copied, setCopied] = useState(false)
  const [copiedImg, setCopiedImg] = useState(false)
  const cardRef = useRef(null)
  const c = book.company, r = book.reps, t = book.teams
  const hasAny = Object.values(c).some(x => x.best || x.current) || Object.values(r).some(Boolean)

  // Copy the whole book as ONE table for a Canva slide (per Keaton). Section
  // bands keep company / rep / team apart without spending a column on it.
  async function copyBook() {
    const sc = shareBook.company, sr = shareBook.reps, st = shareBook.teams
    const val = (v, metric) => v == null ? '—' : metric === 'deals' ? `${v} deal${v === 1 ? '' : 's'}` : fmt(v)
    // The card's 🔥 chips are REAL DATA the first version of this export
    // dropped — a record being beaten right now is the most slide-worthy
    // thing on there. The column only appears when something is live, so a
    // quiet month doesn't paste an empty column.
    // Names the chaser too — on a slide the Who column reads as the record
    // HOLDER, so a live line with no name looks like the same person.
    const now = (rec, metric) => {
      if (rec?.status !== 'new' && rec?.status !== 'watch') return ''
      const who = rec.current?.holderName ? `${rec.current.holderName}, ` : ''
      return rec.status === 'new'
        ? `🔥 NEW RECORD — ${who}${val(rec.current.value, metric)} in progress`
        : `🔥 Record watch — ${who}${val(rec.current.value, metric)} so far`
    }
    const line = (label, rec, metric) =>
      [label, val(rec?.best?.value, metric), rec?.best?.holderName || '', rec?.best?.label || '', now(rec, metric)]
    const rows = [
      { section: 'Company records' },
      line('Biggest month — revenue', sc.revMonth),
      line('Biggest week — revenue',  sc.revWeek),
      line('Biggest day — revenue',   sc.revDay),
      line('Most deals — month', sc.dealsMonth, 'deals'),
      line('Most deals — week',  sc.dealsWeek,  'deals'),
      line('Most deals — day',   sc.dealsDay,   'deals'),
      { section: 'Rep records' },
      line('Biggest rep month', sr.revMonth),
      line('Biggest rep week',  sr.revWeek),
      line('Biggest rep day',   sr.revDay),
      ['Biggest single deal', val(sr.biggestDeal?.value), sr.biggestDeal?.holderName || '', sr.biggestDeal?.when || '', ''],
      line('Most deals — rep month', sr.dealsMonth, 'deals'),
      line('Most deals — rep week',  sr.dealsWeek,  'deals'),
    ]
    if (st && Object.values(st).some(x => x.best)) {
      rows.push({ section: 'Team records' },
        line('Biggest team month', st.revMonth),
        line('Biggest team week',  st.revWeek),
        line('Biggest team day',   st.revDay),
        line('Most deals — team month', st.dealsMonth, 'deals'),
        line('Most deals — team week',  st.dealsWeek,  'deals'),
        line('Most deals — team day',   st.dealsDay,   'deals'))
    }
    // Personal bests ride along as their own band — the card shows them, so
    // an export that dropped them would be the same lie-by-omission the
    // missing "Right now" column was.
    if (sharePb.length) {
      const pv = (x, v) => (x.unit === 'deals' ? `${v} deal${v === 1 ? '' : 's'}` : fmt(v))
      rows.push({ section: `Personal bests in play · ${pbLabel}` },
        ...sharePb.map(x => [
          x.title, pv(x, x.value), x.name, x.periodLabel,
          x.status === 'new'
            ? `\u{1F525} PERSONAL BEST \u2014 past ${pv(x, x.best)} (${x.bestLabel})`
            : x.value >= x.best
              ? `matched their best of ${pv(x, x.best)} (${x.bestLabel})`
              : `${Math.round(x.pct * 100)}% of ${pv(x, x.best)} (${x.bestLabel})`,
        ]))
    }
    // Drop the live column entirely when nothing is in progress, rather than
    // pasting a column of blanks into a slide.
    const anyLive = rows.some(r => !r.section && r[4])
    const cols = ['Record', 'Value', 'Who', 'When']
    const out = anyLive
      ? rows
      : rows.map(r => (r.section ? r : r.slice(0, 4)))
    if (anyLive) cols.push('Right now')
    // Only the VALUE column is numeric; Who / When / Right now read better left.
    if (await copyTable(cols, out, { rightFrom: 1 })) {
      setCopied(true); setTimeout(() => setCopied(false), 1800)
    }
  }

  // Copy the card EXACTLY as it looks — colours, the 🔥 record-watch chips,
  // the lot. For a slide that beats a table, which can only ever carry the
  // words. Same approach the competition cards on this page already use.
  // `filter` drops the button row so the snapshot isn't of itself.
  async function copyImage() {
    const node = cardRef.current
    if (!node) return
    const opts = { pixelRatio: 2, cacheBust: true, backgroundColor: '#1c1e21',
                   filter: (n) => !(n.dataset && n.dataset.noExport) }
    try {
      const blob = await toBlob(node, opts)
      if (!blob) return
      if (navigator.clipboard && window.ClipboardItem) {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })])
        setCopiedImg(true); setTimeout(() => setCopiedImg(false), 1800)
        return
      }
      // Clipboard images unsupported — hand over a file instead of failing.
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = 'record-book.png'; a.click()
      URL.revokeObjectURL(url)
      setCopiedImg(true); setTimeout(() => setCopiedImg(false), 1800)
    } catch { /* snapshot failed — the table button still works */ }
  }

  if (!hasAny) return null
  return (
    <div ref={cardRef} className="mt-6 rounded-2xl p-4 md:p-5" style={SURFACE.card}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-baseline gap-2.5 flex-wrap">
          <h2 className="text-[15px] font-extrabold text-bank-tx">📖 Record Book</h2>
          <p className="text-[13px] text-bank-mu">All-time bests · completed periods only · since {dataStartDate ? format(new Date(dataStartDate + 'T12:00:00'), 'MMMM yyyy') : 'the beginning'}</p>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0" data-no-export="1">
          <SecondaryButton onClick={copyImage} active={copiedImg}
            title="Copy the card as a picture — exactly what you see, chips and all. Best for a slide.">
            {copiedImg ? <Check size={12} /> : <ImageIcon size={12} />}{copiedImg ? 'Copied' : 'Copy image'}
          </SecondaryButton>
          <SecondaryButton onClick={copyBook} active={copied}
            title="Copy as a table you can restyle — pastes into Canva, Sheets or Docs as editable text">
            {copied ? <Check size={12} /> : <Copy size={12} />}{copied ? 'Copied' : 'Copy table'}
          </SecondaryButton>
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mt-3">
        <div>
          <p className="text-[13px] font-bold uppercase tracking-wide text-bank-fa mb-2">Company records</p>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5">
            <RecordTile label="Biggest Month — Revenue" value={c.revMonth.best?.value} when={c.revMonth.best?.label} rec={c.revMonth} />
            <RecordTile label="Biggest Week — Revenue"  value={c.revWeek.best?.value}  when={c.revWeek.best?.label}  rec={c.revWeek} />
            <RecordTile label="Biggest Day — Revenue"   value={c.revDay.best?.value}   when={c.revDay.best?.label}   rec={c.revDay} />
            <RecordTile label="Most Deals — Month" metric="deals" value={c.dealsMonth.best?.value} when={c.dealsMonth.best?.label} rec={c.dealsMonth} />
            <RecordTile label="Most Deals — Week"  metric="deals" value={c.dealsWeek.best?.value}  when={c.dealsWeek.best?.label}  rec={c.dealsWeek} />
            <RecordTile label="Most Deals — Day"   metric="deals" value={c.dealsDay.best?.value}   when={c.dealsDay.best?.label}   rec={c.dealsDay} />
          </div>
        </div>
        <div>
          <p className="text-[13px] font-bold uppercase tracking-wide text-bank-fa mb-2">Rep records</p>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5">
            <RecordTile teal label="Biggest Rep Month" value={r.revMonth.best?.value} holder={r.revMonth.best?.holderName} when={r.revMonth.best?.label} rec={r.revMonth} />
            <RecordTile teal label="Biggest Rep Week"  value={r.revWeek.best?.value}  holder={r.revWeek.best?.holderName}  when={r.revWeek.best?.label}  rec={r.revWeek} />
            <RecordTile teal label="Biggest Single Deal" value={r.biggestDeal?.value} holder={r.biggestDeal?.holderName} when={r.biggestDeal?.when} />
            <RecordTile teal label="Most Deals — Rep Month" metric="deals" value={r.dealsMonth.best?.value} holder={r.dealsMonth.best?.holderName} when={r.dealsMonth.best?.label} rec={r.dealsMonth} />
            <RecordTile teal label="Most Deals — Rep Week"  metric="deals" value={r.dealsWeek.best?.value}  holder={r.dealsWeek.best?.holderName}  when={r.dealsWeek.best?.label}  rec={r.dealsWeek} />
            <RecordTile teal label="Biggest Rep Day" value={r.revDay.best?.value} holder={r.revDay.best?.holderName} when={r.revDay.best?.label} rec={r.revDay} />
          </div>
        </div>
      </div>

      {t && Object.values(t).some(x => x.best) && (
        <div className="mt-4">
          <p className="text-[13px] font-bold uppercase tracking-wide text-bank-fa mb-2">Team records</p>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <RecordTile label="Biggest Team Month" value={t.revMonth.best?.value} holder={t.revMonth.best?.holderName} when={t.revMonth.best?.label} rec={t.revMonth} />
            <RecordTile label="Biggest Team Week"  value={t.revWeek.best?.value}  holder={t.revWeek.best?.holderName}  when={t.revWeek.best?.label}  rec={t.revWeek} />
            <RecordTile label="Biggest Team Day"   value={t.revDay.best?.value}   holder={t.revDay.best?.holderName}   when={t.revDay.best?.label}   rec={t.revDay} />
            <RecordTile label="Most Deals — Team Month" metric="deals" value={t.dealsMonth.best?.value} holder={t.dealsMonth.best?.holderName} when={t.dealsMonth.best?.label} rec={t.dealsMonth} />
            <RecordTile label="Most Deals — Team Week"  metric="deals" value={t.dealsWeek.best?.value}  holder={t.dealsWeek.best?.holderName}  when={t.dealsWeek.best?.label}  rec={t.dealsWeek} />
            <RecordTile label="Most Deals — Team Day"   metric="deals" value={t.dealsDay.best?.value}   holder={t.dealsDay.best?.holderName}   when={t.dealsDay.best?.label}   rec={t.dealsDay} />
          </div>
        </div>
      )}

      {/* ── Personal bests in play ───────────────────────────────────────
          Each rep against THEIR OWN history. Rendered only when somebody is
          actually in play: early in a month nobody is near their best, and a
          header over an empty row would be dead space on a card that gets
          photographed for slides. */}
      {(r.revMonth?.best || pbWatch.length > 0) && (
        <div className="mt-4">
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <p className="text-[13px] font-bold uppercase tracking-wide text-bank-fa">Personal bests in play</p>
            {/* Period picker. Lives here and NOT on the record tiles above:
                those are all-time bests by definition, and narrowing them to
                one month turns "biggest rep month ever" into "September's
                top rep", which the Dashboard already does properly. */}
            <PillGroup data-no-export="1">
              {Object.entries(PB_PERIODS).map(([k, v]) => (
                <Pill key={k} active={pbPeriod === k} onClick={() => { setPbPeriod(k); setPbBack(0) }}>{v.label}</Pill>
              ))}
            </PillGroup>
            {/* A stepper rather than "This / Last" — on Oct 5, "last month"
                is September and the label should just say so. */}
            <div className="flex items-center gap-1 ml-0.5">
              <IconButton onClick={() => setPbBack(n => n + 1)} aria-label="Earlier" data-no-export="1" className="text-[16px] leading-none">‹</IconButton>
              <span className="text-[13px] font-semibold text-bank-tx min-w-[92px] text-center">{pbLabel}</span>
              <IconButton onClick={() => setPbBack(n => Math.max(0, n - 1))} disabled={pbBack === 0} aria-label="Later" data-no-export="1" className="text-[16px] leading-none">›</IconButton>
            </div>
            <p className="text-[13px] text-bank-fa">
              {pbWatch.length
                ? `each rep against their own history · ${pbWatch.filter(x => x.status === 'new').length} set, ${pbWatch.filter(x => x.status === 'watch').length} closing in`
                : 'each rep against their own history'}
            </p>
          </div>
          {pbWatch.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {pbWatch.map(x => <PersonalBestRow key={x.id} r={x} />)}
            </div>
          ) : (
            <p className="text-[13px] text-bank-mu py-1.5">
              Nobody reached 85% of their own best in {pbLabel}.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// A finished competition, minimized: one compact strip (name · dates · winner)
// that expands to the full card for reference.
function PastCompRow(props) {
  const { comp, deals, users, isAdmin, teamCtx, leads = [] } = props
  const [expand, setExpand] = useState(false)
  const ghostIds = useMemo(() => new Set(users.filter(u => u.ghost).map(u => u.id)), [users])
  const winner = useMemo(
    () => competitionStandings(comp, deals, users, { hiddenIds: isAdmin ? null : ghostIds, teamCtx, leads })[0] ?? null,
    [comp, deals, users, isAdmin, ghostIds, teamCtx, leads]
  )
  return (
    <div>
      <button onClick={() => setExpand(e => !e)} aria-expanded={expand}
        className="w-full flex items-center gap-3 px-3.5 py-2.5 min-h-[44px] rounded-xl text-left hover:bg-bank-raise transition-colors"
        style={SURFACE.card}>
        <Trophy size={14} className="text-bank-fa flex-shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="text-[13px] font-semibold text-bank-tx truncate block">{comp.name}</span>
          <span className="text-[13px] text-bank-mu">{typeLabel(comp.type)} · {fmtRange(comp.start_date, comp.end_date)}</span>
        </span>
        {winner && winner.score > 0 && (
          <span className="text-[13px] text-bank-mu whitespace-nowrap">
            🏆 <span className="font-semibold text-bank-tx">{winner.name}</span>
            <span className="text-bank-fa"> · {fmtScore(winner.score, comp.metric, perRepComp(comp))}</span>
          </span>
        )}
        <ChevronDown size={14} className={`text-bank-fa flex-shrink-0 transition-transform ${expand ? 'rotate-180' : ''}`} />
      </button>
      {expand && <div className="mt-2"><CompetitionCard {...props} /></div>}
    </div>
  )
}

export default function Competitions() {
  const { profile, isAdmin } = useAuth()
  const { dataStartDate, clubLadders } = useSettings()
  // Everyone can VIEW competitions/standings; only admins create/edit/delete.
  const canManage = isAdmin
  const [comps, setComps] = useState([])
  const [deals, setDeals] = useState([])
  // APPOINTMENTS, for the four appointment metrics (Decision 7e). A deal
  // contest ignores this entirely; an appointment contest cannot score
  // without it, and with an empty feed every entrant reads 0 rather than
  // the page failing — which is what a deploy before the feed lands looks like.
  const [leads, setLeads] = useState([])
  const [users, setUsers] = useState([])
  const [teamChanges, setTeamChanges] = useState([])
  const [loading, setLoading] = useState(true)
  // ── Tabs (Live / Past / Records) ──────────────────────────────────────
  // The Record Book is about half this page and used to sit UNDER every
  // contest, three screens down. Remembered per browser the same way the
  // Deals page remembers its page size — reads and writes both try/caught, so
  // the page renders correctly with no storage at all.
  const [tab, setTab] = useState(() => {
    try {
      const v = localStorage.getItem('tt_comps_tab')
      return v === 'past' || v === 'records' ? v : 'live'
    } catch { return 'live' }
  })
  const pickTab = (t) => {
    setTab(t)
    try { localStorage.setItem('tt_comps_tab', t) } catch { /* private window */ }
  }
  // Which live contest takes the whole row. Display-only, per browser: one
  // live contest always goes full width, and this is how you choose when
  // there are several.
  const [featuredId, setFeaturedId] = useState(() => {
    try { return localStorage.getItem('tt_comps_featured') || '' } catch { return '' }
  })
  const feature = (id) => {
    setFeaturedId(id || '')
    try {
      if (id) localStorage.setItem('tt_comps_featured', id)
      else localStorage.removeItem('tt_comps_featured')
    } catch { /* private window */ }
  }
  const [presentComp, setPresentComp] = useState(null)
  const [calloutOpen, setCalloutOpen] = useState(false)
  const [calloutBusy, setCalloutBusy] = useState('')
  const [modal, setModal] = useState(false)
  const [editComp, setEditComp] = useState(null)
  const [exportComp, setExportComp] = useState(null)   // comp currently being captured
  const [exporting,  setExporting]  = useState(false)
  const [copiedId,   setCopiedId]   = useState('')     // comp id just copied
  const exportRef = useRef(null)

  const ghostIds = useMemo(() => new Set(users.filter(u => u.ghost).map(u => u.id)), [users])


  // Render the hidden export card for `comp`, let it paint, then run `fn` on the
  // node (snapshot to PNG / blob). Always tears the node back down afterward.
  async function withExportNode(comp, fn) {
    setExportComp(comp)
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    await new Promise(r => setTimeout(r, 60))
    try { if (exportRef.current) await fn(exportRef.current) }
    finally { setExportComp(null) }
  }

  async function downloadComp(comp) {
    await withExportNode(comp, async (node) => {
      const dataUrl = await toPng(node, { pixelRatio: 2, cacheBust: true })
      const a = document.createElement('a')
      a.href = dataUrl
      a.download = `${slugName(comp.name)}_standings.png`
      a.click()
    })
  }

  async function copyComp(comp) {
    await withExportNode(comp, async (node) => {
      const blob = await toBlob(node, { pixelRatio: 2, cacheBust: true })
      if (!blob) return
      if (navigator.clipboard && window.ClipboardItem) {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })])
        setCopiedId(comp.id); setTimeout(() => setCopiedId(''), 1800)
      } else {
        // Clipboard images unsupported — fall back to a download.
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url; a.download = `${slugName(comp.name)}_standings.png`; a.click()
        URL.revokeObjectURL(url)
      }
    })
  }

  async function exportOne(comp) {
    if (exporting) return
    setExporting(true)
    try { await downloadComp(comp) } finally { setExporting(false) }
  }
  // Declared before its first use: a const read above its declaration is a
  // temporal-dead-zone throw the build cannot see (it white-screened Leads).
  const sorted = useMemo(() => {
    const rank = { active: 0, upcoming: 1, ended: 2 }
    // A CALL-OUT THAT IS NOT YET RUNNING IS NOT A CONTEST (7a).
    // `competitionStatus` reads DATES only, so a pending one whose window has
    // already started would otherwise render as live and score. The ones
    // needing an answer are surfaced above, as actions.
    return [...comps].filter(calloutIsRunning)
      .sort((a, b) => rank[competitionStatus(a, todayISO())] - rank[competitionStatus(b, todayISO())])
  }, [comps])

  // ── Call-outs needing an answer (7a) ──────────────────────────────────
  // "Anything needing an answer sits above the contests" — a call-out waiting
  // on you is an action, not a standing. The DATABASE already decides who can
  // SEE a pending one (069's read policy: admin, challenger, or invited), so
  // these never have to hide a row the viewer should not have received.
  const myCallouts = useMemo(
    () => calloutsAwaitingMe(comps, profile?.id), [comps, profile?.id])
  const approvalQueue = useMemo(
    () => isAdmin ? calloutsAwaitingApproval(comps) : [], [comps, isAdmin])
  // Mine that are still waiting on other people — so a challenger can see
  // their own challenge did not vanish.
  const myPending = useMemo(() => comps.filter(c =>
    isCallout(c) && String(c.created_by || '') === String(profile?.id || '')
    && ['pending_accept', 'pending_approval'].includes(calloutState(c))), [comps, profile?.id])

  async function copyOne(comp) {
    if (exporting) return
    setExporting(true)
    try { await copyComp(comp) } catch { /* clipboard blocked */ } finally { setExporting(false) }
  }
  async function exportAll() {
    if (exporting) return
    setExporting(true)
    try {
      for (const comp of sorted) {
        await downloadComp(comp)
        await new Promise(r => setTimeout(r, 200))   // stagger downloads
      }
    } finally { setExporting(false) }
  }

  useEffect(() => { load() }, [])
  async function load() {
    const [{ data: c }, { data: d }, { data: u }, { data: tc }, { data: ld }] = await Promise.all([
      // COMPANY-WIDE on purpose (see Dashboard): standings and the Record
      // Book are company-wide for every role, so they must not read the
      // RLS-trimmed deal list or a rep holds every record by default.
      fetchCompetitions(), fetchCompanyDeals(), fetchUsers(), fetchTeamChanges(), fetchLeads()])
    setComps(c || []); setDeals(d || []); setUsers(u || []); setTeamChanges(tc || [])
    setLeads(ld || []); setLoading(false)
  }

  // ── Call-outs (7a) ────────────────────────────────────────────────────
  // Creating one is an ordinary INSERT — 069's `competitions_callout_own`
  // policy lets a rep write only their OWN call-out, only in the pending
  // state, and refuses anything else. The app does not need to know that; it
  // tries, and a refusal surfaces as a toast.
  async function saveCallout(row) {
    const { error } = await insertCompetition(row, profile?.id)
    if (error) { toast.error(error.message || 'Could not send the call-out'); return false }
    toast.success('Call-out sent')
    await load()
    return true
  }
  // Answering and approving go through SECURITY DEFINER functions that
  // re-check the caller themselves — only someone actually invited may answer,
  // and only an admin may approve. The app never writes `callout_state`.
  async function respond(comp, accept) {
    setCalloutBusy(comp.id)
    const { error } = await respondToCallout(comp.id, accept, profile?.id)
    setCalloutBusy('')
    if (error) { toast.error(error.message || 'Could not answer'); return }
    toast.success(accept ? "You're in" : 'Turned down')
    await load()
  }
  async function approve(comp, ok) {
    setCalloutBusy(comp.id)
    const { error } = await approveCallout(comp.id, ok)
    setCalloutBusy('')
    if (error) { toast.error(error.message || 'Could not settle it'); return }
    toast.success(ok ? 'Call-out approved' : 'Call-out refused')
    await load()
  }

  // Date-effective team membership for squads scoring — same rule as the
  // Dashboard/Performance attribution.
  const teamCtx = useMemo(() => ({
    usersById: Object.fromEntries(users.map(u => [u.id, u])),
    heads: headIdSet(users),
    changesByProfile: buildChangesByProfile(teamChanges),
  }), [users, teamChanges])

  // ── The revenue clubs (7j) ────────────────────────────────────────────
  // ONE buildPerformance for the year, against the Dashboard board's eight —
  // the tile needs today's figure, not the week-ago snapshots behind the
  // movement arrows.
  const clubLadderYear = useMemo(() => clubLadder(clubLadders, 'year'), [clubLadders])
  const clubRows = useMemo(() => {
    if (!clubLadderYear.length || loading) return []
    const y = todayISO().slice(0, 4)
    // DEACTIVATED PEOPLE ARE NOT ENTRANTS, the same rule the Dashboard board
    // follows. Their deals still count in every total; only the row goes.
    return activeEntrants(leaderboard(buildPerformance({
      deals, leads, activity: [], users, teamCtx,
      range: { from: `${y}-01-01`, to: todayISO() },
    }), COMPANY, { isAdmin }), teamCtx.usersById)
  }, [clubLadderYear, loading, deals, leads, users, teamCtx, isAdmin])
  const [clubsOpen, setClubsOpen] = useState(false)

  // ── The winning moment (7h), part one: what was won in the last week.
  // Windowed with `sinceISO` so this costs one standings build per race that
  // ACTUALLY ended recently — the Hall of Fame's unbounded pass stays on the
  // Records tab, where it only mounts when you open it.
  //
  // ABOVE every early return on purpose: a useMemo after `if (loading)` is
  // React error #310, which the ErrorBoundary swallows into "Something broke
  // on this page" with no pageerror for a probe to catch.
  const justWon = useMemo(() => {
    const today = todayISO()
    const races = wonRaces(comps, deals, users, { teamCtx, leads }, today, shiftDay(today, -7))
    // A ghost's win is hidden WHOLE rather than handed to the runner-up.
    const vis = isAdmin ? races : races.filter(r => !r.winner.entries.some(e => ghostIds.has(e.id)))
    return recentWins(vis, today, 7)
  }, [comps, deals, users, leads, teamCtx, isAdmin, ghostIds])

  // Live contests get their own tab; finished ones theirs.
  const liveComps = useMemo(() => sorted.filter(c => competitionStatus(c, todayISO()) !== 'ended'), [sorted])
  const pastComps = useMemo(() => {
    return sorted.filter(c => competitionStatus(c, todayISO()) === 'ended')
      .sort((a, b) => String(b.end_date ?? '').localeCompare(String(a.end_date ?? '')))
  }, [sorted])

  // Which live contest gets the full row: the pinned one, or the only one.
  const tileData = useMemo(() => {
    const map = new Map()
    const me = users.find(u => u.id === profile?.id)
    const myTeamKey = me ? teamKeyFor(me, teamCtx?.heads ?? new Set()) : null
    const opts = { hiddenIds: isAdmin ? null : ghostIds, teamCtx, leads }
    for (const c of liveComps) {
      const standings = competitionStandings(c, deals, users, opts)
      const mine = profile?.id
        ? standings.find(myEntryMatcher(c, profile.id, myTeamKey, me?.manager_id ?? null)) || null
        : null
      map.set(c.id, { standings, mine })
    }
    return map
  }, [liveComps, deals, users, profile, teamCtx, isAdmin, ghostIds])

  const featured = useMemo(() => {
    if (liveComps.length === 1) return liveComps[0]
    return liveComps.find(c => c.id === featuredId) || null
  }, [liveComps, featuredId])

  // Present mode shows the contest's OVERALL board — a meeting wants the
  // whole race, not whichever round a card happened to be left on.
  const presentData = useMemo(() => {
    if (!presentComp) return null
    const opts = { hiddenIds: isAdmin ? null : ghostIds, teamCtx, leads }
    return {
      standings: competitionStandings(presentComp, deals, users, opts),
      movement: standingsMovement(presentComp, deals, users, opts, todayISO()),
    }
  }, [presentComp, deals, users, isAdmin, ghostIds, teamCtx])

  // Pull one deal out of CONTEST SCORING, or put it back (migration 056). The
  // deal keeps its revenue, commission and payroll — this only stops it
  // winning trophies, in EVERY competition at once, which is what Keaton
  // asked for ("for all competitions as the default"). Done from the
  // standings drill-down because that is where you notice it.
  async function handleToggleComp(deal) {
    const off = !deal.comp_excluded
    let note = deal.comp_excluded_note ?? null
    if (off) {
      const why = await promptDialog({
        tone: 'warn',
        title: `Exclude "${deal.deal_name}" from competitions?`,
        message: 'It stops earning contest credit in EVERY competition — standings, rounds and team averages.',
        bullets: [
          'Nothing else changes: it still counts in revenue, commission, payroll and the records.',
          'It stays listed here, struck out, so you can put it back.',
        ],
        label: 'Reason (optional)',
        placeholder: 'e.g. finance docs not signed',
        confirmLabel: 'Exclude from contests',
      })
      if (why === null) return   // cancelled
      note = why.trim() || null
    }
    const patch = off
      ? { comp_excluded: true, comp_excluded_at: new Date().toISOString(),
          comp_excluded_by: profile?.id ?? null, comp_excluded_note: note }
      : { comp_excluded: false, comp_excluded_at: null, comp_excluded_by: null, comp_excluded_note: null }
    setDeals(ds => ds.map(d => (d.id === deal.id ? { ...d, ...patch } : d)))
    const res = await updateDeal(deal.id, patch)
    if (res?.error) {
      toast.error(`Could not update "${deal.deal_name}" — ${res.error.message || 'the write was rejected'}.`)
      load()
    } else {
      toast.success(off
        ? `"${deal.deal_name}" no longer counts in any competition.`
        : `"${deal.deal_name}" counts in competitions again.`)
    }
  }

  // Round winner override: null = back to auto. Saved on the rounds jsonb.
  async function handleRoundWinner(comp, roundId, winnerId) {
    const rounds = (comp.rounds || []).map(r => r.id === roundId ? { ...r, winner_id: winnerId } : r)
    setComps(cs => cs.map(c => c.id === comp.id ? { ...c, rounds } : c))
    const res = await updateCompetition(comp.id, { rounds })
    if (res?.error) load()
  }

  // A MATCH OVERRIDE (7b) — the same shape as a round's `winner_id`: optimistic
  // locally, and a failed write reloads rather than leaving the board claiming
  // something the database does not hold. Clicking the current winner CLEARS
  // the override, so an admin can hand the match back to the scores.
  async function handleMatchWinner(comp, key, winnerId) {
    const cur = comp.bracket || {}
    const winners = { ...(cur.winners || {}) }
    if (winners[key] === winnerId) delete winners[key]
    else winners[key] = winnerId
    const bracket = { ...cur, winners }
    setComps(cs => cs.map(c => c.id === comp.id ? { ...c, bracket } : c))
    const res = await updateCompetition(comp.id, { bracket })
    if (res?.error) load()
  }

  async function handleSave(data) {
    // A failed write (e.g. a column the DB doesn't have yet) must surface, not
    // vanish behind a closed modal — the "saved details don't stick" class.
    let res
    if (editComp) {
      setComps(cs => cs.map(c => c.id === editComp.id ? { ...c, ...data } : c))
      res = await updateCompetition(editComp.id, data)
    } else {
      res = await insertCompetition(data, profile?.id)
    }
    if (res?.error) { toast.error(`Could not save competition: ${res.error.message || res.error}`); load(); return }
    setModal(false); setEditComp(null); load()
  }
  async function handleDelete(comp) {
    if (!await confirmDialog({
      tone: 'danger',
      title: `Delete the competition "${comp.name}"?`,
      message: 'This cannot be undone. Standings are computed from deals, so nothing about the deals themselves changes.',
      confirmLabel: 'Delete competition',
    })) return
    setComps(cs => cs.filter(c => c.id !== comp.id))
    const res = await deleteCompetition(comp.id)
    if (res?.error) load()
  }

  return (
    <div style={{ color: 'var(--tx)', minHeight: '100%' }} className="max-w-[1400px] mx-auto">
      <div className="mb-4 flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-lg md:text-xl font-bold text-bank-tx flex items-center gap-2"><Trophy size={18} className="text-bank-mu" /> Competitions</h1>
          <p className="text-[13px] text-bank-mu mt-0.5">See how you stack up in the contests we're running.</p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {/* ANYONE CAN CALL SOMEONE OUT (7a) — the one place a non-admin can
              create a contest. It exposes nothing: competitions carry no
              money, and standings are computed in the browser from the deal
              feed the viewer already reads. */}
          <SecondaryButton onClick={() => setCalloutOpen(true)}
            title="Challenge someone to a mini contest">
            <Swords size={15} /> Call out
          </SecondaryButton>
        </div>
        {canManage && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {sorted.length > 0 && (
              <SecondaryButton onClick={exportAll} disabled={exporting}
                title="Download a PNG of every competition's standings (one per slide)">
                <Download size={15} /> {exporting ? 'Exporting…' : 'Export all'}
              </SecondaryButton>
            )}
            <PrimaryButton onClick={() => { setEditComp(null); setModal(true) }} className="px-3 py-2 min-h-[44px] md:min-h-0">
              <Plus size={15} /> New
            </PrimaryButton>
          </div>
        )}
      </div>

      {/* ANYTHING NEEDING AN ANSWER SITS ABOVE THE CONTESTS (7a) — and above
          the TABS too, because an answer is not scoped to whichever tab
          someone happens to have open. */}
      {!loading && (
        <>
          <CalloutInbox callouts={myCallouts} users={users} onRespond={respond} busyId={calloutBusy} />
          <CalloutApprovals callouts={approvalQueue} users={users} onApprove={approve} busyId={calloutBusy} />
          <MyPendingCallouts callouts={myPending} users={users} profileId={profile?.id} />
        </>
      )}

      {/* TABS. Live contests, finished ones, and the Record Book — which was
          half this page, under every card, three screens down. */}
      {!loading && (
        <div className="flex gap-0.5 mb-4 border-b border-bank-line" role="tablist" aria-label="Competitions sections">
          {[
            { key: 'live',    label: 'Live',    n: liveComps.length, Icon: Trophy },
            { key: 'past',    label: 'Past',    n: pastComps.length, Icon: History },
            { key: 'records', label: 'Records', n: null,             Icon: BookOpen },
          ].map(({ key, label, n, Icon }) => {
            const on = tab === key
            return (
              <button key={key} role="tab" aria-selected={on} onClick={() => pickTab(key)}
                className={`inline-flex items-center gap-2 px-3.5 h-11 -mb-px text-[13px] font-bold transition-colors ${on ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx'}`}
                style={{ borderBottom: `2px solid ${on ? 'var(--gold)' : 'transparent'}` }}>
                <Icon size={14} />{label}
                {n != null && <span className="text-[12px] font-semibold text-bank-fa tabular-nums">{n}</span>}
              </button>
            )
          })}
        </div>
      )}

      {loading ? (
        <LoadingBlock text="Loading competitions…" />
      ) : tab === 'records' ? (
        <>
          <RecordBook deals={deals} users={users} isAdmin={isAdmin} dataStartDate={dataStartDate} teamCtx={teamCtx} />
          {/* RECORDED (7h). A separate card rather than a section of the Record
              Book: that card's two copy buttons snapshot their own subtree, and
              folding this in would photograph contest history into a records
              slide nobody asked for. */}
          <HallOfFame comps={comps} deals={deals} users={users} leads={leads}
            isAdmin={isAdmin} ghostIds={ghostIds} teamCtx={teamCtx} />
        </>
      ) : tab === 'past' ? (
        pastComps.length === 0 ? (
          <Card padded={false}><EmptyBlock className="py-10">No finished competitions yet.</EmptyBlock></Card>
        ) : (
          <div className="space-y-2">
            {pastComps.map(comp => (
              <PastCompRow key={comp.id} comp={comp} deals={deals} users={users} leads={leads}
                profileId={profile?.id} canManage={canManage} isAdmin={isAdmin} teamCtx={teamCtx}
                onEdit={(c) => { setEditComp(c); setModal(true) }} onDelete={handleDelete}
                onExport={exportOne} onCopy={copyOne} onRoundWinner={handleRoundWinner} onMatchWinner={handleMatchWinner}
                onToggleComp={canManage ? handleToggleComp : null}
                copied={copiedId === comp.id} exporting={exporting} />
            ))}
          </div>
        )
      ) : liveComps.length === 0 ? (
        <>
          {/* The winner still gets announced when nothing is live — that IS
              the case: the contest that just ended is exactly the one whose
              winner has not been announced yet. */}
          <WinnerBanner races={justWon} />
          {/* THE CLUBS ARE A STANDING TIER (7j), so they are here even when no
              contest is running — that is the whole difference from a
              competition. */}
          <ClubsTile ladder={clubLadderYear} rows={clubRows} me={profile?.id}
            open={clubsOpen} onOpen={() => setClubsOpen(v => !v)} />
          <Card padded={false}><EmptyBlock className="py-10">
            {sorted.length === 0
              ? <>No competitions yet.{canManage ? ' Click “New” to start one.' : ' Check back soon!'}</>
              : <>No live competitions right now.{canManage ? ' Click “New” to start one.' : ''}</>}
          </EmptyBlock></Card>
        </>
      ) : (
        <>
          {/* WHO JUST WON, at the very top (7h). Above Your spot because it is
              news about someone else; your own standing is below it. */}
          <WinnerBanner races={justWon} />

          {/* PINNED ABOVE THE RUNNING CONTESTS (7j) — the one contest that
              never ends, which is why it reads "all year" where every other
              card carries a date range. */}
          <ClubsTile ladder={clubLadderYear} rows={clubRows} me={profile?.id}
            open={clubsOpen} onOpen={() => setClubsOpen(v => !v)} />

          {/* Where am I — above the boards, so nobody has to hunt for their
              own name on every contest. */}
          <YourSpot comps={liveComps} deals={deals} users={users} profile={profile} leads={leads}
            teamCtx={teamCtx} isAdmin={isAdmin} ghostIds={ghostIds} />

          {/* ONE live contest fills the width. It used to sit in a half-width
              grid cell with the other half of a 1400px page empty, which is
              what made the whole page read as an afterthought. With several
              live, the pinned one (or none) takes the row and the rest keep
              the two-up grid. */}
          {/* TILES, two across, clicked into, with the board beneath (Decision
              7g). The pin this replaces was display-only and chose which ONE
              contest went full width — which is exactly what opening a tile
              now does, remembered in the same per-browser key, so nothing that
              behaviour offered is lost. */}
          {/* THREE ACROSS, NOT FOUR (Decision 8) — four at 1024 leaves each
              tile ~240px, which is where the prize line and the date badge
              start competing for the same row. Three gives it ~330px and the
              photo a real height. */}
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {liveComps.map(comp => (
              <CompTile key={comp.id} comp={comp}
                standings={tileData.get(comp.id)?.standings || []}
                mine={tileData.get(comp.id)?.mine || null}
                open={comp.id === featuredId} onOpen={feature} />
            ))}
          </div>
          {featured && (
            <div className="mt-3">
              <CompetitionCard comp={featured} deals={deals} users={users} leads={leads}
                profileId={profile?.id} canManage={canManage} isAdmin={isAdmin} teamCtx={teamCtx}
                onEdit={(c) => { setEditComp(c); setModal(true) }} onDelete={handleDelete}
                onExport={exportOne} onCopy={copyOne} onRoundWinner={handleRoundWinner} onMatchWinner={handleMatchWinner}
                onToggleComp={canManage ? handleToggleComp : null}
                copied={copiedId === featured.id} exporting={exporting}
                wide canFeature={false} featured={false}
                onFeature={feature} onPresent={setPresentComp} />
            </div>
          )}
        </>
      )}

      {calloutOpen && (
        <CalloutModal me={profile?.id} users={users}
          onSave={saveCallout} onClose={() => setCalloutOpen(false)} />
      )}

      {presentComp && presentData && (
        <PresentOverlay comp={presentComp} standings={presentData.standings}
          movement={presentData.movement} onClose={() => setPresentComp(null)} />
      )}

      {/* Off-screen render used only to snapshot a competition to a PNG. */}
      {exportComp && (
        <div style={{ position: 'fixed', left: -99999, top: 0, pointerEvents: 'none', zIndex: -1 }} aria-hidden>
          <div ref={exportRef}>
            <CompetitionExportCard comp={exportComp} deals={deals} users={users} ghostIds={ghostIds} teamCtx={teamCtx} leads={leads} />
          </div>
        </div>
      )}

      {modal && (
        <CompetitionModal competition={editComp} users={users} deals={deals} teamCtx={teamCtx} isAdmin={isAdmin}
          onSave={handleSave} onClose={() => { setModal(false); setEditComp(null) }} />
      )}
    </div>
  )
}
