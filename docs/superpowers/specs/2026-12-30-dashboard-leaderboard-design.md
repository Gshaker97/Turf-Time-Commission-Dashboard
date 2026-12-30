# The running standings — Dashboard revamp

Design doc. Decided with Keaton, 30 Dec 2026.

## Intent

> "We need to instill more competitiveness and hunger in our team. I want a
> running leaderboard with rankings and milestones for not just the current
> month, but for the entire year and quarterly. I think this should be the
> central part of the dashboard. Reps seeing where they fall and competing
> against each other."

It is a **permanent running theme**, not a contest. Keaton: *"Its a constant
running theme."* Competitions stay exactly as they are — those are time-boxed
races with prizes. This is the standing that is always there.

### What this is NOT

**The existing Rep Leaderboard is not moved, not changed and not replaced.**
Keaton, on approving the design: *"do not change how the current leaderboard
works with this. That is all working and good. We are just adding this new
leaderboard and adjusting the layout of the dashboard page."*

That card is `{node && <Card>}` at `Dashboard.jsx:1072-1407` — **one card with
two modes**, where `isBoard` swaps the team/office breakdown for the rep
leaderboard when you pick **Reps**. It already carries sorting, both revenue
columns, Commission, the All/Setters/Closers pills and Copy-table, and it is
already one click away. None of that is touched.

An earlier draft of this document got that wrong: it described the leaderboard
as sitting at the bottom of the page and proposed promoting it, which would
have meant building a company-level rep child list to backfill the slot it
vacated. **All of that work is cancelled.** The new board is purely
additive — nothing existing can regress, because nothing existing changes.

### So what is actually wrong today

The company's scoreboard is not the first thing on the page, and it has no
competitive layer at all: no milestones, no sense of who is just ahead of you,
no movement, no events. It is an analysis table — a good one — being asked to
do a job it was not built for.

**Two rep rankings on one page is deliberate.** They answer different
questions and are never on screen together, since Teams is that card's default
view: the new board is the standing (fixed order, clubs, neighbourhood, no
money), the existing one is the analysis (sortable, every column, commission).

## Goals

- The standings are the first thing on the Dashboard.
- A rep can see, without scrolling or clicking: where they rank, who is
  directly above and below them, and what it takes to pass them.
- Named milestone "clubs" ($100k Club, $200k Club …) give every rep something
  to chase that is not "beat Jordan".
- Month, quarter and year views of the standings.
- Rank by total revenue, or by the deals they own.

## Non-goals

- Replacing Competitions. Prize contests keep their own page and engine.
- Changing any number anywhere. Every figure on the board comes from the
  existing engines, unchanged.
- Touching the stats half of the Dashboard. KPI tiles, the goal card, the
  breakdown table and the charts stay exactly as they are.
- Drilling the standings into a team. Keaton: *"standings stay company wide.
  if we want that to drill down we can add more filters to its section."*

## Anti-goals — things that would make this a failure even if it worked

- **A rep seeing themselves last out of fourteen.** Never render a bottom-N.
  This is the single biggest risk in the whole feature (see Research below).
- Two definitions of one word on one page. The Dashboard was merged out of two
  pages precisely because "Set" and "Revenue" each meant two things. Do not
  reintroduce that.
- A board that disagrees with the breakdown table below it.
- Clubs that need a deploy to change.

## Constraints

- Stack: Vite + React + Tailwind, self-hosted Supabase on Railway.
- `CLAUDE.md` conventions are binding. In particular: revenue means
  `baseline_revenue`; all commission math goes through `src/utils/commission.js`;
  all data access goes through `src/lib/db.js`; `countsInTotals` is the one
  rule for what counts.
- Company-wide pages read `fetchCompanyDeals()`, never `fetchDeals()`.
- Pure logic goes in `src/utils/`, with node tests and a mutation check.
- The palette is the existing "private bank" one. No new colours.

## What was checked, and what it means

Verified by reading the code, not from memory:

