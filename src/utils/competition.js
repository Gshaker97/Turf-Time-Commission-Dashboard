// ============================================================
// Competition scoring — turns a competition definition + the deals/users
// into a ranked set of entrants. Standings are derived from real deal data
// (sale_date within the window; baseline_revenue for "revenue", count for
// "deals"), with optional per-entrant manual overrides.
//
// Two axes the VP configures:
//   • goal_mode:   'race' (highest score wins) or 'target' (reach a number to
//                  earn it — drives a progress bar + "earned" state).
//   • credit_mode: how a deal's metric is attributed when the setter and closer
//                  differ — 'both' (each gets full credit, default), 'self_gen'
//                  (only solo deals), 'setter', 'closer', 'split' (setter and
//                  closer share it by credit_split_pct = the closer's share),
//                  or 'lead_bonus' (setter full, closer a part share on top).
// ============================================================
import { fmt, isCanceled, isHidden, countsInTotals } from './commission.js'
import { teamOfSale, teamLabel, headIdSet, countsInHeadcount, saleOwnerId } from './team.js'
import { repActivity } from './repActivity.js'
import { rateOrNull } from './rate.js'

export const COMP_TYPES = [
  { key: 'individual', label: 'Individual' },
  { key: 'team',       label: 'Team' },
  { key: 'squads',     label: 'Grouped Teams' },
  { key: 'team_avg',   label: 'Team Average (per rep)' },
  { key: 'company',    label: 'Company-wide — everyone ranked' },
  { key: 'org',        label: 'Company goal — everyone combined' },
  { key: 'matchup',    label: 'Head-to-head' },
]

// ── THE COMPANY GOAL (type 'org') ─────────────────────────────────────────
// Per Keaton: "the goal is sell x revenue, and the target is for everyone
// combined to get us there. So its not individuals trying to hit it, its
// everyone working towards one goal."
//
// IT IS A TYPE, NOT A GOAL MODE, and that follows the same split the locker
// note below spells out: `type` answers WHO competes, `goal_mode` answers HOW
// winning works. This changes who — there is exactly ONE entrant and it is the
// company — so it composes with `target` and `locker` for free and inherits
// rounds, the drill-down, Present mode and the exports untouched.
//
// It sits beside the EXISTING 'company' type rather than replacing it. That
// one builds its entrants from the roster and ranks each person on their own
// deals; this one has no ranking at all. Two different contests that both
// involve the whole company, which is why both labels now say which is which.
export const isOrgGoal = (comp) => comp?.type === 'org'
// One entrant, one id. It is a literal rather than a profile id because the
// entrant is not a person — nothing should ever resolve it against `users`.
export const ORG_ENTRANT_ID = 'org'
// A per-rep-average contest: scores are "metric ÷ reps", not raw totals.
export const perRepComp = (comp) => comp?.type === 'team_avg'
export const COMP_METRICS = [
  { key: 'revenue',     label: 'Revenue (baseline)' },
  { key: 'deals',       label: 'Deals closed' },
  { key: 'appts_set',   label: 'Appointments set' },
  { key: 'appts_ran',   label: 'Appointments ran' },
  { key: 'close_ratio', label: 'Close ratio (deals ÷ appointments held)' },
  { key: 'show_rate',   label: 'Show rate (held ÷ booked)' },
]

// ── APPOINTMENT METRICS (Decision 7e) ──────────────────────────────────────
// Keaton picked four of the six proposed and rejected markup and commission
// earned ("No on the mark up and commission earned. The rest are good"). That
// rejection collapsed the scope usefully: every survivor is appointment-side,
// so this is ONE change — the scorers learn to read `leads` — and four metrics
// fall out of it.
//
// THE DEFINITIONS ARE NOT NEW AND MUST NOT BE. `repActivity` already computes
// set / ran / closed per rep, carrying the two appointment dates (051), the
// ignored-row rule (049) and the cross-source blanking rule, and it is the
// engine My Card and the Leads by-rep board already share. A third definition
// of "ran" living in this file is the exact fault this project has paid for
// twice — once when "Set" meant deals on one page and appointments on another,
// and once when one person's Close ratio read two different numbers on two
// screens. So this routes to that engine; it does not re-derive anything.
//
// The two DENOMINATORS are the ones the Dashboard settled on, the second of
// them twice: a close ratio divides by appointments that were HELD, never by
// appointments booked, because a no-show is a setting problem and must never
// drag a closing rate down. Setting quality has its own metric — the show rate.
const APPT_SPECS = {
  appts_set:   { field: 'set' },                 // credited on the day it was BOOKED
  appts_ran:   { field: 'ran' },                 // credited on the day it HAPPENED
  show_rate:   { num: 'ran',    den: 'set' },    // of what they booked, how much ran
  close_ratio: { num: 'closed', den: 'ran' },    // deals over appointments HELD
}
export const isApptMetric = (k) => !!APPT_SPECS[k]
export const isRateMetric = (k) => !!APPT_SPECS[k]?.num
export const COMP_GOAL_MODES = [
  { key: 'race',   label: 'Race — highest score wins' },
  { key: 'target', label: 'Target — reach a number to earn it' },
  { key: 'locker', label: 'Prize locker — a ladder of prizes' },
]

// ── PRIZE LOCKER (goal_mode 'locker', migration 063) ──────────────────────
// Per Keaton: "a prize locker with tiers… 15 prizes, each prize earned once
// they hit a certain revenue or sale count."
//
// IT IS A GOAL MODE, NOT A TYPE. 'race' is highest-wins, 'target' is one
// number, and a locker is simply MANY targets — which is what lets it work
// with every entrant type (individual / team / squads / team_avg) and inherit
// rounds, exclusions, the drill-down and the Record Book untouched.
export const isLocker = (comp) => comp?.goal_mode === 'locker'
// A bracket is a FLAG, not a type — see the bracket section at the foot of
// this file. Declared here because `templateFor` reads it.
export const isBracket = (comp) => !!comp?.bracket?.on

// The ladder, IN THE ORDER THE ADMIN SET. A tier with no usable number can
// never be unlocked, so it is not a rung and is dropped.
//
// **IT NO LONGER SORTS BY `at` (migration 067).** 063 sorted on read, which
// only works while every rung is the same unit — per Keaton each prize now
// carries its OWN metric, and "$250,000" and "40 deals" have no order
// between them. 067 baked the old ascending sort into the column, so an
// existing locker reads exactly as it did; from here the array order is the
// order someone chose by dragging.
//
// `metric` falls back to the COMPETITION's metric, so a tier written before
// 067 — or one the migration has not reached yet — still resolves.
export function compTiers(comp) {
  const fallback = comp?.metric === 'deals' ? 'deals' : 'revenue'
  return (Array.isArray(comp?.tiers) ? comp.tiers : [])
    .map(t => ({ ...t, at: Number(t?.at), metric: t?.metric === 'deals' ? 'deals' : t?.metric === 'revenue' ? 'revenue' : fallback }))
    .filter(t => Number.isFinite(t.at) && t.at > 0)
}

// What a set of scores has unlocked.
//
// `scores` is `{ deals, revenue }` — one number per metric, because a ladder
// can mix them. A BARE NUMBER is still accepted and read as applying to every
// metric, which is what every caller passed before 067.
//
// **EVERY TIER PASSED COUNTS** — per Keaton, "they earn every prize they hit,
// not just the one they end on" — so `unlocked` is a COUNT of the rungs that
// are met, never the index of the highest. Nothing is taken back if someone
// overtakes them: the locker only fills.
export function lockerProgress(scores, tiers = []) {
  const at = (m) => Number(
    scores != null && typeof scores === 'object' ? scores[m] : scores
  ) || 0
  const met = (t) => at(t.metric) >= t.at
  const unlocked = tiers.filter(met).length
  // THE NEXT PRIZE IS THE FIRST UNMET ONE IN DISPLAY ORDER, not `tiers[unlocked]`.
  // With mixed metrics and a hand-set order the count of what is met says
  // nothing about WHERE the gap is — someone can clear a $600k rung while
  // three deal-count rungs below it are still open.
  const next = tiers.find(t => !met(t)) || null
  // Progress runs from the rung below to the next one, so the bar measures the
  // climb in front of them (per 063 — against the whole ladder it barely moves
  // near the top, which is where the prizes worth chasing are). "The rung
  // below" now means the nearest EARLIER rung in the SAME metric that is
  // already met, because a rung in the other unit is not below anything. On a
  // single-metric ladder that is the previous rung, exactly as before.
  let from = 0
  if (next) {
    const i = tiers.indexOf(next)
    for (let j = i - 1; j >= 0; j--) {
      if (tiers[j].metric === next.metric && met(tiers[j])) { from = tiers[j].at; break }
    }
  }
  const span = next ? next.at - from : 0
  return {
    unlocked,
    total: tiers.length,
    next,
    toGo: next ? Math.max(0, next.at - at(next.metric)) : 0,
    pct: next ? (span > 0 ? Math.min(Math.max((at(next.metric) - from) / span, 0), 1) : 1) : 1,
    complete: tiers.length > 0 && unlocked >= tiers.length,
  }
}
export const COMP_CREDIT_MODES = [
  { key: 'both',     label: 'Setter & closer — both get full credit' },
  { key: 'setter',   label: 'Setter only — the rep who generated the lead' },
  { key: 'closer',   label: 'Closer only — the rep who closed it' },
  { key: 'self_gen', label: 'Solo only — one rep both set AND closed it' },
  { key: 'split',    label: 'Split between setter & closer' },
  { key: 'lead_bonus', label: 'Setter full credit + closer part on a lead' },
]

