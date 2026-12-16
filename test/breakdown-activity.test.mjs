// The Dashboard's team breakdown and its rep leaderboard each filter out
// people with "nothing in the window". The two tests LOOK the same and must
// not be merged: the breakdown carries a Set column and a Close ratio, so
// appointment activity is a real row there; every leaderboard column is
// deal-side, so the same rep would be a row of noughts.
//
// Found live: Jared Aguilar's team row read "3 reps" and listed two. The
// missing one was the lead, who had sat 2 appointments and closed none — a
// close ratio of "0% · 0 of 2 held", which is what a manager opens the
// breakdown to see. The drill table at team scope was already listing him, so
// two views of one team disagreed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { leaderboard } from '../src/utils/scorecard.js'

const DASH = readFileSync(new URL('../src/pages/Dashboard.jsx', import.meta.url), 'utf8')
const SCORE = readFileSync(new URL('../src/utils/scorecard.js', import.meta.url), 'utf8')

// The filter chain inside teamRepRows, isolated so a filter elsewhere in the
// file cannot satisfy these assertions by accident.
const teamRepRowsSrc = () => {
  const i = DASH.indexOf('const teamRepRows = (key) =>')
  assert.ok(i > 0, 'teamRepRows should still exist')
  return DASH.slice(i, i + 420)
}

test('the team breakdown counts appointment activity as activity', () => {
  const src = teamRepRowsSrc()
  assert.match(src, /r\.set\b/, 'a rep who booked appointments must keep their row')
  assert.match(src, /r\.ran\b/, 'a rep who SAT appointments must keep their row — the case found live')
  assert.match(src, /r\.closes\b/, 'a rep who closed must keep their row')
})

test('it still counts the deal-side activity it always did', () => {
  // The appointment fields were ADDED, not swapped in: a rep with revenue and
  // no appointments logged must not have been dropped by the fix.
  const src = teamRepRowsSrc()
  for (const f of ['r.deals', 'r.leadCloses', 'r.revenue', 'r.commission'])
    assert.ok(src.includes(f), `${f} must still keep a row`)
})

test('the LEADERBOARD stays deal-side, and that is not an oversight', () => {
  // Every column there is deal-side, so an appointment-only rep would render
  // as noughts. If someone "tidies up" the two filters into one shared rule,
  // this is what should stop them.
  const i = SCORE.indexOf('Someone with nothing in the window is noise')
  assert.ok(i > 0, 'the leaderboard filter should still carry its comment')
  const src = SCORE.slice(i, i + 260)
  assert.match(src, /r\.deals \|\| r\.leadCloses \|\| r\.revenue \|\| r\.commission/)
  assert.equal(/r\.set\b|r\.ran\b/.test(src), false,
    'the leaderboard must not gain appointment-only rows')
})

// ── Behaviour, not just source ────────────────────────────────────────────
const rep = (id, name, over = {}) => ({
  id, name, revenue: 0, deals: 0, selfGen: 0, setForOthers: 0, leadCloses: 0,
  leadRevenue: 0, totalRevenue: 0, commission: 0, set: 0, setRan: 0, ran: 0,
  closes: 0, ghost: false, ...over,
})
const perf = { teams: [{ key: 't1', label: 'Team One', rows: [
  rep('sold', 'Sold Something', { revenue: 1000, deals: 1, totalRevenue: 1000 }),
  rep('sat',  'Sat Two Closed None', { ran: 2 }),       // the Jared case
  rep('idle', 'Nothing At All'),
] }], offices: [] }

test('an appointment-only rep is kept OFF the leaderboard', () => {
  const names = leaderboard(perf, { level: 'company' }, { isAdmin: true }).map(r => r.name)
  assert.deepEqual(names, ['Sold Something'])
})

test('…and so is a rep with nothing at all — the control', () => {
  // Without this, the test above would pass just as well if the leaderboard
  // filtered on nothing but a truthy row.
  const names = leaderboard(perf, { level: 'team', key: 't1' }, { isAdmin: true }).map(r => r.name)
  assert.equal(names.includes('Nothing At All'), false)
  assert.equal(names.includes('Sat Two Closed None'), false)
})
