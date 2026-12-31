# 2027 rebuild — the navigation map, the Dashboard, and the leader's team page

**Status.** Settled: the five-tab map, the Dashboard, the leader's team page, and My Card.
**Open:** Competitions, the laptop layouts, and the push layer.

**Who decided what.** Everything marked *(Keaton)* is his call, in his words where
quoted. Everything else is my proposal with the reason given, and is his to reverse.

---

## Why we are doing this

Keaton, opening the conversation:

> "The purpose of this site is: Data & analytics, Commission tracking, Competition
> building / tracking, leaderboards and recognition, and an overall dashboard to see
> whats important - good and bad, so our business can make the right decisions when
> pivoting. I feel the site is good, but its not great. Data is hard to find sometimes.
> Nothing really displays wins great or if there are issues / low performance."

And, when asked who actually uses it:

> "Currently i dont think the site is used much. Thats part of the rebuild reason,
> needs to become so good people want to use it."

That second answer is the real brief. The site is not short of features — it is short
of reasons to open it, and hard to read once open.

### What we measured, rather than assumed

Live demo build, Chromium, real scroll container:

| | 390×844 (phone) | 1440×900 (laptop) |
|---|---|---|
| Dashboard page height | **3,863px — 4.9 screens** | 2,228px — 2.6 screens |
| Standings board | 701px | 529px |
| KPI cards | 688px | 139px |
| Monthly goal | 358px | 236px |
| **Breakdown (teams/reps)** | **864px, starting at 1,889px** | 553px |
| Weekly + Annual charts | 884px | 522px |

**The finding is not the length.** Everything above the breakdown is identical for
every person who opens the page — company standings, company KPIs, the company goal.
The one block that answers "how are my people doing" sits 2.4 screens down and opens
unscoped.

### The adoption finding, recorded but deferred

The site writes to `notifications` from exactly one place — `postNote()` in
`src/lib/db.js:450`. A deal comment is the only event, in the entire product, that
ever reaches out to anybody. Everything else is pull.

Meanwhile the engine already computes, daily: what each rep is owed on Friday, that
they just passed someone (`rankMovement`), how far they are from the next locker prize,
and that a deal just closed. None of it leaves the building.

*(Keaton)* "We will add the push notifications as well, we'll just tackle it later."
In scope, deferred, not designed here.

Also recorded: nothing measures usage — no page view, no last-seen. Asked who uses the
site, Keaton's answer was "I genuinely couldn't tell ya", and the site cannot tell him.

---

## Goals

- A page can be read on a phone without scrolling past things nobody asked for.
- The figure a person opens the app for is above the fold for that person.
- Fewer top-level places to look, with nothing deleted.
- One definition of every word, on every screen.

## Non-goals

- New analytics. Every figure here already exists in the engine.
- Changing any commission, payroll or permission logic.
- Door knocks. *(Keaton)* "Leave them out for now... its just not a priority."
- A commission estimator. *(Keaton)* their deals arrive already sold, so there are no
  open opportunities to project.

## Anti-goals — things that would make this a failure even if it shipped

- **Two definitions of one word.** The Performance page was deleted because it and the
  Dashboard both said "Revenue" and meant different things. Any new page that
  re-introduces that has failed regardless of how it looks.
- **A truncated number.** `$40,500.00` rendered as `$40,50…` reads as a real, smaller
  figure. Worse than no number.
- **A standing amber banner on the Dashboard.** Removed twice already.
  *(Keaton)* "i hate that. Remove those alerts from the dashboard."

---

## Approaches considered

### For the leader's front door

1. **An incident feed** — a list of what happened: records broken, reps gone quiet,
   rates sliding. Drawn three times, rejected three times.
   *(Keaton)* "Feels like an underwhelming page and just lots of information dumped on
   a screen", then "Still not right." The diagnosis: a list of five incidents cannot
   answer "where do I pivot", which is what the site is for.
