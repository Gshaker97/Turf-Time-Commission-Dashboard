// profiles.sales_role is TWO values plus unset since migration 066.
//
// The point of these tests is not the label list — it is that the Close
// ratio's denominator comes from ONE rule. Before 066 the Dashboard and
// Advanced stats each decided it with their own expression and disagreed on
// 'both': the Dashboard read it as a closer, Advanced stats as a setter, so
// one person's Close ratio differed between two screens.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  SALES_ROLES, SALES_ROLE_LABEL, salesRole,
  isSetterRole, isCloserRole, closeRatioSide, showsSetterPanel, listsAsSetter,
} from '../src/utils/salesRole.js'

test('there are exactly two sales roles, and "both" is not one', () => {
  assert.deepEqual(SALES_ROLES, ['setter', 'closer'])
  assert.deepEqual(Object.keys(SALES_ROLE_LABEL).sort(), ['closer', 'setter'])
  assert.equal(SALES_ROLE_LABEL.both, undefined)
})

test('a stale "both" reads as unset, never as its old self', () => {
  // A browser holding pre-066 data, or a row written before the migration
  // ran, must not throw someone off a list — it reads as "not set".
  assert.equal(salesRole('both'), null)
  assert.equal(salesRole('BOTH'), null)
  assert.equal(salesRole('nonsense'), null)
  assert.equal(salesRole(null), null)
  assert.equal(salesRole('setter'), 'setter')
  assert.equal(salesRole('closer'), 'closer')
})

test('unset belongs to both lists; a set role belongs to exactly one', () => {
  assert.equal(isSetterRole(null), true)
  assert.equal(isCloserRole(null), true)

  assert.equal(isSetterRole('setter'), true)
  assert.equal(isCloserRole('setter'), false)

  assert.equal(isCloserRole('closer'), true)
  // A closer DOES set — that is why 'both' was redundant — but listing every
  // closer under "Setters" would make that filter select the whole roster.
  assert.equal(isSetterRole('closer'), false)
})

test('closeRatioSide: a set role decides outright, whatever the activity', () => {
  assert.equal(closeRatioSide('closer', { set: 40 }), 'closer')
  assert.equal(closeRatioSide('closer', { set: 0 }), 'closer')
  assert.equal(closeRatioSide('setter', { set: 0 }), 'setter')
  assert.equal(closeRatioSide('setter', { set: 40 }), 'setter')
})

test('closeRatioSide: with no role, their own booking decides', () => {
  // Someone who booked nothing cannot be read as a setter.
  assert.equal(closeRatioSide(null, { set: 12 }), 'setter')
  assert.equal(closeRatioSide(null, { set: 0 }), 'closer')
  assert.equal(closeRatioSide(null, {}), 'closer')
  assert.equal(closeRatioSide(null), 'closer')
})

test('a stale "both" no longer picks a side of its own', () => {
  // THE WHOLE POINT. The old Dashboard expression sent 'both' to the closer
  // view and the old Advanced stats expression sent it to the setter view.
  // It now falls through to the unset rule, which both pages share — so the
  // two screens agree on it even on data written before 066.
  assert.equal(closeRatioSide('both', { set: 12 }), 'setter')
  assert.equal(closeRatioSide('both', { set: 0 }), 'closer')
})

// ── A closer sets as well: showsSetterPanel / listsAsSetter ─────────
// 066 moved everyone off 'both' to 'closer', and because both gates read
// `isSetterRole`, those people silently LOST their "As a setter" panel and
// dropped off the Setters list. Per Keaton: "i didnt want any stats to change
// for anyone." Keyed on work done, since the column that told them apart from
// a pure closer no longer exists.

test('a closer who has set keeps their setter panel and their list row', () => {
  // The exact case 066 broke: formerly 'both', now 'closer', real sets.
  assert.equal(showsSetterPanel('closer', { set: 12 }), true)
  assert.equal(listsAsSetter('closer', { set: 12 }), true)
  assert.equal(showsSetterPanel('closer', { doors: 40 }), true)
  assert.equal(listsAsSetter('closer', { doors: 40 }), true)
})

