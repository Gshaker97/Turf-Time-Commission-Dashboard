// Dashboard breakdown: Set and Close ratio (Garrison, Nov 14 2026).
// Setter = deals owned ÷ appointments set. Closer = deals closed ÷ appointments
// HELD (per Keaton, Nov 30 2026 — "If the appointment didnt run that doesnt
// hurt the close rate"). `assigned` still counts every calendar appointment at
// any outcome and still rides on the row as the show-rate context; it is just
// no longer the denominator of the rate.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPerformance } from '../src/utils/perfSummary.js'
import { headIdSet, buildChangesByProfile } from '../src/utils/team.js'

const users = [
  { id: 'M', name: 'Manager', role: 'manager', manager_id: null, active: true },
  { id: 'S', name: 'Setter',  role: 'rep', manager_id: 'M', active: true, sales_role: 'setter' },
  { id: 'C', name: 'Closer',  role: 'rep', manager_id: 'M', active: true, sales_role: 'closer' },
  { id: 'B', name: 'Both',    role: 'rep', manager_id: 'M', active: true, sales_role: 'both' },
]
const teamCtx = { usersById: Object.fromEntries(users.map(u => [u.id, u])), heads: headIdSet(users), changesByProfile: buildChangesByProfile([]) }
const at = (d, h) => `2026-11-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00-07:00`
const lead = (id, setter, closer, status, day) => ({ id, setter_id: setter, closer_id: closer, status, appointment_at: at(day, 10), set_at: at(day - 1, 9), ignored: false })
const leads = [
  lead('L1', 'S', 'C', 'sold', 3),        // S set, C sat and sold
  lead('L2', 'S', 'C', 'no_show', 4),     // S set, C assigned, no-show
  lead('L3', 'S', null, 'scheduled', 12), // S set, nobody else: assigned to S
  lead('L4', 'B', null, 'completed', 5),  // B set and sat their own
  lead('L5', null, 'C', 'completed', 6),  // setter unknown, C sat it
]
const deal = (id, setter, closer, day) => ({ id, setter_id: setter, closer_id: closer, sale_date: `2026-11-${String(day).padStart(2, '0')}`, baseline_revenue: 1000, job_price: 1500, status: 'Deal Review', office: 'Tucson' })
const deals = [deal('D1', 'S', 'C', 3), deal('D2', 'B', 'B', 5)]

const perf = buildPerformance({ deals, leads, users, teamCtx, range: { from: '2026-11-01', to: '2026-11-30' } })
const rep = (id) => perf.teams.find(t => t.key === 'M').rows.find(r => r.id === id)

test('set counts every calendar appointment the person booked, any outcome', () => {
  assert.equal(rep('S').set, 3)
  assert.equal(rep('B').set, 1)
  assert.equal(rep('C').set, 0)
})
test('assigned counts every appointment handed to the person, any outcome', () => {
  assert.equal(rep('C').assigned, 3, 'L1 sold, L2 no-show, L5 unknown setter')
  assert.equal(rep('S').assigned, 1, 'L3 has no closer, so the setter would sit it')
  assert.equal(rep('B').assigned, 1)
  assert.equal(perf.org.assigned, 5)
})
test('ran is the subset of assigned that actually happened', () => {
  // THE WHOLE POINT: C was handed 3 but only sat 2 — L2 was a no-show and
  // must not count against their closing. If these two were ever equal the
  // rate test below could pass without the fix.
  assert.equal(rep('C').ran, 2, 'L1 sold + L5 completed; the L2 no-show did not run')
  assert.equal(rep('C').assigned, 3)
  assert.equal(rep('S').ran, 0, 'L3 is still scheduled, so nothing of theirs has run')
})
test('closes go to the closer, or the owner when there is no distinct closer', () => {
  assert.equal(rep('C').closes, 1)
  assert.equal(rep('S').closes, 0)
  assert.equal(rep('B').closes, 1)
  assert.equal(perf.org.closes, 2)
})
test('the two close ratios', () => {
  // 1 close of the 2 they actually SAT = 50%. Against `assigned` this was
  // 1 of 3 = 33%, so the no-show was costing them 17 points of close rate.
  assert.equal(Math.round(rep('C').closerCloseRate), 50, 'closer: 1 close of 2 HELD')
  assert.equal(rep('B').closerCloseRate, 100)
})
test('a closer with nothing held reads BLANK, never 0%', () => {
  // S was handed L3 and it is still scheduled. Under `assigned` this was
  // 0 of 1 = a flat 0%, which reads as "they close nothing" when in fact
  // they have not sat anything yet. A rate with no denominator is not 0.
  assert.equal(rep('S').closerCloseRate, null)
})
test('revenue of the deals a person closed', () => {
  assert.equal(rep('C').closesRevenue, 1000)
  assert.equal(rep('S').closesRevenue, 0)
  assert.equal(rep('B').closesRevenue, 1000)
  assert.equal(Math.round(rep('C').closeMarkupPct), 50)
})

test('deal counts are untouched by the new columns', () => {
  assert.equal(perf.org.deals, 2)
  assert.equal(rep('S').deals, 1)
  assert.equal(rep('C').leadCloses, 1)
})

