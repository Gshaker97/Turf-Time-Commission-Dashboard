# Running Standings Board — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a company-wide standings board to the top of the Dashboard — named revenue clubs, an Around-me view, movement arrows and a "Recently happened" strip — with its own date range, without changing anything that exists today.

**Architecture:** One pure engine (`src/utils/standings.js`) holding every rule, node-tested with controls and mutation checks. One presentational component (`src/components/StandingsBoard.jsx`) that renders what the engine returns. The Dashboard mounts it above everything, runs `buildPerformance` + `leaderboard` a second time against the board's own range, and keeps every existing block byte-identical. Club ladders live in `app_settings`.

**Tech Stack:** Vite + React + Tailwind, `node --test`, existing engines `utils/scorecard.js` (`leaderboard`), `utils/perfSummary.js` (`buildPerformance`), `utils/dateRanges.js`.

**Spec:** `docs/superpowers/specs/2026-12-30-dashboard-leaderboard-design.md`

## Global Constraints

- **The existing Rep Leaderboard and breakdown card change in no way.** `{node && <Card>}` at `Dashboard.jsx:1072-1407`, `isBoard`, `repBoard`, `sortLeaderboard`, `copyLeaderboard` and the `Teams | Offices | Reps` pills are untouched. Per Keaton: *"do not change how the current leaderboard works with this."*
- **No number moves.** `test/redesign-baseline.test.mjs` must stay byte-identical.
- Revenue means `baseline_revenue`. Never `job_price`.
- Company-wide data comes from `fetchCompanyDeals()`, already loaded by the Dashboard. No new fetch.
- All logic in `src/utils/`; no recomputation of commission or attribution — read the fields `leaderboard()` returns.
- Engine files import siblings **with the `.js` extension** so they resolve under bare node.
- Palette: existing CSS variables only. Touch targets honour the `pointer: coarse` 44px floor.
- The new board: **no sortable headers, no Commission column, one money column** whose header follows the Counted-as pill.
- Column labels are **"Set Deals"** and **"Leads Closed"**, never the bare forms.
- Never concatenate a hex alpha suffix onto a `var()`; use `color-mix(in srgb, <var> 40%, transparent)`.

## Review Focus

1. **A range with no deals at all** (a brand-new custom range, or This Month on the 1st) — the board must render an empty state, never crash on an empty `ranked`. *Test in Task 2.*
2. **Two reps on identical revenue** — they must share a rank, and the gap line must read "level with", never "$0.00 behind". *Tests in Tasks 2 and 3.*
3. **A hand-edited ladder with junk** — a non-numeric `at`, a `0` rung, duplicate thresholds, an unsorted array. Must not crash and must not produce a phantom club. *Test in Task 1.*
4. **Fewer than three ranked reps** — no leaders block demanding three, no negative "N reps between". *Test in Task 2.*
5. **A viewer who is not on the board** (admin, director, a rep with no sales, a ghost) — must fall back to Everyone and render no gap lines, never throw. *Test in Task 2.*

---

### Task 1: Clubs — ladders and membership

**Files:**
- Create: `src/utils/standings.js`
- Test: `test/standings.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: `COUNTED_AS: [{key,label,field}]`, `metricField(key) -> string`, `clubLadder(ladders, period) -> [{at,name}]`, `clubFor(value, ladder) -> {at,name}|null`, `nextClub(value, ladder) -> {at,name}|null`.

- [ ] **Step 1: Write the failing tests**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { COUNTED_AS, metricField, clubLadder, clubFor, nextClub } from '../src/utils/standings.js'

test('metricField maps the two Counted-as modes to engine fields', () => {
  assert.equal(COUNTED_AS.length, 2)
  assert.equal(metricField('total'), 'totalRevenue')
  assert.equal(metricField('own'), 'revenue')
  assert.equal(metricField('nonsense'), 'totalRevenue')   // default, never undefined
})

test('clubLadder sorts, and drops rungs that cannot be reached', () => {
  const ladders = { year: [{ at: 300000, name: '$300k Club' }, { at: 100000, name: '$100k Club' },
                           { at: 0, name: 'zero' }, { at: 'abc', name: 'junk' },
                           { at: 100000, name: 'dupe' }] }
  const l = clubLadder(ladders, 'year')
  assert.deepEqual(l.map(r => r.at), [100000, 300000])     // sorted, 0 and junk and dupe gone
  assert.deepEqual(clubLadder(ladders, 'month'), [])        // no ladder for that period
  assert.deepEqual(clubLadder(null, 'year'), [])            // nothing configured at all
})

test('clubFor returns the HIGHEST cleared rung; nextClub the first unmet', () => {
  const l = [{ at: 100000, name: 'A' }, { at: 200000, name: 'B' }, { at: 300000, name: 'C' }]
  assert.equal(clubFor(250000, l).name, 'B')
  assert.equal(clubFor(200000, l).name, 'B')    // >= : hitting it is hitting it
  assert.equal(clubFor(99999, l), null)
  assert.equal(nextClub(250000, l).name, 'C')
  assert.equal(nextClub(400000, l), null)       // every club earned
  assert.equal(clubFor(250000, []), null)       // control: no ladder, no club
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/standings.test.mjs`
Expected: FAIL — cannot find module `src/utils/standings.js`.

