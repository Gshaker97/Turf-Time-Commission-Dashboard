// Decision 8 — the laptop layouts. These pin the two ARITHMETIC rules that
// came out of that pass, plus the call-site rules the markup depends on.
// The layouts themselves are measured in the browser; what is pinned here is
// what a measurement cannot catch.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rateOrNull } from '../src/utils/rate.js'

const home = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8')
const team = readFileSync(new URL('../src/pages/Team.jsx', import.meta.url), 'utf8')
const dash = readFileSync(new URL('../src/pages/Dashboard.jsx', import.meta.url), 'utf8')

// ── A RATE IS COMPUTED, NEVER AVERAGED ───────────────────────────────────

test('a totals rate is closed ÷ ran, NOT the mean of the two rows', () => {
  // Keaton asked to "average the closing rate between self gens and leads";
  // the arithmetic is the pushback. A mean of two rates is not the rate of
  // the combined population, and the gap is ugly when the populations are
  // uneven — which is the normal case, not the edge one.
  const self = { closed: 5, ran: 14 }
  const leads = { closed: 2, ran: 6 }
  const computed = rateOrNull(self.closed + leads.closed, self.ran + leads.ran)
  const mean = (rateOrNull(self.closed, self.ran) + rateOrNull(leads.closed, leads.ran)) / 2
  assert.equal(Math.round(computed * 10) / 10, 35.0, 'the true combined rate')
  assert.equal(Math.round(mean * 10) / 10, 34.5, 'the mean, which is a different number')
  assert.notEqual(Math.round(computed), Math.round(mean * 10) / 10)

  // The uneven case, which is where it stops being a rounding quibble.
  const big = rateOrNull(40, 100), small = rateOrNull(0, 2)
  assert.equal(Math.round(rateOrNull(40, 102) * 10) / 10, 39.2, 'true')
  assert.equal((big + small) / 2, 20, 'the mean says 20% of a population that closed 39%')
})

test('the totals row in My Card computes the rate rather than averaging', () => {
  // A RULE GUARD, not a value test: the figures depend on demo data, and
  // demo's appointment store is EMPTY, so the browser cannot drive this row's
  // rate at all. What has to hold is the shape of the expression.
  const m = home.match(/const tRate = ([^\n]+)/)
  assert.ok(m, 'the totals rate is computed in one place')
  assert.match(m[1], /rateOrNull\(tClosed, tRan\)/, 'closed ÷ ran through the shared rule')
  assert.ok(!/tRate\s*=\s*\(.*\+.*\)\s*\/\s*2/.test(home), 'never the mean of two rates')
  assert.match(home, /const tRan = act\.ran \+ act\.leadsRan/, 'the denominator sums both populations')
  assert.match(home, /const tClosed = act\.closed \+ act\.leadsClosed/, 'and so does the numerator')
})

// ── BLANK, NOT A DASH, where a label already explains the absence ────────

test("the Leads row's Appts set cell is BLANK, never a dash", () => {
  // Per Keaton. The row says Leads, so the reader already knows the rep did
  // not set them; a dash and its caption were both explaining what two labels
  // already said. `blank` renders an empty cell, which is not the same thing
  // as rendering the em dash `pct(null)` would give.
  assert.match(home, /<Cell blank \/>/, 'the cell is explicitly blank')
  const cell = home.match(/const Cell = \(\{[^}]*\}\) => \{([\s\S]*?)\n  \}/)
  assert.ok(cell, 'Cell is defined')
  assert.match(cell[1], /if \(blank\) return <td[^>]*\/>/, 'and blank short-circuits to an empty td')
})

// ── The call-site rules the markup depends on ────────────────────────────

test('MY CARD KEEPS BOTH SHAPES — the table is the wide one, not a replacement', () => {
  // The phone cards are what render below `xl`; deleting them in favour of
  // the table would put a five-column table on a 390px screen.
  assert.match(home, /<Card className="mb-3 hidden xl:block">/, 'the table is laptop-only')
  assert.match(home, /<div className="xl:hidden">/, 'and the phone cards are hidden at laptop width')
  assert.ok(home.includes('<GroupCard title="Self Gens">'), 'the phone group survives')
})

test('the Dashboard pairs the standings with the drill table, table first', () => {
  // The table gets the larger share because it carries six columns of figures
  // against the board's name-and-two; an even split clipped Commission.
  assert.match(dash, /xl:grid-cols-\[1\.5fr_1fr\]/, 'an uneven split, table-favoured')
  assert.match(dash, /className="xl:order-2"/, 'the board sits to the RIGHT of the table')
})

test('the Team page row carries COLUMNS at laptop and the packed line on a phone', () => {
  assert.match(team, /text-\[12px\] text-bank-fa mt-0\.5 tabular-nums xl:hidden/,
    'the one packed sub-line is phone-only')
  assert.match(team, /hidden xl:block w-\[104px\]/, 'and the columns are laptop-only')
  // EACH COLUMN NAMES ITS OWN DENOMINATOR — which is what stops a rate being
  // read without knowing what it is a rate of. Both call sites pass it.
  const calls = team.match(/cols=\{\{ ran:[\s\S]*?\` \}\}/g) || []
  assert.equal(calls.length, 2, 'both the team list and the rep list pass columns')
  for (const c of calls) assert.match(c, /rateOf: `of \$\{s\.ran\} \$\{s\.of\}`/, 'each names its denominator')
})

test('the denominator NOUN comes from the shared side rule, never written out here', () => {
  // `s.of` is whatever `sides()` resolved — "held" for a setting unit, "sat"
  // for a closer. Hard-coding a noun here is how the Dashboard and Advanced
  // stats came to print two different Close ratios for one person.
  assert.ok(!/rateOf: `of \$\{s\.ran\} (held|sat|set|assigned)`/.test(team),
    'the noun is not hard-coded at the call site')
  assert.match(team, /closeRatioSide/, 'the page reads the shared rule')
})
