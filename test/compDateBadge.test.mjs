// The contest tile's date badge (Decision 7g).
//
// Keaton chose the DATES a contest runs over a days-left countdown: "1–31 Jan"
// says whether a contest is running or upcoming by itself, which removes the
// second meaning a bare countdown had to carry (compCountdown returns `left`
// OR `until` and nothing on the badge said which).
//
// The doc left ONE thing open: "a contest crossing the new year needs a year in
// the range — the format needs a rule for when." These tests are that rule.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compDateRange } from '../src/utils/competition.js'

const TODAY = '2027-01-15'

test('a range inside one month prints the month once', () => {
  assert.equal(compDateRange({ start_date: '2027-01-01', end_date: '2027-01-31' }, TODAY), '1–31 Jan')
})

test('a range across months in the current year names both months, no year', () => {
  assert.equal(compDateRange({ start_date: '2027-01-01', end_date: '2027-03-31' }, TODAY), '1 Jan–31 Mar')
})

test('THE OPEN RULE: a range crossing the new year carries a TWO-DIGIT year on BOTH ends', () => {
  // Without a year "1 Dec–31 Jan" reads as a range running backwards. Two
  // digits, not four: "20 Nov 2026–31 Jan 2027" CLIPPED in a 177px tile at
  // 390px (measured), and a clipped date is worse than a terse one.
  assert.equal(compDateRange({ start_date: '2026-12-01', end_date: '2027-01-31' }, TODAY), "1 Dec '26–31 Jan '27")
})

test('a contest wholly in another year carries that year once', () => {
  // control: the same range in the CURRENT year carries no year at all
  assert.equal(compDateRange({ start_date: '2026-03-01', end_date: '2026-03-31' }, TODAY), '1–31 Mar 2026')
  assert.equal(compDateRange({ start_date: '2027-03-01', end_date: '2027-03-31' }, TODAY), '1–31 Mar')
})

test('one day is printed once, not as a range of itself', () => {
  assert.equal(compDateRange({ start_date: '2027-02-09', end_date: '2027-02-09' }, TODAY), '9 Feb')
})

test('a missing or junk date is null, never a half range', () => {
  // A half-written badge ("1 Jan–") reads as a bug; the tile omits it instead.
  assert.equal(compDateRange({ start_date: '2027-01-01', end_date: '' }, TODAY), null)
  assert.equal(compDateRange({ start_date: '', end_date: '2027-01-31' }, TODAY), null)
  assert.equal(compDateRange({ start_date: '2027-02-31', end_date: '2027-03-01' }, TODAY), null)
  assert.equal(compDateRange(null, TODAY), null)
})

test('dates are parsed from the STRING, never new Date(iso)', () => {
  // new Date('2027-01-01') is UTC midnight and renders as 31 Dec west of
  // Greenwich — the bug class CLAUDE.md names. Arizona is UTC-7, so a naive
  // implementation prints the day before on both ends.
  assert.equal(compDateRange({ start_date: '2027-01-01', end_date: '2027-01-31' }, TODAY), '1–31 Jan')
  assert.equal(compDateRange({ start_date: '2027-06-01', end_date: '2027-06-30' }, TODAY), '1–30 Jun')
})