- [ ] **Step 3: Implement the five exports in `src/utils/standings.js`**

`clubLadder` filters to a finite `at > 0`, de-duplicates by `at` keeping the first, then sorts ascending — never trust the stored order.

- [ ] **Step 4: Run to verify they pass**

Run: `node --test test/standings.test.mjs` — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/standings.js test/standings.test.mjs
git commit -m "Standings: club ladders and membership"
```

---

### Task 2: The ranking split, the neighbourhood and the gaps

**Files:**
- Modify: `src/utils/standings.js`
- Test: `test/standings.test.mjs`

**Interfaces:**
- Consumes: `clubFor`, `nextClub`, `metricField` from Task 1.
- Produces: `splitStandings(rows, ladder, field, floor = 5) -> { ranked, chasing }`, `neighbourhood(ranked, meId, { above = 2, below = 2, top = 3 }) -> { leaders, rows, skipped } | null`, `standingsGaps(ranked, meId, field, ladder) -> { toPass, behindBy, toClub, level } | null`.
  `rows` are `leaderboard()` rows, already sorted desc by the active field. `chasing` entries carry `{ ...row, toGo }`.

- [ ] **Step 1: Write the failing tests**

```js
test('splitStandings: the floor of five is a floor, never a cap', () => {
  const rows = [900, 800, 700, 600, 500, 400, 300].map((v, i) => ({ id: 'r' + i, revenue: v }))
  const ladder = [{ at: 600, name: 'A' }]
  // four clear the rung, but the top five always rank
  const a = splitStandings(rows, ladder, 'revenue')
  assert.deepEqual(a.ranked.map(r => r.id), ['r0', 'r1', 'r2', 'r3', 'r4'])
  assert.deepEqual(a.chasing.map(r => r.id), ['r5', 'r6'])
  // six clear it — the ranked set GROWS past five, it is not capped
  const b = splitStandings(rows, [{ at: 400, name: 'A' }], 'revenue')
  assert.equal(b.ranked.length, 6)
})

test('splitStandings: no ladder ranks the top five and gives no club', () => {
  const rows = [900, 800, 700, 600, 500, 400].map((v, i) => ({ id: 'r' + i, revenue: v }))
  const r = splitStandings(rows, [], 'revenue')
  assert.equal(r.ranked.length, 5)
  assert.equal(r.chasing.length, 1)
  assert.equal(r.chasing[0].toGo, null)        // nothing to chase without a ladder
})

test('splitStandings: an empty range and a short roster do not break', () => {
  assert.deepEqual(splitStandings([], [{ at: 100, name: 'A' }], 'revenue'),
                   { ranked: [], chasing: [] })
  const two = [{ id: 'a', revenue: 10 }, { id: 'b', revenue: 5 }]
  const r = splitStandings(two, [{ at: 100, name: 'A' }], 'revenue')
  assert.equal(r.ranked.length, 2)             // fewer than the floor: all rank
  assert.equal(r.chasing.length, 0)
})

test('neighbourhood: leaders, the skip count, and a viewer who is not ranked', () => {
  const ranked = Array.from({ length: 9 }, (_, i) => ({ id: 'r' + i, revenue: 900 - i * 10 }))
  const n = neighbourhood(ranked, 'r6')
  assert.deepEqual(n.leaders.map(r => r.id), ['r0', 'r1', 'r2'])
  assert.deepEqual(n.rows.map(r => r.id), ['r4', 'r5', 'r6', 'r7', 'r8'])
  assert.equal(n.skipped, 1)                                   // r3
  assert.equal(neighbourhood(ranked, 'nobody'), null)           // admin, or a rep with no sales
  assert.equal(neighbourhood(ranked, null), null)
  const short = ranked.slice(0, 2)
  assert.equal(neighbourhood(short, 'r1').leaders.length, 2)    // never demands three
  assert.equal(neighbourhood(short, 'r1').skipped, 0)           // never negative
})

