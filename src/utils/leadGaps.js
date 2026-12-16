// ============================================================
// "Missing info" on an appointment — the ONE rule, shared by the Leads page
// filter and its per-row note (per Keaton: one filter, not one per field).
//
// Deliberately NOT "any empty field". A future appointment with no closer
// yet is completely normal, so flagging it would bury the real gaps. What
// actually breaks a number downstream:
//   • no setter        → credited to nobody's row; the company and office
//                        Set totals still include it (see perfSummary)
//   • ran, no closer   → nobody knows who sat it
//   • past, still 'scheduled' → the CRM never sent an outcome, so it counts
//                        as neither ran nor cancelled anywhere on the site
//
// `nowISO` is passed in (never read from the clock here) so the rule stays
// pure and testable. Both sides are ISO-8601 UTC, so comparing as strings
// is exact — this is a timestamptz, never sliced to a calendar day.
// ============================================================
import { RAN_STATUSES } from './estimates.js'

// Its time has passed and the CRM never sent an outcome, so it counts as
// neither ran nor cancelled anywhere. Exported because perfSummary tallies the
// same thing for the Dashboard's Appointments card — ONE rule, not two.
export const ranPast = (l, nowISO) =>
  l.status === 'scheduled' && !!l.appointment_at && String(l.appointment_at) < nowISO

// ── People the feed names who are not field reps ────────────────────────────
// `app_settings.feed_non_reps` (Admin → Settings): inside sales, or someone
// who has left. Their names arrive from the CRM and will never match a
// profile, so without this every one of their appointments reads as a
// missing setter forever and the "Needs attention" worklist never empties.
//
// Marking a name here changes NOTHING about the appointment itself — it still
// counts as a Leads ran for whoever sat it, which is the point: inside sales
// books, a field rep runs it, and the field rep keeps that credit (per
// Keaton). The name simply stops being treated as a fixable gap. That is why
// this is a separate decision from `leads.ignored` (drops the row from every
// count) and from `perf_excluded_ids` (hides a real PROFILE from Performance).
//
// Matched on the whole trimmed name, case-insensitive — never a substring,
// which would make "Jack" swallow "Jackson".
export const nonRepSet = (names = []) =>
  new Set((names || []).map(n => String(n || '').trim().toLowerCase()).filter(Boolean))

export const isNonRep = (name, nonReps) =>
  !!nonReps && nonReps.size > 0 && nonReps.has(String(name || '').trim().toLowerCase())

export function hasGap(l, nowISO, nonReps) {
  if (!l.setter_id && !isNonRep(l.setter_name, nonReps)) return true
  if (RAN_STATUSES.has(l.status) && !l.closer_id && !isNonRep(l.closer_name, nonReps)) return true
  return ranPast(l, nowISO)
}

// ── Duplicates ──────────────────────────────────────────────────────────
// RepCard creates a NEW appointment record when one is reassigned to another
// closer, so the same doorstep arrives twice with two different ids. Both are
// genuine records to the feed; only a human can say which is the duplicate.
// Grouping key: same customer at the same minute. Address is deliberately NOT
// part of it — a reassignment can arrive with a differently formatted address
// and we would miss the pair.
const dupeKey = (l) => {
  const name = String(l.customer_name || '').trim().toLowerCase()
  if (!name || !l.appointment_at) return null       // never group the unnamed
  return `${l.source || 'repcard'}|${name}|${l.appointment_at}`
}

// ids of every appointment that shares its customer+time with another one.
// Ignored rows don't count toward a group: once one of a pair is ignored the
// other is no longer a duplicate of anything.
export function duplicateIds(leads = []) {
  const groups = new Map()
  for (const l of leads) {
    if (l.ignored) continue
    const k = dupeKey(l)
    if (!k) continue
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(l.id)
  }
  const out = new Set()
  for (const ids of groups.values()) if (ids.length > 1) ids.forEach(id => out.add(id))
  return out
}

