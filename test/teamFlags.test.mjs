// THE TEAM PAGE'S THREE FLAGS — 😴 gone quiet, 📉 sliding, 🏆 record.
//
// Per Keaton: icons are BARE on the row and explained only on expand, in "one
// line of fact with a number in it", never a paragraph — "I dont want the red
// description." Each line is one comparison against data already held: there
// is no rules engine and no generated prose.
import test from 'node:test'
import assert from 'node:assert/strict'
import { teamFlags, QUIET_DAYS, SLIDE_FLOOR } from '../src/utils/teamFlags.js'

const deal = (sale_date, baseline_revenue, setter_id = 'r1') =>
  ({ id: sale_date + baseline_revenue, sale_date, baseline_revenue, setter_id, status: 'Paid' })
const BASE = { repId: 'r1', todayISO: '2027-01-15', deals: [] }

test('no flags for a rep with nothing to say', () => {
  assert.deepEqual(teamFlags({ ...BASE, deals: [deal('2027-01-10', 9000)] }), [])
})

// ── 😴 gone quiet ───────────────────────────────────────────────────────────
test('quiet names the number of days, counted from their last sale', () => {
  const f = teamFlags({ ...BASE, deals: [deal('2026-12-01', 9000)] })
  const quiet = f.find(x => x.key === 'quiet')
  assert.ok(quiet, 'must flag')
  assert.equal(quiet.line, 'No sale in 45 days')
})

test('a rep who sold recently is not quiet', () => {
  const recent = new Date(Date.UTC(2027, 0, 15 - (QUIET_DAYS - 1))).toISOString().slice(0, 10)
  assert.equal(teamFlags({ ...BASE, deals: [deal(recent, 9000)] }).find(x => x.key === 'quiet'), undefined)
})

test('a rep who has NEVER sold is not "quiet" — there is no day to count from', () => {
  // Same guard as a new hire's first month not being a record. A rep with no
  // history is a different conversation, and "No sale in NaN days" is not it.
  assert.equal(teamFlags({ ...BASE, deals: [] }).find(x => x.key === 'quiet'), undefined)
})

// ── 📉 sliding ──────────────────────────────────────────────────────────────
test('sliding prints both rates and the period it fell from', () => {
  const f = teamFlags({ ...BASE, deals: [deal('2027-01-10', 9000)], closeRate: 6, prevCloseRate: 24, prevLabel: 'November' })
  const slide = f.find(x => x.key === 'sliding')
  assert.ok(slide, 'must flag')
  assert.equal(slide.line, 'Close rate 24% → 6% since November')
})

test('a small wobble is not a slide — it must have at least halved', () => {
  // 20 → 15 is noise on small numbers. Flagging it would make the icon mean
  // nothing, which is how a signal becomes decoration.
  assert.equal(teamFlags({ ...BASE, closeRate: 15, prevCloseRate: 20, prevLabel: 'November' }).find(x => x.key === 'sliding'), undefined)
})

test('a fall from an already-low rate is not a slide', () => {
  // 4% → 1% has halved twice over and means nothing: the floor exists so the
  // flag describes a real change rather than small-number arithmetic.
  assert.ok(SLIDE_FLOOR >= 10, 'the floor must be a real rate')
  assert.equal(teamFlags({ ...BASE, closeRate: 1, prevCloseRate: 4, prevLabel: 'November' }).find(x => x.key === 'sliding'), undefined)
})

test('an unreadable rate is not a slide', () => {
  // rateOrNull returns null when a rep closed with no appointment logged.
  // Null is "cannot be read as a rate", never zero.
  for (const [now, prev] of [[null, 24], [6, null], [null, null]]) {
    assert.equal(teamFlags({ ...BASE, closeRate: now, prevCloseRate: prev, prevLabel: 'November' }).find(x => x.key === 'sliding'), undefined,
      `${now} from ${prev} must not flag`)
  }
})

// ── 🏆 record ───────────────────────────────────────────────────────────────
test('a record names the figure it beat and when', () => {
  const f = teamFlags({ ...BASE, deals: [
    deal('2026-10-04', 94100), deal('2027-01-10', 120000),
  ] })
  const rec = f.find(x => x.key === 'record')
  assert.ok(rec, 'must flag')
  assert.match(rec.line, /^Best month ever — beats \$94,100/)
  assert.match(rec.line, /October/)
})

test('a first month is not a record — there is nothing to beat', () => {
  assert.equal(teamFlags({ ...BASE, deals: [deal('2027-01-10', 120000)] }).find(x => x.key === 'record'), undefined)
})

test('merely matching a past best is not a record', () => {
  const f = teamFlags({ ...BASE, deals: [deal('2026-10-04', 90000), deal('2027-01-10', 90000)] })
  assert.equal(f.find(x => x.key === 'record'), undefined)
})

// ── the rules that apply to all three ───────────────────────────────────────
test('an AWAY rep gets no flags at all', () => {
  // The same rule repFlags already follows: nothing is red while someone is
  // away. They read 0 because they are out, not because they are failing.
  const f = teamFlags({ ...BASE, deals: [deal('2026-12-01', 9000)], rosterStatus: 'away', closeRate: 6, prevCloseRate: 24, prevLabel: 'November' })
  assert.deepEqual(f, [])
})

test('a canceled deal is not a sale, so it does not end a quiet streak', () => {
  const f = teamFlags({ ...BASE, deals: [
    deal('2026-12-01', 9000),
    { ...deal('2027-01-14', 9000), status: 'Canceled' },
  ] })
  assert.equal(f.find(x => x.key === 'quiet')?.line, 'No sale in 45 days')
})

test('the order is fixed: quiet, sliding, record', () => {
  const f = teamFlags({ ...BASE,
    deals: [deal('2026-10-04', 94100), deal('2027-01-01', 120000)],
    closeRate: 6, prevCloseRate: 24, prevLabel: 'November' })
  assert.deepEqual(f.map(x => x.key), ['quiet', 'sliding', 'record'])
})

test('every flag carries an icon and a line with a number in it', () => {
  const f = teamFlags({ ...BASE,
    deals: [deal('2026-10-04', 94100), deal('2027-01-01', 120000)],
    closeRate: 6, prevCloseRate: 24, prevLabel: 'November' })
  assert.equal(f.length, 3)
  for (const x of f) {
    assert.ok(x.icon, `${x.key} needs an icon`)
    assert.match(x.line, /\d/, `${x.key}'s line must carry a number: "${x.line}"`)
  }
})

test('a record is about the CURRENT month, not the best month in the data', () => {
  // A huge December does not flag in January. "Best month ever" is a thing
  // happening now — it is what makes the trophy worth putting on the row.
  const f = teamFlags({ ...BASE, deals: [deal('2026-10-04', 94100), deal('2026-12-01', 120000)] })
  assert.equal(f.find(x => x.key === 'record'), undefined)
  const now = teamFlags({ ...BASE, deals: [deal('2026-10-04', 94100), deal('2027-01-01', 120000)] })
  assert.ok(now.find(x => x.key === 'record'), 'control: the same figure in January does flag')
})
