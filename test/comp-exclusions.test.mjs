// Exclusions (Decision 7d) — "things that dont count".
//
// Keaton's addition, and it closes a real hole: nothing stopped a rep winning
// a deal-count contest on five tiny jobs.
//
//   "I would add a page to the builder as well — things that dont count: such
//    as deals below x revenue, cancels, status is x, etc."
//
// Named "Exclusions" (his word, over my "What counts") and the SAME word is
// used on the rep's side deliberately: a rep and an admin must read the same
// heading when there is a dispute.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  competitionStandings, dealExclusion, EXCLUSION_DEFAULTS, competitionEntryDeals,
  exclusionFacts, myExcludedDeals,
} from '../src/utils/competition.js'

const USERS = [{ id: 'u1', name: 'Ann', role: 'rep' }, { id: 'u2', name: 'Ben', role: 'rep' }]
const deal = (id, owner, amount, extra = {}) => ({
  id, setter_id: owner, closer_id: owner, sale_date: '2027-01-10',
  baseline_revenue: amount, job_price: amount, status: 'Paid', office: 'Tucson', ...extra,
})
const BASE = {
  id: 'c1', type: 'individual', goal_mode: 'race', metric: 'revenue',
  start_date: '2027-01-01', end_date: '2027-01-31', participant_ids: ['u1', 'u2'],
}
const run = (deals, exclusions) =>
  competitionStandings({ ...BASE, exclusions }, deals, USERS, {})
const scoreOf = (rows, id) => rows.find(r => r.id === id).score

// ── The smallest deal that scores ─────────────────────────────────────────

test('a deal under the minimum earns NOTHING — the five-tiny-jobs hole', () => {
  const deals = [deal('a', 'u1', 4200), deal('b', 'u1', 12000)]
  assert.equal(scoreOf(run(deals, { min_deal: 5000 }), 'u1'), 12000)
  // control: with no minimum set, both count — existing contests are unchanged
  assert.equal(scoreOf(run(deals, {}), 'u1'), 16200)
  assert.equal(scoreOf(run(deals, undefined), 'u1'), 16200)
})

test('the minimum is measured on BASELINE, never the job price', () => {
  // Convention #1: revenue means baseline_revenue, everywhere. A contest that
  // measured the headline price would exclude a different set of deals than
  // the one it scores.
  const d = deal('a', 'u1', 4200, { job_price: 99000 })
  assert.equal(scoreOf(run([d], { min_deal: 5000 }), 'u1'), 0)
})

test('the minimum applies to a DEAL-COUNT contest too — that is the point', () => {
  const deals = [deal('a', 'u1', 1000), deal('b', 'u1', 1000), deal('c', 'u1', 20000)]
  const rows = competitionStandings(
    { ...BASE, metric: 'deals', exclusions: { min_deal: 5000 } }, deals, USERS, {})
  assert.equal(rows.find(r => r.id === 'u1').score, 1, 'two tiny jobs do not win it')
})

test('a deal exactly ON the minimum counts — hitting the number is hitting it', () => {
  assert.equal(scoreOf(run([deal('a', 'u1', 5000)], { min_deal: 5000 }), 'u1'), 5000)
})

// ── Statuses ──────────────────────────────────────────────────────────────

test('a status left out of the list does not score', () => {
  const deals = [deal('a', 'u1', 10000, { status: 'Sales Issue' }), deal('b', 'u1', 10000)]
  assert.equal(scoreOf(run(deals, { statuses: ['Paid', 'Pay Finalized'] }), 'u1'), 10000)
})

test('an EMPTY or absent status list means every status counts', () => {
  // Otherwise turning the feature on once would silently zero every contest.
  const deals = [deal('a', 'u1', 10000, { status: 'Sales Issue' })]
  assert.equal(scoreOf(run(deals, { statuses: [] }), 'u1'), 10000)
  assert.equal(scoreOf(run(deals, {}), 'u1'), 10000)
})

test('SALES ISSUE IS OFF BY DEFAULT on a new contest — a job in dispute is not a win yet', () => {
  const picked = EXCLUSION_DEFAULTS(['Deal Review', 'Pending Install', 'Paid', 'Sales Issue', 'Canceled'])
  assert.ok(!picked.statuses.includes('Sales Issue'), 'Sales Issue is not ticked')
  assert.ok(picked.statuses.includes('Paid'), 'the ordinary ones are')
  // Canceled never appears as a choice at all — see the locked-toggle test.
  assert.ok(!picked.statuses.includes('Canceled'), 'Canceled is not a status you pick')
})

// ── Offices ───────────────────────────────────────────────────────────────

test('an office left out does not score, and an empty list means all of them', () => {
  const deals = [deal('a', 'u1', 10000, { office: 'Phoenix' }), deal('b', 'u1', 4000)]
  assert.equal(scoreOf(run(deals, { offices: ['Tucson'] }), 'u1'), 4000)
  assert.equal(scoreOf(run(deals, { offices: [] }), 'u1'), 14000)
})

test('offices match case-insensitively — the list is admin-typed free text', () => {
  const d = deal('a', 'u1', 10000, { office: 'tucson' })
  assert.equal(scoreOf(run([d], { offices: ['Tucson'] }), 'u1'), 10000)
})