| Claim | Where | Consequence |
|---|---|---|
| `leaderboard(perf, scope, {isAdmin})` returns `revenue`, `totalRevenue`, `selfGen`, `setForOthers`, `leadCloses`, `commission`, ranked, de-duplicated across team moves, ghosts filtered | `utils/scorecard.js:312` | The board reuses it **unchanged**. No new ranking code. |
| `selfGen + setForOthers = deals OWNED`; `revenue` is added once per deal to the owner; `selfGen` is only ever a count | `utils/perfSummary.js:69-70, 269, 276` | **There is no revenue split between "set" and "self-gen".** Both already roll into `revenue`. No engine field needed for the Counted-as filter. |
| `totalRevenue = revenue + leadRevenue` | `utils/perfSummary.js:74` | The two Counted-as modes are two existing columns. |
| `PRESETS` already include `this_quarter`, `last_quarter`, `ytd` | `utils/dateRanges.js:29-31` | Month/quarter/year views need no new date code. |
| `['team','office','rep']` are already the company-level pills; `isBoard` intercepts `rep` and renders the leaderboard inside the same card | `pages/Dashboard.jsx:1072-1407, 851` | The leaderboard is the **Reps mode of the breakdown card**, not a separate block. It stays exactly as it is. |
| `standingsMovement` is shaped around a `comp` object and calls `competitionStandings` | `utils/competition.js:752` | **The rule is reusable, the function is not.** Movement arrows need their own implementation of the same idea. |
| There are no quarterly or annual goal rows anywhere (`rep_goals` and `monthly_goals` are year+month; `personal_goals` is week\|month) | migrations 024, 040, 053 | Clubs cannot be derived from goals. They are thresholds somebody sets. |

## Approaches considered

**Where the standings live.**
1. *A new page.* Rejected — Keaton asked for the Dashboard revamped, and a
   second page recreates the exact split the Dashboard merge removed.
2. *A card inside Competitions.* Rejected — this is permanent, Competitions
   are time-boxed.
3. **Top of the Dashboard.** Picked. It is where he said it belongs, and the
   leaderboard it replaces is already on this page.

**How milestones are expressed.** Three treatments were mocked: rungs/pips on
every row, named clubs, and a ring showing distance to the next one. Keaton
picked **named clubs** — *"i think i like it named like clubs"* — and the
research below says naming them is what makes them work.

**Board layout.** Three were mocked: a league table, a clubs-first grouping,
and a horizontal race with club gates. Keaton picked the **league table**.

**Where club thresholds live.**
1. *Hard-coded constants.* Rejected — changing a threshold would need a deploy.
2. **`app_settings`, admin-editable.** Picked. Matches how statuses, offices,
   payment methods and override rates already work.

**Counted-as modes.** Originally scoped as three (total / self-gens / setters),
which would have needed a new "self-gen revenue" field in the stats engine.
Keaton corrected this: *"sets / self gens are the same thing revenue wise. If
you set it its your self gen."* The code confirms it. So it is **two modes,
both existing columns**, and the setter/closer question is answered by the
All / Setters / Closers pills that are already on the leaderboard.

## The design

### Page structure

```
┌─ THE STANDINGS ──────────────────────────── [⌕ This Year ▾]  [⚙ Counted as ▾]┐
│  Company-wide, always                                                       │
│  Recently happened …                                                        │
│  [Around me][Everyone]                                                      │
│  #  Rep        Club  Move  Revenue  Set Deals  Self-Gen  Leads  Total rev  │
│  …                                                                          │
│  Chasing their first club: …                                                │
│  [All][Setters][Closers]                                    ⧉ Copy table    │
└─────────────────────────────────────────────────────────────────────────────┘
──────────────────────────────────────────────────────────────────────────────
Company performance   Company  ⧉Copy                        [⌕ December ▾]
  ★ records falling right now
  [ KPI tiles ] [ goal card ] [ breakdown table ] [ weekly + annual charts ]
```

### Two independent date ranges

Keaton: *"id like the leaderboard up top to have its own filters that just
apply to it, then the data below has its own set of filters, cuz i want the
leaderboard to default to annual but the stats below default to the month."*

