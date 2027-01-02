// Decision 8 — the builder's left rail and its live preview.
//
// 7c fixed the builder's CONTENT (templates, explanations, credit as a worked
// deal) and explicitly left the LAYOUT for a focused pass: "the design's left
// rail carrying your answers, and the live preview card beside the form".
// This is that pass.
//
// `contestAnswers` is the engine behind both, so the rail and the preview can
// never describe the same contest differently — the fault this codebase has
// paid for with "is this standings row mine" (three copies) and the close
// ratio (two).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { contestAnswers } from '../src/utils/competition.js'

const modal = readFileSync(new URL('../src/components/CompetitionModal.jsx', import.meta.url), 'utf8')

const USERS = [
  { id: 'a', name: 'Ann', role: 'rep', active: true },
  { id: 'b', name: 'Ben', role: 'rep', active: true },
  { id: 'c', name: 'Cal', role: 'manager', active: true },
]
const TODAY = '2027-01-02'
const base = {
  name: 'Top Closer — January', type: 'individual', metric: 'revenue',
  goal_mode: 'race', credit_mode: 'both',
  start_date: '2027-01-01', end_date: '2027-01-31',
  participant_ids: ['a', 'b'],
}
const byKey = (comp, opts = {}) =>
  Object.fromEntries(contestAnswers(comp, { users: USERS, todayISO: TODAY, ...opts }).map(a => [a.key, a]))

// ── THE ANSWERS ──────────────────────────────────────────────────────────

test('the answers read back in PLAIN ENGLISH, never an engine key', () => {
  const a = byKey(base)
  // The whole point of 7c was that nobody should have to learn what
  // `lead_bonus` means. A rail that prints the key undoes it.
  for (const line of Object.values(a)) {
    assert.ok(!/^(individual|revenue|race|both|lead_bonus|self_gen|team_avg)$/.test(String(line.value)),
      `"${line.key}" printed a raw key: ${line.value}`)
  }
  assert.match(a.who.value, /Individual/)
  assert.match(a.scored.value, /Revenue/)
  assert.match(a.win.value, /Race/i)
})

test('WHO COMPETES names the entrant count, not just the type', () => {
  // "Individual" alone does not say whether you picked two people or
  // twenty-two — which is the one thing a rail is for.
  assert.match(byKey(base).who.value, /2 reps/)
  assert.match(byKey({ ...base, participant_ids: ['a'] }).who.value, /1 rep\b/)
})

test('a HEAD-TO-HEAD names the two people, not "2 reps"', () => {
  // The one contest whose entire subject is which two — "Individual · 2 reps"
  // is true and useless there.
  const m = byKey({ ...base, type: 'matchup', participant_ids: ['a', 'b'] }).who
  assert.equal(m.value, 'Ann v Ben')
  assert.equal(m.blank, false)
  // Control: a half-set matchup falls back rather than printing "Ann v —".
  assert.ok(!/ v /.test(byKey({ ...base, type: 'matchup', participant_ids: ['a'] }).who.value))
})

test('a contest that needs no picking says so, rather than "0 reps"', () => {
  // `company` and `org` derive their entrants from the roster by role, so
  // there is nothing to pick — and "0 reps" on a contest everybody is in
  // reads as a broken form.
  // MATCHING /Everyone/i ALONE IS VACUOUS: the type label for `company` is
  // "Company-wide — everyone ranked", so the word is already in it whatever
  // the branch does. `blank` is the thing that changes behaviour — a contest
  // everybody is in is ANSWERED, and a rail that dims it is telling the
  // builder to go and pick somebody.
  for (const type of ['company', 'org']) {
    const a = byKey({ ...base, type, participant_ids: [] }).who
    assert.ok(!/\b0 reps\b/.test(a.value), `${type}: ${a.value}`)
    assert.equal(a.blank, false, `${type} needs no picking, so it is not unanswered`)
    assert.match(a.value, /· Everyone$/, `${type}: ${a.value}`)
  }
  // Control: a type that DOES need picking and has nobody reads as unanswered.
  const none = byKey({ ...base, participant_ids: [] }).who
  assert.equal(none.blank, true)
})

test('AN UNANSWERED LINE IS MARKED BLANK, so the rail can dim it', () => {
  const a = byKey({ ...base, name: '', start_date: '', end_date: '', prize: '' })
  assert.equal(a.name.blank, true)
  assert.equal(a.when.blank, true)
  assert.equal(a.prize.blank, true)
  // Control: answered lines are not blank.
  const full = byKey({ ...base, prize: 'Steak dinner' })
  assert.equal(full.name.blank, false)
  assert.equal(full.when.blank, false)
  assert.equal(full.prize.blank, false)
})

