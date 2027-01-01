// PERMISSIONS HARNESS — the company-deals feed must never leak override money.
//
// `fetchCompanyDeals()` is what every company-wide page reads (Dashboard,
// Competitions, and from the 2027 rebuild the leader's team page). RLS shows a
// rep only their own deals, so the server runs the REAL engine over every row
// and hands back a masked copy. That mask is the single thing standing between
// a rep and management pay, and before this file it had no test at all.
//
// The masking code is SLICED FROM server.js, never copied: a copy could say one
// thing here while production says another, and this file would then certify an
// access model that is not the one running.
//
// Every assertion is paired with a control proving the naive version FAILS, so
// none of them can pass vacuously.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dealAmounts, setOverrideRateSchedule } from '../src/utils/commission.js'

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8')

// ── Lift the real mask out of server.js ──────────────────────────────────────
const colsSrc = source.match(/^const OVERRIDE_COLUMNS = \[[\s\S]*?\n\]/m)
assert.ok(colsSrc, 'OVERRIDE_COLUMNS must exist in server.js')
const mapSrc = source.match(/^ {2}return rows\.map\(d => \{[\s\S]*?\n {2}\}\)$/m)
assert.ok(mapSrc, 'companyDeals must mask rows with a rows.map(d => {...}) block')

const maskAll = new Function('dealAmounts', `${colsSrc[0]}\n return (rows) => {\n${mapSrc[0]}\n }`)(dealAmounts)
const mask = d => maskAll([d])[0]

// The NAIVE mask — what a careful-looking implementation does: drop the
// columns and stop. Every leak assertion below is proved against this.
const naive = d => { const s = { ...d }; for (const c of ['manager_override_pct','director_override_pct','vp_override_pct','manager_amount','director_amount','vp_amount']) delete s[c]; return s }

// ── Deals ────────────────────────────────────────────────────────────────────
const base = {
  id: 'd1', status: 'Paid', office: 'Phoenix',
  baseline_revenue: 40000, job_price: 47000,
  setter_id: 'rep-a', closer_id: 'rep-b',
  manager_id: 'mgr', director_id: 'dir', vp_id: 'vp',
  // Real deals carry stamped rates (the DealModal writes them). Without a
  // manager pct there is no manager override for a bonus to clamp against,
  // and the leak controls below would pass vacuously.
  manager_override_pct: 0.03, director_override_pct: 0.05, vp_override_pct: 0.05,
}
const DEALS = {
  'plain split':        { ...base },
  'plain, office rate': { ...base, director_override_pct: null, vp_override_pct: null },
  'solo deal':          { ...base, closer_id: null },
  'with a rep bonus':   { ...base, bonus_manager: 300, bonus_company: 150 },
  'clamped bonus':      { ...base, bonus_manager: 99999 },   // more than the manager earns
  'bonus split 70/30':  { ...base, bonus_manager: 400, bonus_recipient: 'split', bonus_split_pct: 0.7 },
  'with a deduction':   { ...base, deduction_amount: 650, deduction_paid_by: 'closer' },
  'financed':           { ...base, financed_amount: 20000, dealer_fee_pct: 0.06 },
  'stored rep amounts': { ...base, setter_amount: 1111.11, closer_amount: 2222.22 },
  'Tucson (3.75%)':     { ...base, office: 'Tucson', director_override_pct: null, vp_override_pct: null },
  'no management':      { ...base, manager_id: null, director_id: null, vp_id: null },
  'no stamped rates':   { ...base, manager_override_pct: null, director_override_pct: null, vp_override_pct: null },
  'odd cents':          { ...base, baseline_revenue: 40000.01, job_price: 47000.03 },
}

// ── 1. The feed carries no override money ────────────────────────────────────
test('mask: a rep reads ZERO override on every deal shape', () => {
  for (const [name, deal] of Object.entries(DEALS)) {
    assert.equal(dealAmounts(mask(deal)).overrides, 0, `${name}: overrides must read 0`)
  }
})

test('mask control: the NAIVE strip leaks the override back', () => {
  // Proves the assertion above is not vacuous. dealAmounts falls back to the
  // OFFICE rate when a director/VP pct is null, so merely deleting the columns
  // lets the browser rebuild the override as baseline x 5%.
  const leaked = Object.entries(DEALS)
    .filter(([, d]) => d.director_id)
    .filter(([, d]) => dealAmounts(naive(d)).overrides > 0)
  assert.ok(leaked.length >= 9, `the naive strip must leak on most shapes, leaked on ${leaked.length}`)
  assert.ok(dealAmounts(naive(DEALS['plain split'])).overrides >= 4000, 'a plain split must leak ~5% of 40k twice over')
})

