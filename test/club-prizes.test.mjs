// Clubs absorb a prize (Decision 7j).
//
// Per Keaton, asked whether revenue clubs and the prize locker should be
// merged: "I say the clubs are in there as a standing thing and I'd probably
// want to include prizes on them with only some of the higher tiers."
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  clubLadder, clubFor, nextClub, clubProgress,
  clubPrizeOf, hasClubPrize, clubPrizeRungs, nextClubPrize, earnedClubPrizes,
  clubLadderView,
} from '../src/utils/standings.js'

// Only the top two rungs pay — which is the shape Keaton described.
const L = clubLadder({ year: [
  { at: 10000, name: '$10k Club' },
  { at: 25000, name: '$25k Club' },
  { at: 50000, name: '$50k Club', prize: 'Steak dinner' },
  { at: 100000, name: '$100k Club', prize: 'Season tickets' },
] }, 'year')

test('NO MIGRATION — a prize rides through the ladder reader untouched', () => {
  assert.equal(L[2].prize, 'Steak dinner')
  assert.equal(L[0].prize, undefined)      // control: most rungs carry nothing
})

test('a blank or whitespace prize is NOT a prize', () => {
  // The money-line-with-no-label fault: "$50k Club — " reads as a bug. Same
  // rule `compPrizes` applies to a blank place row.
  for (const p of [undefined, null, '', '   ']) {
    assert.equal(hasClubPrize({ at: 1, prize: p }), false)
    assert.equal(clubPrizeOf({ at: 1, prize: p }), null)
  }
  assert.equal(clubPrizeOf({ at: 1, prize: '  Lunch ' }), 'Lunch')   // control, trimmed
})

test('ONLY SOME RUNGS PAY, and that is the signal', () => {
  assert.deepEqual(clubPrizeRungs(L).map(r => r.at), [50000, 100000])
  // a ladder where nothing pays is the normal starting state, not an error
  const plain = clubLadder({ year: [{ at: 5000, name: 'A' }] }, 'year')
  assert.deepEqual(clubPrizeRungs(plain), [])
})

test('THE NEXT PRIZE IS NOT THE NEXT CLUB', () => {
  // At $12,600 the next CLUB is $25k (no prize); the next PRIZE is $50k.
  assert.equal(nextClub(12600, L).at, 25000)
  assert.equal(nextClubPrize(12600, L).at, 50000)
  assert.equal(nextClubPrize(12600, L).prize, 'Steak dinner')
  // ...and on a rung that does pay, the two coincide
  assert.equal(nextClub(44000, L).at, 50000)
  assert.equal(nextClubPrize(44000, L).at, 50000)
})

test('no prize left to chase reads as null, never as the top rung again', () => {
  assert.equal(nextClubPrize(120000, L), null)
  assert.equal(nextClubPrize(0, []), null)
  assert.equal(nextClubPrize(60000, L).at, 100000)   // control
})

test('A PRIZE EARNED STAYS EARNED, even though a CLUB is only the highest', () => {
  // This is what lets the two ideas share one ladder. The club is singular
  // (an identity); the prizes are cumulative (the locker's own rule).
  assert.equal(clubFor(120000, L).name, '$100k Club')
  assert.deepEqual(earnedClubPrizes(120000, L).map(r => r.prize),
    ['Steak dinner', 'Season tickets'])
  assert.deepEqual(earnedClubPrizes(60000, L).map(r => r.prize), ['Steak dinner'])
  assert.deepEqual(earnedClubPrizes(9000, L), [])
})

test('a threshold is met with >= — hitting the number is hitting it', () => {
  assert.deepEqual(earnedClubPrizes(50000, L).map(r => r.at), [50000])
  assert.deepEqual(earnedClubPrizes(49999.99, L), [])   // control
})

test('THE TILE RENDERS BIGGEST-FIRST', () => {
  // Per Keaton's earlier call on the locker: "smaller prizes on bottom and
  // they scroll up to see the bigger items."
  const view = clubLadderView(30000, L)
  assert.deepEqual(view.map(r => r.at), [100000, 50000, 25000, 10000])
})

test('each rung says whether it is cleared, what it pays and what is left', () => {
  const view = clubLadderView(30000, L)
  const by = Object.fromEntries(view.map(r => [r.at, r]))
  assert.equal(by[10000].cleared, true)
  assert.equal(by[25000].cleared, true)
  assert.equal(by[50000].cleared, false)
  assert.equal(by[50000].toGo, 20000)
  assert.equal(by[25000].toGo, 0, 'a cleared rung has nothing left to go')
  // the one being chased, and the next one that PAYS, are marked separately
  assert.equal(by[50000].isNext, true)
  assert.equal(by[50000].isNextPrize, true)
  const low = Object.fromEntries(clubLadderView(12600, L).map(r => [r.at, r]))
  assert.equal(low[25000].isNext, true)
  assert.equal(low[25000].isNextPrize, false, 'the next club does not pay')
  assert.equal(low[50000].isNextPrize, true)
})

test('CLUBS KEEP THEIR OWN SEMANTICS — the shared progress rule is untouched', () => {
  // A prize on a rung must not change where the bar sits or which club someone
  // is in: `clubProgress` is shared with the Dashboard board and My Card, and
  // a rep must never be in one club on one screen and another on the next.
  const plain = clubLadder({ year: [
    { at: 10000, name: '$10k Club' }, { at: 25000, name: '$25k Club' },
    { at: 50000, name: '$50k Club' }, { at: 100000, name: '$100k Club' },
  ] }, 'year')
  const a = clubProgress(30000, L)
  const b = clubProgress(30000, plain)
  assert.equal(a.club.at, b.club.at)
  assert.equal(a.next.at, b.next.at)
  assert.equal(a.pct, b.pct)
  assert.equal(a.toGo, b.toGo)
})

test('THE EDITOR MUST PERSIST THE PRIZE', () => {
  // The save builds each row explicitly, so a key it does not list is thrown
  // away SILENTLY on the first save — the fault that nearly shipped 067's
  // per-prize metric and 7d's exclusions as features that destroyed
  // themselves. A value test cannot see this; it is a rule about the write.
  const src = readFileSync(new URL('../src/components/SettingsPanel.jsx', import.meta.url), 'utf8')
  const save = src.slice(src.indexOf('function ClubLaddersEditor'))
  const map = save.slice(save.indexOf('clubLadder(draft, p)'), save.indexOf("save('standings_clubs'"))
  // COMMENTS STRIPPED FIRST, and the assignment itself is what is asserted.
  // A bare /prize/ passed a mutation that deleted the code, because the
  // COMMENT explaining the line still contained the word — the same vacuous
  // guard CLAUDE.md already records being sharpened once.
  const code = map.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.match(code, /row\.prize\s*=/, 'the club save map drops `prize`')
})
