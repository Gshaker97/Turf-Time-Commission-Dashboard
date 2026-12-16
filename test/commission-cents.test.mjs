// Money is paid in whole cents, and the parts must add to the whole.
//
// The engine used to round NOWHERE: amounts stayed raw floats and `fmt` rounded
// only at display, so a 50/50 split of a pool with odd cents showed each half
// rounded up against a whole that was a cent less ($3,500.01 + $3,500.01 over a
// $7,000.01 pool). Keaton reported it as "many commissions pulling 1 cent off",
// recently — because a WHOLE-DOLLAR price cannot produce a fractional cent. Every
// demo deal is whole dollars, which is why the whole suite passed through it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dealAmounts, cents, fmt } from '../src/utils/commission.js'

const money = (s) => Number(String(s).replace(/[$,]/g, ''))
const MONEY_FIELDS = ['setter', 'closer', 'manager', 'director', 'vp',
  'repCommission', 'overrides', 'totalCommission', 'deduction', 'dealerFee',
  'bonus', 'bonusSetter', 'bonusCloser']
const isWholeCents = (v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6

const crew = { setter_id: 'a', closer_id: 'b', manager_id: 'm', director_id: 'd', vp_id: 'v',
  manager_override_pct: 0.03, director_override_pct: 0.0375, vp_override_pct: 0.0375 }

test('the reported case: a pool with odd cents splits without inventing one', () => {
  const a = dealAmounts({ ...crew, baseline_revenue: 30000, job_price: 37000.01 })
  assert.equal(money(fmt(a.setter)) + money(fmt(a.closer)), money(fmt(a.repCommission)))
  assert.equal(a.setter + a.closer, a.repCommission)
  // The odd cent lands on the FIRST share, as the deduction split already did.
  assert.equal(a.setter, 3500.01)
  assert.equal(a.closer, 3500.00)
})

test('a whole-dollar deal is untouched — the control', () => {
  // If this moves, the fix changed ordinary money rather than only the drift.
  const a = dealAmounts({ ...crew, baseline_revenue: 30000, job_price: 37000 })
  assert.equal(a.setter, 3500)
  assert.equal(a.closer, 3500)
  assert.equal(a.repCommission, 7000)
})

test('every money field the engine returns is a whole number of cents', () => {
  const deals = [
    { ...crew, baseline_revenue: 43075.33, job_price: 46000 },
    { ...crew, baseline_revenue: 28231.13, job_price: 31000 },
    { ...crew, baseline_revenue: 22567.87, job_price: 27999.99, setter_split_pct: 0.6 },
    { ...crew, baseline_revenue: 18002.31, job_price: 20000, financed_amount: 15000, dealer_fee_pct: 0.0599 },
    { ...crew, baseline_revenue: 30000.07, job_price: 37000.03, deduction_amount: 333.33, deduction_paid_by: 'split' },
    { ...crew, baseline_revenue: 30000, job_price: 37000.01, bonus_company: 100.01, bonus_recipient: 'split' },
  ]
  for (const d of deals) {
    const a = dealAmounts(d)
    for (const f of MONEY_FIELDS)
      assert.ok(isWholeCents(a[f]), `${f} is ${a[f]} on baseline ${d.baseline_revenue}`)
    // `computed` is part of the return too — dealAudit reads it, and it is the
    // only place the raw per-role figures surface. Without this the rounding on
    // the override lines is unobservable, because the bonus pull re-rounds
    // manager/director/vp a few lines later and a mutation there passed.
    for (const f of ['setter', 'closer', 'manager', 'director', 'vp'])
      assert.ok(isWholeCents(a.computed[f]), `computed.${f} is ${a.computed[f]} on baseline ${d.baseline_revenue}`)
  }
})

test('the two rep shares always add back to the pool, across many odd prices', () => {
  // A deterministic sweep rather than a handful of cases: the invariant is what
  // matters, and a fixed set only ever pins the prices someone thought of.
  let seed = 7
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  for (let i = 0; i < 400; i++) {
    const baseline = cents(10000 + next() * 90000)
    const pool = cents(next() * 12000)
    const split = [null, 0.5, 0.6, 1 / 3, 0.25][i % 5]
    const a = dealAmounts({ ...crew, baseline_revenue: baseline, job_price: cents(baseline + pool), setter_split_pct: split })
    assert.equal(cents(a.setter + a.closer), a.repCommission, `pool ${pool} split ${split}`)
    assert.equal(cents(a.manager + a.director + a.vp), a.overrides)
    assert.equal(cents(a.repCommission + a.overrides), a.totalCommission)
    assert.ok(isWholeCents(a.setter) && isWholeCents(a.closer))
  }
})

test('a deduction split adds back to the deduction', () => {
  const a = dealAmounts({ ...crew, baseline_revenue: 30000, job_price: 37000,
    deduction_amount: 333.33, deduction_paid_by: 'split' })
  // Both shares are whole cents and the pool less the deduction is what is paid.
  assert.ok(isWholeCents(a.setter) && isWholeCents(a.closer))
  assert.equal(cents(a.setter + a.closer), cents(7000 - 333.33))
})

test('a split bonus adds back to the bonus', () => {
  const a = dealAmounts({ ...crew, baseline_revenue: 30000, job_price: 37000,
    bonus_company: 100.01, bonus_recipient: 'split' })
  assert.equal(cents(a.bonusSetter + a.bonusCloser), a.bonus)
  assert.equal(a.bonus, 100.01)
})

test('a NEGATIVE pool rounds away from zero — half a cent owed is a cent owed', () => {
  // Math.round(-0.5) is -0, which would quietly forgive the half cent. A job
  // sold below baseline is a real debt the rep eats.
  assert.equal(cents(-0.005), -0.01)
  assert.equal(cents(0.005), 0.01)
  const a = dealAmounts({ ...crew, baseline_revenue: 30000, job_price: 29999.99 })
  assert.equal(cents(a.setter + a.closer), a.repCommission)
  assert.ok(a.repCommission < 0, 'a below-baseline job still pays negative')
})

test('cents() survives the binary-representation trap', () => {
  // 1.005 is stored as 1.00499999…, so Math.round(1.005 * 100) is 100 — the
  // classic money bug. A person writing the cheque writes 1.01.
  assert.equal(cents(1.005), 1.01)
  assert.equal(cents(3500.005), 3500.01)
  assert.equal(cents(2716.065), 2716.07)
  assert.equal(cents(0), 0)
  assert.equal(cents(null), 0)
  assert.equal(cents('12.344'), 12.34)
})

test('a stored *_amount is respected, and lands on the cent', () => {
  const a = dealAmounts({ ...crew, baseline_revenue: 30000, job_price: 37000,
    setter_amount: 1234.567, closer_amount: 10 })
  assert.equal(a.setter, 1234.57)
  assert.equal(a.closer, 10)
  assert.equal(a.repCommission, 1244.57)
})