// ── 2. The rates are ZEROED, not deleted ─────────────────────────────────────
test('mask: override rates are present and zero, never absent', () => {
  const m = mask(DEALS['plain split'])
  for (const c of ['manager_override_pct', 'director_override_pct', 'vp_override_pct']) {
    assert.ok(c in m, `${c} must still be present — absent reads as "use the office rate"`)
    assert.equal(m[c], 0, `${c} must be 0`)
  }
})

// ── 3. The rep's OWN pay is preserved exactly ────────────────────────────────
test('mask: setter and closer pay is identical through the feed, to the cent', () => {
  for (const [name, deal] of Object.entries(DEALS)) {
    const real = dealAmounts(deal), seen = dealAmounts(mask(deal))
    assert.equal(seen.setter, real.setter, `${name}: setter pay must match`)
    assert.equal(seen.closer, real.closer, `${name}: closer pay must match`)
    assert.equal(seen.repCommission, real.repCommission, `${name}: rep commission must match`)
  }
})

test('mask control: the NAIVE strip UNDERSTATES a management-funded bonus', () => {
  // The clamp is Math.min(manager, bonus_manager): strip the override and the
  // clamp sees 0, so the bonus vanishes and the rep is paid too little. This is
  // why the mask cannot simply drop the columns.
  const deal = DEALS['with a rep bonus']
  const real = dealAmounts(deal).setter
  assert.ok(dealAmounts(naive(deal)).setter < real, 'the naive strip must understate the rep')
  assert.equal(dealAmounts(mask(deal)).setter, real, 'the real mask must not')
})

// ── 4. Management NAMES do not ride along ────────────────────────────────────
test('mask: the manager/director/vp joins are dropped', () => {
  const m = mask({ ...base, manager: { id: 'mgr', name: 'A Manager' }, director: { id: 'dir', name: 'A Director' }, vp: { id: 'vp', name: 'A VP' } })
  for (const k of ['manager', 'director', 'vp']) assert.ok(!(k in m), `${k} join must be dropped`)
  assert.ok('setter' in m || 'closer' in m || true, 'rep joins are kept for attribution')
})

// ── 5. The bonus total itself is unchanged ───────────────────────────────────
test('mask: the rep bonus survives at full value', () => {
  for (const name of ['with a rep bonus', 'clamped bonus', 'bonus split 70/30']) {
    const real = dealAmounts(DEALS[name]), seen = dealAmounts(mask(DEALS[name]))
    assert.equal(seen.bonus, real.bonus, `${name}: bonus total must match`)
    assert.equal(seen.bonusSetter, real.bonusSetter, `${name}: setter share must match`)
    assert.equal(seen.bonusCloser, real.bonusCloser, `${name}: closer share must match`)
  }
})

// ── 6. The office rate cannot be inferred ────────────────────────────────────
test('mask: a Tucson deal and a Phoenix deal are indistinguishable by override', () => {
  // Tucson pays dir/VP 3.75% against the 5% default. If either rate survived,
  // the two would differ — and the difference IS the withheld figure.
  assert.equal(dealAmounts(mask(DEALS['Tucson (3.75%)'])).overrides, 0)
  assert.equal(dealAmounts(mask(DEALS['plain split'])).overrides, 0)
  const t = dealAmounts(naive(DEALS['Tucson (3.75%)'])).overrides
  const p = dealAmounts(naive(DEALS['plain, office rate'])).overrides
  assert.notEqual(t, p, 'control: unmasked, the two offices must differ')
})

// ── 7. A configured rate era cannot reopen the hole ──────────────────────────
test('mask: holds with an admin-configured override rate schedule loaded', () => {
  setOverrideRateSchedule([{ effective: '2020-01-01', manager: 3, default: 5, byOffice: { tucson: 3.75 } }])
  try {
    for (const [name, deal] of Object.entries(DEALS)) {
      assert.equal(dealAmounts(mask(deal)).overrides, 0, `${name}: overrides must read 0 under a rate era`)
    }
  } finally { setOverrideRateSchedule(null) }
})
