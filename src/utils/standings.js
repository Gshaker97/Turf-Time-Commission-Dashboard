// The running standings board — the permanent company-wide scoreboard that
// sits at the top of the Dashboard.
//
// Design: docs/superpowers/specs/2026-12-30-dashboard-leaderboard-design.md
//
// Pure. Every rule the board renders lives here and nowhere else, so the
// board, the "Recently happened" strip and the copied table can never
// disagree about who is where. Nothing in this file recomputes revenue,
// commission or attribution — it reads the fields `leaderboard()` already
// returns.

import { countsInTotals } from './commission.js'
import { saleOwnerId } from './team.js'

// ── Counted as ────────────────────────────────────────────────────────────
// TWO modes, deliberately. `revenue` is owner-credited and already covers a
// rep's SET deals and their SELF-GENS alike — per Keaton, "sets / self gens
// are the same thing revenue wise". So there is no third field to offer; the
// setter-vs-closer question is answered by the role pills, not by this.
export const COUNTED_AS = [
  { key: 'total', label: 'Total revenue', field: 'totalRevenue' },
  { key: 'own',   label: 'Set & self-gen', field: 'revenue' },
]

const COUNTED_BY_KEY = Object.fromEntries(COUNTED_AS.map(m => [m.key, m]))

// Never undefined: an unknown key reads as the default, so a stale saved
// preference can't blank the board's only money column.
export function metricField(key) {
  return (COUNTED_BY_KEY[key] || COUNTED_AS[0]).field
}

// ── Which ladder a range reads ────────────────────────────────────────────
// Clubs are configured per period, and the board's range decides which ladder
// applies. A WEEK reads the MONTH ladder: there is no weekly ladder, and the
// alternative — no clubs at all on a weekly view — would blank the feature on
// the shortest range.
//
// EVERYTHING ELSE READS NO LADDER AT ALL — null, not a fallback. A club is
// defined against a period and a hand-picked window is not one; per the spec,
// "no ladder is mapped to a custom range by length". The first version fell
// back to the YEAR ladder on the argument that the largest ladder understates,
// which is true for a short window and FALSE in the other direction: All Time
// against the year ladder hands a rep with three years of history a $500k
// Club. All Time is one click away and is also what the range popover's Clear
// button emits, so this was reachable by accident.
export const CLUB_PERIODS = ['month', 'quarter', 'year']

const PERIOD_BY_PRESET = {
  this_week: 'month', last_week: 'month', mtd: 'month', last_month: 'month',
  this_quarter: 'quarter', last_quarter: 'quarter',
  ytd: 'year',
  // 'all' and 'custom' are deliberately ABSENT — see above.
}

export function periodOf(presetKey) {
  return PERIOD_BY_PRESET[presetKey] || null
}

// ── The ladder ────────────────────────────────────────────────────────────
// The stored order is never trusted: a hand-edited row or a regenerated
// ladder can arrive in any order, and a rung that cannot be reached (no
// number, zero, junk) would render as a club nobody can ever be in.
function autoClubName(at) {
  const k = at >= 1000 && at % 1000 === 0 ? `${at / 1000}k` : String(at)
  return `$${k} Club`
}

export function clubLadder(ladders, period) {
  const raw = ladders?.[period]
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  return raw
    .filter(r => {
      const at = Number(r?.at)
      if (!Number.isFinite(at) || at <= 0 || seen.has(at)) return false
      seen.add(at)
      return true
    })
    // A rung ALWAYS ends up with a name. A nameless one used to render an
    // empty gold chip and a gap line reading "$22,600 to " with nothing after
    // it — the money-line-with-no-label fault CLAUDE.md already records once.
    // Generated rather than dropped: the threshold was deliberate, only the
    // label was forgotten.
    .map(r => ({ ...r, at: Number(r.at), name: String(r.name || '').trim() || autoClubName(Number(r.at)) }))
    .sort((a, b) => a.at - b.at)
}