// ── THE BUILDER: templates and a worked deal (Decision 7c) ────────────────
// Per Keaton: "The builder is very cheap feeling and isnt well outlined or
// explained." Measured: 21 fields, 1,244px of content in an 855px modal, four
// abstract dropdowns and ONE line of explanatory text. The deeper problem is
// that the interesting contests are PRODUCTS of two dropdowns — "self-gen
// deals" is METRIC: Deals closed × WHO GETS CREDIT: Solo only — so you have to
// multiply them in your head to discover what the site can already do.
//
// "What are you running?" replaces "Type" and sets the dropdowns behind the
// scenes. NOTHING IS REMOVED: `custom` keeps every existing combination for
// the rare case, it is just no longer the first thing you meet.
export const COMP_TEMPLATES = [
  { key: 'top_closer', label: 'Top closer',
    hint: 'Everyone ranked on the revenue they sold. The classic.',
    patch: { type: 'individual', metric: 'revenue', goal_mode: 'race', credit_mode: 'both' } },
  { key: 'team_race', label: 'Team race',
    hint: 'Teams ranked on deals closed. Each deal counts once for a team.',
    patch: { type: 'team', metric: 'deals', goal_mode: 'race', credit_mode: 'both' } },
  { key: 'head_to_head', label: 'Head to head',
    hint: 'Two reps, one number. Pick who is in it below.',
    patch: { type: 'matchup', metric: 'revenue', goal_mode: 'race', credit_mode: 'both' } },
  // 7b: the template arrives WITH the feature, which is what 7c's guard was
  // holding the slot for. `bracket.on` is the flag the engine reads.
  { key: 'bracket', label: 'Bracket',
    hint: 'Knockout rounds. Seeded, one loss and you are out — needs a round per stage.',
    patch: { type: 'individual', metric: 'revenue', goal_mode: 'race', credit_mode: 'both',
             bracket: { on: true } } },
  { key: 'hit_a_number', label: 'Hit a number',
    hint: 'Not a race — everyone who reaches the target earns it.',
    patch: { type: 'individual', metric: 'revenue', goal_mode: 'target', credit_mode: 'both' } },
  { key: 'prize_ladder', label: 'Prize ladder',
    hint: 'A rung of prizes. They keep every one they pass, not just the last.',
    patch: { type: 'individual', metric: 'revenue', goal_mode: 'locker', credit_mode: 'both' } },
  { key: 'company_goal', label: 'One company goal',
    hint: 'Everyone pulling toward a single figure, counted once at full value.',
    patch: { type: 'org', metric: 'revenue', goal_mode: 'target' } },
  { key: 'custom', label: 'Something else — all the options',
    hint: 'Every type, metric, goal and credit rule, combined however you like.' },
]

// Apply a template WITHOUT touching anything it does not speak to — the name,
// dates, prize and rules are the admin's own work, and a template that wiped
// them would make switching template a destructive act.
export function applyTemplate(form, key) {
  const t = COMP_TEMPLATES.find(x => x.key === key)
  if (!t || !t.patch) return form
  return { ...form, ...t.patch }
}

// Which template a SAVED contest matches, for re-opening it. A contest nothing
// matches reads as `custom` rather than mislabelling itself.
export function templateFor(comp) {
  if (!comp) return 'custom'
  // A BRACKET IS CHECKED FIRST: it is an individual revenue race plus a flag,
  // so `top_closer` would otherwise claim it and re-opening the contest would
  // silently offer to strip the bracket.
  if (isBracket(comp)) return 'bracket'
  const hit = COMP_TEMPLATES.find(t => t.patch && Object.entries(t.patch)
    .every(([k, v]) => (comp[k] ?? (k === 'credit_mode' ? 'both' : null)) === v))
  return hit?.key || 'custom'
}

// ── The six credit rules as ONE worked deal ───────────────────────────────
// Six options with no explanation anywhere becomes one example: Jeremy sets
// it, Stephen closes it, $10,000 — and what each rule scores them.
//
// IT IS COMPUTED BY THE REAL SCORER, never typed out. A hand-written table is
// a second definition of credit that drifts the first time a rule changes, and
// it would be wrong in the most expensive place: the screen where someone
// chooses the rule. The last row teaches something you currently cannot
// discover without saving a contest and looking at it — under Solo only, a
// deal with two people on it does not count at all.
const CREDIT_RULE_NAME = {
  both:       'Both get it',
  setter:     'Setter only',
  closer:     'Closer only',
  self_gen:   'Solo deals only',
  split:      'Split it',
  lead_bonus: 'Setter, plus part to the closer',
}
const EX_SETTER = '__example_setter'
const EX_CLOSER = '__example_closer'
export function creditExample(amount = 10000, comp = {}) {
  const day = '2027-01-15'
  const deal = {
    id: '__example', setter_id: EX_SETTER, closer_id: EX_CLOSER, sale_date: day,
    baseline_revenue: amount, job_price: amount, status: 'Paid',
  }
  return COMP_CREDIT_MODES.map(m => {
    const c = {
      type: 'individual', metric: 'revenue', goal_mode: 'race', start_date: day,
      end_date: day, credit_mode: m.key, credit_split_pct: comp.credit_split_pct,
    }
    return {
      key: m.key,
      rule: CREDIT_RULE_NAME[m.key] || m.label,
      setter: personScore(EX_SETTER, [deal], c).score,
      closer: personScore(EX_CLOSER, [deal], c).score,
    }
  })
}

// The closer's share under 'split' and 'lead_bonus', clamped. Default half.
export function creditCloserShare(comp) {
  const v = comp?.credit_split_pct
  if (v == null || v === '') return 0.5
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5
}

export const typeLabel    = (k) => COMP_TYPES.find(t => t.key === k)?.label   ?? k
// THE DENOMINATOR IS NAMED, always. That is the whole lesson from the
// Dashboard's close ratio: a team once read "11% · 12 of 106 set" having never
// run 106 appointments. A bare percentage hides which population it came from.
export function rateSub(entry, comp) {
  if (!isRateMetric(comp?.metric)) return ''
  const den = Number(entry?.den) || 0
  const num = Number(entry?.num) || 0
  const noun = comp.metric === 'close_ratio' ? 'held' : 'booked'
  const floor = Number(comp.exclusions?.min_volume) || 0
  // Below the floor the row scores nothing, so it must say so rather than
  // print a 0% that looks like a real result.
  if (entry?.belowFloor) return `${den} of ${floor} ${noun} needed`
  if (!den) return `nothing ${noun}`
  return `${num} of ${den} ${noun}`
}

export const metricLabel  = (k) => COMP_METRICS.find(m => m.key === k)?.label ?? k
export const creditLabel  = (k) => COMP_CREDIT_MODES.find(c => c.key === k)?.label ?? 'Setter & closer'
export const goalModeLabel = (k) => COMP_GOAL_MODES.find(g => g.key === k)?.label ?? 'Race'
// `perRep` renders an AVERAGE ("3.5 deals / rep", "$18,400.00 / rep") — the
// score of a Team Average contest, or its goal target.
export const fmtScore = (value, metric, perRep = false) => {
  const v = Number(value) || 0
  const n = Number.isInteger(v) ? v : v.toFixed(1)
  const base = isRateMetric(metric)
    ? `${Math.round(v)}%`
    : metric === 'appts_set' || metric === 'appts_ran'
    ? `${n} appointment${v === 1 ? '' : 's'}`
    : metric === 'deals'
    ? `${n} deal${v === 1 ? '' : 's'}`
    : fmt(v)
  return perRep ? `${base} / rep` : base
}

const inWindow = (deal, comp) => {
  const d = deal.sale_date ?? ''
  if (comp.start_date && d < comp.start_date) return false
  if (comp.end_date && d > comp.end_date) return false
  return true
}

