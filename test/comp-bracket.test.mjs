// Brackets (Decision 7b, migration 069) — knockout rounds.
//
// Keaton picked these from the Enzy / RepCard reading: seed eight, three
// rounds, a final. `competitions.rounds` (038) already dates a round, so the
// new work is PAIRING and ELIMINATION.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isBracket, seedPositions, bracketSize, bracketRoundCount, bracketRoundName,
  buildBracket, bracketFocus, roundStandings,
} from '../src/utils/competition.js'

const USERS = ['a','b','c','d','e','f','g','h'].map((id, i) =>
  ({ id, name: id.toUpperCase(), role: 'rep', active: true }))

// Three weekly rounds. Deal values per week decide each match.
const ROUNDS = [
  { id: 'r1', name: 'Week 1', start: '2027-02-01', end: '2027-02-07' },
  { id: 'r2', name: 'Week 2', start: '2027-02-08', end: '2027-02-14' },
  { id: 'r3', name: 'Week 3', start: '2027-02-15', end: '2027-02-21' },
]

let n = 0
const deal = (who, day, amount) => ({
  id: `d${++n}`, setter_id: who, closer_id: who, sale_date: day,
  baseline_revenue: amount, job_price: amount, status: 'Paid',
})

const comp = (extra = {}) => ({
  id: 'c', type: 'individual', metric: 'revenue', goal_mode: 'race',
  credit_mode: 'both', credit_split_pct: 0.5,
  start_date: '2027-02-01', end_date: '2027-02-21',
  participant_ids: ['a','b','c','d','e','f','g','h'],
  rounds: ROUNDS, manual_scores: {},
  bracket: { on: true },
  ...extra,
})

// ── Seeding ──────────────────────────────────────────────────────────────

test('THE CLASSIC SEEDING ORDER keeps #1 and #2 apart until the final', () => {
  assert.deepEqual(seedPositions(8), [1, 8, 4, 5, 2, 7, 3, 6])
  assert.deepEqual(seedPositions(4), [1, 4, 2, 3])
  assert.deepEqual(seedPositions(2), [1, 2])
  // the naive pairing a bracket must NOT use
  assert.notDeepEqual(seedPositions(8), [1, 2, 3, 4, 5, 6, 7, 8])
  // seeds 1 and 2 sit in OPPOSITE halves, which is what that buys
  const half = seedPositions(8).slice(0, 4)
  assert.ok(half.includes(1) && !half.includes(2))
})

test('a field is padded to the next power of two, so 6 entrants get byes', () => {
  assert.equal(bracketSize(6), 8)
  assert.equal(bracketSize(8), 8)
  assert.equal(bracketSize(2), 2)
  assert.equal(bracketSize(9), 16)
  assert.equal(bracketSize(0), 2, 'never zero rounds')
  assert.equal(bracketRoundCount(8), 3)
  assert.equal(bracketRoundCount(6), 3)
  assert.equal(bracketRoundCount(4), 2)
})

test('ROUNDS ARE NAMED BY DISTANCE FROM THE FINAL, never "Round 3"', () => {
  assert.deepEqual([0,1,2].map(i => bracketRoundName(i, 3)), ['Quarters', 'Semis', 'Final'])
  assert.deepEqual([0,1].map(i => bracketRoundName(i, 2)), ['Semis', 'Final'])
  assert.equal(bracketRoundName(0, 1), 'Final')
  // a 16 needs a plain number at the top, and only there
  assert.equal(bracketRoundName(0, 4), 'Round 1')
  assert.equal(bracketRoundName(1, 4), 'Quarters')
})

test('only a contest flagged as a bracket is one', () => {
  assert.equal(isBracket(comp()), true)
  assert.equal(isBracket({ ...comp(), bracket: {} }), false)
  assert.equal(isBracket({ bracket: { on: false } }), false)
  assert.equal(buildBracket({ ...comp(), bracket: {} }, [], USERS, {}, '2027-03-01'), null)
})

// ── Pairing and scoring ──────────────────────────────────────────────────

test('round one pairs by seed and scores over the FIRST date round', () => {
  const deals = [deal('a', '2027-02-03', 9000), deal('h', '2027-02-04', 1000)]
  const b = buildBracket(comp(), deals, USERS, {}, '2027-03-01')
  const m = b.rounds[0].matches[0]
  assert.deepEqual([m.a.id, m.b.id], ['a', 'h'], '1 plays 8')
  assert.deepEqual([m.a.score, m.b.score], [9000, 1000])
  assert.equal(m.winnerId, 'a')
  assert.equal(b.rounds[0].matches.length, 4, 'eight seeds make four matches')
})

