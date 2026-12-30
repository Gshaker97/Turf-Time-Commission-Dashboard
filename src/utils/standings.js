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

// ── Counted as ────────────────────────────────────────────────────────────
// TWO modes, deliberately. `revenue` is owner-credited and already covers a
// rep's SET deals and their SELF-GENS alike — per Keaton, "sets / self gens
// are the same thing revenue wise". So there is no third field to offer; the
// setter-vs-closer question is answered by the role pills, not by this.
export const COUNTED_AS = [
  { key: 'total', label: 'Total revenue', field: 'totalRevenue' },
  { key: 'own',   label: 'Set + self-gen', field: 'revenue' },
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
// the shortest range. Anything unrecognized (a custom range, All Time, a key
// from a future preset) reads the YEAR ladder, the largest, so an unknown
// range understates rather than handing out clubs nobody earned.
export const CLUB_PERIODS = ['month', 'quarter', 'year']

const PERIOD_BY_PRESET = {
  this_week: 'month', last_week: 'month', mtd: 'month', last_month: 'month',
  this_quarter: 'quarter', last_quarter: 'quarter',
  ytd: 'year', all: 'year',
}

export function periodOf(presetKey) {
  return PERIOD_BY_PRESET[presetKey] || 'year'
}

// ── The ladder ────────────────────────────────────────────────────────────
// The stored order is never trusted: a hand-edited row or a regenerated
// ladder can arrive in any order, and a rung that cannot be reached (no
// number, zero, junk) would render as a club nobody can ever be in.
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
    .map(r => ({ ...r, at: Number(r.at) }))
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
