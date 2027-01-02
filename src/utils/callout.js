// ── Call-outs: rep-created challenges (Decision 7a, migration 069) ────────
//
// Per Keaton, and the most valuable thing in the rebuild for the adoption
// problem: "I'd also like reps to be able to do 'call outs' of their own so
// rep x can set up their own mini comp and challenge rep y".
//
// Every contest until now depended on an admin setting it up, so the floor was
// only as competitive as Keaton's calendar. A call-out is also the one
// notification that writes itself — someone challenged you, by name.
//
// THE SCORING ENGINE ALREADY HAD THIS. `matchup`, `individual` and `squads`
// all exist and score correctly (a matchup runs through the individual branch
// and `myEntryMatcher` matches it by id). What was missing was that reps could
// not create a contest, and there was no challenge-and-accept flow. Nothing
// here scores anything; it is the flow, the shape and the wording.
//
// The STATE MACHINE lives in the database (069's `respond_to_callout` and
// `approve_callout`, which re-check the caller themselves). This module is how
// the app reads that state and decides what to offer — never a second copy of
// the rules those functions enforce.

export const isCallout = (c) => c?.kind === 'callout'

// A non-call-out contest has no call-out state; a call-out with a junk or
// missing one reads as 'active', which is what every row created before 069
// effectively is.
const STATES = new Set(['pending_accept', 'pending_approval', 'active', 'declined'])
export function calloutState(c) {
  if (!isCallout(c)) return null
  const s = String(c.callout_state || '').trim()
  return STATES.has(s) ? s : 'active'
}

// A call-out that is not yet running must never sit among the live contests —
// `competitionStatus` only reads DATES, so a pending one whose window has
// started would otherwise render as live and score.
export const calloutIsRunning = (c) => !isCallout(c) || calloutState(c) === 'active'

// ── Shape follows who is in it ────────────────────────────────────────────
// THE REP NEVER PICKS A TYPE. One person added is a duel; two or more and the
// free-for-all / teams choice appears. Behind them: `matchup`, `individual`,
// `squads` — all three already score.
//
// THE ACCEPTANCE RULE DIFFERS BY SHAPE, AND HAS TO:
//  • a FREE-FOR-ALL runs with whoever says yes — a decline just means fewer
//    players, so it would be perverse for one no to kill five people's yes;
//  • a TEAM call-out needs EVERYONE, because `squads` scores by side total and
//    3v2 is a formality rather than a contest.
// Those two words ('any2' / 'all') are what 069's RPC branches on, so this is
// the one place the app decides them.
export const CALLOUT_MODES = [
  { key: 'ffa',   label: 'Free-for-all', hint: 'Everyone for themselves — highest score wins.' },
  { key: 'teams', label: 'Teams',        hint: 'Two sides. Side totals decide it, so everyone has to be in.' },
]

export function calloutShape(inviteCount, mode = 'ffa') {
  const n = Math.max(0, Math.floor(Number(inviteCount) || 0))
  if (n < 1) return null
  if (n === 1) return { type: 'matchup', rule: 'all', label: 'Head to head' }
  if (mode === 'teams') return { type: 'squads', rule: 'all', label: 'Teams' }
  return { type: 'individual', rule: 'any2', label: 'Free-for-all' }
}

// ── Who has answered ──────────────────────────────────────────────────────
// `callout_invites` is the people CALLED OUT — never the challenger, who is in
// by having started it. `callout_accepts` is id → 'accepted' | 'declined'.
export function calloutAnswers(c) {
  const invites = Array.isArray(c?.callout_invites) ? c.callout_invites.map(String) : []
  const raw = (c && typeof c.callout_accepts === 'object' && c.callout_accepts) || {}
  const answers = invites.map(id => ({ id, answer: raw[id] === 'accepted' ? 'accepted'
                                           : raw[id] === 'declined' ? 'declined' : 'waiting' }))
  return {
    invites,
    answers,
    accepted: answers.filter(a => a.answer === 'accepted').map(a => a.id),
    declined: answers.filter(a => a.answer === 'declined').map(a => a.id),
    waiting:  answers.filter(a => a.answer === 'waiting').map(a => a.id),
  }
}

// Is this call-out waiting on THIS person's answer?
export function awaitingMyAnswer(c, profileId) {
  if (!profileId || calloutState(c) !== 'pending_accept') return false
  return calloutAnswers(c).waiting.includes(String(profileId))
}

// Every call-out waiting on the viewer, newest first. "Anything needing an
// answer sits above the contests" — a call-out waiting on you is an action,
// not a standing.
export const calloutsAwaitingMe = (comps = [], profileId) =>
  comps.filter(c => awaitingMyAnswer(c, profileId))

// The admin queue. `pending_accept` is deliberately included: 069's
// `approve_callout` allows waving one through before everyone has answered,
// because refusing that would only send an admin to raw SQL — but the UI
// leads with the ones that are genuinely ready.
export const calloutsAwaitingApproval = (comps = []) =>
  comps.filter(c => isCallout(c) && calloutState(c) === 'pending_approval')

// ── What a viewer should read ─────────────────────────────────────────────
// DECLINING IS QUIET (per Keaton): "A public decline means nobody ever
// declines, which means people avoid being called out at all." The DATABASE
// enforces that — 069's read policy shows a non-active call-out only to an
// admin, the challenger or someone invited — so this never has to hide a row
// the viewer should not have received. What it does is word it.
export function calloutLine(c, nameOf, profileId) {
  if (!isCallout(c)) return null
  const st = calloutState(c)
  const { accepted, declined, waiting } = calloutAnswers(c)
  const mine = c.created_by && String(c.created_by) === String(profileId)
  const name = (id) => nameOf?.(id) || 'someone'
  const list = (ids) => ids.map(name).join(', ')
  if (st === 'active') return null
  if (st === 'declined') {
    return declined.length
      ? `${list(declined)} turned this one down.`
      : 'This call-out was not taken up.'
  }
  if (st === 'pending_approval') {
    return mine
      ? 'Everyone is in — waiting on an admin to approve it.'
      : 'Waiting on an admin to approve it.'
  }
  // pending_accept
  if (waiting.length && accepted.length) {
    return `${list(accepted)} ${accepted.length === 1 ? 'is' : 'are'} in · waiting on ${list(waiting)}`
  }
  if (waiting.length) return `Waiting on ${list(waiting)}`
  return 'Waiting on an answer'
}

