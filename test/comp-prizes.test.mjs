// Prizes by place (Decision 7f, migration 069).
//
// `competitions.prize` (064) is ONE line, so today 2nd place is worth nothing.
// Per Keaton: a prize per finishing place, plus a line for LAST place — he
// already runs contests that way ("loser buys lunch"). The reason it matters is
// the gap line: "$3,100 behind 2nd" only means something when 2nd is worth
// something.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  compPrizes, hasPlacePrizes, prizeForRank, placeLabel, prizeBoundaryTies,
} from '../src/utils/competition.js'

const P = (prizes) => ({ prizes })
const THREE = P([
  { place: 1, prize: 'Steak dinner' },
  { place: 2, prize: 'Half-day Friday' },
  { place: 'last', prize: 'Buys lunch' },
])

// ── Reading the column ───────────────────────────────────────────────────

test('places come back ascending whatever order the column holds', () => {
  const out = compPrizes(P([{ place: 3, prize: 'C' }, { place: 1, prize: 'A' }, { place: 2, prize: 'B' }]))
  assert.deepEqual(out.places.map(p => p.place), [1, 2, 3])
  assert.equal(out.last, null)
})

test('a place with NO prize is not a prize', () => {
  // A blank row is what a half-filled editor looks like; "2nd — " reads as a bug.
  const out = compPrizes(P([{ place: 1, prize: 'A' }, { place: 2, prize: '   ' }, { place: 3 }]))
  assert.deepEqual(out.places.map(p => p.place), [1])
  // control: fill it in and it counts
  assert.equal(compPrizes(P([{ place: 2, prize: 'B' }])).places.length, 1)
})

test('junk places are dropped, and a duplicate keeps the first', () => {
  const out = compPrizes(P([
    { place: 0, prize: 'nope' }, { place: -2, prize: 'nope' }, { place: 1.5, prize: 'nope' },
    { place: 'banana', prize: 'nope' }, { place: 2, prize: 'first' }, { place: 2, prize: 'second' },
  ]))
  assert.deepEqual(out.places, [{ place: 2, prize: 'first' }])
})

test('the last-place line is read however it is spelled, and only once', () => {
  for (const k of ['last', 'Last', 'LAST', 'last_place']) {
    assert.equal(compPrizes(P([{ place: k, prize: 'Lunch' }])).last.prize, 'Lunch')
  }
  assert.equal(compPrizes(P([{ place: 'last', prize: 'A' }, { place: 'last', prize: 'B' }])).last.prize, 'A')
})

test('a contest with no prizes set reports none — existing contests unchanged', () => {
  for (const c of [{}, P([]), P(null), P('nonsense'), { prizes: [{ place: 1, prize: '' }] }]) {
    assert.equal(hasPlacePrizes(c), false)
  }
  assert.equal(hasPlacePrizes(THREE), true)   // control
})

// ── Who is in line for what ──────────────────────────────────────────────

test('a rank earns its own place', () => {
  assert.equal(prizeForRank(1, 8, THREE).prize, 'Steak dinner')
  assert.equal(prizeForRank(2, 8, THREE).prize, 'Half-day Friday')
  assert.equal(prizeForRank(3, 8, THREE), null)     // nothing set for 3rd
})

test('LAST place goes to the bottom of the board', () => {
  const p = prizeForRank(8, 8, THREE)
  assert.equal(p.prize, 'Buys lunch')
  assert.equal(p.isLast, true)
  // control: 7th of 8 is not last
  assert.equal(prizeForRank(7, 8, THREE), null)
})

test('LAST PLACE NEEDS SOMEBODY TO BE BEHIND — a field of one is not last', () => {
  // SHARPENED after passing a mutation: asserting on THREE proved nothing,
  // because its 1st-place prize returns before the last-place line is ever
  // reached, so dropping the `total >= 2` guard changed nothing. The rule only
  // shows with a table that has a last line and NOTHING for 1st.
  const lastOnly = P([{ place: 'last', prize: 'Buys lunch' }])
  assert.equal(prizeForRank(1, 1, lastOnly), null, 'a lone entrant came last')
  // control: a second entrant and the bottom of the board is last again
  assert.equal(prizeForRank(2, 2, lastOnly).prize, 'Buys lunch')

  const p = prizeForRank(1, 1, THREE)
  assert.equal(p.prize, 'Steak dinner')
  assert.ok(!p.isLast)
  // control: add a second entrant and last place exists again. Uses a table
  // with no 2nd-place line, since a place prize outranks it (next test).
  const firstAndLast = P([{ place: 1, prize: 'Steak dinner' }, { place: 'last', prize: 'Buys lunch' }])
  assert.equal(prizeForRank(2, 2, firstAndLast).prize, 'Buys lunch')
  assert.equal(prizeForRank(1, 1, firstAndLast).prize, 'Steak dinner')
})

