// Call-outs (Decision 7a, migration 069) — rep-created challenges.
//
// Per Keaton: "I'd also like reps to be able to do 'call outs' of their own so
// rep x can set up their own mini comp and challenge rep y", then "you can do
// more than one person as well if wanted AND you can even set up team call
// outs, like a 3v3", then "It needs admin approval for now".
//
// The STATE MACHINE is in the database (069's respond_to_callout /
// approve_callout, proven by 26 SQL assertions). This pins the SHAPE, the flow
// the app offers, and the wording.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isCallout, calloutState, calloutIsRunning, calloutShape, calloutAnswers,
  awaitingMyAnswer, calloutsAwaitingMe, calloutsAwaitingApproval, calloutLine,
  buildCallout,
} from '../src/utils/callout.js'
import { competitionStandings, myEntryMatcher } from '../src/utils/competition.js'

const NAMES = { a: 'Ann', b: 'Ben', c: 'Cal', d: 'Dee', e: 'Eve' }
const nameOf = (id) => NAMES[id] || null
const co = (extra = {}) => ({ kind: 'callout', callout_state: 'pending_accept',
  callout_invites: ['b'], callout_accepts: {}, created_by: 'a', ...extra })

// ── Shape follows who is in it ───────────────────────────────────────────

test('THE REP NEVER PICKS A TYPE — the shape follows the headcount', () => {
  assert.deepEqual(calloutShape(1), { type: 'matchup', rule: 'all', label: 'Head to head' })
  assert.equal(calloutShape(2, 'ffa').type, 'individual')
  assert.equal(calloutShape(5, 'ffa').type, 'individual')
  assert.equal(calloutShape(2, 'teams').type, 'squads')
  // one person is a duel whatever mode is passed — there is no team of one
  assert.equal(calloutShape(1, 'teams').type, 'matchup')
  assert.equal(calloutShape(0), null)
  assert.equal(calloutShape(-3), null)
})

test('THE ACCEPTANCE RULE DIFFERS BY SHAPE, AND HAS TO', () => {
  // A free-for-all runs with whoever says yes: one decline means fewer
  // players, and it would be perverse for it to kill four people's yes.
  assert.equal(calloutShape(4, 'ffa').rule, 'any2')
  // A team call-out needs everyone: `squads` scores by SIDE TOTAL, so 3v2 is a
  // formality rather than a contest.
  assert.equal(calloutShape(4, 'teams').rule, 'all')
  assert.equal(calloutShape(1).rule, 'all')
})

// ── State ────────────────────────────────────────────────────────────────

test('a non-call-out has no call-out state', () => {
  assert.equal(calloutState({ kind: 'admin' }), null)
  assert.equal(isCallout({ kind: 'admin' }), false)
  assert.equal(calloutState(co()), 'pending_accept')   // control
})

test('a junk or missing state reads as active — every pre-069 row is one', () => {
  for (const s of [undefined, null, '', 'banana']) {
    assert.equal(calloutState(co({ callout_state: s })), 'active')
  }
  assert.equal(calloutState(co({ callout_state: 'declined' })), 'declined')   // control
})

test('A PENDING CALL-OUT MUST NEVER SIT AMONG THE LIVE CONTESTS', () => {
  // `competitionStatus` reads DATES only, so a pending call-out whose window
  // has started would otherwise render as live and score.
  assert.equal(calloutIsRunning(co({ callout_state: 'pending_accept' })), false)
  assert.equal(calloutIsRunning(co({ callout_state: 'pending_approval' })), false)
  assert.equal(calloutIsRunning(co({ callout_state: 'declined' })), false)
  // controls: a running call-out and every ordinary contest do run
  assert.equal(calloutIsRunning(co({ callout_state: 'active' })), true)
  assert.equal(calloutIsRunning({ kind: 'admin' }), true)
  assert.equal(calloutIsRunning({}), true)
})

// ── Who has answered ─────────────────────────────────────────────────────