// ── Calendar-day arithmetic on the plain `date` strings ───────────────────
// Competition windows are DATE columns, so every date here is parsed FROM THE
// STRING with the local (y, m, d) constructor. `new Date('2027-03-31')` is UTC
// midnight and renders as the 30th west of Greenwich — the bug class the
// timestamps section of CLAUDE.md exists for. Nothing below ever builds a Date
// from an ISO string.
const parseDay = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''))
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  // Reject a well-formed but impossible date (2027-02-31 rolls into March).
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null
}
// Whole days from a to b (b later = positive). Math.round, because a DST
// boundary between the two local midnights makes the span 23 or 25 hours.
export function dayDiff(aISO, bISO) {
  const a = parseDay(aISO), b = parseDay(bISO)
  if (!a || !b) return null
  return Math.round((b - a) / 86400000)
}
export function shiftDay(iso, days) {
  const d = parseDay(iso)
  if (!d) return null
  d.setDate(d.getDate() + (Number(days) || 0))
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// How long is left, as a count of calendar days — the thing a date range cannot
// tell you. `days: 0` is the LAST DAY, not "over": a contest ending today is
// still running, which is why `competitionStatus` only ends it past `end_date`.
// Returns null when there is nothing to count down to (no end date, already
// over, or switched off).
// ── The tile's date badge (Decision 7g) ───────────────────────────────────
// Keaton chose the DATES a contest runs over a days-left countdown: "1-31 Jan"
// says whether a contest is running or upcoming by itself, which removes the
// second meaning a bare countdown had to carry (compCountdown returns `left`
// OR `until`, and nothing on the badge said which).
//
// THE YEAR RULE, which the design doc left open. A year is printed only when
// its absence would mislead, because a year on every badge is noise in the
// common case (a contest inside the current year):
//   - the range CROSSES a year boundary -> both ends carry a TWO-DIGIT year,
//     or "1 Dec-31 Jan" reads as a range running backwards. Two digits
//     because four CLIPPED in a 177px tile at 390px (measured) — and a
//     clipped date is worse than a terse one;
//   - the range sits wholly in another year -> one year at the end;
//   - otherwise -> no year at all.
// A single day prints once ("9 Feb"), never as a range of itself.
//
// Dates are parsed from the STRING via parseDay, never `new Date(iso)` — that
// is UTC midnight and renders as the day BEFORE west of Greenwich, and Arizona
// is UTC-7. parseDay also rejects an impossible date (2027-02-31), so a junk
// value yields null rather than a silently shifted day.
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

export function compDateRange(comp, todayISO) {
  const a = parseDay(comp?.start_date)
  const b = parseDay(comp?.end_date)
  // A half-written badge ("1 Jan-") reads as a bug; the tile omits it instead.
  if (!a || !b) return null
  const thisYear = parseDay(todayISO)?.getFullYear()
  const ay = a.getFullYear(), by = b.getFullYear()
  const crossesYear = ay !== by
  const otherYear = !crossesYear && thisYear != null && ay !== thisYear
  const d = (x) => x.getDate()
  const m = (x) => MON[x.getMonth()]
  const yy = (y) => `'${String(y).slice(2)}`
  if (crossesYear) return `${d(a)} ${m(a)} ${yy(ay)}\u2013${d(b)} ${m(b)} ${yy(by)}`
  const tail = otherYear ? ` ${ay}` : ''
  if (a.getTime() === b.getTime()) return `${d(a)} ${m(a)}${tail}`
  if (a.getMonth() === b.getMonth()) return `${d(a)}\u2013${d(b)} ${m(a)}${tail}`
  return `${d(a)} ${m(a)}\u2013${d(b)} ${m(b)}${tail}`
}

export function compCountdown(comp, todayISO) {
  if (!comp || !todayISO) return null
  if (comp.active === false) return null
  if (comp.start_date && todayISO < comp.start_date) {
    const d = dayDiff(todayISO, comp.start_date)
    return d == null ? null : { kind: 'until', days: d }
  }
  if (!comp.end_date || todayISO > comp.end_date) return null
  const d = dayDiff(todayISO, comp.end_date)
  return d == null ? null : { kind: 'left', days: d }
}

// Pulled out of CONTEST SCORING only (migration 056) — a real deal that pays
// commission and sits in revenue, but should not win a trophy (finance docs
// unsigned, etc.). Deliberately NOT part of countsInTotals(): no payout, KPI,
// record or export figure moves because of it. Applies to every competition.
export const compExcluded = (deal) => deal?.comp_excluded === true

// THE ONE SCORING GATE for every competition fn: in this contest's window,
// counts in totals at all (not canceled/hidden), and not pulled from contests.
// Every scorer goes through it so the standings, the rounds, the team averages
// and the Team-Average roster can never disagree about which deals count.
// ── EXCLUSIONS (Decision 7d, migration 069) ──────────────────────────────
// Per Keaton: "I would add a page to the builder as well — things that dont
// count: such as deals below x revenue, cancels, status is x, etc." It closes
// a real hole — nothing stopped a rep winning a deal-count contest on five
// tiny jobs.
//
// CANCELED AND HIDDEN ARE NOT HERE AND MUST NEVER BE ADDED. `scores()` already
// gates on `countsInTotals`, and a second copy of that rule is exactly how the
// two come to disagree. The builder renders them as LOCKED toggles read from
// the engine, which is how they stop being invisible without being duplicated.
//
// Every rule is OFF when unset, so a contest that has never been near this
// page scores exactly as it did before. An empty list means "all of them",
// never "none" — otherwise turning the feature on once would silently zero
// every contest.
const lc = (v) => String(v ?? '').trim().toLowerCase()

// The three rules only. Returns a reason, or null when the deal passes.
function ruleExclusion(deal, comp) {
  const x = comp?.exclusions
  if (!x || typeof x !== 'object') return null

  // Measured on BASELINE, never the job price (convention #1) — a contest that
  // filtered on the headline figure would exclude a different set of deals
  // than the one it scores.
  const min = Number(x.min_deal) || 0
  const base = Number(deal.baseline_revenue) || 0
  if (min > 0 && base < min) return `under the minimum of ${fmt(min)}`

  const statuses = Array.isArray(x.statuses) ? x.statuses.filter(Boolean) : []
  if (statuses.length && !statuses.some(st => lc(st) === lc(deal.status))) {
    return `status is ${deal.status || 'blank'}`
  }

  // A deal with NO office is not dropped by an office filter. The column is
  // blank on a real chunk of history — the known gap the analyst feed reports
  // — and dropping those would quietly shrink a contest for a reason nobody
  // chose.
  const offices = Array.isArray(x.offices) ? x.offices.filter(Boolean) : []
  if (offices.length && deal.office && !offices.some(o => lc(o) === lc(deal.office))) {
    return `${deal.office} is not in this contest`
  }
  return null
}

// What to TELL someone about a deal that is not scoring — the rep-facing
// version, so it reports a deal's own state before it reports a rule. A
// canceled job reading "under the minimum" would send them to argue about the
// wrong thing.
export function dealExclusion(deal, comp) {
  if (isCanceled(deal)) return 'canceled'
  if (isHidden(deal)) return 'not counted on this job'
  if (compExcluded(deal)) return deal.comp_excluded_note
    ? `excluded from contests — ${deal.comp_excluded_note}` : 'excluded from contests'
  return ruleExclusion(deal, comp)
}

// THE RULES AS FACTS, for the rep's side of the contest (per Keaton: "I'd
// want the exclusions listed in the competition details for the reps to see as
// well so there's disputes"). Same wording both sides — a rep and an admin
// must read the same thing when there is an argument.
//
// The canceled/hidden line is ALWAYS present, because it always applies and is
// otherwise completely invisible. The sentence people are actually surprised
// by is the second half of it.
export function exclusionFacts(comp) {
  const x = comp?.exclusions || {}
  const out = []
  const min = Number(x.min_deal) || 0
  if (min > 0) out.push(`Deals under ${fmt(min)} don't count.`)
  const statuses = Array.isArray(x.statuses) ? x.statuses.filter(Boolean) : []
  if (statuses.length) out.push(`Only these statuses count: ${statuses.join(', ')}.`)
  const offices = Array.isArray(x.offices) ? x.offices.filter(Boolean) : []
  if (offices.length) out.push(`Only these offices count: ${offices.join(', ')}.`)
  const vol = Number(x.min_volume) || 0
  if (vol > 0) out.push(`You need at least ${vol} appointment${vol === 1 ? '' : 's'} to be ranked.`)
  out.push('Canceled and hidden jobs never count — a deal that cancels mid-contest drops out of the standings then and there.')
  return out
}

// ── THE BUILDER'S ANSWERS (Decision 8) ────────────────────────────────────
// What the builder has been told so far, read back in PLAIN ENGLISH — the
// engine behind BOTH the left rail and the live preview, so the two can never
// describe the same contest differently. That is not a hypothetical: three
// copies of "is this standings row mine" had already drifted, and one
// person's Close ratio read two different numbers on two screens.
//
// Plain English is the point, not decoration. 7c exists because nobody should
// ever have to learn what `lead_bonus` means; a rail that printed the key
// would undo it. Every line carries:
//   key    — stable, so the rail can anchor a click to the field it came from
//   label  — the question
//   value  — the answer, always a non-empty string
//   blank  — nothing has been chosen yet, so the rail can dim it
//
// The ORDER is the order the form asks the questions. A rail that reads in a
// different order from the fields beneath it is worse than no rail.
export function contestAnswers(comp = {}, { users = [], todayISO = '' } = {}) {
  const c = comp || {}
  const label = (list, key) => list.find(x => x.key === key)?.label || ''
  const line = (key, lbl, value, blank = false) => ({ key, label: lbl, value, blank })

  // WHO COMPETES. The type alone does not say whether you picked two people
  // or twenty-two, which is the one thing a rail is for. `company` and `org`
  // derive their entrants from the roster by role, so there is nothing to
  // pick — and "0 reps" on a contest everybody is in reads as a broken form.
  const type = c.type || 'individual'
  const typeLabel = label(COMP_TYPES, type) || 'Individual'
  const picked = Array.isArray(c.participant_ids) ? c.participant_ids.filter(Boolean) : []
  const sides = Array.isArray(c.sides) ? c.sides.filter(Boolean) : []
  let who, whoBlank = false
  if (type === 'company' || type === 'org') {
    who = `${typeLabel} · Everyone`
  } else if (type === 'squads') {
    who = sides.length ? `${typeLabel} · ${sides.length} side${sides.length === 1 ? '' : 's'}` : typeLabel
    whoBlank = sides.length === 0
  } else if (type === 'matchup' && picked.length === 2) {
    // A HEAD-TO-HEAD NAMES THE TWO PEOPLE. "2 reps" is literally true and
    // useless on the one contest whose entire subject is which two.
    const nm = (id) => users.find(u => u.id === id)?.name || '—'
    who = `${nm(picked[0])} v ${nm(picked[1])}`
  } else {
    const noun = (type === 'team' || type === 'team_avg') ? 'team' : 'rep'
    who = picked.length
      ? `${typeLabel} · ${picked.length} ${noun}${picked.length === 1 ? '' : 's'}`
      : typeLabel
    whoBlank = picked.length === 0
  }

  // HOW YOU WIN. A target and a ladder state their NUMBER — the mode alone
  // ("Target") says nothing a person can check.
  const mode = c.goal_mode || 'race'
  let win = label(COMP_GOAL_MODES, mode).split('—')[0].trim() || 'Race'
  if (mode === 'target') {
    const t = Number(c.goal_target) || 0
    win = t > 0 ? `Reach ${fmtScore(t, c.metric || 'revenue', perRepComp(c))}` : 'Target — no number set'
  } else if (mode === 'locker') {
    const n = compTiers(c).length
    win = n ? `Prize ladder · ${n} prize${n === 1 ? '' : 's'}` : 'Prize ladder — no prizes yet'
  } else if (isBracket(c)) {
    win = 'Knockout bracket'
  }

  // THE PRIZE. The headline stake first (064); failing that, the table of
  // places (7f), which is the other thing a rep reads off the board.
  const places = compPrizes(c).places.length + (compPrizes(c).last ? 1 : 0)
  const prize = String(c.prize || '').trim()
  const prizeVal = prize || (places ? `${places} place${places === 1 ? '' : 's'} set` : 'No prize named')

  // THE LIMITS. "Canceled and hidden never count" is always true, so the
  // exclusions panel is never literally empty — but a contest with nothing
  // ADDED must not read as though somebody configured it.
  const x = c.exclusions || {}
  const rules = [
    Number(x.min_deal) > 0,
    Array.isArray(x.statuses) && x.statuses.filter(Boolean).length > 0,
    Array.isArray(x.offices) && x.offices.filter(Boolean).length > 0,
    Number(x.min_volume) > 0,
  ].filter(Boolean).length

  const range = compDateRange(c, todayISO)

  return [
    line('name', 'Name', String(c.name || '').trim() || 'Untitled contest', !String(c.name || '').trim()),
    line('running', "What you're running", COMP_TEMPLATES.find(t => t.key === templateFor(c))?.label || 'Something else'),
    line('who', 'Who competes', who, whoBlank),
    line('scored', "What's scored", label(COMP_METRICS, c.metric || 'revenue').split('(')[0].trim() || 'Revenue'),
    line('win', 'How you win', win),
    line('credit', 'Who gets credit', label(COMP_CREDIT_MODES, c.credit_mode || 'both').split('—')[0].trim() || 'Setter & closer'),
    line('when', 'When it runs', range || 'Dates not set', !range),
    line('prize', 'Prize', prizeVal, !prize && !places),
    line('limits', 'Exclusions', rules ? `${rules} rule${rules === 1 ? '' : 's'} in force` : 'No extra rules', rules === 0),
  ]
}

// THE REP'S OWN EXCLUDED DEALS. A rep almost never disputes the policy; they
// dispute where their deal went. Only deals IN THE WINDOW — one outside it was
// never in this contest, and calling it "excluded" would send them to argue
// about a rule that had nothing to do with it.
export function myExcludedDeals(comp, deals = [], profileId) {
  if (!profileId) return []
  const out = []
  for (const d of deals) {
    if (!inWindow(d, comp)) continue
    if (saleOwnerId(d) !== profileId && d.closer_id !== profileId) continue
    const reason = dealExclusion(d, comp)
    if (reason) out.push({ deal: d, reason })
  }
  return out
}

// What a NEW contest starts with, given the admin's configured status list.
// SALES ISSUE IS OFF BY DEFAULT (per the design): a job in dispute is not a
// win yet. Canceled never appears as a choice at all — it is a locked toggle.
export const EXCLUSION_DEFAULTS = (statusLabels = []) => ({
  statuses: statusLabels.filter(st => !/^(sales issue|canceled|cancelled)$/i.test(String(st || '').trim())),
})

const scores = (deal, comp) =>
  inWindow(deal, comp) && countsInTotals(deal) && !compExcluded(deal)
  && !ruleExclusion(deal, comp)

const dealValue = (deal, metric) =>
  metric === 'deals' ? 1 : (Number(deal.baseline_revenue) || 0)

// Fraction of a deal's metric that a person earns under the competition's
// credit_mode. Solo deals (no separate closer) treat the setter as the closer.
function personCredit(deal, userId, comp) {
  const isSetter  = deal.setter_id === userId
  const solo      = !deal.closer_id || deal.setter_id === deal.closer_id
  const effCloser = deal.closer_id ?? deal.setter_id
  const isCloser  = effCloser === userId
  switch (comp.credit_mode || 'both') {
    case 'self_gen': return (solo && isSetter) ? 1 : 0
    case 'setter':   return isSetter ? 1 : 0
    case 'closer':   return isCloser ? 1 : 0
    case 'split': {
      if (solo) return isSetter ? 1 : 0
      const closerShare = comp.credit_split_pct == null ? 0.5 : Number(comp.credit_split_pct)
      let c = 0
      if (isSetter) c += (1 - closerShare)
      if (deal.closer_id === userId) c += closerShare
      return c
    }
    // Setter keeps FULL credit and the closer of someone else's lead earns a
    // part share ON TOP (per Keaton: "setter gets full credit, and closer for
    // the lead gets 1/2 credit"). Credit deliberately does NOT conserve —
    // a lead is worth 1.5 deals to the contest, which is the incentive: it
    // pays one rep to hand the lead over and another to go close it.
    // 'split' is the opposite trade, dividing one deal between them.
    case 'lead_bonus': {
      // No lead changed hands, so there is no bonus to pay: the rep who set
      // AND closed it earns one credit, not one and a half.
      if (solo) return isSetter ? 1 : 0
      // Nobody recorded as setter — treat it as the closer's own deal, the
      // same fallback `saleOwnerId` uses everywhere else, so a blank field
      // costs the closer nothing.
      if (!deal.setter_id) return isCloser ? 1 : 0
      let c = 0
      if (isSetter) c += 1
      if (deal.closer_id === userId) c += creditCloserShare(comp)
      return c
    }
    case 'both':
    default: return (isSetter || isCloser) ? 1 : 0
  }
}

// Every scoring fn returns { score, revenue } — revenue is the credited
// baseline $ regardless of the competition metric, so a deal-count contest
// can display the money its deals represent alongside the count.
function personScore(userId, deals, comp) {
  let total = 0, revenue = 0
  for (const d of deals) {
    if (!scores(d, comp)) continue   // canceled / hidden / contest-excluded don't count
    const credit = personCredit(d, userId, comp)
    if (credit) {
      total   += dealValue(d, comp.metric) * credit
      revenue += (Number(d.baseline_revenue) || 0) * credit
    }
  }
  return { score: total, revenue }
}

// A team's score: deals in the window the team is credited for under the chosen
// credit_mode. 'split' and 'lead_bonus' behave like 'both' here — a deal counts
// ONCE for a team however its two reps are credited individually, so a team
// cannot score 1.5 for one sale by employing both halves of it.
function teamScore(managerId, deals, users, comp) {
  const ids = new Set([managerId, ...users.filter(u => u.manager_id === managerId).map(u => u.id)])
  let total = 0, revenue = 0
  for (const d of deals) {
    if (!scores(d, comp)) continue   // canceled / hidden / contest-excluded don't count
    if (teamCounts(d, ids, comp)) {
      total   += dealValue(d, comp.metric)
      revenue += Number(d.baseline_revenue) || 0
    }
  }
  return { score: total, revenue }
}

// THE COMPANY'S OWN TOTAL — every deal that counts, counted ONCE, at full
// value. No credit multiplier is applied, for the same reason team scoring
// doesn't apply one: `lead_bonus` pays the setter a full credit AND the closer
// a part share on top, so a handed-over lead is worth 1.5 deals to an
// individual board. On an ORG total that would report more revenue than the
// company actually sold, and the figure has to match the Dashboard.
//
// `credit_mode` still narrows WHICH deals qualify, but only `self_gen` means
// anything here: at org level there is no team to be inside or outside of, so
// setter / closer / both all resolve to "everything that sold".
//
// Note it does NOT read setter_id or closer_id to decide inclusion. A deal
// whose setter never matched the roster (060) still sold, so it still counts —
// dropping it would put the card a deal below the Dashboard with no
// explanation.
function orgScore(deals, comp) {
  const soloOnly = (comp.credit_mode || 'both') === 'self_gen'
  let total = 0, revenue = 0, count = 0
  for (const d of deals) {
    if (!scores(d, comp)) continue   // canceled / hidden / contest-excluded don't count
    if (soloOnly && d.closer_id && d.closer_id !== d.setter_id) continue
    total   += dealValue(d, comp.metric)
    revenue += Number(d.baseline_revenue) || 0
    count++
  }
  return { score: total, revenue, count, total }
}

// WHO PUT WHAT INTO THE COMPANY'S NUMBER — owner-credited, so the parts add
// up to the whole EXACTLY. `saleOwnerId` is the site's one ownership rule
// (setter, falling back to the closer when no setter is recorded), which is
// also what the Dashboard's Revenue column uses, so a rep's line here equals
// their line there.
//
// Deliberately NOT each person's `personScore`: those apply credit modes and
// can count one deal on two rows, so the contributions would sum past the
// total the bar is measuring. A list that doesn't add up is worse than no
// list on a card whose whole subject is one shared number.
//
// The consequence, which the card says out loud: a rep who only CLOSES other
// people's leads shows a small figure here. That is the honest reading of
// "whose deal is it", and the Dashboard's Total Revenue column is where the
// closer's involvement is credited.
export function orgContributors(deals, users = [], comp = {}, opts = {}) {
  const soloOnly = (comp.credit_mode || 'both') === 'self_gen'
  const hidden = opts.hiddenIds
  const byId = new Map()
  let unassigned = { score: 0, revenue: 0, count: 0 }
  for (const d of deals) {
    if (!scores(d, comp)) continue
    if (soloOnly && d.closer_id && d.closer_id !== d.setter_id) continue
    const value = dealValue(d, comp.metric)
    const rev = Number(d.baseline_revenue) || 0
    const owner = saleOwnerId(d)
    if (!owner) { unassigned.score += value; unassigned.revenue += rev; unassigned.count++; continue }
    const row = byId.get(owner) || { id: owner, score: 0, revenue: 0, count: 0 }
    row.score += value; row.revenue += rev; row.count++
    byId.set(owner, row)
  }
  const rows = [...byId.values()].map(r => ({
    ...r, name: users.find(u => u.id === r.id)?.name ?? 'Unknown',
    ghost: !!users.find(u => u.id === r.id)?.ghost,
  }))
  // A ghost's deals stay in the company total — only their NAME is withheld
  // from non-admins, the same rule every other board follows. So their row is
  // folded into Unassigned rather than dropped, or the list would stop adding
  // up for exactly the people who can't see why.
  const visible = []
  for (const r of rows) {
    if (hidden && hidden.size && hidden.has(r.id)) {
      unassigned.score += r.score; unassigned.revenue += r.revenue; unassigned.count += r.count
    } else visible.push(r)
  }
  visible.sort((a, b) => b.score - a.score)
  if (unassigned.count > 0) visible.push({ id: '__unassigned', name: 'Unassigned', ...unassigned })
  return visible
}

// Whether a team is credited for a deal under the chosen mode (ignores cancel).
function teamCounts(deal, ids, comp) {
  const setterIn = ids.has(deal.setter_id)
  const solo     = !deal.closer_id || deal.setter_id === deal.closer_id
  const closerIn = ids.has(deal.closer_id ?? deal.setter_id)
  switch (comp.credit_mode || 'both') {
    case 'self_gen': return solo && setterIn
    case 'setter':   return setterIn
    case 'closer':   return closerIn
    default:         return setterIn || closerIn
  }
}

// ── Squads ("Grouped Teams") — sides mixing whole teams + individual reps ──
// Membership is DATE-EFFECTIVE: a person belongs to a side on a given date if
// they're named directly (rep_ids) or their team AS OF THAT DATE is one of the
// side's team_ids (same teamOfSale rule as every dashboard — a mid-contest
// roster move never swings the contest retroactively). Requires opts.teamCtx
// = { usersById, heads, changesByProfile }; without it, team_ids fall back to
// current-roster membership.
function personInSide(personId, saleDate, side, teamCtx) {
  if (!personId) return false
  if ((side.rep_ids || []).includes(personId)) return true
  const teams = side.team_ids || []
  if (!teams.length) return false
  if (teamCtx) {
    const k = teamOfSale(personId, saleDate, teamCtx.usersById, teamCtx.heads, teamCtx.changesByProfile)
    return teams.includes(k)
  }
  return false
}

// Whether a side is credited for a deal under the chosen mode (like teamCounts).
function sideCounts(deal, side, comp, teamCtx) {
  const setterIn = personInSide(deal.setter_id, deal.sale_date, side, teamCtx)
  const solo     = !deal.closer_id || deal.setter_id === deal.closer_id
  const closerIn = personInSide(deal.closer_id ?? deal.setter_id, deal.sale_date, side, teamCtx)
  switch (comp.credit_mode || 'both') {
    case 'self_gen': return solo && setterIn
    case 'setter':   return setterIn
    case 'closer':   return closerIn
    default:         return setterIn || closerIn
  }
}

function sideScore(side, deals, comp, teamCtx) {
  let total = 0, revenue = 0
  for (const d of deals) {
    if (!scores(d, comp)) continue   // canceled / hidden / contest-excluded don't count
    if (sideCounts(d, side, comp, teamCtx)) {
      total   += dealValue(d, comp.metric)
      revenue += Number(d.baseline_revenue) || 0
    }
  }
  return { score: total, revenue }
}

// ── Team Average ("per rep") — a team's metric divided by its head count ──
// Per Keaton: teams compete on average production per rep, and part-timers
// can be left out. `comp.excluded_ids` (migration 047) removes a person from
// BOTH sides of the average — their deals don't count for the team and they
// aren't counted as a rep — so pulling someone out never warps the number.
//
// Numerator: the team's in-window, non-canceled deals, attributed like every
// team view (date-effective teamOfSale by sale date; current-roster fallback
// when no teamCtx), credited per credit_mode, skipping excluded people.
// Denominator ("roster"): active members of the team as of the window end
// (today while it's running) ∪ everyone who actually earned credit in the
// window (a rep who left mid-contest still counts on both sides) − excluded.
// One population on both sides is what makes it an average and not a ratio
// of two different groups.
const localToday = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// Membership test for a Team Average team, built ONCE per team: (personId,
// dateISO) → is this person on `headId`'s team that day. With a teamCtx it is
// the date-effective rule (`teamOfSale`); without one (Home's card) it falls
// back to the CURRENT grouping — `teamKeyFor`, the same rule the People chart
// draws — never raw manager_id, which would put a manager who reports to a
// director on the director's team as well as their own.
function teamAvgMembership(headId, users, teamCtx) {
  if (teamCtx) {
    const { usersById, heads, changesByProfile } = teamCtx
    return (pid, date) => !!pid && teamOfSale(pid, date, usersById, heads, changesByProfile) === headId
  }
  // No history → teamOfSale with an empty change log = today's grouping,
  // including the one-hop chain through a demoted ex-head (Tyler → Colt →
  // Jared) that teamKeyFor alone would file as Unassigned.
  const usersById = Object.fromEntries(users.map(u => [u.id, u]))
  const heads = headIdSet(users)
  const current = new Set(users.filter(u => teamOfSale(u.id, null, usersById, heads, {}) === headId).map(u => u.id))
  return (pid) => !!pid && current.has(pid)
}

// The people a deal is credited to for a Team Average team — [] if none.
// The deal itself counts ONCE (like teamCounts/sideCounts); the ids are
// returned so the roster can include everyone who actually earned credit.
function teamAvgCredited(deal, comp, onTeamFn, excluded) {
  const onTeam = (pid, date) => !!pid && !excluded.has(pid) && onTeamFn(pid, date)
  const effCloser = deal.closer_id ?? deal.setter_id
  const solo      = !deal.closer_id || deal.setter_id === deal.closer_id
  const setterOk  = onTeam(deal.setter_id, deal.sale_date)
  const closerOk  = onTeam(effCloser, deal.sale_date)
  switch (comp.credit_mode || 'both') {
    case 'self_gen': return (solo && setterOk) ? [deal.setter_id] : []
    case 'setter':   return setterOk ? [deal.setter_id] : []
    case 'closer':   return closerOk ? [effCloser] : []
    default: {
      const ids = []
      if (setterOk) ids.push(deal.setter_id)
      if (closerOk && effCloser !== deal.setter_id) ids.push(effCloser)
      return ids
    }
  }
}

// Everyone who WOULD count toward a Team Average team before exclusions:
// active members as of the window end (today while it's running) ∪ everyone
// who earned credit in the window. This is the ONE roster rule — the engine
// divides by it (minus `excluded_ids`) and the modal renders its chips from
// it, so the "N of M count" label and the card's "÷ N reps" always agree.
// Deactivation isn't date-logged, so a deactivated member who sold nothing in
// the window drops out even from a finished contest; `excluded_ids` is the
// admin's explicit tool either way.
export function teamAvgRoster(headId, deals = [], users = [], comp = {}, teamCtx = null) {
  const onTeam = teamAvgMembership(headId, users, teamCtx)
  const none = new Set()
  const ids = new Set()
  const byId = new Map(users.map(u => [u.id, u]))
  // FLEX AND AWAY LEAVE THE DIVISOR, NOT THE TOTAL (migration 062). Their
  // deals still score — `teamAvgScore` sums those separately — so Jordan's
  // 24 deals over 4 counted reps is 6.0, not 20 ÷ 4. That gives a team with
  // flex reps an edge over an identical team without, which is the trade
  // Keaton chose; `comp.excluded_ids` is still the way to level one race,
  // and is a DIFFERENT tool because it drops their deals as well.
  //
  // BOTH loops have to skip them. The first adds anyone who earned credit,
  // so filtering only the roster loop would put Kyltan straight back into
  // the divisor the moment he sold anything.
  for (const d of deals) {
    if (!scores(d, comp)) continue   // canceled / hidden / contest-excluded don't count
    teamAvgCredited(d, comp, onTeam, none).forEach(p => {
      if (countsInHeadcount(byId.get(p))) ids.add(p)
    })
  }
  const today = localToday()
  const asOf  = comp.end_date && comp.end_date < today ? comp.end_date : today
  for (const u of users) {
    if (!countsInHeadcount(u)) continue   // subsumes the old `active === false` skip
    if (onTeam(u.id, asOf)) ids.add(u.id)
  }
  return [...ids]
}

function teamAvgScore(headId, deals, users, comp, teamCtx) {
  const excluded = new Set(comp.excluded_ids || [])
  const onTeam = teamAvgMembership(headId, users, teamCtx)
  let total = 0, revenue = 0
  for (const d of deals) {
    if (!scores(d, comp)) continue   // canceled / hidden / contest-excluded don't count
    if (!teamAvgCredited(d, comp, onTeam, excluded).length) continue
    total   += dealValue(d, comp.metric)
    revenue += Number(d.baseline_revenue) || 0
  }
  const roster = teamAvgRoster(headId, deals, users, comp, teamCtx).filter(id => !excluded.has(id))
  const count = roster.length
  return { score: count ? total / count : 0, revenue, total, count, roster }
}

// ── Rounds ────────────────────────────────────────────────────
// Normalized, chronologically sorted rounds (only rows with both dates count).
export function compRounds(comp) {
  return (comp.rounds || [])
    .filter(r => r && r.start && r.end)
    .slice()
    .sort((a, b) => String(a.start).localeCompare(String(b.start)))
}

export function roundStatus(round, todayISO) {
  if (todayISO < round.start) return 'upcoming'
  if (todayISO > round.end) return 'ended'
  return 'active'
}

// Standings for ONE round: same competition rules, the round's window, scores
// reset (manual competition-level overrides don't apply — rounds are computed;
// the admin override for a round is its winner_id, not its scores).
export function roundStandings(comp, round, deals = [], users = [], opts = {}) {
  return competitionStandings(
    { ...comp, start_date: round.start, end_date: round.end, manual_scores: {} },
    deals, users, opts)
}

// The round's winner entrant (or null while nobody has scored / pre-round):
// winner_id override wins; otherwise the top of the round's standings.
export function roundWinner(comp, round, deals = [], users = [], opts = {}) {
  const standings = roundStandings(comp, round, deals, users, opts)
  if (round.winner_id) {
    const w = standings.find(e => e.id === round.winner_id)
    if (w) return { ...w, overridden: true }
    return { id: round.winner_id, name: '—', score: 0, overridden: true }
  }
  const top = standings[0]
  return top && top.score > 0 ? top : null
}

// The deals that make up an entrant's score, for the admin drill-down:
// [{ deal, value, credit, contribution }] newest-first. `value` is the deal's
// metric (baseline or 1), `credit` the fraction earned, `contribution` the
// product that's added to the score.
export function competitionEntryDeals(comp, entrantId, deals = [], users = [], opts = {}) {
  const out = []
  const ids = comp.type === 'team'
    ? new Set([entrantId, ...users.filter(u => u.manager_id === entrantId).map(u => u.id)])
    : null
  const side = comp.type === 'squads' ? (comp.sides || []).find(s => s.id === entrantId) : null
  const avgOnTeam  = comp.type === 'team_avg' ? teamAvgMembership(entrantId, users, opts.teamCtx) : null
  const avgExcluded = new Set(comp.excluded_ids || [])
  for (const d of deals) {
    if (!inWindow(d, comp)) continue
    const credit = comp.type === 'org'
      // Every deal in the window is the company's, at full value — the same
      // rule orgScore counts by, so the drill-down adds up to the card.
      ? (((comp.credit_mode || 'both') === 'self_gen' && d.closer_id && d.closer_id !== d.setter_id) ? 0 : 1)
      : comp.type === 'team'
      ? (teamCounts(d, ids, comp) ? 1 : 0)
      : comp.type === 'squads'
        ? (side && sideCounts(d, side, comp, opts.teamCtx) ? 1 : 0)
        : comp.type === 'team_avg'
          ? (teamAvgCredited(d, comp, avgOnTeam, avgExcluded).length ? 1 : 0)
          : personCredit(d, entrantId, comp)
    if (!credit) continue
    // Include canceled and contest-excluded deals too, but flagged & worth 0 —
    // they show struck-out so an admin can see what WOULD count, and can undo
    // the exclusion from right here, which is where the need shows up.
    // A HIDDEN deal (052) is worth 0 here too — it scores nowhere. It used to
    // render with its full contribution because only `isCanceled` was tested,
    // so the drill-down's total disagreed with the standing it explained.
    const canceled = isCanceled(d)
    const excluded = compExcluded(d)
    // A deal an EXCLUSION RULE drops is listed the same way — struck out,
    // worth nothing, with the reason printed — so an admin can see what would
    // count and why it does not.
    const ruled = ruleExclusion(d, comp)
    const dead = canceled || excluded || isHidden(d) || !!ruled
    const value = dealValue(d, comp.metric)
    out.push({ deal: d, value, credit, canceled, excluded, hidden: isHidden(d),
               exclusionReason: ruled, contribution: dead ? 0 : value * credit })
  }
  return out.sort((a, b) => ((a.deal.sale_date ?? '') < (b.deal.sale_date ?? '') ? 1 : -1))
}

export function competitionStatus(comp, todayISO) {
  if (comp.active === false) return 'ended'
  if (comp.start_date && todayISO < comp.start_date) return 'upcoming'
  if (comp.end_date && todayISO > comp.end_date) return 'ended'
  return 'active'
}

// Ranked entrants: [{ id, name, score, manual, rank, target, earned, progress }]
// sorted high → low. target/earned/progress are populated for 'target' goals.
// opts.hiddenIds: entrant ids to drop from the displayed standings (ghost users
// for non-admins). Their deals still feed team scores — only their own row is
// removed, then ranks are renumbered.
// ── Scoring an APPOINTMENT metric ─────────────────────────────────────────
// One repActivity run per standings build, windowed to the competition (or to
// the displayed ROUND, since the page passes the displayed comp). Entrants then
// read their own members off it.
function apptContext(comp, deals, users, opts) {
  const rows = repActivity(opts.leads || [], deals, {
    users, from: comp.start_date, to: comp.end_date,
  }).rows
  return {
    spec: APPT_SPECS[comp.metric],
    byRep: new Map(rows.map(r => [r.id, r])),
    teamCtx: opts.teamCtx,
  }
}

// Which people an entrant IS. Each branch mirrors that type's DEAL scorer, so
// an appointment contest groups people the same way a deal contest does — the
// legacy `team` type by raw manager_id, a squad by `personInSide`.
//
// Exported because the WIN tally (7h) needs the same answer: a 3v3 call-out is
// won by three people, and crediting the side's id instead would accumulate
// nothing — `sides[].id` is generated per contest, so "Red Team" in two
// contests is two different ids and a board keyed on it could never add up.
export function entrantMembers(entrant, comp, users, teamCtx) {
  if (comp.type === 'org') return users.map(u => u.id)
  if (comp.type === 'team' || comp.type === 'team_avg')
    return [entrant.id, ...users.filter(u => u.manager_id === entrant.id).map(u => u.id)]
  if (comp.type === 'squads') {
    const side = (comp.sides || []).find(s => s.id === entrant.id) || {}
    return users.filter(u => personInSide(u.id, comp.end_date, side, teamCtx)).map(u => u.id)
  }
  return [entrant.id]
}

function apptScore(entrant, comp, ctx, users, deals) {
  const { spec, byRep } = ctx
  const ids = entrantMembers(entrant, comp, users, ctx.teamCtx)
  let count = 0, num = 0, den = 0
  for (const id of ids) {
    const r = byRep.get(id)
    if (!r) continue
    if (spec.field) count += Number(r[spec.field]) || 0
    else { num += Number(r[spec.num]) || 0; den += Number(r[spec.den]) || 0 }
  }

  // A COUNT. Team Average divides it by the SAME roster the deal scorer uses,
  // so the "÷ N reps" a card prints is one number with one definition.
  if (spec.field) {
    if (comp.type === 'team_avg') {
      const roster = teamAvgRoster(entrant.id, deals, users, comp, ctx.teamCtx)
      const n = roster.length || 1
      return { score: count / n, revenue: 0, total: count, count: roster.length }
    }
    return { score: count, revenue: 0 }
  }

  // A RATE. Computed from the SUMS, never averaged from the rows — averaging
  // two reps' rates weights a rep with two appointments as heavily as one with
  // forty, which is a different number and is wrong.
  //
  // THE VOLUME FLOOR is what makes a rate safe to score at all: without one, a
  // rep who runs a single appointment and closes it has a 100% close rate and
  // wins the contest. It lives in `exclusions` (migration 069), which is why
  // that page had to exist before rates could be offered.
  const floor = Number(comp.exclusions?.min_volume) || 0
  if (floor > 0 && den < floor) return { score: 0, revenue: 0, num, den, belowFloor: true }

  // rateOrNull is THE cross-source rule: over 100% and a zero denominator both
  // read as "this cannot be read as a rate". A null cannot be ranked, so it
  // scores 0 and the row carries the reason rather than stating a false number.
  const pct = rateOrNull(num, den)
  if (pct == null) return { score: 0, revenue: 0, num, den, rateUnreadable: den > 0 }
  return { score: Math.round(pct), revenue: 0, num, den }
}

export function competitionStandings(comp, deals = [], users = [], opts = {}) {
  const nameOf = (id) => users.find(u => u.id === id)?.name ?? '—'
  const hidden = opts.hiddenIds
  let entrants = []
  if (comp.type === 'org') {
    // ONE entrant, and it is not a person. There is nothing to rank and
    // nothing to pick — the company is the whole field.
    entrants = [{ id: ORG_ENTRANT_ID, name: 'Everyone' }]
  } else if (comp.type === 'company') {
    entrants = users.filter(u => ['rep', 'manager', 'director', 'vp'].includes(u.role)).map(u => ({ id: u.id, name: u.name }))
  } else if (comp.type === 'team' || comp.type === 'team_avg') {
    entrants = (comp.participant_ids || []).map(id => ({ id, name: teamLabel(users.find(u => u.id === id)) }))
  } else if (comp.type === 'squads') {
    entrants = (comp.sides || []).map(s => ({ id: s.id, name: s.name || 'Unnamed side' }))
  } else {
    entrants = (comp.participant_ids || []).map(id => ({ id, name: nameOf(id) }))
  }
  if (hidden && hidden.size) entrants = entrants.filter(e => !hidden.has(e.id))

  const manual = comp.manual_scores || {}
  const target = comp.goal_mode === 'target' ? (Number(comp.goal_target) || 0) : 0
  const tiers = isLocker(comp) ? compTiers(comp) : []
  // ONE scorer call, parameterised by the competition — so the second metric a
  // mixed locker needs is the SAME engine run again with `metric` swapped,
  // never a second definition of scoring that could drift from this one.
  const apptCtx = isApptMetric(comp.metric) ? apptContext(comp, deals, users, opts) : null
  const runScore = (e, c) => apptCtx && isApptMetric(c.metric)
    ? apptScore(e, c, apptCtx, users, deals)
    : c.type === 'org'
    ? orgScore(deals, c)
    : c.type === 'team'
    ? teamScore(e.id, deals, users, c)
    : c.type === 'squads'
      ? sideScore((c.sides || []).find(s => s.id === e.id) || {}, deals, c, opts.teamCtx)
      : c.type === 'team_avg'
        ? teamAvgScore(e.id, deals, users, c, opts.teamCtx)
        : personScore(e.id, deals, c)

  // The OTHER metric is only scored when the ladder actually uses it. A
  // single-metric locker — still the common case — costs nothing extra, which
  // matters because every scorer walks every deal.
  const ownMetric = comp.metric === 'deals' ? 'deals' : 'revenue'
  const otherMetric = ownMetric === 'deals' ? 'revenue' : 'deals'
  const needsOther = tiers.some(t => t.metric === otherMetric)
  const otherComp = needsOther ? { ...comp, metric: otherMetric } : null

  return entrants
    .map(e => {
      const override = manual[e.id]
      const hasManual = override != null && override !== ''
      const computed = runScore(e, comp)
      const score = hasManual ? Number(override) : computed.score
      // A manual score is stated in the competition's own metric, so it
      // replaces that side only — the other metric stays computed rather than
      // being left blank, which would silently lock every prize in that unit.
      const scores = tiers.length
        ? { [ownMetric]: score, [otherMetric]: needsOther ? runScore(e, otherComp).score : score }
        : null
      // revenue stays computed even under a manual score override. Team
      // Average entries also carry the raw total and head count so the page
      // can show "12 deals ÷ 4 reps" under the average.
      return { ...e, score, revenue: computed.revenue, manual: hasManual,
               total: computed.total, count: computed.count, scores,
               // A rate carries its own numerator and denominator so a card can
               // print "2 of 3 held", and the reason it is unreadable or unscored.
               num: computed.num, den: computed.den,
               belowFloor: computed.belowFloor, rateUnreadable: computed.rateUnreadable }
    })
    .sort((a, b) => b.score - a.score)
    .map((e, i) => {
      // A locker entry carries its whole ladder position, so the row, the
      // ladder panel and any export all read one object and cannot disagree.
      const locker = tiers.length ? lockerProgress(e.scores || e.score, tiers) : null
      return {
        ...e,
        rank: i + 1,
        target,
        // On a locker, "earned" means the WHOLE ladder is cleared — the same
        // 🎉 chip, kept honest: on a target it means the one number is met.
        earned: target > 0 ? e.score >= target : !!locker?.complete,
        progress: target > 0 ? Math.min(e.score / target, 1) : null,
        locker,
      }
    })
}

// ── Movement: where each entrant stood a week ago ─────────────────────────
// The arrows are what make a board read as a live race rather than a table,
// and they need NO new data — the same engine is re-run with the window ended
// `days` ago and the two rank orders are diffed.
//
// RANKS ARE TIE-AWARE HERE, unlike `competitionStandings`, which numbers rows
// 1..n for display. Equal scores must share a place or the arrows are
// fiction: a contest where eight people are still on $0 sorts them by
// `participant_ids` order, so a strict 1..n snapshot would invent a rank
// nobody held and report movement for people who have done nothing.
function rankWithTies(entries) {
  const out = new Map()
  let place = 0, seen = 0, last = null
  for (const e of [...entries].sort((a, b) => b.score - a.score)) {
    seen++
    if (last === null || e.score !== last) { place = seen; last = e.score }
    out.set(e.id, place)
  }
  return out
}

// Map of entrant id → { delta, prevRank, rank }. `delta` is places GAINED, so
// positive is up the board. An entrant missing from the map gets no arrow.
// Pass the DISPLAYED comp (a round carries its own window), and `days` is how
// far back to look.
export function standingsMovement(comp, deals = [], users = [], opts = {}, todayISO = null, days = 7) {
  const out = new Map()
  if (!comp || !todayISO) return out
  const prevEnd = shiftDay(todayISO, -Math.abs(Number(days) || 7))
  if (!prevEnd) return out
  // Nothing had happened yet a week ago, so there is no "before" to compare.
  if (comp.start_date && prevEnd < comp.start_date) return out
  // The contest was already over by then — its final board is not "movement".
  if (comp.end_date && prevEnd >= comp.end_date) return out
  // Manual overrides are a statement about NOW, not about last week, so the
  // prior snapshot is computed; entrants carrying one are skipped below.
  const prev = competitionStandings({ ...comp, end_date: prevEnd, manual_scores: {} }, deals, users, opts)
  if (!prev.some(e => e.score > 0)) return out    // the race hadn't started moving
  const cur = competitionStandings(comp, deals, users, opts)
  const pr = rankWithTies(prev), cr = rankWithTies(cur)
  for (const e of cur) {
    if (e.manual) continue
    const p = pr.get(e.id), c = cr.get(e.id)
    if (p == null || c == null) continue
    out.set(e.id, { delta: p - c, prevRank: p, rank: c })
  }
  return out
}

// ── Pace: what this score becomes if the rest of the contest goes like the
// part already run. For a locker it answers the question a ladder provokes —
// "how many will I actually get?" — and for a target, whether they are ahead.
// Null when there is nothing to project: no window, not started, or finished
// (a projection on the last day is just the score).
export function compPace(comp, score, todayISO) {
  if (!comp || !todayISO) return null
  const { start_date: s, end_date: e } = comp
  if (!s || !e || todayISO < s) return null
  const total = dayDiff(s, e)
  const gone = dayDiff(s, todayISO)
  if (total == null || gone == null) return null
  const totalDays = total + 1, elapsed = gone + 1       // both ends inclusive
  if (!(elapsed > 0) || elapsed >= totalDays) return null
  const projected = ((Number(score) || 0) / elapsed) * totalDays
  const out = { projected, elapsed, totalDays, fraction: elapsed / totalDays }
  if (isLocker(comp)) {
    const tiers = compTiers(comp)
    out.tiers = tiers.length
    out.paceUnlocked = lockerProgress(projected, tiers).unlocked
  }
  const target = comp.goal_mode === 'target' ? (Number(comp.goal_target) || 0) : 0
  if (target > 0) out.onPace = projected >= target
  return out
}

// ── Whose row is mine ─────────────────────────────────────────────────────
// THE ONE RULE for "does this standings row belong to the viewer", because a
// row can be a person, a team, a squad side or a team average and each matches
// differently. It existed in three places — the competition card, My Card's
// "contests you're in", and the page's own strip — and the copies had already
// drifted: My Card's never matched a SQUAD side, so a rep in a grouped-teams
// contest was told they weren't in it.
//
// `myTeamKey` is the viewer's RESOLVED team key (`teamKeyFor`), never raw
// manager_id — a rep under a demoted ex-manager lands on the absorbing team.
// The legacy 'team' type scores by raw manager_id, so it is matched that way.
export function myEntryMatcher(comp, profileId, myTeamKey = null, managerId = null) {
  if (!comp || !profileId) return () => false
  const left = new Set(comp.excluded_ids || [])
  const sides = comp.sides || []
  return (entry) => {
    if (!entry) return false
    // EVERYONE is in a company goal — that is the entire point of it, and it
    // is what puts the contest on every rep's "Your spot" strip and My Card.
    if (comp.type === 'org') return entry.id === ORG_ENTRANT_ID
    if (entry.id === profileId) return true
    if (comp.type === 'team') return managerId != null && entry.id === managerId
    if (comp.type === 'team_avg') return entry.id === myTeamKey && !left.has(profileId)
    if (comp.type === 'squads') {
      return sides.some(sd => sd.id === entry.id &&
        ((sd.rep_ids || []).includes(profileId) || (sd.team_ids || []).includes(myTeamKey)))
    }
    return false
  }
}

// ── Who WON (Decision 7h) ─────────────────────────────────────────────────
// Keaton's second complaint about this page: "When someone wins nothing
// happens other than we can see it." Three surfaces read this engine — the
// announcement at the top of the page, the row on the winner's own card, and
// the Hall of Fame in Records — so all three are one definition of winning.
//
// A RACE IS THE UNIT THAT GETS WON, and a race is a finished ROUND when a
// contest has rounds, else the finished contest itself. 038 calls a round "a
// fresh race with its own prize" and the card defaults to the active round, so
// on a contest split into weeks the rounds ARE the races. Counting the overall
// board as well would credit a dominant rep twice for the same period.
//
// A LIVE contest can have finished rounds, and those are wins — which is what
// makes this work for the weekly contests Keaton actually runs.
export function compRaces(comp, todayISO, sinceISO = null) {
  // ONE ENTRANT CANNOT WIN. An org contest is the whole company working toward
  // one number; its moment is the bar filling, which its own card already
  // shows. Giving it a "winner" would also hand every rep a win, since
  // `myEntryMatcher` matches everyone on an org contest by design.
  if (!comp || isOrgGoal(comp) || !todayISO) return []
  const recent = (end) => !sinceISO || (end && end >= sinceISO)
  const rounds = compRounds(comp)
  if (rounds.length) {
    return rounds
      .filter(r => todayISO > r.end && recent(r.end))
      .map(r => ({
        key: `${comp.id}:${r.id}`, comp, round: r, end: r.end,
        name: comp.name, raceName: r.name || 'Round', prize: r.prize || comp.prize || '',
      }))
  }
  if (competitionStatus(comp, todayISO) !== 'ended') return []
  // A contest switched off early has no end date to sit in the recent window —
  // it still belongs in the Hall of Fame, it just cannot be dated.
  if (!recent(comp.end_date)) return []
  return [{ key: String(comp.id), comp, round: null, end: comp.end_date || '',
            name: comp.name, raceName: '', prize: comp.prize || '' }]
}

// The winner(s) of one race, or null when nobody won it.
//
// `opts` must NOT carry `hiddenIds`: a winner is a fact about one entrant, and
// dropping a ghost's row would renumber the board and announce the RUNNER-UP as
// the winner. Ghost suppression happens after, by hiding the whole race from a
// non-admin — a gap is what ghosting means; promoting second place is a lie.
export function raceWinner(race, deals = [], users = [], opts = {}) {
  if (!race) return null
  const { comp, round } = race
  const standings = round
    ? roundStandings(comp, round, deals, users, opts)
    : competitionStandings(comp, deals, users, opts)
  const members = (entries) => [...new Set(
    entries.flatMap(e => entrantMembers(e, comp, users, opts.teamCtx)))]
  // An admin naming a round's winner overrides the scores outright (038) —
  // that is what the select on the card is for.
  if (round?.winner_id) {
    const w = standings.find(e => e.id === round.winner_id)
    const entries = w ? [w] : [{ id: round.winner_id, name: '—', score: 0 }]
    return { entries, score: w?.score ?? 0, tied: false, overridden: true,
             memberIds: w ? members([w]) : [round.winner_id] }
  }
  const top = standings[0]
  if (!top || !(top.score > 0)) return null
  // ON A TARGET OR A LADDER, WINNING MEANS THE GOAL WAS MET. A contest whose
  // prize was for reaching $500k and whose best was $120k was not won by the
  // person who came closest — it ended unachieved, and recording a win for it
  // would put a prize nobody earned in the Hall of Fame.
  if ((comp.goal_mode === 'target' || isLocker(comp)) && !top.earned) return null
  // A TIE IS SHARED, NOT BROKEN. `competitionStandings` numbers rows 1..n for
  // display and sorts equal scores in entrant order, so `standings[0]` among
  // equals is arbitrary. Deals, appointments and rate contests tie constantly
  // (3 each, 100% each), so picking one would crown whoever happens to sit
  // first in `participant_ids`.
  const entries = standings.filter(e => e.score === top.score)
  return { entries, score: top.score, tied: entries.length > 1, overridden: false,
           memberIds: members(entries) }
}

// Every race that has been WON, newest first. One standings build per race, so
// pass `sinceISO` when you only need the recent ones — a year-long contest
// auto-split into weeks is 52 races, and the announcement needs 7 days of them.
export function wonRaces(comps = [], deals = [], users = [], opts = {}, todayISO = null, sinceISO = null) {
  if (!todayISO) return []
  const out = []
  for (const comp of comps) {
    for (const race of compRaces(comp, todayISO, sinceISO)) {
      const winner = raceWinner(race, deals, users, opts)
      if (winner) out.push({ ...race, winner })
    }
  }
  return out.sort((a, b) => String(b.end).localeCompare(String(a.end)))
}

// Races won in the last `days` — the announcement at the top of the page.
export function recentWins(races = [], todayISO = null, days = 7) {
  if (!todayISO) return []
  const since = shiftDay(todayISO, -Math.abs(Number(days) || 7))
  return races.filter(r => r.end && r.end >= since && r.end <= todayISO)
}

// THE WINS BOARD IS A BOARD OF PEOPLE. A team or a side win is credited to its
// members (see `entrantMembers`), so a 3v3 call-out gives three reps a win each
// and the tally actually accumulates across contests.
//
// Call-out wins are counted SEPARATELY and not policed: if reps set up their
// own challenges, someone can farm wins by calling out the same weak rep over
// and over. The approval gate blocks the extreme case; the board just states
// that a win you set up yourself is not the same as one you were put in.
export function winsBoard(races = [], users = [], opts = {}) {
  const hidden = opts.hiddenIds
  const byId = new Map()
  for (const r of races) {
    const isCallout = r.comp?.kind === 'callout'
    for (const id of r.winner.memberIds) {
      if (hidden?.has?.(id)) continue
      let row = byId.get(id)
      if (!row) {
        row = { id, name: users.find(u => u.id === id)?.name ?? '—',
                wins: 0, callouts: 0, last: null }
        byId.set(id, row)
      }
      row.wins++
      if (isCallout) row.callouts++
      // `races` is newest-first, so the first one seen is the latest.
      if (!row.last) row.last = r
    }
  }
  return [...byId.values()].sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name))
}