// ── Likely duplicates: same customer, same minute, created seconds apart ─
// The exact-timestamp groups above catch a reassignment (two records, one
// appointment time, created many minutes apart). RepCard also writes a
// second record a few seconds later for the same doorstep, and the two
// timestamps can differ by those seconds, so the exact key misses the pair.
// These are FLAGGED, never deleted: only a person can say which row is the
// leftover. `withinMs` is how close the two created times have to be.
const createdMs = (l) => {
  const raw = l?.raw && typeof l.raw === 'object' ? l.raw : {}
  for (const c of [l?.created_at, l?.set_at, raw.createdAt, raw.created_at]) {
    const t = Date.parse(c)
    if (!Number.isNaN(t)) return t
  }
  return null
}

const minuteKey = (l) => {
  const name = String(l.customer_name || '').trim().toLowerCase()
  if (!name || !l.appointment_at) return null
  const t = Date.parse(l.appointment_at)
  if (Number.isNaN(t)) return `${l.source || 'repcard'}|${name}|${l.appointment_at}`
  return `${l.source || 'repcard'}|${name}|${Math.floor(t / 60000)}`
}

export function likelyDuplicateGroups(leads = [], { withinMs = 120000 } = {}) {
  const groups = new Map()
  for (const l of leads) {
    if (l.ignored) continue
    const k = minuteKey(l)
    if (!k) continue
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(l)
  }
  const out = []
  for (const rows of groups.values()) {
    if (rows.length < 2) continue
    const times = rows.map(createdMs).filter(t => t != null).sort((a, b) => a - b)
    if (times.length < 2) continue
    let close = false
    for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] <= withinMs) close = true
    if (!close) continue
    out.push({
      customer: rows[0].customer_name,
      appointment_at: rows[0].appointment_at,
      ids: rows.map(r => r.id),
      createdApartSec: Math.round((times[times.length - 1] - times[0]) / 1000),
    })
  }
  return out
}

export function likelyDuplicateIds(leads = [], opts) {
  const out = new Set()
  for (const g of likelyDuplicateGroups(leads, opts)) g.ids.forEach(id => out.add(id))
  return out
}

// Report-only appointment issues for the data-issues feed and the admin
// line on the Dashboard. Nothing here writes. Known non-reps are not
// "unmatched" — they are on the Feed: Not Field Reps list on purpose.
export function appointmentIssues(leads = [], { nonRepNames = [] } = {}) {
  const nonReps = nonRepSet(nonRepNames)
  const unmatched = new Map()
  for (const l of leads) {
    if (l.ignored || l.setter_id) continue
    const name = String(l.setter_name || '').trim()
    if (!name || isNonRep(name, nonReps)) continue
    const key = name.toLowerCase()
    const cur = unmatched.get(key) || { name, appointments: 0 }
    cur.appointments += 1
    unmatched.set(key, cur)
  }
  const likely_duplicates = likelyDuplicateGroups(leads)
  return {
    unmatched_setters: [...unmatched.values()].sort((a, b) => b.appointments - a.appointments || a.name.localeCompare(b.name)),
    likely_duplicates,
    report_only: true,
  }
}

// One filter, one question: does this row need a human? (per Keaton)
export const needsAttention = (l, nowISO, dupes, nonReps) =>
  !l.ignored && (hasGap(l, nowISO, nonReps) || (dupes ? dupes.has(l.id) : false))

// What exactly is missing, so the row can say it in plain words.
export function gapReasons(l, nowISO, nonReps) {
  const out = []
  if (!l.setter_id && !isNonRep(l.setter_name, nonReps)) {
    const named = String(l.setter_name || '').trim()
    out.push(named ? `setter "${named}" not on the roster` : 'no setter')
  }
  if (RAN_STATUSES.has(l.status) && !l.closer_id && !isNonRep(l.closer_name, nonReps)) {
    out.push('ran, but no closer recorded')
  }
  if (ranPast(l, nowISO)) out.push('its time passed with no outcome logged')
  return out
}
