// Appointment Set was undercounted: a setter the roster didn't match by exact
// name never entered the company total, which shrank the close-ratio
// denominator (deals ÷ appointments held). Deleted RepCard rows stayed in
// the count. This fixture is the Dec 6–12 week the audit described.
//
// The held split below is the one that reproduces every figure together:
// Zack Fisher booked 12, 6 of them held, on Conner's team; Adrian Bobbit
// booked 6, all held, on Jared's team; 12 deleted rows were still counted,
// 1 of them held, and that held one sat on Conner's team. Nobody was added
// to the roster.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildPerformance } from '../src/utils/perfSummary.js'
import { headIdSet, buildChangesByProfile, teamOfSale, saleOwnerId } from '../src/utils/team.js'
import { countsInTotals } from '../src/utils/commission.js'
import { apptDay } from '../src/utils/estimates.js'
import { buildRosterIndex, matchRosterPerson } from '../src/utils/rosterMatch.js'
import { crmPerson, crmAppointmentDeleted } from '../src/utils/leadIngest.js'
import { planLeadBackfill } from '../src/utils/leadBackfill.js'
import { likelyDuplicateGroups, appointmentIssues } from '../src/utils/leadGaps.js'
import { repActivity } from '../src/utils/repActivity.js'
import { leadEstimates } from '../src/utils/estimates.js'

const FROM = '2026-12-06'
const TO = '2026-12-12'
const AT = '2026-12-08T12:00:00-07:00'

const users = [
  { id: 'conner', name: 'Conner Ipsen', role: 'manager', email: 'conner@turf.test', active: true },
  { id: 'zack', name: 'Zack Fisher', role: 'rep', email: 'zack.fisher@turf.test', manager_id: 'conner', active: true },
  { id: 'otherc', name: 'Casey Held', role: 'rep', email: 'casey.held@turf.test', manager_id: 'conner', active: true },
  { id: 'jared', name: 'Jared Aguilar', role: 'manager', email: 'jared@turf.test', active: true },
  { id: 'adrian', name: 'Adrian Bobbit', role: 'rep', email: 'adrian.bobbit@turf.test', manager_id: 'jared', active: true },
  { id: 'otherj', name: 'Jordan Held', role: 'rep', email: 'jordan.held@turf.test', manager_id: 'jared', active: true },
  { id: 'other', name: 'Other Lead', role: 'manager', email: 'other@turf.test', active: true },
  { id: 'otherrep', name: 'Other Rep', role: 'rep', email: 'other.rep@turf.test', manager_id: 'other', active: true },
]
const teamCtx = {
  usersById: Object.fromEntries(users.map(u => [u.id, u])),
  heads: headIdSet(users),
  changesByProfile: buildChangesByProfile([]),
}
const index = buildRosterIndex(users)

let seq = 0
const appt = (o) => ({
  id: `a${++seq}`,
  source: 'repcard',
  external_id: `ext-${seq}`,
  setter_id: o.setter ?? null,
  closer_id: o.closer ?? null,
  setter_name: o.name ?? null,
  customer_name: o.customer ?? `Customer ${seq}`,
  status: o.status || 'completed',
  ignored: !!o.ignored,
  office: o.office || 'Phoenix',
  set_at: AT,
  appointment_at: o.at || AT,
  created_at: o.created || AT,
  raw: o.raw || null,
  pinned: !!o.pinned,
})
const many = (n, o) => Array.from({ length: n }, () => appt(o))

const deal = (setter, office) => ({
  id: `d${++seq}`, setter_id: setter, closer_id: setter, sale_date: '2026-12-08',
  baseline_revenue: 1000, job_price: 1500, status: 'Deal Review', office,
})

