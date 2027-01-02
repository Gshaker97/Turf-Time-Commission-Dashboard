// The winning moment (Decision 7h).
//
// Keaton's second complaint about the Competitions page:
//
//   "When someone wins nothing happens other than we can see it"
//
// Three surfaces read this engine — the announcement at the top of the page,
// the row on the winner's own card, and the Hall of Fame in Records — so all
// three have to be one definition of winning.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  compRaces, raceWinner, wonRaces, recentWins, winsBoard, winsFor,
  raceLabel, winnerNames, entrantMembers,
} from '../src/utils/competition.js'

const TODAY = '2027-02-10'
const USERS = [
  { id: 'u1', name: 'Ann',  role: 'rep', manager_id: 'm1' },
  { id: 'u2', name: 'Ben',  role: 'rep', manager_id: 'm1' },
  { id: 'u3', name: 'Cal',  role: 'rep', manager_id: 'm2' },
  { id: 'm1', name: 'Mara', role: 'manager' },
  { id: 'm2', name: 'Nell', role: 'manager' },
]
const deal = (id, owner, amount, day, extra = {}) => ({
  id, setter_id: owner, closer_id: owner, sale_date: day,
  baseline_revenue: amount, job_price: amount, status: 'Paid', ...extra,
})
const BASE = {
  id: 'c1', name: 'January Push', type: 'individual', goal_mode: 'race',
  metric: 'revenue', start_date: '2027-01-01', end_date: '2027-01-31',
  participant_ids: ['u1', 'u2', 'u3'], prize: 'Steak dinner',
}
// Ann 20k, Ben 9k — Ann wins on revenue.
const DEALS = [deal('a', 'u1', 20000, '2027-01-10'), deal('b', 'u2', 9000, '2027-01-12')]
const winnerOf = (comp, deals = DEALS, opts = {}) => {
  const races = compRaces(comp, TODAY)
  return races.length ? raceWinner(races[0], deals, USERS, opts) : null
}

// ── What a race is ───────────────────────────────────────────────────────

test('a finished contest with no rounds is ONE race', () => {
  const races = compRaces(BASE, TODAY)
  assert.equal(races.length, 1)
  assert.equal(races[0].round, null)
  assert.equal(races[0].prize, 'Steak dinner')
  // control: while it is still running there is no race to win
  assert.equal(compRaces({ ...BASE, end_date: '2027-03-31' }, TODAY).length, 0)
})

test('a contest with ROUNDS is won per round, and the overall board is NOT a second win', () => {
  const comp = { ...BASE, rounds: [
    { id: 'r1', name: 'Week 1', start: '2027-01-01', end: '2027-01-07', prize: 'Friday off' },
    { id: 'r2', name: 'Week 2', start: '2027-01-08', end: '2027-01-14', prize: 'Friday off' },
  ] }
  const races = compRaces(comp, TODAY)
  assert.equal(races.length, 2)                       // two rounds, not three
  assert.deepEqual(races.map(r => r.raceName), ['Week 1', 'Week 2'])
  // control: the same contest with no rounds yields the overall race instead
  assert.equal(compRaces(BASE, TODAY)[0].raceName, '')
})

test('a FINISHED round of a LIVE contest is already won — the weekly case', () => {
  const comp = { ...BASE, end_date: '2027-03-31', rounds: [
    { id: 'r1', name: 'Week 1', start: '2027-01-01', end: '2027-01-07' },
    { id: 'r2', name: 'Week 2', start: '2027-02-15', end: '2027-02-21' },
  ] }
  const races = compRaces(comp, TODAY)
  assert.equal(races.length, 1)                       // week 2 has not happened
  assert.equal(races[0].raceName, 'Week 1')
})

test('an ORG goal has no winner — one entrant cannot win', () => {
  const org = { ...BASE, type: 'org', goal_mode: 'target', goal_target: 100000 }
  assert.deepEqual(compRaces(org, TODAY), [])
  // control: the same finished window on an individual contest IS a race
  assert.equal(compRaces(BASE, TODAY).length, 1)
})

