// Competitions revamp (Dec 2026) — the four engine pieces behind the rebuilt
// page: a countdown, movement since last week, pace, and the one shared rule
// for "is this standings row mine".
//
// What each guards, because all four are easy to write the wrong way round:
//   • compCountdown  — days left is INCLUSIVE of today, and a contest ending
//                      today is on its LAST DAY, not over.
//   • standingsMovement — ranks are TIE-AWARE. Strict 1..n ranking invents
//                      places nobody held among entrants still on zero and
//                      reports movement that never happened.
//   • compPace       — projects from the part already run; null when there is
//                      nothing left to project.
//   • myEntryMatcher — matches a person, a team, a team average AND a squad
//                      side. My Card's own copy never matched a side.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dayDiff, shiftDay, compCountdown, standingsMovement, compPace, myEntryMatcher,
  competitionStandings, lockerProgress, compTiers,
} from '../src/utils/competition.js'

const TODAY = '2027-02-15'

// ── calendar arithmetic ───────────────────────────────────────────────────
test('dayDiff and shiftDay walk real calendar days, never UTC', () => {
  assert.equal(dayDiff('2027-01-01', '2027-03-31'), 89, 'Jan 1 → Mar 31, 2027 is not a leap year')
  assert.equal(dayDiff('2027-02-15', '2027-02-15'), 0)
  assert.equal(dayDiff('2027-03-01', '2027-02-28'), -1, 'backwards is negative')
  assert.equal(shiftDay('2027-03-01', -1), '2027-02-28')
  assert.equal(shiftDay('2027-01-01', -1), '2026-12-31', 'across a year boundary')
  assert.equal(shiftDay('2027-02-15', -7), '2027-02-08')
  assert.equal(dayDiff('2027-02-31', '2027-03-01'), null, 'Feb 31 is not a date, and must not roll into March')
  assert.equal(shiftDay('nonsense', 3), null)
  assert.equal(dayDiff(null, '2027-01-01'), null)
})

// ── countdown ─────────────────────────────────────────────────────────────
test('compCountdown counts days left, inclusive of today', () => {
  const c = (s, e, extra) => ({ start_date: s, end_date: e, ...extra })
  assert.deepEqual(compCountdown(c('2027-01-01', '2027-02-26'), TODAY), { kind: 'left', days: 11 })
  assert.deepEqual(compCountdown(c('2027-01-01', '2027-02-16'), TODAY), { kind: 'left', days: 1 })
})
test('a contest ending TODAY is on its last day, not over', () => {
  // `competitionStatus` only ends it PAST end_date, so a countdown that
  // returned null here would blank the clock on the most urgent day of all.
  const r = compCountdown({ start_date: '2027-01-01', end_date: TODAY }, TODAY)
  assert.deepEqual(r, { kind: 'left', days: 0 })
})
test('compCountdown counts DOWN to a contest that has not started', () => {
  assert.deepEqual(
    compCountdown({ start_date: '2027-03-01', end_date: '2027-03-31' }, TODAY),
    { kind: 'until', days: 14 })
})
test('nothing to count down to reads null, never 0', () => {
  // 0 is a real answer ("last day"), so every no-answer case must be null.
  assert.equal(compCountdown({ start_date: '2027-01-01', end_date: '2027-02-01' }, TODAY), null, 'already over')
  assert.equal(compCountdown({ start_date: '2027-01-01' }, TODAY), null, 'open-ended')
  assert.equal(compCountdown({ start_date: '2027-01-01', end_date: '2027-12-31', active: false }, TODAY), null, 'switched off')
  assert.equal(compCountdown(null, TODAY), null)
  assert.equal(compCountdown({ end_date: '2027-03-01' }, null), null)
})