test('the dates line uses the SAME range formatter the tile does', () => {
  // `compDateRange` already decides when a year is printed and when it would
  // be noise, and it was settled by measuring a 177px tile. A second format
  // here would disagree with the badge a rep sees.
  assert.equal(byKey(base).when.value, '1–31 Jan')
  assert.match(byKey({ ...base, end_date: '2027-03-31' }).when.value, /1 Jan–31 Mar/)
})

test('A TARGET AND A LADDER SAY THEIR NUMBER, not just their mode', () => {
  const t = byKey({ ...base, goal_mode: 'target', goal_target: 500000 })
  assert.match(t.win.value, /\$500,000/)
  const l = byKey({ ...base, goal_mode: 'locker', tiers: [{ id: '1', at: 1000, prize: 'Cap' }, { id: '2', at: 2000, prize: 'Jacket' }] })
  assert.match(l.win.value, /2 prizes/)
  // Control: a race has no number to state.
  assert.ok(!/\$/.test(byKey(base).win.value))
})

test('the limits line COUNTS the rules in force, and zero is not blank', () => {
  // "Canceled and hidden never count" is always true, so the exclusions
  // panel is never literally empty — but a contest with no rules ADDED must
  // not read as though somebody configured something.
  const none = byKey(base).limits
  assert.equal(none.blank, true)
  assert.match(none.value, /^No extra/i)
  const some = byKey({ ...base, exclusions: { min_deal: 5000, statuses: ['Paid'] } }).limits
  assert.equal(some.blank, false)
  assert.match(some.value, /2 rules/)
})

test("a new contest's Sales-Issue default DOES read as a rule in force", () => {
  // EXCLUSION_DEFAULTS turns Sales Issue off on a new contest ("a job in
  // dispute is not a win yet"), which means something really IS excluded
  // before anyone touches the panel. The rail states that rather than
  // pretending nothing is configured — and the count it shows has to match
  // what the Exclusions panel shows ticked.
  const fresh = byKey({ ...base, exclusions: { statuses: ['Paid', 'Pending Install'] } }).limits
  assert.equal(fresh.blank, false)
  assert.match(fresh.value, /1 rule\b/)
  // Control: genuinely nothing set still reads as nothing set.
  assert.equal(byKey({ ...base, exclusions: {} }).limits.blank, true)
})

test('the prize line prefers the headline, then falls back to the places', () => {
  assert.equal(byKey({ ...base, prize: 'Steak dinner' }).prize.value, 'Steak dinner')
  const places = byKey({ ...base, prizes: [{ place: 1, prize: 'Steak' }, { place: 'last', prize: 'Lunch' }] }).prize
  assert.match(places.value, /2 places/)
  assert.equal(places.blank, false)
})

test('every answer carries a stable KEY, so the rail can anchor to a field', () => {
  const keys = contestAnswers(base, { users: USERS, todayISO: TODAY }).map(a => a.key)
  assert.deepEqual(keys, ['name', 'running', 'who', 'scored', 'win', 'credit', 'when', 'prize', 'limits'])
  // The order is the order the form asks for them — a rail that reads in a
  // different order than the fields below it is worse than no rail.
})

test('a blank contest answers without throwing', () => {
  // The modal renders this on every keystroke from the moment it opens, so a
  // half-filled form must never be able to take the builder down.
  for (const comp of [undefined, null, {}, { type: 'squads' }, { type: 'team_avg', participant_ids: null }, { exclusions: null }]) {
    const a = contestAnswers(comp, { users: USERS, todayISO: TODAY })
    assert.ok(Array.isArray(a) && a.length === 9, JSON.stringify(comp))
    assert.ok(a.every(x => typeof x.value === 'string' && x.value.length > 0), JSON.stringify(comp))
  }
})

// ── THE CALL SITES ───────────────────────────────────────────────────────