// ── Who won ──────────────────────────────────────────────────────────────

test('the winner is the top of the board, with the people credited', () => {
  const w = winnerOf(BASE)
  assert.equal(winnerNames(w), 'Ann')
  assert.equal(w.score, 20000)
  assert.equal(w.tied, false)
  assert.deepEqual(w.memberIds, ['u1'])
})

test('nobody scoring means nobody won', () => {
  assert.equal(winnerOf(BASE, []), null)
})

test('ON A TARGET, WINNING MEANS THE GOAL WAS MET', () => {
  const target = { ...BASE, goal_mode: 'target', goal_target: 50000 }
  assert.equal(winnerOf(target), null)                // best was 20k of 50k
  // control: clear the bar and the same person wins it
  assert.equal(winnerNames(winnerOf({ ...target, goal_target: 15000 })), 'Ann')
})

test('A TIE IS SHARED, NOT BROKEN', () => {
  const deals = [deal('a', 'u1', 9000, '2027-01-10'), deal('b', 'u2', 9000, '2027-01-12')]
  const w = winnerOf(BASE, deals)
  assert.equal(w.tied, true)
  assert.equal(winnerNames(w), 'Ann & Ben')
  assert.deepEqual(w.memberIds.sort(), ['u1', 'u2'])
  // control: one more dollar and the tie is gone
  assert.equal(winnerOf(BASE, [deal('a', 'u1', 9001, '2027-01-10'), deals[1]]).tied, false)
})

test("an admin's round winner override beats the scores", () => {
  const comp = { ...BASE, rounds: [
    { id: 'r1', name: 'Week 1', start: '2027-01-01', end: '2027-01-31', winner_id: 'u2' },
  ] }
  const w = raceWinner(compRaces(comp, TODAY)[0], DEALS, USERS, {})
  assert.equal(winnerNames(w), 'Ben')                 // Ann outscored him
  assert.equal(w.overridden, true)
  // control: without the override the board decides
  const open = { ...comp, rounds: [{ ...comp.rounds[0], winner_id: null }] }
  assert.equal(winnerNames(raceWinner(compRaces(open, TODAY)[0], DEALS, USERS, {})), 'Ann')
})

// ── A win by a GROUP is a win for its people ─────────────────────────────

test('a 3v3 call-out is won by THREE PEOPLE, not by a side id', () => {
  const squad = {
    ...BASE, type: 'squads', kind: 'callout',
    sides: [{ id: 's1', name: 'Red', rep_ids: ['u1', 'u2'] },
            { id: 's2', name: 'Blue', rep_ids: ['u3'] }],
  }
  const w = winnerOf(squad)
  assert.equal(winnerNames(w), 'Red')                 // the SIDE is announced
  assert.deepEqual(w.memberIds.sort(), ['u1', 'u2'])  // the PEOPLE are credited
  // control: a side id would accumulate nothing — it is generated per contest
  assert.ok(!w.memberIds.includes('s1'))
})

test('a TEAM win credits the head and the reps', () => {
  const team = { ...BASE, type: 'team', participant_ids: ['m1', 'm2'] }
  assert.deepEqual(entrantMembers({ id: 'm1' }, team, USERS, null).sort(), ['m1', 'u1', 'u2'])
})

// ── The board, the card, the announcement ────────────────────────────────

const WON = () => wonRaces(
  [BASE, { ...BASE, id: 'c2', name: 'Call-out', kind: 'callout', end_date: '2027-02-08' }],
  DEALS, USERS, {}, TODAY)

test('the wins board tallies PEOPLE and counts call-outs separately', () => {
  const board = winsBoard(WON(), USERS, {})
  const ann = board.find(r => r.id === 'u1')
  assert.equal(ann.wins, 2)
  assert.equal(ann.callouts, 1)          // one of the two was her own call-out
  assert.equal(ann.last.name, 'Call-out') // newest-first, so `last` is the latest
  // control: Ben won neither
  assert.equal(board.find(r => r.id === 'u2'), undefined)
})