test('answers split into accepted, declined and still waiting', () => {
  const c = co({ callout_invites: ['b', 'c', 'd'],
                 callout_accepts: { b: 'accepted', c: 'declined' } })
  const a = calloutAnswers(c)
  assert.deepEqual(a.accepted, ['b'])
  assert.deepEqual(a.declined, ['c'])
  assert.deepEqual(a.waiting, ['d'])
})

test('THE CHALLENGER IS NOT AN INVITEE — they are in by having started it', () => {
  const c = co({ created_by: 'a', callout_invites: ['b'] })
  assert.ok(!calloutAnswers(c).invites.includes('a'))
  assert.equal(awaitingMyAnswer(c, 'a'), false, 'the challenger was asked to accept')
  assert.equal(awaitingMyAnswer(c, 'b'), true)   // control
})

test('only someone still waiting is asked', () => {
  const c = co({ callout_invites: ['b', 'c'], callout_accepts: { b: 'accepted' } })
  assert.equal(awaitingMyAnswer(c, 'b'), false, 'already answered')
  assert.equal(awaitingMyAnswer(c, 'c'), true)
  assert.equal(awaitingMyAnswer(c, 'e'), false, 'not invited at all')
  // and nobody is asked once it is past the accept stage
  assert.equal(awaitingMyAnswer(co({ callout_state: 'active' }), 'b'), false)
})

test('the two queues pick out the right rows', () => {
  const comps = [
    co({ id: '1', callout_invites: ['b'] }),
    co({ id: '2', callout_state: 'pending_approval' }),
    co({ id: '3', callout_state: 'active' }),
    { id: '4', kind: 'admin', callout_state: 'pending_approval' },
  ]
  assert.deepEqual(calloutsAwaitingMe(comps, 'b').map(c => c.id), ['1'])
  assert.deepEqual(calloutsAwaitingApproval(comps).map(c => c.id), ['2'])
  // control: an ADMIN contest is never in the approval queue, whatever junk
  // sits in its call-out columns
  assert.ok(!calloutsAwaitingApproval(comps).some(c => c.id === '4'))
})

// ── Wording ──────────────────────────────────────────────────────────────

test('a running call-out needs no explanation', () => {
  assert.equal(calloutLine(co({ callout_state: 'active' }), nameOf, 'a'), null)
  assert.equal(calloutLine({ kind: 'admin' }, nameOf, 'a'), null)
})

test('the line names who is in and who is still to answer', () => {
  const c = co({ callout_invites: ['b', 'c'], callout_accepts: { b: 'accepted' } })
  assert.equal(calloutLine(c, nameOf, 'a'), 'Ben is in · waiting on Cal')
  assert.equal(calloutLine(co({ callout_invites: ['b', 'c'] }), nameOf, 'a'), 'Waiting on Ben, Cal')
})

test('a decline says who, and the challenger is told differently from the floor', () => {
  const c = co({ callout_state: 'declined', callout_accepts: { b: 'declined' } })
  assert.match(calloutLine(c, nameOf, 'a'), /Ben turned this one down/)
  const waiting = co({ callout_state: 'pending_approval' })
  assert.match(calloutLine(waiting, nameOf, 'a'), /Everyone is in/)       // the challenger
  assert.match(calloutLine(waiting, nameOf, 'z'), /Waiting on an admin/)  // anyone else
})

// ── Building one ─────────────────────────────────────────────────────────

test('a duel: four fields in, a scorable contest out', () => {
  const { row, shape } = buildCallout({ me: 'a', inviteIds: ['b'], prize: 'Loser buys lunch',
    startDate: '2027-02-01', endDate: '2027-02-28', nameOf })
  assert.equal(shape.type, 'matchup')
  assert.equal(row.name, 'Ann v Ben')          // THE NAME WRITES ITSELF
  assert.equal(row.prize, 'Loser buys lunch')
  assert.equal(row.kind, 'callout')
  assert.equal(row.callout_state, 'pending_accept')
  assert.deepEqual(row.callout_invites, ['b'])
  assert.deepEqual(row.participant_ids, ['a', 'b'])   // the challenger scores too
  assert.equal(row.goal_mode, 'race')
})

