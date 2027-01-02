// Decision 10b — Admin → Settings: eighteen flat sections become six groups.
// Rule guards on the source, because what matters is the MEMBERSHIP (which
// was the decision) and that nothing was dropped on the way — neither of
// which a rendered measurement can check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/components/SettingsPanel.jsx', import.meta.url), 'utf8')
const groupsBlock = src.slice(src.indexOf('const GROUPS = ['), src.indexOf('const WARN_WASH'))
// Split the array into one chunk per group, keyed by its `key:`.
const chunks = {}
{
  const parts = groupsBlock.split(/\n  \{\n/).slice(1)
  for (const part of parts) {
    const k = part.match(/key: '([a-z]+)'/)
    if (k) chunks[k[1]] = part
  }
}

test('SIX GROUPS, not seven — the membership was the decision', () => {
  assert.deepEqual(Object.keys(chunks), ['branding', 'deals', 'pay', 'recognition', 'feeds', 'data'])
})

test('NOTHING WAS DROPPED: every section component still renders, exactly once', () => {
  // The old flat render is gone, so this is what replaces the step-8 render
  // guard's job at the unit level: a section quietly lost in the regrouping
  // would be invisible on a page nobody opens every day.
  const once = ['LogoEditor', 'TextSetting', 'StatusEditor', 'OverrideRatesEditor', 'PayDateRuleEditor',
    'NoteNotifyEditor', 'ApiKeysEditor', 'ClubLaddersEditor', 'LeadFeedEditor', 'FieldFeedEditor',
    'DashboardFlagsEditor']
  for (const c of once) {
    const n = (groupsBlock.match(new RegExp(`<${c}[ />]`, 'g')) || []).length
    assert.equal(n, 1, `${c} renders exactly once (got ${n})`)
  }
  // The repeated ones, by count: six lists and two dates.
  assert.equal((groupsBlock.match(/<ListEditor /g) || []).length, 6, 'six ListEditors')
  assert.equal((groupsBlock.match(/<DateSetting /g) || []).length, 2, 'two DateSettings')
})

test('every settingKey the panel used to write is still written', () => {
  const keys = [...new Set([...groupsBlock.matchAll(/settingKey="([a-z_]+)"/g)].map(m => m[1]))].sort()
  assert.deepEqual(keys, [
    'data_start_date', 'estimates_from_leads_date', 'feed_non_reps', 'offices',
    'override_exclusion_items', 'payment_methods', 'site_name',
    'sync_excluded_reps', 'sync_skip_names',
  ])
})

// ── Membership, where the decision is load-bearing ───────────────────────

test('THE SYNC SKIP LISTS LIVE UNDER DATA & HISTORY, NEVER FEEDS', () => {
  // A wrong entry in either silently stops a deal importing — that is the
  // "careful" category, not a feed setting. The first mockup counted them in
  // BOTH groups; caught and corrected, and this is what stops it drifting
  // back.
  assert.match(chunks.data, /sync_excluded_reps/, 'excluded reps are in Data & history')
  assert.match(chunks.data, /sync_skip_names/, 'and so are the skip names')
  assert.ok(!/sync_excluded_reps|sync_skip_names/.test(chunks.feeds), 'and NOT in Feeds')
})

test('exactly one group is CAREFUL, and it is Data & history', () => {
  const careful = Object.entries(chunks).filter(([, v]) => /careful: true/.test(v)).map(([k]) => k)
  assert.deepEqual(careful, ['data'])
  // and it says WHY — a flat list of siblings cannot.
  assert.match(chunks.data, /silently stops a deal importing/)
})

test('the pay group holds the rates and the date rule, and says they are not retroactive', () => {
  assert.match(chunks.pay, /<OverrideRatesEditor \/>/)
  assert.match(chunks.pay, /<PayDateRuleEditor \/>/)
  assert.match(chunks.pay, /never re-prices a deal already sold/)
  assert.match(chunks.pay, /existing pay dates never move/)
})

// ── The landing page IS an audit ──────────────────────────────────────────

test('EVERY GROUP STATES WHAT IT IS CURRENTLY SET TO', () => {
  // Without this the grid is just a menu, and learning what the override
  // rates are still means opening the group. Each summary must read the
  // settings object, not print a constant.
  for (const [k, v] of Object.entries(chunks)) {
    assert.match(v, /summary: \(st\)/, `${k} has a summary`)
    assert.match(v, /st\./, `${k}'s summary actually reads the settings`)
    assert.match(v, /blurb: '/, `${k} says what it does`)
    assert.match(v, /consequence: '/, `${k} says what the consequence is`)
  }
})

test('a summary that throws cannot take the page down', () => {
  // The settings object is whatever the database holds, including shapes a
  // migration has not reached yet. A card is an aid; a malformed value must
  // never cost the panel — the same rule AuditStrip had to learn.
  assert.match(src, /try \{ bits = group\.summary\(settings\) \|\| \[\] \} catch \{ bits = \[\] \}/)
})

test('SEARCH IS PRESENT IN BOTH STATES, and reaches every group', () => {
  // "Outside Access (API keys)" is unfindable by browsing, which is the
  // reason search exists here rather than being a nicety.
  assert.match(src, /aria-label="Search settings"/)
  const searchFn = src.match(/const hits = useMemo\(\(\) => \{([\s\S]*?)\n  \}, \[q\]\)/)
  assert.ok(searchFn, 'the search is one memo')
  assert.match(searchFn[1], /for \(const g of GROUPS\) for \(const it of g\.items\)/, 'it walks every group')
  assert.match(searchFn[1], /it\.label\.toLowerCase\(\)\.includes\(t\)/, 'matching on the section label')
  assert.match(groupsBlock, /Outside Access \(API keys\)/, 'and that label is the findable one')
})
