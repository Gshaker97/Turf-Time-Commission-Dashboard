// Deactivating a rep pulls them out of live contests; adding one offers the
// live contests to enter them in. Both read ONE rule so they cannot disagree
// about who is entered where.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isLiveComp, liveComps, compHasRep, removeRepPatch, addRepPatch,
  joinableComps, liveCompsWithRep,
} from '../src/utils/compRoster.js'

const TODAY = '2026-06-15'
const base = { type: 'individual', participant_ids: [], active: true }
const running  = { ...base, id: 'run',  start_date: '2026-01-01', end_date: '2026-12-31' }
const upcoming = { ...base, id: 'soon', start_date: '2026-09-01', end_date: '2026-12-31' }
const finished = { ...base, id: 'done', start_date: '2025-01-01', end_date: '2025-12-31' }
const switchedOff = { ...running, id: 'off', active: false }

test('live means running or not started — never finished or switched off', () => {
  assert.equal(isLiveComp(running, TODAY), true)
  assert.equal(isLiveComp(upcoming, TODAY), true)
  assert.equal(isLiveComp(finished, TODAY), false)
  assert.equal(isLiveComp(switchedOff, TODAY), false)
  assert.deepEqual(liveComps([running, upcoming, finished, switchedOff], TODAY).map(c => c.id), ['run', 'soon'])
})

test('A FINISHED CONTEST IS NEVER TOUCHED — that would rewrite who won', () => {
  const old = { ...finished, participant_ids: ['u1', 'u2'] }
  // The rep IS in it, and the patch would work — the guard is that the
  // caller only ever asks about live contests.
  assert.equal(compHasRep(old, 'u1'), true)
  assert.deepEqual(liveCompsWithRep([old], 'u1', TODAY), [],
    'a finished contest is not offered for removal')
  assert.deepEqual(joinableComps([old], 'u3', TODAY), [],
    'and not offered to join either')
})

test('an entrant is found in participant_ids or in a squad side', () => {
  assert.equal(compHasRep({ ...running, participant_ids: ['u1'] }, 'u1'), true)
  const squad = { ...running, type: 'squads', sides: [{ id: 's1', rep_ids: ['u2'], team_ids: ['t9'] }] }
  assert.equal(compHasRep(squad, 'u2'), true)
  assert.equal(compHasRep(squad, 't9'), true, 'a team head named on a side counts too')
  assert.equal(compHasRep(squad, 'u3'), false)
  assert.equal(compHasRep(null, 'u1'), false)
  assert.equal(compHasRep(running, null), false)
})

test('removal takes them out of every list they appear in', () => {
  const p = removeRepPatch({ ...running, participant_ids: ['u1', 'u2'] }, 'u1')
  assert.deepEqual(p, { participant_ids: ['u2'] })

  const squad = {
    ...running, type: 'squads', participant_ids: ['u1'],
    sides: [{ id: 's1', name: 'A', rep_ids: ['u1', 'u2'], team_ids: [] },
            { id: 's2', name: 'B', rep_ids: ['u3'], team_ids: ['u1'] }],
  }
  const q = removeRepPatch(squad, 'u1')
  assert.deepEqual(q.participant_ids, [])
  assert.deepEqual(q.sides.map(s => s.rep_ids), [['u2'], ['u3']])
  assert.deepEqual(q.sides.map(s => s.team_ids), [[], []])
  assert.equal(q.sides[0].name, 'A', 'the side keeps everything else about it')
})

test('removal is null when there is nothing to remove', () => {
  assert.equal(removeRepPatch({ ...running, participant_ids: ['u2'] }, 'u1'), null)
  // Null, not an empty patch — the caller counts how many contests it changed.
  assert.equal(removeRepPatch({ ...running, participant_ids: [] }, 'u1'), null)
})

test('adding enters them in an individual contest, once', () => {
  assert.deepEqual(addRepPatch({ ...running, participant_ids: ['u2'] }, 'u1'),
    { participant_ids: ['u2', 'u1'] })
  assert.equal(addRepPatch({ ...running, participant_ids: ['u1'] }, 'u1'), null,
    'already in, so not offered')
})

test('a contest with no list of reps is not offered', () => {
  // company derives entrants from the roster by role — nothing to join.
  assert.equal(addRepPatch({ ...running, type: 'company' }, 'u1'), null)
  // team and team_avg list HEADS; a new rep is not an entrant there.
  assert.equal(addRepPatch({ ...running, type: 'team' }, 'u1'), null)
  assert.equal(addRepPatch({ ...running, type: 'team_avg' }, 'u1'), null)
})

test('a squad is only offered when there is one side to join', () => {
  const one = { ...running, type: 'squads', sides: [{ id: 's1', rep_ids: ['u2'] }] }
  assert.deepEqual(addRepPatch(one, 'u1').sides[0].rep_ids, ['u2', 'u1'])
  // With several sides there is no obvious one — that choice belongs in the
  // contest editor, not in a yes/no prompt.
  const two = { ...running, type: 'squads', sides: [{ id: 's1', rep_ids: [] }, { id: 's2', rep_ids: [] }] }
  assert.equal(addRepPatch(two, 'u1'), null)
})

test('the two lists are the ones the two actions offer', () => {
  const comps = [
    { ...running,  id: 'a', participant_ids: ['u1'] },
    { ...upcoming, id: 'b', participant_ids: [] },
    { ...finished, id: 'c', participant_ids: ['u1'] },
    { ...running,  id: 'd', type: 'company' },
  ]
  assert.deepEqual(liveCompsWithRep(comps, 'u1', TODAY).map(c => c.id), ['a'])
  assert.deepEqual(joinableComps(comps, 'u1', TODAY).map(c => c.id), ['b'],
    'already in a, finished c, and d has no list')
})