- The board's range: **This Month / This Quarter / This Year**, plus a custom
  from/to. Default **This Year**.
- The stats section keeps the existing presets and its current default
  (**MTD**), plus the custom range it already has.
- Each control sits **inside the block it governs** and is labelled, so two
  date pickers on one page can never be mistaken for each other.

**Both collapse behind one small button that reads the current range.**
Keaton: *"instead of them taking up real estate lets just hide them under a
quick filter icon."* A row of six pills twice over is most of a header band,
and the custom from/to had nowhere to go. The button shows the live range as
its label (`This Year`, `December`, `Nov 3 – Nov 17`) so the page never hides
what it is showing; clicking opens a popover holding the presets and the
custom From/To.

- The custom fields use `DateField`, never a native `<input type="date">`.
- Note the precedent: on the **Deals** page the preset pills were deliberately
  left on screen and a previous attempt to hide them was reverted, with the
  Dashboard cited as the model for quick-clicking. This reverses that for the
  Dashboard, knowingly, because there are now two of them. The Deals page is
  not changed.
- Changing one must not move anything in the other.
- Both choices persist per browser, the same way `tt_comps_tab` and
  `tt_deals_page_size` already do.

### Scope

The standings are **company-wide, permanently**. The scope breadcrumb and the
breakdown table's drilling govern the stats section only. Clicking a team row
re-scopes the stats and leaves the board alone.

### Counted as

Two pills, both existing engine fields:

- **Total revenue** → `totalRevenue` — every deal they were involved in.
  *Default.*
- **Set + self-gen** → `revenue` — the deals they own.

A self-gen counts once either way. The exact wording of the second pill is
left to the builder; it must use Keaton's vocabulary ("set", "self-gen"), not
"owner-credited".

### Clubs

Named revenue milestones, shown as a badge on every row.

- Stored in `app_settings`, admin-editable from Admin → Settings, with a
  **separate ladder per period** — $100k is a year club, not a month club, so
  one list cannot serve all three ranges.
- A club is a dollar threshold against the board's current Counted-as metric.
- Shape follows `competitions.tiers` (migration 063): a list of
  `{ at, name }`, sorted, with unreachable rungs dropped.
- A rep's club is the **highest** threshold they have cleared.
- **There is no club rail above the board.** It was mocked and removed —
  Keaton: *"we also dont need the club rows up top under the header. very
  redundant"* — because every row already carries its own badge.

### Never a bottom-N

Reps below the first club are **not ranked**. They appear under
**"Chasing their first club"** with their figure and the gap to the first
rung. The moment someone clears it they enter the ranking normally.

This is deliberate and it is the most important rule in the document. See
Research.

### Around me / Everyone

Default view is **Around me**: the top three (always — that is the
aspiration), a divider saying how many are skipped, then roughly two above and
two below the viewer. **Everyone** shows the full board. This is the default
on every screen size, not just phones.

Under the viewer's own row, three figures: what it takes to pass the rep
above, how far the rep below is behind, and the gap to their next club. A zero
gap must read "level with X", never "$0.00 behind X".

### Movement arrows

Per row, places gained or lost over the last 7 days. The rule is the one
`standingsMovement` already uses for competitions, reimplemented for this
board because that function is shaped around a `comp` object:

- Re-run the same ranking with the window ended 7 days earlier, diff the ranks.
- **Ranks must be tie-aware.** Equal scores share a place, or the arrows report
  movement between places nobody held — on a board where several reps are
  still on $0 a strict sort would invent it.
- Suppress entirely when there is no meaningful prior: no week-ago window
  inside the range, or nobody had scored a week ago.
- This needs the roster computed a second time for the week-ago snapshot.

### Recently happened

Keaton named it: **"Recently happened"**, not "Just happened".

A strip above the board. Three to four items, newest first:

- **A club entry** — "Jordan Bagwell entered the $400k Club". Gold.
- **A rank pass** — "Stephen Long passed Caleb Sartin". Falls out of the
  week-ago snapshot the arrows already need.
- **A close** — "Caleb Sartin closed Hernandez · $18,400". Straight from the
  deals already loaded.

