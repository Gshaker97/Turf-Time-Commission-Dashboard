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
