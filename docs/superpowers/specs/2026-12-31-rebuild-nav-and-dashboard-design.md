# 2027 rebuild — the navigation map, the Dashboard, and the leader's team page

**Status.** Settled: the five-tab map, the Dashboard, the leader's team page, and My Card.
**Open:** the push layer. Everything else in this document is BUILT — see the
"What shipped" table at the foot.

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
| ~~**Competitions**~~ | ~~The "heavy lift" from the original brief.~~ **Designed — see Decision 7 below.** |
| ~~**Laptop layouts**~~ | **Drawn — see Decision 8 below.** Stats / Advanced stats still outstanding. |
| **The push layer** | Deferred by Keaton, in scope. |
| **Dashboard scoping** | Whether the Dashboard itself opens scoped to the viewer. Costs nothing to defer while it is built on the shared engine. |

---

# Decision 7 — Competitions

The "heavy lift" from the original brief. Keaton named two faults:

> "The builder is very cheap feeling and isnt well outlined or explained. It
> needs polished and more robust options as well. When someone wins nothing
> happens other than we can see it"

## What we measured

| | Today |
|---|---|
| The page, as a rep | **5,220px — 6.6 screens** |
| The page, as Keaton | 5,005px — 6.4 screens |
| Four live contest cards | 4,565px (Prize Locker alone 1,828px; Company Leaderboard 1,421px, of which 1,012px is standings) |
| The builder | **21 fields, 1,244px of content in an 855px modal, four abstract dropdowns, ONE line of explanatory text** |
| What a contest can score | `COMP_METRICS` = 2 entries |

The diagnosis, confirmed by Keaton: the builder is a form rather than a
conversation (`TYPE`, `METRIC`, `GOAL`, `WHO GETS CREDIT` — four shouted
abstract nouns), nothing is explained where it is chosen, and there is no
preview.

## Prior art

Enzy and RepCard were read at Keaton's request ("they both have a comps page
that work very well"). Most of what is published is vendor marketing, so the
claims are treated loosely. Three things they have that we do not, all three
of which Keaton took: **brackets** (knockout tournaments), **penalties as well
as prizes**, and **milestone recognition**. What they have that we already
have: live leaderboards, team-vs-team, any-timeframe contests, custom metrics.

One line worth keeping, from RepCard's own contest guide: *the cheapest prize
that works is recognition* — an argument for spending effort on the winning
moment rather than on more contest types.

## 7a — Call-outs (rep-created challenges)

Keaton's idea, and the most valuable thing in the rebuild for the adoption
problem: *"I'd also like reps to be able to do 'call outs' of their own so rep
x can set up their own mini comp and challenge rep y"*.

Every contest today depends on an admin setting it up, so the floor is only as
competitive as Keaton's calendar. A call-out is also the one notification that
writes itself — someone challenged you, by name.

**The engine already has it.** `matchup` (head-to-head), `individual`
(free-for-all) and `squads` (sides) all exist and score correctly. What is
missing is (1) reps cannot create contests — `canManage = isAdmin` — and (2)
there is no challenge-and-accept flow.

### The flow

1. A rep picks **who**, **most what**, **how long**, and **what's at stake**.
   Four fields, one screen, against the admin builder's 21.
2. **The person called out accepts or declines** *(Keaton)*. Declining is
   quiet — only the challenger sees it. A public decline means nobody ever
   declines, which means people avoid being called out at all.
