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
  assert.equal(periodOf('all'), 'year')             // all time reads the biggest ladder
  assert.equal(periodOf('custom'), 'year')          // a hand-picked range, same
  assert.equal(periodOf(undefined), 'year')         // control: never undefined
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