test('where a place prize reaches the bottom, the PLACE wins over last', () => {
  // Being paid for coming 2nd AND for coming last in a field of two is a
  // contradiction; the place is the more specific statement.
  assert.equal(prizeForRank(2, 2, P([
    { place: 2, prize: 'Half-day Friday' }, { place: 'last', prize: 'Buys lunch' },
  ])).prize, 'Half-day Friday')
})

test('a junk rank is nobody', () => {
  for (const r of [0, -1, 1.5, null, undefined, 'x']) assert.equal(prizeForRank(r, 8, THREE), null)
})

// ── How a place reads ────────────────────────────────────────────────────

test('ordinals, including the teens', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(placeLabel),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th'])
  assert.equal(placeLabel('last'), 'Last')
  assert.equal(placeLabel(0), '')
})

// ── Ties that straddle a prize boundary ──────────────────────────────────

const rows = (...scores) => scores.map((score, i) => ({ id: `u${i}`, name: `R${i}`, score, rank: i + 1 }))

test('A TIE ACROSS A PRIZE BOUNDARY IS NAMED, never resolved by row order', () => {
  // Ann and Ben both on 9000: the board puts one 1st and one 2nd purely by
  // `participant_ids` order, so awarding the steak dinner on that basis is
  // arbitrary. An admin decides; the board says so.
  const ties = prizeBoundaryTies(rows(9000, 9000, 4000), THREE)
  assert.equal(ties.length, 1)
  assert.deepEqual(ties[0].places, [1, 2])
  assert.deepEqual(ties[0].names, ['R0', 'R1'])
})

test('a tie where both sides are in line for the SAME thing is not flagged', () => {
  // 4th and 5th of 8 are both worth nothing — there is nothing to decide.
  assert.deepEqual(prizeBoundaryTies(rows(9000, 7000, 5000, 3000, 3000, 2000, 1000, 500), THREE), [])
  // control: move the tie onto the boundary and it IS flagged
  assert.equal(prizeBoundaryTies(rows(9000, 9000, 5000, 3000, 2000, 2000, 1000, 500), THREE).length, 1)
})

test('no prize table means nothing to straddle', () => {
  assert.deepEqual(prizeBoundaryTies(rows(9000, 9000), { prizes: [] }), [])
})

test('a tie at the BOTTOM straddles the last-place line', () => {
  const ties = prizeBoundaryTies(rows(9000, 5000, 1000, 1000), THREE)
  assert.equal(ties.length, 1)
  assert.deepEqual(ties[0].places, [3, 4])    // 3rd wins nothing, 4th buys lunch
})

test('A TIE AT ZERO IS NOT A DISPUTE WHILE THE CONTEST IS RUNNING', () => {
  // Week one of every contest: everybody on nothing, so the bottom of the
  // board is one big tie straddling the last-place line. Real case from demo —
  // four reps on 0 spanning 3rd through 6th.
  const live = { ...THREE, start_date: '2027-01-01', end_date: '2027-12-31' }
  const board = rows(10400, 5000, 0, 0, 0, 0)
  assert.deepEqual(prizeBoundaryTies(board, live, '2027-06-01'), [])
  // control: the same board once the contest is over IS a real unresolved
  // payout, and is reported
  const done = { ...THREE, start_date: '2027-01-01', end_date: '2027-01-31' }
  assert.equal(prizeBoundaryTies(board, done, '2027-06-01').length, 1)
  // control: a NON-zero tie is reported while running
  assert.equal(prizeBoundaryTies(rows(9000, 9000, 1000), live, '2027-06-01').length, 1)
})