// ── Building one ──────────────────────────────────────────────────────────
// FOUR FIELDS, ONE SCREEN, against the admin builder's 21: who, most what, how
// long, what's at stake. Everything else is derived.
//
// Returns the row to insert, or `{ error }` — never a half-built contest. The
// app does the write; this decides what it is.
export function buildCallout({ me, inviteIds = [], metric = 'revenue', startDate, endDate,
                               prize = '', mode = 'ffa', myTeamIds = [], nameOf } = {}) {
  const invites = [...new Set(inviteIds.map(String).filter(id => id && id !== String(me)))]
  if (!me) return { error: 'No profile for this login.' }
  if (!invites.length) return { error: 'Pick at least one person to call out.' }
  if (!startDate || !endDate) return { error: 'Set when it runs.' }
  if (endDate < startDate) return { error: 'The end date is before the start.' }
  const shape = calloutShape(invites.length, mode)
  if (!shape) return { error: 'Pick at least one person to call out.' }

  const nm = (id) => nameOf?.(id) || 'Someone'
  // THE NAME WRITES ITSELF — a call-out is the one contest nobody has to title,
  // and making a rep think of one is a field that stops them starting it.
  const title = shape.type === 'matchup'
    ? `${nm(me)} v ${nm(invites[0])}`
    : shape.type === 'squads'
      ? `${nm(me)}'s side v the rest`
      : `${nm(me)} v ${invites.length} others`

  // A TEAM call-out needs sides. The challenger's own side is whoever they
  // named as theirs (plus themselves); everyone else invited is the other side.
  // Sides need not be even — `squads` allows 2v4 and sometimes that is the joke.
  const mySide = [...new Set([String(me), ...myTeamIds.map(String)])].filter(id => id === String(me) || invites.includes(id))
  const theirSide = invites.filter(id => !mySide.includes(id))
  const sides = shape.type === 'squads'
    ? [{ id: 'side-a', name: `${nm(me)}'s side`, rep_ids: mySide, team_ids: [] },
       { id: 'side-b', name: 'The other side', rep_ids: theirSide, team_ids: [] }]
    : []
  if (shape.type === 'squads' && (!mySide.length || !theirSide.length)) {
    return { error: 'A team call-out needs somebody on each side.' }
  }

  return {
    row: {
      name: title,
      description: null,
      rules: null,
      prize: String(prize || '').trim() || null,
      type: shape.type,
      metric,
      goal_mode: 'race',
      goal_target: null,
      credit_mode: 'both',
      credit_split_pct: 0.5,
      start_date: startDate,
      end_date: endDate,
      // The challenger is IN by having started it; `callout_invites` is only
      // the people being called out, which is what 069's RPC counts answers
      // against.
      participant_ids: shape.type === 'squads' ? [] : [String(me), ...invites],
      manual_scores: {},
      sides,
      rounds: [],
      excluded_ids: [],
      exclusions: {},
      prizes: [],
      kind: 'callout',
      callout_state: 'pending_accept',
      callout_invites: invites,
      callout_accepts: {},
      callout_rule: shape.rule,
    },
    shape,
  }
}

// ── The transition, mirrored for demo mode ────────────────────────────────
// THE DATABASE IS AUTHORITATIVE. 069's `respond_to_callout` runs this logic in
// SQL, re-checks the caller itself, and is what a real answer goes through —
// it is proven by 26 assertions against a real Postgres. This is the same rule
// written out for DEMO MODE, which has no database at all.
//
// Same arrangement as `dealManagerId` / `schDealManager_`: two copies of one
// rule, in two runtimes that cannot share code, kept in step deliberately.
// CHANGE ONE AND CHANGE THE OTHER — and the branches below are in the same
// order as the SQL's CASE so they can be read side by side.
export function nextCalloutState(comp, profileId, accept, needsApproval = true) {
  if (!isCallout(comp)) return { error: 'Not a call-out' }
  if (calloutState(comp) !== 'pending_accept') {
    return { error: 'This call-out is no longer waiting on answers' }
  }
  const { invites } = calloutAnswers(comp)
  const me = String(profileId || '')
  if (!invites.includes(me)) return { error: 'You were not called out on this one' }

  const answers = { ...(comp.callout_accepts || {}), [me]: accept ? 'accepted' : 'declined' }
  const settled = invites.filter(id => answers[id] === 'accepted' || answers[id] === 'declined')
  const yes = invites.filter(id => answers[id] === 'accepted')
  const allIn = invites.every(id => answers[id] === 'accepted')
  const through = needsApproval ? 'pending_approval' : 'active'

  let state = 'pending_accept'
  if (comp.callout_rule === 'all' && !accept) state = 'declined'
  else if (comp.callout_rule === 'all' && allIn) state = through
  // A free-for-all waits for everyone to ANSWER, then runs if anyone said yes
  // — the challenger is the second player, which is why the floor is one yes
  // and not two. `callout_invites` lists the people called out, never them.
  else if (settled.length === invites.length) state = yes.length >= 1 ? through : 'declined'

  return { answers, state }
}