test('standingsGaps: a tie reads level, not a zero gap', () => {
  const ladder = [{ at: 1000, name: 'A' }]
  const ranked = [{ id: 'a', name: 'Ann', revenue: 500 }, { id: 'b', name: 'Bob', revenue: 500 },
                  { id: 'c', name: 'Cal', revenue: 400 }]
  const g = standingsGaps(ranked, 'b', 'revenue', ladder)
  assert.equal(g.level, true)
  assert.equal(g.toPass, 0)
  assert.equal(g.behindBy, 100)
  assert.equal(g.toClub, 500)
  assert.equal(standingsGaps(ranked, 'a', 'revenue', ladder).level, true)
  assert.equal(standingsGaps(ranked, 'c', 'revenue', ladder).behindBy, null)   // nobody below
  assert.equal(standingsGaps(ranked, 'zzz', 'revenue', ladder), null)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/standings.test.mjs` — Expected: FAIL, the three functions are not exported.

- [ ] **Step 3: Implement the three functions in `src/utils/standings.js`**

`splitStandings` takes `max(count at or above the first rung, floor)` as the ranked size — a floor, never a cap. `neighbourhood` clamps its window to the array and excludes the leaders from `rows`; `skipped` is `max(0, firstRowIndex - leaders.length)`.

- [ ] **Step 4: Run to verify they pass**

Run: `node --test test/standings.test.mjs` — Expected: PASS.

- [ ] **Step 5: Mutation-check the floor**

Change `splitStandings` to `Math.min(...)` instead of `Math.max(...)`; confirm "the floor of five is a floor, never a cap" and "an empty range and a short roster" fail. Revert.

- [ ] **Step 6: Commit**

```bash
git add src/utils/standings.js test/standings.test.mjs
git commit -m "Standings: ranked/chasing split, neighbourhood and gaps"
```

---

### Task 3: Movement arrows

**Files:**
- Modify: `src/utils/standings.js`
- Test: `test/standings.test.mjs`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `rankWithTies(rows, field) -> Map<id, number>`, `rankMovement(cur, prev, field) -> Map<id, {delta, rank, prevRank}>`. `delta` is places **gained** (positive = moved up). An id absent from `prev` gets no entry.

- [ ] **Step 1: Write the failing tests**

```js
test('rankWithTies: equal scores share a place and the next place skips', () => {
  const rows = [{ id: 'a', v: 10 }, { id: 'b', v: 10 }, { id: 'c', v: 5 }]
  const r = rankWithTies(rows, 'v')
  assert.equal(r.get('a'), 1)
  assert.equal(r.get('b'), 1)
  assert.equal(r.get('c'), 3)
})

test('rankMovement: delta is places gained, and is tie-aware', () => {
  const prev = [{ id: 'a', v: 10 }, { id: 'b', v: 8 }, { id: 'c', v: 6 }]
  const cur  = [{ id: 'c', v: 20 }, { id: 'a', v: 10 }, { id: 'b', v: 8 }]
  const m = rankMovement(cur, prev, 'v')
  assert.equal(m.get('c').delta, 2)
  assert.equal(m.get('a').delta, -1)
  // TIE-AWARE: two reps level a week ago both held 1st, so neither "fell"
  const prevTie = [{ id: 'a', v: 0 }, { id: 'b', v: 0 }]
  const curTie  = [{ id: 'a', v: 5 }, { id: 'b', v: 0 }]
  assert.equal(rankMovement(curTie, prevTie, 'v').get('b').delta, 0)
})

test('rankMovement: no prior board, and an entrant with no prior row', () => {
  assert.equal(rankMovement([{ id: 'a', v: 1 }], [], 'v').size, 0)
  const m = rankMovement([{ id: 'a', v: 1 }, { id: 'new', v: 0 }], [{ id: 'a', v: 1 }], 'v')
  assert.equal(m.has('new'), false)        // nothing to compare — no arrow, not a fall
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/standings.test.mjs` — Expected: FAIL.

- [ ] **Step 3: Implement both in `src/utils/standings.js`**

`rankWithTies` walks the rows sorted desc by `field` and assigns `index + 1` only when the value changes. `rankMovement` returns an empty Map when `prev` is empty.

- [ ] **Step 4: Run to verify they pass**

Run: `node --test test/standings.test.mjs` — Expected: PASS.

- [ ] **Step 5: Mutation-check the tie rule**

Replace `rankWithTies` with a strict `index + 1`; confirm the two tie assertions fail. Revert.

- [ ] **Step 6: Commit**

```bash
git add src/utils/standings.js test/standings.test.mjs
git commit -m "Standings: tie-aware movement arrows"
```

---

### Task 4: Recently happened

**Files:**
- Modify: `src/utils/standings.js`
- Test: `test/standings.test.mjs`

**Interfaces:**
- Consumes: `clubFor` (Task 1).
- Produces: `clubCrossings(snapshots, ladder, field) -> [{id, name, club, day}]` where `snapshots` is `[{ day, rows }]` oldest→newest; `recentCloses(deals, usersById, { from, to, limit }) -> [{id, name, deal, amount, day}]`; `recentlyHappened({ crossings, passes, closes }, limit = 4) -> [{kind, who, what, day}]` sorted newest first, `kind` in `'club' | 'pass' | 'close'`.

- [ ] **Step 1: Write the failing tests**

```js
test('clubCrossings: reports the DAY a rep first cleared a rung', () => {
  const ladder = [{ at: 100, name: '$100 Club' }, { at: 200, name: '$200 Club' }]
  const snapshots = [
    { day: '2026-12-01', rows: [{ id: 'a', name: 'Ann', v: 90 }] },
    { day: '2026-12-02', rows: [{ id: 'a', name: 'Ann', v: 150 }] },
    { day: '2026-12-03', rows: [{ id: 'a', name: 'Ann', v: 260 }] },
  ]
  const c = clubCrossings(snapshots, ladder, 'v')
  assert.deepEqual(c.map(x => [x.club.at, x.day]), [[100, '2026-12-02'], [200, '2026-12-03']])
  // a rep already in a club at the start of the window did not cross in it
  const already = [{ day: '2026-12-01', rows: [{ id: 'b', name: 'Bo', v: 150 }] },
                   { day: '2026-12-02', rows: [{ id: 'b', name: 'Bo', v: 160 }] }]
  assert.deepEqual(clubCrossings(already, ladder, 'v'), [])
  assert.deepEqual(clubCrossings([], ladder, 'v'), [])
})

test('recentCloses: owner-credited, newest first, baseline not job price', () => {
  const users = new Map([['u1', { id: 'u1', name: 'Ann' }]])
  const deals = [
    { id: 'd1', setter_id: 'u1', baseline_revenue: 100, job_price: 999, sale_date: '2026-12-02', customer_name: 'Smith' },
    { id: 'd2', setter_id: 'u1', baseline_revenue: 200, job_price: 999, sale_date: '2026-12-05', customer_name: 'Jones' },
  ]
  const r = recentCloses(deals, users, { from: '2026-12-01', to: '2026-12-31', limit: 5 })
  assert.deepEqual(r.map(x => x.deal), ['Jones', 'Smith'])
  assert.equal(r[0].amount, 200)                      // baseline, never job_price
})

test('recentlyHappened merges, sorts newest first and caps', () => {
  const out = recentlyHappened({
    crossings: [{ id: 'a', name: 'Ann', club: { name: '$100 Club' }, day: '2026-12-02' }],
    passes:    [{ id: 'b', name: 'Bo', passed: 'Ann', day: '2026-12-04' }],
    closes:    [{ id: 'c', name: 'Cal', deal: 'Smith', amount: 100, day: '2026-12-06' }],
  }, 2)
  assert.deepEqual(out.map(e => e.kind), ['close', 'pass'])
  assert.equal(out.length, 2)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/standings.test.mjs` — Expected: FAIL.

- [ ] **Step 3: Implement the three functions in `src/utils/standings.js`**

`clubCrossings` compares `clubFor` between consecutive snapshots and emits one entry per rung newly cleared, carrying the later snapshot's `day`. `recentCloses` uses `countsInTotals` and `saleOwnerId` (imported from `./commission.js` and `./team.js`, with extensions) — never its own attribution. Dates are plain `date` strings compared as strings; no `new Date(iso)` anywhere in this module.

- [ ] **Step 4: Run to verify they pass**

Run: `node --test test/standings.test.mjs` — Expected: PASS.

- [ ] **Step 5: Mutation-check the attribution**

Swap `baseline_revenue` for `job_price` in `recentCloses`; confirm the baseline assertion fails. Revert.

- [ ] **Step 6: Commit**

```bash
git add src/utils/standings.js test/standings.test.mjs
git commit -m "Standings: recently happened"
```

---

### Task 5: Club ladders in Admin → Settings

**Files:**
- Modify: `src/contexts/SettingsContext.jsx`
- Modify: `src/components/SettingsPanel.jsx`

**Interfaces:**
- Consumes: `clubLadder`, `CLUB_PERIODS` from Task 1.
- Produces: `clubLadders` on the `useSettings()` value — `{ month: [{at,name}], quarter: [...], year: [...] }`, defaulting to `{}`. Written to `app_settings` key `standings_clubs` via the existing `save(key, value)`.

- [ ] **Step 1: Expose the setting**

Add `clubLadders: settings.standings_clubs || {}` to the `value` object in `SettingsContext.jsx` (beside `perfFloors`), with a comment naming the spec. Add the same key to the `useSettings()` fallback object so a non-provider render does not crash.

- [ ] **Step 2: Build the editor**

Add `function ClubLaddersEditor()` to `SettingsPanel.jsx`, modelled on the existing `OverrideRatesEditor`: a period selector (`Month | Quarter | Year`), a list of `{ at, name }` rows with add/remove, and a Save that calls `save('standings_clubs', next)`. Mount it as one line in `SettingsPanel`'s default export, after `<ApiKeysEditor />`.

- [ ] **Step 3: Verify in the browser**

Run `npm run build && npx vite preview`, sign in as `admin@turftime.com` / `TurfTime2026!`, open Admin → Settings, add a rung to the Year ladder, save, reload, confirm it persists. Confirm no `pageerror`.

- [ ] **Step 4: Handle the step-8 guard**

Run `npm test`. `settings-panel.main.txt` will fail — it compares the whole Settings render tree. Regenerate it **only** after proving the delta is exactly the one added `<ClubLaddersEditor />` line and that every named writer survives, per `CLAUDE.md`. If the delta is anything more, stop and fix the edit instead.

- [ ] **Step 5: Commit**

```bash
git add src/contexts/SettingsContext.jsx src/components/SettingsPanel.jsx test/fixtures/settings-panel.main.txt
git commit -m "Standings: admin-editable club ladders"
```

---

### Task 6: The folded range control

**Files:**
- Create: `src/components/ui/RangeButton.jsx`
- Modify: `src/components/ui/index.jsx` (re-export)

**Interfaces:**
- Consumes: `DateField` from `./DateField.jsx`, `Pill`/`PillGroup`/`POPOVER` from `./index.jsx`.
- Produces: `<RangeButton presets={[{key,label}]} value={{preset, from, to}} onChange={next => …} label={string} />`. Renders one button whose text is the live range (`presetLabel(preset)`, or `"<from> – <to>"` when custom), opening a popover of preset pills plus From/To `DateField`s.

- [ ] **Step 1: Build the component**

Button + popover, portalled to `document.body` and clamped into the viewport the way `DateField` already does. Esc and a backdrop click close it. The button carries the 44px coarse-pointer floor.

- [ ] **Step 2: Verify in the browser**

On any page that mounts it, confirm: the label reads the current range, picking a preset closes the popover and changes the label, setting a custom From/To shows `"Nov 3 – Nov 17"`, Esc closes, and the panel lands fully on screen at 390px and at 1440px.

- [ ] **Step 3: Commit**

```bash
git add src/components/ui/RangeButton.jsx src/components/ui/index.jsx
git commit -m "Standings: folded date range control"
```

---

### Task 7: The StandingsBoard component

**Files:**
- Create: `src/components/StandingsBoard.jsx`

**Interfaces:**
- Consumes: every export of `src/utils/standings.js`; `Card`, `Pill`, `PillGroup`, `SecondaryButton` from `../components/ui`; `RangeButton` from Task 6; `copyTable` from `../lib/clipboard.js`.
- Produces: `<StandingsBoard rows={} prevRows={} snapshots={} closes={} ladder={} meId={} isAdmin={} range={} onRangeChange={} counted={} onCountedChange={} />`. Presentational — it computes nothing the engine can compute.
- **There is no `scope` prop, deliberately.** The board is company-wide
  permanently; it must not be able to accept a scope and so must not be able
  to drift into following the page's drill.

- [ ] **Step 1: Build the board**

Header (title, `RangeButton`, Counted-as `PillGroup`) → "Recently happened" strip → `Around me | Everyone` pills → column heads (`# · Rep · Club · Move · Set Deals · Self-Gen · Leads Closed · <money>`) → leaders, the "N reps between" divider, the neighbourhood rows with the viewer's three gap lines → "Chasing their first club" chips → the role pills and Copy table.

**No sortable headers.** The money column's header is the active `COUNTED_AS` label. `Around me` is selectable only when `neighbourhood(...)` is non-null; otherwise the board shows Everyone with that pill disabled.

Three details the spec pins and a reasonable builder would otherwise get
wrong:
- **Relative times are day-grained** — "today", "yesterday", "3 days ago".
  Never an hour figure: `sale_date` carries no clock, so one would be
  invented.
- **Copy table exports no commission**, matching the board. The existing
  leaderboard's own copy button still carries it and is untouched.
- A zero gap renders **"level with <name>"**, never "$0.00 behind".

- [ ] **Step 2: Verify in the browser**

`npm run build && npx vite preview`, sign in as a rep (`bryan@turftime.com` / `TurfTime2026!`). Assert: the board renders, Around me is the default and highlights their row, the three gap lines appear under it, Everyone shows the full list, switching Counted-as changes the money column's header and reorders the rows, and the range button changes only this board. Then sign in as `admin@turftime.com` and confirm the board falls back to Everyone with no gap lines and no crash.

Also assert the clipboard: copy the table and confirm the pasted HTML
contains no commission column.

- [ ] **Step 3: Commit**

```bash
git add src/components/StandingsBoard.jsx
git commit -m "Standings: the board"
```

---

### Task 8: Mount it on the Dashboard

**Files:**
- Modify: `src/pages/Dashboard.jsx`

**Interfaces:**
- Consumes: `StandingsBoard` (Task 7), `RangeButton` (Task 6), `clubLadder` (Task 1), `rankMovement`/`clubCrossings`/`recentCloses` (Tasks 3–4), existing `buildPerformance` and `leaderboard`.
- Produces: nothing downstream.

- [ ] **Step 1: Add the board's own range state**

`boardRange` state, default `this_year`, persisted in `localStorage` under `tt_standings_range` (try/caught both ways, the way `tt_comps_tab` is). It must share no state with the page's existing `dateFrom`/`dateTo`.

- [ ] **Step 2: Compute the board's inputs**

In `useMemo`s keyed on `boardRange`: `buildPerformance` + `leaderboard` for the board's range (`rows`); the same ended 7 days earlier (`prevRows`); one snapshot per day across the 7-day lookback (`snapshots`); and `recentCloses` over the lookback. These are separate memos from the page's existing `perf` — do not reuse or re-key the existing ones.

- [ ] **Step 3: Render it above everything**

Mount `<StandingsBoard …>` as the first child of the page's root `<div>`, above the existing filter row. Pass `ladder={clubLadder(clubLadders, periodOf(boardRange))}` and `meId={profile?.id}`.

- [ ] **Step 4: Fold the page's existing range**

Replace the page's `<DateRangeFilter>` with `<RangeButton>` wired to the **same** `dateFrom`/`dateTo`/`activePreset`/`handleRangeChange`. No other change to the filter row — the scope trail and Copy button stay.

- [ ] **Step 5: Verify nothing existing moved**

Run `npm test`. `test/redesign-baseline.test.mjs` must pass byte-identical. In the browser, confirm: the breakdown card still offers `Teams | Offices | Reps`, Reps still renders the existing leaderboard with its sortable headers and Commission column, and changing the board's range leaves every KPI tile, the goal card and the breakdown table unmoved.

- [ ] **Step 6: Overflow and contrast sweep**

At 390 / 768 / 1024 / 1280 / 1440 px: no page-level sideways scroll beyond the documented baseline, no money figure clipped (measure `scrollWidth <= clientWidth` on every value element, and again with `$1,234,567` forced in), and `getComputedStyle` on every leaf of the board showing nothing near-black on the dark background.

- [ ] **Step 7: Commit**

```bash
git add src/pages/Dashboard.jsx
git commit -m "Standings: mount the board on the Dashboard"
```