test('the panel also opens on owned deals, because the appointment feed is incomplete', () => {
  // A rep can own deals with no appointment ever logged. Gating the panel on
  // appointments alone would hide their real revenue -- the silent hiding this
  // whole change exists to undo.
  assert.equal(showsSetterPanel('closer', { set: 0, doors: 0, deals: 3 }), true)
  assert.equal(showsSetterPanel('closer', { set: 0, doors: 0, revenue: 48000 }), true)
})

test('but owning a deal does NOT put a closer on the Setters list', () => {
  // A deal with no setter recorded credits its CLOSER (`saleOwnerId`), so
  // counting deals here would list every closer and the tab would stop being
  // a list of setters. This is the one place the two predicates must differ.
  assert.equal(listsAsSetter('closer', { set: 0, doors: 0, deals: 3, revenue: 48000 }), false)
  assert.equal(showsSetterPanel('closer', { set: 0, doors: 0, deals: 3, revenue: 48000 }), true)
})

test('a closer with nothing at all gets neither', () => {
  // The control: without it, both tests above would pass just as well if the
  // predicates were `() => true`.
  const nothing = { set: 0, doors: 0, deals: 0, revenue: 0 }
  assert.equal(showsSetterPanel('closer', nothing), false)
  assert.equal(listsAsSetter('closer', nothing), false)
  assert.equal(showsSetterPanel('closer'), false)
  assert.equal(listsAsSetter('closer'), false)
})

test('setters and unset people are unaffected', () => {
  // Their panel and list membership must not move in either direction.
  const nothing = { set: 0, doors: 0, deals: 0, revenue: 0 }
  assert.equal(showsSetterPanel('setter', nothing), true)
  assert.equal(listsAsSetter('setter', nothing), true)     // declared: listed regardless
  assert.equal(showsSetterPanel(null, nothing), true)
  assert.equal(listsAsSetter(null, nothing), false)        // unset + idle: not listed, as before
  assert.equal(showsSetterPanel('both', nothing), true)    // stale value = unset
})

test('neither predicate is isSetterRole, which still has to stay exclusive', () => {
  // Merging them is what would break the Dashboard's Setters filter pill: a
  // closer who sets must be TRUE here and FALSE there, or the pill selects the
  // whole roster.
  assert.equal(showsSetterPanel('closer', { set: 5 }), true)
  assert.equal(listsAsSetter('closer', { set: 5 }), true)
  assert.equal(isSetterRole('closer'), false)
})

test('restoring the panel does not drag the close ratio back with it', () => {
  // The denominator stays the closer's. Moving it would re-create the
  // two-screens-disagree bug that 066 removed.
  assert.equal(closeRatioSide('closer', { set: 12 }), 'closer')
})

test('Advanced stats gates both surfaces on work, not on the role alone', () => {
  const adv = readFileSync(new URL('../src/pages/AdvancedStats.jsx', import.meta.url), 'utf8')
  assert.match(adv, /showsSetterPanel\(me\.sales_role, meRow\)/)
  assert.match(adv, /listsAsSetter\(p\.salesRole, p\)/)
  // The old role-only gates are gone from both -- the mutation that would
  // silently take the panel away again.
  assert.equal(/isSetterRole\(me\.sales_role\)|isSetter\(me\.sales_role\)/.test(adv), false,
    'the setter panel is gated on the role alone again')
  assert.equal(/isSetter(?:Role)?\(p\.salesRole\)/.test(adv), false,
    'the Setters list is gated on the role alone again')
})

// ── Rule guards: the retired value must not creep back into the UI ─────────
const SRC = [
  'src/pages/Dashboard.jsx',
  'src/pages/AdvancedStats.jsx',
  'src/pages/Home.jsx',
  'src/components/UserModal.jsx',
  'src/lib/demoData.js',
].map(f => [f, readFileSync(new URL('../' + f, import.meta.url), 'utf8')])

