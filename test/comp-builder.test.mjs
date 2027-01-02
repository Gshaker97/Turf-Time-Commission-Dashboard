// The builder rework (Decision 7c).
//
// Per Keaton: "The builder is very cheap feeling and isnt well outlined or
// explained. It needs polished and more robust options as well."
//
// Measured, which is what turned a feeling into a fix: 21 fields, 1,244px of
// content in an 855px modal, four abstract dropdowns and ONE line of
// explanatory text. Nobody can discover that "self-gen deals" is
// METRIC: Deals closed + WHO GETS CREDIT: Solo only — you have to multiply two
// abstract dropdowns in your head.
//
// Two pure pieces carry the fix, and they are what these tests pin:
//   • COMP_TEMPLATES — "What are you running?" replaces "Type", setting the
//     dropdowns behind the scenes. NOTHING IS REMOVED; every existing
//     combination is still reachable.
//   • creditExample  — the six credit rules shown as ONE worked deal rather
//     than six names, COMPUTED BY THE REAL SCORER so the table can never
//     claim something a contest would not pay.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COMP_TEMPLATES, applyTemplate, templateFor, creditExample,
  COMP_CREDIT_MODES, COMP_TYPES, COMP_METRICS, COMP_GOAL_MODES,
} from '../src/utils/competition.js'

// ── Templates ─────────────────────────────────────────────────────────────

test('every template sets a real type, metric and goal mode', () => {
  assert.ok(COMP_TEMPLATES.length >= 6, 'there are templates')
  for (const t of COMP_TEMPLATES) {
    if (t.key === 'custom') continue
    assert.ok(t.label && t.hint, `${t.key} is labelled and explained`)
    const p = t.patch
    assert.ok(COMP_TYPES.some(x => x.key === p.type), `${t.key}: real type (${p.type})`)
    assert.ok(COMP_METRICS.some(x => x.key === p.metric), `${t.key}: real metric (${p.metric})`)
    assert.ok(COMP_GOAL_MODES.some(x => x.key === p.goal_mode), `${t.key}: real goal (${p.goal_mode})`)
    if (p.credit_mode) assert.ok(COMP_CREDIT_MODES.some(x => x.key === p.credit_mode), `${t.key}: real credit`)
  }
})

test('"Something else" is offered and changes nothing — NOTHING IS REMOVED', () => {
  const custom = COMP_TEMPLATES.find(t => t.key === 'custom')
  assert.ok(custom, 'the escape hatch exists')
  const form = { type: 'squads', metric: 'deals', goal_mode: 'locker', credit_mode: 'split', name: 'X' }
  assert.deepEqual(applyTemplate(form, 'custom'), form, 'it is a no-op on the form')
})

test('a template sets the dropdowns behind the scenes', () => {
  const blank = { name: 'Q1', type: 'individual', metric: 'revenue', goal_mode: 'race', credit_mode: 'both' }
  const team = applyTemplate(blank, 'team_race')
  assert.equal(team.type, 'team')
  const goal = applyTemplate(blank, 'company_goal')
  assert.equal(goal.type, 'org')
  assert.equal(goal.goal_mode, 'target', 'a company goal is a target, never a race')
  const ladder = applyTemplate(blank, 'prize_ladder')
  assert.equal(ladder.goal_mode, 'locker')
})

test('applying a template KEEPS everything the template does not speak to', () => {
  // The name, dates and prize are the admin's work. A template that wiped them
  // would make switching template a destructive act.
  const form = {
    name: 'January blitz', prize: 'Steak dinner', start_date: '2027-01-01',
    end_date: '2027-01-31', rules: 'the long terms', type: 'individual',
    metric: 'revenue', goal_mode: 'race', credit_mode: 'both',
  }
  const out = applyTemplate(form, 'hit_a_number')
  for (const k of ['name', 'prize', 'start_date', 'end_date', 'rules']) {
    assert.equal(out[k], form[k], `${k} survives`)
  }
  assert.equal(out.goal_mode, 'target', 'and the template did its job')
})

