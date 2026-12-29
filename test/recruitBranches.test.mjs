// RECRUITING BRANCHES (migration 068) — the shape of one team column.
//
// Per Keaton: "everyone who is non-recruited rep, i would want in the same
// line as Jordan, not indented. Then every person who is recruited by someone
// on the team, has the indent but its not a growing staircase."
//
// Four things are worth pinning, and three of them are about NOT nesting:
//   • depth is 0 or 1 and never 2 — a recruit's own recruits stay at 1.
//   • an unrecruited rep shares the top line with the lead, so an empty
//     column renders exactly as it does today.
//   • a recruiter who is not in the column (deactivated, so in the drawer)
//     drops their people back to the main line — Keaton's leave rule, which
//     falls out of the lookup rather than needing a branch of its own.
//   • a cycle still lists everybody. A ring has no top, so a naive walk would
//     silently drop every person in it off the chart.
import test from 'node:test'
import assert from 'node:assert/strict'
import { recruitBranches, wouldLoop, recruiterLabels } from '../src/utils/team.js'

const P = (id, by = null) => ({ id, name: id, recruited_by: by })
const shape = (rows) => rows.map(r => `${'  '.repeat(r.depth)}${r.user.id}`)

// Jordan leads. Jeremy, Cody and Tyler came in on their own. Jeremy recruited
// Matt and Dayton; Cody recruited John. (Keaton's own worked example.)
const TEAM = [P('jordan'), P('jeremy'), P('matt', 'jeremy'), P('dayton', 'jeremy'),
              P('cody'), P('john', 'cody'), P('tyler')]

test('the lead and everyone unrecruited share the top line', () => {
  const rows = recruitBranches(TEAM)
  const top = rows.filter(r => r.depth === 0).map(r => r.user.id)
  assert.deepEqual(top, ['jordan', 'jeremy', 'cody', 'tyler'])
})

test('a recruit sits directly under their recruiter', () => {
  assert.deepEqual(shape(recruitBranches(TEAM)), [
    'jordan',
    'jeremy',
    '  matt',
    '  dayton',
    'cody',
    '  john',
    'tyler',
  ])
})

test('every row carries who recruited them, or nobody', () => {
  const by = Object.fromEntries(recruitBranches(TEAM).map(r => [r.user.id, r.by?.id ?? null]))
  assert.equal(by.matt, 'jeremy')
  assert.equal(by.john, 'cody')
  assert.equal(by.jeremy, null, 'an unrecruited rep names nobody')
  assert.equal(by.jordan, null)
})

test('NOTHING is ever deeper than one indent', () => {
  // john was recruited by cody; seth by john; ava by seth. Three generations.
  const deep = [P('jordan'), P('cody'), P('john', 'cody'), P('seth', 'john'), P('ava', 'seth')]
  const rows = recruitBranches(deep)
  assert.deepEqual(shape(rows), ['jordan', 'cody', '  john', '  seth', '  ava'])
  assert.equal(Math.max(...rows.map(r => r.depth)), 1, 'depth never reaches 2')
  // …and the chain is still readable, because the card names the recruiter.
  const by = Object.fromEntries(rows.map(r => [r.user.id, r.by?.id ?? null]))
  assert.equal(by.seth, 'john')
  assert.equal(by.ava, 'seth')
})

test('a recruiter who is not in the column drops their people to the main line', () => {
  // Jack recruited Matt and then left — he is in the deactivated drawer, so he
  // is not in this list at all. Matt must not vanish or hang off a ghost.
  const rows = recruitBranches([P('jordan'), P('matt', 'jack-who-left'), P('tyler')])
  assert.deepEqual(shape(rows), ['jordan', 'matt', 'tyler'])
  assert.equal(rows.find(r => r.user.id === 'matt').by, null, 'no "by" line for a recruiter who is gone')
})

test('a cycle still lists everyone', () => {
  // a→b→a. A ring has no top; walking up from either forever would emit neither.
  const rows = recruitBranches([P('jordan'), P('a', 'b'), P('b', 'a')])
  assert.deepEqual(shape(rows).sort(), ['a', 'b', 'jordan'], 'all three are on the chart')
  assert.ok(rows.every(r => r.depth === 0), 'a looped pair falls back to the top line')
})

test('the lead is never nested under one of their own reps', () => {
  // A stray recruited_by on the head would otherwise hang the whole column
  // off a rep, which reads as a broken chart rather than as data.
  const rows = recruitBranches([P('jordan', 'tyler'), P('tyler')])
  assert.deepEqual(shape(rows), ['jordan', 'tyler'])
})

test('an empty column renders exactly as it does today', () => {
  const flat = [P('jordan'), P('a'), P('b'), P('c')]
  const rows = recruitBranches(flat)
  assert.deepEqual(shape(rows), ['jordan', 'a', 'b', 'c'])
  assert.ok(rows.every(r => r.depth === 0 && r.by === null))
})

