// The milestone (Decision 7i) — and the revenue club Keaton asked for on My
// Card ("I think their revenue club should definitely be added though").
//
// `clubCrossings` has always DETECTED every club crossing — it feeds the
// Dashboard's "recently happened" strip — and the person who crossed was never
// told. The moment names WHAT IS NEXT, which turns a milestone into momentum
// rather than a full stop.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clubProgress, clubLadder } from '../src/utils/standings.js'

const LADDER = clubLadder({ year: [
  { at: 100000, name: '$100k Club' },
  { at: 250000, name: '$250k Club' },
  { at: 500000, name: '$500k Club' },
] }, 'year')

test('below the first rung: no club, and the first one is what is next', () => {
  const p = clubProgress(40000, LADDER)
  assert.equal(p.club, null)
  assert.equal(p.next.name, '$100k Club')
  assert.equal(p.toGo, 60000)
  assert.equal(p.complete, false)
  // control: clear it and they are in it
  assert.equal(clubProgress(100000, LADDER).club.name, '$100k Club')
})

test('the club is the HIGHEST cleared, never a count', () => {
  // A club is an identity, not an inventory — you would never say "you're in
  // 2 clubs". That is what separates it from the prize locker.
  const p = clubProgress(260000, LADDER)
  assert.equal(p.club.name, '$250k Club')
  assert.equal(p.next.name, '$500k Club')
})

test('hitting the number is hitting it', () => {
  assert.equal(clubProgress(250000, LADDER).club.name, '$250k Club')
  // control: a dollar short and it is the rung below
  assert.equal(clubProgress(249999, LADDER).club.name, '$100k Club')
})

test('THE CLIMB IS FROM THE RUNG BELOW, never across the whole ladder', () => {
  // Measured against the full ladder the bar barely moves near the top, which
  // is exactly where the clubs worth chasing are. Same rule lockerProgress has.
  // 175k is halfway from 100k to 250k...
  assert.equal(clubProgress(175000, LADDER).pct, 0.5)
  // ...and is only 35% of the way up the whole ladder, which is what the bar
  // would have read instead.
  assert.notEqual(clubProgress(175000, LADDER).pct, 175000 / 500000)
  // below the first rung the floor is zero
  assert.equal(clubProgress(50000, LADDER).pct, 0.5)
})

test('the top of the ladder is complete, with nothing left to chase', () => {
  const p = clubProgress(600000, LADDER)
  assert.equal(p.club.name, '$500k Club')
  assert.equal(p.next, null)
  assert.equal(p.toGo, null)
  assert.equal(p.pct, 1)
  assert.equal(p.complete, true)
})

test('AN EMPTY LADDER IS NEVER COMPLETE', () => {
  // A ladder nobody has configured has not been cleared — the same rule
  // lockerProgress follows, so a card cannot congratulate someone for a
  // contest that does not exist.
  for (const l of [[], null, undefined]) {
    const p = clubProgress(999999, l)
    assert.equal(p.complete, false, 'an unconfigured ladder read as cleared')
    assert.equal(p.club, null)
    assert.equal(p.next, null)
  }
  // control: a real ladder at the same figure IS complete
  assert.equal(clubProgress(999999, LADDER).complete, true)
})

test('junk reads as zero, never as a club', () => {
  for (const v of [null, undefined, NaN, 'x']) {
    const p = clubProgress(v, LADDER)
    assert.equal(p.club, null)
    assert.equal(p.next.name, '$100k Club')
  }
})

test('the ladder is read through clubLadder, so order is never trusted', () => {
  const messy = clubLadder({ year: [
    { at: 500000, name: 'C' }, { at: 100000, name: 'A' }, { at: 250000, name: 'B' },
    { at: 0, name: 'junk' }, { at: 'x', name: 'junk' },
  ] }, 'year')
  assert.deepEqual(messy.map(r => r.name), ['A', 'B', 'C'])
  assert.equal(clubProgress(260000, messy).club.name, 'B')
})
