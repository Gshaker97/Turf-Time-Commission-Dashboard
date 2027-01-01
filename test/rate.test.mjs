// THE CROSS-SOURCE RATE RULE — one definition, because it governs numbers on
// four pages.
//
// Deals come from the site (the ArcSite sync); appointments come from the CRM.
// A rep can close a sale with no appointment ever logged, so a rate over 100%
// measures the gap between two systems, not performance. It reads BLANK.
//
// Never cap it at 100%: blank says "this can't be read as a rate", a cap would
// state a number that is not true.
//
// It was implemented TWICE — perfSummary.js and repActivity.js — with the
// second carrying a comment asking the next reader to keep them in step. They
// happened to agree; nothing made them.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readdirSync } from 'node:fs'
import { rateOrNull } from '../src/utils/rate.js'

test('an ordinary rate is the percentage', () => {
  assert.equal(rateOrNull(1, 2), 50)
  assert.equal(rateOrNull(3, 4), 75)
})

test('more deals than appointments reads BLANK, never capped', () => {
  // The live case that prompted the rule: one row read "250% close".
  assert.equal(rateOrNull(5, 2), null)
  assert.equal(rateOrNull(101, 100), null)
  // If it were capped this would be 100, which would be a lie.
  assert.notEqual(rateOrNull(5, 2), 100)
})

test('exactly 100% is a real rate — hitting it is hitting it', () => {
  assert.equal(rateOrNull(2, 2), 100)
})

test('nothing to divide by reads blank, not zero', () => {
  // 0 of 0 is not "closed nothing", it is "no appointments held". A rep whose
  // appointments are all still scheduled must not read as closing 0%.
  for (const bottom of [0, null, undefined, NaN]) {
    assert.equal(rateOrNull(3, bottom), null, `denominator ${bottom} must read blank`)
  }
})

test('zero over something IS zero — they had appointments and closed none', () => {
  assert.equal(rateOrNull(0, 4), 0)
})

test('the rule has exactly ONE definition in src/', () => {
  // A value test only pins today's callers. This pins the rule: a third copy
  // cannot appear without failing here. Both previous copies agreed by luck.
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])
  const defs = walk(new URL('../src', import.meta.url).pathname)
    .filter(f => /\.(js|jsx)$/.test(f))
    .filter(f => /(const|function)\s+rateOrNull/.test(readFileSync(f, 'utf8')))
  assert.deepEqual(defs.map(f => f.split('/src/')[1]), ['utils/rate.js'],
    `rateOrNull must be defined only in utils/rate.js, found in: ${defs.join(', ')}`)
})
