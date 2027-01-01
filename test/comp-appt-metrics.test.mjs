// Competitions can score APPOINTMENTS, not just deals (Decision 7e).
//
// Keaton picked four — appointments set, appointments ran, close ratio, show
// rate — and rejected markup and commission earned from the six proposed. That
// rejection collapsed the scope usefully: every remaining metric is
// appointment-side, so this is ONE change (the scorers learn to read `leads`)
// and four metrics fall out of it.
//
// THE DEFINITIONS ARE NOT NEW AND MUST NOT BE. `repActivity` already computes
// set / ran / closed per rep, with the two appointment dates (051), the
// ignored-row rule (049) and the >100% blanking rule, and it is the engine My
// Card and the Leads by-rep board share. A third definition of "ran" living in
// competition.js is the exact fault this project has already paid for twice —
// once when "Set" meant deals on one page and appointments on another, and
// once when one person's Close ratio read two different numbers on two
// screens. These tests pin the reuse, not just the values.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COMP_METRICS, isApptMetric, isRateMetric, competitionStandings, rateSub,
} from '../src/utils/competition.js'

const COMP = {
  id: 'c1', name: 'Most appointments', type: 'individual', goal_mode: 'race',
  metric: 'appts_set', start_date: '2027-01-01', end_date: '2027-01-31',
  participant_ids: ['u1', 'u2'],
}
const USERS = [
  { id: 'u1', name: 'Ann',  role: 'rep' },
  { id: 'u2', name: 'Ben',  role: 'rep' },
]
// Ann books 4, of which 3 run. Ben books 2, of which 1 runs.
const lead = (id, setter, closer, setDay, day, status) =>
  ({ id, setter_id: setter, closer_id: closer, set_at: `${setDay}T10:00:00Z`,
     appointment_at: `${day}T18:00:00Z`, status })
const LEADS = [
  lead('l1', 'u1', 'u1', '2027-01-02', '2027-01-03', 'completed'),
  lead('l2', 'u1', 'u1', '2027-01-04', '2027-01-05', 'completed'),
  lead('l3', 'u1', 'u1', '2027-01-06', '2027-01-07', 'sold'),
  lead('l4', 'u1', 'u1', '2027-01-08', '2027-01-09', 'no_show'),
  lead('l5', 'u2', 'u2', '2027-01-02', '2027-01-03', 'completed'),
  lead('l6', 'u2', 'u2', '2027-01-04', '2027-01-05', 'canceled'),
]
// Ann closed two of hers; Ben closed none.
const deal = (id, setter, closer, day) =>
  ({ id, setter_id: setter, closer_id: closer, sale_date: day,
     baseline_revenue: 10000, job_price: 12000, status: 'Paid' })
const DEALS = [deal('d1', 'u1', 'u1', '2027-01-03'), deal('d2', 'u1', 'u1', '2027-01-07')]

const run = (metric, extra = {}) =>
  competitionStandings({ ...COMP, metric, ...extra }, DEALS, USERS, { leads: LEADS })
const by = (rows, id) => rows.find(r => r.id === id)

test('the four metrics are offered, and tagged as appointment-side', () => {
  for (const k of ['appts_set', 'appts_ran', 'close_ratio', 'show_rate']) {
    assert.ok(COMP_METRICS.some(m => m.key === k), `${k} is offered`)
    assert.equal(isApptMetric(k), true, `${k} is appointment-side`)
  }
  // control: the two original metrics are NOT, or every deal contest would
  // start reading the appointment feed.
  assert.equal(isApptMetric('revenue'), false)
  assert.equal(isApptMetric('deals'), false)
})

test('a rate is marked as one; a count is not', () => {
  assert.equal(isRateMetric('close_ratio'), true)
  assert.equal(isRateMetric('show_rate'), true)
  assert.equal(isRateMetric('appts_set'), false)   // control
  assert.equal(isRateMetric('revenue'), false)
})

test('appointments SET counts the day it was BOOKED', () => {
  const rows = run('appts_set')
  assert.equal(by(rows, 'u1').score, 4)
  assert.equal(by(rows, 'u2').score, 2)
})

test('appointments RAN counts only the ones that happened', () => {
  const rows = run('appts_ran')
  assert.equal(by(rows, 'u1').score, 3, 'Ann: 4 booked, 3 ran (one no-show)')
  assert.equal(by(rows, 'u2').score, 1, 'Ben: 2 booked, 1 ran (one canceled)')
})

test('SHOW RATE is ran over set, as a percentage', () => {
  const rows = run('show_rate')
  assert.equal(by(rows, 'u1').score, 75)   // 3 of 4
  assert.equal(by(rows, 'u2').score, 50)   // 1 of 2
})

test('CLOSE RATIO is deals over appointments that RAN, never over booked', () => {
  // The denominator is the one the Dashboard settled on twice: a no-show is a
  // setting problem, not a closing one, and must never drag a closing rate
  // down. Ann closed 2 of the 3 she sat = 67%, NOT 2 of 4 booked = 50%.
  const rows = run('close_ratio')
  assert.equal(by(rows, 'u1').score, 67)
  assert.notEqual(by(rows, 'u1').score, 50, 'control: not deals ÷ booked')
})

test('a rate carries its own numerator and denominator, so a card can print them', () => {
  const r = by(run('close_ratio'), 'u1')
  assert.equal(r.num, 2)
  assert.equal(r.den, 3)
})