Each carries a relative time. Nothing here is stored; it is all computed from
data the page already has.

### Reps in the stats below — already there, unchanged

Keaton: *"In the stats below, i see teams and offices, but not reps. I'd want
reps there because that leaderboard is far more granular than the one up top."*

**It already is.** `Reps` is a company-level pill today and renders the
existing Rep Leaderboard — which is precisely the granular view he is
describing: sortable headers, Revenue and Total Revenue, Set Deals, Self-Gen,
Leads Closed, Commission, the role pills and Copy-table.

**Nothing to build here. Do not touch this card.** The new board gets its own
pills and its own copy button; the existing ones stay where they are and keep
working as they do.

## Settled during the builder check

A fresh engineer read this document and reported what they would have had to
guess at. These are the answers.

### Who gets "Around me" (new board only)

`leaderboard()` drops anyone with no activity in the range, and this document
drops anyone below the first club out of the ranking — so a large share of
viewers have no row to centre on: admins, directors, a VP who hasn't sold this
month, and every rep still chasing their first club.

**"Around me" is offered, and is the default, only when the viewer has a
ranked row.** Everyone else lands on **Everyone**, with the toggle showing it
selected. The three gap figures render only under a ranked viewer's own row.
A viewer sitting in "Chasing their first club" has their own chip highlighted
there instead — they are not pulled up into the ranking to be shown a gap.

### The NEW board does not sort, and carries no commission

(The existing leaderboard keeps both. This section is about the new board
only.)

Both of these reverse an earlier call of mine. Keaton, on reading the mock:

> "i actually wouldnt want commissions on the new running leaderboard, that
> just stays in the rep stats below. Cuz the goal of this isnt money, its
> competition. And in the new leaderboard uptop, there is no changing sorting.
> the sorting is only changeable by the filters permitted."

**No sorting.** The board's order is decided by the **Counted as** pills and
nothing else. No sortable headers, no phone "Rank by" select. This removes the
whole class of problem where a rank numeral, a movement arrow and a club badge
describe one ordering while the rows show another — there is only ever one
ordering, so `#` is simply the rank.

Sorting is not lost from the product: the existing leaderboard under **Reps**
keeps every sortable header it has today. The new board is for standing, the
old one for analysis.

**No Commission column.** It lives in the Reps table below with the rest of
the money. The reason is the feature's whole point — this is a competition
board, and putting each rep's pay beside their rank makes it a pay board.

The new board's own Copy-table therefore exports no commission either. The
existing leaderboard's copy button is untouched and still carries it, so the
meeting paste Keaton relies on is not affected whichever one he uses.

**Revenue (owned) is not a separate column.** There is ONE money column on
the board and its header and figure follow the Counted-as pill — `Total
revenue` or `Set + self-gen`. Two revenue columns side by side is what makes
the current leaderboard hard to read at a glance, and the pill already asks
the question those two columns were answering.

The column is **"Set Deals"**, never bare "Set" — pinned in `CLAUDE.md`,
because the funnel and the drill table on this same page use "Set" for
APPOINTMENTS. With Reps now available in the table directly below the board,
both meanings can be on screen at once, which is precisely why the rule
exists. The mock's bare "Set" was wrong.

### Dating "Recently happened"

`deals.sale_date` is a plain DATE fed from the sheet's approved date and
carries no clock, so **relative times are day-grained** — "today",
"yesterday", "3 days ago" — never "2 hours ago", which the mock showed and the
data cannot support. Order by `sale_date`, tie-broken by `created_at`.

Do **not** order by `created_at` alone: for a synced deal that is when the
sync noticed the row, so a backfill or a re-sync would surface an old sale in
the strip as though it had just happened.

A **club entry needs the day the rep crossed the rung**, which a two-snapshot
diff cannot give — it can only say "sometime in the last 7 days". Walk the
range cumulatively per rep instead and record the crossing day. The deals are
already in memory and already sorted; this is one pass, and it is the
difference between "Jordan entered the $400k Club on Tuesday" and a vague
gesture at the week.