// One person's wins — the "Kept" row on My Card.
export function winsFor(races = [], profileId) {
  if (!profileId) return { wins: 0, callouts: 0, last: null }
  const mine = races.filter(r => r.winner.memberIds.includes(profileId))
  return {
    wins: mine.length,
    callouts: mine.filter(r => r.comp?.kind === 'callout').length,
    last: mine[0] || null,
  }
}

// What a won race is called, where the name travels away from its own card.
// A round needs its contest's name beside it ("January Push — Week 2"), a
// whole contest does not.
export const raceLabel = (race) =>
  race?.raceName ? `${race.name} — ${race.raceName}` : (race?.name || '')

// Who the winner is, in words. A tie names both rather than picking one.
export function winnerNames(winner) {
  if (!winner?.entries?.length) return ''
  const names = winner.entries.map(e => e.name)
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} & ${names[1]}`
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`
}

// ── Prizes by place (Decision 7f, migration 069) ──────────────────────────
// `competitions.prize` (064) is ONE line and is the headline stake; today 2nd
// place is worth nothing. Per Keaton: a prize per finishing place, plus a line
// for LAST place — he already runs contests that way ("loser buys lunch").
//
// The reason it matters is the gap line: "$3,100 behind 2nd" only means
// something when 2nd is worth something.
const LAST_PLACE = (v) => /^(last|lastplace|last_place)$/i.test(String(v ?? '').trim())

