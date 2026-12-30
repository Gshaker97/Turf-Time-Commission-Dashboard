// The running standings board (Dec 2026).
//
// Design: docs/superpowers/specs/2026-12-30-dashboard-leaderboard-design.md
//
// These pin the rules Keaton chose, not the implementation that happens to
// satisfy them today. Every assertion is paired with a control so none can
// pass vacuously, and the ones that carry a real decision are named in the
// plan's Review Focus.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COUNTED_AS, CLUB_PERIODS, metricField, periodOf,
  clubLadder, clubFor, nextClub,
  splitStandings, neighbourhood, standingsGaps,
  rankWithTies, rankMovement,
  clubCrossings, recentCloses, recentlyHappened, rankPasses,
  activeEntrants,
} from '../src/utils/standings.js'

// ── Counted as ────────────────────────────────────────────────────────────
test('metricField maps the two Counted-as modes to engine fields', () => {
  // TWO modes, not three: `revenue` already covers set AND self-gen, so there
  // is no third field to offer. See the spec's "Counted as" section.
  assert.equal(COUNTED_AS.length, 2)
  assert.equal(metricField('total'), 'totalRevenue')
  assert.equal(metricField('own'), 'revenue')
  assert.equal(metricField('nonsense'), 'totalRevenue')   // default, never undefined
  // every declared mode resolves to a real field name
  for (const m of COUNTED_AS) assert.equal(metricField(m.key), m.field)
})

// ── Which ladder a range reads ────────────────────────────────────────────
test('periodOf maps every date preset to a club ladder', () => {
  assert.deepEqual(CLUB_PERIODS, ['month', 'quarter', 'year'])
  assert.equal(periodOf('mtd'), 'month')
  assert.equal(periodOf('last_month'), 'month')
  assert.equal(periodOf('this_week'), 'month')      // a week reads the month ladder
  assert.equal(periodOf('last_week'), 'month')
  assert.equal(periodOf('this_quarter'), 'quarter')
  assert.equal(periodOf('last_quarter'), 'quarter')
  assert.equal(periodOf('ytd'), 'year')
  // A CLUB IS DEFINED AGAINST A PERIOD, and these are not periods. The spec:
  // "No ladder is mapped to a custom range by length" — All Time against the
  // YEAR ladder would hand a rep with three years of history a $500k Club.
  assert.equal(periodOf('all'), null)
  assert.equal(periodOf('custom'), null)
  assert.equal(periodOf(undefined), null)
  assert.deepEqual(clubLadder({ year: [{ at: 1, name: 'A' }] }, periodOf('all')), [])
})

// ── The ladder ────────────────────────────────────────────────────────────
test('clubLadder sorts, and drops rungs that cannot be reached', () => {
  const ladders = { year: [{ at: 300000, name: '$300k Club' }, { at: 100000, name: '$100k Club' },
                           { at: 0, name: 'zero' }, { at: 'abc', name: 'junk' },
                           { at: 100000, name: 'dupe' }] }
  const l = clubLadder(ladders, 'year')
  assert.deepEqual(l.map(r => r.at), [100000, 300000])     // sorted, 0 and junk and dupe gone
  assert.equal(l[0].name, '$100k Club')                    // the FIRST of a dupe pair survives
  assert.deepEqual(clubLadder(ladders, 'month'), [])        // no ladder for that period
  assert.deepEqual(clubLadder(null, 'year'), [])            // nothing configured at all
  assert.deepEqual(clubLadder({ year: 'not an array' }, 'year'), [])
})

test('clubFor returns the HIGHEST cleared rung; nextClub the first unmet', () => {
  const l = [{ at: 100000, name: 'A' }, { at: 200000, name: 'B' }, { at: 300000, name: 'C' }]
  assert.equal(clubFor(250000, l).name, 'B')
  assert.equal(clubFor(200000, l).name, 'B')    // >= : hitting it is hitting it
  assert.equal(clubFor(99999, l), null)
  assert.equal(nextClub(250000, l).name, 'C')
  assert.equal(nextClub(400000, l), null)       // every club earned
  assert.equal(clubFor(250000, []), null)       // control: no ladder, no club
  assert.equal(nextClub(250000, []), null)
  assert.equal(clubFor(null, l), null)          // a rep with no revenue is in no club
})