test('no page tests a role against "both" any more', () => {
  // Grep for the CODE shapes it could come back as, not the bare word — the
  // comments explaining why it went must not trip this.
  //
  // IT MATCHES ANY `=== 'both'`, not only one sitting next to the literal
  // text "sales_role". The first version required that proximity and so
  // missed `role === 'closer' || role === 'both'`, where the variable is
  // already named `role` — which is exactly the line being guarded, and it
  // passed a mutation check. The competition files' `credit_mode: 'both'` is
  // a different column entirely and none of these five files compares to it.
  const bad = /[=!]==?\s*['"]both['"]|['"]both['"]\s*[=!]==?|<option value="both"/
  for (const [file, src] of SRC) {
    assert.equal(bad.test(src), false, `${file} still branches on the retired 'both'`)
  }
})

test('demo data carries no "both" sales role', () => {
  const demo = SRC.find(([f]) => f.endsWith('demoData.js'))[1]
  const block = demo.slice(demo.indexOf('DEMO_SALES_ROLE'), demo.indexOf('DEMO_SALES_ROLE') + 500)
  assert.equal(/['"]both['"]/.test(block), false, 'a demo user is still on the retired role')
})

test('both pages import the shared rule rather than rolling their own', () => {
  for (const f of ['src/pages/Dashboard.jsx', 'src/pages/AdvancedStats.jsx']) {
    const src = SRC.find(([n]) => n === f)[1]
    assert.match(src, /closeRatioSide/, `${f} must use the shared close-ratio rule`)
    assert.match(src, /from '\.\.\/utils\/salesRole'/, `${f} must import it`)
  }
})

test('nothing decides the close-ratio side with its own expression', () => {
  // A NAME APPEARING IN A FILE PROVES NOTHING — the import line alone
  // satisfied the test above, so reverting Advanced stats to its old
  // expression passed a mutation check. This pins the SHAPE that was the
  // bug: a "closer but not a setter" test, which is the only way to get a
  // third answer out of a two-value column.
  const twoSided = /isCloser\([^)]*\)\s*&&\s*!\s*isSetter\(/
  for (const [file, src] of SRC) {
    assert.equal(twoSided.test(src), false,
      `${file} decides the close-ratio side itself — call closeRatioSide instead`)
  }
  // And any Close ratio column that looks at a PERSON's role must pick its
  // side with the shared rule. There is deliberately one that does NOT look
  // at a role at all — TEAM_COLS, because a team is a group and a group is
  // always the setting unit — so this tests the columns that branch, not
  // every column called "Close ratio". (Slicing to the first match found
  // that one and failed on correct code.)
  const adv = SRC.find(([f]) => f.endsWith('AdvancedStats.jsx'))[1]
  const lines = adv.split('\n').filter(l => l.includes("label: 'Close ratio'"))
  assert.ok(lines.length > 0, 'the Close ratio column should still exist')
  let roleAware = 0
  for (const l of lines) {
    if (!l.includes('sales_role')) continue
    roleAware++
    assert.match(l, /closeRatioSide/,
      'a per-person Close ratio must pick its side with closeRatioSide')
  }
  assert.equal(roleAware, 1, 'exactly one Close ratio column reads a person\'s role')
})

test('the migration narrows the CHECK and migrates the data first', () => {
  const sql = readFileSync(new URL('../supabase/migrations/066_sales_role_drop_both.sql', import.meta.url), 'utf8')
  const update = sql.indexOf("UPDATE profiles SET sales_role = 'closer' WHERE sales_role = 'both'")
  const check = sql.indexOf("CHECK (sales_role IS NULL OR sales_role IN ('setter', 'closer'))")
  assert.ok(update > -1, 'it must move everyone off the retired value')
  assert.ok(check > -1, 'it must narrow the CHECK to two values')
  // Tightening first would fail on exactly the rows the UPDATE exists to fix.
  assert.ok(update < check, 'the UPDATE must run BEFORE the new CHECK')
  assert.match(sql, /NOTIFY pgrst, 'reload schema'/, 'PostgREST caches the schema')
})