// `[{ place, prize }]` → { places: ascending, last } — never trusted from the
// column, which is hand-editable jsonb and can arrive in any order.
//
// A PLACE WITH NO PRIZE IS NOT A PRIZE: an empty row is what a half-filled
// editor looks like, and rendering "2nd — " reads as a bug. Same rule
// `compTiers` applies to a rung with no threshold.
export function compPrizes(comp) {
  const raw = Array.isArray(comp?.prizes) ? comp.prizes : []
  const byPlace = new Map()
  let last = null
  for (const row of raw) {
    const prize = String(row?.prize ?? '').trim()
    if (!prize) continue
    if (LAST_PLACE(row?.place)) { if (!last) last = { place: 'last', prize }; continue }
    const n = Number(row?.place)
    if (!Number.isInteger(n) || n < 1) continue
    if (!byPlace.has(n)) byPlace.set(n, { place: n, prize })   // first wins
  }
  return { places: [...byPlace.values()].sort((a, b) => a.place - b.place), last }
}

export const hasPlacePrizes = (comp) => {
  const { places, last } = compPrizes(comp)
  return places.length > 0 || !!last
}

// What the row at `rank` is in line for, out of a field of `total`.
//
// LAST PLACE NEEDS SOMEBODY TO BE BEHIND: with one entrant, first and last are
// the same person, so the last-place line is not awarded — and where a field is
// small enough that the bottom of the prize list reaches the bottom of the
// board, the PLACE prize wins, because being paid for coming 2nd and for coming
// last in a field of two is a contradiction.
export function prizeForRank(rank, total, comp) {
  const { places, last } = compPrizes(comp)
  const r = Number(rank)
  if (!Number.isInteger(r) || r < 1) return null
  const own = places.find(p => p.place === r)
  if (own) return own
  if (last && total >= 2 && r === total) return { ...last, isLast: true }
  return null
}