// Stored the way the old ingest left them: nickname, no setter id, emails
// only inside the payload. The deleted rows still have a setter and are
// not ignored.
const fisher = many(6, {
  setter: null, closer: 'otherc', name: 'Zackary Fisher', status: 'completed', office: 'Phoenix',
  raw: { user: { id: 9001, name: 'Zackary Fisher', email: 'zack.fisher@turf.test' } },
}).concat(many(6, {
  setter: null, closer: 'otherc', name: 'Zackary Fisher', status: 'canceled', office: 'Phoenix',
  raw: { user: { id: 9001, name: 'Zackary Fisher', email: 'zack.fisher@turf.test' } },
}))
const bobbitt = many(6, {
  setter: null, closer: 'otherj', name: 'Adrian Bobbitt', status: 'completed', office: 'Tucson',
  raw: { user: { id: 9002, name: 'Adrian Bobbitt', email: 'adrian.bobbit@turf.test' } },
})
const deletedRan = appt({ setter: 'otherc', closer: 'otherc', status: 'completed', office: 'Phoenix', raw: { deleted: true, id: 'gone-ran' } })
const deletedSet = many(11, { setter: 'otherrep', closer: 'otherrep', status: 'canceled', office: 'Phoenix', raw: { deletedAt: '2026-12-09T00:00:00Z' } })
const baseline = [
  ...many(7, { setter: 'otherc', closer: 'otherc', status: 'completed', office: 'Phoenix' }),
  ...many(4, { setter: 'otherj', closer: 'otherj', status: 'completed', office: 'Tucson' }),
  ...many(30, { setter: 'otherrep', closer: 'otherrep', status: 'completed', office: 'Phoenix' }),
  ...many(38, { setter: 'otherrep', closer: 'otherrep', status: 'canceled', office: 'Phoenix' }),
]
const stored = [...baseline, deletedRan, ...deletedSet, ...fisher, ...bobbitt]
const deals = [
  ...Array.from({ length: 7 }, () => deal('otherc', 'Phoenix')),
  ...Array.from({ length: 2 }, () => deal('otherj', 'Tucson')),
  ...Array.from({ length: 17 }, () => deal('otherrep', 'Phoenix')),
]

// The rule the site used to apply: Set only when a roster id was already
// on the row. Ignored rows were already skipped; deleted rows were not
// ignored, so they counted.
function legacy(leads, dealRows) {
  const blank = () => ({ set: 0, setRan: 0, ran: 0, deals: 0 })
  const org = blank()
  const teams = {}
  const bucket = (k) => (teams[k] ||= blank())
  const on = (id, day) => teamOfSale(id, day, teamCtx.usersById, teamCtx.heads, teamCtx.changesByProfile)
  for (const d of dealRows) {
    if (!countsInTotals(d)) continue
    org.deals += 1
    bucket(on(saleOwnerId(d), d.sale_date)).deals += 1
  }
  for (const l of leads) {
    if (l.ignored) continue
    const setDay = apptDay(l.set_at) || apptDay(l.appointment_at)
    const day = apptDay(l.appointment_at)
    const setIn = setDay >= FROM && setDay <= TO
    const ranIn = day >= FROM && day <= TO
    const ran = l.status === 'completed' || l.status === 'sold'
    if (setIn && l.setter_id) {
      org.set += 1
      bucket(on(l.setter_id, setDay)).set += 1
      if (ran) { org.setRan += 1; bucket(on(l.setter_id, setDay)).setRan += 1 }
    }
    if (ranIn && ran) {
      org.ran += 1
      const who = l.closer_id || l.setter_id
      if (who) bucket(on(who, day)).ran += 1
    }
  }
  return { org, teams }
}

const shown = (st) => (st.deals / st.setRan * 100).toFixed(1)
const perfOf = (leads) => buildPerformance({
  deals, leads, users, teamCtx, range: { from: FROM, to: TO },
})

test('email and loose name match the roster nicknames, user id wins', () => {
  const fisherPerson = crmPerson(fisher[0].raw, 'setter', { name: fisher[0].setter_name })
  assert.equal(matchRosterPerson(index, fisherPerson), 'zack')
  assert.equal(matchRosterPerson(index, { name: 'Zackary Fisher' }), 'zack', 'loose name, no email')
  assert.equal(matchRosterPerson(index, { name: 'Adrian Bobbitt' }), 'adrian')
  assert.equal(matchRosterPerson(index, { email: 'adrian.bobbit@turf.test', name: 'Someone Else' }), 'adrian')
  const withId = buildRosterIndex(users, { userIds: { 9001: 'zack' } })
  assert.equal(matchRosterPerson(withId, { userId: '9001', email: 'adrian.bobbit@turf.test' }), 'zack', 'user id beats a different email')
  assert.equal(matchRosterPerson(index, { name: 'Pat Nobody' }), null)
  // Two profiles that both qualify match neither. Same exact name is
  // already dropped; the loose pass refuses the pair too.
  const twins = buildRosterIndex([
    { id: 'a', name: 'Zack Fisher', email: 'a@turf.test' },
    { id: 'b', name: 'Zack Fisher', email: 'b@turf.test' },
  ])
  assert.equal(matchRosterPerson(twins, { name: 'Zack Fisher' }), null)
  assert.equal(matchRosterPerson(twins, { name: 'Zackary Fisher' }), null)
  const aliased = buildRosterIndex(users, { aliases: [{ alias: 'Z Fisher', name: 'Zack Fisher' }] })
  assert.equal(matchRosterPerson(aliased, { name: 'Z Fisher' }), 'zack')
  assert.equal(crmAppointmentDeleted({ deleted: true }), true)
  assert.equal(crmAppointmentDeleted({ deletedAt: '2026-12-09T00:00:00Z' }), true)
  assert.equal(crmAppointmentDeleted({ status: 'completed', user: { name: 'Zack Fisher' } }), false)
})

