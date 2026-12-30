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