// How a place reads: 1st, 2nd, 3rd, 11th, and 'Last'.
export function placeLabel(place) {
  if (LAST_PLACE(place)) return 'Last'
  const n = Number(place)
  if (!Number.isInteger(n) || n < 1) return ''
  const rem100 = n % 100, rem10 = n % 10
  const suffix = rem100 >= 11 && rem100 <= 13 ? 'th'
    : rem10 === 1 ? 'st' : rem10 === 2 ? 'nd' : rem10 === 3 ? 'rd' : 'th'
  return `${n}${suffix}`
}

// TIES THAT STRADDLE A PRIZE BOUNDARY, named rather than silently resolved.
// `competitionStandings` numbers rows 1..n for DISPLAY and sorts equal scores
// in entrant order, so two people on the same score are ordered by whoever
// happens to sit first in `participant_ids`. Handing one of them the 1st prize
// and the other the 2nd on that basis is exactly the arbitrary-order fault
// `raceWinner` reports as a tie instead — but a prize table is a payout, and
// only a person can split it. So the board states it and an admin decides.
//
// Ties were rare when every contest was revenue; since the appointment and
// rate metrics (7e) they are routine (3 deals each, 100% each).
// A TIE AT ZERO IS NOT A PRIZE DISPUTE WHILE A CONTEST IS STILL RUNNING.
// In the first week of every contest everybody is on nothing, so the bottom of
// the board is one big tie straddling the last-place line — the same "week one
// of every contest" noise the gap line already had fixed ("$0.00 behind X"
// became "level with X"). Pass `todayISO` and a finished contest still reports
// it, because then it is a real unresolved payout.
export function prizeBoundaryTies(standings = [], comp, todayISO = null) {
  if (!hasPlacePrizes(comp)) return []
  const ended = todayISO ? competitionStatus(comp, todayISO) === 'ended' : false
  const total = standings.length
  const out = []
  let i = 0
  while (i < total) {
    let j = i
    while (j + 1 < total && standings[j + 1].score === standings[i].score) j++
    if (j > i && (standings[i].score !== 0 || ended)) {
      // A tie spanning rows i..j matters only when those rows are not all in
      // line for the same thing.
      const prizes = []
      for (let k = i; k <= j; k++) {
        const p = prizeForRank(standings[k].rank, total, comp)
        prizes.push(p ? `${placeLabel(p.place)}|${p.prize}` : '')
      }
      if (new Set(prizes).size > 1) {
        out.push({
          score: standings[i].score,
          names: standings.slice(i, j + 1).map(e => e.name),
          places: standings.slice(i, j + 1).map(e => e.rank),
        })
      }
    }
    i = j + 1
  }
  return out
}

