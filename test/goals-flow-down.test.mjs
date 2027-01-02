// Decision 5 — goals flow DOWN, not up.
//
// Keaton: "no one uses it and the information doesnt really go anywhere."
// The cause was never the UI. Goals flowed UPWARD: fifteen people each set a
// personal number and a team's target was whatever those happened to add up
// to — fifteen people's homework producing a figure nobody asked for.
//
// Now the company goal is the only number anyone sets, and a team's target is
// its SHARE of it, split by counted headcount, overridable by an admin or
// that team's manager.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveScopeGoal, pickScope } from '../src/utils/scorecard.js'

const home = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8')
const dash = readFileSync(new URL('../src/pages/Dashboard.jsx', import.meta.url), 'utf8')

// THE NODE IS BUILT BY THE REAL `pickScope`, NEVER HAND-ROLLED.
//
// The first version of this file fabricated `{ level: 'team', stats: { members
// } }` — and every test passed against a shape the engine does not produce: a
// team node's `stats` is `t.totals`, which holds the money and has never
// carried a roster figure, so `stats.members` was always undefined and the
// share was always null. The browser pass caught it; these tests did not,
// because they were asserting against their own invention.
const team = (key, members, extra = {}) => {
  const totals = { revenue: 0, deals: 0, commission: 0, ...(extra.totals || {}) }
  const perf = {
    teams: [{ key, label: 'A team', members, rows: [], totals, prev: null }],
    offices: [], org: totals, orgPrev: null,
  }
  const node = pickScope(perf, { level: 'team', key }, 'team')
  if (!node) throw new Error('pickScope did not build a team node')
  return node
}

// ── THE SHARE ────────────────────────────────────────────────────────────

test('a team with no goal of its own gets its SHARE of the company goal', () => {
  const g = resolveScopeGoal(team('t1', 6), { companyGoal: 500000, companyHeadcount: 23 })
  assert.equal(g.source, 'team-share')
  assert.equal(g.target, Math.round(500000 * 6 / 23), '6 of 23 reps')
  assert.equal(g.target, 130435)

  // Control: the same team, same headcount, with an own goal stored — the
  // override wins and says so, or a manager could never change it.
  const own = resolveScopeGoal(team('t1', 6), {
    companyGoal: 500000, companyHeadcount: 23, teamGoals: { t1: 90000 },
  })
  assert.equal(own.source, 'team')
  assert.equal(own.target, 90000)
})

test('the share moves when the TEAM does, not when last year did', () => {
  // My call, stated in the design: headcount rather than last year's revenue
  // share. Last year's share rewards the team that did well and punishes a
  // new one, and it cannot move when three people transfer in.
  const small = resolveScopeGoal(team('t1', 2), { companyGoal: 460000, companyHeadcount: 23 })
  const big   = resolveScopeGoal(team('t2', 9), { companyGoal: 460000, companyHeadcount: 23 })
  assert.equal(small.target, 40000)
  assert.equal(big.target, 180000)
  assert.ok(big.target > small.target, 'more reps, more of the number')
})

test('THE SHARES ADD UP TO THE COMPANY GOAL, give or take the rounding', () => {
  // A goal is a target, not a payout, so each share rounds independently —
  // the whole-cents remainder rule in commission.js is about money somebody
  // is actually paid. What must hold is that a lead cannot add the teams up
  // and find the company asking for materially more (or less) than its own
  // number.
  const sizes = [6, 5, 4, 4, 2]              // 21 counted reps across 5 teams
  const total = sizes.reduce((a, b) => a + b, 0)
  const sum = sizes.reduce((s, n, i) =>
    s + resolveScopeGoal(team(`t${i}`, n), { companyGoal: 500000, companyHeadcount: total }).target, 0)
  assert.ok(Math.abs(sum - 500000) <= sizes.length, `within a few dollars, got ${sum}`)
})

// ── WHAT MUST NOT HAPPEN ─────────────────────────────────────────────────

test('no company goal means no team goal — never a share of nothing', () => {
  for (const companyGoal of [null, undefined, 0]) {
    const g = resolveScopeGoal(team('t1', 6), { companyGoal, companyHeadcount: 23 })
    assert.equal(g.target, null, `companyGoal ${companyGoal}`)
  }
  // Control: with one set, the same call produces a figure.
  assert.ok(resolveScopeGoal(team('t1', 6), { companyGoal: 1, companyHeadcount: 23 }).target != null)
})

