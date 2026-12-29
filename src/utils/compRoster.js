// ============================================================
// Who is entered in which competition — the ONE rule, shared by the two
// roster actions that have to agree about it (per Keaton, Dec 2026):
//
//   "if a rep is deactivated, they should be removed from any competition"
//   "if a new rep is added, ask me if i should add them to any active
//    competitions and let me select active competitions to add them to"
//
// **BOTH ONLY EVER TOUCH CONTESTS THAT HAVE NOT FINISHED.** Editing a
// finished competition's entrants rewrites its standings — and with them who
// won it — months after the fact. A deactivated rep's deals still count
// everywhere else on the site (never filter aggregates by `active`), so their
// past results stay exactly as they were. That is a deliberate narrowing of
// "any competition" and the reason this file exists rather than two inline
// filters that could drift apart.
//
// Entrants live in two places depending on the type:
//   • participant_ids — individual (reps), team / team_avg (team HEADS)
//   • sides[].rep_ids / sides[].team_ids — squads
// `company` type has NO stored list: it derives its entrants from the roster
// by role, so there is nothing here to add to or remove from.
import { competitionStatus } from './competition.js'

// Running or not started yet. `competitionStatus` already treats
// `active === false` as ended, so a switched-off contest is left alone too.
export const isLiveComp = (comp, todayISO) =>
  ['active', 'upcoming'].includes(competitionStatus(comp, todayISO))

export const liveComps = (comps = [], todayISO) =>
  comps.filter(c => isLiveComp(c, todayISO))

const sidesOf = (comp) => Array.isArray(comp?.sides) ? comp.sides : []
const idsOf = (v) => Array.isArray(v) ? v : []

// Is this person named anywhere in this competition's entrants?
export function compHasRep(comp, repId) {
  if (!comp || !repId) return false
  if (idsOf(comp.participant_ids).includes(repId)) return true
  return sidesOf(comp).some(s => idsOf(s.rep_ids).includes(repId) || idsOf(s.team_ids).includes(repId))
}

// The patch that takes them out, or null when there is nothing to change.
// Returning null rather than an empty patch is what lets a caller count how
// many contests it actually touched.
export function removeRepPatch(comp, repId) {
  if (!compHasRep(comp, repId)) return null
  const patch = {}
  const ids = idsOf(comp.participant_ids)
  if (ids.includes(repId)) patch.participant_ids = ids.filter(id => id !== repId)
  const sides = sidesOf(comp)
  if (sides.some(s => idsOf(s.rep_ids).includes(repId) || idsOf(s.team_ids).includes(repId))) {
    patch.sides = sides.map(s => ({
      ...s,
      rep_ids: idsOf(s.rep_ids).filter(id => id !== repId),
      team_ids: idsOf(s.team_ids).filter(id => id !== repId),
    }))
  }
  return Object.keys(patch).length ? patch : null
}

// The patch that enters them, or null when they are already in — or when the
// contest has no list to join. A SQUAD has named sides and no obvious one to
// drop someone into, so it is offered only when there is a single side; with
// several, the admin picks the side in the contest editor, which is where
// that choice belongs.
export function addRepPatch(comp, repId) {
  if (!comp || !repId || compHasRep(comp, repId)) return null
  // Derived from the roster ('company'), or no roster at all ('org' — one
  // entrant and it is the company), so there is no list to join or leave.
  if (comp.type === 'company' || comp.type === 'org') return null
  if (comp.type === 'squads') {
    const sides = sidesOf(comp)
    if (sides.length !== 1) return null
    return { sides: [{ ...sides[0], rep_ids: [...idsOf(sides[0].rep_ids), repId] }] }
  }
  // team / team_avg list HEADS, so a plain new rep is not an entrant there.
  if (comp.type === 'team' || comp.type === 'team_avg') return null
  return { participant_ids: [...idsOf(comp.participant_ids), repId] }
}

// Live contests this person could be entered in — what the "add them?" prompt
// offers. A contest they are already in is not offered again.
export const joinableComps = (comps = [], repId, todayISO) =>
  liveComps(comps, todayISO).filter(c => addRepPatch(c, repId) !== null)

// Live contests this person is currently entered in — what deactivation pulls
// them out of.
export const liveCompsWithRep = (comps = [], repId, todayISO) =>
  liveComps(comps, todayISO).filter(c => compHasRep(c, repId))