// ── Brackets (Decision 7b, migration 069) ─────────────────────────────────
// Knockout rounds, from the Enzy / RepCard reading and picked by Keaton: seed
// eight, three rounds, a final. The ONLY genuinely new engine work left in
// Competitions — `competitions.rounds` (038) already gives a round its dates,
// so what is new is PAIRING and ELIMINATION.
//
// **A BRACKET ROUND IS A PAIRING; A 038 ROUND IS A DATE RANGE — and a bracket
// composes the two rather than duplicating either.** The Nth knockout round is
// scored over the Nth date round, through `roundStandings`, which is the same
// scorer everything else on this page uses. Giving a bracket its own start/end
// would be a second definition of a round's window, and the two would drift.
// A bracket with fewer date rounds than it needs does not guess: the later
// rounds read as `upcoming` and nobody advances.

export const BRACKET_SIZES = [2, 4, 8, 16]

// THE CLASSIC SEEDING ORDER, so #1 and #2 cannot meet before the final — which
// is the whole point of seeding and the thing a naive 1v2, 3v4 pairing gets
// wrong. Built by the standard recursion: a bracket of 2n is the bracket of n
// with each position followed by its mirror (2n + 1 − p).
export function seedPositions(size) {
  const n = Math.max(2, Math.pow(2, Math.ceil(Math.log2(Math.max(2, size || 2)))))
  let out = [1, 2]
  while (out.length < n) {
    const span = out.length * 2
    const next = []
    for (const p of out) { next.push(p, span + 1 - p) }
    out = next
  }
  return out
}