test('backfill fills null ids, marks deleted ignored, and leaves duplicates alone', () => {
  const dupAt = '2026-12-08T18:00:00-07:00'
  const dup = [
    appt({ setter: 'otherc', closer: 'otherc', customer: 'Nguyen', at: dupAt, created: '2026-12-07T15:00:00Z', status: 'scheduled' }),
    appt({ setter: 'otherc', closer: 'otherj', customer: 'Nguyen', at: '2026-12-08T18:00:04-07:00', created: '2026-12-07T15:00:12Z', status: 'scheduled' }),
  ]
  assert.equal(likelyDuplicateGroups(dup).length, 1)
  const plan = planLeadBackfill([...stored, ...dup], index)
  const fisherPatch = plan.patches.filter(p => fisher.some(f => f.id === p.id))
  assert.equal(fisherPatch.length, 12)
  assert.ok(fisherPatch.every(p => p.patch.setter_id === 'zack' && !p.patch.ignored))
  const bobbittPatch = plan.patches.filter(p => bobbitt.some(f => f.id === p.id))
  assert.equal(bobbittPatch.length, 6)
  assert.ok(bobbittPatch.every(p => p.patch.setter_id === 'adrian'))
  assert.equal(plan.patches.find(p => p.id === deletedRan.id).patch.ignored, true)
  assert.equal(plan.patches.filter(p => p.patch.ignored).length, 12)
  assert.ok(dup.every(d => !plan.patches.some(p => p.id === d.id)), 'a likely duplicate is not ignored')
  assert.equal(plan.learnedUserIds['9001'], 'zack')
  assert.equal(plan.learnedUserIds['9002'], 'adrian')

  const applied = stored.map(row => {
    const p = plan.patches.find(x => x.id === row.id)
    return p ? { ...row, ...p.patch } : row
  })
  const again = planLeadBackfill(applied, buildRosterIndex(users, { userIds: plan.learnedUserIds }))
  assert.equal(again.patches.length, 0, 'a second run changes nothing')

  const pinned = { ...fisher[0], id: 'pinned', pinned: true, setter_id: null }
  const pinnedPlan = planLeadBackfill([pinned], index)
  assert.equal(pinnedPlan.patches.length, 0, 'a pinned row keeps the people a human set')
  const already = { ...fisher[0], setter_id: 'otherc' }
  const keep = planLeadBackfill([already], index)
  assert.ok(!keep.patches.some(p => p.patch.setter_id), 'an id already stored is not replaced')
})

