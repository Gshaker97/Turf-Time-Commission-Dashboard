// Prize locker (goal_mode 'locker', migration 063).
//
// The two rules Keaton confirmed are the ones worth pinning, because both are
// easy to write the other way round by accident:
//   1. EVERY TIER PASSED STAYS EARNED — "they earn every prize they hit, not
//      just the one they end on". `unlocked` is a COUNT of rungs below the
//      score, never the index of the highest.
//   2. ONE METRIC PER LADDER — the thresholds are in the competition's own
//      metric, so the same ladder reads as dollars or as deals and never both.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compTiers, lockerProgress, isLocker, competitionStandings, COMP_GOAL_MODES,
} from '../src/utils/competition.js'

const TIERS = [
  { id: 't1', at: 25000,  prize: 'Hoodie' },
  { id: 't2', at: 45000,  prize: 'Yeti' },
  { id: 't3', at: 105000, prize: 'AirPods' },
  { id: 't4', at: 310000, prize: 'Golf weekend' },
]

test('locker is a GOAL MODE, offered beside race and target', () => {
  assert.ok(COMP_GOAL_MODES.some(g => g.key === 'locker'))
  assert.equal(isLocker({ goal_mode: 'locker' }), true)
  assert.equal(isLocker({ goal_mode: 'target' }), false)
  assert.equal(isLocker({}), false)
})

test('compTiers KEEPS the admin order and drops rungs that can never be reached', () => {
  // 063 sorted by `at` on read. 067 stopped, because a metric per prize means
  // "$250,000" and "40 deals" have no order between them — the array order is
  // now the order someone set by dragging, and the migration baked the old
  // ascending sort into existing ladders so none of them moved.
  const comp = { tiers: [
    { id: 'b', at: 45000, prize: 'Yeti' },
    { id: 'a', at: 25000, prize: 'Hoodie' },
    { id: 'x', at: null,  prize: 'No number' },   // unreachable
    { id: 'y', at: 0,     prize: 'Zero' },        // everyone would "earn" it
    { id: 'z', at: 'abc', prize: 'Junk' },
  ] }
  assert.deepEqual(compTiers(comp).map(t => t.id), ['b', 'a'], 'order is preserved, not sorted')
  assert.deepEqual(compTiers({}).map(t => t.id), [], 'no tiers column is an empty ladder, not a crash')
  assert.deepEqual(compTiers({ tiers: 'nope' }), [])
})

test('a prize with no metric of its own falls back to the competition metric', () => {
  // A tier written before 067, or one the migration has not reached yet, must
  // still resolve — otherwise a live locker goes blank on deploy.
  const deals = compTiers({ metric: 'deals', tiers: [{ id: 'a', at: 10 }] })
  assert.equal(deals[0].metric, 'deals')
  const rev = compTiers({ metric: 'revenue', tiers: [{ id: 'a', at: 10 }] })
  assert.equal(rev[0].metric, 'revenue')
  // No metric on the competition either: revenue, which is what 009 defaults to.
  assert.equal(compTiers({ tiers: [{ id: 'a', at: 10 }] })[0].metric, 'revenue')
  // A junk value is not trusted through.
  assert.equal(compTiers({ metric: 'deals', tiers: [{ id: 'a', at: 10, metric: 'bananas' }] })[0].metric, 'deals')
})

test('EVERY tier passed is unlocked, not just the highest', () => {
  // Sitting between rung 3 and rung 4 means three prizes are earned.
  const p = lockerProgress(287400, TIERS)
  assert.equal(p.unlocked, 3, 'hoodie + yeti + airpods, all kept')
  assert.equal(p.total, 4)
  assert.equal(p.next.prize, 'Golf weekend')
  assert.equal(p.toGo, 310000 - 287400)
  assert.equal(p.complete, false)
})

test('exactly ON a threshold earns it', () => {
  // >= not >: hitting the number is hitting it.
  assert.equal(lockerProgress(25000, TIERS).unlocked, 1)
  assert.equal(lockerProgress(24999.99, TIERS).unlocked, 0)
})