test('IT ACTUALLY SCORES — a built duel runs through the real engine', () => {
  // The spec's claim is that the engine already had this. Check it rather
  // than trust it: a `matchup` runs through the individual branch.
  const { row } = buildCallout({ me: 'a', inviteIds: ['b'],
    startDate: '2027-02-01', endDate: '2027-02-28', nameOf })
  const users = [{ id: 'a', name: 'Ann', role: 'rep' }, { id: 'b', name: 'Ben', role: 'rep' }]
  const deals = [
    { id: '1', setter_id: 'a', closer_id: 'a', sale_date: '2027-02-10', baseline_revenue: 9000, job_price: 9000, status: 'Paid' },
    { id: '2', setter_id: 'b', closer_id: 'b', sale_date: '2027-02-11', baseline_revenue: 4000, job_price: 4000, status: 'Paid' },
  ]
  const st = competitionStandings({ ...row, id: 'x' }, deals, users, {})
  assert.deepEqual(st.map(e => [e.name, e.score]), [['Ann', 9000], ['Ben', 4000]])
  // and each of them finds their own row through the ONE shared matcher
  assert.equal(st.filter(myEntryMatcher({ ...row, id: 'x' }, 'b'))[0].name, 'Ben')
})

test('a 3v3 builds two sides, and everybody invited has to be in', () => {
  const { row, shape } = buildCallout({ me: 'a', inviteIds: ['b', 'c', 'd'], mode: 'teams',
    myTeamIds: ['b'], startDate: '2027-02-01', endDate: '2027-02-28', nameOf })
  assert.equal(shape.type, 'squads')
  assert.equal(row.callout_rule, 'all')
  assert.deepEqual(row.sides.map(s => s.rep_ids), [['a', 'b'], ['c', 'd']])
  // SIDES NEED NOT BE EVEN — squads allows 2v4 and sometimes that is the joke
  const lop = buildCallout({ me: 'a', inviteIds: ['b', 'c', 'd', 'e'], mode: 'teams',
    myTeamIds: [], startDate: '2027-02-01', endDate: '2027-02-28', nameOf })
  assert.deepEqual(lop.row.sides.map(s => s.rep_ids.length), [1, 4])
})

test('a half-built call-out is an ERROR, never a broken contest', () => {
  const base = { me: 'a', inviteIds: ['b'], startDate: '2027-02-01', endDate: '2027-02-28', nameOf }
  assert.match(buildCallout({ ...base, me: null }).error, /No profile/)
  assert.match(buildCallout({ ...base, inviteIds: [] }).error, /at least one person/)
  assert.match(buildCallout({ ...base, startDate: '' }).error, /when it runs/)
  assert.match(buildCallout({ ...base, endDate: '2027-01-01' }).error, /before the start/)
  // calling yourself out is not a contest
  assert.match(buildCallout({ ...base, inviteIds: ['a'] }).error, /at least one person/)
  assert.ok(buildCallout(base).row)   // control
})

test('a team call-out with nobody on the other side is refused', () => {
  const r = buildCallout({ me: 'a', inviteIds: ['b', 'c'], mode: 'teams', myTeamIds: ['b', 'c'],
    startDate: '2027-02-01', endDate: '2027-02-28', nameOf })
  assert.match(r.error, /somebody on each side/)
})

test('duplicates and the challenger are stripped from the invite list', () => {
  const { row } = buildCallout({ me: 'a', inviteIds: ['b', 'b', 'a', 'c'],
    startDate: '2027-02-01', endDate: '2027-02-28', nameOf })
  assert.deepEqual(row.callout_invites, ['b', 'c'])
})