test('a zero headcount yields null, never NaN or Infinity', () => {
  // A team whose reps are all flex or away is counted as none (migration
  // 062), and the company divisor is a sum of those — so both ends can be
  // zero. `500000 / 0` is Infinity, which would render as a goal.
  const noneHere = resolveScopeGoal(team('t1', 0), { companyGoal: 500000, companyHeadcount: 23 })
  assert.equal(noneHere.target, null, 'a team counting nobody carries no share')
  const noneAnywhere = resolveScopeGoal(team('t1', 6), { companyGoal: 500000, companyHeadcount: 0 })
  assert.equal(noneAnywhere.target, null, 'nothing to divide by')
  for (const g of [noneHere, noneAnywhere]) {
    assert.ok(!Number.isNaN(g.target) && g.target !== Infinity)
  }
})

test('a team inside ONE OFFICE still borrows nothing', () => {
  // office-team and rep nodes are asserted on literals deliberately: both
  // return before any node field is read, so the shape cannot matter.
  // Unchanged, and for the reason already in the file: a rep's goal is their
  // whole month across every office, so an office-scoped slice measured
  // against a company-wide number is two populations in one bar.
  const g = resolveScopeGoal({ level: 'office-team', key: 'Tucson|t1', stats: { members: 6 }, children: [] },
    { companyGoal: 500000, companyHeadcount: 23 })
  assert.equal(g.target, null)
  assert.equal(g.source, null)
})

test('A REP HAS NO GOAL AT ALL ANY MORE', () => {
  // The whole point of the decision. A stale `rep_goals` row from before the
  // change must not surface as a target nobody can edit — that is worse than
  // the auto 3-month average it now falls back to, which at least says in so
  // many words that it is automatic.
  const g = resolveScopeGoal({ level: 'rep', key: 'u-stephen', stats: { revenue: 1 }, children: [] },
    { companyGoal: 500000, companyHeadcount: 23, repGoals: { 'u-stephen': 12000 } })
  assert.equal(g.target, null, 'a rep target is not resolved from anywhere')
  // Control: the company level still resolves, so this is not a dead function.
  assert.equal(resolveScopeGoal({ level: 'company', key: 'company', children: [] },
    { companyGoal: 500000 }).target, 500000)
})

test('the team level now declares itself editable; a rep does not', () => {
  // `editable` answers "does this LEVEL have an editor", never "may this
  // viewer use it" — the page gates the person.
  assert.equal(resolveScopeGoal(team('t1', 6), { companyGoal: 500000, companyHeadcount: 23 }).editable, true)
  assert.equal(resolveScopeGoal(team('t1', 6), { companyGoal: 5e5, companyHeadcount: 23, teamGoals: { t1: 9e4 } }).editable, true)
  assert.equal(resolveScopeGoal({ level: 'rep', key: 'r', stats: {}, children: [] }, {}).editable, false)
})

// ── CALL-SITE RULES A MEASUREMENT CANNOT CATCH ───────────────────────────

test('THE DIVISOR COUNTS CURRENT TEAMS ONLY', () => {
  // Unassigned is not a team — it is the bucket that makes the rows sum to
  // the company total — and a HISTORICAL team is a dissolved one whose lead
  // has moved on. Neither has anybody who could own a target, so counting
  // their reps in the divisor would shrink every real team's share and park
  // the difference on a row nobody reads.
  const m = dash.match(/companyHeadcount[^\n]*\n(?:[^\n]*\n){0,6}/)
  assert.ok(m, 'the Dashboard computes a company headcount')
  assert.match(m[0], /!t\.unassigned/, 'Unassigned is out of the divisor')
  assert.match(m[0], /!t\.historical/, 'a dissolved team is out of the divisor')
})

test('a team goal is editable by an admin OR that team\'s manager', () => {
  // Keaton: "us and managers can edit that number as well". `rep_goals` RLS
  // (024) already permits admins, the subject, and the subject's manager, and
  // a scope='team' row's subject IS the head — so the UI gate has to match
  // what the database will actually accept, or the button lies.
  const m = dash.match(/const canEditThisGoal =([\s\S]*?)\n\n/)
  assert.ok(m, 'one expression decides it')
  assert.match(m[1], /level === 'team'/, 'team scope reaches the editor')
  assert.match(m[1], /profile\?\.id|myId/, 'and the viewer is checked against the head')
})

test('MY CARD NO LONGER WRITES A GOAL', () => {
  // Removing the editor is the decision; leaving the writer behind would mean
  // a rep could still set a number that nothing reads.
  assert.ok(!/upsertPersonalGoal/.test(home), 'no personal_goals write')
  assert.ok(!/saveRepGoal/.test(home), 'no rep_goals mirror')
  // Control: the card still renders the things that replaced it, so this is
  // not passing because the file went missing.
  assert.match(home, /Revenue sold/, 'the hero survives')
})