3. **Then an admin approves it** *(Keaton, who reversed an earlier "no
   approval needed" — "It needs admin approval for now")*.
   - **Accept first, approve second** *(my call)* — the other order has Keaton
     reviewing challenges that then get declined.
   - **The gate is a setting, not hard-coded** *(my call)* — "for now" means he
     will want to loosen it, and it belongs beside the other admin-editable
     behaviour in `app_settings`.
4. **Everyone can see a running call-out** *(Keaton)*. The floor watching is
   most of the point, and it is what makes other people start one.

### Shape follows who is in it

**The rep never picks a type.** One person added is a duel; two or more and a
*Free-for-all / Teams* choice appears. Behind them: `matchup`, `individual`,
`squads`. Keaton asked for both of the latter: *"you can do more than one
person as well if wanted AND you can even set up team call outs, like a 3v3"*.

**The acceptance rule differs by shape, and has to** *(my call)*:
- a **free-for-all runs with whoever says yes**, as long as two do — a decline
  just means fewer players;
- a **team call-out needs everyone**, because `squads` scores by side total and
  3v2 is a formality, not a contest. A decline therefore offers a **swap**
  rather than killing the challenge — one person's no must not waste five
  people's yes.

Sides need not be even; `squads` allows 2v4 and sometimes that is the joke.

**The board follows the shape too.** Two sides get a tug-of-war; three or more
people get ranked rows, because a tug-of-war only reads with two ends. The gap
line always states the unit the rep can act on today — "$2,400 · one deal
swings it", "up 2 deals".

## 7b — Brackets

Knockout rounds, from the Enzy/RepCard reading, picked by Keaton. Seed eight,
three rounds, a final. **The only genuinely new engine work in Competitions**:
`competitions.rounds` already exists, so the round structure is there; pairing
and elimination are new.

A tree does not fit a phone, so the card shows **one round at a time** with the
path above it (`Round 1 ✓ · Semis · Final`) and the knocked-out **named** below
— being named after you are out is a record of having been in it.

## 7c — The builder

**"What are you running?" replaces "Type."** Seven templates, each setting the
four dropdowns behind the scenes: Top closer · Team race · **Head to head** ·
**Bracket** · Hit a number · Prize ladder · One company goal.
`Something else — all the options` keeps every existing combination for the
rare case, so **nothing is removed**; it is just no longer the first thing you
meet. (Keaton caught that the first draft of this list omitted head-to-head and
bracket.)

**Every field says what it does, where it is chosen.** "Revenue is baseline,
the same figure the Dashboard uses — never the job price." "Runs 31 days.
Deals count by their closing date." "22 reps. Deactivated people aren't
listed."

**Credit is shown as a worked deal, not named** *(my call, and the fix for the
worst offender)*. Six options with no explanation anywhere becomes one example
— *Jeremy sets it, Stephen closes it, $10,000* — with what each rule scores
them:

| Rule | Jeremy | Stephen |
|---|---|---|
| Both get it | $10,000 | $10,000 |
| Split it | $5,000 | $5,000 |
| Setter, plus half to the closer | $10,000 | $5,000 |
| Setter only | $10,000 | — |
| Closer only | — | $10,000 |
| Solo deals only | — | — |

Nobody ever has to learn what `lead_bonus` means. And the last row teaches
something currently impossible to discover without saving a contest and looking
at it: under *Solo only*, this deal does not count at all.

**A live preview card** sits under the form, showing what reps will see. On a
laptop it belongs beside the form, not under it.

## 7d — Exclusions

Keaton's addition, and it closes a real hole — nothing stopped a rep winning a
deal-count contest on five tiny jobs:

> "I would add a page to the builder as well — things that dont count: such as
> deals below x revenue, cancels, status is x, etc."

**Named "Exclusions"** *(Keaton, over my "What counts")*, and the same word on
both sides deliberately: a rep and an admin must read the same heading when
there is a dispute.

The page carries: **smallest deal that scores**; **which statuses count** (from
the admin-editable list, with Sales Issue off by default — a job in dispute is
not a win yet); **offices**; and a **minimum-volume floor**, which is what makes
rate metrics safe to score at all.

**Canceled and Hidden render as locked toggles with the reason.** That is
already the behaviour — `scores()` gates on `countsInTotals` — and it is
currently completely invisible. The line beneath them is the one that surprises
people: *a deal that cancels mid-contest drops out of the standings then and
there.*

**Reps see the exclusions on the contest** *(Keaton, "so there's no disputes")*,
collapsed to one line by default. The heading matters less than two things
inside it: the rules stated **as facts**, and an amber line naming **their own**
excluded deal — *"1 of your deals is excluded. Rivera — $4,200, under the
minimum."* A rep almost never disputes the policy; they dispute where their
deal went.

## 7e — Scoring

**I first reported this as two metrics and was wrong.** Keaton pushed back
("We have more than just the two you are saying already built into the site"),
correctly: **`credit_mode` multiplies the metric**, so two metrics × six credit
modes = **twelve** distinct scoring questions buildable today, plus `team_avg`'s
per-rep averages of each = **fourteen**. Self-gen deals, leads closed and
self-gen revenue — which I had listed as new — already exist.

**That is part of the builder problem, not a separate point.** Nobody can
discover that "self-gen deals" is `METRIC: Deals closed` + `WHO GETS CREDIT:
Solo only`; you have to multiply two abstract dropdowns in your head. **The fix
is to offer them as named scoring options** — *Self-gen deals*, *Leads closed*,
*Revenue you closed* — with the two columns set behind the scenes, exactly as
the templates set type and goal mode.

**Four new metrics** *(Keaton rejected markup and commission earned from my
proposed six)*: **appointments set**, **appointments ran**, **close ratio**,
**show rate**.

Dropping those two collapsed the scope usefully: **every remaining new metric
is appointment-side.** Set and ran come from `leads`; close ratio is deals ÷ ran
and show rate is ran ÷ set, so both are arithmetic once the first two exist.
That is **one engine change** — teach the contest scorers to read `leads`,
which they have never done — and four metrics fall out of it.

The two rates are only safe because Exclusions can now carry a volume floor.
Without one, a rep who runs one appointment and closes it has a 100% close rate
and wins.

## 7f — Prizes by place

`competitions.prize` is a single TEXT column, so today a contest has one prize
and 2nd place is worth nothing. **A prize per finishing place** *(Keaton)*,
plus **a line for last place** *(from the RepCard reading, picked by Keaton —
and he already runs contests this way: his own call-out stake was "loser buys
lunch")*.

Both ends show on the card. The reason it matters: *"$3,100 behind 2nd"* only
means something when 2nd is worth something.

## 7g — The page

**Tiles, two across, clicked into, with the standing beneath** *(Keaton)*.
Picked from three mocked shapes; he chose the one where **the prize is the
picture**.

- **The photo is already stored.** Migration 067 put a photo on every locker
  rung and nothing on the page shows it. Where none is set the tile falls back
  to an icon — one layout, two states, not two layouts.
  Known: 067 caps photos at 128px / ~8KB because fifteen ride in one row, so at
  181×76 on a 2× screen they will look soft. Crisp images are the Supabase
  Storage upgrade 067 already names — `image` holds a URL and nothing in the
  engine changes.
- **The badge shows the dates it runs, not days left** *(Keaton)*. "1–31 Jan"
  says whether a contest is running or upcoming by itself, which removes the
  second meaning a bare countdown had to carry (`compCountdown` returns `left`
  **or** `until`). The badge still turns gold when a contest is nearly over, so
  urgency survives without a number. Measured: widest range `1 Jan–31 Mar` =
  76px in a 181px tile, nothing clipped. **Open:** a contest crossing the new
  year needs a year in the range (~110px) — the format needs a rule for when.
- **Anything needing an answer sits above the contests.** A call-out waiting on
  you is an action, not a standing.
- **A tile can only carry the top prize** — measured, two-across gives ~159px of
  text and "🥩 Steak dinner · 🥈 Half-day Friday" needs ~200px. The full prize
  list is on the board.
- **The full standings stay**, behind a tap. Keaton's earlier decision — *"show
  me everyone's scores for the competition, not just the people that earned
  it"* — is intact; what changed is that you reach one board at a time instead
  of scrolling past four.

**Measured: 504–714px for four to six contests, against 5,220 today.**

## 7h — The winning moment

Keaton's second complaint. Three parts *(my proposal)*:

1. **Announced** — the winner rides at the top of the page for a week: name,
   score, prize.
2. **Kept** — a row on the winner's own card ("4 contests won · last: 3 v 3
   Call-out, 21 Dec"), beside prizes earned and best month.
3. **Recorded** — a **Hall of Fame** in the Records tab: every contest ever
   won, with its prize, plus a **most-wins board**. The tally is what makes
   winning cumulative; a contest that ends and vanishes is worth less than one
   that adds to something you keep.

**Call-out wins are counted separately on that board** *(my call)*. If reps
create their own challenges, someone can farm wins by calling out the same weak
rep repeatedly. The approval gate already blocks the extreme case, so this is
not policed — it is just stated: *a win you set up yourself isn't the same as
one you were put in.*

## 7i — Milestone moments

From the prior-art reading, picked by Keaton. **`clubCrossings` already detects
every club crossing** — it feeds the Dashboard's "recently happened" strip — and
nobody is ever told. The moment names **what is next** ("$50K Club — $12,400
away"), which turns a milestone into momentum rather than a full stop.

## 7j — Revenue clubs vs the prize locker

Keaton: *"We made the revenue clubs separately from competitions, but it would
probably be better to have those synced."*

They are the same structure with one load-bearing difference:

| | Revenue clubs | Prize locker |
|---|---|---|
| Stored | `app_settings.standings_clubs` | `competitions.tiers` |
| Shape | `{month, quarter, year: [{at, name}]}` | `[{at, prize, metric, image}]` |
| Order | sorted ascending | hand-set (067, mixed metrics) |
| What you get | **the highest rung cleared** — one label | **a count of every rung hit** |

A club is an **identity** ("you're in the $35K Club" — singular, the highest);
a locker is an **inventory** ("4 of 15 prizes" — everything earned). Both are
right for their purpose; you would never say "you're in 4 clubs".

**DECIDED (Keaton): neither merge nor separate — the clubs absorb the prize.**

> "I say the clubs are in there as a standing thing and I'd probably want to
> include prizes on them with only some of the higher tiers"

Simpler than my recommendation and better. Nothing merges; the club ladder gains
the one thing it was missing.

- **A club rung gains an optional `prize` and `image`.** Most rungs stay a bare
  name; **only the higher ones carry a prize**, which is exactly what makes the
  prize rungs read as the ones worth chasing — if every rung carried something
  the signal would vanish. A rung with no prize renders as a name and a dash.
- **No locker contest adopts anything**, so clubs keep their own semantics
  intact: highest rung cleared (not a count), company-wide revenue, and
  **no Exclusions** — a rep must never be in the $35K Club on the Dashboard and
  out of it on a contest card.
- **The clubs are a standing tile on Comps, pinned above the running contests,
  full width, with "all year" where a date range would be.** It is the one
  contest that never ends, so a countdown would be meaningless. Outlined pips
  mark the rungs carrying a prize.
- **The ladder is biggest-first**, matching Keaton's earlier call on the locker
  ("smaller prizes on bottom and they scroll up to see the bigger items").
- **One shared ladder component**, used by `StandingsBoard`, `PrizeLocker` and
  this — they already draw the same pips, the same "N to the next" and the same
  gold rung, two or three times over.
- **NO MIGRATION.** `standings_clubs` is already an `app_settings` value, so its
  rungs gain keys for free. The whole change is the editor, the renderer and the
  shared component.

**The thing to price before setting thresholds** *(flagged, not resolved)*:
clubs reset each January so a prize rung pays once a year, but — per Keaton's
own locker decision, "No, no first come" — **everyone who reaches it earns it**.
Four reps at $100K is four sets of season tickets, unbounded. The recommendation
is **not** to add a first-come rule but to **set the threshold so the headcount
is the control**, which keeps the promise honest rather than making two reps race
to claim a prize they have both already earned.

**Considered and rejected: making clubs a permanent locker contest.** One
engine, and clubs would inherit prize photos and the Hall of Fame for free — but
a contest can be deleted, has a countdown, appears in Live, and carries
exclusions, all wrong for a permanent recognition tier. It would need four flags
saying "this contest isn't really a contest".

## Schema this implies

All in the jsonb family `rounds` / `tiers` / `sides` already use — one
migration:

| Column | Shape | For |
|---|---|---|
| `competitions.prizes` | `[{ place, prize }]` + a last-place entry | 7f |
| `competitions.exclusions` | `{ min_deal, statuses, offices, min_volume }` | 7d |
| `competitions.bracket` | pairings and advancement | 7b |
| `competitions.created_by` + an accept/approve state | — | 7a |

`COMP_METRICS` grows by four, and the contest scorers learn to read `leads`.

## Still open in Competitions

- The year-boundary rule for the date badge (7g).
- Whether a bracket's rounds are fixed-length or advance when both sides have
  played.

---

# Decision 8 — The laptop layouts

Everything in Decisions 1–7 was drawn at 390px, on purpose: reps are in the
field and the phone is the harder constraint. But payroll is run from a laptop,
the Dashboard is a desk page, and My Card is now the default landing spot for
everyone — so each page needed a second shape. Keaton's instruction was
**"let's go page by page"**, and each layout below was approved before the next
was drawn.

## Measured, every cell checked for clipping

| Page | Today | Rebuilt at 1400px |
|---|---|---|
| Dashboard | 2,228px (1440) | **674px** |
| Comps | 5,005px | **816px** |
| Team page | — (new) | **618px** |
| My Card | 1,160px | **743px** |
| The builder | 1,244px of content in an 855px modal | **1040 × 491** |

Every figure above is `getBoundingClientRect` on the rendered page, with every
money cell, table cell and label checked for `scrollWidth > clientWidth`. Zero
clipped at any width.

## What the width is spent on, page by page

**The Dashboard.** The summary keeps the full width so the six chips get a real
row with dividers instead of the phone's cramped 2×3 grid, and the goal bar sits
beside the headline rather than under it. **The team table and the standings
become peers**, side by side, so reporting and recognition are visible at once —
on the phone the standings is a screen above the teams. Trend arrows move inline
into the Revenue cell.
**Deliberately NOT done: refilling the columns cut in November** (markup, avg
deal, set). There is room for them at this width. The cut was deliberate and the
point of the width is breathing room, not more data.

**Comps.** The clubs become a **hero with the ladder laid out left to right** —
seven rungs, the cleared ones ticked, the current one ringed, the prize-bearing
ones flagged with their icon. That is the one thing a phone cannot draw, and it
lets a rep read their whole year in a line. The photo sits to the *left* of it
rather than banding across the top, because a 1200px-wide short band wastes the
width. Contest tiles go **three across, not four** — the photo gets 116px of
height and nothing truncates. The pending call-out becomes one bar with its
buttons inline.

**The builder.** The steps become a **left rail carrying your answers** ("Top
closer", "Revenue · January") rather than an anonymous progress bar, so you can
see where you are and jump back. **The preview moves beside the form** — flagged
when the phone version was drawn, shown here. And the credit table gets **aligned
columns**, so the six rules compare by scanning down rather than reading each row.

**The team page.** The summary strip gets real columns, **each naming its own
denominator** ("of 19 set · 74% held", "6 of 14 held") — which is what stops a
rate being read without knowing what it is a rate of. Column headers appear,
which the phone cannot afford. The expand puts **the funnel beside the reason**
instead of below it.

**My Card — this REVISES the earlier "it stays a single column" trade.** Keaton:
*"yes let's visit a different view for laptop"*. The win is one change:
**the two stat groups become one table**, self-gens and leads as rows, the four
stats as columns — so 36% closing on self-gens sits directly above 33% on leads
instead of being two stacked blocks compared by scrolling. The **club ladder runs
across the hero**, the same component as Comps. Commission moves to the hero's
right with the personal best beneath it; Open deals and Contests sit side by side.

## Rules that came out of this, and they generalize

**One plain line of fact, never a write-up.** Keaton killed the prose flag
explanation twice — first as "the red description", then again when the laptop
drawing re-inflated it into a heading plus two paragraphs: *"i dont think we need
a full spell out"*. Then tighter still: **"Closing rate is 6%. Team average is
43%."** Two plain declaratives. The comparison is the part that earns its place —
6% alone does not tell a manager whether to act. The design doc had this right
all along ("one plain line of fact"); the drawing drifted, not the decision.

**Each figure is said once.** The first laptop team page printed "closing 6% of
what he ran" in the funnel caption *and* in the line two inches below it. The
funnel now carries the show rate ("held 88% of the 41 he set") and the line
carries the close rate and its benchmark. Same fault class as the Dashboard's
duplicated month revenue.

**A totals row totals every column, and a rate is computed, never averaged**
*(Keaton asked for the row; the arithmetic is my pushback)*. He asked to "average
the closing rate between self gens and leads". **A mean of two rates is not the
rate of the combined population**: 5/14 is 35.7%, 2/6 is 33.3%, the mean is
34.5%, but 7 closed ÷ 20 ran is **35.0%**. The gap is trivial on these numbers
and ugly when the populations are uneven — 100 self-gens at 40% and 2 leads at 0%
averages to 20% against a true 39%. So the totals row computes closed ÷ ran, the
same way every other rate on the site does, which also means it can never
disagree with the rows above it.

**Blank, not a dash, where a label already explains the absence** *(Keaton)*. The
Leads row's "Appts set" cell is empty: the row says Leads, so the reader already
knows the rep did not set them. The dash and its caption were both explaining
what two labels already said.

**19 set against 20 ran is honest and stays.** On the Totals row a rep can have
sat more appointments than he booked, because some were another rep's leads. It
invites a double-take; the alternative was hiding a true figure to avoid one.

## Still open

| | Why it is open |
|---|---|
| ~~**Stats / Advanced stats**~~ | **Done — see Decision 9.** |
| **The push layer** | Deferred by Keaton, in scope. Still the single biggest lever on the adoption problem: the site writes to `notifications` from exactly one place (`postNote`), so every fact the engine computes daily — Friday's pay, a rank pass, locker distance, a club crossed, a call-out waiting — never leaves the building. |

---

# Decision 9 — Advanced stats

**Measured first, and it inverted the assumption.** The page was expected to need
a laptop layout. It does not — it is already a good laptop page. The problem is
the other direction:

| View | Phone | Laptop |
|---|---|---|
| Setters | 1,959px · **2.3 screens** | 900px · 1 screen |
| Closers | 3,948px · **4.7 screens** | 1,406px · 1.6 |
| Teams | 1,151px · 1.4 | 900px · 1 screen |

**Two changes, and only one is about width.**

1. **The chooser collapses once you have chosen.** The four 150px door cards stay
   on screen after you pick one, so the first data row lands at **460px of a
   900px screen**. As pills it lands at 310px. Same move as the Deals filter
   collapse.
2. **On a phone the seven columns become rows.** The row carries the name, the
   headline figure and the denominator sub-line; the rest opens — the same
   pattern as the team page, the standings board and the Comps tiles.

**Deliberately unchanged: the table itself.** Every column is labelled, every
rate names its denominator ("of 2 assigned", "1 of 2 held"), and the close rate
blanks rather than lying when nothing was held. It is the best-built table on the
site.

## Does it duplicate the new team page?

Keaton asked, and it is the right question — two pages answering one question
with different vocabularies is what killed the Performance page.

| | Team page (Card toggle) | Advanced stats |
|---|---|---|
| Scope | your team, automatically | company-wide |
| A person appears | once, combined | **split by role** — separate Setter and Closer boards |
| Columns | Revenue · Deals · Commission + ran/closed/% | Setters: Revenue closed · **Doors** · Appts set · Sets closed<br>Closers: Revenue closed · Appts ran · Closed · Close rate · **Avg markup** · Commission |
| Expand | funnel + one line of fact | — |
| Flags | 📉 😴 at rep level | none |
| Appointment records | none | every appointment, with status, disposition, notes |

**The overlap is real but narrow: only the Teams door.** Its six columns are
four-sixths the team page, and the team page does that job better — it is scoped,
it flags, it carries the funnel.

**What would actually be lost by cutting the whole page** (asked and answered
before deciding):

- **Doors.** Advanced stats is the ONLY surface for field activity. The Dashboard
  shows none by decision; My Card had them removed. The feed, table and rollup
  trigger would keep running with nothing displaying them.
- **Revenue closed** — the baseline of deals a person *closed*, on its own. The
  leaderboard's Total Revenue is owned + closed-for-others combined.
- **Avg markup per closer** — markup on deals they closed, against the
  Dashboard's markup on deals they *own*. Different denominator.
- **Role-ranked company boards.** The Dashboard's Setters/Closers pills filter the
  leaderboard but do not change its columns, so a setter is still judged on
  closer columns.

Reachable elsewhere, so not lost: appointment records (Leads, filtered to a rep),
team totals (team page + Dashboard breakdown), close ratio per rep (team page,
same `deals ÷ setRan` rule), and deals / commission / revenue per person.

**DECIDED (Keaton): keep the page as it is, including the Teams door.** The two
layout changes above stand; nothing is cut.

---

# Decision 10 — Pay, Admin, and two overflow bugs

Keaton: *"Any adjustments to the pay page, payroll, commissions? And admin page
needs an overhaul."* Measured all five before answering.

| Page | Phone | Laptop |
|---|---|---|
| Payroll | 2,016px · 2.4 screens | 1,322px · 1.5 |
| Commissions | 1,108px · 1.3 | 945px · 1.1 |
| Bonus (`/myteam`) | 844px · 1 screen | 900px · 1 |
| Admin → People | 1,769px · 2.1 | 1,362px · 1.5 |
| **Admin → Settings** | **10,482px · 12.4 screens** | **7,548px · 8.4** |

## 10a — The Pay pages need nothing

Payroll is dense but it is the admin workspace, and it was rebuilt from a design
review Keaton approved — the run card, "Before you pay" and the payee table are
the strongest screens on the site. Commissions and Bonus are about one screen
each. **No changes proposed and none made.**

## 10b — Admin → Settings: eighteen flat sections

The worst page on the site, by a distance — worse than Competitions was at 6.6
screens. Eighteen sections in one scroll, no grouping, no navigation, no search.
To change the pay date rule you scroll past six unrelated things; to find the API
keys you have to know they are called "Outside Access".

**Six groups** (the membership is the decision; the names are mine):

| Group | Holds |
|---|---|
| **Branding** | Logo · Site Name |
| **Deals** | Deal Statuses · Payment Methods · Offices · Override Exclusion Items |
| **Pay** | Override Rates · Pay Date Rule |
| **Recognition** | Clubs · Dashboard Red-Flag Floors |
| **Feeds** | Lead Feed (CRM webhook) · Feed: Not Field Reps · Estimates From Leads |
| **Data & history** ⚠ | Data Start Date · Sync: Excluded Reps · Sync: Skip Deal Names |

**The sync skip lists live under Data & history, not Feeds.** A wrong entry there
silently stops a deal importing — that is the "careful" category, not a feed
setting. (The first mockup counted them in both groups; caught and corrected.)

### The shape — decided by Keaton over two rejected alternatives

1. **A left rail carrying the summaries.** Rejected: *"The side panel is given
   too much space in my opinion"* — measured, it cost 248px of a 690px content
   pane, 23% spent permanently on navigation.
2. **Groups as pills after you pick one** (the Advanced stats doors pattern,
   proposed as a compromise). Also rejected: *"I don't like that."*
3. **CHOSEN: a card grid to land on, and straight into the group with a back
   link.** *"I want the top pic but not toggles when you click into it."*

**Measured: landing 433px, inside a group 392px**, against 7,548 today. Content
width inside a group is **938px** rather than the rail's 690.

### What the grid does that a list of eighteen cannot

- **The landing page IS an audit.** Every card states what that group is
  currently set to — "Manager 3% · Dir/VP 5%, Tucson 3.75% · Friday, week +1" —
  so the whole configuration of the site reads from one screen without opening
  anything. Today, to learn what the override rates are, you scroll to them.
- **"Careful" is its own band, with a border and a reason** ("these change what
  the whole site counts"). A flat list of siblings cannot say that.
- **Search**, in the header in both states. Eighteen settings means you usually
  know what you want, and "Outside Access (API keys)" is unfindable otherwise.
- **Each group leads with what it does and what the consequence is** — "Changing
  a rate never re-prices a deal already sold", "Existing pay dates never move".
  That knowledge currently lives in CLAUDE.md and nowhere a user can see it.

## 10c — Two overflow bugs, found by measurement

**Neither is on the page that reported it.** The Commissions page measured a 17px
sideways scroll at 390px; probing it found the cause elsewhere, twice.

**1. The shared top bar (17px, every page).** `div.w-48` — the user menu — inside
`nav.h-14` with `px-5` padding puts its right edge at 407 in a 390px viewport.
**Already documented in CLAUDE.md** from the vertical-budget work, at 360px:
*"the shared layout's top-bar user menu (`w-48` in `Layout.jsx`), present on
untouched pages too."* Same bug, 30px further up the width range. The fix is to
let that menu shrink below 192px on a phone.

**2. The bottom nav scrolls sideways for an admin (the real one).** It measures
**560px of items in a 390px phone** — ten entries at a 56px minimum: Card, Stats,
Deals, Pay, Comps, Leads, Commissions, Payroll, Import, Admin — with
`overflow-x: auto`, so it does not clip, it scrolls. **On a phone you must swipe
the nav bar sideways to reach Admin, and nothing on screen says it is there.** A
rep sees six items (336px) and has never hit it, which is why it has gone
unreported.

**The five-tab nav from Decision 1 fixes this by construction**: Card · Stats ·
Deals · Pay · Comps is 280px, comfortably inside 390, with Admin, Import and
Settings in the account menu. It was designed for clarity; it happens to also fix
a real bug.

---

# Decision 11 — the Revenue caption

Keaton, on the Dashboard summary: *"I'd remove the baseline subtext and just have
the total job price subtext with its number"*, and again when it resurfaced:
*"drop the baseline subtext"*.

**The sub-line under a revenue figure reads `$152,800 total job price`** — no
`Baseline ·` prefix.

**Why it is right, not just shorter.** The headline *is* revenue, and revenue is
`baseline_revenue` everywhere on this site (convention #1 in CLAUDE.md). So the
prefix announced the figure that never varies in order to introduce the one that
does. Dropping it puts the weight on the job price, which is the only new fact
the caption carries.

**The word after the number must match its card.** Revenue reads "**total** job
price"; Avg deal reads "**avg** job price". "Total" on an average is a different
and wrong number. `KpiFigure` takes its caption from the caller, so each card
states its own — this is the thing to get right when it is built.

**Five places:** the Deals page's Revenue and Avg deal cards, the Dashboard
summary sub-line, and the leader's team page summary.

## How this was missed, which is the more useful record

The decision was made early in the design conversation **and never written into
this document**. Both laptop mockups — the Dashboard and the team page — were
then drawn with `Baseline · $152,800 total job price`, contradicting it, and
nothing caught it until Keaton asked what had changed about that box. Both
mockups have been corrected.

**A decision that is not in the doc is a decision that will be re-made wrong.**
The same fault class as the one-line flag rule in Decision 8 — except that one
*was* recorded, which is why the drift was caught by reading rather than by luck.

## What had already shipped before this session (CLAUDE.md, live today)

Separate from the above, and not undone by it:

- `KpiFigure`'s second figure stopped being a second headline and became **a
  caption** — one number plus "…job price" — which took the Deals KPI row from
  171px to 114px and removed 100px of dead space from two cards.
- That caption **wraps rather than truncates**. The old pair carried `truncate`
  on each half, which rendered `$40,500.00` as `$40,50…` on an iPad — a
  truncated number that still reads as a real, smaller one.
- **"Baseline = company's cost basis" came off** the Dashboard's Revenue card: it
  explained the same word twice and made that card 60px taller than its
  neighbours.

---

# Decision 12 — Deals and Appointments

The last two pages, and the two halves of the new Deals tab.

| | Phone | Laptop | Chrome before the first row |
|---|---|---|---|
| **Deals** | 1,498px · 1.8 screens | 900px · 1 screen | **444px** of 900 |
| **Appointments** (`/leads`) | 1,741px · 2.1 | 1,162px · 1.3 | **419px** of 900 |

## 12a — Deals needs nothing

The vertical-budget work already landed here: the four selects are folded behind
a Filters button and the KPI cards carry the caption form. The remaining 444px is
the price of a filter bar, a five-card KPI row and a tab row, and no block in it
is wrong. **No changes proposed.** (It showed one deal when measured because the
measurement ran on 1 January and MTD was a one-day range — not a fault.)

The only change reaching this page is Decision 11's caption, on the Revenue and
Avg deal cards.

## 12b — Appointments: 419px of chrome becomes 178

This page never got the treatment Deals had. Five changes:

1. **The paragraph goes, because the table already says it.** The two-line
   explanation under the title — "an appointment that RAN counts as an
   estimate… deal counts and revenue always come from the Deals page" — is
   exactly what the column sub-labels say where you read them: *"they booked
   it"*, *"of those"*, *"another rep's"*. Prose explaining what the headers state
   in place.
2. **Three selects fold into one Filters button**, same as Deals. **The presets
   stay visible** — they were put on screen deliberately and hiding them is a
   change this project has already reverted once.
3. **Import CSV moves into the `⋯`.** A rare admin action sitting at full button
   weight above the data.
4. **The feed warning becomes one line** with a link to where it is fixed.
   **Kept, deliberately**: a standing alert was wrong on the Dashboard because
   that page is a scoreboard — this is the page where a broken feed gets fixed,
   so it belongs here. It just did not need a full-width block for one sentence.
5. **List | By rep moves up beside the title**, because it is what the page *is*,
   not a filter on it.

**On a phone the six columns become rows**: Set · Ran · Closed on the row — the
self-gen funnel, which is the question being asked — and the expand carries the
rest.

## 12c — The drill-down, which must survive intact

Clicking a rep opens **their appointments**: Date · Customer · Role · Setter ·
Closer · RepCard outcome. Three details earn their place and none may be lost in
a restyle:

- **The counterparty is what the eye lands on.** The viewed rep's own name is
  MUTED on whichever side is theirs. You opened Conner's row; you know it is
  Conner's. *Who ran it* is the question this board exists to answer.
- **Another team renders as an amber chip** beside that person. A lead crossing
  teams is the case that prompted the board.
- **The outcome is RepCard's own wording** ("Signed Up", "No Showed"), not our
  normalised status. Nothing links an appointment to a deal, so the rep's own
  disposition is the honest version; a reconciliation would be fiction.

**On a phone the expand holds BOTH** the leftover numbers (show rate, closing,
and the leads group under its own divider) and the appointment list beneath, with
the count in its heading. The laptop row already carries all six columns, so
there the expand is purely the list. The live code already does this; the first
mockup drew only the numbers half and was corrected.

## Build items this pass produced (not design questions)

| | Where |
|---|---|
| Top-bar user menu `w-48` overflows 17px at 390 | `Layout.jsx` — see Decision 10c |
| Bottom nav needs 560px for an admin's ten items | fixed by the five-tab nav, Decision 1 |
| `teamLabel(null)` returns the literal `'Team'` | `team.js:101`; `RepActivityTable.jsx:219` calls it unguarded while **line 265 in the same file guards it**. Fix the fallback to `'Unassigned'` — the word the rest of the site already uses — in the same pass as the `Team <surname>` convention |
| "Deals Pipeline" → **Sold** | page title |
| "Leads" → **Appointments** | page title and nav |

---

# Decision 13 — the tab is Pipeline, and the pages keep their own names

Keaton, on the proposed "Sold": *"i don't like sold because it also includes
appointments that didn't sell."*

**He was objecting to the wrong word and found the right fault.** "Sold" was
only ever meant to rename the DEALS PAGE (Decision 12's build item), not the
tab — but the objection exposes what that rename was papering over: the tab was
**Deals** and one of its two children was **also** the deals.

**A PARENT AND A CHILD MUST NOT NAME THE SAME CONCEPT.** This is the
two-levels-in-one-header-row trap, for the third recorded time in this codebase
— the Dashboard leaderboard's `Deals · Self-Gen · Lead Closes` (a total, a slice
inside it, and something outside it, at one level) and the Leads by-rep board's
`Ran` / `Leads Ran`. Both were fixed by flattening. Here the fix is the same
shape, applied upward: **name the parent for what the pair IS**, and let each
child keep its own plain name.

- **The tab is `Pipeline`.** It is the only candidate that says WHY those two
  pages live together: an appointment becomes a deal, and the tab is that
  journey. Rejected: **Sales** (every tab here is sales, so it distinguishes
  nothing — the objection that killed "Activity"), **Jobs** (the business's own
  word, but an appointment that never sold is not a job — Keaton's own
  objection, one level up), **Records** (true, it is the only tab of individual
  rows, but cold).
- **Known tension, accepted**: in sales "pipeline" often implies open work,
  while this includes Paid deals. Against that, the page has carried the title
  "Deals Pipeline" for a long time and nobody has read it that way.
- **The children are `Appointments` and `Deals`.**

## This CANCELS a build item

Decision 12 listed `"Deals Pipeline" → Sold` and Phase 1 deliberately held it
for the nav phase. **It is now withdrawn, not deferred**: the deals page is
called Deals, which is what it has always been, and no rename happens there at
all. The surviving rename from that list — `Leads → Appointments` — shipped in
Phase 1.

**The nav (Decision 1) therefore reads: Card · Stats · Pipeline · Pay · Comps.**


---

# What shipped (Jan 2027)

Every decision in this document is built and live on `main` except the push
layer, which Keaton parked himself.

| | State |
|---|---|
| **1** five-tab nav | Shipped. A sixth tab, admin-only, was added after Keaton reported "I don't have an admin page anymore" — the account menu's affordance on a phone is two letters in a circle, which reads as a logo. |
| **2** the Dashboard | Shipped. |
| **3** the leader's team page | Shipped. **One thing it asked for was NOT done**: the shared row component. `Team.jsx` has its own `Row`/`Fig` and the Dashboard its own `RowCells`. Nothing is wrong on screen; they are two copies that can drift. |
| **4** My Card | Shipped, including **"Next check · estimated"**. Two deliberate deviations, both recorded in CLAUDE.md: the revenue club landed as its own strip rather than as the gold hero with the rank demoted (the hero already carried four things), and "Open deals · not yet paid" became the stat drill-down rather than its own block. **Cancellations stay parked**, per Keaton. |
| **5** goals flow down | Shipped. A team's target is its SHARE of the company goal split by counted headcount, overridable by an admin or that team's lead; rep goals are gone from the site. |
| **6** conventions | Shipped. |
| **7a–7j** Competitions | Shipped, all ten. |
| **8** laptop layouts | Shipped in full — the builder's left rail and live preview (modal 1152px at 1440: rail 188 · form 566 · preview 300) and the Comps club hero with the ladder left to right. **One deliberate omission**: clubs have no photo to put beside the ladder, and inventing one was out of scope — see CLAUDE.md. |
| **9** Advanced stats | No change was wanted — "we wont change anything now then". |
| **10a** Pay pages | Needed nothing; measured before answering. |
| **10b** Admin → Settings | Shipped — 7,548px to 885px. |
| **10c** two overflow bugs | Both gone. The bottom nav was fixed by construction by Decision 1. **The top-bar menu overflow NO LONGER EXISTS and was not fixed by this work**: measured 0px at 360 / 390 / 430, because `NavBar`'s side blocks are already `w-28 sm:w-48` — 112px each on a phone. The CLAUDE.md note claiming otherwise was stale and has been corrected. |
| **11** the Revenue caption | Already satisfied before the build started; `valueLabel` on `KpiFigure` has no caller anywhere, so no `Baseline ·` prefix renders. The prop stays as the mechanism. |
| **12a** Deals | Needed nothing. |
| **12b** Appointments | Shipped — 419px of chrome to 239. |
| **12c** the drill-down | Untouched, as required. |
| **13** the Pipeline tab | Shipped. |

## The one build item that was WRONG

The table of build items asked for `teamLabel`'s fallback to become
`'Unassigned'`. **Half of it was already true and the other half should not
be.** `teamLabel(null)` has returned `'Unassigned'` for some time; the
remaining bare `'Team'` is a head who exists with a blank name, and an
existing test refused the change with a better argument than this document
had — *a nameless head is a data problem, not an absent team, and calling it
Unassigned would move its deals out of a team that exists*. That holds because
"Unassigned" already names the breakdown bucket that makes team rows sum to
the company total. The change was reverted and the reasoning recorded in
CLAUDE.md. The document's other two sightings were stale as well:
`RepActivityTable` guards both call sites.

## Still open

| | Why |
|---|---|
| **The push layer** | Deferred by Keaton, in scope. Still the single biggest lever on the adoption problem: the site writes to `notifications` from exactly one place (`postNote`), so every fact the engine computes daily — Friday's pay, a rank pass, locker distance, a club crossed, a call-out waiting — never leaves the building. |
| **Dashboard scoping** | Whether the Dashboard itself opens scoped to the viewer. Costs nothing to defer; it is built on the shared engine either way. |
| **The shared row component** | Half shipped, half deliberately not. `Figure` in `components/ui` replaces the duplicated `Fig`/`SumChip` (sizes measured unchanged). `RowCells` and `Row` were NOT merged — one emits two `<td>`s, the other is a clickable card; the figure definitions they could have disagreed about are already shared via `closeRatio`/`closeRatioSide`. |