// ── movement ──────────────────────────────────────────────────────────────
const users = [
  { id: 'A', name: 'Ada',  role: 'rep', active: true },
  { id: 'B', name: 'Ben',  role: 'rep', active: true },
  { id: 'C', name: 'Cass', role: 'rep', active: true },
  { id: 'D', name: 'Dev',  role: 'rep', active: true },
]
const deal = (id, who, day, baseline) => ({
  id, setter_id: who, closer_id: who, sale_date: day, status: 'Paid',
  baseline_revenue: baseline, job_price: baseline * 1.2,
})
const COMP = {
  type: 'individual', metric: 'revenue', goal_mode: 'race', credit_mode: 'both',
  participant_ids: ['A', 'B', 'C', 'D'], start_date: '2027-01-01', end_date: '2027-03-31',
}
// As of a week ago (Feb 8): Ben 60k, Ada 30k, Cass and Dev both nothing.
// Today: Ada 80k, Ben 60k, Cass 10k, Dev still nothing.
const DEALS = [
  deal('d1', 'A', '2027-01-05', 30000),
  deal('d2', 'B', '2027-01-10', 60000),
  deal('d3', 'A', '2027-02-10', 50000),   // after the cut-off
  deal('d4', 'C', '2027-02-12', 10000),   // after the cut-off
]

test('movement diffs today against the same engine a week ago', () => {
  const m = standingsMovement(COMP, DEALS, users, {}, TODAY)
  assert.deepEqual(m.get('A'), { delta: 1, prevRank: 2, rank: 1 }, 'Ada passed Ben')
  assert.deepEqual(m.get('B'), { delta: -1, prevRank: 1, rank: 2 }, 'and Ben dropped a place')
})

test('ENTRANTS ON ZERO SHARE A PLACE — a strict rank invents movement', () => {
  // A week ago Cass and Dev were both on nothing, so they shared 3rd. Cass
  // has since sold and Dev has not, so Dev genuinely fell one place. Ranked
  // strictly, the pair would have been handed 3rd and 4th by participant
  // order — an order nobody competed for — and Dev would read as flat.
  const m = standingsMovement(COMP, DEALS, users, {}, TODAY)
  assert.equal(m.get('C').prevRank, 3)
  assert.equal(m.get('D').prevRank, 3, 'tied, not 4th')
  assert.equal(m.get('C').delta, 0, 'Cass held 3rd')
  assert.equal(m.get('D').delta, -1, 'Dev was overtaken')
})

test('no movement until there is a week to compare against', () => {
  const young = { ...COMP, start_date: '2027-02-12' }   // started 3 days ago
  assert.equal(standingsMovement(young, DEALS, users, {}, TODAY).size, 0)
})
test('no movement while the race has not moved', () => {
  // The window is old enough, but every deal landed in the last week, so a
  // week ago the board was all zeros — and ranking all-zeros would report
  // everybody as having fallen.
  const late = [deal('d9', 'A', '2027-02-10', 50000), deal('d8', 'B', '2027-02-11', 20000)]
  assert.equal(standingsMovement(COMP, late, users, {}, TODAY).size, 0)
})
test('a contest already finished a week ago has no movement', () => {
  const over = { ...COMP, end_date: '2027-02-01' }
  assert.equal(standingsMovement(over, DEALS, users, {}, TODAY).size, 0)
})
test('an entrant on a manual score gets no arrow', () => {
  // A manual override states where they are NOW; there is no last-week
  // equivalent of it, so any delta would be an artefact of the override.
  const m = standingsMovement({ ...COMP, manual_scores: { B: 999999 } }, DEALS, users, {}, TODAY)
  assert.equal(m.has('B'), false)
  assert.equal(m.has('A'), true, 'everyone else still moves')
})
test('movement follows the window it is given, so a round works too', () => {
  const round = { ...COMP, start_date: '2027-02-01', end_date: '2027-02-28' }
  const m = standingsMovement(round, DEALS, users, {}, TODAY)
  // Inside the round, only d3/d4 exist and both land after Feb 8, so the
  // round's own "week ago" board is empty.
  assert.equal(m.size, 0)
})

// ── pace ──────────────────────────────────────────────────────────────────
const TIERS = [
  { id: 't1', at: 25000,  prize: 'Hoodie' },
  { id: 't2', at: 45000,  prize: 'Yeti' },
  { id: 't3', at: 105000, prize: 'AirPods' },
  { id: 't4', at: 310000, prize: 'Golf weekend' },
]
const LOCKER = { ...COMP, goal_mode: 'locker', tiers: TIERS }

