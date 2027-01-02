// Decision 4 — "Next check · estimated" on My Card.
//
// Keaton asked for the figure, for the American spelling, and for the hedge:
// he verifies and approves pay before it goes out, so the card must not state
// it as fact. No deduction on it, per the same note.
//
// The rule lives in ONE place because the Commissions page already computes
// an upcoming payday, and a second answer to "which deals ride on the next
// run" is the fault this codebase has paid for repeatedly.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { payableAhead, nextPaycheck } from '../src/utils/paycheck.js'

const comm = readFileSync(new URL('../src/pages/Commissions.jsx', import.meta.url), 'utf8')
const home = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8')

const TODAY = '2027-01-02'
const deal = (o) => ({ status: 'Pay Finalized', ...o })
const amt = (d) => Number(d.amount) || 0

// ── WHICH DEALS RIDE ON AN UPCOMING RUN ──────────────────────────────────

test('a deal counts when its pay date is today or later', () => {
  assert.equal(payableAhead(deal({ pay_date: TODAY }), TODAY), true, 'today IS the next check')
  assert.equal(payableAhead(deal({ pay_date: '2027-01-09' }), TODAY), true)
  assert.equal(payableAhead(deal({ pay_date: '2026-12-26' }), TODAY), false, 'already gone out')
  assert.equal(payableAhead(deal({ pay_date: null }), TODAY), false, 'no run to ride on')
})

test('a SALES ISSUE deal is not payable, whatever its date says', () => {
  // The status exists for a job in dispute. Counting it would promise a rep
  // money the run will not pay, which is worse than showing nothing.
  assert.equal(payableAhead(deal({ pay_date: '2027-01-09', status: 'Sales Issue' }), TODAY), false)
  // Control: the same deal in any other status does count, including Paid —
  // a deal marked paid ahead of the run is still on that run.
  for (const status of ['Pay Finalized', 'Paid', 'Pending Install', 'Deal Review']) {
    assert.equal(payableAhead(deal({ pay_date: '2027-01-09', status }), TODAY), true, status)
  }
})

// ── THE NEXT CHECK ───────────────────────────────────────────────────────

test('the next check is the SOONEST run, not a total of everything ahead', () => {
  const deals = [
    deal({ pay_date: '2027-01-09', amount: 1000 }),
    deal({ pay_date: '2027-01-09', amount: 500 }),
    deal({ pay_date: '2027-01-16', amount: 9000 }),   // a later run, not this check
    deal({ pay_date: '2026-12-19', amount: 7000 }),   // already paid out
  ]
  const p = nextPaycheck(deals, TODAY, amt)
  assert.equal(p.date, '2027-01-09')
  assert.equal(p.total, 1500, 'only the deals on that date')
  assert.equal(p.count, 2)
})

test('a zero-dollar share still puts the deal on the check', () => {
  // A rep can be the setter on a deal whose pool went to the closer. The
  // count is "deals on this run", not "deals that paid me something" — and a
  // count that silently drops one makes the figure impossible to check
  // against the run.
  const p = nextPaycheck([
    deal({ pay_date: '2027-01-09', amount: 0 }),
    deal({ pay_date: '2027-01-09', amount: 250 }),
  ], TODAY, amt)
  assert.equal(p.count, 2)
  assert.equal(p.total, 250)
})

test('nothing ahead returns a null date rather than a $0 check', () => {
  // "$0.00 on —" reads as a broken figure; no check at all is the honest
  // answer, and the card renders nothing.
  for (const deals of [[], [deal({ pay_date: '2026-12-19', amount: 900 })], [deal({ pay_date: null })]]) {
    const p = nextPaycheck(deals, TODAY, amt)
    assert.equal(p.date, null)
    assert.equal(p.total, 0)
    assert.equal(p.count, 0)
  }
  // Control: one payable deal and it is no longer null.
  assert.equal(nextPaycheck([deal({ pay_date: '2027-01-09', amount: 1 })], TODAY, amt).date, '2027-01-09')
})

test('A NEGATIVE SHARE IS NOT DROPPED', () => {
  // A job sold below baseline gives a negative rep pool, and the engine
  // returns it as owed. Clamping it here would overstate the check.
  const p = nextPaycheck([
    deal({ pay_date: '2027-01-09', amount: 800 }),
    deal({ pay_date: '2027-01-09', amount: -300 }),
  ], TODAY, amt)
  assert.equal(p.total, 500)
  assert.equal(p.count, 2)
})

// ── ONE RULE, NOT TWO ────────────────────────────────────────────────────

test('the Commissions page uses the SAME eligibility predicate', () => {
  // It had its own inline expression — `!d.pay_date || d.pay_date < today ||
  // d.status === ISSUE`. Two copies of "is this on the next run" is how My
  // Card and the Commissions page come to disagree about the same cheque.
  assert.match(comm, /payableAhead/, 'Commissions imports the shared rule')
  assert.ok(!/d\.pay_date < today \|\| d\.status === ISSUE/.test(comm),
    'the inline copy is gone')
})

// COMMENTS ARE STRIPPED BEFORE THE "is the word there" CHECK. The first
// version of this guard matched the block's OWN comment, which quotes
// `"Next check · estimated"` verbatim — so removing the hedge from the
// rendered label left it green. Same trap as the club prize and the removed
// Appointments paragraph; the fix is the same, and the comment is asserted
// separately so the strip cannot make it pass for the opposite reason.
const noComments = (src) => src
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

test('My Card says ESTIMATED, and shows no deduction', () => {
  // Per Keaton, both. The label carries the hedge, so there is no sub-line.
  const code = noComments(home)
  const m = code.match(/Next check[\s\S]{0,120}/)
  assert.ok(m, 'the block exists in the RENDERED markup, not only in a comment')
  assert.match(m[0], /estimated/i, 'the hedge is on the label')
  // …and the reasoning really is written down, so the strip above is not
  // quietly hiding a file that never explained itself.
  assert.match(home, /verifies and approves pay/, 'the why survives as a comment')
  // The figure comes from the shared helper rather than a third computation.
  assert.match(home, /nextPaycheck\(/)
  // No adjustments reach it: a deduction is an adjustment, and Keaton asked
  // for none on this card.
  assert.ok(!/nextPaycheck\([^)]*adjust/i.test(home), 'no adjustments fed in')
})