// The HIGHEST rung cleared. `>=` because hitting the number is hitting it.
export function clubFor(value, ladder) {
  const v = Number(value)
  if (!Number.isFinite(v)) return null
  let out = null
  for (const rung of ladder || []) if (v >= rung.at) out = rung
  return out
}

// The first rung not yet cleared — what they are chasing. Null once the whole
// ladder is done, which the board renders as earned rather than as a gap.
export function nextClub(value, ladder) {
  const v = Number(value) || 0
  for (const rung of ladder || []) if (v < rung.at) return rung
  return null
}

// ── Ranked vs chasing ─────────────────────────────────────────────────────
// Never a bottom-N. Everyone below the line is one unlabelled group —
// "chasing their first club" — in no order, so nobody is ever shown a number
// telling them they are last. The research behind that is in the spec.
//
// The ranked set is a FLOOR of five, never a cap: the top five are always
// ranked so a fresh month is not an empty board, and the set grows past five
// the moment a sixth rep clears the first rung.
//
// The rows are sorted HERE rather than trusted: `leaderboard()` always sorts
// by `revenue`, so under the Total-revenue mode they arrive in the wrong
// order for this board's own metric.
export function splitStandings(rows, ladder, field, floor = 5) {
  const val = r => Number(r?.[field]) || 0
  const sorted = [...(rows || [])].sort((a, b) => val(b) - val(a))
  const first = ladder?.[0]?.at
  const clearing = first == null ? 0 : sorted.filter(r => val(r) >= first).length
  const size = Math.min(sorted.length, Math.max(clearing, floor))
  return {
    ranked: sorted.slice(0, size).map(r => ({ ...r, club: clubFor(val(r), ladder) })),
    // NAME ORDER, never revenue order. Slicing the sorted array and rendering
    // it as-is produces a ranked bottom-N wearing a friendly label — the one
    // thing the research says actively demotivates people, and the spec's
    // stated anti-goal. The neutral order is guaranteed here rather than in
    // the view, so a second consumer cannot re-leak it.
    chasing: sorted.slice(size)
      .map(r => {
        const next = nextClub(val(r), ladder)
        return { ...r, toGo: next ? next.at - val(r) : null }
      })
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))),
  }
}

// The viewer's own stretch of the board: the leaders, then a window around
// them. Null when the viewer is not ranked at all — an admin, a director, a
// rep with no sales in range — and the board then shows Everyone instead of
// throwing or pretending they are somewhere.
export function neighbourhood(ranked, meId, { above = 2, below = 2, top = 3 } = {}) {
  if (!meId || !Array.isArray(ranked)) return null
  const idx = ranked.findIndex(r => r.id === meId)
  if (idx < 0) return null
  const leaders = ranked.slice(0, top)
  const leaderIds = new Set(leaders.map(r => r.id))
  const start = Math.max(0, idx - above)
  const end = Math.min(ranked.length - 1, idx + below)
  return {
    leaders,
    rows: ranked.slice(start, end + 1).filter(r => !leaderIds.has(r.id)),
    // Clamped: a short roster puts the window inside the leaders, and a
    // negative "N reps between" would read as a bug.
    skipped: Math.max(0, start - leaders.length),
  }
}

// The three numbers the viewer can act on today. `level` is the reason a zero
// gap never prints as "$0.00 behind" — being tied is its own state, and it
// counts whether the tie is with the person above or the one below.
export function standingsGaps(ranked, meId, field, ladder) {
  if (!meId || !Array.isArray(ranked)) return null
  const idx = ranked.findIndex(r => r.id === meId)
  if (idx < 0) return null
  const val = r => Number(r?.[field]) || 0
  const me = val(ranked[idx])
  const above = ranked[idx - 1] || null
  const below = ranked[idx + 1] || null
  const next = nextClub(me, ladder)
  return {
    me: ranked[idx], above, below,
    toPass: above ? val(above) - me : null,
    behindBy: below ? me - val(below) : null,
    toClub: next ? next.at - me : null,
    level: Boolean((above && val(above) === me) || (below && val(below) === me)),
  }
}