// ---------------------------------------------------------------------------
// CLOSE RATIO = DEALS ÷ APPOINTMENTS THAT WERE HELD, for groups and setters
// too (per Keaton, Dec 11 2026, on a team row reading "11% · 12 of 106 set":
// "The team has closed 12 deals but has not run 106 appointments").
// The Nov 30 fix above narrowed the CLOSER's denominator from `assigned` to
// `ran` for exactly this reason and was never applied to the other path, so
// `set` kept both faults: a no-show crushed the rate, and an appointment
// still in the future inside the range counted as a miss before it happened.
// ---------------------------------------------------------------------------

test('setRan is the booked cohort that actually happened', () => {
  // S booked 3: L1 sold, L2 no-showed, L3 is still scheduled. Only L1 ran.
  // If set and setRan were ever equal the rate tests below would pass
  // without the fix, so pin the gap itself.
  assert.equal(rep('S').set, 3)
  assert.equal(rep('S').setRan, 1, 'L2 no-showed and L3 has not happened yet')
  assert.equal(perf.teams.find(t => t.key === 'M').totals.set, 4)
  assert.equal(perf.teams.find(t => t.key === 'M').totals.setRan, 2)
})

test('a no-show and a future booking no longer count against the close ratio', () => {
  // THE REPORTED BUG, in miniature. S booked 3, one ran, and they closed it.
  // Against everything booked that reads 33% -- the other two "misses" are a
  // customer who did not show and an appointment that has not happened yet.
  assert.equal(Math.round(rep('S').heldCloseRate), 100, 'setter: 1 deal of 1 HELD')
  // Against everything BOOKED this would read 1 of 3 = 33%.
  assert.equal(rep('S').deals, 1)
  assert.equal(rep('S').set, 3)
})

test('a TEAM and the COMPANY divide by held, not booked', () => {
  const team = perf.teams.find(t => t.key === 'M').totals
  assert.equal(Math.round(team.heldCloseRate), 100, 'team: 2 deals of 2 held')
  // L5 ran with no setter. The company denominator includes it; the team
  // does not, because it is credited to no rep. 2 deals / 3 held.
  assert.equal(perf.org.setRan, 3)
  assert.equal(Math.round(perf.org.heldCloseRate), 67)
  // Against everything booked both would have read 2 of 4 = 50%.
  assert.equal(team.set, 4)
  assert.equal(team.deals, 2)
})

test('the denominator is setRan, never ran -- one population, not two', () => {
  // `ran` credits whoever SAT the appointment; the numerator is owner-
  // credited. For C (a pure closer who set nothing) that difference is the
  // whole test: they sat 2 and own 0 deals, so dividing by `ran` would put
  // a 0% "close ratio" on a setter-credited numerator.
  assert.equal(rep('C').set, 0)
  assert.equal(rep('C').ran, 2)
  assert.equal(rep('C').heldCloseRate, null, 'nothing they booked ran, so there is no rate')
  assert.notEqual(rep('C').ran, rep('C').setRan ?? 0)
})

test('held close ratio blanks above 100% and on a zero denominator', () => {
  // Cross-source: deals come from the site, appointments from the CRM, so a
  // rep can close with no appointment logged. Same rule as every other
  // deal-over-appointment rate here -- blank, never capped, never 0.
  const noAppts = buildPerformance({
    deals: [deal('D9', 'S', 'S', 7)], leads: [], users, teamCtx,
    range: { from: '2026-11-01', to: '2026-11-30' },
  })
  const s = noAppts.teams.find(t => t.key === 'M').rows.find(r => r.id === 'S')
  assert.equal(s.deals, 1)
  assert.equal(s.setRan, 0)
  assert.equal(s.heldCloseRate, null, 'a deal with no appointment behind it is not an infinite rate')
})

test('NO deals-over-BOOKED rate exists, on the engine or in any page', async () => {
  // The same bug was reported twice -- a team row ("12 of 106 set") and then
  // Advanced stats' "Sets closed" ("67% of 3 set"), which was knowingly left
  // behind on the first pass. A value test only pins the surfaces that exist
  // today, so pin the RULE: the field is gone and nothing may reference it.
  const { readdirSync, readFileSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  assert.equal('setCloseRate' in perf.org, false, 'the engine must not expose it')
  assert.equal('setCloseRate' in rep('S'), false)
  // Match the two CODE shapes it could come back as -- a property read
  // (`r.setCloseRate`) or an object key (`setCloseRate:`) -- not the bare
  // word, which appears in the comments explaining why it is gone.
  const CODE = /\.setCloseRate\b|\bsetCloseRate\s*:/
  const hits = []
  const walk = (dir) => {
    for (const f of readdirSync(dir)) {
      const full = join(dir, f)
      if (statSync(full).isDirectory()) { walk(full); continue }
      if (!/\.(jsx?|mjs)$/.test(f)) continue
      if (CODE.test(readFileSync(full, 'utf8'))) hits.push(full)
    }
  }
  walk('src')
  assert.deepEqual(hits, [], 'no source file may divide a close rate by appointments booked')
})