test('IT SCORES THROUGH THE SHARED SCORER, over THAT ROUND\'S WINDOW', () => {
  // The match figures must equal `roundStandings` for that week — the same
  // engine the rest of the page reads, carrying credit modes, exclusions,
  // canceled deals and every other rule for free.
  //
  // A LATER-WEEK DEAL IS IN THE FIXTURE ON PURPOSE. Without one, scoring the
  // whole contest window gives the same figures as scoring week one, and this
  // test passes against a build that ignores the round entirely — which is
  // exactly what it did before being sharpened.
  const deals = [
    deal('a', '2027-02-03', 7250), deal('h', '2027-02-04', 1500),
    deal('a', '2027-02-17', 40000),   // week THREE — must not reach week one
  ]
  const c = comp()
  const st = roundStandings(c, ROUNDS[0], deals, USERS, {})
  const want = Object.fromEntries(st.map(e => [e.id, e.score]))
  assert.equal(want.a, 7250, 'the fixture itself distinguishes the two readings')
  const b = buildBracket(c, deals, USERS, {}, '2027-03-01')
  const m = b.rounds[0].matches[0]
  assert.equal(m.a.score, want.a)
  assert.equal(m.b.score, want.h)
  assert.notEqual(m.a.score, 47250, 'the whole contest window must not be used')
})

test('A WINNER ADVANCES AND A LOSER IS OUT, named with the round they went out in', () => {
  const deals = [
    deal('a', '2027-02-03', 9000), deal('h', '2027-02-04', 1000),   // a beats h
    deal('d', '2027-02-03', 8000), deal('e', '2027-02-04', 2000),   // d beats e
    deal('b', '2027-02-03', 7000), deal('g', '2027-02-04', 3000),   // b beats g
    deal('c', '2027-02-03', 6000), deal('f', '2027-02-04', 4000),   // c beats f
    deal('a', '2027-02-10', 5000), deal('d', '2027-02-11', 1000),   // a beats d
    deal('b', '2027-02-10', 5000), deal('c', '2027-02-11', 1000),   // b beats c
    deal('a', '2027-02-17', 9999), deal('b', '2027-02-18', 1),      // a wins
  ]
  const b = buildBracket(comp(), deals, USERS, {}, '2027-03-01')
  assert.deepEqual(b.rounds[1].matches.map(m => [m.a.id, m.b.id]), [['a','d'], ['b','c']],
    'the semis are drawn from round one\'s winners')
  assert.equal(b.champion?.id, 'a')
  // BEING NAMED AFTER YOU ARE OUT is a record of having been in it.
  const out = Object.fromEntries(b.eliminated.map(e => [e.id, e.round]))
  assert.deepEqual(out, { h: 'Quarters', e: 'Quarters', g: 'Quarters', f: 'Quarters',
                          d: 'Semis', c: 'Semis', b: 'Final' })
  assert.equal(b.eliminated.length, 7, 'everyone but the champion')
})

test('A BYE ADVANCES WITHOUT A ROUND BEING PLAYED', () => {
  // Six entrants in a bracket of eight: seeds 7 and 8 do not exist, so the
  // seeds drawn against them walk through.
  const six = comp({ participant_ids: ['a','b','c','d','e','f'] })
  const b = buildBracket(six, [], USERS, {}, '2027-01-01')   // before it starts
  const byes = b.rounds[0].matches.filter(m => m.bye)
  assert.equal(byes.length, 2)
  assert.deepEqual(byes.map(m => m.winnerId).sort(), ['a', 'b'],
    'the top two seeds get the byes')
  // ...and it resolves even though the round has not run
  assert.ok(byes.every(m => m.decided))
  // control: a full match in the same un-run round decides nothing
  const played = b.rounds[0].matches.filter(m => !m.bye)
  assert.ok(played.every(m => !m.decided))
})

test('A LIVE ROUND SHOWS SCORES AND ADVANCES NOBODY', () => {
  // A half-run week is not a result; the next round cannot be drawn from it.
  const deals = [deal('a', '2027-02-03', 9000), deal('h', '2027-02-04', 1000)]
  const mid = buildBracket(comp(), deals, USERS, {}, '2027-02-04')
  assert.equal(mid.rounds[0].status, 'active')
  const m = mid.rounds[0].matches[0]
  assert.equal(m.a.score, 9000, 'the running figures ARE shown')
  assert.equal(m.decided, false, 'but nobody advances')
  assert.equal(mid.champion, null)
  // control: once the week has ended, it decides
  const done = buildBracket(comp(), deals, USERS, {}, '2027-02-08')
  assert.equal(done.rounds[0].matches[0].winnerId, 'a')
})