// ── Movement ──────────────────────────────────────────────────────────────
// RANKS ARE TIE-AWARE, unlike the display order. Equal scores must share a
// place or the arrows are fiction: on a board where half the roster is still
// on $0, a strict 1..n snapshot sorts them arbitrarily and reports movement
// between places nobody ever held.
export function rankWithTies(rows, field) {
  const val = r => Number(r?.[field]) || 0
  const sorted = [...(rows || [])].sort((a, b) => val(b) - val(a))
  const out = new Map()
  let rank = 0
  let last = null
  sorted.forEach((r, i) => {
    const v = val(r)
    if (last === null || v !== last) { rank = i + 1; last = v }
    out.set(r.id, rank)
  })
  return out
}

// Places GAINED against the same board a week ago. Three suppressions, each
// of which would otherwise invent movement:
//   · no prior board at all — an empty Map, so nothing draws an arrow;
//   · an entrant with no prior row gets NO entry — a newcomer has not fallen;
//   · NOBODY HAD SCORED a week ago — everyone was tied at 1st, so every rep
//     who has since sold anything would read as having pushed the rest down.
//     The same rule `competition.js` applies to contest standings.
export function rankMovement(cur, prev, field) {
  const out = new Map()
  if (!Array.isArray(prev) || !prev.length) return out
  const val = r => Number(r?.[field]) || 0
  const anyScored = prev.some(r => val(r) > 0)
  const prevRanks = rankWithTies(prev, field)
  for (const [id, rank] of rankWithTies(cur, field)) {
    if (!prevRanks.has(id)) continue
    const prevRank = prevRanks.get(id)
    out.set(id, { delta: anyScored ? prevRank - rank : 0, rank, prevRank })
  }
  return out
}

// ── Recently happened ─────────────────────────────────────────────────────
// The strip above the board: what changed in the last few days. All of it is
// derived from boards we already compute — no new data, no migration.

// One snapshot per day, oldest first. A rung is CROSSED on the first day the
// rep's figure reaches it, so a rep who was already in a club when the window
// opened has not crossed anything inside it. Clearing two rungs in one day is
// two crossings: they earned both.
export function clubCrossings(snapshots, ladder, field) {
  const out = []
  const snaps = Array.isArray(snapshots) ? snapshots : []
  const val = r => Number(r?.[field]) || 0
  for (let i = 1; i < snaps.length; i++) {
    const before = new Map((snaps[i - 1].rows || []).map(r => [r.id, val(r)]))
    for (const row of snaps[i].rows || []) {
      const was = before.has(row.id) ? before.get(row.id) : null
      if (was === null) continue        // not on the earlier board: nothing to compare
      for (const rung of ladder || []) {
        if (val(row) >= rung.at && was < rung.at) {
          out.push({ id: row.id, name: row.name, club: rung, day: snaps[i].day })
        }
      }
    }
  }
  return out
}

// The deals that landed in the window, owner-credited and newest first.
// Attribution comes from `saleOwnerId` and the exclusion from
// `countsInTotals` — this never rolls its own.
// DEACTIVATED PEOPLE ARE NOT ENTRANTS. Per Keaton, on the live board:
// "Deactivated users should not be displayed in the new leaderboard."  Same
// rule `compRoster` already applies to competitions — someone who has left is
// not racing — and the standings board is that surface, not an aggregate.
//
// Their DEALS still count everywhere money is counted; this drops the ROW
// only. Never filter a revenue total, a KPI or a team breakdown by `active`.
//
// `active` removes someone ONLY when it is literally false. Undefined, null
// and a missing profile all keep them: a column that has never been written
// must not quietly delete a working rep from the board, and a row with no
// profile vanishing would be a disappearance with nothing explaining it.
export function isEntrant(user) { return user?.active !== false }