// ── Ranked vs chasing ─────────────────────────────────────────────────────
// Review Focus 1, 4 and 5 live here: an empty range, a roster shorter than
// the floor, and a viewer who is not on the board at all.
test('splitStandings: the floor of five is a floor, never a cap', () => {
  const rows = [900, 800, 700, 600, 500, 400, 300].map((v, i) => ({ id: 'r' + i, revenue: v }))
  const ladder = [{ at: 600, name: 'A' }]
  // four clear the rung, but the top five always rank
  const a = splitStandings(rows, ladder, 'revenue')
  assert.deepEqual(a.ranked.map(r => r.id), ['r0', 'r1', 'r2', 'r3', 'r4'])
  assert.deepEqual(a.chasing.map(r => r.id), ['r5', 'r6'])
  // six clear it — the ranked set GROWS past five, it is not capped
  const b = splitStandings(rows, [{ at: 400, name: 'A' }], 'revenue')
  assert.equal(b.ranked.length, 6)
})

test('splitStandings: no ladder ranks the top five and gives no club', () => {
  const rows = [900, 800, 700, 600, 500, 400].map((v, i) => ({ id: 'r' + i, revenue: v }))
  const r = splitStandings(rows, [], 'revenue')
  assert.equal(r.ranked.length, 5)
  assert.equal(r.chasing.length, 1)
  assert.equal(r.chasing[0].toGo, null)        // nothing to chase without a ladder
})

test('splitStandings: an empty range and a short roster do not break', () => {
  assert.deepEqual(splitStandings([], [{ at: 100, name: 'A' }], 'revenue'),
                   { ranked: [], chasing: [] })
  const two = [{ id: 'a', revenue: 10 }, { id: 'b', revenue: 5 }]
  const r = splitStandings(two, [{ at: 100, name: 'A' }], 'revenue')
  assert.equal(r.ranked.length, 2)             // fewer than the floor: all rank
  assert.equal(r.chasing.length, 0)
})

test('neighbourhood: leaders, the skip count, and a viewer who is not ranked', () => {
  const ranked = Array.from({ length: 9 }, (_, i) => ({ id: 'r' + i, revenue: 900 - i * 10 }))
  const n = neighbourhood(ranked, 'r6')
  assert.deepEqual(n.leaders.map(r => r.id), ['r0', 'r1', 'r2'])
  assert.deepEqual(n.rows.map(r => r.id), ['r4', 'r5', 'r6', 'r7', 'r8'])
  assert.equal(n.skipped, 1)                                   // r3
  assert.equal(neighbourhood(ranked, 'nobody'), null)           // admin, or a rep with no sales
  assert.equal(neighbourhood(ranked, null), null)
  const short = ranked.slice(0, 2)
  assert.equal(neighbourhood(short, 'r1').leaders.length, 2)    // never demands three
  assert.equal(neighbourhood(short, 'r1').skipped, 0)           // never negative
})

test('standingsGaps: a tie reads level, not a zero gap', () => {
  const ladder = [{ at: 1000, name: 'A' }]
  const ranked = [{ id: 'a', name: 'Ann', revenue: 500 }, { id: 'b', name: 'Bob', revenue: 500 },
                  { id: 'c', name: 'Cal', revenue: 400 }]
  const g = standingsGaps(ranked, 'b', 'revenue', ladder)
  assert.equal(g.level, true)
  assert.equal(g.toPass, 0)
  assert.equal(g.behindBy, 100)
  assert.equal(g.toClub, 500)
  assert.equal(standingsGaps(ranked, 'a', 'revenue', ladder).level, true)
  assert.equal(standingsGaps(ranked, 'c', 'revenue', ladder).behindBy, null)   // nobody below
  assert.equal(standingsGaps(ranked, 'zzz', 'revenue', ladder), null)
})

// ── Movement ──────────────────────────────────────────────────────────────
// Review Focus 2: equal scores must share a place, or the arrows are fiction.
test('rankWithTies: equal scores share a place and the next place skips', () => {
  const rows = [{ id: 'a', v: 10 }, { id: 'b', v: 10 }, { id: 'c', v: 5 }]
  const r = rankWithTies(rows, 'v')
  assert.equal(r.get('a'), 1)
  assert.equal(r.get('b'), 1)
  assert.equal(r.get('c'), 3)
})