test('Dec 6–12 company and team set / ran / close ratio, before and after', () => {
  const before = legacy(stored, deals)
  const plan = planLeadBackfill(stored, index)
  const fixed = stored.map(row => {
    const p = plan.patches.find(x => x.id === row.id)
    return p ? { ...row, ...p.patch } : row
  })
  const after = perfOf(fixed)
  const team = (perf, key) => perf.teams.find(t => t.key === key).totals
  const conner = team(after, 'conner')
  const jared = team(after, 'jared')

  assert.equal(before.org.set, 91)
  assert.equal(before.org.setRan, 42)
  assert.equal(before.org.deals, 26)
  assert.equal(shown(before.org), '61.9')
  assert.equal(before.teams.conner.setRan, 8)
  assert.equal(before.teams.conner.deals, 7)
  assert.equal(shown(before.teams.conner), '87.5')
  assert.equal(before.teams.jared.setRan, 4)
  assert.equal(before.teams.jared.deals, 2)
  assert.equal(shown(before.teams.jared), '50.0')

  assert.equal(after.org.set, 97)
  assert.equal(after.org.setRan, 53)
  assert.equal(after.org.deals, 26)
  assert.equal(after.org.heldCloseRate.toFixed(1), '49.1')
  assert.equal(conner.setRan, 13)
  assert.equal(conner.deals, 7)
  assert.equal(conner.heldCloseRate.toFixed(1), '53.8')
  assert.equal(jared.setRan, 10)
  assert.equal(jared.deals, 2)
  assert.equal(jared.heldCloseRate.toFixed(1), '20.0')

  // The one deleted held appointment leaves Ran. The newly matched held
  // appointments were already in Ran via their closer.
  assert.equal(after.org.ran, before.org.ran - 1)
  assert.equal(conner.ran, before.teams.conner.ran - 1)
  assert.equal(jared.ran, before.teams.jared.ran)

  const officeSet = after.offices.reduce((n, o) => n + o.set, 0)
  const teamSet = after.teams.reduce((n, t) => n + t.totals.set, 0)
  assert.equal(officeSet, after.org.set, 'office Set sums to the company')
  assert.equal(teamSet, after.org.set, 'team Set, including Unassigned, sums to the company')
  assert.equal(after.org.heldCloseRate, (after.org.deals / after.org.setRan) * 100)
})

test('an unmatched setter still counts for the company and the office, and is named', () => {
  const leads = [appt({
    setter: null, closer: null, name: 'Pat Nobody', status: 'completed', office: 'Tucson',
  })]
  const perf = buildPerformance({
    deals: [], leads, users, teamCtx,
    range: { from: FROM, to: TO },
    defaultTeamId: 'conner',
    nonRepNames: ['Josh Hilton'],
  })
  assert.equal(perf.org.set, 1)
  assert.equal(perf.org.setRan, 1)
  assert.equal(perf.offices.find(o => o.key === 'tucson').set, 1)
  assert.equal(perf.teams.find(t => t.key === 'conner').totals.set, 0, 'default team does not absorb them')
  assert.equal(perf.teams.find(t => t.key === 'unassigned').totals.set, 1)
  assert.deepEqual(perf.gaps.unmatchedSetters, [{ name: 'Pat Nobody', set: 1, setRan: 1 }])

  const known = buildPerformance({
    deals: [], leads: [appt({ setter: null, name: 'Josh Hilton', status: 'canceled', office: 'Phoenix' })],
    users, teamCtx, range: { from: FROM, to: TO }, nonRepNames: ['Josh Hilton'],
  })
  assert.equal(known.org.set, 1, 'a known non-rep appointment is still a set')
  assert.deepEqual(known.gaps.unmatchedSetters, [])

  const gone = buildPerformance({
    deals: [], leads: [appt({ setter: 'zack', status: 'completed', ignored: true })],
    users, teamCtx, range: { from: FROM, to: TO },
  })
  assert.equal(gone.org.set, 0)
  assert.equal(gone.org.setRan, 0)
  assert.equal(gone.org.ran, 0)
  assert.equal(leadEstimates([appt({ setter: 'zack', closer: 'zack', status: 'completed', ignored: true })], null, FROM, TO).sgEst, 0)
  const activity = repActivity([appt({ setter: null, name: 'Pat Nobody', status: 'scheduled' })], [], { users })
  assert.equal(activity.distinct.appointments, 1)
  assert.equal(activity.totals.set, 0, 'no person row receives an unmatched set')

  const issues = appointmentIssues([
    { id: '1', setter_id: null, setter_name: 'Pat Nobody', ignored: false },
    { id: '2', setter_id: 'zack', setter_name: 'Zack Fisher', ignored: false },
  ])
  assert.deepEqual(issues.unmatched_setters, [{ name: 'Pat Nobody', appointments: 1 }])
  assert.equal(issues.report_only, true)
})

test('the close ratio is still deals divided by appointments held', () => {
  const src = readFileSync(new URL('../src/utils/perfSummary.js', import.meta.url), 'utf8')
  assert.match(src, /heldCloseRate: rateOrNull\(s\.deals, s\.setRan\)/)
  assert.doesNotMatch(src, /if \(setIn && setter\)/)
})