test('a deal with NO office is not silently dropped by an office filter', () => {
  // The office column is blank on a real chunk of history (it is the known
  // data-quality gap the analyst feed reports). Dropping those would quietly
  // shrink a contest for a reason nobody chose.
  const d = deal('a', 'u1', 10000, { office: null })
  assert.equal(scoreOf(run([d], { offices: ['Tucson'] }), 'u1'), 10000)
})

// ── What exclusions must NEVER own ────────────────────────────────────────

test('CANCELED AND HIDDEN ARE NOT EXCLUSIONS — countsInTotals already owns them', () => {
  // A second copy of that rule is exactly how the two come to disagree. The
  // UI renders them as locked toggles read from the engine.
  const deals = [deal('a', 'u1', 10000, { status: 'Canceled' }), deal('b', 'u1', 10000, { hidden: true })]
  // Even with a status list that WOULD admit them, they still do not score.
  assert.equal(scoreOf(run(deals, { statuses: ['Canceled', 'Paid'] }), 'u1'), 0)
})

// ── Telling a rep WHY their deal is missing ───────────────────────────────

test('dealExclusion names the reason, in words a rep can act on', () => {
  const comp = { ...BASE, exclusions: { min_deal: 5000, statuses: ['Paid'], offices: ['Tucson'] } }
  assert.match(dealExclusion(deal('a', 'u1', 4200), comp), /under the minimum/i)
  assert.match(dealExclusion(deal('b', 'u1', 9000, { status: 'Sales Issue' }), comp), /Sales Issue/)
  assert.match(dealExclusion(deal('c', 'u1', 9000, { office: 'Phoenix' }), comp), /Phoenix/)
  // A deal that scores has no reason — null, never an empty string to render.
  assert.equal(dealExclusion(deal('d', 'u1', 9000), comp), null)
})

test('a canceled deal reports ITS OWN reason, not an exclusion rule', () => {
  const comp = { ...BASE, exclusions: { min_deal: 5000 } }
  const c = deal('a', 'u1', 4200, { status: 'Canceled' })
  assert.match(dealExclusion(c, comp), /cancel/i, 'says canceled, not "under the minimum"')
})

test('the drill-down marks an excluded deal and says why', () => {
  const deals = [deal('a', 'u1', 4200), deal('b', 'u1', 12000)]
  const rows = competitionEntryDeals(
    { ...BASE, exclusions: { min_deal: 5000 } }, 'u1', deals, USERS, {})
  const small = rows.find(r => r.deal.id === 'a')
  assert.ok(small, 'the excluded deal is still LISTED — an admin must see what would count')
  assert.equal(small.contribution, 0, 'and contributes nothing')
  assert.match(small.exclusionReason || '', /under the minimum/i)
  const big = rows.find(r => r.deal.id === 'b')
  assert.equal(big.exclusionReason ?? null, null, 'control: a scoring deal carries no reason')
  assert.equal(big.contribution, 12000, 'and still contributes in full')
})

// ── What a REP sees (per Keaton: "so there's no disputes") ────────────────

test('the rules read as FACTS, in the contest\'s own words', () => {
  const facts = exclusionFacts({ ...BASE, exclusions: {
    min_deal: 5000, statuses: ['Paid', 'Pay Finalized'], offices: ['Tucson'],
  } })
  assert.ok(facts.some(f => /\$5,000/.test(f)), 'the minimum is stated with its number')
  assert.ok(facts.some(f => /Paid/.test(f) && /Pay Finalized/.test(f)), 'the statuses are named')
  assert.ok(facts.some(f => /Tucson/.test(f)), 'the office is named')
  // Canceled and hidden are ALWAYS stated, because they always apply and are
  // currently completely invisible.
  assert.ok(facts.some(f => /cancel/i.test(f)), 'canceled is stated even though no rule set it')
})

test('a contest with no rules still states the two that always apply', () => {
  const facts = exclusionFacts({ ...BASE })
  assert.equal(facts.length, 1, 'just the one line')
  assert.match(facts[0], /cancel/i)
})

test('A REP IS TOLD ABOUT THEIR OWN EXCLUDED DEAL — they dispute where it went, not the policy', () => {
  const deals = [deal('a', 'u1', 4200), deal('b', 'u1', 12000), deal('c', 'u2', 3000)]
  const comp = { ...BASE, exclusions: { min_deal: 5000 } }
  const mine = myExcludedDeals(comp, deals, 'u1')
  assert.equal(mine.length, 1, 'only their own, only the excluded one')
  assert.equal(mine[0].deal.id, 'a')
  assert.match(mine[0].reason, /under the minimum/i)
  // control: someone with nothing excluded gets an empty list, never a line
  assert.equal(myExcludedDeals({ ...BASE }, deals, 'u1').length, 0)
})

test('a deal OUTSIDE the window is not reported as excluded', () => {
  // It is not in this contest at all; saying it was "excluded" would send a
  // rep to argue about a rule that had nothing to do with it.
  const away = deal('z', 'u1', 1000, { sale_date: '2026-11-01' })
  assert.equal(myExcludedDeals({ ...BASE, exclusions: { min_deal: 5000 } }, [away], 'u1').length, 0)
})

test('a CANCELED deal of theirs is reported with its own reason', () => {
  const c = deal('a', 'u1', 9000, { status: 'Canceled' })
  const mine = myExcludedDeals({ ...BASE }, [c], 'u1')
  assert.equal(mine.length, 1)
  assert.match(mine[0].reason, /cancel/i)
})