test('order is preserved — the caller sorts, this only groups', () => {
  const rows = recruitBranches([P('lead'), P('zoe'), P('amy'), P('bob', 'zoe')])
  assert.deepEqual(shape(rows), ['lead', 'zoe', '  bob', 'amy'])
})

test('nobody is listed twice, and nobody is lost', () => {
  const rows = recruitBranches(TEAM)
  assert.equal(rows.length, TEAM.length)
  assert.equal(new Set(rows.map(r => r.user.id)).size, TEAM.length)
})

// ── the loop guard on the way IN ──────────────────────────────────────────
test('wouldLoop catches a ring before it is written', () => {
  const people = [P('a'), P('b', 'a'), P('c', 'b')]
  assert.ok(wouldLoop('a', 'c', people), 'a recruited by c closes a→b→c→a')
  assert.ok(wouldLoop('a', 'a', people), 'nobody recruits themselves')
  assert.ok(wouldLoop('a', 'b', people), 'a recruited by b closes a→b→a')
  // The control: a legitimate assignment is NOT refused.
  assert.ok(!wouldLoop('c', 'a', people), 'c already descends from a — re-pointing is fine')
  assert.ok(!wouldLoop('d', 'a', [...people, P('d')]), 'a fresh recruit is fine')
  assert.ok(!wouldLoop('a', null, people), 'clearing it is always fine')
})

// ── WHICH ROWS PRINT "by <name>" ──────────────────────────────────────────
// Per Keaton: "dont need the label of who recruited them since thats already
// show by their line." The branch elbow points at the row directly above, so
// the label is redundant for a first-generation recruit — which is almost
// everyone. It has to survive for the one case the single indent cannot draw.
test('a first-generation recruit prints no label — the line already says it', () => {
  const rows = recruitBranches([P('jordan'), P('jeremy'), P('matt', 'jeremy'), P('dayton', 'jeremy')])
  const labels = recruiterLabels(rows.slice(1), rows[0].user)
  assert.deepEqual(labels.map(b => b?.id ?? null), [null, null, null],
    'jeremy sits above matt, matt above dayton — but both were recruited by jeremy')
  // The control: the ENGINE still knows, it is only the drawing that is quiet.
  assert.equal(rows.find(r => r.user.id === 'dayton').by.id, 'jeremy')
})

test('a SECOND-generation recruit still prints it — nothing else names them', () => {
  // cody recruited john; john recruited seth. Both render at depth 1, so the
  // row above seth is john's SIBLING position, not seth's recruiter.
  const rows = recruitBranches([P('jordan'), P('cody'), P('john', 'cody'), P('seth', 'john')])
  assert.deepEqual(shape(rows), ['jordan', 'cody', '  john', '  seth'])
  const labels = recruiterLabels(rows.slice(1), rows[0].user)
  assert.deepEqual(labels.map(b => b?.id ?? null), [null, null, 'john'],
    'john is under cody so stays quiet; seth is under john and says so')
})

test('the HEAD owns the first trunk, so their own recruits stay quiet', () => {
  const rows = recruitBranches([P('jordan'), P('matt', 'jordan'), P('ava', 'jordan')])
  const labels = recruiterLabels(rows.slice(1), rows[0].user)
  assert.deepEqual(labels.map(b => b?.id ?? null), [null, null], 'both hang off jordan\'s own trunk')
})

test('EVERY sibling on one trunk stays quiet, not just the first', () => {
  // This is what comparing against the previous ROW got wrong: dayton's
  // neighbour above is matt, but the trunk they are both on is jeremy's.
  const rows = recruitBranches([P('jordan'), P('jeremy'), P('matt', 'jeremy'),
                                P('dayton', 'jeremy'), P('ava', 'jeremy')])
  const labels = recruiterLabels(rows.slice(1), rows[0].user)
  assert.deepEqual(labels.map(b => b?.id ?? null), [null, null, null, null])
  // The control: one of them recruited by someone ELSE does print.
  const mixed = recruitBranches([P('jordan'), P('jeremy'), P('matt', 'jeremy'), P('dayton', 'matt')])
  assert.deepEqual(recruiterLabels(mixed.slice(1), mixed[0].user).map(b => b?.id ?? null),
    [null, null, 'matt'])
})

test('a second trunk resets it', () => {
  // cody opens his own trunk further down the column; his recruit is quiet,
  // and jeremy's people before him were quiet for their own trunk.
  const rows = recruitBranches([P('jordan'), P('jeremy'), P('matt', 'jeremy'),
                                P('cody'), P('john', 'cody')])
  assert.deepEqual(shape(rows), ['jordan', 'jeremy', '  matt', 'cody', '  john'])
  assert.deepEqual(recruiterLabels(rows.slice(1), rows[0].user).map(b => b?.id ?? null),
    [null, null, null, null])
})

test('an unrecruited rep never prints a label', () => {
  const rows = recruitBranches([P('jordan'), P('a'), P('b')])
  assert.deepEqual(recruiterLabels(rows.slice(1), rows[0].user), [null, null])
})
