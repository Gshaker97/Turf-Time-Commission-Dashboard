// NEW REPS FROM THE FEED — who the roster has never heard of.
//
// Per Keaton: "Is there a way to make it so when i add a new user to repcard
// it auto creates the user in this site as well?" — built as a one-click
// offer rather than a silent auto-create, because a typo'd name would make a
// near-duplicate profile and the matcher then refuses BOTH candidates.
//
// What is worth pinning, in rough order of what would hurt most if wrong:
//   • the rep's email comes from `raw`, NEVER `leads.email` — that column is
//     the CUSTOMER's, so using it would offer to create a profile under a
//     homeowner's address and make it their login.
//   • anyone the roster can already match is NOT offered, via the real
//     matcher rather than a plain setter_id test — a profile created five
//     minutes ago matches by name at once, while older lead rows still carry
//     a null id, so the id test alone would offer a duplicate.
//   • known non-reps and ignored rows never appear.
//   • one person seen many times is ONE entry with a count.
import test from 'node:test'
import assert from 'node:assert/strict'
import { feedNewcomers, suggestSalesRole, linkRepcardId, addNonRep } from '../src/utils/feedNewcomers.js'

const prof = (id, name, email) => ({ id, name, email, active: true })
const ROSTER = [prof('u1', 'Jordan Bagwell', 'jordan@turftime.com')]

// A lead as the feed stores one: setter_name is text when unmatched, and
// `email` is the CUSTOMER's.
const lead = (o = {}) => ({
  id: o.id || 'l1',
  appointment_at: o.at || '2026-12-01T18:00:00Z',
  customer_name: 'A Homeowner',
  email: 'homeowner@example.com',          // the CUSTOMER — never the rep
  setter_id: o.setter_id ?? null,
  closer_id: o.closer_id ?? null,
  setter_name: o.setter_name ?? null,
  closer_name: o.closer_name ?? null,
  ignored: o.ignored || false,
  raw: o.raw ?? null,
})

test('an unknown setter is offered, with their name', () => {
  const out = feedNewcomers([lead({ setter_name: 'Wes Trahan' })], ROSTER)
  assert.equal(out.length, 1)
  assert.equal(out[0].name, 'Wes Trahan')
  assert.deepEqual(out[0].roles, ['setter'])
  // control: a matched setter is not a newcomer
  assert.equal(feedNewcomers([lead({ setter_id: 'u1' })], ROSTER).length, 0)
})

test("the rep's email comes from raw, never the customer column", () => {
  const out = feedNewcomers([lead({
    setter_name: 'Wes Trahan',
    raw: { user: { name: 'Wes Trahan', email: 'Wes.Trahan@example.com' } },
  })], ROSTER)
  assert.equal(out[0].email, 'wes.trahan@example.com')      // lowercased, from raw
  assert.notEqual(out[0].email, 'homeowner@example.com')  // the trap
  // control: no raw at all leaves the email null rather than borrowing one
  assert.equal(feedNewcomers([lead({ setter_name: 'Wes Trahan' })], ROSTER)[0].email, null)
})

test('the RepCard user id is carried through when the payload has one', () => {
  const out = feedNewcomers([lead({
    setter_name: 'Wes Trahan',
    raw: { user: { id: 'rc-9001', name: 'Wes Trahan' } },
  })], ROSTER)
  assert.equal(out[0].repcardId, 'rc-9001')
  assert.equal(feedNewcomers([lead({ setter_name: 'Wes Trahan' })], ROSTER)[0].repcardId, null)
})

test('somebody the roster already matches is not offered', () => {
  // The id is null (the row predates the profile) but the NAME matches.
  const out = feedNewcomers([lead({ setter_name: 'Jordan Bagwell' })], ROSTER)
  assert.equal(out.length, 0)
  // control: a near-miss the matcher refuses IS still a newcomer
  assert.equal(feedNewcomers([lead({ setter_name: 'Wes Trahan' })], ROSTER).length, 1)
})

test('a match by email alone is enough to withhold the offer', () => {
  const out = feedNewcomers([lead({
    setter_name: 'J. Bagwell',
    raw: { user: { email: 'jordan@turftime.com' } },
  })], ROSTER)
  assert.equal(out.length, 0)
})

test('a known non-rep is never a newcomer', () => {
  const rows = [lead({ setter_name: 'Josh Hilton' })]
  assert.equal(feedNewcomers(rows, ROSTER, { nonReps: ['Josh Hilton'] }).length, 0)
  assert.equal(feedNewcomers(rows, ROSTER).length, 1)   // control: without the list
})

test('ignored appointments contribute nobody', () => {
  const rows = [lead({ setter_name: 'Wes Trahan', ignored: true })]
  assert.equal(feedNewcomers(rows, ROSTER).length, 0)
  assert.equal(feedNewcomers([{ ...rows[0], ignored: false }], ROSTER).length, 1)
})

test('one person across many appointments is one entry with a count', () => {
  const out = feedNewcomers([
    lead({ id: 'a', setter_name: 'Wes Trahan', at: '2026-12-05T18:00:00Z' }),
    lead({ id: 'b', setter_name: 'Wes Trahan', at: '2026-12-01T18:00:00Z' }),
    lead({ id: 'c', setter_name: 'Wes Trahan', at: '2026-12-09T18:00:00Z' }),
  ], ROSTER)
  assert.equal(out.length, 1)
  assert.equal(out[0].count, 3)
  assert.equal(out[0].firstSeen, '2026-12-01T18:00:00Z')
  assert.equal(out[0].lastSeen, '2026-12-09T18:00:00Z')
})