2. **A swipeable question-stack** — one card per pivot question (are we hitting the
   month, who's up and down, is the funnel healthy, who needs me). Proposed, never
   drawn, superseded by (3).
3. **Scope — their own team's numbers, with drill-down.** *(Keaton)* "Shouldn't the
   today page just display the managers team data? And if they click to expand then it
   shows the specific information?" **Chosen.** It is a better organising idea than
   either of mine: it scales from manager to director to company with one page, it maps
   onto the scope model already in `scorecard.js`, and the incidents become *marks on
   the rows they are about* rather than a separate list.

### For the Dashboard

1. **Leave it; improve pages individually.** Rejected: the measurement above.
2. **Re-order and compress only.** Breakdown to the top, KPIs and goal collapsed.
3. **Re-order, compress, and scope it to whoever opens it.** The scoping is new for
   five managers; the re-ordering helps everyone, Keaton most. **These are separable
   and shipped separately** — the compression is (2) and is settled here; the scoping
   decision is still open and costs nothing to defer, provided the page is built on
   `buildPerformance` and the existing scope model rather than a parallel engine.

### For the navigation

1. **Keep eleven pages.** The default.
2. **Fold with a segmented control** at the top of each folded tab.
   Rejected *(Keaton)*: "I dont like the idea and space the toggle takes" — measured at
   57px on every page, for a control used occasionally.
3. **Fold with the page title as the switch.** **Chosen.** Zero added height, the same
   ⌄ gesture as the date control beside it, and a rep never sees it at all because they
   only have one thing under Card and Pay.

---

## Decisions

### 1. The map — five tabs

| Tab | Holds | Chevron for |
|---|---|---|
| **Card** | My card · My team | managers and up |
| **Stats** | Dashboard · Advanced stats | everyone |
| **Deals** | Sold · Appointments | everyone |
| **Pay** | Payroll `ADMIN` · Commissions · Bonus | admins; a rep sees none |
| **Comps** | Competitions, standings, Record Book | — one page, no chevron |

Account menu: Settings, Import `ADMIN`, Admin `ADMIN`, Sign out.

- **Eleven pages all survive.** Six stop taking a nav slot.
- **The title carries a badge** where there is something to act on — `Deals ⌄ 6` is the
  appointments needing attention. This is the answer to the risk that folding Leads
  would bury triage: the count is now visible without opening anything, which is more
  than the separate tab does today.
- **`ADMIN` is a word, not a lock** *(Keaton)*. I argued for a shield, on the grounds
  that a lock conventionally means "you cannot open this" and these are things only he
  *can* open; he chose the word, which is unambiguous either way.
- **Entries keep their existing names** *(Keaton)* — Payroll, Commissions, Bonus, not
  the "The run / Mine / Bonus pods" I had invented. A rename people must learn is a
  cost for nothing.
- **The team hub lives under Card, not Stats** *(Keaton)*. Card is you and your people;
  Stats is the company. This also keeps Stats to two entries rather than three.
- **The date control is a pill with no icon** *(Keaton)*: "hate the calendar icon...
  the standard calendar icons look so trashy and cheap". The text already says it is a
  date. It should read the preset name when one is picked and the real dates when the
  range is custom.

### 2. The Dashboard

Measured against the live page: **3,863px → 1,005px**; teams start at **1,889px → 540px**.

Top to bottom:

1. **Title · Trend button · date pill.** Trend is a bar-chart glyph *(Keaton)* beside
   the date, and opens the two charts.
2. **Summary box** — revenue headline; `$152,800 total job price` on its own sub-line
   *(Keaton, replacing a separate chip — the two figures carry their own labels so
   neither can be read as the other)*; the goal bar; the pace line; then six chips in
   two rows of three: **Ran · Closed · Close%** / **Avg deal · Markup · Commission**.
3. **Records strip** — one line, no sub-text *(Keaton)*.
4. **Standings** — top five with a club column, then the viewer's own row highlighted
   with its real rank and no separator *(Keaton)*. Expanding it reveals its own date
   filters, independent of the page's.
5. **Team rows** — rank, name, `ran · closed · %`, revenue, trend arrow. **No icons on
   team rows** *(Keaton)*; icons are a rep-level thing.

**Avg Comm % was removed**, and this is the one figure deleted rather than relocated.
*(Keaton)* "arent they the same thing?" — nearly:

```
markupPct = (job − baseline) / baseline  →  (152,800 − 79,800) / 79,800 = 91.5%
commPct   = repCommission / baseline     →   72,350 / 79,800            = 90.7%
```

The same quantity before and after deductions. It goes because **Commission $ and
Revenue are both on the card, so comm % is one divided by the other**, while markup is
derivable from nothing else there.

**Everything else from the old page has a home**: revenue and job price in the
headline, deals and avg deal and markup and commission in the chips, set/ran/close in
the rows, the goal in the bar, records and standings as strips, both charts behind
Trend.

**Standings now appear twice** — the five-row strip here and the full board under
Comps. Deliberate: the strip is the teaser, "See all 23 ›" is the way through. It only
holds if there is one engine behind both.

### 3. The leader's team page

Kept **separate from the Dashboard** *(Keaton)*, though the two came out five blocks
out of seven identical. **Therefore the summary box, the row and the expand must be
shared components used by both, not two copies** — same look, same definitions, one
place to change them. That is how two pages stay in step without being one page.

- **Scope decides the rows.** A manager sees their reps; a director their teams; an
  admin the company. The team lead is a row in their own team — which is where their
  own commission shows, the same way as anyone else's.
- **The row sub-line is `ran · closed · %`** *(Keaton)*, not a headcount. This is the
  single most valuable change in the whole design: it separates two problems that the
  old sub-line made identical. A rep running 36 appointments and closing 2 is a closing
  problem; a rep running 19 and closing 1 is an activity problem.
- **Icons are bare on the row** *(Keaton)* — 😴 gone quiet, 📉 sliding, 🏆 record — and
  explained only on expand, in **one line of fact with a number in it**, never a
  paragraph: "Close rate 24% → 6% since November", "No sale in 21 days", "Best month
  ever — beats $94,100, October". *(Keaton)* "I dont want the red description."
  Each line is one comparison against data already held; there is no rules engine and
  no generated prose.
- **The expand** shows the set → ran → closed funnel with the close rate, then revenue
  / commission / last sale, then the icon line, then **two buttons — Deals and
  Appointments** *(Keaton)*, both linking out to the existing pages filtered to that
  person and range. "Full card" was cut as redundant with what is already on screen.
- **Tapping a team goes into that team**, with a breadcrumb back; tapping a rep expands
  in place.
- **All the existing date presets**, behind one button *(Keaton)*.
- **Teams only** — no office grouping *(Keaton)*. Consequence, accepted: "which office
  deserves the next three reps" is not answerable on this page.
- The highlighted row carries **no "you" label** *(Keaton)*: "People know who they are."

### 4. My Card

Measured: **1,954px → 952px**, while *adding* the club, the next check and open deals.

**The club is the hero, and it is the only bold element on the page.** Gold-tinted
panel, club name, the figure, then a ladder bar to the next rung. The rank is
deliberately demoted to a small sub-line.

*Why.* The research on this is unusually clear: leaderboard-only gamification stops
working after six to eight weeks, because a board has one winner and twenty-two losers
and after two months everyone knows which they are. What keeps working is progression
measured against yourself. `#1 of 23` is a fact Stephen cannot act on; `$12,400 to the
$50K Club` is one he can, and so can the rep in 11th.

- **The club names its own period — "2026 YTD"** *(Keaton)*. A club is cumulative while
  the range picker governs the month below it; without the label that is two periods on
  one card, which is the trap that killed the Performance page.
- **Before the first rung the gold goes away.** A plain card, the same ladder pointing
  at the first club, and their own previous best to beat. This matters more than it
  looks: on 1 January every rep is in this state, so the card has to work on day one of
  a year, not only in December. If every hero were gold, gold would mean nothing — the
  treatment is the reward.
- **"Next check · estimated"** *(Keaton — American spelling, and the hedge, because he
  verifies and approves pay before it goes out)*. No deduction shown on it *(Keaton)*,
  and no sub-line: the label carries it.
- **Both sides of the funnel** *(Keaton)* — Self gens (appts set · ran · closed ·
  revenue) and Leads (ran · closed · revenue), with commission. Every rate blanks above
  100%.
- **Open deals · not yet paid** *(Keaton)*, with pay dates — not every deal. The scope
  ladder bottoming out: company → teams → reps → deals, one row component throughout.
- **Personal bests are two lines, not a block** — the 🔥 chip and "beat $34,100, Oct" on
  the ladder foot. A best is motivating while it is in reach; a best day from March is a
  trophy, not a target. The full set belongs on Records, where `personalBests()` already
  feeds a section.
- **Contests compress from 446px to ~110px** — one row per contest with your position
  and what you are chasing, tapping through to Comps.
- **Cancellations: parked** *(Keaton)*. If added later, a **count** on a rep's card and a
  **rate** only at team and company level — percentages go degenerate on small integers,
  the same argument CLAUDE.md already makes about personal bests.

### 5. Goals — the model flipped

*(Keaton)* "no one uses it and the information doesnt really go anywhere."

**Rep goals are removed.** The cause was not the UI: goals flowed *upward*, so fifteen
people each set a personal number and a team's target was whatever those happened to add
up to. That is fifteen people's homework producing a figure nobody asked for.

**Goals now flow down.** Company and office goals stay in `monthly_goals`, admin-edited,
unchanged. A **team goal defaults to a share of the company goal**, split by counted
headcount *(my call — visible, defensible to the team, and it moves when the team does;
last year's share would reward the team that did well and punish a new one)*, and is
**editable by an admin or that team's manager** *(Keaton)*.

The override needs no migration: `rep_goals` already has a `scope='team'` row type that
has never had an editor, `resolveScopeGoal` already prefers it over the fallback, and its
RLS already permits admins, the subject, and the subject's manager. The change is to swap
the fallback from "sum of the members' goals" to "share of the company goal", and give
that row an editor.

**Consequence checked:** the rebuilt Dashboard has no per-rep Goal column, so removing
rep goals costs nothing there. The leader's page goal bar is what needed a new source.

### 6. Conventions settled while here

- **Team names are `Team <surname>`** *(Keaton)* — Team Aguilar, Team Bagwell. One change,
  in `teamLabel()`'s fallback in `utils/team.js`, which renames teams on every surface at
  once; a custom `profiles.team_name` still wins. The project's own prose already used
  this form ("Team Niznik merged into Team Jones"); only the UI said it the long way.
  It is also 8 characters shorter, which is real width back on a phone row.
  Known edge case, not fixed: two heads sharing a surname would collide.
- **American spelling throughout** *(Keaton)* — "check", not "cheque".
- **Icons are visible to everyone** *(Keaton)*, and **reps can open their own team's
  scope**. Checked rather than assumed: the Dashboard leaderboard is already company-wide
  with a Commission column, and the expand shows `repCommission` = setter + closer only
  (`commission.js:191`), so no override money leaks. I argued for holding the icons back
  from peers on the precedent of the flex/away badges; Keaton overruled it, and his
  reason stands — people on a sales floor already know who is hot and who is cold.


---

## What is left to the builder

- Build on `buildPerformance` and the scope model in `src/utils/scorecard.js`. No new
  engine, no recomputed metric. If a figure is not already computed, ask before adding.
- `countsInTotals`, `saleOwnerId`, `repCommission` and the rest of the conventions in
  CLAUDE.md apply unchanged. Revenue is `baseline_revenue` everywhere.
- Every rate blanks above 100% (`rateOrNull`) — appointments come from RepCard and
  deals from the site, so a rep can close without a logged appointment. Never cap.
- Measure, don't eyeball: `getBoundingClientRect`, `getComputedStyle`, a hidden probe
  span for text width. A clipped money figure is a release blocker.
- The appointment columns are sparse in demo (12 appointments company-wide). Verify
  those surfaces against production-shaped data, not demo.

## Still open

| | Why it is open |
|---|---|
| **Competitions** | The "heavy lift" from the original brief. 3,887 lines, 252 type × goal × credit combinations. Not short of features. |
| **Laptop layouts** | Everything above is drawn at 390px. Payroll is run from a laptop. |
| **The push layer** | Deferred by Keaton, in scope. |
| **Dashboard scoping** | Whether the Dashboard itself opens scoped to the viewer. Costs nothing to defer while it is built on the shared engine. |
