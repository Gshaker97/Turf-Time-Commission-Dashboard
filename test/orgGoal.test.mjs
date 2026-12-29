// THE COMPANY GOAL (competition type 'org', Dec 2026).
//
// Per Keaton: "the goal is sell x revenue, and the target is for everyone
// combined to get us there. So its not individuals trying to hit it, its
// everyone working towards one goal to hit it."
//
// It sits BESIDE the existing 'company' type, which ranks every person on
// their own deals. This one has a single entrant — the company — so the four
// things worth pinning are:
//
//   • THE TOTAL COUNTS EACH DEAL ONCE, AT FULL VALUE. Credit modes multiply
//     ('lead_bonus' pays a setter a full credit and the closer a part share
//     ON TOP), so applying them here would report more revenue than the
//     company actually sold. The figure has to match the Dashboard.
//   • A DEAL NOBODY OWNS STILL COUNTS. `setter_id` is nullable (060); a job
//     whose rep never matched the roster still sold.
//   • THE CONTRIBUTORS SUM TO THE TOTAL, EXACTLY. They are owner-credited
//     (`saleOwnerId`) for that reason — a list under a number it disagrees
//     with is worse than no list.
//   • EVERYONE IS IN IT. `myEntryMatcher` matches any signed-in rep, which is
//     what puts the contest on their "Your spot" strip and My Card.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  competitionStandings, orgContributors, myEntryMatcher, isOrgGoal,
  ORG_ENTRANT_ID, COMP_TYPES, competitionEntryDeals,
} from '../src/utils/competition.js'

const USERS = [
  { id: 'a', name: 'Ann',  role: 'rep' },
  { id: 'b', name: 'Ben',  role: 'rep' },
  { id: 'g', name: 'Gus',  role: 'rep', ghost: true },
]
const deal = (o) => ({
  id: o.id, sale_date: o.on ?? '2027-03-10', baseline_revenue: o.rev ?? 1000,
  setter_id: o.set ?? null, closer_id: o.close ?? null, status: o.status ?? 'Paid', ...o.extra,
})

// Ann sets + closes one (solo); Ann sets one that BEN closes; Ben solo; and a
// job with no rep on it at all.
const DEALS = [
  deal({ id: 'd1', set: 'a', close: 'a', rev: 1000 }),
  deal({ id: 'd2', set: 'a', close: 'b', rev: 2000 }),
  deal({ id: 'd3', set: 'b', close: 'b', rev: 3000 }),
  deal({ id: 'd4', set: null, close: null, rev: 500 }),
]
const ORG = {
  type: 'org', metric: 'revenue', goal_mode: 'target', goal_target: 10000,
  credit_mode: 'both', start_date: '2027-03-01', end_date: '2027-03-31',
}
const scoreOf = (comp, deals = DEALS) => competitionStandings(comp, deals, USERS)[0].score

// ── the type exists and is its own thing ──────────────────────────────────
test('org is a separate type from the existing company-wide one', () => {
  const keys = COMP_TYPES.map(t => t.key)
  assert.ok(keys.includes('org'), 'org type is offered')
  assert.ok(keys.includes('company'), 'the individual company-wide type survives')
  assert.ok(isOrgGoal({ type: 'org' }))
  assert.ok(!isOrgGoal({ type: 'company' }), 'company-wide is NOT a company goal')
})

test('the board is one entrant, not a roster', () => {
  const org = competitionStandings(ORG, DEALS, USERS)
  assert.equal(org.length, 1)
  assert.equal(org[0].id, ORG_ENTRANT_ID)
  assert.equal(org[0].name, 'Everyone')
  // The control: the SAME users through the individual type give a row each.
  const perPerson = competitionStandings({ ...ORG, type: 'company' }, DEALS, USERS)
  assert.equal(perPerson.length, 3, 'company-wide still ranks every person')
})

// ── the total ─────────────────────────────────────────────────────────────
test('every deal counts once, at full value', () => {
  assert.equal(scoreOf(ORG), 6500)   // 1000 + 2000 + 3000 + 500
})

test('a deal with no setter and no closer still counts', () => {
  const without = DEALS.filter(d => d.id !== 'd4')
  assert.equal(scoreOf(ORG, without), 6000)
  assert.equal(scoreOf(ORG), 6500, 'the ownerless job is the difference')
})

test('lead_bonus does NOT inflate the company total', () => {
  // On an INDIVIDUAL board this mode is worth 1.5 credits across two people
  // for one handed-over lead. The org total must still be what sold.
  const bonus = { ...ORG, credit_mode: 'lead_bonus', credit_split_pct: 0.5 }
  assert.equal(scoreOf(bonus), 6500)
  // The control: the same deals on the individual board DO exceed it.
  const per = competitionStandings({ ...bonus, type: 'company' }, DEALS, USERS)
  const summed = per.reduce((s, e) => s + e.score, 0)
  assert.ok(summed > 6500, `individual credit sums past the real total (${summed})`)
})

test('split credit does not change the company total either', () => {
  assert.equal(scoreOf({ ...ORG, credit_mode: 'split', credit_split_pct: 0.5 }), 6500)
  assert.equal(scoreOf({ ...ORG, credit_mode: 'setter' }), 6500)
  assert.equal(scoreOf({ ...ORG, credit_mode: 'closer' }), 6500)
})