test('a ghost is kept off the board for a non-admin', () => {
  const board = winsBoard(WON(), USERS, { hiddenIds: new Set(['u1']) })
  assert.equal(board.length, 0)
  // control: an admin passes no hiddenIds and sees her
  assert.equal(winsBoard(WON(), USERS, {}).length, 1)
})

test("one person's own tally is the My Card row", () => {
  assert.deepEqual(
    { ...winsFor(WON(), 'u1'), last: winsFor(WON(), 'u1').last.name },
    { wins: 2, callouts: 1, last: 'Call-out' })
  assert.equal(winsFor(WON(), 'u2').wins, 0)
  assert.equal(winsFor(WON(), null).wins, 0)
})

test('the announcement is only the last 7 days', () => {
  const recent = recentWins(WON(), TODAY, 7)
  assert.deepEqual(recent.map(r => r.name), ['Call-out'])  // Jan 31 is too old
  // control: widen the window and January comes back
  assert.equal(recentWins(WON(), TODAY, 30).length, 2)
})

test('`sinceISO` narrows the races BEFORE any standings are built', () => {
  // The announcement only needs a week of races; a year auto-split into weeks
  // is 52 standings builds, and each one walks every deal.
  // Six weekly rounds ending the 7th, 14th, 21st, 28th of January and the
  // 4th, 11th of February.
  const ends = ['2027-01-07', '2027-01-14', '2027-01-21', '2027-01-28', '2027-02-04', '2027-02-07']
  const comp = { ...BASE, end_date: '2027-03-31', rounds: ends.map((end, i) => ({
    id: `r${i}`, name: `Week ${i + 1}`, start: '2027-01-01', end,
  })) }
  assert.equal(compRaces(comp, TODAY).length, 6)
  // a week back from Feb 10 reaches only the last two
  assert.deepEqual(compRaces(comp, TODAY, '2027-02-03').map(r => r.raceName),
                   ['Week 5', 'Week 6'])
})

test('a round label carries its contest name; a whole contest does not', () => {
  assert.equal(raceLabel({ name: 'January Push', raceName: 'Week 2' }), 'January Push — Week 2')
  assert.equal(raceLabel({ name: 'January Push', raceName: '' }), 'January Push')
})

// ── My Card must not roll its own matcher (two pre-existing bugs) ─────────
// `myEntryMatcher`'s own comment says it is "what puts the contest on every
// rep's Your spot strip AND My Card" — and My Card never called it. Its inline
// copy matched neither a SQUAD side (so a rep in a grouped-teams contest was
// told they were not in it) nor an ORG goal (which every rep is in by
// definition, so the company goal appeared on nobody's card at all).
//
// Pinned as a RULE rather than a value: demo mode has no live org or squad
// contest to drive in a browser, and the engine's own behaviour is already
// pinned by test/orgGoal and test/compRevamp. What was missing was the CALL.
import { readFileSync } from 'node:fs'
const HOME = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8')

test('My Card resolves "is this row mine" through the ONE shared rule', () => {
  assert.match(HOME, /standings\.find\(myEntryMatcher\(/)
  // and does NOT hand-roll the type checks again
  assert.ok(!/e\.id === me\s*\n?\s*\|\|\s*\(c\.type === "team"/.test(HOME),
    'Home.jsx has its own matcher again')
})

test('My Card passes the appointment feed to the scorer', () => {
  // Without `leads` an appointment contest (7e) reads 0 for everyone here
  // while reading correctly on the Competitions page — the same
  // one-missed-call-site bug 7e hit on that page.
  assert.match(HOME, /competitionStandings\(c, allDeals, users, \{ hiddenIds, teamCtx, leads \}\)/)
})