export function activeEntrants(rows, usersById) {
  if (!Array.isArray(rows)) return []
  const at = (id) => (usersById instanceof Map ? usersById.get(id) : usersById?.[id])
  return rows.filter(r => isEntrant(at(r?.id)))
}

export function recentCloses(deals, usersById, { from, to, limit = 5 } = {}) {
  const userOf = (id) => (!id ? null : usersById instanceof Map ? usersById.get(id) : usersById?.[id])
  const nameOf = (id) => userOf(id)?.name || null
  return (deals || [])
    .filter(d => {
      if (!countsInTotals(d)) return false
      const day = d.sale_date
      if (!day) return false
      if (from && day < from) return false
      if (to && day > to) return false
      // Filtered BEFORE the slice: otherwise a departed rep's sale takes one
      // of the five places and the strip silently comes up short.
      return isEntrant(userOf(saleOwnerId(d)))
    })
    // Same-day sales tie-break on created_at, so "what just happened" is in
    // the order it actually happened.
    .sort((a, b) => {
      if (a.sale_date !== b.sale_date) return a.sale_date < b.sale_date ? 1 : -1
      const ca = a.created_at || '', cb = b.created_at || ''
      return ca === cb ? 0 : ca < cb ? 1 : -1
    })
    .slice(0, limit)
    .map(d => ({
      id: saleOwnerId(d),
      name: nameOf(saleOwnerId(d)),
      deal: d.customer_name,
      amount: Number(d.baseline_revenue) || 0,      // baseline, never job_price
      day: d.sale_date,
    }))
}

// Merge the three kinds into one strip, newest first. `what` is the one
// varying noun each kind contributes; the component writes the sentence.
export function recentlyHappened({ crossings, passes, closes } = {}, limit = 4) {
  const events = [
    ...(crossings || []).map(e => ({ kind: 'club',  who: e.name, what: e.club?.name, day: e.day, ref: e })),
    ...(passes || []).map(e   => ({ kind: 'pass',  who: e.name, what: e.passed,     day: e.day, ref: e })),
    ...(closes || []).map(e   => ({ kind: 'close', who: e.name, what: e.deal,       day: e.day, ref: e })),
  ]
  return events
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
    .slice(0, limit)
}

// Who overtook whom, and on which day. Derived from the same daily snapshots
// the club crossings use — no new data.
//
// ONLY NEAR THE TOP. A pass in nineteenth place is not news, and reporting one
// is the bottom-N rule broken through a side door: it tells two people in the
// tail exactly where they stand against each other. `top` bounds it.
export function rankPasses(snapshots, field, { top = 5 } = {}) {
  const out = []
  const snaps = Array.isArray(snapshots) ? snapshots : []
  const val = r => Number(r?.[field]) || 0
  for (let i = 1; i < snaps.length; i++) {
    const before = new Map((snaps[i - 1].rows || []).map(r => [r.id, val(r)]))
    const now = [...(snaps[i].rows || [])].sort((a, b) => val(b) - val(a))
    now.forEach((r, idx) => {
      if (idx >= top) return                       // the passer must land near the top
      if (!before.has(r.id)) return
      for (const other of now) {
        if (other.id === r.id || !before.has(other.id)) continue
        if (before.get(r.id) < before.get(other.id) && val(r) > val(other)) {
          out.push({ id: r.id, name: r.name, passed: other.name, day: snaps[i].day })
          return                                   // one headline per rep per day
        }
      }
    })
  }
  return out
}