test('the rail and the preview BOTH read contestAnswers', () => {
  // One engine, two renderers. The alternative is two descriptions of one
  // contest that drift, which is the documented fault this guards.
  assert.match(modal, /contestAnswers/, 'the modal imports it')
  const calls = (modal.match(/contestAnswers\(/g) || []).length
  assert.ok(calls >= 1, 'it is actually called')
  assert.match(modal, /BuilderRail/, 'the rail exists')
  assert.match(modal, /ContestPreview/, 'the preview exists')
})

test('THE PHONE KEEPS THE SINGLE COLUMN — both are additive', () => {
  // Every Decision 8 layout is a SECOND rendering at xl, never a replacement:
  // a rail plus a preview plus a form in 390px is the failure this guards.
  assert.match(modal, /hidden xl:(block|flex)/, 'the rail only appears at xl')
  assert.ok(!/hidden lg:block[\s\S]{0,200}BuilderRail/.test(modal),
    'lg is 1024 — every iPad meets it in landscape, which is the documented mistake')
})

test('the preview states the EXCLUSIONS a rep will be held to', () => {
  // "so there's no disputes" was the whole reason `exclusionFacts` exists on
  // the rep's side; the person writing the rules should see the same words.
  // GREPPING FOR THE NAME IS VACUOUS — the import line satisfies it. (The
  // same sharpening `salesRole` needed, twice.) Assert the CALL, and that its
  // result is what gets rendered.
  assert.match(modal, /exclusionFacts\(comp\)/, 'the preview calls it on the contest being built')
  assert.match(modal, /facts\.map\(/, 'and renders what it returns')
})

// ── THE CLUB LADDER RUNS LEFT TO RIGHT AT LAPTOP WIDTH (Decision 8) ──────

test('the horizontal ladder reads SMALLEST-first, the list BIGGEST-first', () => {
  // Both are deliberate and they are OPPOSITE. Vertically the big prizes go on
  // top, per Keaton's call on the locker ("smaller prizes on bottom and they
  // scroll up to see the bigger items"); horizontally left-to-right IS the
  // climb, so the top of the ladder belongs on the right. The engine view is
  // biggest-first, so the rail has to reverse it — and a future reader has to
  // see that is on purpose before "fixing" one to match the other.
  const comps = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  assert.match(comps, /\[\.\.\.view\]\.reverse\(\)/, 'the rail reverses the biggest-first view')
  assert.match(comps, /hidden xl:flex[\s\S]{0,400}\[\.\.\.view\]\.reverse\(\)/,
    'and it is the xl-only rail that does it, not the list')
  assert.match(comps, /space-y-1\.5 xl:hidden/, 'the phone list survives unchanged')
})

test('a cleared rung is TICKED, the next one RINGED — never hue alone', () => {
  // The rule the gold seal had to learn: fill and shape, so it survives a
  // glance down a row of seven.
  const comps = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  const rail = comps.slice(comps.indexOf('aria-label="Club ladder"'))
  assert.match(rail.slice(0, 1400), /r\.cleared && <Check/, 'cleared carries a tick')
  assert.match(rail.slice(0, 1400), /r\.isNext/, 'the one being chased is marked')
})

test('contest tiles are THREE across at laptop width, not four', () => {
  const comps = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  assert.match(comps, /grid-cols-2 lg:grid-cols-3 gap-3/, 'three across')
  assert.ok(!/grid-cols-2 lg:grid-cols-4/.test(comps), 'four is gone')
})

test('the rail has THREE pip states, not three shades of one', () => {
  // Cleared is FILLED and ticked, the one being chased is a thick ring over a
  // gold wash, a rung that merely pays is a thin outline. A 2px gold border
  // meant BOTH of the last two until it was measured — the hue-alone failure
  // the gold seal had to learn, one card over.
  const comps = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  const pip = comps.slice(comps.indexOf('aria-label="Club ladder"'))
  const block = pip.slice(0, 1600)
  assert.match(block, /background: 'var\(--gold\)'/, 'cleared is filled')
  assert.match(block, /r\.isNext[\s\S]{0,120}3px solid var\(--gold\)/, 'the chased rung has its own weight')
  assert.match(block, /1px solid \$\{r\.prize/, 'a paying rung is a thinner outline')
})

test('THE CLUB RAIL IS AN xl-ONLY ADDITION — the phone keeps its list', () => {
  // Additive, like every Decision 8 layout: seven rungs across a 390px screen
  // is the failure this guards. And `xl` (1280), not `lg` (1024) — every iPad
  // meets lg in landscape.
  const comps = readFileSync(new URL('../src/pages/Competitions.jsx', import.meta.url), 'utf8')
  assert.match(comps, /hidden xl:flex items-stretch[^"]*" aria-label="Club ladder"/,
    'the rail is hidden below xl')
  assert.ok(!/hidden lg:flex[^"]*" aria-label="Club ladder"/.test(comps), 'not lg')
  assert.match(comps, /space-y-1\.5 xl:hidden/, 'the list is hidden from xl up')
})