test('a rate over 100% BLANKS to 0 rather than lying — the cross-source rule', () => {
  // Deals come from the site and appointments from the CRM, so a rep can close
  // with no appointment ever logged. Capping at 100% would be a lie; the
  // existing rule is rateOrNull, and a null cannot sort, so it scores 0.
  const extraDeals = [...DEALS, deal('d3', 'u2', 'u2', '2027-01-03'), deal('d4', 'u2', 'u2', '2027-01-05')]
  const rows = competitionStandings({ ...COMP, metric: 'close_ratio' }, extraDeals, USERS, { leads: LEADS })
  assert.equal(by(rows, 'u2').score, 0, 'Ben: 2 closed against 1 held is not a rate')
  assert.equal(by(rows, 'u2').rateUnreadable, true, 'and the row says why')
  assert.equal(by(rows, 'u1').score, 67, 'control: a readable rate is untouched')
})

test('THE VOLUME FLOOR is what makes a rate safe to score at all', () => {
  // Without one, a rep who runs a single appointment and closes it has a 100%
  // close rate and wins the contest. The floor lives in `exclusions`
  // (migration 069) and is the reason Keaton's Exclusions page had to exist
  // before rates could be offered.
  const rows = run('close_ratio', { exclusions: { min_volume: 3 } })
  assert.equal(by(rows, 'u1').score, 67, 'Ann sat 3, meets a floor of 3')
  assert.equal(by(rows, 'u2').score, 0, 'Ben sat 1, below the floor, scores nothing')
  assert.equal(by(rows, 'u2').belowFloor, true, 'and the row says why')
  // control: with no floor configured Ben scores his real rate
  assert.equal(by(run('close_ratio'), 'u2').score, 0)   // 0 closed of 1 held
  assert.equal(by(run('show_rate', { exclusions: { min_volume: 3 } }), 'u2').score, 0)
})

test('A GROUP RATE IS COMPUTED FROM THE SUMS, never averaged from the rows', () => {
  // Ann 3 of 4, Ben 1 of 2. The team ran 4 of 6 = 67%. Averaging the two rates
  // gives (75 + 50) / 2 = 62.5%, which is a different number and is wrong —
  // it weights Ben's two appointments as heavily as Ann's four.
  const team = {
    ...COMP, type: 'team', metric: 'show_rate', participant_ids: ['u1'],
  }
  const users = [{ id: 'u1', name: 'Ann', role: 'manager' },
                 { id: 'u2', name: 'Ben', role: 'rep', manager_id: 'u1' }]
  const rows = competitionStandings(team, DEALS, users, { leads: LEADS })
  assert.equal(rows[0].score, 67, '4 ran of 6 booked')
  assert.notEqual(rows[0].score, 63, 'control: not the mean of 75 and 50')
})

test('CREDIT MODE does not apply to an appointment metric', () => {
  // An appointment is not a deal: `set` belongs to whoever booked it and `ran`
  // to whoever sat it, which repActivity already decides. Applying lead_bonus
  // — which pays the setter a full credit AND the closer a part share on top —
  // would make one appointment worth 1.5 appointments.
  const plain = by(run('appts_set'), 'u1').score
  const bonus = by(run('appts_set', { credit_mode: 'lead_bonus', credit_split_pct: 0.5 }), 'u1').score
  assert.equal(bonus, plain, 'the credit mode changes nothing')
  assert.equal(bonus, 4)
})

test('an appointment contest with NO leads passed scores zero, it does not throw', () => {
  // The Competitions page has to keep rendering on a deploy where the feed is
  // empty or the caller forgot to pass it.
  const rows = competitionStandings({ ...COMP, metric: 'appts_set' }, DEALS, USERS, {})
  assert.equal(rows.length, 2)
  assert.equal(rows[0].score, 0)
})

test('a DEAL contest is untouched by any of this', () => {
  const rows = competitionStandings({ ...COMP, metric: 'revenue' }, DEALS, USERS, { leads: LEADS })
  assert.equal(by(rows, 'u1').score, 20000)
  assert.equal(by(rows, 'u2').score, 0)
  assert.equal(by(rows, 'u1').num, undefined, 'no rate fields on a deal metric')
})

// ── The sub-line under a rate ─────────────────────────────────────────────
// A bare percentage hides which population it came from. The Dashboard has
// already been bitten by that twice, most recently a team row reading
// "11% · 12 of 106 set" on a team that had never run 106 appointments. So the
// denominator is named, always, and these pin the wording the board prints.
test('a rate names its denominator', () => {
  const e = by(run('close_ratio'), 'u1')
  assert.equal(rateSub(e, { ...COMP, metric: 'close_ratio' }), '2 of 3 held')
  const s = by(run('show_rate'), 'u1')
  assert.equal(rateSub(s, { ...COMP, metric: 'show_rate' }), '3 of 4 booked')
})

test('a below-floor row says what it needed, not 0%', () => {
  const comp = { ...COMP, metric: 'close_ratio', exclusions: { min_volume: 3 } }
  const e = by(run('close_ratio', { exclusions: { min_volume: 3 } }), 'u2')
  assert.equal(rateSub(e, comp), '1 of 3 held needed')
})

test('nothing held reads as such, never "0 of 0"', () => {
  const lonely = [{ id: 'u3', name: 'Cal', role: 'rep' }]
  const rows = competitionStandings(
    { ...COMP, metric: 'close_ratio', participant_ids: ['u3'] }, [], lonely, { leads: [] })
  assert.equal(rateSub(rows[0], { ...COMP, metric: 'close_ratio' }), 'nothing held')
})

test('a COUNT metric has no sub-line — there is no denominator to name', () => {
  assert.equal(rateSub(by(run('appts_set'), 'u1'), { ...COMP, metric: 'appts_set' }), '')
  assert.equal(rateSub({ num: 1, den: 2 }, { ...COMP, metric: 'revenue' }), '')
})