// ── The milestone (Decision 7i) ───────────────────────────────────────────
// `clubCrossings` has always DETECTED every crossing — it feeds the
// Dashboard's "recently happened" strip — and the person who crossed was never
// told. The moment names WHAT IS NEXT, which turns a milestone into momentum
// rather than a full stop.
//
// ONE rule for "where am I on the club ladder", so My Card, the standings
// board and the clubs tile cannot disagree about which club someone is in or
// how far the bar has moved. They already draw the same pips, the same "N to
// the next" and the same gold rung two or three times over.
export function clubProgress(value, ladder) {
  const v = Number(value) || 0
  const rungs = Array.isArray(ladder) ? ladder : []
  const club = clubFor(v, rungs)
  const next = nextClub(v, rungs)
  // THE CLIMB IS FROM THE RUNG BELOW TO THE NEXT ONE, never across the whole
  // ladder: measured against the full ladder the bar barely moves near the
  // top, which is exactly where the clubs worth chasing are. Same rule the
  // prize locker's `pct` follows.
  const floor = club ? club.at : 0
  const span = next ? next.at - floor : 0
  return {
    club, next,
    value: v,
    toGo: next ? Math.max(0, next.at - v) : null,
    pct: span > 0 ? Math.max(0, Math.min(1, (v - floor) / span)) : (next ? 0 : 1),
    // An EMPTY ladder is never complete — a contest with no rungs set up has
    // not been cleared, the same rule `lockerProgress` follows.
    complete: rungs.length > 0 && !next,
  }
}

// ── Clubs absorb a prize (Decision 7j) ────────────────────────────────────
// Per Keaton, asked whether clubs and the prize locker should merge: "I say the
// clubs are in there as a standing thing and I'd probably want to include
// prizes on them with only some of the higher tiers."
//
// Simpler than merging, and better: NOTHING merges. The club ladder gains the
// one thing it was missing, and clubs keep their own semantics — **the highest
// rung cleared** (an identity: "you're in the $35k Club"), not a count (an
// inventory: "4 of 15 prizes"). You would never say "you're in 4 clubs".
//
// **ONLY THE HIGHER RUNGS CARRY A PRIZE, AND THAT IS THE POINT** — if every
// rung carried something the signal would vanish and the ladder would just be a
// locker with different wording. A rung with no prize is the normal case.
//
// NO MIGRATION: `standings_clubs` is an `app_settings` value and `clubLadder`
// spreads the stored row, so a `prize` key rides through for free.

export const clubPrizeOf = (rung) => String(rung?.prize ?? '').trim() || null
export const hasClubPrize = (rung) => clubPrizeOf(rung) !== null
export const clubPrizeRungs = (ladder = []) => ladder.filter(hasClubPrize)

// THE NEXT PRIZE IS NOT THE NEXT CLUB. Most rungs carry nothing, so the prize
// a rep is actually chasing can be three rungs above the club they are chasing
// — and on a ladder where only the top two pay, it is the difference between
// "$2,400 to the $15k Club" and "$27,400 to the steak dinner". Found by asking
// PER RUNG, never by indexing: the same rule 067 had to learn for the locker's
// `next`, where a count said nothing about where the gap was.
export function nextClubPrize(value, ladder = []) {
  const v = Number(value) || 0
  for (const rung of ladder) {
    if (v < rung.at && hasClubPrize(rung)) return rung
  }
  return null
}

// Every prize rung already cleared, lowest first. A club is the highest rung
// cleared, but a PRIZE that has been earned stays earned — the same rule the
// locker follows ("they earn every prize they hit, not just the one they end
// on"), and the reason the two ideas can share a ladder without fighting.
export function earnedClubPrizes(value, ladder = []) {
  const v = Number(value) || 0
  return ladder.filter(r => v >= r.at && hasClubPrize(r))
}

// What the clubs tile renders: the ladder BIGGEST-FIRST (per Keaton's earlier
// call on the locker — "smaller prizes on bottom and they scroll up to see the
// bigger items"), each rung saying whether it is cleared, whether it pays, and
// whether it is the one being chased.
export function clubLadderView(value, ladder = []) {
  const v = Number(value) || 0
  const next = nextClub(v, ladder)
  const nextPrize = nextClubPrize(v, ladder)
  return [...ladder].reverse().map(r => ({
    ...r,
    prize: clubPrizeOf(r),
    cleared: v >= r.at,
    isNext: !!next && next.at === r.at,
    isNextPrize: !!nextPrize && nextPrize.at === r.at,
    toGo: v >= r.at ? 0 : r.at - v,
  }))
}