test('rankMovement: delta is places gained, and is tie-aware', () => {
  const prev = [{ id: 'a', v: 10 }, { id: 'b', v: 8 }, { id: 'c', v: 6 }]
  const cur  = [{ id: 'c', v: 20 }, { id: 'a', v: 10 }, { id: 'b', v: 8 }]
  const m = rankMovement(cur, prev, 'v')
  assert.equal(m.get('c').delta, 2)
  assert.equal(m.get('a').delta, -1)
  // TIE-AWARE: two reps level a week ago both held 1st, so neither "fell"
  const prevTie = [{ id: 'a', v: 0 }, { id: 'b', v: 0 }]
  const curTie  = [{ id: 'a', v: 5 }, { id: 'b', v: 0 }]
  assert.equal(rankMovement(curTie, prevTie, 'v').get('b').delta, 0)
  // ...and two reps who are STILL tied have not moved, however the two runs
  // happened to order them. Without tie-aware ranks the sort alone reports
  // one as having gained a place and the other as having lost one.
  const tiedBefore = [{ id: 'a', v: 10 }, { id: 'b', v: 10 }, { id: 'c', v: 5 }]
  const tiedAfter  = [{ id: 'b', v: 10 }, { id: 'a', v: 10 }, { id: 'c', v: 5 }]
  const t = rankMovement(tiedAfter, tiedBefore, 'v')
  assert.equal(t.get('a').delta, 0)
  assert.equal(t.get('b').delta, 0)
})

test('rankMovement: no prior board, and an entrant with no prior row', () => {
  assert.equal(rankMovement([{ id: 'a', v: 1 }], [], 'v').size, 0)
  const m = rankMovement([{ id: 'a', v: 1 }, { id: 'new', v: 0 }], [{ id: 'a', v: 1 }], 'v')
  assert.equal(m.has('new'), false)        // nothing to compare — no arrow, not a fall
})

// ── Recently happened ─────────────────────────────────────────────────────
test('clubCrossings: reports the DAY a rep first cleared a rung', () => {
  const ladder = [{ at: 100, name: '$100 Club' }, { at: 200, name: '$200 Club' }]
  const snapshots = [
    { day: '2026-12-01', rows: [{ id: 'a', name: 'Ann', v: 90 }] },
    { day: '2026-12-02', rows: [{ id: 'a', name: 'Ann', v: 150 }] },
    { day: '2026-12-03', rows: [{ id: 'a', name: 'Ann', v: 260 }] },
  ]
  const c = clubCrossings(snapshots, ladder, 'v')
  assert.deepEqual(c.map(x => [x.club.at, x.day]), [[100, '2026-12-02'], [200, '2026-12-03']])
  // a rep already in a club at the start of the window did not cross in it
  const already = [{ day: '2026-12-01', rows: [{ id: 'b', name: 'Bo', v: 150 }] },
                   { day: '2026-12-02', rows: [{ id: 'b', name: 'Bo', v: 160 }] }]
  assert.deepEqual(clubCrossings(already, ladder, 'v'), [])
  assert.deepEqual(clubCrossings([], ladder, 'v'), [])
  // two rungs cleared in one day are TWO crossings, not one
  const leap = [{ day: '2026-12-01', rows: [{ id: 'c', name: 'Cal', v: 0 }] },
                { day: '2026-12-02', rows: [{ id: 'c', name: 'Cal', v: 250 }] }]
  assert.deepEqual(clubCrossings(leap, ladder, 'v').map(x => x.club.at), [100, 200])
})