test('an unknown template is a no-op, never a broken form', () => {
  const form = { type: 'team', metric: 'deals', goal_mode: 'race' }
  assert.deepEqual(applyTemplate(form, 'nonsense'), form)
  assert.deepEqual(applyTemplate(form, null), form)
})

test('templateFor names the template a saved contest matches, else custom', () => {
  assert.equal(templateFor({ type: 'team', metric: 'deals', goal_mode: 'race', credit_mode: 'both' }), 'team_race')
  // A contest nothing matches reads as custom rather than mislabelling itself.
  assert.equal(templateFor({ type: 'squads', metric: 'revenue', goal_mode: 'locker' }), 'custom')
  assert.equal(templateFor(null), 'custom')
})

test('THE BRACKET TEMPLATE ARRIVED WITH THE FEATURE (7b), flag and all', () => {
  // This guard used to assert the OPPOSITE — "a Bracket button that silently
  // produces an ordinary head-to-head is worse than no button". 7b built
  // brackets, so the slot it was holding is now filled, and what it pins
  // instead is that the template actually turns the bracket ON. A template
  // that set the dropdowns and left `bracket.on` false is precisely the
  // silent-no-op the original guard existed to prevent.
  const t = COMP_TEMPLATES.find(x => x.key === 'bracket')
  assert.ok(t, 'a bracket template is offered')
  assert.equal(t.patch?.bracket?.on, true, 'and it switches the bracket on')
})

// ── The worked deal ───────────────────────────────────────────────────────

test('the credit table is COMPUTED BY THE SCORER, and matches the agreed figures', () => {
  const rows = creditExample(10000)
  const get = (k) => rows.find(r => r.key === k)
  // Jeremy sets it, Stephen closes it, $10,000.
  assert.deepEqual([get('both').setter, get('both').closer], [10000, 10000])
  assert.deepEqual([get('split').setter, get('split').closer], [5000, 5000])
  assert.deepEqual([get('lead_bonus').setter, get('lead_bonus').closer], [10000, 5000])
  assert.deepEqual([get('setter').setter, get('setter').closer], [10000, 0])
  assert.deepEqual([get('closer').setter, get('closer').closer], [0, 10000])
  // The row that teaches something undiscoverable without saving a contest:
  // under Solo only this deal does not count AT ALL.
  assert.deepEqual([get('self_gen').setter, get('self_gen').closer], [0, 0])
})

test('every credit mode gets a row, in the order the dropdown lists them', () => {
  const rows = creditExample(10000)
  assert.deepEqual(rows.map(r => r.key), COMP_CREDIT_MODES.map(m => m.key))
})

test('the table carries PLAIN-ENGLISH rule names, not engine keys', () => {
  // "Nobody ever has to learn what lead_bonus means."
  const rows = creditExample(10000)
  for (const r of rows) {
    assert.ok(r.rule && r.rule.length > 2, `${r.key} has a rule name`)
    assert.ok(!/lead_bonus|self_gen/.test(r.rule), `${r.key}'s name is not an engine key`)
  }
})

test('the example scales with the amount it is given', () => {
  const rows = creditExample(4000)
  const split = rows.find(r => r.key === 'split')
  assert.equal(split.setter, 2000)
  assert.equal(split.closer, 2000)
})

test('lead_bonus follows the contest\'s OWN closer share, not a hard-coded half', () => {
  // credit_split_pct is the closer's share (015). A builder showing a flat 50%
  // while the contest is set to 25% would be lying on screen.
  const rows = creditExample(10000, { credit_split_pct: 0.25 })
  assert.equal(rows.find(r => r.key === 'lead_bonus').closer, 2500)
  assert.equal(rows.find(r => r.key === 'split').closer, 2500)
  assert.equal(rows.find(r => r.key === 'split').setter, 7500, 'split still conserves the deal')
  // control: lead_bonus does NOT conserve — the setter keeps a full credit
  assert.equal(rows.find(r => r.key === 'lead_bonus').setter, 10000)
})