test('below the first rung, and above the last', () => {
  const low = lockerProgress(0, TIERS)
  assert.equal(low.unlocked, 0)
  assert.equal(low.next.prize, 'Hoodie')
  assert.equal(low.toGo, 25000)
  assert.equal(low.pct, 0)

  const done = lockerProgress(400000, TIERS)
  assert.equal(done.unlocked, 4)
  assert.equal(done.next, null, 'nothing left to chase')
  assert.equal(done.toGo, 0)
  assert.equal(done.pct, 1)
  assert.equal(done.complete, true)
})

test('progress measures the climb to the NEXT rung, not across the whole ladder', () => {
  // Halfway from 45k to 105k. Against the full ladder this would read 24%,
  // which barely moves near the top — where the prizes actually are.
  const p = lockerProgress(75000, TIERS)
  assert.equal(p.unlocked, 2)
  assert.equal(p.pct, 0.5)
})

test('an empty ladder has no progress and is never "complete"', () => {
  const p = lockerProgress(500000, [])
  assert.equal(p.unlocked, 0)
  assert.equal(p.total, 0)
  assert.equal(p.complete, false, 'a contest with no prizes set up has not been won')
})

// ── through the real standings, with the credit rule Keaton asked for ──────
const users = [
  { id: 'A', name: 'Setter',  role: 'rep', active: true },
  { id: 'B', name: 'Closer',  role: 'rep', active: true },
]
const deal = (id, setter, closer, baseline) => ({
  id, setter_id: setter, closer_id: closer, sale_date: '2027-02-10',
  status: 'Paid', baseline_revenue: baseline, job_price: baseline * 1.2,
})
const COMP = {
  type: 'individual', metric: 'revenue', goal_mode: 'locker',
  credit_mode: 'lead_bonus', credit_split_pct: 0.5,
  participant_ids: ['A', 'B'], tiers: TIERS,
  start_date: '2027-01-01', end_date: '2027-03-31',
}

test('standings carry each entrant’s ladder position', () => {
  // A set a $60k job that B closed. Under 'lead_bonus' the SETTER keeps it in
  // full and the CLOSER earns half on top — the rule Keaton described, which
  // already existed. A is at 60k (2 rungs), B at 30k (1 rung).
  const rows = competitionStandings(COMP, [deal('d1', 'A', 'B', 60000)], users)
  const byId = Object.fromEntries(rows.map(r => [r.id, r]))
  assert.equal(byId.A.score, 60000)
  assert.equal(byId.B.score, 30000)
  assert.equal(byId.A.locker.unlocked, 2, 'full credit clears hoodie + yeti')
  assert.equal(byId.B.locker.unlocked, 1, 'half credit clears the hoodie only')
  assert.equal(byId.A.locker.next.prize, 'AirPods')
})

test('the \u{1F389} Earned chip means the WHOLE ladder on a locker', () => {
  const rows = competitionStandings(COMP, [deal('d2', 'A', 'A', 400000)], users)
  const a = rows.find(r => r.id === 'A')
  assert.equal(a.locker.complete, true)
  assert.equal(a.earned, true, 'every prize taken')
  const b = rows.find(r => r.id === 'B')
  assert.equal(b.earned, false, 'nothing earned is not "earned"')
})

test('a race or target competition carries NO locker, so nothing else changes', () => {
  const race = competitionStandings({ ...COMP, goal_mode: 'race' }, [deal('d3', 'A', 'A', 60000)], users)
  assert.equal(race[0].locker, null)
  const target = competitionStandings(
    { ...COMP, goal_mode: 'target', goal_target: 50000 }, [deal('d4', 'A', 'A', 60000)], users)
  assert.equal(target[0].locker, null)
  assert.equal(target[0].earned, true, 'target mode still reads its own goal')
  assert.equal(target[0].progress, 1)
})

test('ONE METRIC PER LADDER: the same tiers read as deals when the metric does', () => {
  // Thresholds are in the competition's own metric. A 4-deal ladder would use
  // small numbers; reusing the dollar ladder here proves the engine does not
  // secretly convert — 2 deals clears nothing on a $25k first rung.
  const deals = [deal('d5', 'A', 'A', 9000), deal('d6', 'A', 'A', 9000)]
  const rows = competitionStandings({ ...COMP, metric: 'deals' }, deals, users)
  const a = rows.find(r => r.id === 'A')
  assert.equal(a.score, 2, 'two deals')
  assert.equal(a.locker.unlocked, 0, 'a $25k rung is not met by a count of 2')
})