test('recentCloses: owner-credited, newest first, baseline not job price', () => {
  const users = new Map([['u1', { id: 'u1', name: 'Ann' }]])
  const deals = [
    { id: 'd1', setter_id: 'u1', baseline_revenue: 100, job_price: 999, sale_date: '2026-12-02', customer_name: 'Smith' },
    { id: 'd2', setter_id: 'u1', baseline_revenue: 200, job_price: 999, sale_date: '2026-12-05', customer_name: 'Jones' },
  ]
  const r = recentCloses(deals, users, { from: '2026-12-01', to: '2026-12-31', limit: 5 })
  assert.deepEqual(r.map(x => x.deal), ['Jones', 'Smith'])
  assert.equal(r[0].amount, 200)                      // baseline, never job_price
  assert.equal(r[0].name, 'Ann')
  // canceled and hidden never appear, like every other roll-up
  const skipped = recentCloses([
    { ...deals[0], status: 'Canceled' }, { ...deals[1], hidden: true },
  ], users, { from: '2026-12-01', to: '2026-12-31', limit: 5 })
  assert.deepEqual(skipped, [])
  // outside the range
  assert.deepEqual(recentCloses(deals, users, { from: '2027-01-01', to: '2027-01-31' }), [])
})

test('recentlyHappened merges, sorts newest first and caps', () => {
  const out = recentlyHappened({
    crossings: [{ id: 'a', name: 'Ann', club: { name: '$100 Club' }, day: '2026-12-02' }],
    passes:    [{ id: 'b', name: 'Bo', passed: 'Ann', day: '2026-12-04' }],
    closes:    [{ id: 'c', name: 'Cal', deal: 'Smith', amount: 100, day: '2026-12-06' }],
  }, 2)
  assert.deepEqual(out.map(e => e.kind), ['close', 'pass'])
  assert.equal(out.length, 2)
  assert.deepEqual(recentlyHappened({}, 4), [])       // control: nothing happened
})

// ── Never a bottom-N ──────────────────────────────────────────────────────
// Caught in the BROWSER, not by the assertions: the chasing group rendered
// in revenue order ($83,000 to go … $94,900 to go), which is a ranked
// bottom-ten wearing a friendly label. The spec's anti-goal is that nobody is
// ever shown a number telling them they are last, so the group comes back in
// NAME order and the engine — not the view — is what guarantees it.
test('splitStandings: the chasing group is NOT in revenue order', () => {
  const rows = [
    { id: 'a', name: 'Zoe',   revenue: 900 }, { id: 'b', name: 'Yan', revenue: 800 },
    { id: 'c', name: 'Xan',   revenue: 700 }, { id: 'd', name: 'Wes', revenue: 600 },
    { id: 'e', name: 'Vic',   revenue: 500 }, { id: 'f', name: 'Uma', revenue: 400 },
    { id: 'g', name: 'Tess',  revenue: 300 }, { id: 'h', name: 'Abe', revenue: 200 },
  ]
  const { ranked, chasing } = splitStandings(rows, [{ at: 1000, name: 'A' }], 'revenue')
  assert.equal(ranked.length, 5)                       // control: the floor still ranks five
  assert.deepEqual(chasing.map(r => r.name), ['Abe', 'Tess', 'Uma'])   // alphabetical
  // and emphatically NOT the revenue order, which would read as a bottom-three
  assert.notDeepEqual(chasing.map(r => r.name), ['Uma', 'Tess', 'Abe'])
  // the RANKED side is still strictly by the metric — only the tail is neutral
  assert.deepEqual(ranked.map(r => r.name), ['Zoe', 'Yan', 'Xan', 'Wes', 'Vic'])
})

// ── Fixes from the whole-branch review ────────────────────────────────────
test('clubLadder: a rung with no name gets one, it does not render blank', () => {
  // A nameless rung used to render an EMPTY gold chip and a gap line reading
  // "$22,600 to " with nothing after it. CLAUDE.md: never render a money line
  // whose only label is a dash.
  const l = clubLadder({ year: [{ at: 300000 }, { at: 25000, name: '  ' }, { at: 1500, name: 'Keep me' }] }, 'year')
  assert.deepEqual(l.map(r => r.name), ['Keep me', '$25k Club', '$300k Club'])
  assert.ok(l.every(r => r.name.trim().length > 0))
})