### Known cost, not an open question

Adding the club-ladder editor to Admin → Settings will fail the
`settings-panel.main.txt` step-8 guard. Per `CLAUDE.md`, regenerate that
fixture **only** after proving the delta is additive and every named writer
survives. Do not regenerate it to make the test go away.

### The top five are always ranked

The ranking rule as first written collided with reality in two places: the
first days of a **This Month** board and early January on a **This Year**
board, where it is normal for nobody to have cleared rung one — leaving an
empty table and the whole roster in the chasing group. A **custom range** hit
the same wall, having no ladder at all.

**The ranked set is everyone at or above the first club, OR the top five,
whichever is larger.** Clubs decide where the chasing group *starts*, not
whether anybody is ranked. Keaton: *"i agree on the board always ranking top
5 and the rest of your recommendation on that one."*

- Early in a period, before anyone has cleared a rung: the top five are
  ranked, everyone else is chasing. The board is never empty.
- A custom range ranks the top five, groups the rest, and shows **no club
  badges** — a club is defined against a period, and an arbitrary window is
  not one. No ladder is mapped to a custom range by length; "last 35 days"
  must never silently borrow the quarter ladder.
- Fewer than five reps with activity: all of them rank and the chasing
  section does not render.

This never *shrinks* the ranked set — it is a floor, not a cap — so the
no-bottom-N rule still holds everywhere it mattered: a rep is only ever
unranked as part of a named group with a target, never as a number at the
bottom of a list.

### My call: the new board's export matches the new board

Copy-table on the standings carries **no commission**, like the board itself —
a paste that quietly reintroduces pay undoes the point one screen later. This
costs nothing, because the existing leaderboard's copy button is unchanged and
still exports commission for anyone who wants that paste.

Marked as my call rather than Keaton's; cheap to reverse.

## Research behind the club mechanic

Two findings shaped this, both agreed with by Keaton.

**Rank feedback alone can backfire.** Barankay's randomised study of ~1,754
commissioned furniture salespeople across 204 dealerships found that *removing*
rank feedback **raised sales by roughly 11%**, driven by people learning they
ranked lower than they expected, and concentrated among men. An ACM CHI study
found low scorers who saw a leaderboard were demotivated while high scorers
were motivated; a health-wearables study found the negative effect persisted
and grew over ten weeks — which matters for something permanent.

*(These figures were read through secondary sources: both primary papers were
unreachable from this environment.)*

**Benchmarks are the fix.** The same body of work found that adding benchmarks
to rank feedback significantly raises performance. **A club is a benchmark.**
That is why the clubs are not decoration and must not be demoted to a minor
badge, and it is why "Chasing their first club" replaces the bottom of the
board rather than simply hiding it.

The neighbourhood view follows from the same place: the demotivating
comparison is with the person just ahead, not with the leader.

## What's left to the builder

- Exact wording of the second Counted-as pill, in Keaton's vocabulary.
- The default club ladders seeded for month, quarter and year. Pick round
  numbers that put most of the roster inside a club and leave the top one
  genuinely hard. These are admin-editable, so they are a starting point.
- Whether the week-ago snapshot reuses the existing previous-period
  computation or runs its own pass.
- Layout details at each breakpoint, within the existing palette and the
  44px coarse-pointer touch floors.
- How many "Recently happened" items to show, and how far back to look.
- Whether the Counted-as pills also fold into the range button's popover or
  stay as their own small control. They are two choices, not six, so either
  reads fine; pick whichever keeps the header to one line.

## Testing

Per the conventions already used throughout this codebase:

- Pure engine module with node assertions, each paired with a control so none
  can pass vacuously.
- Mutation-checked: at minimum, breaking the tie-aware ranking, removing the
  bottom-N suppression, letting a club ladder be used against the wrong
  period, and letting the two date ranges share state must each fail named
  tests.
- A browser pass against the real demo data, run against the unfixed build
  first where a regression is being fixed.
- `npm run build` clean, existing suite green — including
  `test/redesign-baseline.test.mjs`, which must be byte-identical, since no
  number may move.
