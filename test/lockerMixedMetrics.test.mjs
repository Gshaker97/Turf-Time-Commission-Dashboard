// A prize locker can mix metrics: "10 deals" and "$250,000" in one ladder
// (migration 067). That reverses 063's one-metric-per-ladder rule, and it
// takes two things with it — the ladder can no longer sort itself, and
// "what's next" can no longer be read off a count.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compTiers, lockerProgress, competitionStandings } from '../src/utils/competition.js'

// Deals on top, revenue in the middle — deliberately NOT ascending, because
// across two units there is no ascending.
const MIXED = compTiers({
  metric: 'deals',
  tiers: [
    { id: 'air',  at: 10,     metric: 'deals',   prize: 'AirPods' },
    { id: 'ray',  at: 20,     metric: 'deals',   prize: 'Ray-Bans' },
    { id: 'trg',  at: 250000, metric: 'revenue', prize: 'Traeger' },
    { id: 'son',  at: 40,     metric: 'deals',   prize: 'Sonos' },
    { id: 'golf', at: 600000, metric: 'revenue', prize: 'Golf weekend' },
  ],
})
const ME = { deals: 23, revenue: 286300 }

test('each prize is judged on its OWN metric', () => {
  const p = lockerProgress(ME, MIXED)
  // 23 deals clears 10 and 20; $286,300 clears $250,000; 40 deals and
  // $600,000 are still open.
  assert.equal(p.unlocked, 3)
  assert.equal(p.total, 5)
  assert.equal(p.complete, false)
})

test('a revenue rung is NOT met by a deal count, and the reverse', () => {
  // The 063 guarantee, now per prize rather than per ladder.
  const rev = compTiers({ tiers: [{ id: 'r', at: 25000, metric: 'revenue' }] })
  assert.equal(lockerProgress({ deals: 25000, revenue: 0 }, rev).unlocked, 0,
    '25,000 DEALS must not unlock a $25,000 prize')
  const cnt = compTiers({ tiers: [{ id: 'd', at: 25000, metric: 'deals' }] })
  assert.equal(lockerProgress({ deals: 0, revenue: 999999 }, cnt).unlocked, 0,
    'a million dollars must not unlock a 25,000-deal prize')
})

test('the next prize is the first UNMET one in order, not the one after the count', () => {
  // THE WHOLE POINT. Three are met, but the third entry in the list is
  // already earned — `tiers[unlocked]` would answer "Sonos" only by luck.
  // Here the first unmet rung is Sonos at index 3 while unlocked is 3; move
  // the cleared revenue rung to the front and the two diverge.
  const reordered = compTiers({
    tiers: [
      { id: 'trg',  at: 250000, metric: 'revenue' },  // met
      { id: 'air',  at: 10,     metric: 'deals' },    // met
      { id: 'son',  at: 40,     metric: 'deals' },    // NOT met — index 2
      { id: 'ray',  at: 20,     metric: 'deals' },    // met
    ],
  })
  const p = lockerProgress(ME, reordered)
  assert.equal(p.unlocked, 3, 'three are met')
  assert.equal(p.next.id, 'son', 'the gap is at index 2, which is not index 3')
})

test('the climb is measured from the rung below IN THE SAME METRIC', () => {
  const p = lockerProgress(ME, MIXED)
  assert.equal(p.next.id, 'son')
  assert.equal(p.toGo, 17, '40 - 23 deals')
  // From Ray-Bans (20 deals), not from the $250,000 rung sitting between them.
  assert.equal(Math.round(p.pct * 1000) / 1000, Math.round((23 - 20) / (40 - 20) * 1000) / 1000)
})

test('a bare number still works, so nothing written before 067 breaks', () => {
  const ladder = compTiers({ metric: 'revenue', tiers: [
    { id: 'a', at: 25000 }, { id: 'b', at: 100000 },
  ] })
  const p = lockerProgress(50000, ladder)
  assert.equal(p.unlocked, 1)
  assert.equal(p.next.id, 'b')
  assert.equal(p.toGo, 50000)
})

test('clearing every prize completes the locker whatever the units', () => {
  const p = lockerProgress({ deals: 99, revenue: 9e6 }, MIXED)
  assert.equal(p.unlocked, 5)
  assert.equal(p.complete, true)
  assert.equal(p.next, null)
  assert.equal(p.toGo, 0)
})

// ── standings has to supply BOTH metrics ────────────────────────────────
const deal = (id, rev) => ({
  id, setter_id: 'u1', closer_id: 'u1', baseline_revenue: rev,
  job_price: rev * 1.07, sale_date: '2026-06-01', status: 'Paid',
})
const COMP = {
  id: 'c1', type: 'individual', metric: 'deals', goal_mode: 'locker',
  credit_mode: 'both', participant_ids: ['u1'],
  start_date: '2026-01-01', end_date: '2026-12-31',
  tiers: [
    { id: 'air', at: 2,      metric: 'deals',   prize: 'AirPods' },
    { id: 'trg', at: 150000, metric: 'revenue', prize: 'Traeger' },
    { id: 'son', at: 9,      metric: 'deals',   prize: 'Sonos' },
  ],
}
const USERS = [{ id: 'u1', name: 'Caleb Moss', role: 'rep' }]
const DEALS = [deal('d1', 80000), deal('d2', 90000), deal('d3', 30000)]

test('standings scores a mixed ladder in both units', () => {
  const [row] = competitionStandings(COMP, DEALS, USERS)
  assert.equal(row.score, 3, 'three deals, the competition metric')
  assert.deepEqual(row.scores, { deals: 3, revenue: 200000 })
  assert.equal(row.locker.unlocked, 2, 'AirPods on 3 deals, Traeger on $200,000')
  assert.equal(row.locker.next.id, 'son')
  assert.equal(row.locker.toGo, 6)
})

test('a manual score replaces its own metric and leaves the other computed', () => {
  // Blanking the other side would silently lock every prize in that unit.
  const [row] = competitionStandings({ ...COMP, manual_scores: { u1: 11 } }, DEALS, USERS)
  assert.equal(row.manual, true)
  assert.equal(row.scores.deals, 11, 'the override is in the competition metric')
  assert.equal(row.scores.revenue, 200000, 'revenue is still real')
  assert.equal(row.locker.complete, true, '11 deals clears both deal rungs; $200k clears Traeger')
})

test('a single-metric ladder never scores the second metric', () => {
  // Every scorer walks every deal, so the extra pass has to be earned.
  const single = { ...COMP, tiers: [{ id: 'a', at: 2, metric: 'deals' }] }
  const [row] = competitionStandings(single, DEALS, USERS)
  assert.equal(row.scores.deals, 3)
  assert.equal(row.scores.revenue, 3,
    'the unused metric mirrors the score rather than costing a second pass')
  assert.equal(row.locker.unlocked, 1)
})

test('the engine no longer sorts the ladder anywhere', () => {
  // A value test pins today's ladders; this pins the rule, so a well-meant
  // `.sort((a,b) => a.at - b.at)` cannot creep back into compTiers.
  const src = readFileSync(new URL('../src/utils/competition.js', import.meta.url), 'utf8')
  const fn = src.slice(src.indexOf('export function compTiers'), src.indexOf('export function lockerProgress'))
  assert.equal(/\.sort\s*\(/.test(fn), false, 'compTiers must preserve the admin order')
})