test('a later row fills in a detail the first one lacked', () => {
  const out = feedNewcomers([
    lead({ id: 'a', setter_name: 'Wes Trahan' }),
    lead({ id: 'b', setter_name: 'Wes Trahan', raw: { user: { id: 'rc-9001', email: 'w@x.com' } } }),
  ], ROSTER)
  assert.equal(out.length, 1)
  assert.equal(out[0].repcardId, 'rc-9001')
  assert.equal(out[0].email, 'w@x.com')
})

test('the same person as setter and closer is one entry holding both roles', () => {
  const out = feedNewcomers([
    lead({ id: 'a', setter_name: 'Wes Trahan' }),
    lead({ id: 'b', closer_name: 'Wes Trahan' }),
  ], ROSTER)
  assert.equal(out.length, 1)
  assert.deepEqual(out[0].roles, ['setter', 'closer'])
})

test('the busiest name sorts first — it is a worklist', () => {
  const out = feedNewcomers([
    lead({ id: 'a', setter_name: 'Quiet One' }),
    lead({ id: 'b', setter_name: 'Busy One' }),
    lead({ id: 'c', setter_name: 'Busy One' }),
  ], ROSTER)
  assert.deepEqual(out.map(p => p.name), ['Busy One', 'Quiet One'])
})

test('sales role is suggested only when one side is all we have seen', () => {
  assert.equal(suggestSalesRole({ roles: ['closer'] }), 'closer')
  assert.equal(suggestSalesRole({ roles: ['setter'] }), 'setter')
  assert.equal(suggestSalesRole({ roles: ['setter', 'closer'] }), '')  // no guess
  assert.equal(suggestSalesRole({ roles: [] }), '')
})

test('a row naming nobody at all is skipped', () => {
  assert.equal(feedNewcomers([lead()], ROSTER).length, 0)
})

test('a sighting that bridges two entries merges them', () => {
  // Row A names them only. Row B carries only a RepCard id. Nothing links
  // the two until row C arrives carrying both — the case a single fixed
  // key cannot reach, and the reason identifiers are indexed individually.
  const out = feedNewcomers([
    lead({ id: 'a', setter_name: 'Wes Trahan' }),
    lead({ id: 'b', setter_name: '', raw: { user: { id: 'rc-9001' } } }),
    lead({ id: 'c', setter_name: 'Wes Trahan', raw: { user: { id: 'rc-9001' } } }),
  ], ROSTER)
  assert.equal(out.length, 1, 'three sightings of one person is one entry')
  assert.equal(out[0].count, 3)
  assert.equal(out[0].repcardId, 'rc-9001')
  assert.equal(out[0].name, 'Wes Trahan')
})

test('two genuinely different strangers stay separate', () => {
  const out = feedNewcomers([
    lead({ id: 'a', setter_name: 'Wes Trahan' }),
    lead({ id: 'b', setter_name: 'Dana Whitfield' }),
  ], ROSTER)
  assert.equal(out.length, 2)
})

test('linking a RepCard id keeps the rest of the map', () => {
  assert.deepEqual(linkRepcardId({ 'rc-1': 'u1' }, 'rc-9001', 'u9'), { 'rc-1': 'u1', 'rc-9001': 'u9' })
  assert.deepEqual(linkRepcardId(null, 'rc-9001', 'u9'), { 'rc-9001': 'u9' })
})

test('nothing to link means null, not an unchanged map', () => {
  assert.equal(linkRepcardId({}, null, 'u9'), null, 'no id on the payload')
  assert.equal(linkRepcardId({ 'rc-1': 'u1' }, 'rc-1', 'u1'), null, 'already points there')
  assert.equal(linkRepcardId({}, 'rc-1', null), null, 'no profile id')
  // control: a real change does return a map
  assert.ok(linkRepcardId({ 'rc-1': 'u1' }, 'rc-1', 'u2'))
})

test('a non-rep is added once, whatever the capitalization', () => {
  assert.deepEqual(addNonRep(['Jack Darrah'], 'Josh Hilton'), ['Jack Darrah', 'Josh Hilton'])
  assert.equal(addNonRep(['Josh Hilton'], 'josh hilton'), null, 'already listed')
  assert.equal(addNonRep([], '  '), null)
  assert.deepEqual(addNonRep(null, 'Josh Hilton'), ['Josh Hilton'])
})

test('a name TWO profiles share is not offered either', () => {
  // The matcher deliberately resolves an ambiguous name to NOBODY, so the
  // roster-match guard alone would keep offering them. For an OFFER that is
  // the wrong answer: two people already carry the name, so a third is
  // almost certainly a mistake. Fixed by hand or with an alias instead.
  const two = [
    { id: 'a', name: 'Chris Allen', email: 'c1@t.com', active: true },
    { id: 'b', name: 'Chris Allen', email: 'c2@t.com', active: true },
  ]
  assert.equal(feedNewcomers([lead({ setter_name: 'Chris Allen' })], two).length, 0)
  // control: a different name on the same roster IS still offered
  assert.equal(feedNewcomers([lead({ setter_name: 'Dana Whitfield' })], two).length, 1)
})

test('somebody created and then DEACTIVATED is not re-offered', () => {
  // They were removed on purpose; suggesting them again would read as the
  // site forgetting. Their deals and appointments still count regardless.
  const gone = [{ id: 'u1', name: 'Wes Trahan', email: 'w@t.com', active: false }]
  assert.equal(feedNewcomers([lead({ setter_name: 'Wes Trahan' })], gone).length, 0)
  assert.equal(feedNewcomers([lead({ setter_name: 'Dana Whitfield' })], gone).length, 1)
})