test('recentCloses: same-day sales tie-break by created_at, newest first', () => {
  const users = new Map([['u1', { id: 'u1', name: 'Ann' }]])
  const deals = [
    { id: 'a', setter_id: 'u1', baseline_revenue: 1, sale_date: '2026-12-05', created_at: '2026-12-05T09:00:00Z', customer_name: 'Early' },
    { id: 'b', setter_id: 'u1', baseline_revenue: 1, sale_date: '2026-12-05', created_at: '2026-12-05T17:00:00Z', customer_name: 'Late' },
  ]
  const r = recentCloses(deals, users, { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(r.map(x => x.deal), ['Late', 'Early'])
})

test('rankPasses: who overtook whom, and only near the top', () => {
  const snaps = [
    { day: '2026-12-01', rows: [{ id: 'a', name: 'Ann', v: 10 }, { id: 'b', name: 'Bob', v: 20 }] },
    { day: '2026-12-02', rows: [{ id: 'a', name: 'Ann', v: 30 }, { id: 'b', name: 'Bob', v: 20 }] },
  ]
  assert.deepEqual(rankPasses(snaps, 'v'), [{ id: 'a', name: 'Ann', passed: 'Bob', day: '2026-12-02' }])
  // control: nobody moved
  assert.deepEqual(rankPasses([snaps[0], snaps[0]], 'v'), [])
  assert.deepEqual(rankPasses([], 'v'), [])
  // DEEP IN THE TAIL IS NOT NEWS — and reporting it is the bottom-N again.
  const tail = (vals, day) => ({ day, rows: vals.map((v, i) => ({ id: 'r' + i, name: 'R' + i, v })) })
  const deep = rankPasses([tail([99, 98, 97, 96, 95, 94, 1, 2], '2026-12-01'),
                           tail([99, 98, 97, 96, 95, 94, 3, 2], '2026-12-02')], 'v')
  assert.deepEqual(deep, [])
})

test('recentlyHappened: a pass is its own kind, never mislabelled as a close', () => {
  const out = recentlyHappened({ passes: [{ id: 'b', name: 'Bo', passed: 'Ann', day: '2026-12-04' }] }, 4)
  assert.equal(out[0].kind, 'pass')
  assert.equal(out[0].who, 'Bo')
  assert.equal(out[0].what, 'Ann')
})

// ── Deactivated people are not entrants ──────────────────────────────────
//
// Per Keaton, on the live board: "Deactivated users should not be displayed in
// the new leaderboard and they are." Same rule the competitions already follow
// — someone who has left the company is not racing. Their DEALS still count
// everywhere money is counted; only their row on this board goes.

test('activeEntrants: a deactivated rep is not an entrant', () => {
  const rows = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bo' }]
  const users = { a: { id: 'a', active: true }, b: { id: 'b', active: false } }
  assert.deepEqual(activeEntrants(rows, users).map(r => r.id), ['a'])
  // control: with nobody deactivated the board is untouched, so the filter
  // cannot be passing by simply dropping the second row.
  const allOn = { a: { id: 'a', active: true }, b: { id: 'b', active: true } }
  assert.deepEqual(activeEntrants(rows, allOn).map(r => r.id), ['a', 'b'])
})

test('activeEntrants: active is only false when it says so', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  // undefined and null both mean "nobody has deactivated them" — a column that
  // has not been written must never remove a working rep from the board.
  const users = { a: { id: 'a' }, b: { id: 'b', active: null } }
  // `c` has no profile at all. Dropping them would make someone vanish with
  // nothing on screen explaining it; keeping them is the safe direction.
  assert.deepEqual(activeEntrants(rows, users).map(r => r.id), ['a', 'b', 'c'])
})

test('activeEntrants: takes a Map as well as an object', () => {
  const rows = [{ id: 'a' }, { id: 'b' }]
  const m = new Map([['a', { active: true }], ['b', { active: false }]])
  assert.deepEqual(activeEntrants(rows, m).map(r => r.id), ['a'])
})

test('recentCloses: a deactivated rep is not celebrated', () => {
  const deals = [{ id: 'd1', setter_id: 'b', baseline_revenue: 5000, sale_date: '2026-12-10' }]
  const on = { b: { id: 'b', name: 'Bo', active: true } }
  const off = { b: { id: 'b', name: 'Bo', active: false } }
  const w = { from: '2026-12-01', to: '2026-12-31', limit: 5 }
  // control first: the deal is genuinely inside the window and does report
  // while they are active, so the assertion below cannot pass vacuously.
  assert.equal(recentCloses(deals, on, w).length, 1)
  assert.equal(recentCloses(deals, off, w).length, 0)
})