// ── The transition (mirrors 069's SQL for demo mode) ─────────────────────
import { nextCalloutState } from '../src/utils/callout.js'

test('a duel: one yes puts it in front of an admin, one no kills it', () => {
  const duel = co({ callout_rule: 'all', callout_invites: ['b'] })
  assert.equal(nextCalloutState(duel, 'b', true).state, 'pending_approval')
  assert.equal(nextCalloutState(duel, 'b', false).state, 'declined')
  // with the approval gate off it goes straight live
  assert.equal(nextCalloutState(duel, 'b', true, false).state, 'active')
})

test('A TEAM CALL-OUT NEEDS EVERYONE — one no kills it', () => {
  const team = co({ callout_rule: 'all', callout_invites: ['b', 'c'] })
  // the first yes is not enough
  assert.equal(nextCalloutState(team, 'b', true).state, 'pending_accept')
  const afterB = { ...team, callout_accepts: { b: 'accepted' } }
  assert.equal(nextCalloutState(afterB, 'c', true).state, 'pending_approval')
  // ...and one decline ends it even with the other side in
  assert.equal(nextCalloutState(afterB, 'c', false).state, 'declined')
})

test('A FREE-FOR-ALL RUNS WITH WHOEVER SAYS YES', () => {
  const ffa = co({ callout_rule: 'any2', callout_invites: ['b', 'c', 'd'] })
  // a decline is just one fewer player, not the end of it
  assert.equal(nextCalloutState(ffa, 'b', false).state, 'pending_accept')
  const two = { ...ffa, callout_accepts: { b: 'declined', c: 'accepted' } }
  assert.equal(nextCalloutState(two, 'd', false).state, 'pending_approval',
    'one yes plus the challenger is a contest')
  // ...but if EVERYONE says no there is nothing to run
  const allNo = { ...ffa, callout_accepts: { b: 'declined', c: 'declined' } }
  assert.equal(nextCalloutState(allNo, 'd', false).state, 'declined')
})

test('the transition refuses what the SQL refuses', () => {
  assert.match(nextCalloutState({ kind: 'admin' }, 'b', true).error, /Not a call-out/)
  assert.match(nextCalloutState(co({ callout_state: 'active' }), 'b', true).error,
    /no longer waiting/)
  assert.match(nextCalloutState(co(), 'z', true).error, /not called out/)
  // the challenger cannot answer their own
  assert.match(nextCalloutState(co({ created_by: 'a' }), 'a', true).error, /not called out/)
})

// ── Call-site rules ──────────────────────────────────────────────────────
// Pinned as RULE guards rather than value tests: the engine's own behaviour is
// already pinned above, and what these protect is that the page actually CALLS
// it. That is the class of bug found in My Card under 7h — a helper whose own
// comment said it was used on a page that never called it.
import { readFileSync } from 'node:fs'

test('THE PAGE FILTERS OUT CALL-OUTS THAT ARE NOT RUNNING', () => {
  const src = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  assert.match(src, /\.filter\(calloutIsRunning\)/,
    'a pending call-out would render as a live contest and score')
})

test('answering goes through the RPC, never a direct state write', () => {
  const src = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  assert.match(src, /respondToCallout\(/)
  assert.match(src, /approveCallout\(/)
  // RLS refuses a client-side `callout_state` write; writing one would look
  // like a bug in the page rather than the policy doing its job.
  assert.ok(!/updateCompetition\([^)]*callout_state/.test(src),
    'callout_state must only move through the SECURITY DEFINER functions')
})

test('the one permission widening is scoped to the call-out button', () => {
  const src = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  // A rep may start a CALL-OUT. Everything else on this page stays behind
  // `canManage`, which is `isAdmin`.
  assert.match(src, /setCalloutOpen\(true\)/)
  assert.match(src, /const canManage = isAdmin/)
  // the approval queue is admin-only
  assert.match(src, /isAdmin \? calloutsAwaitingApproval\(comps\) : \[\]/)
})