test('A BRACKET WITH TOO FEW DATE ROUNDS DOES NOT GUESS', () => {
  // The Nth knockout round is scored over the Nth date round. With one week
  // configured for a three-round bracket, the later rounds read as upcoming
  // and nobody advances out of them.
  const one = comp({ rounds: [ROUNDS[0]] })
  const deals = [deal('a', '2027-02-03', 9000), deal('h', '2027-02-04', 1000)]
  const b = buildBracket(one, deals, USERS, {}, '2027-03-01')
  assert.equal(b.rounds[0].complete, true)
  assert.equal(b.rounds[1].status, 'upcoming')
  assert.equal(b.rounds[1].start, null)
  assert.ok(b.rounds[1].matches.every(m => !m.decided))
  assert.equal(b.champion, null, 'no champion is invented')
})

// ── Ties ─────────────────────────────────────────────────────────────────

test('A TIE ADVANCES THE HIGHER SEED, and says that it did', () => {
  // The one place on this page where a tie IS resolved: the next round cannot
  // be drawn until somebody advances, and the seed is a deliberate ordering
  // rather than incidental row order.
  const deals = [deal('a', '2027-02-03', 5000), deal('h', '2027-02-04', 5000)]
  const b = buildBracket(comp(), deals, USERS, {}, '2027-02-08')
  const m = b.rounds[0].matches[0]
  assert.equal(m.winnerId, 'a', 'seed 1 over seed 8')
  assert.equal(m.tie, true, 'and it is FLAGGED, not silent')
  // control: a clear result is not flagged
  const clear = buildBracket(comp(), [deal('a', '2027-02-03', 6000)], USERS, {}, '2027-02-08')
  assert.equal(clear.rounds[0].matches[0].tie, false)
})

test('0–0 is a tie, not an undecided match — a week where nobody sold still ends', () => {
  const b = buildBracket(comp(), [], USERS, {}, '2027-02-08')
  const m = b.rounds[0].matches[0]
  assert.equal(m.decided, true)
  assert.equal(m.winnerId, 'a')
  assert.equal(m.tie, true)
})

test('an admin can OVERRULE any match, including a live one', () => {
  const deals = [deal('a', '2027-02-03', 9000), deal('h', '2027-02-04', 1000)]
  const over = comp({ bracket: { on: true, winners: { r0m0: 'h' } } })
  const b = buildBracket(over, deals, USERS, {}, '2027-02-04')   // mid-week
  const m = b.rounds[0].matches[0]
  assert.equal(m.winnerId, 'h')
  assert.equal(m.overridden, true)
  assert.deepEqual(b.rounds[1].matches[0].a.id, 'h', 'the override carries into the next round')
  // an override naming somebody not in the match is ignored
  const junk = buildBracket(comp({ bracket: { on: true, winners: { r0m0: 'zz' } } }),
    deals, USERS, {}, '2027-02-08')
  assert.equal(junk.rounds[0].matches[0].winnerId, 'a')
})

// ── Seeds and focus ──────────────────────────────────────────────────────

test('an explicit seed order wins over participant order', () => {
  const b = buildBracket(comp({ bracket: { on: true, seeds: ['h','g','f','e','d','c','b','a'] } }),
    [], USERS, {}, '2027-01-01')
  assert.equal(b.rounds[0].matches[0].a.id, 'h', 'the named top seed')
  assert.equal(b.rounds[0].matches[0].b.id, 'a')
})

test('duplicates are stripped and a field of one is not a bracket', () => {
  const dup = buildBracket(comp({ bracket: { on: true, seeds: ['a','a','b'] } }), [], USERS, {}, '2027-01-01')
  assert.deepEqual(dup.seeds, ['a', 'b'])
  const lone = buildBracket(comp({ bracket: { on: true, seeds: ['a'] } }), [], USERS, {}, '2027-01-01')
  assert.deepEqual(lone.rounds, [])
  assert.equal(lone.champion, null)
})

test('the card OPENS on the first unfinished round', () => {
  const deals = [deal('a', '2027-02-03', 9000), deal('h', '2027-02-04', 1000)]
  const b = buildBracket(comp(), deals, USERS, {}, '2027-02-10')
  assert.equal(bracketFocus(b), 1, 'round one is done, so open the semis')
  // a finished bracket opens on the final
  const all = buildBracket(comp({ rounds: [ROUNDS[0]] }), deals, USERS, {}, '2027-03-01')
  assert.equal(bracketFocus(all), 1)
  assert.equal(bracketFocus(null), 0)
})