export const bracketSize = (count) =>
  Math.max(2, Math.pow(2, Math.ceil(Math.log2(Math.max(2, count || 2)))))

export const bracketRoundCount = (size) => Math.round(Math.log2(bracketSize(size)))

// A round's name follows how FAR FROM THE FINAL it is, never "Round 3" —
// "Semis" and "Final" are what people actually say, and a bracket of 4 has no
// round that deserves to be called anything else.
export function bracketRoundName(index, total) {
  const fromEnd = total - index
  if (fromEnd === 1) return 'Final'
  if (fromEnd === 2) return 'Semis'
  if (fromEnd === 3) return 'Quarters'
  return `Round ${index + 1}`
}

const matchKey = (r, m) => `r${r}m${m}`

// The one rule for who advances out of one match.
//
// **A TIE ADVANCES THE HIGHER SEED, and that is a STATED TIEBREAK rather than
// row order.** Everywhere else on this page a tie is named and left for a
// person (`raceWinner`, `prizeBoundaryTies`), because nothing forces a
// resolution. A bracket is the exception that proves that rule: the next round
// cannot be drawn until somebody advances. The seed is a deliberate,
// admin-ordered fact — unlike `participant_ids` order inside a standings list,
// which is incidental — so it is a real tiebreak, the same shape as a league's
// regular-season record. It is still FLAGGED (`tie: true`) so the card can say
// so, and `bracket.winners` lets an admin overrule it.
function decideMatch(a, b, override) {
  if (override && (a?.id === override || b?.id === override)) {
    return { winnerId: override, overridden: true, tie: false }
  }
  if (a && !b) return { winnerId: a.id, bye: true, tie: false }
  if (b && !a) return { winnerId: b.id, bye: true, tie: false }
  if (!a && !b) return { winnerId: null, tie: false }
  if (a.score === b.score) {
    // the better seed is the SMALLER number
    return { winnerId: a.seed <= b.seed ? a.id : b.id, tie: true }
  }
  return { winnerId: a.score > b.score ? a.id : b.id, tie: false }
}

export function buildBracket(comp, deals = [], users = [], opts = {}, todayISO = '') {
  if (!isBracket(comp)) return null
  const br = comp.bracket || {}
  const picked = Array.isArray(br.seeds) && br.seeds.length
    ? br.seeds.map(String)
    : (comp.participant_ids || []).map(String)
  const seeds = [...new Set(picked)].filter(Boolean)
  if (seeds.length < 2) return { rounds: [], eliminated: [], champion: null, seeds, size: 0 }

  const size = bracketSize(seeds.length)
  const total = bracketRoundCount(size)
  const dateRounds = compRounds(comp)
  const nameOf = (id) => users.find(u => String(u.id) === String(id))?.name || 'Unknown'
  const overrides = (br.winners && typeof br.winners === 'object') ? br.winners : {}

  // Seed 1..size by the classic order; anything past the entrant count is a BYE.
  const bySeed = seedPositions(size).map(p => {
    const id = seeds[p - 1] || null
    return id ? { id, seed: p, name: nameOf(id) } : null
  })

  const rounds = []
  const eliminated = []
  let field = bySeed
  let champion = null

  for (let r = 0; r < total; r++) {
    const round = dateRounds[r] || null
    // SCORED OVER THE Nth DATE ROUND, through the shared scorer — never a
    // second definition of what a deal is worth.
    const standings = round ? roundStandings(comp, round, deals, users, opts) : []
    const scoreOf = (id) => standings.find(e => String(e.id) === String(id))?.score ?? 0
    const status = !round ? 'upcoming' : roundStatus(round, todayISO)
    const settled = !!round && status === 'ended'

    const matches = []
    const next = []
    for (let m = 0; m < field.length; m += 2) {
      const raw = [field[m] || null, field[m + 1] || null]
      const side = raw.map(s => s ? { ...s, score: scoreOf(s.id) } : null)
      const key = matchKey(r, m / 2)
      const ov = overrides[key]
      const bye = !!(side[0] && !side[1]) || !!(side[1] && !side[0])
      // A match decides when its round has ENDED, on a bye, or by override. A
      // live round shows both scores and advances nobody — a half-run week is
      // not a result.
      const d = (settled || bye || ov) ? decideMatch(side[0], side[1], ov)
                                       : { winnerId: null, tie: false }
      const winner = [side[0], side[1]].find(s => s && s.id === d.winnerId) || null
      const loser = d.winnerId ? [side[0], side[1]].find(s => s && s.id !== d.winnerId) || null : null
      matches.push({
        key, a: side[0], b: side[1], winnerId: d.winnerId || null,
        winnerName: winner?.name || null,
        decided: !!d.winnerId, bye: !!d.bye, tie: !!d.tie, overridden: !!d.overridden,
      })
      if (loser) eliminated.push({ id: loser.id, name: loser.name, seed: loser.seed, round: bracketRoundName(r, total) })
      next.push(winner)
    }

    rounds.push({
      index: r, name: bracketRoundName(r, total), round, status,
      start: round?.start || null, end: round?.end || null, matches,
      complete: matches.every(x => x.decided),
    })
    field = next
    if (r === total - 1) champion = field[0]?.id ? field[0] : null
  }

  return { rounds, eliminated, champion, seeds, size }
}

// Which round a card should OPEN on: the first unfinished one, else the last.
// A tree does not fit a phone (per the spec), so the card shows one round at a
// time and this is where it starts.
export function bracketFocus(bracket) {
  if (!bracket?.rounds?.length) return 0
  const i = bracket.rounds.findIndex(r => !r.complete)
  return i === -1 ? bracket.rounds.length - 1 : i
}