test('pace projects the part already run across the whole window', () => {
  // Jan 1 – Mar 31 is 90 days; Feb 15 is day 46.
  const p = compPace(LOCKER, 23000, TODAY)
  assert.equal(p.elapsed, 46)
  assert.equal(p.totalDays, 90)
  assert.equal(p.projected, 45000, '23,000 in 46 of 90 days')
})
test('pace on a locker says how many rungs that clears', () => {
  const p = compPace(LOCKER, 23000, TODAY)
  assert.equal(p.tiers, 4)
  assert.equal(p.paceUnlocked, 2, 'projected 45,000 clears the 25k and 45k rungs')
  // The contrast is the point: today they have earned NOTHING.
  assert.equal(lockerProgress(23000, compTiers(LOCKER)).unlocked, 0)
})
test('pace on a target says whether they are ahead of it', () => {
  const t = (goal) => compPace({ ...COMP, goal_mode: 'target', goal_target: goal }, 23000, TODAY)
  assert.equal(t(40000).onPace, true)
  assert.equal(t(50000).onPace, false)
  assert.equal(compPace(COMP, 23000, TODAY).onPace, undefined, 'a race has nothing to be on pace for')
})
test('nothing left to project reads null', () => {
  assert.equal(compPace(LOCKER, 23000, '2027-03-31'), null, 'on the last day the score IS the result')
  assert.equal(compPace(LOCKER, 23000, '2026-12-31'), null, 'not started')
  assert.equal(compPace({ ...LOCKER, end_date: null }, 23000, TODAY), null, 'open-ended')
  assert.equal(compPace(LOCKER, 23000, null), null)
})

// ── whose row is mine ─────────────────────────────────────────────────────
test('myEntryMatcher matches a person, a team and a team average', () => {
  const indiv = myEntryMatcher({ type: 'individual' }, 'A')
  assert.equal(indiv({ id: 'A' }), true)
  assert.equal(indiv({ id: 'B' }), false)

  // The legacy 'team' type scores by raw manager_id, so it is matched that way.
  const team = myEntryMatcher({ type: 'team' }, 'A', 'HEAD', 'MGR')
  assert.equal(team({ id: 'MGR' }), true)
  assert.equal(team({ id: 'HEAD' }), false)

  const avg = myEntryMatcher({ type: 'team_avg' }, 'A', 'HEAD')
  assert.equal(avg({ id: 'HEAD' }), true)
  const left = myEntryMatcher({ type: 'team_avg', excluded_ids: ['A'] }, 'A', 'HEAD')
  assert.equal(left({ id: 'HEAD' }), false, 'left out of the contest is not in it')
})

test('myEntryMatcher matches a SQUAD side — by rep and by team', () => {
  // My Card's own copy of this rule had no squads branch, so a rep in a
  // grouped-teams contest was told they were not in it at all.
  const comp = { type: 'squads', sides: [
    { id: 's1', name: 'Red',  rep_ids: ['A'], team_ids: [] },
    { id: 's2', name: 'Blue', rep_ids: [], team_ids: ['HEAD'] },
    { id: 's3', name: 'Grey', rep_ids: ['Z'], team_ids: ['OTHER'] },
  ] }
  const byRep = myEntryMatcher(comp, 'A', 'NOWHERE')
  assert.equal(byRep({ id: 's1' }), true, 'named directly')
  assert.equal(byRep({ id: 's3' }), false)

  const byTeam = myEntryMatcher(comp, 'A', 'HEAD')
  assert.equal(byTeam({ id: 's2' }), true, 'their team is on that side')
  assert.equal(byTeam({ id: 's3' }), false)
})

test('myEntryMatcher is safe with no viewer and finds a real row in standings', () => {
  assert.equal(myEntryMatcher({ type: 'individual' }, null)({ id: 'A' }), false)
  assert.equal(myEntryMatcher(null, 'A')({ id: 'A' }), false)
  const rows = competitionStandings(COMP, DEALS, users, {})
  const mine = rows.find(myEntryMatcher(COMP, 'A'))
  assert.equal(mine.id, 'A')
  assert.equal(mine.rank, 1)
})
