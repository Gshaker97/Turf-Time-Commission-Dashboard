// ============================================================
// profiles.sales_role — what a rep's JOB is (migration 061, narrowed by 066).
//
// TWO VALUES, plus NULL for unset (per Keaton, Dec 15 2026: "we dont need the
// 'both.' just need setters and closers. Closers also set so theres no need
// for both to exist"). A closer is understood to set as well; that is why the
// third value is redundant rather than missing.
//
// Display and filtering ONLY — deal credit, overrides, payroll and
// permissions all still come from each deal's setter_id / closer_id.
//
// EXCEPT for ONE number, which is why this file exists: the Close ratio picks
// its DENOMINATOR from this column, and the Dashboard and Advanced stats used
// to decide that with two different expressions. They agreed on 'setter' and
// 'closer' and disagreed on 'both' — so the same person read two different
// Close ratios on two screens. Dropping 'both' removed the disagreement;
// `closeRatioSide` keeps it gone by giving both pages one rule to call.
// ============================================================

export const SALES_ROLES = ['setter', 'closer']

export const SALES_ROLE_LABEL = { setter: 'Setter', closer: 'Closer' }

// A sales_role as stored, or null. Anything unrecognised — including the
// retired 'both' on a browser holding stale data, or a row written before 066
// ran — reads as UNSET rather than throwing a person off a list entirely.
export const salesRole = (v) => (SALES_ROLES.includes(v) ? v : null)

export const isSetterRole = (v) => { const r = salesRole(v); return r === 'setter' || r === null }
export const isCloserRole = (v) => { const r = salesRole(v); return r === 'closer' || r === null }

// A CLOSER SETS AS WELL -- two questions about that, two predicates.
//
// 066 moved everyone off 'both' to 'closer'. Both of the gates below used to
// read `isSetterRole`, which is FALSE for a closer, so those people silently
// lost their "As a setter" panel and dropped off the Setters list. Per Keaton
// (Dec 15 2026): "i didnt want any stats to change for anyone." The column
// that told an ex-'both' person from a pure closer no longer exists, so what
// identifies them now is the work itself.
//
// NEITHER of these is `isSetterRole`, which answers a THIRD question: which
// people the Dashboard's "Setters" FILTER PILL selects. That one has to stay
// exclusive to the two roles, or the pill picks the whole roster and stops
// being a filter. Nor do they touch `closeRatioSide` -- restoring a panel must
// not drag a denominator back with it.

// THE INDIVIDUAL PAGE'S "As a setter" PANEL: show it when it would have
// something in it. Keyed on the figures the panel itself renders, so it can
// NEVER hide a number -- if all four are zero the panel is empty by
// definition. `set`/`doors` alone were not enough: the appointment feed is
// incomplete, so a rep can own deals with no appointment ever logged, and
// gating on appointments would have hidden their real revenue.
export const showsSetterPanel = (role, stats = {}) =>
  isSetterRole(role) ||
  (stats?.set ?? 0) > 0 || (stats?.doors ?? 0) > 0 ||
  (stats?.deals ?? 0) > 0 || (stats?.revenue ?? 0) > 0

// THE SETTERS LIST: who is actually doing setting WORK. Deliberately narrower
// than the panel -- owning a deal is not setting (a deal with no setter
// recorded credits its closer, by `saleOwnerId`), so counting deals here would
// list every closer and the tab would stop being a list of setters. A declared
// setter is listed whatever they have done; anyone else needs a booked
// appointment or a knocked door.
export const listsAsSetter = (role, stats = {}) =>
  (isSetterRole(role) && !!role) ||
  (stats?.set ?? 0) > 0 || (stats?.doors ?? 0) > 0

// WHICH DENOMINATOR ONE PERSON'S CLOSE RATIO READS — the one rule.
//   'setter' → deals they OWN ÷ the appointments THEY BOOKED that happened
//   'closer' → deals they CLOSED ÷ the appointments they SAT
// A GROUP (team, office, company) is always the setting unit and never calls
// this; that stays a `!isPerson` branch in each page.
// With no role set, their own activity decides: someone who booked nothing
// cannot be read as a setter, so they read as a closer.
export function closeRatioSide(role, stats = {}) {
  const r = salesRole(role)
  if (r === 'closer') return 'closer'
  if (r === 'setter') return 'setter'
  return (stats?.set ?? 0) > 0 ? 'setter' : 'closer'
}
