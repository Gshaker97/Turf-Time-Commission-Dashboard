// Decision 12b — Appointments: 419px of chrome becomes 239 on the default
// view. Rule guards, because the thing to protect is WHICH blocks went and
// which stayed — a measurement alone cannot say that the presets survived on
// purpose while the paragraph went on purpose.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const raw = readFileSync(new URL('../src/pages/Leads.jsx', import.meta.url), 'utf8')
// COMMENTS ARE STRIPPED FOR THE "is it gone" CHECKS — this file's own comments
// quote the paragraph that was removed, and a bare text search matched those
// and reported a clean removal as a failure. Same trap as the club-prize
// guard, which was satisfied by the comment explaining its own line.
const noComments = (t) => t.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
const src = raw
const table = readFileSync(new URL('../src/components/RepActivityTable.jsx', import.meta.url), 'utf8')

test('1. THE EXPLANATORY PARAGRAPH IS GONE — the table already says it', () => {
  // "an appointment that RAN counts as an estimate… deal counts and revenue
  // always come from the Deals page" is exactly what the column sub-labels
  // say where you read them. Prose explaining what the headers state in place.
  const rendered = noComments(src)
  assert.ok(!/counts as an estimate/i.test(rendered), 'the paragraph is removed')
  assert.ok(!/always come from the Deals page/i.test(rendered))
  // ...and the check is not vacuous: the words ARE still in the file, as the
  // comment recording why they went.
  assert.match(src, /counts as an estimate/i, 'the reason is still recorded in a comment')
  // and the sub-labels that say it in place are still on the board
  assert.match(table, /they booked it/i)
})

test('2. THE THREE SELECTS FOLD, BUT THE DATE PRESETS STAY VISIBLE', () => {
  // The presets were put on screen deliberately — quick-click, no hidden
  // sliders toggle — and hiding them is a change this project has already
  // reverted once. Only the selects went behind the button.
  assert.match(src, /APPT_RANGES\.map/, 'the presets still render')
  // THE WINDOW HAS TO LOOK BEFORE THE MAP, NOT JUST AFTER IT. The first
  // version sliced forward from `APPT_RANGES.map` and so passed a mutation
  // that wrapped the whole PillGroup in `{filtOpen && …}` — the guard could
  // not see the conditional it exists to catch.
  const at = src.indexOf('aria-label="Date range"')
  const around = src.slice(Math.max(0, at - 300), at + 400)
  assert.ok(!/filtOpen/.test(around), 'and they are NOT inside the Filters popover')
  assert.match(around, /<PillGroup role="group" aria-label="Date range">/,
    'the group renders unconditionally')
  // the four selects are
  const panel = src.slice(src.indexOf('{filtOpen && ('), src.indexOf('{filtOpen && (') + 2600)
  for (const a of ['Status filter', 'Rep filter', 'Team filter', 'Attention filter']) {
    assert.ok(panel.includes(a), `${a} is inside the panel`)
  }
})

test('THE FILTERS BUTTON CARRIES A COUNT, so a filter is never on invisibly', () => {
  // Folding a control away is only safe if its STATE is not folded away with
  // it. Same rule the Deals page's Filters button follows.
  assert.match(src, /const filterCount = \[statusFilter, repFilter, teamFilter, missing\]\.filter\(Boolean\)\.length/)
  assert.match(src, /Filters\{filterCount > 0 \? ` \$\{filterCount\}` : ''\}/)
})

test('both popovers close on an outside click AND on Escape', () => {
  // A popover that only closes by re-clicking its own button is the thing
  // people report as "stuck".
  const eff = src.match(/useEffect\(\(\) => \{\n    if \(!moreOpen && !filtOpen\) return([\s\S]*?)\n  \}, \[moreOpen, filtOpen\]\)/)
  assert.ok(eff, 'one effect governs both')
  assert.match(eff[1], /mousedown/, 'an outside click closes them')
  assert.match(eff[1], /e\.key === 'Escape'/, 'and so does Escape')
  assert.match(eff[1], /removeEventListener/, 'and the listeners are cleaned up')
})

test('3. IMPORT CSV IS IN THE MORE MENU, not at full button weight above the data', () => {
  const header = src.slice(src.indexOf('<h1 className='), src.indexOf('{/* Edit history'))
  assert.match(header, /aria-label="More actions"/, 'the header carries a more-actions button')
  assert.match(header, /Import CSV/, 'and Import CSV lives inside it')
  assert.match(header, /setImportOpen\(true\)/, 'still opening the same modal')
  // it is admin-only, exactly as before
  assert.match(header, /\{isAdmin && \(/)
})

test('4. THE FEED WARNING IS ONE LINE AND IS KEPT, with a link to the fix', () => {
  // KEPT DELIBERATELY: a standing alert was wrong on the Dashboard because
  // that page is a scoreboard — this is the page where a broken feed gets
  // fixed. It just did not need a full-width bordered block for a sentence.
  assert.match(src, /CRM feed · \{feed\.text\}/, 'the line survives')
  assert.match(src, /feed\.level !== 'ok' && isAdmin/, 'and links out only when something is wrong')
  assert.match(src, /to="\/admin\?tab=settings"/, 'to where it is fixed')
  // no bordered block any more
  assert.ok(!/border: `1px solid \$\{feed\.level === 'ok'/.test(src), 'the bordered card is gone')
})

test('5. LIST | BY REP SITS BESIDE THE TITLE — it is what the page IS', () => {
  const header = src.slice(src.indexOf('<h1 className='), src.indexOf('{/* Edit history'))
  assert.match(header, /\['list', 'List'\], \['byrep', 'By rep'\]/, 'the toggle is in the header')
  // and NOT left behind in the filter row
  const filterRow = src.slice(src.indexOf('<PillGroup role="group" aria-label="Date range">'), src.indexOf('{view === \'list\' && ('))
  assert.ok(!/'By rep'/.test(filterRow), 'and not still in the filter row')
})

test('12c: THE DRILL-DOWN IS UNTOUCHED — its three details must not be lost', () => {
  // The counterparty is what the eye lands on, another team renders as an
  // amber chip, and the outcome is RepCard's own wording. None of the three
  // may be lost in a restyle; this change did not touch the component at all.
  assert.match(table, /RepCard outcome/, "RepCard's own wording is the outcome column")
  assert.match(table, /Setter/, 'setter is named')
  assert.match(table, /Closer/, 'closer is named')
  // The rows are <tr> with the handler on the row — two versions of the
  // browser probe searched `main button`, found the date presets, and
  // reported a working drill-down as broken.
  assert.match(table, /<tr key=\{r\.id\} onClick=/, 'the handler is on the row')
})
