// The team-name convention (Keaton, Dec 2026): "It should be 'Jared Aguilar's
// team'? It should be Team Aguilar."
//
// And the fallback: teamLabel(null) returned the literal string 'Team', which
// rendered as a bare "Team" under a rep on no team (seen live on the
// Appointments by-rep board). 'Unassigned' is the word the rest of the site
// already uses for that case — two call sites were writing it themselves to
// work around the default.
import test from 'node:test'
import assert from 'node:assert/strict'
import { teamLabel, teamShortLabel } from '../src/utils/team.js'

test('a team is named Team <surname>, never "<full name>\'s Team"', () => {
  assert.equal(teamLabel({ name: 'Jared Aguilar' }), 'Team Aguilar')
  assert.equal(teamLabel({ name: 'Colt Niznik' }), 'Team Niznik')
  assert.equal(teamLabel({ name: 'JC Correa' }), 'Team Correa')
})

test('no label anywhere carries the possessive form', () => {
  // The rule, not today's three names: pinning the shape stops the old
  // convention creeping back through one forgotten branch.
  for (const head of [{ name: 'Jared Aguilar' }, { name: 'Madonna' }, { name: '' }, {}]) {
    assert.ok(!/'s Team/i.test(teamLabel(head)), `"${teamLabel(head)}" must not be possessive`)
  }
})

test('a single-word name still works', () => {
  assert.equal(teamLabel({ name: 'Madonna' }), 'Team Madonna')
})

test('the official team_name always wins', () => {
  assert.equal(teamLabel({ name: 'Danny Jones', team_name: 'Backyard Buccaneers' }), 'Backyard Buccaneers')
  // A dissolved team keeps its name — the reason team_name lives on the profile.
  assert.equal(teamLabel({ name: 'Danny Jones', team_name: '  Backyard Buccaneers  ' }), 'Backyard Buccaneers')
})

test('a blank team_name falls through to the convention, it does not win', () => {
  assert.equal(teamLabel({ name: 'Jared Aguilar', team_name: '   ' }), 'Team Aguilar')
  assert.equal(teamLabel({ name: 'Jared Aguilar', team_name: '' }), 'Team Aguilar')
})

test('no head at all is Unassigned, never a bare "Team"', () => {
  for (const nothing of [null, undefined]) {
    assert.equal(teamLabel(nothing), 'Unassigned')
    assert.equal(teamShortLabel(nothing), 'Unassigned')
  }
})

test('a head with no name is still a team, not Unassigned', () => {
  // A nameless head is a data problem, not an absent team — calling it
  // Unassigned would move its deals out of a team that exists.
  assert.equal(teamLabel({ id: 'x' }), 'Team')
  assert.equal(teamLabel({ id: 'x', name: '' }), 'Team')
})

test('the short label is the surname, matching the long one', () => {
  assert.equal(teamShortLabel({ name: 'Jared Aguilar' }), 'Aguilar')
  assert.equal(teamShortLabel({ name: 'Danny Jones', team_name: 'Backyard Buccaneers' }), 'Backyard Buccaneers')
})