test('self_gen is the one credit mode that narrows it', () => {
  // d2 is Ann → Ben, so it drops; d4 has no closer, so it is solo.
  assert.equal(scoreOf({ ...ORG, credit_mode: 'self_gen' }), 4500)
})

test('canceled, hidden and contest-excluded deals are worth nothing', () => {
  const dead = [
    ...DEALS,
    deal({ id: 'x1', set: 'a', close: 'a', rev: 9000, status: 'Canceled' }),
    deal({ id: 'x2', set: 'a', close: 'a', rev: 9000, extra: { hidden: true } }),
    deal({ id: 'x3', set: 'a', close: 'a', rev: 9000, extra: { comp_excluded: true } }),
  ]
  assert.equal(scoreOf(ORG, dead), 6500, 'none of the three add a cent')
})

test('deals outside the window do not count', () => {
  const outside = [...DEALS, deal({ id: 'y1', set: 'a', close: 'a', rev: 9000, on: '2027-02-01' })]
  assert.equal(scoreOf(ORG, outside), 6500)
})

test('the deals metric counts jobs, not dollars', () => {
  assert.equal(scoreOf({ ...ORG, metric: 'deals' }), 4)
})

// ── the contributors add up ───────────────────────────────────────────────
test('contributions sum to the company total, exactly', () => {
  const rows = orgContributors(DEALS, USERS, ORG)
  const summed = rows.reduce((s, r) => s + r.score, 0)
  assert.equal(summed, scoreOf(ORG), 'the list adds up to the figure above it')
})

test('a deal is credited to its owner — setter first, closer as the fallback', () => {
  const rows = orgContributors(DEALS, USERS, ORG)
  const by = Object.fromEntries(rows.map(r => [r.id, r.score]))
  assert.equal(by.a, 3000, 'Ann owns the one she set for Ben')
  assert.equal(by.b, 3000, 'Ben owns only his own')
  assert.equal(by.__unassigned, 500, 'the ownerless job is named, not dropped')
})

test('a ghost folds into Unassigned for a non-admin and the total is unchanged', () => {
  const withGhost = [...DEALS, deal({ id: 'd5', set: 'g', close: 'g', rev: 1500 })]
  const open = orgContributors(withGhost, USERS, ORG)
  const shy  = orgContributors(withGhost, USERS, ORG, { hiddenIds: new Set(['g']) })
  assert.ok(open.some(r => r.name === 'Gus'), 'an admin sees the name')
  assert.ok(!shy.some(r => r.name === 'Gus'), 'a rep does not')
  const sum = (rows) => rows.reduce((s, r) => s + r.score, 0)
  assert.equal(sum(shy), sum(open), 'hiding a name never changes the total')
  assert.equal(sum(shy), 8000)
})

test('the drill-down adds up to the card', () => {
  const rows = competitionEntryDeals(ORG, ORG_ENTRANT_ID, DEALS, USERS)
  const summed = rows.reduce((s, r) => s + r.contribution, 0)
  assert.equal(summed, scoreOf(ORG))
  assert.equal(rows.length, 4, 'every deal in the window is listed')
})

// ── everyone is in it ─────────────────────────────────────────────────────
test('every rep matches the single entrant', () => {
  for (const id of ['a', 'b', 'g', 'someone-not-on-the-roster']) {
    const mine = myEntryMatcher(ORG, id)
    assert.ok(mine({ id: ORG_ENTRANT_ID }), `${id} is in the company goal`)
  }
  // The control: on an individual contest only the person themselves matches.
  const solo = myEntryMatcher({ type: 'individual', participant_ids: ['a'] }, 'a')
  assert.ok(solo({ id: 'a' }))
  assert.ok(!solo({ id: 'b' }), 'an individual board still only matches you')
})

// ── a rule, not a value ───────────────────────────────────────────────────
test('a race is never offered for a company goal', () => {
  // One entrant cannot race. Pinned on the SOURCE rather than a rendered
  // value, because the point is the rule: whatever the Goal list is built
  // from later, it must still drop 'race' for this type.
  const src = readFileSync(new URL('../src/components/CompetitionModal.jsx', import.meta.url), 'utf8')
  assert.match(src, /isOrg\s*\?\s*COMP_GOAL_MODES\.filter\(\s*g\s*=>\s*g\.key\s*!==\s*'race'\s*\)/,
    'the Goal list filters race out for an org goal')
  assert.match(src, /goal_mode:\s*t === 'org' && f\.goal_mode === 'race'/,
    'switching an existing race to org moves it off race')
})

test('the company goal has no participant list to join or leave', async () => {
  const { addRepPatch, removeRepPatch } = await import('../src/utils/compRoster.js')
  assert.equal(addRepPatch(ORG, 'newbie'), null, 'a new rep is already in it')
  assert.equal(removeRepPatch(ORG, 'a'), null, 'and nobody can be taken out of it')
  // The control: an individual contest DOES take someone in and out.
  const ind = { type: 'individual', participant_ids: ['a'] }
  assert.deepEqual(addRepPatch(ind, 'b'), { participant_ids: ['a', 'b'] })
  assert.deepEqual(removeRepPatch(ind, 'a'), { participant_ids: [] })
})
