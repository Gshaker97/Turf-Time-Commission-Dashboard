# Turf Time Commission Dashboard — Project Memory

Context for working on this repo. Read this before changing commission math,
data access, or the database schema.

## What this is

Internal sales + commission tracker for Turf Time (artificial turf company).
Tracks deals through their lifecycle and computes per-rep commission across
multiple roles. VP/admin enter deals; reps see their own; managers/directors
see their teams.

## Stack

- Frontend: Vite + React + Tailwind, React Router, Recharts — served in
  production by `server.js` (Express, `npm start`), which also hosts the
  site's own `/api/user-admin` endpoint (service key via the
  `SUPABASE_SERVICE_KEY` Railway variable).
- Backend: self-hosted Supabase (Postgres + GoTrue + PostgREST) on Railway.
- **The site is fully standalone** (per Keaton): the Apps Scripts only FEED
  data in or watch from outside — never host site functionality. If they
  vanished, everything still works minus the sheet import.
  `scripts/ScheduleSync.gs` (entry `schSync`, 1-min trigger) imports deals
  from the ArcSite Jobs/Schedule spreadsheet. `scripts/Watchdog.gs` is an
  hourly outside sentry. `scripts/Sync.gs` and `scripts/UserAdmin.gs` are
  legacy — see the sync and user-management sections below. (The Drive backup
  script was retired — DB backups are Railway volume snapshots, per SETUP.md.)
- **Deals spreadsheet backup:** `GET /api/export/deals?since=` on `server.js`
  (auth = the service key as bearer) serves deal rows computed by the SAME
  commission engine as payroll, grouped by closing month (July 2026+, newest
  first). `scripts/DealsExport.gs` (daily trigger, entry `dealsExportRun`)
  writes them into ONE live spreadsheet ("Turf Time Deals — Live Backup" in
  the "Turf Time Deal Exports" Drive folder, remembered by ID): a tab per
  month, red tint = Canceled / green = Paid, and a MONTH SUMMARY per tab
  (company + per-rep baseline/total/commissions/overrides, canceled
  excluded). Old states = Sheets version history. Never recompute commission
  in the export script — always feed from the endpoint.

## Roles (hierarchy, low → high)

`rep → manager → director → vp → admin`

## Database tables

`profiles`, `deals`, `payments`, `monthly_goals`, `weekly_stats`,
`app_settings`. Schema lives in `supabase/migrations/`. See @SETUP.md for full
setup + deploy steps.

## CRITICAL conventions — do not violate these

1. **"Revenue" means `baseline_revenue`, everywhere.** Never use `job_price`
   for revenue aggregates, KPIs, or rollups. `job_price` is the raw sale price
   and is only shown as a per-deal headline figure. Mixing the two was a real
   bug that made the same rep show different totals on different pages.

2. **All commission math goes through `src/utils/commission.js`.** Never
   recompute commission inline (e.g. `job_price - baseline`) in a page or
   component. That bypasses overrides and the stored `*_amount` values synced
   from the sheet. The engine is the single source of truth:
   - **MONEY IS PAID IN WHOLE CENTS, SO THE ENGINE RETURNS WHOLE CENTS —
     `cents(v)` in commission.js is the ONE rounding rule.** It used to round
     NOWHERE: every amount stayed a raw float and `fmt` rounded only at display.
     A 50/50 split of a pool with odd cents is a HALF cent each, so both halves
     displayed rounded UP while the whole displayed one cent less —
     `$3,500.01 + $3,500.01` against a `$7,000.01` pool. Keaton reported it as
     "many commissions pulling with 1 cent off... it only began recently", and
     **recently is the clue: a WHOLE-DOLLAR price cannot produce a fractional
     cent.** The drift starts the moment prices carry cents, or an odd baseline
     meets the 3.75% office rate. Every demo deal is whole dollars, which is
     exactly why `redesign-baseline.json` did not move and why 533 tests passed
     straight through the bug — **the suite could not have caught it.**
     - **THE SECOND SHARE IS THE REMAINDER, never its own multiplication.**
       `rawCloser = cents(poolCents − rawSetter)`, which is what makes the two
       add back to the pool to the cent; multiplying both sides and rounding
       each is precisely how a cent appears from nowhere. Same shape for the
       deduction split and the bonus split, matching the convention
       `deductions.js` already used. **The odd cent therefore lands on the
       FIRST share** — so the setter gains the spare cent of a POOL and
       absorbs the spare cent of a DEDUCTION. One mechanism, opposite
       beneficiaries; that is consistent, not a bug.
     - **Each OVERRIDE rounds independently** — they are separate payments to
       separate people, not a split of one pot — and `overrides` is the sum of
       the rounded figures. Sums are wrapped in `cents()` too, because adding
       cent-exact doubles leaves dust (`0.01 + 0.02` is `0.030000000000000002`).
       Subtraction does not: 9M cent-pair subtractions produced none, so the
       wrap on `computed.setter`/`closer` is uniform-by-policy rather than a
       fault I found there.
     - **It rounds half AWAY FROM ZERO**, because a rep pool goes negative when
       a job sells below baseline and half a cent owed must round to a cent
       owed — `Math.round(-0.5)` is `-0`, which would quietly forgive it. The
       `1e-6` nudge absorbs binary error: `3500.005` is stored as
       `3500.00499…`, so rounding the bare product gives `$3,500.00` for a
       figure a person writes as `$3,500.01`.
     - **`DealModal`'s live preview rounds the same way.** It computes
       `dealerFee` / `totalDeduction` / `overrideGross` inline (a standing
       violation of this convention, pre-existing), so rounding only the engine
       would have left the editor reading a cent apart from the saved deal —
       re-introducing the same drift one screen over. Its step-8 fixture was
       regenerated ONLY after proving the delta is those five preview lines,
       that all 6 named writers survive, and that `handleSubmit` and `saveDeal`
       are byte-identical; the regeneration script refuses otherwise.
     - **Already-paid deals now display a cent differently from what was
       actually paid out** on the odd deal. Nothing is rewritten — this is
       computed, not stored, and no write touches a locked run — but a July
       pay statement reprinted today can read a cent off the cheque that went
       out. Accepted: the alternative is leaving every future payout a cent
       wrong.
     - 9 assertions (`test/commission-cents.test.mjs`) including a 400-deal
       deterministic sweep of the invariant rather than a handful of prices,
       and a **whole-dollar control** proving ordinary money did not move.
       Mutation-checked six ways. **One guard passed a mutation and was
       sharpened**: unrounding the manager override changed nothing observable,
       because the bonus pull re-rounds manager/director/vp a few lines later —
       the test now asserts on `computed.*`, which is part of the return and
       what `dealAudit` reads.
   - `repPool = job_price − baseline_revenue`, split between setter and closer.
   - Overrides = `baseline × pct` for manager/director/vp, but ONLY when that
     person is assigned — a stranded override %/amount with no manager/director/vp
     id counts as 0 (it pays nobody, so it must never inflate a total). The
     DealModal clears the % when its person is set to None and saves it null.
   - **Override exclusions** (migration 030): `deals.override_exclusions` =
     jsonb `[{ item, amount }]` — subcontracted items (defaults Electrical/Gas/
     Pergolas; list is admin-editable via `app_settings.override_exclusion_items`)
     whose price earns NO override. Baseline/job price stay untouched; overrides
     compute off `overrideBase = baseline − exclusions`. Displays show the
     EFFECTIVE rate (`amount ÷ baseline`, e.g. 2.7% not 3%) — Commissions
     `myParts`, Payroll payee lines + exports; the DealModal keeps the entered
     contract rate in the % inputs and shows the effective rates in the
     Override Exclusions section note. `dealAmounts` returns `exclusionsTotal`
     + `overrideBase`.
   - When a stored `*_amount` field is present, it WINS over the computed value.
   - **Rep bonus** (migrations 025→026→044): several roles can chip in toward
     a bonus for the rep (`bonus_recipient` = setter|closer|**split**; with
     `split`, `bonus_split_pct` = the SETTER's share as a fraction, null =
     50/50 — mirrors `deduction_paid_by='split'`+`deduction_split_pct` exactly,
     same slider in the modal). `closer`/`split` need a DISTINCT closer; a solo
     deal pays the whole bonus to the setter. `dealAmounts` returns
     `bonusSetter`/`bonusCloser` alongside `bonus`). Each contribution is
     a resolved $ stored per source — `bonus_manager`/`bonus_director`/`bonus_vp`
     (pulled from THAT role's override, capped at what they have) + `bonus_company`
     (extra, from nobody). The editor lets you type a % of baseline or a $ and
     stores the $. Baked into the per-role amounts in `dealAmounts`, so every
     roll-up reflects it automatically. (025's single-source columns are unused.)
   - `getUserCommission` sums every role a user holds on a deal and must not
     double-count when the same person is both setter and closer.
   - `getSetterCommission(deal)` returns ONLY the setter's own share (never the
     closer's portion or overrides). The Dashboard rep leaderboard uses this so
     the setter is credited full revenue but only their split commission.
   - **Sale ownership (`saleOwnerId` in `utils/team.js`): deal counts + revenue
     credit the SETTER, falling back to the CLOSER when no setter is recorded**
     — used by the Dashboard leaderboard/teams and the Team page so no deal
     can vanish from breakdowns while still counting in company totals. Both
     team breakdowns append an "Unassigned" bucket (owner on no current team,
     or no people at all) so they always sum exactly to the company totals.
     Closed leads are NOT extra sales for the closer — their pay shows in
     commission columns only.
   - **Dashboard Rep Leaderboard count columns are MUTUALLY EXCLUSIVE and
     none contains another** (per Keaton: "if the same person set and closed
     it, that's a self-gen, not a set"). The three, in column order:
     **Set Deals** = they set it, another rep closed it; **Self-Gen** = they
     set AND closed it (a deal with a setter and no `closer_id` counts here —
     the setter closed it, same rule `dealAmounts` pays by); **Leads Closed**
     = another rep set it, they closed it. Every deal a rep touched lands in
     exactly ONE of the three. **Set Deals + Self-Gen = the deals they OWN**,
     which is what `Revenue` is the revenue of; `Leads Closed` is what
     `Total Revenue` adds on top. There is no combined "Closed" column — it
     was Self Gen + Leads Closed and double-counted a self-gen as a set.
     NOTE the unit differs from the appointment funnel on the same page,
     where Set/Ran are APPOINTMENTS; here every count is DEALS, which is why
     the column is "Set **Deals**" and never bare "Set".
   - **Dashboard Rep Leaderboard under a TEAM FILTER lists that team's
     MEMBERS, not everyone who touched the team's deals** (per Keaton). It
     credits each rep from every deal in the date range (`dateFiltered`),
     then keeps only reps whose date-effective team as of the range end is
     the filtered team (`teamOfSale(rep.id, asOf, …)`). A closer from another
     team keeps their close credit on THEIR team's leaderboard. Filtering the
     deals first put Stephen (Conner's team) under Jared's team because he
     closed a deal Jared set.

3. **All data access goes through `src/lib/db.js`.** Never import `supabase`
   directly into a page or component. The gateway is demo-aware: when
   `DEMO_MODE` is on (no live DB), it serves in-memory data from
   `src/lib/demoData.js` instead of hitting Supabase. Calling Supabase directly
   white-screens demo mode.

4. **Canceled OR HIDDEN deals never count in aggregates — `countsInTotals(deal)`
   in `src/utils/commission.js` is the ONE rule.** Use it in every roll-up
   (revenue, KPIs, leaderboards, team breakdown, competitions, records, goals,
   Performance, commissions, payroll, the backup export); `activeDeals` is just
   `deals.filter(countsInTotals)`. **`isCanceled` on its own is for DISPLAY
   only** — the dimmed row and the badge, which must keep the two states
   apart. Never write a new aggregate against `isCanceled`.
   - **Canceled** (`status`) = the job fell through. Still shipped to the backup
     spreadsheet (tinted red, excluded from its summary), struck through in the
     competition drill-down, and counts again the moment the status changes.
   - **Hidden** (`deals.hidden`, migration 052) = the job is REAL but is not
     ours to count. Born from a case no name-based rule can reach: Keaton and
     Tanner Arnett (inside sales) share an ArcSite login, so Tanner's jobs land
     on the Jobs tab stamped with KEATON's name — `sync_excluded_reps` can never
     match, and DELETING is worse than useless because the sheet row survives
     and the sync re-creates the deal within the minute. **Hiding works
     precisely BECAUSE the row survives**: the sync matches it by `project_id`
     and never re-creates it, so no `SCHED_BASELINE_IDS` entry and no Apps
     Script edit are needed. Same flag-not-delete logic as `leads.ignored`
     (049), for the same reason. Kept out of the backup export entirely
     (`server.js`), unlike Canceled. Columns: `hidden` / `hidden_at` /
     `hidden_by` / `hidden_note`.
   Both still LIST on the Deals page (dimmed, badged — red ✕ for canceled, grey
   EyeOff for hidden) so either can be undone; a hidden deal is also dropped
   from `dealNeedsReview`, since something that counts nowhere must not nag in
   the worklist. The **Hide** button is the EyeOff in the Deals row actions,
   admin-only (`onToggleHidden` is passed only when `isAdmin`). Hiding a
   finalized/paid deal on a LOCKED pay run is rejected by
   `guard_locked_payroll()` — that is intended, and the toast says to unlock the
   run first rather than reporting a generic write failure.
   There is a THIRD flag that is deliberately NOT part of this rule:
   `deals.comp_excluded` (migration 056) stops a deal winning COMPETITIONS and
   touches no dollar anywhere. It lives in `competition.js`, never in
   `countsInTotals` — see "Excluding a deal from competitions" below.

## Database migrations — read before touching the DB

- Fresh install: run `001_schema.sql`, `002_rls.sql`, `003_seed.sql`,
  `005_weekly_stats.sql`, `006_settings.sql`, then `007_backfill_pay_dates.sql`.
- **Already-deployed DB (the live one): run `004_patch.sql`, `005_weekly_stats.sql`,
  `006_settings.sql`, then `007_backfill_pay_dates.sql`.** All idempotent. `004` adds the
  `deduction_amount` / `deduction_note` columns and re-applies the hardened RLS
  policies; `005` adds the `weekly_stats` table (estimates per rep per week)
  (entered on the Performance page's weekly views); `006` adds the `app_settings` table
  (admin-editable statuses / payment methods / offices), the `payment_method`
  column on `deals`, and **drops the fixed `deals.status` CHECK** so statuses
  are admin-configurable; `007` is a one-time backfill of `deals.pay_date` from
  `install_date` (Friday following the install week; only fills rows where
  `pay_date` is null, so it never clobbers a hand-set value); `008` adds the
  `deals.checklist` jsonb column backing the inline new-deal checklist on the
  Deals page; `009` adds the `competitions` table (sales contests; standings
  computed on the frontend, VP/admin-managed); `010` adds
  `deals.financed_amount` + `deals.dealer_fee_pct` (financing dealer fee,
  treated as a deduction = financed × fee% in the commission engine); `011`
  adds `deals.deduction_paid_by` (`closer` default | `setter` | `split`) —
  who absorbs the deduction on a split deal; `012` adds
  `deals.deduction_split_pct` (setter's share when `deduction_paid_by='split'`,
  fraction, default 0.5); `013` adds `profiles.is_admin` and makes `my_role()`
  report `admin` for flag-holders — **site access (admin) is now separate from
  sales title (`role`)**, so someone can be e.g. VP (title/overrides) **and**
  Admin (access). The guard trigger protects `is_admin` from self-escalation;
  `014` adds `deals.notes` (free-text, the collapsible notes box on the Deals
  page); `015` adds competition goal/credit params (`goal_mode`+`goal_target`
  for target-based contests with a progress bar, `credit_mode`+`credit_split_pct`
  for how setter/closer are credited — see `src/utils/competition.js`.
  **`credit_mode: 'lead_bonus'`** (per Keaton: "setter gets full credit, and
  closer for the lead gets 1/2 credit") is the one mode where credit does
  NOT conserve: the setter keeps a FULL credit and the closer of someone
  else's lead earns `credit_split_pct` ON TOP, so a lead is worth 1.5 deals
  to the contest. That is the incentive — it pays one rep to hand a lead
  over AND another to go close it; `split` is the opposite trade, dividing
  one deal between them. It REUSES `credit_split_pct` as the closer's share
  (default 0.5), so there is no migration — but `handleSave` must persist
  that column for `lead_bonus` as well as `split` or the share silently
  nulls to the default. Two rules keep it honest: a SELF-GEN pays 1, not
  1.5 (no lead changed hands), and a deal with NO SETTER recorded pays the
  closer a FULL credit — the same closer-fallback `saleOwnerId` uses, so a
  blank field never costs a rep half a deal. At TEAM level (`teamCounts` /
  `sideCounts` / `teamAvgCredited`) it falls through to `both`, so a deal
  counts ONCE and a team cannot score 1.5 by employing both halves of one
  sale; the modal's hint says so when the type is team/squads/team_avg); `016`
  adds `profiles.ghost` (a ghost user's deals still count in every total, but
  their name is hidden from non-admins on leaderboards/competitions/team
  rows/rep filters — gated by `isAdmin`; the guard trigger also protects
  `ghost`); `017` adds `deals.commission_verified` (the gold leadership sign-off
  seal on the Deals page + the Payroll "To verify" worklist); `018` adds
  `weekly_stats.self_gen_estimates` + `lead_estimates` (Weekly Stats split into
  self-gen vs lead estimates/closes/close-rate; old `estimates` kept as the sum);
  `019` adds the `deal_history` table + a SECURITY DEFINER trigger on `deals`
  logging every INSERT/UPDATE diff (any path — app, sync, SQL) with the editor's
  profile id (null = service role); append-only, no client write policies; shown
  in the edit modal's collapsible "Edit history" panel; `020` adds
  `client_errors` (frontend crash reports — ErrorBoundary + global handlers via
  `logClientError`, read by the Watchdog); `021` adds `deal_notes` (append-only
  per-deal comment threads, replaces the single `deals.notes` text which now
  displays as a legacy "Original note") and `notifications` (the NavBar bell —
  posting a note notifies the deal's CLOSER + admins only, minus the author
  (setters/managers read threads but aren't pinged); users read/mark-read only their own rows;
  clicking a bell item deep-links to `/deals?note=<dealId>` which opens the
  thread); `022` adds note editing + admin delete: authors edit their own
  notes (RLS), a BEFORE UPDATE trigger snapshots the prior text into
  `deal_notes.edits` + stamps `edited_at` (tamper-proof, and author/deal/
  created_at are frozen), and only admins (`my_role()='admin'`) may delete;
  `024` adds the `rep_goals` table (per-rep + per-team monthly goals, shared
  across devices — replaces the old per-browser localStorage goals; `scope='rep'`
  → subject is the rep, `scope='team'` → subject is the manager; company-wide
  goal stays in `monthly_goals`). RLS: anyone reads; writes allowed for admins,
  the subject themselves, or the subject's direct manager; `025` adds the rep
  bonus columns (single-source: `bonus_amount`/`bonus_pct`/`bonus_source`,
  `bonus_recipient` = `setter`|`closer`); `026` SUPERSEDES the single-source
  bonus with multi-source `bonus_company`/`bonus_manager`/`bonus_director`/
  `bonus_vp` (resolved $ each — several roles can chip in at once) — applied in
  `commission.js` (the 025 single-source columns linger unused); `027` adds
  `payroll_adjustments` (per-rep, per-`pay_date` +/- $ with a note — manual
  payroll corrections like a deduction discovered after a deal already paid out;
  RLS: anyone reads, admins write). Folded into the Payroll run totals +
  pay statements in `src/pages/Payroll.jsx` (a payee can appear on an
  adjustment alone); `028` adds `payroll_locks` (freeze a completed pay run:
  admins Lock/Unlock a `pay_date` on the Payroll page; a `guard_locked_payroll()`
  trigger on `deals` + `payroll_adjustments` rejects ANY insert/update/delete
  touching a locked pay date — app, sync, and raw SQL alike — with a snapshot of
  payee totals stored at lock time). The sync's AUTO-LOCK pass also freezes any
  past-due run whose payable deals are ALL Paid (`snapshot.auto = true`); a
  manual Unlock is honored for 24h (`app_settings.payroll_unlocks` grace map)
  before auto-lock re-arms; `029` adds `team_changes` (a date-stamped log of
  reports-to moves — a SECURITY DEFINER trigger on `profiles` records old/new
  lead + who changed it whenever `manager_id` changes; read-only for clients;
  shown as the collapsible "Team change log" on Admin → Users, and the latest
  change stamps "since <date>" on roster rows. **Team attribution is
  DATE-EFFECTIVE**: a sale belongs to the team its owner was on AS OF THE
  SALE DATE — `buildChangesByProfile`/`managerAsOf`/`teamOfSale` in
  `utils/team.js` replay this log, used by the Dashboard team
  breakdown/filter/goal and the Team page comparison, so moving a rep never
  rewrites history; deals from a dissolved team follow its old lead's current
  grouping, a dissolved+unabsorbed lead renders as a HISTORICAL team row, and
  a first log entry of "Unassigned → X" is treated as roster setup — pre-log
  deals follow the first known lead, per Keaton. **The day a move counts from
  is `changeDay(c)` = `effective_date` (058) falling back to
  `localDay(changed_at)`, NOT `changed_at` itself** — see "Moving people
  between teams" below); `030` adds
  `deals.override_exclusions` (jsonb `[{ item, amount }]` — subcontracted items
  that earn no override; see the engine rules above); `031` adds
  `deals.change_alert` (jsonb `{ prev_baseline, prev_job_price, baseline,
  job_price, at }` — the sync's replacement for automatic change orders; see
  the sync section); `032` lets trusted SERVICE contexts (`auth.uid() IS NULL`
  — GoTrue's auto-link trigger, the service key, Studio SQL) through
  `guard_profile_columns()` so login creation can actually stamp
  `profiles.auth_id` (the old guard silently reverted it, leaving
  half-created logins), and bulk-links any orphaned auth users by email
  (`036` completes the fix: GoTrue runs with `search_path=auth`, so the
  auto-link trigger and the profile-trigger helpers are pinned to
  `search_path=public` — without it every GoTrue user INSERT died with 500
  "Database error creating new user");
  `033` deletes sync-created clone deals (same project_id + name, keeping the
  earliest; verified copies never deleted) and adds a partial UNIQUE index on
  `deals.project_id` — the DB backstop against duplicate imports (the sync
  itself now also takes a script lock and pages its deal fetch past
  PostgREST's max-rows cap); `034` scopes the pay-run lock to the PAYOUT: the
  `guard_locked_payroll()` trigger freezes only finalized/paid deals (and all
  adjustments) on a locked date, lets a non-finalized deal parked on a locked
  date be edited (e.g. a pulled Sales Issue deal whose install date changed),
  and still rejects any change that would FINALIZE a deal onto a locked run.
  Payroll's `openEdit` mirrors this (blocks only `isFinalized` deals); `035`
  lets a LOCKED run's deals still go `Pay Finalized` → `Paid` (only when
  nothing else changes) so the sync's PAID pass and the Mark-paid button keep
  working after an early lock — the payout itself stays frozen; `038` adds
  competition `sides` + `rounds` jsonb — type `squads` ("Grouped Teams"):
  named sides mixing whole teams + individual reps (`[{ id, name, team_ids,
  rep_ids }]`, membership DATE-EFFECTIVE via `teamOfSale`; scoring fns take
  `opts.teamCtx`), and `rounds` on ANY comp type (`[{ id, name, start, end,
  prize, winner_id }]` — each round a fresh race with its own prize;
  `winner_id` null = auto-crowned top scorer, set = admin override via the
  select on the card; Overall/round chips pick the displayed race, defaulting
  to the active round; the modal has an "Auto-split into weeks" button).
  Finished comps auto-minimize into the collapsed "Past competitions" section
  (compact strips: name/dates/winner, expandable to the full card); `039`
  lets a LOCKED run's deals still move their change-alert lifecycle — an
  UPDATE whose only changed columns are `change_alert`/`synced_baseline`/
  `synced_job_price` passes the guard (admin dismiss + sync stamping both
  work on locked runs; the dismiss button also asks for confirmation); `040`
  adds `personal_goals` (weekly + monthly commitments per rep — period
  'week'|'month' + `period_start` Sunday/1st, `est_target` (SELF-GEN
  estimates) / `deals_target` / `revenue_target`; RLS mirrors 024: anyone
  reads, writes by admins, the rep, or their direct manager); `044` adds
  `deals.bonus_split_pct` (setter's share of a `bonus_recipient='split'` rep
  bonus, fraction; see the engine rules above); `045` adds the BONUS-POD
  tables `sales_teams` / `team_members` / `bonus_tiers` + the
  `team_month_summary()` RPC (see "Bonus pods" below — a model SEPARATE from
  the org chart); `046` adds `profiles.team_name` (a team's official name;
  see "What teams exist"); `049` adds `leads.ignored` (take a duplicate
  appointment out of every count without deleting it — see the Leads
  section); `050` makes `payroll_adjustments.pay_date` NULLABLE and adds
  `deal_id` / `parent_id` / `written_off_*` — the DEDUCTION LEDGER (see
  "Deductions owed" below); `051` adds `leads.set_at` — WHEN THE APPOINTMENT
  WAS BOOKED, so the Set stat dates by the day the rep set it (see
  "Appointments: two dates" under the Performance page); backfilled from the
  stored `raw` payload (`createdAt`), falling back to the row's `created_at`;
  `052` adds `deals.hidden` (+ `hidden_at`/`hidden_by`/`hidden_note`) — a REAL
  job that counts toward NOTHING while its row survives so the sheet sync
  cannot re-create it; see convention #4 above for why it exists and why
  deleting does not work;
  `053` adds `monthly_goals.office` (TEXT NOT NULL DEFAULT `''`) — a revenue
  goal per OFFICE, with `''` meaning the company-wide row, and swaps the
  UNIQUE to (year, month, office). NOT nullable on purpose: Postgres treats
  NULLs as distinct in a UNIQUE index so the company could grow two conflicting
  goals, and PostgREST cannot upsert against the partial index that would fix
  that. Office could not borrow `rep_goals` because its `subject_id` is a UUID
  keyed to profiles and an office is a string;
  `056` adds `deals.comp_excluded` (+ `comp_excluded_at`/`_by`/`_note`) —
  earns NO credit in any competition while counting normally everywhere money
  is counted; see "Excluding a deal from competitions" below;
  `057` adds `payroll_lock_overrides` + the `override_locked_deal()` RPC — the
  ONE path that gets past `guard_locked_payroll()`, admin-only and logged; see
  "Overriding a locked pay run" below;
  `058` adds `team_changes.effective_date` (+ `note`/`edited_at`/`edited_by`/
  `prior_effective`), the `pending_team_moves` table, and the five RPCs behind
  the Move-people flow — `move_team_members` / `apply_due_team_moves` /
  `cancel_pending_team_move` / `set_team_change_date` / `delete_team_change`;
  `059` adds `pending_team_moves.demote_to_rep` and a `p_demote` argument to
  `move_team_members` (which REPLACES the 4-arg signature — a defaulted
  param would have created an overload PostgREST cannot choose between), so
  moving a TEAM LEAD dissolves their team in the same action;
  see "Moving people between teams" below;
  `063` adds `competitions.tiers` (jsonb
  `[{ id, at, prize }]`) + the `locker` goal mode — a ladder of prizes, see
  "Prize locker" below;
  `067` gives each locker prize its OWN `metric` and `image` and makes the
  ARRAY ORDER the display order (no DDL — jsonb keys; it backfills `metric`
  from `competitions.metric` and bakes 063's ascending sort in first, so no
  existing ladder moves) — see "A metric, a photo and an order PER PRIZE";
  `066` narrows `profiles.sales_role` to `setter` | `closer` | NULL, moving
  everyone on the retired `both` to `closer` — see the sales_role notes under
  the Dashboard section for why that value was not merely cosmetic;
  `064` adds `competitions.prize` (TEXT, nullable) — the contest's headline
  stake, in a few words, shown as the gold band under its name. Before it, a
  plain race's prize existed only inside the `rules` paragraph, which nothing
  could read out; see "Competitions page revamp" below;
  `062` adds `profiles.roster_status`
  (`counted` | `flex` | `away`) + `away_until` — a rep can be ON the team
  without being IN its headcount; see "Roster status" below;
  `060` drops NOT NULL from `deals.setter_id` — **a sold job must import even
  when the sheet's Sales Rep matches nobody on the roster.** ScheduleSync had
  imported an unresolved rep since Oct 2026 and every layer of the app was
  ready for it (`saleOwnerId` falls back to the closer then null, team
  breakdowns carry an Unassigned bucket, Payroll renders an unpayable share
  as amber "Unassigned", and `needsReview.js` holds the deal in Needs review
  on `if (!deal.setter_id)`), but 001's NOT NULL rejected the INSERT on every
  run — once a minute, visible only as `out.errors++` in the Apps Script log.
  Richard Burkey lost a day, Edward Grabowski over two months, silently. A
  placeholder "Unassigned" PROFILE was rejected as the fix: it would put a
  fake person on leaderboards, payroll and the commission engine and force
  every consumer to special-case its id, which is what NULL already means.
  `closer_id` has been nullable since 001; this only brings setter into line;
  `047` adds `competitions.excluded_ids` (jsonb
  array of profile ids) for the **Team Average (per rep)** competition type
  `team_avg` — entrants are TEAM HEADS (any `headIdSet` head, picked in the
  modal as "Teams competing"), score = the team's metric (deals or baseline
  revenue, per `credit_mode`, each deal counted ONCE per team like `team`/
  `squads`) ÷ its REP COUNT. The divisor = active date-effective members as
  of `min(end_date, today)` ∪ everyone who earned credit in the window (a
  rep who moved mid-contest counts on BOTH teams, for the deals they made on
  each) − `excluded_ids`. Excluding a person removes them from BOTH sides —
  their deals and their headcount — which is how a part-timer is pulled
  from a contest without warping the average (per Keaton); a deal they
  shared with a counting teammate still counts via that teammate. The head
  counts as a rep by default; exclude them via the same chips if they don't
  sell. Membership is DATE-EFFECTIVE via `teamOfSale` when `opts.teamCtx`
  is passed (Competitions page AND My Card's "Contests you're in" — My Card
  fetches `team_changes` too so the two never disagree on rank); without a
  teamCtx the fallback is the CURRENT grouping via `teamKeyFor` — never raw
  `manager_id`, which put a manager who reports to a director on both
  teams. **`teamAvgRoster(headId, deals, users, comp, teamCtx)` is the ONE
  roster rule** (exported): the engine divides by it minus exclusions, and
  the modal's "Who counts toward the average" chips render FROM it (it gets
  `deals` + `teamCtx` props), so "N of M count" always equals the card's
  "÷ N reps"; deactivated earners are listed with a tag. Known caveat:
  deactivation isn't date-logged, so a deactivated member who sold nothing
  in the window drops out of a finished contest's divisor too. Stale
  exclusions (team unpicked, rep moved) show as an "Also left out" row and
  are pruned to picked rosters on save; switching type prunes
  `participant_ids` to the new pick list. A rep in `excluded_ids` gets no
  "you"/Home-card highlight for that contest (`isMine`/`myComps` match
  team rows by `teamKeyFor`). Competitions `handleSave` surfaces a failed
  write as a toast instead of closing the modal. Entries carry `total`
  + `count` so the page renders "12 deals ÷ 4 reps" under the average, and
  `fmtScore(v, metric, perRep)` appends " / rep" (`perRepComp(comp)`).
  `excluded_ids` is saved only for this type, `[]` otherwise; `048` adds
  `field_activity` (door knocks per rep per Arizona day) + `field_knocks`
  (raw per-door events, rolled up by trigger) for the rebuilt Performance
  page — see "Field activity feed" below.
  Do not re-run `001`/`002` against a populated database.

## Leads / appointments (CRM feed, migration 041)

Replaces hand-collected estimates. `leads` = one row per APPOINTMENT fed in
from the field CRM (RepCard). Route `/leads`, all roles (reps see only
appointments they set or run; admins edit).
- **Ingest:** `POST /api/leads/ingest` on `server.js`. Auth = `LEADS_INGEST_SECRET`
  (a Railway var on the SITE service — a scoped token so the database master
  key never goes into a vendor's config); the service key also works for curl
  tests, and `X-API-Key` / `?secret=` are accepted for senders that can't set
  headers. Body = one object or `{ leads: [...] }`; upserts on
  `(source, external_id)` so a webhook firing twice is harmless (partial
  UNIQUE index, same backstop as `deals.project_id`).
- **A WEBHOOK EVENT IS A PARTIAL UPDATE, NOT A FULL RECORD — only write what
  you were actually given.** RepCard's event types carry different blocks, so
  writing every column unconditionally made any absent block land as NULL and
  silently erase good data. Three real bugs came from this one mistake
  (statusless events wiping a recorded Sold; whole events blanking
  setter/closer; an unresolvable name nulling a correct id). The standing
  rules in `ingestLeads`: a column is sent only when the payload supplied it;
  the status/disposition is written only when non-empty; and **the feed can
  SET a person but never UNSET one** (an id is written only on a positive
  roster match — an unmatched name still lands as `setter_name`/`closer_name`
  text, and clearing a person stays a deliberate admin action). Rows are
  batched by key signature because PostgREST requires identical keys across a
  bulk upsert.
- **People resolve by EMAIL, falling back to NAME.** A CRM stores the rep's
  own login, which is usually a PERSONAL address
  (`firstname.lastname@gmail.com`) — not the company email on our roster — so
  email alone matched nobody and every feed event arrived ownerless. Names
  ("Garrison Shaker") do match. A name shared by two profiles resolves to
  NEITHER: no owner beats the wrong owner. `csvToLeads` takes the same
  `profilesByName` fallback — keep the two paths in step. Unmatched people
  come back as `unmatched_people` in the response AND the row still lands
  with the name as text — never drop the appointment.
- **Field mapping is ADMIN-CONFIGURABLE, not hard-coded per CRM.** Admin →
  Settings → "Lead Feed" holds `app_settings.lead_field_map` (our field ←
  their field name, dot paths supported for nested payloads) and
  `lead_status_map` (their disposition wording → our lifecycle). The server
  applies both in `ingestLeads`; unmapped fields fall back to a same-named
  key. Every ingest also stores `lead_last_payload` (flattened field list +
  the sample), so the Settings mapper lists the REAL incoming field names as
  dropdown options instead of making anyone guess. Adding a new CRM = mapping
  clicks, not a code change.
- **Status** is a normalized lifecycle: `scheduled | completed | sold |
  no_show | canceled`. `completed`/`sold` = the appointment RAN = an estimate.
  The CRM's raw outcome is kept in `disposition`; `normalizeStatus` in
  server.js resolves it in four steps: the admin's `lead_status_map` wins
  first, then an already-normalized status, then `DISPOSITION_MAP` on the
  wording, then `CATEGORY_MAP`. **RepCard sends the outcome as
  `"<Disposition> (<Category>)"`** — `No Showed (Not Held)`, `Signed Up
  (Held)`, `Confirmed (Confirmation)` — so the trailing parenthetical is
  parsed off and the CATEGORY backs up the wording: `Held` → `completed`
  (it ran), `Not Held` → `canceled`, `Confirmation` → `scheduled`. That way a
  team inventing a new disposition still lands in the right lifecycle instead
  of falling through to `scheduled`. `Not Held` defaults to `canceled` rather
  than `no_show` deliberately — two of its three options are cancel-ish, and
  pinning an unrecognized outcome on the customer as a no-show is the worse
  guess. Anything with no category and no known wording lands `scheduled` for
  manual fixing (per Keaton: some reps use dispositions, some don't).
  **A RESCHEDULE IS NOT A CANCELLATION** — `rescheduled` → `scheduled`.
  Keaton confirmed with RepCard that a rescheduled appointment **keeps its
  `external_id`**, so the feed updates the SAME row and moves
  `appointment_at` to the new time; the appointment is still going to happen.
  It used to map to `canceled`, which was right only under the earlier
  assumption that a reschedule spawned a second record — as it stood it left a
  live appointment marked dead, so it stopped counting as Ran even after it
  ran. Because DISPOSITION_MAP is checked before CATEGORY_MAP, the
  "(Not Held)" riding along with it can't drag it back to canceled. Note the
  contrast with a REASSIGNMENT to a different closer, which DOES create a
  second record with a new id — that is the duplicate case migration 049
  handles. Same feed, two different behaviours.
- **A human's correction beats the feed.** Closers get reassigned and
  dispositions are inconsistent, so admins fix status/setter/closer on the
  page — which sets `leads.pinned`. The `leads_keep_manual_fields()` trigger
  then preserves those five fields against SERVICE-KEY writes (`auth.uid()
  IS NULL` = the feed) while still letting it refresh timing/details; a
  signed-in admin can always edit; the row shows a quiet amber line under the
  customer name instead of a chip, and clicking the NAME opens the edit
  history (migration 043 `lead_history` + trigger, mirroring `deal_history`)
  where "Hand back to feed" unpins. This is the deliberate fix for the ScheduleSync "my setter keeps
  reverting" class of bug.
- **Estimates now COME FROM LEADS** (`src/utils/estimates.js`, the one shared
  rule — never count estimates inline). `app_settings.estimates_from_leads_date`
  (Admin → Settings, exposed as `estimatesFrom`) is the cutover: appointments
  on/after it supply estimate counts; weeks BEFORE it keep their hand-entered
  `weekly_stats` numbers, so June/July history survives. Blank = manual
  everywhere. Credit goes to whoever RAN the appointment — set it AND ran it
  = self-gen estimate, someone else set it = lead estimate. Consumers:
  `repProduction`/`estimateStreak`/`suggestFromRevenue` (Goals + Home, via
  `opts.leads`/`opts.estimatesFrom`) and My Card's goal block. The rebuilt
  Performance page shows appointment counts (Set / Ran / Sold) straight from
  the feed regardless of the cutover — it is the feed's page. There is NO
  UI left for hand-entering `weekly_stats` (it went with the old Performance
  page); the table stays for pre-cutover history.

## Bonus pods (`sales_teams`, migration 045 — route `/myteam`, nav "Bonus")

A monthly team-revenue BONUS program, deliberately SEPARATE from the org
chart (`utils/team.js` / `team_changes`): a "pod" has a `team_lead_user_id`
who earns a bonus off the pod's monthly baseline revenue, and its lead can be
a REP who heads nothing on the People chart (the seed is "Ricky's Team":
Ricky lead + Bryan + Joseph). `sales_teams` (name, lead, active),
`team_members` (date-effective `joined_at`/`left_at`), `bonus_tiers` (revenue
→ bonus schedule; `team_id NULL` = default; seeded $200k→$2k … $700k→$12k).
Revenue follows rule #1 (baseline, sale_date, canceled excluded, each deal
once — setter if a member, else closer). **Access is enforced SERVER-SIDE**:
RLS shows a pod only to its lead, admins, or the lead's manager/director/VP,
and the SECURITY DEFINER `team_month_summary(team_id, year, month)` RPC
re-checks the caller and raises 42501 before returning numbers.
`src/pages/MyTeam.jsx` renders it (`fetchMyTeams`/`fetchTeamMonthSummary` in
db.js); the Joseph Burgos row is a seeded PLACEHOLDER profile pending a real
email + login. `sales_teams.name` is the POD's name, not an org-chart team's
— see `teamLabel` for those.

## A build item that was WRONG, and the test that said so (Jan 2027)

The rebuild spec listed one outstanding fix: *"`teamLabel(null)` returns the
literal `'Team'` … fix the fallback to `'Unassigned'` — the word the rest of the
site already uses."* **Half of it was already done and the other half should not
be.**

- `teamLabel(null)` **already returns `'Unassigned'`**, and has since before this
  pass. The spec's observation was stale.
- The remaining bare `'Team'` is a DIFFERENT case: a head who exists but whose
  name is blank. Changing that was attempted and **an existing test refused it,
  with a better argument than the spec's**: *"A nameless head is a data problem,
  not an absent team — calling it Unassigned would move its deals out of a team
  that exists."*
- That argument is right, and it is right because **"Unassigned" already means
  something precise here**: the team-breakdown bucket for an owner on no current
  team, which exists so the rows sum exactly to the company totals. Labelling a
  REAL team "Unassigned" would make two different facts read identically on the
  same table.
- The spec's other two sightings were also stale: `RepActivityTable` guards BOTH
  call sites (`{myTeam && …}` and `myTeam ? … : null`), so neither can pass null.

**The change was reverted.** Read the test's reasoning before overriding it — a
guard that states WHY is evidence, not an obstacle, and a build item written
from a symptom can be wrong about the cause.

## Appointments: the chrome above the data (Decision 12b, Jan 2027)

The page never got the treatment Deals had. Measured: **419px of chrome before
the first appointment** on the default view. Now **239px** — and 377 in the
List view, which keeps its five-card KPI strip on purpose. Five changes:

1. **THE PARAGRAPH GOES, BECAUSE THE TABLE ALREADY SAYS IT.** The two-line
   explanation under the title — "an appointment that RAN counts as an
   estimate… deal counts and revenue always come from the Deals page" — is
   exactly what the by-rep column sub-labels say where you read them:
   *"they booked it"*, *"of those"*, *"another rep's"*. Prose explaining what
   the headers state in place.
2. **Three selects fold into one Filters button**, same as Deals — and **the
   date presets STAY VISIBLE.** They were put on screen deliberately
   (quick-click, no hidden sliders toggle) and hiding them is a change this
   project has already reverted once. **The button carries a COUNT**, because
   folding a control away is only safe if its STATE is not folded away with it.
3. **Import CSV moves into the `⋯`.** A rare admin backfill that was sitting at
   full button weight above the data.
4. **The feed warning becomes one line** with a link to where it is fixed.
   **Kept deliberately**: a standing alert was wrong on the Dashboard because
   that page is a scoreboard (removed there twice) — this is the page where a
   broken feed gets fixed, so it belongs here. It just did not need a
   full-width bordered block for one sentence; measured 46px → 20px.
5. **List | By rep moves up beside the title**, because it is what the page
   *is*, not a filter on it.

- **Both popovers close on an outside click AND on Escape**, from one effect
  that cleans up its own listeners. A popover that only closes by re-clicking
  its own button is the thing people report as "stuck".
- **THE SAVING IS MOSTLY AT NARROW WIDTHS, and that is worth knowing before
  reading the numbers.** At 1400 the four selects already sat on one wrap row
  with the presets, so folding them saves little vertical space there — the
  42px the List view gains is the paragraph and the feed block. At 768 and
  below they were wrapping onto extra rows, which is where the fold pays.
- **12c — the drill-down is UNTOUCHED**, and its three details must never be
  lost in a restyle: the counterparty is what the eye lands on (the viewed
  rep's own name is muted on their side), another team renders as an amber
  chip, and **the outcome is RepCard's own wording**, not our normalised
  status — nothing links an appointment to a deal, so the rep's own
  disposition is the honest version and a reconciliation would be fiction.
- **12a — Deals needed nothing, and none was made.** The vertical-budget work
  already landed there; the remaining 444px is the price of a filter bar, a
  five-card KPI row and a tab row, and no block in it is wrong.
- 8 rule guards (`test/appointments-chrome.test.mjs`), mutation-checked six
  ways: dropping the Filters count, Import CSV leaving the menu, the feed line
  losing its link, Escape no longer closing, the paragraph coming back, and
  **the presets hidden behind Filters** each fail named tests. **Two guards had
  to be SHARPENED**: the paragraph check matched this file's own COMMENTS
  quoting the removed text (the club-prize trap again — comments are now
  stripped, and the guard asserts the words DO survive as a comment so it
  cannot pass vacuously), and the preset guard's window looked only AFTER
  `APPT_RANGES.map`, so it passed a mutation that wrapped the whole group in
  `{filtOpen && …}` before it.
- 28 browser assertions at 390 / 768 / 1280 / 1400 / 1920, nothing clipped.
- **FOUR PROBE FAULTS, every one of them reading as a code fault.** The demo
  appointments sit OUTSIDE the default date range, so the first run measured
  the EMPTY STATE and reported its height as the chrome — **pick All time and
  assert the rows are really there**. A bare "two capitalised words" match for
  a rep name caught the date presets ("This Week", "Next Week"). The by-rep
  rows are **`<tr>` with the handler on the row**, not buttons, so two versions
  searching `main button` reported a working drill-down as broken. And the
  first height assertion was written against the List view while the default is
  By rep, which hides the KPI strip — measure the view the number was about.

## Admin → Settings: six groups, a card grid (Decision 10b, Jan 2027)

Keaton: *"admin page needs an overhaul."* Measured first — **Admin → Settings
was the worst page on the site by a distance: 10,482px on a phone, 7,548px on a
laptop, 12.4 screens.** Eighteen sections in one scroll, no grouping, no
navigation, no search. To change the pay date rule you scrolled past six
unrelated things; to find the API keys you had to know they are called
"Outside Access".

**THE SHAPE WAS CHOSEN OVER TWO REJECTED ALTERNATIVES, and both rejections are
worth keeping.** A left rail carrying the summaries cost **248px of a 690px
content pane — 23% spent permanently on navigation** (*"the side panel is given
too much space in my opinion"*). Groups as pills after picking one, the
Advanced-stats doors pattern, was also rejected (*"I don't like that"*).
Keaton: **"I want the top pic but not toggles when you click into it"** — a
card grid to land on, and straight into the group with a back link.

**Measured after: 885px at 1400, 905 at 1280, 1,594 on a phone** — an 88% cut,
nothing clipped and no sideways scroll at 390 / 768 / 1280 / 1400 / 1920.
(Those figures are `main`, so they include the Admin page's own header and
tabs; the design doc's 433px target was the panel alone in a mockup.)

**The six groups — the membership is the decision:**

| Group | Holds |
|---|---|
| **Branding** | Logo · Site Name |
| **Deals** | Deal Statuses · Payment Methods · Offices · Override Exclusion Items · Deal Note Notifications |
| **Pay** | Override Rates · Pay Date Rule |
| **Recognition** | Clubs · Dashboard Red-Flag Floors |
| **Feeds & access** | Lead Feed · Field Activity Feed · Feed: Not Field Reps · Estimates From Leads · Outside Access (API keys) |
| **Data & history** ⚠ | Data Start Date · Sync: Excluded Reps · Sync: Skip Deal Names |

- **THE SYNC SKIP LISTS LIVE UNDER DATA & HISTORY, NOT FEEDS.** A wrong entry
  there silently stops a deal importing — that is the "careful" category, not
  a feed setting. The first mockup counted them in BOTH groups; caught then,
  and pinned now by a test that a genuine group MOVE fails (the first version
  of that mutation only renamed the key and tripped a different guard — assert
  a mutation does what you meant).
- **TWO PLACEMENTS THE DECISION DID NOT SPECIFY, and they are my calls, stated
  rather than slipped in**: deal-note notifications under **Deals** (it is a
  per-deal-note setting) and Outside Access under **Feeds & access** (both are
  systems outside the site talking to it, inbound and outbound). A seventh
  group would have contradicted the approved six.
- **THE LANDING PAGE IS AN AUDIT.** Every card states what its group is
  currently set to — "Manager 3% · Dir/VP 5%, Tucson 3.75% · Friday, week +1" —
  so the whole configuration of the site reads from one screen without opening
  anything. Before, you had to scroll to the override rates to learn what they
  were. **A summary that throws cannot take the page down**: it is try/caught
  to an empty list, the same rule `AuditStrip` had to learn, because the
  settings object is whatever the database holds including shapes a migration
  has not reached.
- **"CAREFUL" IS ITS OWN BAND, with a border and a reason** ("these change what
  the whole site counts"). A flat list of eighteen siblings cannot say that one
  of them silently stops a deal importing.
- **EACH GROUP LEADS WITH WHAT IT DOES AND WHAT THE CONSEQUENCE IS** —
  "Changing a rate never re-prices a deal already sold", "Existing pay dates
  never move", "A feed only ever writes the columns its payload supplied". That
  knowledge lived in this file and nowhere a user could see it.
- **Search is in the header in BOTH states.** Eighteen settings means you
  usually know what you want, and "Outside Access (API keys)" is unfindable by
  browsing. A miss says "Nothing matches …" rather than rendering empty.
- **NOT ONE EDITOR WAS REWRITTEN.** Every section is the same self-contained
  component it was; only its placement changed. Proved mechanically before the
  step-8 fixture was regenerated: all 13 section components, all 9
  `settingKey`s, all 9 long hints and all 13 named writers survive, and no
  section is duplicated.
- **The step-8 guard's render marker MOVED rather than being dropped.** It was
  `['      <LogoEditor />', null]` — the old flat render, whose marker no longer
  exists. It is now `['const GROUPS = [', 'const WARN_WASH']`, which is a
  STRONGER guard: a section dropped, a settingKey changed, a hint edited or a
  group re-assigned all change that block.
- 9 assertions (`test/settings-groups.test.mjs`), mutation-checked six ways:
  moving a sync list into Feeds, un-marking the careful group, dropping the API
  keys section, removing the try/catch around a summary, making search ignore
  section labels, and a group that stops stating its consequence each fail
  named tests.
- 27 browser assertions: the six cards, the careful band and its reason, the
  current rates and cutoff printed on the landing page, into a group and back,
  that nothing from another group renders inside one, search finding Outside
  Access, a miss saying so, **all 19 sections still reachable**, and no
  clipping at five widths.

**10a — the Pay pages needed nothing, and none was made.** Payroll is dense but
it is the admin workspace and was rebuilt from a review Keaton approved;
Commissions and Bonus are about one screen each. Measured before answering.

**Decision 11 was already satisfied.** The revenue caption reads
`$152,800 total job price` with no `Baseline ·` prefix — `valueLabel` on
`KpiFigure` has no caller anywhere. The prefix announced the figure that never
varies (revenue is ALWAYS baseline, convention #1) in order to introduce the
one that does. The prop stays as the mechanism; it is simply unused.

## Dialogs — never `window.confirm` / `prompt` / `alert`

**`src/lib/dialog.js` + `src/components/DialogHost.jsx` (mounted once in
Layout, beside `<Notices/>`) are the ONE rule.** Promise-based, so every call
site reads like the native version it replaced:

    if (!await confirmDialog({ tone: 'danger', title: 'Delete this deal?' })) return
    const why = await promptDialog({ title: 'Hide it?', label: 'Reason' })
    if (why === null) return          // cancelled — same contract as prompt()
    const how = await choiceDialog({ title: '…', options: [{ key, label, description }] })
    await revealDialog({ title: 'Login created', value: password })   // + Copy button

Why (per Keaton: "the current pop ups for warnings / approvals looks cheap"):
the browser's dialogs can't be styled, print the page's hostname, render a
`\n`-joined body as one grey wall, and block the tab. They carried the most
consequential actions on the site — deleting a deal, paying nineteen people,
overriding a locked pay run. All 24 call sites across 7 files were converted;
there are none left.
- **`bullets: []` is the point, not decoration.** A confirm's consequences used
  to be `\n\n`-joined into a paragraph nobody read; they now render as a list.
  When writing one, put the QUESTION in `title`, one sentence of context in
  `message`, and each consequence in `bullets`.
- **`tone`** is `default` | `danger` | `warn` — it colours a 3px stripe, the
  icon and the confirm button, so a destructive dialog reads as destructive
  before you reach the button.
- **`choiceDialog` exists because a confirm cannot ask a three-way question.**
  Admin's create-login and reset-password were `OK = email an invite, Cancel =
  set a password by hand`, which meant **pressing Esc created a password**.
  Whenever both buttons DO something, backing out has to be its own answer.
- **`promptDialog({ required: true })`** disables the confirm until something
  is typed; `multiline` gives a textarea, where plain Enter is a newline and
  only Cmd/Ctrl+Enter submits.
- Esc and a backdrop click cancel. One dialog at a time — a second request is
  QUEUED, never dropped, so no caller's promise is left unresolved.
- Non-browser contexts (tests, server.js) resolve to the cancel answer instead
  of throwing, so engine code can import the module safely.
- Keep using `toast.*` for things that need no answer. Dialogs are for
  questions.

## Date pickers — never a native `<input type="date">`

**`src/components/ui/DateField.jsx` is the ONE date control.** All 17 native
date inputs across 9 files were converted; there are none left.

Per Keaton: "the calendar selection tool is pretty old school and has poor
function. When i click to a month for example, it then defaults to a date and i
have to reopen it to select the date."

That is Chrome's built-in picker: its month/year header is a `<select>`, so
choosing from it **commits a date and closes the popup**. Picking a month was
indistinguishable from picking a day, and you had to reopen to do the thing you
actually meant.

- **NAVIGATING IS NOT CHOOSING.** Only a day cell commits a value, and only a
  day cell closes the popover. The arrows, the month grid and the year grid all
  move the view and leave it open. **Do not wire any of them to `onChange`** —
  that is the entire bug this replaced. Day → month → year is one header button
  pressed repeatedly; picking a year drops to that year's months, picking a
  month drops to that month's days, so you always land one step closer rather
  than being thrown out.
- **It is a DROP-IN.** It emits `{ target: { value } }`, so the existing
  `onChange={e => set('sale_date', e.target.value)}` call sites were unchanged,
  and it takes `value` / `defaultValue` (two call sites are uncontrolled) /
  `min` / `max` / `disabled` / `className` / `style` / `aria-label` /
  `autoFocus` / `onBlur` / `onKeyDown`.
- **DATES ARE PARSED FROM THE STRING, never `new Date(iso)`** — that parses as
  UTC midnight and renders as the day BEFORE west of Greenwich (see the
  timestamps section). Every Date built here uses the local `(y, m, d)`
  constructor, which carries no timezone. `parseISO` also rejects a well-formed
  but impossible date (`2026-02-31`), because `new Date(2026, 1, 31)` rolls
  forward to March 3 rather than failing — the round-trip is the check.
- **`bare` and `icon` are REAL VARIANTS, not className overrides.** The Deals
  table's inline cell needs its own 112px amber box; `bare` emits no base
  classes at all rather than making the caller fight Tailwind's stylesheet
  order with `!` utilities — the trap that made the Payroll buttons overflow.
- **The panel is portalled to `document.body` and CLAMPED into the viewport.**
  Positioning purely relative to the trigger put the whole calendar off-screen
  when the trigger sat below the fold (measured: top 1719 in a 1050px viewport,
  on the Settings page). It flips above when there is no room below, re-places
  on scroll/resize, and fits at 320px wide.
- **`onBlur` is suppressed when focus moves INTO the popover.** Two inline
  editors (Admin's team-change-log date, the Deals cells) cancel on blur, and
  without the guard opening the calendar cancelled the edit out from under
  itself.
- The day grid takes focus ONCE per open, in an effect — a `ref` callback fires
  on every render and kept stealing focus back from the Today / Clear buttons.
- Keyboard: Enter/Space/↓ opens, arrows move by day, PageUp/PageDown by month
  (+Shift by year), Home/End, Enter picks, Esc closes and returns focus.
- `min`/`max` disable out-of-range days, so a range's To field cannot be set
  before its From (asserted: with From = Nov 20, the 19th is the last blocked
  day and the 20th the first selectable one).
- Verified in the browser at 320/360/390/430/1500/1600px: the reported
  month-click bug, the Deals table's documented 112px alignment surviving
  intact, every panel landing fully on screen across the Deal / Competition /
  Settings modals, keyboard-only selection, and the range guard.

## Moving people between teams (migration 058)

Per Keaton: "I am shifting some teams around. The process we currently have
for that isnt super clean, and the data needs to follow it correctly…
anything prior to that date and time stay with the team they were on, but any
new deals a second after that need to go with the update."

**The ATTRIBUTION rule already worked** — `team_changes` (029) + `managerAsOf`
replay the log, so a sale belongs to the team its owner was on as of the sale
date. What was broken was the PROCESS: no effective date (stamped the instant
you dragged), no scheduling, no way to correct a mistake, one person at a
time. 058 fixes those four, and nothing about how attribution is computed.

- **THE GRANULARITY IS A CALENDAR DAY, NOT A SECOND, and that is the data.**
  `deals.sale_date` is a DATE column fed from the ArcSite sheet's approved
  date, which has never carried a clock time — there is no afternoon to
  separate from a morning. "A second after" is unreachable and pretending
  otherwise would be a lie in the UI. What makes the boundary exact instead
  of "whenever I happened to click" is CHOOSING THE EFFECTIVE DATE. The modal
  says this in as many words. Do not try to add a time; adding one to
  `team_changes` without one on `sale_date` would compare against nothing.
- **`effective_date` IS ITS OWN COLUMN, never `changed_at` rewritten.** The
  two answer different questions: `changed_at` is when the RECORD was made
  (audit — a backdated move must not pretend it was recorded last Thursday),
  `effective_date` is when it COUNTS FROM (attribution). Conflating them would
  make every correction quietly rewrite the audit trail. Pre-058 rows have
  no `effective_date`; 058 backfills them from the ARIZONA day of
  `changed_at`, which is what the frontend already derived for a viewer in
  Arizona — so no existing attribution moved.
- **`changeDay(c)` in `utils/team.js` is the ONE rule** = `effective_date ||
  localDay(changed_at)`. `buildChangesByProfile` sorts by it (tie-break
  `changed_at`), and `managerAsOf` compares against it. **Sorting by effective
  day is what lets a correction reorder history** — backdating the second of
  two moves genuinely makes the first one later, and every reader has to
  agree. `localDay` is now EXPORTED, because any display of a timestamptz as
  a calendar day needs it (a first draft of the log row sliced `changed_at`
  and printed "recorded tomorrow" for every evening move).
- **Three transaction-local GUCs, set only inside the SECURITY DEFINER
  functions and only after they have checked the caller is an admin** (same
  shape as 057's `app.lock_override`, and PostgREST gives a client no way to
  set one): `app.team_change_effective` (the day to stamp),
  `app.team_change_by` (so a scheduled move credits whoever SCHEDULED it, not
  whatever ran the sweep), `app.team_change_silent` (row-scoped to one
  profile id — suppresses logging when an admin UNDOES a move, because the
  undo deletes the original entry and a mirror-image one would be noise).
- **Future-dated moves are SCHEDULED, not applied** (`pending_team_moves`).
  Until applied they change NOTHING — not the roster, not attribution: a move
  that has not happened must not retroactively claim deals. On its day
  `apply_due_team_moves()` performs it with `effective_date` set to the
  scheduled day, so the log reads as though it had been done then.
  **TWO callers, deliberately**: `server.js` on a 15-minute timer (the site
  server is always up, so no cron and no Apps Script paste) AND Admin →
  People on load. Either alone is a single point of failure and the function
  is idempotent, so running both costs nothing.
- **"Today" means ARIZONA's today** (`tt_today()` in SQL, `azToday()` in
  `utils/teamMove.js`), never the browser's or the server's. The SQL tests
  caught this live: at 06:00 UTC a `CURRENT_DATE` move was one day AHEAD of
  Arizona's today, so every "move today" silently became a SCHEDULED move.
  The UI never infers which happened from the date either — `move_team_members`
  returns `{applied, scheduled, skipped, effective_date, future}` and the
  toast reports what the database actually did.
- **The preview reuses the real engine, it does not reimplement it.**
  `previewTeamMove` / `previewDateChange` build the `team_changes` log the
  move WOULD produce and diff `teamOfSale` over both versions. Every rule that
  engine honours — dissolved teams, historical leads, the pre-log fallback,
  the closer fallback for a setter-less deal, canceled/hidden excluded — is
  honoured by the preview for free, with no second definition to keep in step.
  **Never hand-roll a "which deals move" calculation here.**
- **The boundary-day line is the point of the preview.** "Closing on <date>
  itself — N · $X → <new team>" with the deals named. A move is INCLUSIVE of
  its own date; that is the one thing a date picker cannot tell you and the
  one thing that surprises people. The card also says "push the date to
  <tomorrow> and they stay put".
- **Correctable history** (per Keaton's choice): the log was append-only and
  read-only to the app, so a mis-dated move was permanent and the only remedy
  was another move stacked on top, leaving two false entries forever.
  - **Edit date** (`set_team_change_date`) keeps the FIRST value in
    `prior_effective` (a second correction must not erase what it originally
    said) and then calls `tt_resync_profile_manager`, because re-dating can
    REORDER the log and change which entry is latest — the roster has to
    follow or it and the log disagree. The confirm states how many deals
    change hands, from the same preview engine.
  - **Undo vs Remove are different actions and the UI asks which.** UNDO
    deletes the entry AND puts their reports-to back ("I moved the wrong
    person"); REMOVE deletes the entry only and resyncs from whatever is now
    latest (an edit to attribution history). **Undo is refused on anything but
    the person's most recent entry** — on an older one `old_manager_id` is not
    where they are now, so restoring it would move them somewhere nobody asked
    for. Enforced in the database, not just the UI.
- **MOVING A TEAM LEAD DISSOLVES THEIR TEAM (migration 059).** Headship is a
  ROLE (`headIdSet`: `if (u.role === 'manager')`), not a reports-to link, so
  moving a lead without demoting them changed `manager_id` and left them
  heading their own column — **the move landed in the data and vanished from
  the chart.** Hit live on Danny Jones: his scheduled move ran, and he still
  rendered as the head of Backyard Buccaneers. That is why drag-and-drop
  refuses leads; the 058 modal let you pick one anyway and said nothing.
  - `move_team_members(..., p_demote => true)` sets `role = 'rep'` in the
    **SAME UPDATE** as `manager_id`. The log trigger fires on `manager_id`,
    so splitting it would either write two rows or — when only the role
    changes — write none and leave the roster and the log out of step.
  - **A lead already reporting to the destination is NOT a no-op.** The skip
    branch tests the demotion too, or "move Danny to Jared's team" reports
    success and leaves him heading his own column: the exact bug again.
  - **A scheduled demotion waits for its date** (`pending_team_moves.
    demote_to_rep`). Demoting on the day you SET UP a Nov 1 reorg would
    reorganise the chart three weeks early — the same class of bug 058 exists
    to prevent.
  - **There is deliberately NO "keep them leading it, just under a new
    director" option** (per Keaton: "if a leader is just reporting to a
    different director thats a simple toggle field that already exists").
    Picking a lead in the modal means they become a rep. Don't add the
    alternative back; the Edit form is where that case lives.
  - The modal states the consequence and asks the one thing still open —
    **where the team's reps go** (their lead's destination, any other team,
    or Unassigned). Their reps are a separate group with their own
    destination, which is why `previewTeamMoveGroups` exists: the preview
    takes `[{ profileIds, newManagerId }]` and diffs them all in one pass, so
    the card can never contradict the action. `previewTeamMove` is now the
    one-group wrapper.
  - `submitMove` makes ONE call per group (leads with demote, other picks,
    reps). A partial failure reports "only part of this went through" rather
    than success — one group through and another refused leaves reps pointing
    at a lead who has moved on.
  - **The dissolved team keeps its NAME.** `team_name` stays on the profile,
    so `teamLabel` still reads "Backyard Buccaneers" on the historical rows
    `teamOfSale` routes their old deals to. **Role changes are still not
    date-logged**, and 059 does not change that: reports-to history is
    replayable, headship is not, so "when did they stop being a manager" is
    unrecorded. Attribution is unaffected.
- **Surfaces.** A **"Move people"** button in the People toolbar opens the
  three-step modal (who, multi-select · where · when, with quick pills and the
  preview; picking a lead adds the dissolve panel above). **Dragging a card
  stays** as the quick one-off — the chart only lets non-leads drag, so there
  is never a team to dissolve on that path — and it now says
  "effective today" explicitly — it routes through the SAME
  `move_team_members` call so there is one write path and one definition of
  today. A **Scheduled moves** card under the chart lists upcoming moves with
  Cancel, and each person's card carries a blue "→ <Team> on <date>" line, so
  the chart shows BOTH where someone is now and where they are going.
- Verified against real Postgres 16 (63 assertions for 058: admin gating,
  backdating, scheduling, supersede, cancel, apply-on-the-day, re-date,
  reorder-resync, undo, non-latest refusal, GUC non-leakage, service-key
  context; 37 more for 059: one-signature check, demote-with-move,
  demote-when-already-there, no-demote compatibility, future demotion held
  back, applied on the day, role-only change writing no log row, and that
  nothing else on the profile is touched), 54 engine assertions across four
  timezones, and browser passes that end on the real claim — a dissolved
  team's column is gone and its lead is listed as a rep under the new team.

## Overriding a locked pay run (migration 057)

Per Keaton: "its locked since payroll was ran so wont let me fix it… make it
so as the admin I can override the locked payroll to update a locked deal."
Unlocking the whole run to correct one field was the wrong tool — it unfreezes
every other payout on it, and the sync's auto-lock then re-arms on a 24h timer.
- **`override_locked_deal(deal_id, patch, reason)` is the ONLY path past
  `guard_locked_payroll()`.** SECURITY DEFINER, and it re-checks everything
  itself rather than trusting the caller: `my_role() = 'admin'`, a non-blank
  reason, every patch key a REAL column of `deals` and not in the blocklist
  (`id`/`created_at`/`updated_at`). Values are typed by
  `jsonb_populate_record`, never concatenated, and column names are
  interpolated as identifiers from that validated set — so a patch cannot
  inject SQL or rewrite a deal's identity.
- **Every override writes a `payroll_lock_overrides` row** (who, deal, pay
  date, reason, exact patch) and `deal_history` logs the diff as usual. The
  log renders inside the Payroll **lock banner** — the one thing that gets
  past the freeze has to be readable next to the freeze.
- **The bypass is a transaction-local GUC holding THE ID OF THE ONE DEAL**
  (`app.lock_override`), set immediately before that UPDATE and cleared after,
  so it cannot wave through a second row or outlive the call. PostgREST gives
  a client no way to set a GUC. It is NOT a defence against a raw SQL session —
  anyone who can `SET` can also `DISABLE TRIGGER` — and was never meant to be.
- **Frontend: `src/lib/dealWrite.js` → `saveDealFields(id, patch, opts)` is
  the write path for any deal that might be on a locked run.** The lock lives
  in a trigger, so a rejection can only be found by trying; rather than teach
  every page about locks, this attempts the write, matches the trigger's own
  wording (`isLockError`), and offers the admin the reason box right there.
  Returns `overridden` (forced through) or `cancelled` (lock refused it and
  the admin said no — `error` is still set, so resync, but do NOT toast).
  Used by the DealModal save on both Deals and Payroll, the Deals inline
  edits, Hide, and the contest-exclusion toggle.
- **Payroll's `openEdit` no longer blocks a locked finalized deal.** It used
  to `toast.info('unlock the run first')` and stop, which is the dead end
  Keaton hit. The editor opens; the SAVE is where the override is offered.
- Still frozen, deliberately: `payroll_adjustments` on a locked run (they ARE
  the payout), and everything for a non-admin.

## Roster status — on the team vs IN THE COUNT (migration 062)

Per Keaton: "essentially for part-time users. They would maintain access to the
site, but not count as active reps for a team. Their numbers count and show
everywhere, they just dont show in the teams rep count… I dont want to call
them part time though." Then: "reps who are temporarily absent. Similar
approach - they aren't inactive, they are just temporarily gone."

Those are the SAME mechanic with two different reasons, so they are **ONE
column with three values**, not two booleans: `profiles.roster_status` =
`counted` (the default, and what every existing row became) | **`flex`**
(sells here and there; permanent — Keaton's word, picked over "part time",
Reserve and Associate) | **`away`** (temporarily gone, expected back; carries
the optional `away_until` date).

- **`active` is a SEPARATE AXIS and is not touched.** `active` is ACCESS — a
  deactivated person is blocked at login; a flex or away person signs in
  normally. Keeping them apart is the point: someone can be flex today and be
  deactivated next year without the two ideas fighting. `countsInHeadcount(u)`
  = `active !== false && roster_status === 'counted'`, so the two compose.
- **`rosterStatus`/`isFlex`/`isAway`/`countsInHeadcount` in `src/utils/team.js`
  are the ONE rule.** An unknown or junk value reads as `counted` — that
  fallback is what let the frontend ship before the migration ran, and it means
  a typo can never silently remove someone from a team's count.
- **IT CHANGES EXACTLY TWO NUMBERS, both headcounts** (Keaton was asked
  explicitly):
  1. **the Team Average competition DIVISOR** — the "÷ N reps" on a `team_avg`
     card (`teamAvgRoster`). **THEIR DEALS STAY IN THE NUMERATOR.** Jordan's
     team sells 24 of which the flex reps sold 4: the score is **24 ÷ 4 = 6.0**,
     not 20 ÷ 4 = 5.0. Keaton chose that knowing it gives a team with flex reps
     an edge over an identical team without one; `competitions.excluded_ids`
     (047) still exists to level one particular race and is a DIFFERENT tool,
     because it drops their deals as well as their headcount.
     **BOTH loops in `teamAvgRoster` must skip them** — the roster is "everyone
     on the team" ∪ "everyone who earned credit", so filtering only the first
     would put a flex rep straight back into the divisor the moment he sold.
     Pinned by a named test; mutation-checked by reverting each loop.
  2. **the Dashboard team row's "N reps" sub-label** (`buildPerformance`).
- **NOT one dollar anywhere**, not team attribution, not the goal rosters
  (`utils/goals.js`), and **not the People-chart column count** — that number labels the
  cards listed under it, and the flex/away badges are on those cards. So
  Jordan's column reads 6 while the Dashboard says 4 reps; that asymmetry is
  deliberate.
- **A flex rep keeps a ZERO ROW; an away rep loses theirs.** `perfSummary`
  skips `isAway` when seeding the roster, so someone who is gone does not sit
  in the breakdown as a row of noughts — but an away rep **who actually sold in
  range is still listed**, with their numbers, because hiding them would delete
  real revenue from the table. The row carries `rosterStatus` and a separate
  **`counted`** field; `members` counts `counted` rows. `.member` was left
  alone on purpose — `scorecard.js` reads it for the "moved teams" sub-label.
- **Nothing is red while someone is away.** `repFlags` returns `{}` for an away
  row, so the red-flag floors do not fire at a rep who is not there. A FLEX rep
  IS still held to the floors — they are present, just not counted.
- **The "No goals set" amber flag skips away reps** (`Goals.jsx`), same reason.
- **IT IS GUARDED, unlike `sales_role`.** 061 left sales_role unprotected
  because it is display-only; roster_status changes a contest score, so a rep
  who could set it on themselves could quietly shrink their own team's divisor.
  It joins role / is_admin / ghost / active in `guard_profile_columns()`, and
  062 re-asserts that function carrying forward 032's `auth.uid() IS NULL`
  service bypass **verbatim** — dropping that line breaks login creation again.
- **Surfaces.** Set in the Add/Edit person form ("Counts as a rep", with the
  "Back on" date appearing only for away). Badges on the People chart beside
  the ghost badge. A **"Due back" card under the People chart** lists away reps
  whose date has PASSED *or who have no date at all* — an away rep with a
  future date is left out, since their own card already says when they are
  back. One click ("Back on the team") returns them and clears the date; a
  stale "back on the 3rd" on someone who IS back is a second, contradicting
  fact about them. Away is the one roster state that can be forgotten
  (deactivated people have a drawer, flex is permanent), which is why it is the
  only one with a prompt.
- **A manager sees the tag too** (per Keaton: "visible to admins and the reps
  manager"). The People chart is admin-route-only, so the Dashboard breakdown's
  rep rows carry the badge, gated to `isAdmin` or the viewer being that rep's
  `manager_id`/`director_id`/`vp_id` — without it a manager had nowhere to see
  why their team reads 4 reps and lists 6. It is a management fact about
  availability, not a performance figure, so nobody else's row changes and no
  NUMBER changes for anyone.
- **NOT DATE-EFFECTIVE, and that is inherited rather than solved**: flipping
  someone to away mid-contest drops the divisor for the WHOLE contest, not from
  that day. Deactivation already behaves this way (the known caveat under 047).
  Making it exact wants a dated log like `team_changes` — a separate job.
- Fixed while here: **`badge()` in PeopleChart appended a `66` alpha suffix to
  a `var()` reference**, which is invalid CSS, so the browser dropped the whole
  border — measured as `border-top-width: 0px`. Every badge on that page (admin,
  sales role, ghost, no login, deactivated) had been rendering as bare coloured
  text. `color-mix(in srgb, <color> 40%, transparent)` takes a `var()`.
  **Never concatenate an alpha suffix onto a CSS variable.**
- 8 engine assertions (`test/rosterStatus.test.mjs`), each paired with a
  nobody-flagged control so they cannot pass vacuously, plus browser passes on
  the badges, the editor round-trip (an existing flex value LOADS — otherwise
  editing a flex rep for an unrelated reason would silently reset them to
  counted), the Due-back card appearing only when actually due, and the
  three-way visibility gate (admin sees it, their manager sees it, another
  team's manager does not).

## Excluding a deal from competitions (`deals.comp_excluded`, migration 056)

Per Keaton: "I need the ability to exclude deals from counting even though
they are on the list — for all competitions as the default", for things like
finance docs that aren't done. None of the states we already had says that:
**Canceled** means the job fell through (it didn't), **`hidden`** (052) means
the job isn't ours to count ANYWHERE (the rep still gets paid for this one),
and **`competitions.excluded_ids`** (047) excludes a PERSON from a Team
Average contest, not a deal. So this is a fourth, much narrower flag: the
deal counts everywhere the money is and nowhere a trophy is.
- **It is NOT part of `countsInTotals`.** Nothing about revenue, KPIs,
  leaderboards, records, goals, commission, payroll or the backup export
  changes — only `src/utils/competition.js` reads it (`compExcluded`).
- **The flag is on the DEAL, so it applies to EVERY competition at once** —
  that is what Keaton asked for, and it means an exclusion never has to be
  re-applied contest by contest. There is no per-competition override; don't
  add one speculatively.
- **`scores(deal, comp)` in competition.js is the ONE scoring gate** —
  `inWindow && countsInTotals && !compExcluded`. All five scorers
  (`personScore`, `teamScore`, `sideScore`, `teamAvgScore` and
  `teamAvgRoster`) go through it, so standings, rounds, team averages and the
  Team-Average DIVISOR can never disagree about which deals count. Excluding
  it from `teamAvgRoster` too is deliberate: the roster is "everyone who
  earned credit", and an excluded deal earns none, which keeps numerator and
  denominator on one population.
- **The deal is still LISTED in the drill-down**, struck out with an amber
  "excluded" badge, worth 0, with the reason printed under it — the same
  treatment Canceled already got there, so an admin can see what WOULD count.
  `competitionEntryDeals` returns `excluded` and `hidden` alongside
  `canceled`. (Fixed while here: a HIDDEN deal used to render its FULL
  contribution in that list while scoring nothing, so the drill-down's total
  disagreed with the standing it was explaining.)
- **ONE surface: the `Ban` button on each row of a competition's standings
  drill-down**, admin-only. A matching row action + badge on the DEALS page
  was built and then REMOVED at Keaton's request ("i dont need that on the
  deals list, i just need that on the competitions themselves") — the Deals
  row actions are crowded and this is a contest concern. The argument for
  keeping it was that a deal becomes unreachable once no live contest lists
  it; in practice finished contests stay expandable under "Past
  competitions", so the deal is still reachable there. Do not re-add it to
  the Deals page.
- Migration 056 also extends `guard_locked_payroll()` so an update touching
  ONLY the four `comp_excluded*` columns passes on a locked run — same shape
  and same reasoning as 039's change_alert allowance. A contest flag is not a
  payout, and without it a deal excluded before payout could never be let
  back in once its run locked.

## Prize locker — a ladder of prizes (`goal_mode: 'locker'`, migration 063)

Per Keaton: "a prize locker with tiers. For example: For Q1, it can have 15
prizes, each prize earned once they hit a certain revenue or sale count."
Mocked and approved before building.

**IT IS A GOAL MODE, NOT A TYPE — that one decision is why it cost one
column.** `type` answers WHO competes (individual / team / squads / team_avg /
company / matchup); `goal_mode` answers HOW winning works — `race` (highest
score wins) or `target` (one number). **A locker is simply MANY targets**, so
it is a third `goal_mode`, and it therefore composes with every entrant type
for free and inherits rounds, `excluded_ids`, `deals.comp_excluded`, the
standings drill-down, the image/table exports and the Record Book **without
one of them being touched**. A team locker ("the team unlocks a dinner at
$400k") is the same feature with the entrant set to Team. Do not re-model it
as a seventh `COMP_TYPES` entry.

- **THE CREDIT RULE KEATON ASKED FOR ALREADY EXISTED.** "Self-gens & set leads
  count as full revenue for the person but closed leads count as 1/2 or a
  different amount" is `credit_mode: 'lead_bonus'` + `credit_split_pct` (015):
  setter keeps a FULL credit, the closer of someone else's lead earns the part
  share ON TOP. **It already multiplies REVENUE, not just deal counts** —
  `personScore` does `dealValue(d, metric) * credit` — so no engine change was
  needed for the money case. Check `COMP_CREDIT_MODES` before building a
  credit rule; the one being asked for is usually in there.
- **`competitions.tiers`** = jsonb `[{ id, at, prize }]`, shaped exactly like
  `rounds` (038) and edited as a list the same way. `at` is in the
  competition's **own metric** — per Keaton, "It'll be one metric per ladder",
  so the engine never converts between dollars and deals (asserted: a $25k
  rung is not met by a count of 2).
- **`compTiers(comp)` sorts by `at` and drops unreachable rungs** (no number,
  0, junk). Order is never trusted from the column, so a hand-edited row or a
  regenerated ladder can arrive in any order.
- **`lockerProgress(score, tiers)` is the ONE rule**, and `unlocked` is a
  **COUNT of rungs below the score, never the index of the highest** — per
  Keaton, "they earn every prize they hit, not just the one they end on". The
  locker only fills; nothing is taken back when somebody overtakes them.
  Mutation-checked: making it "only the highest" fails 5 named tests.
  - `pct` measures the climb **from the rung below to the next one**, not
    across the whole ladder — against the full ladder the bar barely moves
    near the top, which is exactly where the prizes worth chasing are.
  - A threshold is met with `>=`: hitting the number is hitting it.
  - An empty ladder is never `complete` — a contest with no prizes set up has
    not been won.
- **NO LIMITED STOCK** (per Keaton: "No, no first come"). Everyone who reaches
  a tier earns it; four reps at $310k is four prizes. There is deliberately no
  `claimed_by` column — adding scarcity later needs that AND a tie rule, so it
  is not stubbed speculatively. The ladder shows "N ✓" per rung, which is a
  COUNT of who has reached it, never a claim.
- **`earned` keeps one meaning per mode**: on a target it is "the one number is
  met"; on a locker it is `complete` — the WHOLE ladder cleared. Same 🎉 chip,
  honest in both. A race or target contest carries `locker: null`, asserted, so
  nothing else on the page changes.
- **Surfaces.** Each standings row gains pips + "N / 15" + what they are
  chasing ("$22,600 to Scottsdale golf weekend") — the prize is NAMED, because
  "$22,600 to go" means nothing without it. The card carries a collapsed
  **`PrizeLadder`** listing the rungs biggest-first (a ladder is read as
  something to climb, and the top prize is what the contest is selling);
  collapsed by default because 15 rungs above the board would push every name
  off screen.
- **The editor GENERATES the ladder** (first / last / how many / even or
  steepening) and then lets you edit any rung — typing fifteen thresholds by
  hand is how a feature like this gets abandoned. Numbers round to what a
  person would write on a whiteboard (5k steps over 100k, down to 1s), except
  a **deals** ladder, which stays small integers. Regenerating KEEPS prize
  names already typed, matched by position, so fixing a typo in the range does
  not wipe the list.
- 11 engine assertions (`test/prizeLocker.test.mjs`) plus a browser pass that
  builds one end to end: the Goal dropdown offers it, the generator produces 15
  strictly-increasing rounded rungs from 25k to 460k, named prizes render, and
  a rep row draws 15 pips with "1 / 15" and the gap to the next prize.

The page revamp shipped SEPARATELY, right after — see the next section.

### A metric, a photo and an order PER PRIZE (migration 067)

Per Keaton (Dec 2026): "i need it to let me add as many items as wanted
individually with the metric for each item as well… let me upload a photo of
the item as well… As an admin i need my view to show my everyones results. I'd
also like the prize locker to still show their standings against the closest
reps to them."

**THIS REVERSES 063's "ONE metric per ladder."** A locker can now mix "10
deals" with "$250,000", and three things follow from that one change:

- **THE LADDER CANNOT SORT ITSELF ANY MORE.** `$250,000` and `40 deals` have no
  order between them, so `compTiers` **no longer sorts by `at`** — the ARRAY
  ORDER is the display order, set by the up/down buttons in the builder.
  Migration 067 bakes the old ascending sort into every existing ladder first,
  so none of them moved. Pinned by a rule guard that greps `compTiers` for
  `.sort(` — a value test would only pin today's ladders.
- **`lockerProgress(scores, tiers)` takes `{ deals, revenue }`, not a number** —
  though **a bare number is still accepted** and read as applying to every
  metric, so every pre-067 caller and test keeps working.
- **`next` is the FIRST UNMET rung in display order, never `tiers[unlocked]`.**
  `unlocked` is a COUNT; with mixed metrics and a hand-set order it says
  nothing about WHERE the gap is — someone can clear a $600k rung while three
  deal-count rungs below it are open. The same mistake was live in
  `PrizeLadder`, which lit rows with `unlocked > idx`; it now asks per rung.
- The "climb from the rung below" (063) survives, narrowed: **the rung below is
  the nearest EARLIER rung IN THE SAME METRIC** that is met. On a single-metric
  ladder that is the previous rung, exactly as before.

**`competitionStandings` scores the second metric by RE-RUNNING THE SAME
SCORER** with `{ ...comp, metric }` swapped — never a second definition that
could drift. It only does so when the ladder actually uses the other metric, so
a single-metric locker costs nothing extra, which matters because every scorer
walks every deal. A manual score replaces its own metric and leaves the other
computed; blanking it would silently lock every prize in that unit.

**Photos are DATA URLS stored with the contest** (`src/utils/prizePhoto.js`),
the same shape the site logo uses — no storage bucket, no RLS policy, no
SETUP.md step. 128px JPEG at ~8KB each, capped at 40KB, so a 15-prize locker is
~120KB in the row the Competitions page loads for everyone. The logo is capped
at 400KB because there is one of it; a ladder has fifteen. **If big crisp
images are ever wanted the upgrade is Supabase Storage and a URL per tier** —
`image` would hold a link and nothing in the engine or the views would change.

**`handleSave` is the write, so every key the row edits has to be listed in its
`.map`.** It stripped `metric` and `image` and re-sorted — which would have
thrown the whole feature away on the first save, silently. Same class as the
four-places-to-change note under the sync.

**Two views, one engine** (`src/components/PrizeLocker.jsx`), both reading
`entry.locker` off the standings so neither can disagree with the board:
- **`MyLocker`** — the rep's chain, **BIGGEST PRIZE AT THE TOP** (per Keaton:
  "smaller prizes on bottom and they scroll up to see the bigger items"), with
  a gold "You're here" chip on the prize they are chasing. It **sets its own
  box's `scrollTop` rather than calling `scrollIntoView`**, which walks every
  scrollable ancestor and would yank the whole Competitions page to the middle
  of one card on load; the chain is its own bounded scroller, which a
  fifteen-prize ladder needs anyway.
  An earned ring reads **"10 / 10", clamped** — a full ring over "23 / 10"
  reads as a bug. Their real total is on the board above.
- **`LockerGrid`** — admin only, one row per entrant and one small ring per
  prize. The per-prize summary above it was built and **removed at Keaton's
  request** ("i dont know what that top section is for, so just the second
  section is needed"). Do not re-add it.
- **"Your spot" rides inside the rep's locker** because a locker alone cannot
  say whether you are winning. The board ranks by PRIZES EARNED (tie-broken by
  progress toward the next), and the gap to the rep above is stated **in the
  metric of the prize YOU are chasing** — the number they can act on today.
  The row above is phrased as a target ("18 more sales to pass Jordan"), the
  row below as a threat ("1 sale behind you"); the first version said "they are
  up on prizes" about someone you are TIED with.

### The club hero at laptop width (Decision 8, Jan 2027)

The last Decision 8 item. Per the design: *"The clubs become a hero with the
ladder laid out left to right — seven rungs, the cleared ones ticked, the
current one ringed, the prize-bearing ones flagged with their icon. That is the
one thing a phone cannot draw, and it lets a rep read their whole year in a
line."*

- **IT READS SMALLEST-FIRST, WHICH IS THE OPPOSITE OF THE LIST BELOW IT, AND
  BOTH ARE DELIBERATE.** Vertically the big prizes go on top, per Keaton's call
  on the locker ("smaller prizes on bottom and they scroll up to see the bigger
  items"); horizontally, left-to-right IS the climb, so the top of the ladder
  belongs on the right. `clubLadderView` returns biggest-first, so the rail
  reverses it. **Do not "fix" one to match the other** — pinned, and
  mutation-checked by making the rail read biggest-first.
- **THREE STATES, THREE SHAPES — not three shades of one.** Cleared is FILLED
  and ticked; the rung being chased is a 3px ring over a gold wash; a rung that
  merely pays is a 1px outline. The first version gave the last two the SAME
  2px gold border, so "you're chasing this" and "this one pays" rendered
  identically — the hue-alone failure the gold seal had to learn, one card
  over. Caught by measuring the pips, not by looking (`0px/gold` ·
  `3px/gold-wash` · `1px/transparent`).
- **The connector sits UNDER the pips, not between them**, so each rung keeps a
  fixed-width column and the names below line up. A bar drawn between pips
  makes every column a different size.
- **Contest tiles go THREE across at `lg`, not four.** Four at 1024 leaves each
  tile ~240px, which is where the prize line and the date badge start competing
  for one row; three gives ~330px (measured 435px at 1440).
- **The call-out inbox becomes one bar with its buttons inline at `xl`** — one
  short question does not need three stacked rows.
- **NO PHOTO WAS ADDED, and that is a deliberate omission.** The design also
  said "the photo sits to the left of it rather than banding across the top".
  Clubs have no photo: 7j added only `prize` (a string) to an `app_settings`
  ladder row, and 067's photos belong to prize-LOCKER tiers. Inventing one
  would need an editor, a size cap and a place to put ~8KB per rung, none of
  which was asked for. Say so rather than quietly shipping a gap.
- `xl` (1280), not `lg`, and additive: below it the tile is exactly what it
  was — rail absent, vertical list intact. Seven rungs across a 390px screen is
  the failure that guards against.
- 6 of the 20 assertions in `test/comp-builder-rail.test.mjs` cover this, plus
  30 browser assertions at 390 / 768 / 1024 / 1280 / 1440 / 1920 — the rungs on
  one row, left-to-right **measured by `getBoundingClientRect`**, smallest-first
  by their amounts, the tick only on a cleared rung, three distinct pip states,
  and nothing clipped anywhere. Mutation-checked four ways.
- **Two probe faults, both of which read as code faults.** `li.querySelector('svg')`
  also catches the **Gift icon** on a prize-bearing rung, so the first run
  reported every rung as ticked — the tick lives inside the PIP. And the JSX
  comment placed as the first thing inside `callouts.map(c => ( … ))` is a
  parse error for the same reason it is inside `{cond && ( … )}`: two
  expressions. **Put the comment above the map.**

### Roster changes reach live competitions (`src/utils/compRoster.js`)

Per Keaton: "if a rep is deactivated, they should be removed from any
competition" and "if a new rep is added, ask me if i should add them to any
active competitions and let me select active competitions to add them to."

- **ONLY CONTESTS THAT HAVE NOT FINISHED.** Editing a finished competition's
  entrants rewrites its standings and with them who won it, months later. That
  is a deliberate narrowing of "any competition" and the reason this is one
  shared module rather than two inline filters. A deactivated rep's deals still
  count everywhere else — never filter aggregates by `active`.
- **This REVERSES part of the revamp's builder rule.** The editor still keeps
  someone **already picked** listed whatever their account says (dropping them
  would rewrite a finished standing on save); what changed is that deactivating
  now actively pulls them out of LIVE contests at that moment.
- Entrants live in `participant_ids` (individual; team/team_avg list HEADS) and
  in `sides[].rep_ids`/`team_ids` (squads). `company` type derives its entrants
  from the roster by role, so there is nothing to add to or remove from — and a
  squad is only offered on create when there is ONE side, because with several
  there is no obvious one and that choice belongs in the contest editor.
- The prompt is a **`pickDialog`** — a new multi-select kind added to
  `src/lib/dialog.js`, because a confirm cannot ask "which of these" and
  `choiceDialog` is one-of-N. It resolves an ARRAY of keys, and **`[]` ("none
  of them") stays different from `null` ("backed out")**, the same distinction
  `promptDialog` draws between `''` and null. Nothing ticked is a real answer,
  so the confirm button is never disabled.
- **`insertUser` now does `.select()`** so the caller gets the new row back —
  the id is what the prompt needs, and without it the only way to find the
  person you just created is to guess by email.
- Verified in the browser: deactivating Stephen Long pulls him out of 2 running
  contests and the locker drops 8 → 7 entrants; creating a rep offers the 2
  live contests (the finished one is not offered), and ticking the locker lands
  them in it. **Demo mode keeps its data in module state, so a full page
  reload re-seeds it** — a browser test of a write must navigate IN-APP or it
  will watch its own change disappear.



## The company goal — one number, everyone (type `org`, Dec 2026)

Per Keaton: "We need to have 2 different kind of 'company wide' competitions.
The first is how we have it now, where everyone is individually and it tracks
their stats individually. The second is not based individually, but a number
we are trying to hit as an entire org… its not individuals trying to hit it,
its everyone working towards one goal."

**IT IS A TYPE, NOT A GOAL MODE** — the same split the prize locker section
spells out, applied the other way round. `type` answers WHO competes;
`goal_mode` answers HOW winning works. This changes WHO: there is exactly one
entrant and it is the company. So it composes with `target` and `locker` for
free and inherits rounds, the drill-down, Present mode, the image/table
exports and "Your spot" **without one of them being touched**. No migration:
`type` is already a free text column.

**It sits BESIDE the old `company` type, it does not replace it.** That one
still builds its entrants from the roster and ranks each person on their own
deals. Both labels now say which is which — "Company-wide — everyone ranked"
and "Company goal — everyone combined" — because two types that both start
with "Company" and behave oppositely is exactly how the wrong one gets picked.

- **THE TOTAL COUNTS EACH DEAL ONCE, AT FULL VALUE — no credit multiplier.**
  This is the one thing that would have been quietly wrong. `lead_bonus` pays
  the setter a full credit AND the closer a part share ON TOP (015), so one
  handed-over lead is worth 1.5 deals on an individual board. Applied to an
  org total that reports **more revenue than the company sold**, and the
  number has to match the Dashboard. `teamScore` already sidesteps this the
  same way, so `orgScore` follows that precedent rather than inventing a rule.
  Pinned, with the individual board as the control: the same deals summed
  per-person under `lead_bonus` DO exceed the real total.
  - `credit_mode` still narrows WHICH deals qualify, but only **`self_gen`**
    means anything here — at org level there is no team to be inside or
    outside of, so setter / closer / both all resolve to "everything sold".
  - **It does NOT read `setter_id`/`closer_id` to decide inclusion.** A job
    whose rep never matched the roster (060) still sold, so it still counts.
    Dropping it would put the card a deal below the Dashboard with nothing on
    screen explaining the gap.
- **THE CONTRIBUTORS ADD UP TO THE TOTAL, EXACTLY** (per Keaton: show who
  contributed). `orgContributors` is **owner-credited** via `saleOwnerId` —
  the setter, falling back to the closer — which is the only attribution where
  the rows sum to the figure they sit under. Per-person `personScore` can
  count one deal on two rows under a credit mode, and a list that disagrees
  with the number above it is worse than no list on a card whose entire
  subject is one shared figure. The card says the rule out loud.
  - **The consequence is deliberate**: a rep who only CLOSES other people's
    leads shows a small figure here. That is the honest answer to "whose deal
    is it", and the Dashboard's Total Revenue column is where a closer's
    involvement is credited.
  - **A ghost FOLDS INTO "Unassigned" for a non-admin, it is not dropped.**
    Their deals stay in the company total (that rule is everywhere), so
    removing the row would stop the list adding up for precisely the people
    who cannot see why. A deal nobody owns lands there too, named rather than
    silently missing.
- **EVERYONE IS IN IT.** `myEntryMatcher` returns true for any profile on an
  org contest, which is what puts it on every rep's "Your spot" strip and My
  Card — without that the contest everybody is working toward would be the one
  contest nobody's card mentioned.
- **A RACE IS NEVER OFFERED.** One entrant cannot race, so the modal's Goal
  list drops it and `changeType` moves an existing race to `target` on the
  way in. Pinned on the SOURCE rather than a rendered value: the point is the
  rule, not today's dropdown.
- **No board, so the card is the progress.** `OrgProgress` leads with the
  figure at TV size, the bar, the percentage, what is left and the pace;
  `Contributors` follows, top 5 with a toggle. Skipped for this type: the
  podium (needs three), the standings list, movement arrows (a field of one),
  and `LockerGrid` (a one-row table of the chain drawn above it). `MyLocker`
  STAYS — on a company ladder it is the company's own chain, which is the
  point. "Your spot" drops the rank: it read **"#1 of 1 — all of it"**, which
  is true and says nothing; it now reads "Everyone · $X · $Y to go, together".
- **Nothing to join or leave** — `compRoster` treats `org` like `company`, so
  deactivating or adding a rep neither adds nor removes an entrant.
- 17 engine assertions (`test/orgGoal.test.mjs`), each paired with a control
  so none passes vacuously, mutation-checked four ways: applying a credit
  multiplier to the total, dropping ownerless deals, crediting both setter and
  closer in the contributor list, and dropping a ghost's row instead of
  folding it each fail named tests. Browser pass builds one end to end (15
  assertions: the type is offered, race is not, no participant picker, the
  card renders, and **the 14 contributor rows on screen sum to the headline to
  the cent**), clean at 390 / 768 / 1280 / 1440 with no overflow, no clipped
  figures and no page errors.
- **The step-8 modal guard failed honestly and was regenerated only after
  proving the delta**: exactly two lines replaced by their extended versions,
  `handleSubmit` byte-identical, every named writer intact. A browser probe
  bug is worth recording too — `\d` written into a generated script became a
  literal backslash, so the expand click never fired and the on-screen sum
  "failed" against a collapsed top-5 list. The toggle was fine; the probe was
  not. **Check that a probe's selector matches before believing what it says
  about the code.**

## Competitions page revamp (Dec 2026)

Per Keaton, from a mockup he approved (https://claude.ai/artifact/4PMsZXZWQkHMkXkA84Pgmc):
"I dont like the active competition on the website really only takes up a small
part of the page. I feel like we can make it look more official and have more
hype!", plus "inactive reps show as users available to select for the
competition" and "the builder is fine, but its not as polished as I'd like when
making selections."

- **ONE LIVE CONTEST FILLS THE WIDTH.** The cause was a single class:
  `lg:grid-cols-2`, so a lone contest sat in a half-width cell of a 1400px
  page with the other half empty, and the biggest type on it was the 15px
  title. With several live, the grid stays and a **pin** (`tt_comps_featured`,
  per browser, display-only) chooses which one takes the full row. `wide` is a
  PROP on `CompetitionCard`, not a viewport check — the featured slot and the
  grid slot render the same component.
- **Four engine additions, all pure, all in `competition.js`:**
  - `compCountdown(comp, today)` → `{ kind: 'left'|'until', days }`. **`days: 0`
    is the LAST DAY, not "over"** — `competitionStatus` only ends a contest
    PAST `end_date`, so returning null there would blank the clock on the most
    urgent day there is. Every no-answer case is null, because 0 is a real
    answer. `dayDiff`/`shiftDay` parse the plain `date` strings with the local
    `(y, m, d)` constructor and `Math.round` the span (a DST boundary between
    two local midnights is 23 or 25 hours); `2027-02-31` is rejected rather
    than rolling into March.
  - `standingsMovement(comp, deals, users, opts, today, days = 7)` → Map of
    entrant id → `{ delta, prevRank, rank }`, `delta` being places GAINED.
    It re-runs the SAME engine with the window ended a week ago and diffs the
    two orders — **no new data and no migration.** Pass the DISPLAYED comp, so
    a round compares within itself.
    **RANKS ARE TIE-AWARE HERE, unlike `competitionStandings`,** which numbers
    rows 1..n for display. Equal scores must share a place or the arrows are
    fiction: on a board where eight people are still on $0, a strict snapshot
    sorts them by `participant_ids` order and reports movement between places
    nobody ever held. Three suppression rules keep it honest — no prior week
    inside the window, nobody had scored a week ago (else every entrant reads
    as having fallen from a tie at 1st), and the contest was already over by
    then. An entrant on a MANUAL score gets no arrow at all: an override
    states where they are now and has no last-week equivalent.
  - `compPace(comp, score, today)` → the projection if the rest of the window
    goes like the part already run, plus `paceUnlocked` on a locker and
    `onPace` on a target. Null when there is nothing to project (not started,
    or the last day, where the score IS the result). Shown ONLY on the
    viewer's own row and in Your spot.
  - `myEntryMatcher(comp, profileId, myTeamKey, managerId)` — **THE ONE RULE
    for "is this standings row mine."** It was three copies (the card, My
    Card's "contests you're in", and now the page's strip) and they had
    drifted: My Card's never matched a SQUAD side, so a rep in a grouped-teams
    contest was told they weren't in it. `myTeamKey` is the RESOLVED key
    (`teamKeyFor`); the legacy `team` type scores by raw `manager_id` and is
    matched that way.
- **`competitions.prize` (migration 064).** A contest's prize had nowhere to
  live: a locker could read its top rung and a round its own `prize`, but every
  plain race had the stake buried in the `rules` PARAGRAPH ("Highest revenue
  wins a steak dinner"), which cannot be read out of prose — so no contest said
  what it was for above the fold. One short nullable text column, rendered as
  the gold **stake band** under the name. `rules` stays the long-form terms.
  Deliberately free text, not a number: prizes here are days off, dinners, golf
  weekends and cash in any mix, and the only thing the page does with it is
  print it.
- **Podium.** Top three as an event, `sm` and up on the full-width card only.
  **MEASURED: at 320–430px three tiles across leave ~90px for money and clip
  "$27,700.00" (which needs 126px)** — a truncated number is worse than no
  number, so below `sm` the top three stay ordinary rows and the podium is a
  wide-screen flourish. All three scores are on screen either way (asserted at
  eight widths). An admin can still drill into them: a tile opens that
  entrant's real row underneath with `startOpen`, so nothing the list offers is
  lost up there. A podium is only drawn when there ARE three.
- **Tabs — Live / Past / Records** (`tt_comps_tab`, try/caught both ways). The
  Record Book is about half this page and used to sit UNDER every contest,
  three screens down. The old "Past competitions" collapse is gone; Past is a
  tab.
- **Your spot** — one row per LIVE contest the viewer is actually in, above the
  boards: rank out of the field, movement, score, prizes, what they are
  chasing, pace. A rep opens this page to ask one thing, and on a target
  contest the top of the board is the people who have already won, so they
  were scrolling to find themselves. **A zero gap reads "level with X", never
  "$0.00 behind X"** — which is what it said for every rep in the first week of
  every contest.
- **Present mode** — a full-screen live board for a meeting (Esc closes, type
  scales down past 12 entrants). The copy-image button already existed for
  pasting standings into Canva; a PNG is a snapshot of a moment, and this is
  the same board still updating while you talk over it. Everyone gets it, not
  just admins. It always shows the contest's OVERALL board, never whichever
  round a card was left on.
  **It is the expand-arrows ICON in the row actions, not a labelled button**
  (per Keaton: "more subtle but still available and obvious"). It shipped as
  a `SecondaryButton` reading "Present" stacked above the icon row, which made
  it the loudest thing in the header after the contest's own name. Non-admins
  get the icon row too, holding only this one.
- **THE TRAILING FIGURES ARE MEASURED COLUMNS** (per Keaton: "I like symmetry…
  the stats on the right hand side arent in alignment… i want those to be in
  line"). Laid out by content, "1 deal · $6,768.88" and "0.5 deals ·
  $1,997.68" start at a different x on every row, so nothing down the board
  lines up. Three separate causes, all fixed together:
  - the score span was auto-width, so its LEFT edge moved with its own text;
  - the bar, the movement arrow and the drill chevron were each rendered
    CONDITIONALLY, so a row missing one shifted everything after it. Every
    slot is now always rendered once its card uses it at all (`showBar` /
    `showMove` are decided per card, not per row), empty where a row has
    nothing;
  - the `manual` and `🎉 Earned` badges are variable-width and only on some
    rows, so they moved ABOVE the columns, into the flexible name area.
  `scoreParts(e, comp)` is the ONE rule for the two figures and feeds both the
  renderer and the measurement, so a column can never be sized from a string
  the row does not print. The export card (the image that goes into Canva)
  uses the same helpers at its own sizes.
- **MEASURE A TABULAR-NUMS CELL THROUGH THE REAL LAYOUT, NOT
  `canvas.measureText`.** This is a genuine exception to the Payroll status
  column's approach, and it bit: canvas has no `font-variant-numeric`, so it
  reports PROPORTIONAL digit widths while these cells render `tabular-nums`,
  whose digits are wider. `· $10,400.00` measured 79px, rendered 82, and
  clipped the last glyph at every window size — caught by the overflow pass,
  not by eye. `probeWidth` uses a hidden span carrying the cell's own classes,
  which cannot drift from the cell; it clears its own text after measuring so
  nothing stray sits in the document. Payroll's canvas measurement is still
  fine there because status labels are WORDS, not digits.
- **The widths are a `minWidth`, never a fixed `width`.** If a web font lands
  after the measurement, or a value turns out a pixel wider than probed, the
  cell grows and that one row sits slightly out of line — recoverable. A fixed
  width would clip the figure instead, and a truncated number is worse than no
  number.
- **THE COLUMNS ARE LEFT-ALIGNED, not right** (per Keaton, on the first
  attempt: "still not balanced. the 0.5 deals and 1 deal dont start in the same
  place"). A fixed-width RIGHT-aligned column lines up the BOX while the text
  inside still begins wherever its own length puts it — measured on the live
  revenue card, three rows started at x 699, 707 and 736 inside one aligned
  column. On a deals contest neither end matches either, because "1 deal" and
  "0.5 deals" differ in the number AND the word. Left-aligned, every figure
  starts on one x and the "· $…" beside it does too.
- **MEASURE THE GLYPHS, NOT THE BOX.** The first version of this test asserted
  `getBoundingClientRect().left` on the score SPAN — which is the column, so it
  reported one x and passed while the text inside was visibly ragged. That is
  how a wrong fix shipped with a green test. The test now takes a `Range` over
  the span's contents, which gives the ink, and it SKIPS a card whose figures
  are all the same length rather than banking a pass that proves nothing
  (equal-length strings line up under any alignment). Mutation-checked:
  restoring `text-right` makes the revenue card report three different x.
- **The builder (`CompetitionModal`):**
  - **DEACTIVATED PEOPLE ARE NO LONGER OFFERED.** The three pick lists filtered
    on role and the ghost rule and never looked at `active`, so every new
    contest listed everyone who had ever been on the roster — Jack Darrah and
    Axcel Fragoso among them, both long gone and both already in
    `feed_non_reps` for the same reason. Two deliberate exceptions, because the
    flag is about who can be ADDED: someone **already picked** stays listed
    whatever their account says (they competed — dropping them from the editor
    would rewrite a finished standing on the next save), and `showGone` lists
    them on request, named rather than silent ("3 deactivated people are not
    listed · Show them anyway"). **FLEX and AWAY reps (062) stay selectable**
    and are tagged: they still sell, so they are a real choice.
  - Searchable, **grouped by CURRENT team with "Add all N"**, and the picks
    render as removable chips above the list — "6 selected" was the only
    feedback, so checking your picks meant scrolling back through 26 rows
    looking for ticks. Grouping is by `teamKeyFor`, not date-effective:
    the picker is choosing people, and team history belongs to scoring.
  - The Team-Average roster chips are UNCHANGED — they list deactivated
    earners tagged `· deactivated` on purpose, because those people are in the
    divisor until ticked out (047).
- Verified: **19 engine assertions** (`test/compRevamp.test.mjs`),
  mutation-checked six ways — strict instead of tie-aware ranking, a contest
  ending today reading as over, pace not counting today, and each branch of
  `myEntryMatcher` (squads, team_avg exclusions, the raw-manager_id team rule)
  each fail named tests. Plus **45 browser assertions** (tabs and their
  persistence, the pin taking a title from 15px to 30px and drawing three
  podium tiles, the countdown, the stake band, the ladder, Present opening and
  closing on Esc, the picker's search/groups/chips, a rep seeing Your spot with
  a rank and no admin controls) and **54 more across eight widths** (320–1920)
  for clipping, near-black text, sideways scroll and the podium's phone
  fallback.
- **Known, pre-existing, not fixed here:** at 320px the page scrolls sideways
  by 29px. That is the shared layout, not this page — `/dashboard` is 69px over
  and `/deals` 49px at the same width, both untouched. 320px is simply not a
  width this app holds anywhere.

Fixed in passing, same session, same fault class as the People-chart badges:
**`chip()` in `Payroll.jsx` and `tag()` in the since-deleted `RequiresAudit.jsx`
appended a hex
alpha suffix to a `var()`** — `1px solid var(--warn)66` — which is invalid CSS,
so the browser dropped the whole declaration. EVERY caller of both passes a
variable, so the deduction-status chips and the audit tags had been rendering
as bare coloured text with no border. Measured at `borderTopWidth: 0px` before
and `1px` after. `color-mix(in srgb, <color> 40%, transparent)` takes a
`var()`; 40% is what `66` meant. The `${color}66` uses in `Leads.jsx` and the
competition status chip are fine — those colours are real hexes from
`app_settings` / module constants.

## Competition standings list EVERYONE

Per Keaton: "show me everyone's scores for the competition, not just the
people that earned it." The card used to render `standings.slice(0, 5)` behind
a "Show all N" link — and on a TARGET contest the top of the board is exactly
the people who already earned it, so the card read as a list of winners with
everybody else invisible. `CompetitionCard`'s `open` now defaults to **true**
and the toggle collapses ("Show top 5 only") instead of expanding.
`competitionStandings` always returned every entrant including zero scores —
the truncation was purely the card's, and the export image was already full.

## Records & big moments (`src/utils/records.js`)

All-time bests computed straight from deals — no storage, no manual entry.
`buildRecordBook(deals, { users, isAdmin, dataStartDate, todayISO })` →
company records (biggest revenue month/week/day + most deals month/week/day)
rep records (biggest rep month/week/day, most deals rep month/week/day,
biggest single deal — owner-credited via `saleOwnerId`, ghost holders
admin-only), and — when `teamCtx` ({usersById, heads, changesByProfile}) is
passed — TEAM records (same six, date-effective via `teamOfSale`, Unassigned
excluded). Rep/team records use `pickEntityRecord` (maps keyed
`entityId|periodKey`) so they carry best/prev/current + watch/new status like
company ones;
`personalBests(deals, repId, …)` → one rep's own bests.
**The Record Book card has TWO copy buttons** (per Keaton, for a Canva
slideshow). **Copy image** is the one to reach for: `toBlob` from
`html-to-image` snapshots the card itself at `pixelRatio: 2` and puts a PNG on
the clipboard, so the slide gets the colours and the 🔥 record-watch chips
exactly as rendered — the same approach the competition cards on this page
already use, falling back to a download where clipboard images are refused.
The button row carries `data-no-export` and the snapshot `filter` drops it,
or the card would photograph its own buttons. **Copy table** is the editable
alternative: the whole book as ONE table — `Record · Value · Who · When` with
section bands for Company / Rep / Team, plus a **`Right now`** column carrying
the live chip text, added ONLY when something is actually in progress so a
quiet month does not paste a column of blanks. That column was missing from
the first version and Keaton caught it — a record being beaten right now is
the most slide-worthy thing on the card, and a table that drops it is lying by
omission. It builds a SECOND book with
`isAdmin: false` purely for the export, so the engine's own ghost rule applies
(records.js drops a ghost's deals from the rep buckets entirely, and the
next-best non-ghost holds the record) — a ghost never rides along even for an
admin who sees them on screen, same as the Dashboard leaderboard's copy.
**Rich copy goes through `src/lib/clipboard.js`** (`copyTable` /
`buildTableHtml` / `buildTableText`) — the ONE rule, shared by the Record Book,
the Dashboard's rep leaderboard and its drill table. It writes `text/html` AND
`text/plain` via `ClipboardItem` so the paste lands as a real table in Canva /
Sheets / Docs instead of one run-on line; plain text alone was the old bug.
A row of `{ section: 'Label' }` renders as a full-width band, which is how one
table carries several groups without spending a column naming them. Values are
escaped, so a name containing `<` or `&` can never inject markup. Records come from
COMPLETED periods only; the current period rides along as `status: 'watch'`
(≥85% of best) or `'new'` (beating it).
**A live chip NAMES WHO IS CHASING IT** (per Keaton: "this shows there's a new
record but doesn't say by who"). The name above the chip is the CURRENT
HOLDER, who is frequently NOT the one beating it — a real demo case reads
"Jared Aguilar's Team, August 2026 · 🔥 NEW RECORD — Conner Ipsen's Team,
$22,900.00 in progress", and without the second name that chip looks like
Jared. `pickEntityRecord` already resolved the running period's leader as
`current.holderName`; the tile and the Copy-table "Right now" column just
weren't printing it. COMPANY records stay unnamed on purpose — the holder is
the company. The Dashboard's record-moment banners already named the chaser
(`m.who`), which is why the two surfaces disagreed. Canceled excluded; sale dates before
`dataStartDate` excluded. **PERSONAL BESTS IN PLAY** (`personalBestWatch` in records.js, rendered as the
bottom section of the Record Book card) answers a DIFFERENT question from the
`reps` block above it (per Keaton: "highlight who's having a break out
performance and on cusp of setting a personal record or did"). The rep records
are company-wide — "biggest rep month ever" — so one name holds each line and
the same two or three people hold all of them forever. This measures every rep
against **their own** history, so someone who will never top the company board
still surfaces the month they beat themselves.
- **THE TIMEFRAME IS SELECTABLE — week | month | quarter, stepped back**
  (per Keaton: "I want to see last months results but also would want to see
  weekly, quarterly"). Five days into a month almost nobody is near their
  best, so the live view is emptiest exactly when you want to review the
  month that just ended. `PB_PERIODS` / `pbPeriodKey(period, todayISO,
  offset)` / `pbPeriodLabel` are exported; week, month and quarter keys all
  sort LEXICALLY (`2026-Q3`, `2026-09`, week-start dates), which is what lets
  "periods before this one" be a plain string compare.
  **The control sits on THIS section only** (per Keaton: "i dont want a
  timeframe on all the records, just for the rep section"). The tiles above
  are all-time bests by definition — narrowing "biggest rep month ever" to
  one month just yields that month's top rep, which the Dashboard already
  does properly, with sorting and a copy button.
- **THE MARK IS THEIR BEST *BEFORE* THE VIEWED PERIOD, never their best
  overall.** "Did they set a personal record in September" has to mean "was
  it their best up to then" — measuring September against an October that
  beat it would retract a record they genuinely set, and the list would
  rewrite its own history every month. For the CURRENT period the two rules
  are identical, since nothing later exists.
- **A rep needs a PRIOR period to beat**, or a new hire's first month reads
  as an all-time personal record on day one — the same guard the Dashboard's
  record banners get from requiring `prev`.
- **ONE ROW PER REP**, the stronger of revenue and deals for the chosen
  period: a `new` always outranks a `watch`, then the higher share of their
  own mark. Someone topping both is one story, not two, and printing both
  would bury everyone else.
- **A COUNT NEEDS A MARK WORTH BEATING — `deals` is skipped when the prior
  best is under 2.** Percentage thresholds go degenerate on small integers:
  against a best of 1 deal, any period with a deal sits at 100% and reads
  "matched their best" — every rep, every month, forever. Revenue has no
  floor, since a revenue tie is already impossible.
- **The section renders whenever there is ANY rep history, not just when the
  chosen period has rows.** Gating on the rows unmounted the whole section
  the moment you picked an empty period — taking the control that got you
  there with it, with no way back (hit live: switching to Quarter). The
  empty state names the period instead.
- **A TIE IS NOT A RECORD.** `pickRecord` only returns `'new'` on a strict
  `>`, so matching your best is a `watch` — it read "🔥 100% of 1 deal",
  which looks like an achievement. It now says "matched 1 deal · September
  2026", and only a real `new` gets the flame; a watch row gets a plain `↑`
  (the 📈 emoji fell back to a box glyph in some fonts, and this card gets
  screenshotted into slides).
- The mark being chased is ALWAYS printed beside the figure — "a personal
  best" means nothing without the number it beat.
- Ghost rule as everywhere: hidden from non-admins, and the export builds a
  second `isAdmin: false` list (`sharePb`) so a ghost never leaves the
  building even for an admin who sees them on screen.
- It rides in the Copy-table export as its own section band, **named with
  the period** (`Personal bests in play · September 2026`) — a snapshot of
  one timeframe has to say which. The period pills and stepper arrows carry
  `data-no-export`, so Copy image drops them but KEEPS the period label,
  which is the context a slide needs.

Surfaces: **Competitions page** bottom = the
"📖 Record Book" card (company tiles gold, rep tiles teal, live watch/new
chips); **My Card** = a "Your best ever" row + a flame nudge when the
current month is within 80% of (or beating) the rep's best; **Dashboard** =
gold record-moment banners for COMPANY, TEAM, and REP records (in-progress
records + records set in the last 7 days, `prev` required so a first-ever
period never banners; company → team → rep priority, max 3 shown; dismissals
stick per record+period in `tt_rec_dismissed` localStorage).

## My Card — the rep's own page (`src/pages/Home.jsx`, route `/home`)

**Renamed from "Home" and rebuilt** (per Keaton, from an approved phone-width
mockup): nav label **My Card**, short label **Card**, lucide **`Contact`**
icon (0.378 has no `IdCard`), and it is now the **DEFAULT LANDING SPOT** —
`/` and a fresh login both redirect to `/home`. **The ROUTE stays `/home`** so
every existing link, bookmark and redirect keeps working; only the label moved.
The product already called it "My card" in the admin dropdown and on the Share
button, so the name was already half-adopted.

Drawn at phone size on purpose — reps are in the field. On a laptop the same
single column just gets wider.

**It renders ONE ROW of `repActivity` (`src/utils/repActivity.js`), the same
engine as the Leads "By rep" board.** That is the whole point: set / ran /
closed / leads can never disagree between the two pages. `repActivity` gained
`revenue` (owner-credited) and `leadRevenue` (baseline of deals the rep CLOSED
for another setter) for this; **never sum those two columns across people** — a
deal whose setter and closer are both on one team would count twice.
`Appts set` and `Run %` did not exist on this page before: it only had
self-gen ESTIMATES (set AND ran by the same person), never the set → ran
funnel.

- **Hero = Revenue sold + commission + TWO ranks.** `Revenue sold` =
  `revenue + leadRevenue` (per Keaton: "hero stays as revenue sold").
- **TWO COMPANY RANKS, EACH NAMING ITS OWN UNIT** (per Keaton: "can we have a
  rank for self-gen rev + total rev?"). One rank under a "Revenue sold"
  headline was ambiguous: ranked on owner revenue, the "$X to pass <name>"
  line sat directly beneath a figure that meant something else — two
  definitions in one box, the exact fault the Dashboard/Performance merge
  exists to prevent. Naming both is the fix, and each row carries its own
  rank AND its own gap in its own unit:
  **`Revenue sold`** (= the leaderboard's `Total Revenue`) and **`Self-gen`**
  (= owner-credited `revenue`, the site's one definition of revenue
  everywhere else). **THE TWO BOARDS HAVE DIFFERENT POPULATIONS and that is
  correct** — a pure closer with no owned deals is on the sold board and not
  on the self-gen one, so the denominators differ ("#1 / 8 Revenue sold ·
  #2 / 6 Self-gen" is a real demo case). A deal counts ONCE per person on
  either board, so neither double-counts a self-gen.
- **RANK IS OWNER-CREDITED, not `setter_id`.** It used to build its board from
  `setter_id === me`, which matched neither `act.revenue` on the same card nor
  the Dashboard leaderboard — a deal with no setter recorded made the two
  pages report different ranks for the same rep. The drill-down lists
  owner-credited deals for the same reason.
- **A HAIRLINE SEAM MARKS WHERE APPOINTMENTS STOP AND DEALS START** (`Seam`
  in Home.jsx). Left of it the figures are APPOINTMENTS from RepCard, right
  of it SIGNED DEALS from the site — two systems in one row, and with nothing
  marking the join Keaton read "10 Ran" as ten sales on his own card within
  minutes of the page going live. Same hairline the Leads by-rep board
  already uses, so the two pages show the split alike. **The labels carry the
  unit too** — `Appts set` · `Appts ran` · `Deals closed` — because a 1px
  line vanishes in a screenshot, and this card gets screenshotted. Two other
  shapes were mocked: divider alone, and a caption over each half (rejected —
  it costs a line on every card and is exactly what Keaton had removed from
  the Leads board for being noisy).
  **`Appts ran` is the SET COHORT**: of the appointments they BOOKED in
  range, how many have happened, INCLUDING any another rep sat (asserted:
  "caleb: set one, sat none, ran 1"). Bare "Ran" said neither the unit nor
  that. Keaton kept the group heading "Self Gens" knowing it is looser here
  than the Dashboard leaderboard's `Self-Gen` (set AND closed by one person)
  — the labels carry the precision instead.
- **A TRUNCATED NUMBER IS WORSE THAN NO NUMBER, and the layout must make it
  impossible.** Four equal cells across a 430px phone left ~90px for money and
  clipped `$35,334` to **"$35,3…"** on Keaton's phone — which reads as a real,
  smaller figure. `StatRow` now stacks the two halves on a phone and **turns
  the seam HORIZONTAL**, so each cell gets ~half the screen and the split
  lands exactly where it means something: appointments above, deals below.
  One row with a vertical seam returns at `md`. Each half's flex-grow is its
  CELL COUNT, so a half holding two stats gets twice the width of one holding
  one. The Leads card also carried an **empty fourth `flex-1` spacer** to pad
  itself out to Self Gens' width — that is what handed a quarter of the row to
  nothing and squeezed Revenue until it clipped; never add a filler cell to
  make two cards line up.
  Proved by a stress pass, not by eye: every value element in both cards, on
  all 23 cards, at 320 / 360 / 390 / 430 / 768 / 1400 px, measured
  `scrollWidth <= clientWidth` **both as rendered and with `$1,234,567`
  forced in** — a card that fits this month's numbers can still clip next
  month's.
- **`Stat` is `self-start`, because a stretched `<button>` VERTICALLY CENTRES
  its own content.** Revenue has no rate sub-line, so it stretched to its
  taller neighbours and its text was centred — putting the label 7px below
  every other label in the row. Found by measuring `getBoundingClientRect`,
  not by looking.
- **A COUNT IS NEVER COLOURED BY ITS RATE.** `Deals closed` used to render
  the COUNT in `rateColor(closeRate)`, so a rep with a 10% close rate got an
  orange `1` — the number read as an error when it is just a count, and the
  verdict belongs to the rate under it (Keaton: "why is the deals # orange?").
  `Stat` takes `subColor`; the rate line is coloured, the count stays plain.
- **Self Gens group**: Appts set · Appts ran (+Run %) · Deals closed
  (+Closing %) · Revenue. **Leads group**: Appts ran · Deals closed (+%) ·
  Revenue — and the group is
  **removed from the DOM entirely when the rep has neither a lead ran nor a
  lead close** (per Keaton: "so it doesn't take up space"), never a row of
  dashes. Note it is gated on `leadsRan > 0 || leadsClosed > 0`, not on
  `leadsRan` alone: the appointment feed is incomplete, so a rep can have 0
  leads ran and 2 lead closes worth real money (a live demo case), and hiding
  that would delete revenue from their card.
- Every rate blanks above 100% (`rateOrNull`) — appointments come from
  RepCard, deals from the site, so a rep can close with no appointment
  logged. Never cap it at 100%.
- **GOALS ARE THE REAL `personal_goals` ROWS, EDITED IN PLACE.** Tapping a
  target swaps it for an input (Enter or blur saves, Esc cancels — Esc sets a
  ref first, because unmounting the input fires its own blur and the cancel
  would otherwise save the value it was cancelling). The upsert writes the
  WHOLE row, so one field's save carries the other two forward. No "Change"
  button (per Keaton). Admins edit anyone's; a rep edits their own.
  This REPLACES Home's old auto-target ("trailing 3-month average +10%") —
  a second, invisible definition of a goal that the Goals page knew nothing
  about.
  **The goal block always tracks the CURRENT week and month, never the month
  picker**, via `repProduction` on `currentPeriods`. A goal is a live
  commitment; measuring August's production against this month's target would
  put two periods in one card. Each row names its period, and a note appears
  when an older month is selected.
- **REMOVED, deliberately**: the momentum strip (win streak + last sale), the
  combined-earnings tiles (Commission + Avg Deal — commission moved into the
  hero), the auto-pace block, the per-stat tag lines and the estimate-goal
  streak (all per Keaton), and **door knocks**. My Card was the LAST surface
  rendering doors, and it read them from a THIRD source — RepCard's own
  `/api/repcard/leaderboard`, matched to reps BY NAME — while the Dashboard
  shows none and the rest of the site reads `field_activity`. The ingest, the
  table and the rollup trigger are untouched, so bringing doors back is
  re-adding a fetch; **do NOT reintroduce the name-matched leaderboard call**.
- **The 🔥 Personal best badge rides INLINE beside the "Revenue sold" label**,
  never `absolute top-3 right-3`. Commission now occupies the hero's top
  right, and the absolutely-positioned badge printed straight on top of the
  figure at laptop width (Keaton hit it live). It describes the revenue, so
  it belongs next to that label, where it cannot collide with anything.
- **"VIEW ANOTHER CARD" USES `PersonPicker`, NOT A NATIVE `<select>`** — the
  same type-to-search control the DealModal uses, now EXPORTED from
  DealModal.jsx rather than copied (per Keaton: "the drop down… is very
  cheap. the pop up expands too far, especially on the website from a
  computer, and there's no search filter"). A 23-person roster in a native
  select opens a list most of the height of a laptop screen with no way to
  filter it. The panel is capped at 208px and scrolls. **There is no "My
  card" sentinel option**: the picker's value is `viewId || profile.id`, so
  it always names who you are looking at, and picking YOURSELF is your own
  card (`setViewId(id === profile.id ? null : id)`). An X beside it clears
  back. Ghosts keep their "(ghost)" tag, as the old select showed; the
  control is admin-only so nobody else sees it.
- **A GOAL WITH NO TARGET GETS A REAL BUTTON — "◎ Set a goal"** (per Keaton:
  "'set one' also feels cheap… more obvious its for setting a goal"). The
  old dashed-underline "set one" read as a scrap of a sentence, not a
  control. A target that EXISTS stays inline-editable, now with a small
  pencil beside it instead of a dashed underline. The production figure
  stays visible either way (`$10,600 · [Set a goal]`) — a row showing only a
  button hides what the rep has actually done. The "tap a target to change
  it" hint went with the change: it existed to explain the underline idiom
  that real buttons replaced.
- **The drill-down titles carry NO tagline** — "Self gens", "Leads",
  "Commission", never "Self gens — the deals you own" (per Keaton: "we dont
  need an explanation"). The panel's own sub-line already prints the month,
  the count and the total.
- `ROLE_LABEL` spells the acronym: Tailwind's `capitalize` rendered the vp
  role as "Vp".
- The header sub-line is the rep's **team name** (`teamLabel`), falling back
  to their role.
- **Option 2 (a role-aware admin worklist at the same route) was mocked and
  KILLED** (per Keaton: "No need for option 2"). One page, one face, every
  role. Do not rebuild it.
- **The DEAL-SIDE figures were audited against an independent recompute**
  (`revenue sold`, self-gen closed/revenue, leads closed/revenue, both ranks,
  the Leads-group gate, and commission with no double-count): 160 figures
  across all 22 demo cards, every one matching rules written from scratch
  against the raw rows rather than through `repActivity`. **Demo's lead store
  starts EMPTY (`_leads = []` in db.js), so the appointment side cannot be
  exercised there** — `Appts set` and `Ran` read 0 on every demo card. Those
  definitions are pinned by `test/repActivity.test.mjs` instead.
- **`Ran` under "Self Gens" is the SET COHORT: of the appointments they
  BOOKED in range, how many have happened — including ones ANOTHER rep sat**
  (asserted: "caleb: set one, sat none, ran 1"). So the group heading uses
  "self gen" more loosely than the Dashboard leaderboard does, where
  `Self-Gen` means set AND closed by one person. Keep that in mind before
  adding anything else to this card that leans on the word.
- Verified by a BROWSER pass, not just a build (27 assertions): the default
  landing, the nav rename, every section present, the removed blocks absent,
  both ranks on one card, the Leads group actually hiding, inline goal editing
  saving and re-rendering, the month picker, all 23 cards via view-as with no
  crash, and `getComputedStyle` on every leaf node to prove nothing renders
  near-black on a dark background (the contrast bug from the By-rep board).

## Dashboard — the ONE reporting page (`src/pages/Dashboard.jsx`)

**The Performance page was MERGED INTO the Dashboard** (per Keaton, from an
approved clickable prototype) and DELETED; `/performance` is a redirect to
`/dashboard` and its nav slot is gone. Do not re-create it.

WHY, because it is the whole point: the two pages answered the same question
with **two vocabularies that disagreed**. "Set" meant DEALS on the Dashboard
and APPOINTMENTS on Performance. "Revenue" meant everything-a-rep-touched on
the Dashboard and owner-credited-only on Performance — so the same rep, same
month, showed two different revenue figures and BOTH were right. A note in
this file warned about the unit mismatch, which fixed nothing. One page cannot
hold two definitions of "Revenue"; they would sit next to each other. **Never
split company reporting across two pages again.**

Thirteen blocks over two pages became EIGHT on one, because the overlap was the
biggest part of both: the Dashboard's Rep Leaderboard, its Team Breakdown and
Performance's per-team rep tables were all the same table drawn three times.

**The scope model (`src/utils/scorecard.js`, pure — the ONE rule for "who am I
looking at").** One page, five nodes: **company → team → rep**, or **company →
office → team → rep** (an office can also drill straight to reps). The scope
bar is a breadcrumb trail; clicking a table row
scopes the WHOLE page (records, tiles, goal, funnel, drill table, weekly,
annual trend), not just the table. It rides in the URL as `?scope=team:<id>`
via `scopeToParam`/`scopeFromParam`, so a team lead can be sent a link that
opens on their own team. A scope that no longer resolves (a team with no sales
in range, a rep who left) falls back to company rather than rendering empty.
- **TEAM INSIDE AN OFFICE (`office-team`)** — per Keaton: "how do I filter by
  team while viewing office stats? I click on Tucson, but can't filter from
  there." The two axes never crossed: an office drilled straight to a flat rep
  list, and a team at company level mixed every office together. Inside an
  office the `Break down by` pills now offer **Teams | Reps** (Teams is the
  default — you already chose Offices to get here, so the question is who
  inside it), and a team row drills to `Company › Tucson › Conner's Team`.
  - It keys as **`<officeKey>|<teamKey>`** (`officeTeamKey` /
    `splitOfficeTeam`, split at the LAST `|` since a team key is a uuid or
    `unassigned`), because neither half identifies the node alone.
  - `buildPerformance` builds it: each office carries a `teams` Map shaped
    exactly like the top-level one (totals + reps), surfaced as
    `office.teamRows`. Revenue/deals land on the OWNER's team; commission
    follows each rep's own share to that rep's team, so a closer from another
    team keeps their share on their own row — the same rules as the
    company-level breakdown, which is why **an office's team rows always sum
    back to the office total** (asserted: deals, revenue, commission,
    selfGen, and rep rows to each team).
  - **DEAL FIGURES ONLY, and `showFunnel` is false**, inherited from the
    office for the same reason: appointments carry no office.
  - **A team appears under every office it sold in**, with that office's
    deals — the same asymmetry reps already had. So Tucson's "Conner's Team"
    plus Phoenix's is NOT Conner's total; the company-level Teams view is
    where that lives.
  - **`node.fullTitle`** (`"<team> · <office>"`) is used anywhere the name
    travels away from the breadcrumb — the copied table's section row, the
    leaderboard header, the goal card — because "Jared Aguilar's Team" over
    Phoenix-only numbers is exactly the two-numbers-for-one-name trap this
    page exists to prevent. The breadcrumb keeps the bare `title`.
  - **No goal, and it must not borrow one**: a rep's target is their whole
    month across every office, so summing member goals here would measure
    Tucson against a company-wide number. `resolveScopeGoal` returns null and
    the card falls back to its labelled "Auto: 3-month avg" like rep scope.
  - The sub-label reads "N reps **here**", not the bare "N reps" the
    company-level team rows use for roster count — inside an office it can
    only mean "worked in this office".
  - `officeGroup` is a SEPARATE state from `groupBy`: they share the value
    `'team'` but mean different things, and clicking into an office from the
    Offices view would otherwise land on a grouping that level does not have.
- **A SHARED `?scope=` LINK ONLY WORKS BECAUSE THE STALE-SCOPE RESET WAITS FOR
  `loading`.** `buildPerformance` always returns an object, so on the first
  render — before the deals arrive — every scope resolved to null, the reset
  fired, and `?scope` was wiped from the URL. That silently broke EVERY shared
  scope link, the documented "send a team lead their own team" feature
  included; it was found while testing the office-team link and fixed by
  guarding the effect on `loading`. Do not drop that guard.
- `buildPerformance` (perfSummary.js) still computes EVERYTHING — org, offices
  and teams with rep rows. `pickScope` only SELECTS the node; nothing here
  recomputes a metric. `applyScopeFilters` in the page is the chokepoint that
  makes the non-table blocks follow the scope.
- `resolveScopeGoal` resolves the target per level — **and since Decision 5
  GOALS FLOW DOWN, not up** (see "Goals flow down" below): company + office
  from `monthly_goals` (migration 053, office `''` = company); a TEAM from its
  own `rep_goals` scope `'team'` row, falling back to its SHARE of the company
  goal; **a REP from nowhere**. Company, office and team goals are editable
  here (`canEditThisGoal` gates who).
- **Offices are a GROUPING, not a separate block** — the old two tall by-office
  cards are gone; `Break down by: Teams | Offices` re-groups the same table
  with the same columns, and the total row proves the offices sum to the
  company, which the side-by-side cards never showed. Inside an office the
  same pills offer `Teams | Reps` — see the office-team note above.
- **`showFunnel` is FALSE at office scope**, and says why on the page. Office is
  a property of the DEAL; doors and appointments are keyed by RepCard to a rep
  and a DAY with no office on them. A rep who sells in two offices has one pile
  of knocks belonging to neither. Do not invent an attribution for this.
- **A rep can appear under SEVERAL offices** with the deals they sold in each —
  the deliberate asymmetry with teams, where a rep belongs to exactly one
  (date-effective). Office rep rows therefore carry DEAL figures only.
- **THE FUNNEL'S LAST STEP IS THE DEAL COUNT, never the CRM's "sold"
  disposition** (per Keaton: "guys don't always update their leads, so there
  will always be a discrepancy — just go off our actual sales numbers"). The
  engine's `sold` field and `closeRate` are GONE; `dealCloseRate` is deals ÷
  appointments ran, blanked above 100% like the other cross-source rates.
  Sold therefore equals the Deals tile on purpose — one number per thing. This
  applies at every scope, since it is one engine. **The Leads page keeps the
  CRM's own outcome** ("Sold at Appt", labelled "outcome, not a deal record"),
  which is right there: that page IS the appointment records.
- **DOOR KNOCKS ARE NOT SHOWN ANYWHERE** (per Keaton — RepCard's own door
  count never reconciled with ours and the number was not worth chasing).
  Removed: the Doors funnel tile, the Doors table column, the doors-per-day
  floor, and the Dashboard's `fetchFieldActivity` call (it passes
  `activity: []`). **The FEED STILL RECORDS THEM** — `/api/field/ingest`,
  `routeCrmEvents`'s knock branch, `field_knocks`, `field_activity` and the
  rollup trigger are all untouched, so nothing is lost and switching it back
  on is re-adding the fetch and the tiles. **DO NOT "finish the job" by making
  the router stop recognising knocks**: a knock it does not classify falls
  through to the endpoint it arrived at and becomes a junk "Not Home"
  APPOINTMENT — the exact bug `routeCrmEvents` was built to fix. The Settings
  panel is retitled "recorded, not shown" and says so.
- **EVERY COMMISSION FIGURE ON THIS PAGE IS NET** (per Keaton: "everything on
  the dashboard tab should be net"). `dealAmounts` subtracts the deduction
  (manual `deduction_amount` + financing dealer fee) from whoever absorbs it
  BEFORE returning `setter`/`closer`, and a stored `*_amount` is already net,
  so `repCommission` — which every Dashboard commission reads, from the KPI
  tile to the drill table to the leaderboard — is net of deductions and
  includes any rep bonus. Checked, not assumed. Two things that are NOT in it,
  both deliberate:
  - **Overrides.** The Commissions tile is `repCommission` = setter + closer
    only, matching the Deals tab and the leaderboard. It is rep pay, not the
    company's total commission cost (that is `repCommission + overrides`).
  - **Deduction-ledger debts** (migration 050 — a deduction logged AFTER the
    job paid out). Those live in `payroll_adjustments` and must never touch
    `deals.deduction_amount`, so they cannot reach `dealAmounts`; they come
    off the pay run, not the deal.
  The Commissions tile's caption used to read **"Total price − baseline"**,
  which is the GROSS rep pool — it described a number the tile does not show
  and was wrong by the deduction on every deal carrying one ($650 across the
  demo set alone). It now reads "Setter + closer, after deductions", and Avg
  Comm % says "Of baseline, after deductions". **Never caption a figure with a
  formula the engine does not use.**
- **Trend arrows on the drill table** (per Keaton): a small ▲/▼ percentage
  under Revenue and Deals on every child row AND the total row, against the
  same window of the previous period — `getPreviousRange`, so a part-month
  range compares to the SAME DAY COUNT of the month before, not to all of it.
  `Delta` renders "new" when there is no prior figure, "flat" under 0.5%, and
  caps at "999+". This needed `prev` on REP rows, which `buildPerformance` was
  computing (`prv.teams.get(k).reps`) but not surfacing; office rep rows get
  it the same way.
- **Conversion rates ride UNDER the count they describe** (per Keaton, "a
  little nod"), never as their own columns. In the TABLE: `showRate` under
  **Set**, `dealCloseRate` under **Ran**. On the FUNNEL CARD every tile shows
  the step INTO the next one, so none is left blank — **Set** "N% have run"
  (`showRate`, the cohort), **Ran** "N% closed" (`dealCloseRate` = deals ÷
  ran), **Sold** "N% of set" (`setCloseRate` = deals ÷ set, the whole funnel).
  Ran was briefly blank because only two conversions existed for three tiles;
  adding `setCloseRate` fixed it. All three take the >100% blank rule.
- **PAST DUE, NO OUTCOME** (`stats.pastDue`): an appointment whose time has
  passed while the CRM never sent a disposition. It counts as neither ran nor
  cancelled, so it silently drags Ran down — the Appointments card names the
  number and links to `/leads?missing=info`, which is where it can be cleared.
  It reuses `ranPast` from `leadGaps.js` (now exported) so the Dashboard and
  the Leads "Needs attention" filter can never drift apart. Counted on the day
  it was MEANT to run and credited to whoever SET it, so it follows the scope.
  `nowISO` is a full timestamp threaded into `accumulate` — never a sliced
  day, or anything later today reads as overdue.
- **APPOINTMENT ACTIVITY COUNTS AS ACTIVITY IN THE TEAM BREAKDOWN — and
  deliberately NOT on the leaderboard.** `teamRepRows` in Dashboard.jsx (the
  company-level team row that expands in place) filtered on
  `deals || leadCloses || revenue || commission`, which is DEAL-side only, so
  a rep whose whole contribution in range was appointments **vanished from
  their own team's breakdown**. Found by a test run, not by eye: Jared
  Aguilar's team row read **"3 reps" and listed two** — the missing one being
  the LEAD, who had sat 2 appointments and closed none. His row renders
  `0% · 0 of 2 held`, which is precisely what a manager opens that table for,
  and the **drill table at team scope was already listing him**, so two views
  of one team disagreed. The filter now also keeps `set`, `ran` and `closes`.
  - **The fields were ADDED, not swapped**: a rep with revenue and no logged
    appointment must not drop out in exchange (pinned by its own test, since
    swapping reads as a fix and passes the first assertion).
  - **`assigned` is deliberately left out.** An appointment handed to someone
    that has not run yet puts nothing in any column — Set is the setter's, and
    the Close ratio reads "nothing held" — so it would add a row of noughts,
    which is the noise the filter exists to remove.
  - **THE LEADERBOARD'S FILTER IS THE SAME EXPRESSION AND MUST STAY DEAL-SIDE.**
    `leaderboard()` in `utils/scorecard.js:353` reads identically to what this
    was, and merging the two into one shared rule is the obvious tidy-up and
    is WRONG: every leaderboard column is deal-side (Revenue, Total Revenue,
    Set **Deals**, Self-Gen, Leads Closed, Commission), so an appointment-only
    rep would render as noughts there. One expression, two different
    questions. `test/breakdown-activity.test.mjs` exists to stop that merge —
    5 assertions, mutation-checked three ways (reverting the breakdown,
    swapping instead of adding, and giving the leaderboard the appointment
    fields each fail named tests). Browser pass run against the unfixed build
    first (8/13, the five rows-and-count assertions failing) then the fix
    (13/13), with the leaderboard asserted at 15 rows either way.
  - The **"N reps" sub-label still will not always equal the rows listed**, and
    that part is not a bug: it is the counted HEADCOUNT (062), so a flex or
    away rep shows with their numbers while not being counted. Jordan's team
    reads 4 and can list 6. Do not "fix" that by changing either number.
  - `utils/scorecard.js` now imports `./team.js` / `./commission.js` **with
    extensions** so the chain resolves under bare node for the new test — the
    same reason `estimates.js`, `needsReview.js` and `dealAudit7.js` already
    do.
- **THE REP LEADERBOARD IS BACK**, full width, directly under the drill
  table (per Keaton: "there is no standing leaderboard any more, so at a
  glance I don't have a way to see individuals' performance… I copy and paste
  that leaderboard specifically into another meeting I run"). The merge
  dropped it because the drill table lists reps — but only AFTER you pick a
  team, and at company level it lists TEAMS, so individuals were invisible
  until you clicked. `leaderboard(perf, scope, { isAdmin })` in scorecard.js
  ranks every rep INSIDE the current scope by revenue.
  - Columns: `# · Rep · Revenue (+▲▼) · Total Revenue · Set Deals ·
    Self-Gen · Leads Closed · Commission`. **Every header is SORTABLE**
    (`sortLeaderboard` in scorecard.js, `SortTh` in the page) — tap to rank
    by it, tap again to flip; revenue breaks every tie. Default is revenue
    desc.
  - **TWO revenue columns, deliberately.** `Revenue` is owner-credited (the
    deals they OWN — the site's one definition everywhere else). `Total
    Revenue` adds the baseline of deals they CLOSED for another setter
    (`totalRevenue = revenue + leadRevenue`). Without it a pure closer reads
    $0 revenue while having closed six deals — per Keaton, "closers who are
    closing leads can see the total revenue they're involved in". A self-gen
    counts ONCE.
    **It renders as ONE COMBINED FIGURE — no "+$X closed" sub-line** (per
    Keaton, Dec 8 2026: "i dont like how it displays self gen rev + leads
    closed rev. I'd like the column to be just one number of the two combined
    since we already have a column for self gen deals"). The sub-line showed
    the `leadRevenue` half under the total on every row where the two differed
    — which re-stated a PART of the number directly beneath it, in the one
    column whose whole job is to be the WHOLE. The breakdown is still fully
    readable across the row: `Revenue` is the owner-credited half, and
    **Set Deals · Self-Gen · Leads Closed** already partition where it came
    from, which is the "we already have a column" he means. Removed in BOTH
    places — the desktop cell and the phone expander, which rendered it as
    `(+$X closed)` inline. The Copy-table export never carried it, so the
    three surfaces now agree.
    **Total Revenue is a PER-PERSON figure: never sum it across a team**, as a
    deal whose setter AND closer are both on that team would count twice.
    That is why the leaderboard has no total row and the drill table does not
    carry this column.
    The column is `text-right` and every cell is a pure money figure, so the
    RIGHT edges align (decimal alignment) and a varying left edge is correct —
    **the opposite of the Competitions board**, whose cells mix words and
    numbers ("1 deal" vs "0.5 deals") and therefore align LEFT. Don't carry
    that fix over to here.
  - **THE "DEALS" COLUMN IS GONE — the three counts are a flat partition**
    (per Keaton: "i get confused looking at deals, self gens, leads closed.
    the deals section specifically is what messes with me"). The layout was
    **Deals · Self-Gen · Lead Closes**, which put three numbers at TWO
    levels in one header row: `Deals` was a TOTAL, `Self-Gen` was a slice
    *inside* it, and `Lead Closes` sat *outside* it — and nothing on screen
    said which was which. So "Deals 7 · Lead Closes 19" read as though the 7
    were wrong, and a pure setter read "6 · 0 · 0" as though he had done
    nothing. It is now **Set Deals · Self-Gen · Leads Closed**: three
    exclusive states, every deal in exactly one, nothing nested.
    `Set Deals = setForOthers` (already on the engine as `deals − selfGen`,
    previously computed but not displayed). Four alternatives were mocked —
    two columns with the split as a sub-line, a Total/Self-Gen/Handed-off
    band, and a Deals/Total-Deals pair mirroring the revenue columns —
    and Keaton picked the flat partition.
    **This REVERSES the earlier "Set (passed) was removed as redundant"
    decision**, which argued the column was pure arithmetic (`Deals −
    Self-Gen`). It is arithmetic, and that was the wrong trade: keeping the
    total and dropping a part is what created the two-level header. A
    header band over the grouped columns was tried in the mockup and failed
    for the same reason — Keaton read "Total" as "all of it" with 19 sitting
    beside it, which is the original bug one column over.
    The label is **"Set Deals", never bare "Set"**: the funnel on this same
    page uses "Set" for APPOINTMENTS. That constraint still stands.
  - `selfGen` is on the engine (a deal with no distinct closer counts, since
    the owner closed it — and a setter-less deal is a self-gen because
    `saleOwnerId` fell back to the closer); `setForOthers` = `deals −
    selfGen` is the **Set Deals** column. `deals` itself is still on every
    row and still drives the drill table, the "has activity" filter and the
    row merge — it is just no longer a COLUMN on the leaderboard.
  - At COMPANY scope a rep who MOVED TEAMS mid-range has a row under each
    team (deliberate — it makes team totals sum). A leaderboard is about the
    PERSON, so `leaderboard` merges those rows and labels the team "Moved
    teams". Every other scope already isolates one team or office.
  - **Copy table** writes `text/html` AND `text/plain` via `ClipboardItem`, so
    it pastes as a FORMATTED table into Canva / Sheets / Docs — that is the
    point of the button, not a convenience. Ghost reps are dropped from the
    EXPORT even for an admin who sees them on screen: it leaves the building.
  - Rows are clickable and drill to that rep. Anyone with no activity in the
    window is filtered out; a setter who handed everything off still appears,
    because they own those deals.
- **Six columns by default** (Revenue, Deals, Avg deal, Markup, Commission,
  Goal); `+ Appointments` adds Set/Ran — NOT Sold, which would
  print the Deals column twice. The old table was
  thirteen, always, at 11px with two-line headers and the rates hidden as
  sub-lines — the layout admitting in a comment that it carried too much.
- The **weekly goal block renders at COMPANY SCOPE ONLY**: `weekly_goal` is one
  company-wide setting, so at team scope the bar would be that team's revenue
  against the company's target — precise-looking and meaningless.
- **Advanced stats page (`/advanced`, `src/pages/AdvancedStats.jsx`, Garrison,
  Nov 14 2026)**, reached from the "Advanced stats" button in the breakdown
  header. Four doors: Setters (revenue closed from their sets · doors · appts
  set · sets closed %), Closers (revenue of deals they closed · appts ran ·
  closed · close rate = closed ÷ assigned · avg markup · commission), Teams
  (team totals, expand to people), Individual (PersonPicker). A person's page
  shows the setter group, the closer group, or both (by `sales_role`; unset =
  both; there is no 'both' role since 066), then EVERY appointment involving them in range with status,
  disposition and notes (tap to open), then their deals. Everything comes
  from `buildPerformance` (new `closesRevenue` / `closeMarkupPct`) and
  `repActivity`, so it cannot disagree with the Dashboard. **Doors are back on
  this page only**, read from `field_activity` and labelled as the feed's
  count — Keaton's note that RepCard's own door total never reconciled still
  stands, which is why the Dashboard proper does not show them. Demo mode
  carries `DEMO_FIELD_ACTIVITY` so the setter view has doors to show.
- **Breakdown table columns are Revenue · Deals · Set · Close ratio · Markup ·
  Commission · Goal** (Garrison, Nov 14 2026). The "Appointments" box and the
  "+ Appointments" toggle are GONE; only its past-due warning line survives.
  `Set` = every RepCard calendar appointment with a day and time, booked in
  range, any outcome, with **the SHOW RATE as its sub-line** ("4 ran · 67%").
  **`Close ratio` ALWAYS divides by appointments that were actually HELD** —
  one meaning down the whole table and on Advanced stats. A CLOSER or BOTH
  reads deals they closed ÷ appointments they SAT (`closes` / `ran`); a
  SETTER, a TEAM, an OFFICE and the COMPANY read deals owned ÷ **the
  appointments THEY BOOKED that happened** (`heldCloseRate` = `deals` /
  `setRan`); unset falls back to the setter view if they set anything. The
  sub-line always names the denominator ("1 of 2 held").
  **THE SETTER / GROUP DENOMINATOR IS `setRan`, NOT `set`** (per Keaton,
  Dec 11 2026, on a team row reading "11% · 12 of 106 set": "The team has
  closed 12 deals but has not run 106 appointments"). **This is the Nov 30
  closer fix below, applied one path over, where it was missed** — `set`
  counts every appointment booked at ANY outcome, so it carried both of the
  faults that fix removed: a cancel or no-show (a SETTING and confirmation
  problem) crushed the rate, and an appointment still in the FUTURE inside
  the range counted as a miss before it had happened. `setRan` is that SAME
  population NARROWED to the ones that ran, never a different one.
  - **It must be `setRan`, NOT `ran`.** The numerator is owner-credited
    (setter-first), so the denominator has to be setter-credited too. `ran`
    credits whoever SAT the appointment, which at team level mixes in another
    team's leads our closers sat and drops our own leads they sat — the
    two-populations-in-one-rate trap. Asserted: a pure closer has `ran` 2 and
    `setRan` 0, and reads blank rather than 0%.
  - **The show rate was NOT deleted, it MOVED to the column it describes.**
    `showRate` had no surface at all after the Nov 14 column cut, so the only
    place a no-show appeared was by quietly dragging the close ratio down —
    which is how a team came to read 11% off 106 appointments it never ran.
    Changing the denominator without printing this would have lost the fact
    rather than relocating it.
  - **Expect MORE BLANKS, and that is correct.** The denominator shrinks, so
    deals > held is now common and the rate blanks above 100% (same rule, and
    the same accepted consequence, as the closer fix). The sub-line still
    prints the raw counts ("7 of 4 held"), so a blank rate never costs the
    numbers behind it. Never cap it at 100%.
  - **THERE IS NO `deals ÷ set` RATE LEFT ANYWHERE — the engine field is
    GONE.** The first pass kept `setCloseRate` and let it keep driving
    Advanced stats' **"Sets closed"**, on the argument that the label named
    its own denominator ("67% of 3 set") and so was at least honest. Keaton
    reported it the next day — "its still showing the closing rate out of
    sets, not ran" — and he was right: **a no-show must not count against a
    closing rate ANYWHERE, however the denominator is labelled.** That was
    the SAME bug reported a SECOND time, which is why the field was deleted
    rather than left for a third surface to pick up. Setting quality has its
    own number, `showRate` (booked → held), which is where no-shows belong.
  - Pinned by 6 tests in `test/perf-close-ratio.test.mjs`, mutation-checked
    four ways: reverting the denominator to `set` fails 2 named tests,
    swapping in `ran` fails 3, and **re-adding the booked rate at all fails
    the rule guard** — which greps `src/` for the two CODE shapes it could
    return as (`.setCloseRate` or `setCloseRate:`) rather than the bare word,
    so the comments explaining its removal don't trip it. A value test only
    pins the surfaces that exist today; this pins the rule.
  **THE CLOSER DENOMINATOR IS `ran`, NOT `assigned`** (per Keaton, Nov 30
  2026: "the close rate should be based on appointments that were actually
  held, not just assigned to them. If the appointment didnt run that doesnt
  hurt the close rate"). It shipped as `assigned` — every calendar
  appointment handed to them at ANY outcome — which halved the figure for
  anyone carrying no-shows: Jordan Bagwell read **19 of 86 assigned (22%)**
  having sat 44, a true rate of **43%**. A cancel or a no-show is a SETTING
  and confirmation problem, not a closing one. `ran` credits the same person
  as `assigned` (closer on the appointment, else the setter) and is simply
  the subset that happened, so this narrows one population rather than
  swapping in another. **`assigned` STAYS on the row** — it is the show-rate
  context under Appts ran ("44 · of 86 assigned"), which is where the
  no-shows belong, and the `closers` list still uses it to decide who had
  anything handed to them at all.
  Two consequences, both correct and both deliberate:
  - **The rate can now exceed 100% and BLANK**, because `closes` are DEALS
    from the site while `ran` are APPOINTMENTS from the CRM and a rep can
    close with no appointment logged — the same cross-source rule as
    `dealCloseRate`. Against `assigned` that was rare; against `ran` it is
    not. Never cap it at 100%.
  - **A closer with nothing held reads "—", never 0%.** `rateOrNull` returns
    null on a zero denominator, so someone whose only appointments are still
    scheduled no longer reads as closing nothing.
  It also fixed a second fault for free: `assigned` counted appointments
  still in the FUTURE inside the range, so on **All Time** (the one preset
  whose end is unbounded) every booking not yet sat counted against the
  closer. `ran` cannot include one.
  Mutation-checked: reverting the denominator alone turns the pinned closer
  from 50% back to 33% and the blank back into 0%, failing two named tests. Avg deal left the table;
  the Avg Deal Size KPI tile stays. Pinned by test/perf-close-ratio.test.mjs.
  Demo mode now carries 12 appointments (`DEMO_LEADS`) so the columns show.
- **`profiles.sales_role`** (migration 061, Nov 14 2026; narrowed by **066**,
  Dec 15 2026): **`setter` | `closer` | NULL**, set in the Add/Edit person
  form, shown as a tag on the Admin roster and after the team name on My Card,
  and the Dashboard leaderboard's All / Setters / Closers pills filter on it
  (NULL only under All). Mostly DISPLAY AND FILTER ONLY — deal credit,
  overrides, payroll and permissions all still come from each deal's
  setter_id / closer_id. Seeded from Garrison's roster by display name, NULL
  rows only. Not stored on the person before 061: the site could not say what
  a rep's job was.
  - **THERE IS NO `both`** (per Keaton: "we dont need the 'both.' just need
    setters and closers. Closers also set so theres no need for both to
    exist"). 066 moves everyone on it to `closer` and narrows the CHECK.
  - **IT WAS NEVER ONLY A LABEL, which is why removing it fixed a live bug.**
    The Close ratio picks its DENOMINATOR from this column, and the two pages
    that render that column each decided it with their OWN expression:
    the Dashboard's `closeRatio` read `role === 'closer' || role === 'both'`
    → the CLOSER view (closes ÷ ran); Advanced stats read
    `isCloser(role) && !isSetter(role)`, which is FALSE for `both` → the
    SETTER view (deals ÷ setRan). **So one person's Close ratio read two
    different numbers on two screens** — reproduced in the browser on JC
    Correa: `dash 100% vs adv 50%`. `both` was the ONLY value they differed
    on; `setter` and `closer` already resolved the same way under both. That
    is why deleting it fixed the disagreement instead of moving it.
  - **`closeRatioSide(role, stats)` in `src/utils/salesRole.js` is now the ONE
    rule**, called by both pages, so they cannot drift apart again. A GROUP
    (team / office / company) never calls it — a group is always the setting
    unit, and that stays a `!isPerson` branch in each page. **`TEAM_COLS` on
    Advanced stats therefore has a Close ratio that reads no role at all, and
    that is correct** (a first test asserted every column called "Close ratio"
    was role-aware and failed on good code).
  - `salesRole(v)` reads a stale `'both'` — a browser holding pre-066 data, a
    row written before the migration ran — as **UNSET**, not as its old self.
    So it falls through to the unset rule, which both pages share.
  - **A closer DOES set; that is WHY the third value was redundant.** But
    `isSetterRole('closer')` is false, because listing every closer under the
    "Setters" pill would leave it selecting the whole roster, which is no
    filter. The two buckets are exclusive.
  - **Nothing moved on the Dashboard**: it already treated `both` as a closer,
    so every figure there is unchanged. On **Advanced stats** an ex-`both`
    person's Close ratio DOES change — to the one the Dashboard has been
    showing all along.
  - **IT ALSO TOOK THEIR SETTING NUMBERS AWAY, WHICH WAS NOT INTENDED AND IS
    NOW UNDONE** (Keaton, the same day, after the migration ran: "i didnt want
    any stats to change for anyone. So make sure the site reads it just how we
    had it before"). Two gates on Advanced stats read `isSetterRole`, which is
    FALSE for a closer, so an ex-`both` person silently lost their **"As a
    setter" panel** and **dropped off the Setters list**. Nothing warned; the
    panel simply stopped rendering. The column that told them from a pure
    closer is gone, so **the work itself is what identifies them now** — two
    predicates in `src/utils/salesRole.js`, deliberately different:
    - **`showsSetterPanel(role, stats)`** — the individual page. True when the
      panel would have something in it: `set`, `doors`, **`deals` or
      `revenue`**. The last two matter because **the appointment feed is
      incomplete**, so a rep can own deals with no appointment ever logged;
      gating on appointments alone would have gone on hiding their revenue,
      which is the same silent hiding, one step smaller.
    - **`listsAsSetter(role, stats)`** — the Setters tab. Deliberately
      NARROWER: a booked appointment or a knocked door, never an owned deal.
      A deal with no setter recorded credits its CLOSER (`saleOwnerId`), so
      counting deals here would list every closer and the tab would stop being
      a list of setters.
    - **NEITHER IS `isSetterRole`**, which answers a third question — who the
      Dashboard's **Setters FILTER PILL** selects — and has to stay exclusive
      to the two roles or the pill picks the whole roster. Verified in the
      browser: JC Correa and Casey Lederman appear on Advanced stats' Setters
      list and are still absent from the pill, which shows exactly the five
      declared setters.
    - **Restoring the panel does NOT move the Close ratio.** The denominator
      stays `closeRatioSide`'s; dragging it back is what re-creates the
      two-screens-disagree bug 066 removed.
    - A closer with nothing at all still gets no panel — a block of noughts is
      not a restoration, it is noise.
    - 8 more assertions in `test/salesRole.test.mjs` (19 total), each paired
      with a nobody-qualifies control so none can pass vacuously;
      mutation-checked five ways — a predicate that is always true, the panel
      back on the role alone, the panel ignoring owned deals, the list
      counting them, and the page reverted — each fail named tests. Browser
      pass **run against the unfixed build first** (9/15, the six setter-side
      assertions failing) then the fix (15/15), plus 12 on the Dashboard
      pills. **Three of those probe failures were the probe's own fault** and
      each is a trap worth remembering: the view doors are buttons whose text
      STARTS with the name (the rest is the card's description, so equality
      never matches); `PersonPicker`'s options fire on **`onMouseDown`**, which
      a DOM `.click()` does not dispatch — drive them with a real mouse click;
      and the leaderboard's **first cell is the rank**, so the name is the
      SECOND `td`. An earlier version of the pill test also passed two
      assertions VACUOUSLY, reading an empty name list — it now asserts the
      board is populated and that Setters genuinely narrows it.
  - 11 engine assertions for the narrowing itself (`test/salesRole.test.mjs`,
    now 19 with the restoration above), mutation-checked four
    ways: accepting `'both'` again, making a closer count as a setter, letting
    Advanced stats roll its own expression, and a demo user back on `'both'`
    each fail named tests. Two of those guards had to be SHARPENED after they
    passed a mutation — one checked only that `closeRatioSide` appeared in the
    file (the import line satisfied it) and one required the literal text
    `sales_role` beside `=== 'both'` (the real line says `role === 'both'`).
  - **The browser pass was checked against the UNFIXED code first** and caught
    the disagreement; against the fix, 15 rep rows match across both pages, 5
    with a real percentage. It also names the ex-`both` people it must cover,
    because the first version asked for "at least one" and silently compared
    one fewer when JC Correa's `BOTH` badge broke the name match.
- The **record-moments card defaults to COLLAPSED** (`tt_records_open`, 'on' to
  open). Six record types × company/team/rep means a dozen-plus can be live at
  once; expanded they filled the entire first screen before a single figure.
- **Records can be DISMISSED again** (Garrison, Nov 14 2026), per record (✕ on
  the row) or all at once ("Dismiss all" beside the header). Per browser, in
  `tt_rec_dismissed_v2`, keyed by the record id (scope + type + period being
  beaten) — so a dismissed record stays gone while THAT record keeps falling
  and a new one (new period, new type) reappears on its own. The card hides
  entirely when every live record is dismissed. #295 removed the old per-row ✕
  because a cap of three threw records away unseen; there is no cap now, so
  dismissing only hides what was actually shown. Display-only: nothing reads
  this store.
- **`perf_excluded_ids` WAS RETIRED with the page.** On Performance it removed
  a person's production from that page's totals, which was tolerable there and
  is not here — this page is the company's revenue number. `buildPerformance`
  still accepts `excludedIds`, but the Dashboard does NOT pass it. Hiding a job
  that should not count is `deals.hidden` (migration 052). `perf_default_team`
  and `perf_floors` survive and moved to **Admin → Settings** ("Dashboard:
  Red-Flag Floors").
- At **rep scope** the page shows that person's funnel plus the self-gen / lead
  split, and their deals in range (`repDeals`) with a link out to the Deals
  page for filtering and edits.
- `monthlySeries` / `weeklySeries` build the two charts from raw deals through
  `scopeFilter`, so the trend follows the scope rather than the date range.
  **The Annual Trend stays a Recharts line/area chart** (per Keaton).

Everything below is the ENGINE's behaviour (`src/utils/perfSummary.js`), which
the merge did not change — the attribution rules, the appointment definitions
and the gap tallies are all still exactly as written:

- **Appointment + attribution rules (unchanged by the merge).**
    **`sgRan` and `leadRan` are per-person CREDIT columns, NOT a partition of
  `ran`** — one appointment set by A and sat by B gives A a self-gen ran AND
  B a leads ran, so at org/team level the two can sum past `ran`. That is
  why the org funnel strip shows only Doors → Set → Ran → Sold: `ran`
  (appointments a person SAT) stays a true count, and mixing credit columns
  into a funnel would double-count. A pure setter reads Set 20 · Self-gen
  ran 15 (75%) · Leads ran 0. A pure closer reads Set 0 · Self-gen ran 0 ·
  Leads ran 40. Bonus: SG close % finally compares like with like, since
  both sides now follow the setter (deals they own ÷ their appointments that
  ran). NOTE `estimates.js` still defines a self-gen estimate as one the rep
  set AND ran, so the SG-estimate metric on My Card's goal block does not
  follow this rule — align it if that ever matters.
  **An appointment with NO SETTER recorded counts as a LEAD ran, never a
  self-gen** (per Keaton) — the old rule credited the runner, which showed a
  closer 10 self-gen ran against 3 set. Same rule in `estimates.js`
  (`leadEstimates`), so Goals/Home self-gen estimate counts follow. It is
  still a SET for the company and for the office named on the row: dropping
  it there undercounted Set and inflated the close ratio (`deals / setRan`).
  It is not credited to a rep. It lands on the Unassigned team row — not on
  `defaultTeamId` — so the team rows still add up to the company and a
  stranger's appointments never move a real team's rate. The engine lists
  the named ones on `gaps.unmatchedSetters` (the admin line on the
  Dashboard, and `/api/analyst/site/data-issues`). A name two profiles share
  still resolves to NEITHER. Matching itself is `rosterMatch.js`: RepCard
  user id, then email, then an alias, then the normalized name. Rows
  RepCard has deleted are `ignored` and drop out of every metric; likely
  duplicates (same customer, same minute, created seconds apart) are
  flagged and not auto-ignored. The Leads select still shows "feed: <name>"
  under an empty setter. The link goes to `/leads?missing=info`.
  **The Leads page has ONE "Missing info" filter** (per Keaton — not one per
  field), backed by `hasGap`/`gapReasons` in `src/utils/leadGaps.js`: no
  setter, OR it RAN with no closer recorded, OR its time has passed and the
  status is still `scheduled` (the CRM never sent an outcome, so it counts
  as neither ran nor cancelled anywhere). Deliberately NOT "any empty
  field" — a FUTURE appointment with no closer yet is normal, and flagging
  it would bury the real gaps. Each row states which gap(s) it has under the
  customer name, naming an unmatched setter. Any `?missing=…` value turns
  the filter on, so older `?missing=setter` links still work.
  **Names that are NOT field reps (`app_settings.feed_non_reps`, Admin →
  Settings → "Feed: Not Field Reps", exposed as `feedNonReps`).** The CRM
  names people who will never match a profile — INSIDE SALES (Josh Hilton)
  and reps who have LEFT (Jack Darrah, Axcel Fragoso) — so without this
  every one of their appointments reads as a missing setter forever and the
  worklist never empties. `nonRepSet(names)` / `isNonRep(name, set)` in
  `leadGaps.js` are the one rule: whole trimmed name, case-insensitive,
  NEVER a substring (which would make "Jack" swallow "Jackson"). Consumers:
  `hasGap`/`gapReasons`/`needsAttention` (4th arg) and `buildPerformance`
  (`nonRepNames`, which stops the `gaps` tally counting them).
  **It changes NO count** (per Keaton: "keep the appointment, drop Josh") —
  inside sales books it, a field rep runs it, and the field rep keeps that
  Leads-ran credit; the name just stops being a fixable gap. That makes it
  a DIFFERENT decision from the two neighbours it is easily confused with:
  `leads.ignored` drops the row from every count, and `perf_excluded_ids`
  hides a real PROFILE from the Performance page. A non-rep name still shows
  as "feed: <name>" under the empty select, but muted grey instead of amber.
  A non-rep setter does NOT excuse the other gaps — a past-due row with no
  outcome is still flagged.
  **The Leads page's "By rep" view (`src/utils/repActivity.js` +
  `components/RepActivityTable.jsx`).** This REVERSES the old "the Leads page
  carries no team/rep stat board" rule, per Keaton: "For a setter: how many
  appointments did they set, and how many ran / closed, and who ran those
  appointments and what was the outcome? For a closer: … how many leads they
  ran and for who and how many of those ran / closed." The Dashboard had every
  COUNT already and never said WHO — the counterparty is the whole point, and
  it belongs on the page that holds the appointment records.
  A `List | By rep` toggle swaps the day-grouped schedule for one row per rep;
  the KPI strip hides in By-rep so two sets of numbers (one of them the CRM's
  "Sold at Appt") are never on screen together. **BY REP IS THE DEFAULT** (per
  Keaton) and a switch is remembered per browser in `tt_leads_view`, the same
  way the Deals page remembers its page size — defaulting to it must not cost
  someone who wants the schedule a click on every visit. Reads and writes are
  both try/caught; the page renders correctly with no storage.
  - **FIVE STATS IN TWO GROUPS THAT DO NOT OVERLAP**, split by a rule:
    `Set → Ran → Closed` is what they BOOKED (one funnel, each a slice of the
    one before); `Leads Ran → Leads Closed` is someone else's lead they SAT.
    A self-gen lives only on the left, a lead they ran only on the right, so
    no column contains another. Four shapes were mocked and rejected before
    this one — a two-section card, a Ran column with "N were other reps'
    leads" as a sub-line, and `Leads Ran` nested inside `Ran`, which is the
    two-levels-in-one-header-row trap that already broke the Dashboard
    leaderboard. Don't reintroduce it.
  - **THE TWO SIDES COME FROM DIFFERENT SYSTEMS, deliberately.**
    `set`/`ran`/`leadsRan` are APPOINTMENTS from the CRM; `closed`/
    `leadsClosed` are SIGNED DEALS from the site (per Keaton: "deals should
    only count for actual signed deals… if outcomes number of deals differ,
    it goes with the site's data which is true"). That is also why every rate
    here can exceed 100% and must be allowed to BLANK — `rateOrNull`, the same
    rule as `perfSummary`. A rep who closed with no appointment logged reads
    "—", never a capped 100%. The per-appointment column is labelled
    **"RepCard outcome"** and shown as the rep left it, because
    `leads.deal_id` exists in the schema but NOTHING has ever written it:
    there is no link between an appointment and a deal, so the detail rows
    cannot sum to the Closed column and the gap is the honesty check.
  - **THE TEAM FILTER PICKS THE ROSTER, NOT THE APPOINTMENTS** (per Keaton:
    "if a closer ran a lead for another team, the closer stats would still
    show they ran a lead even if it was for a different team when i filter to
    the team he is on"). Date-effective via `teamOfSale` as of the RANGE END,
    the same rule the Dashboard leaderboard uses. Filtering the appointments
    first would move a closer onto the team whose lead they ran — the exact
    bug already fixed there. The other team is NAMED on the row (amber chip).
  - **THE SUMMARY COUNTS EACH APPOINTMENT AND EACH DEAL ONCE** (per Keaton: "a
    lead set and ran by different people is still just 1 appointment"). The
    column totals credit each PERSON, so an appointment with a setter and a
    closer lands on two rows; the distinct box underneath is the figure to
    quote as the group's own, and says why the columns add to more.
  - **A scheduled appointment with no closer reads "Set", never "Self-Gen".**
    `ranBy = closer_id || setter_id` falls back to the setter, so an unrun
    appointment looked self-generated. Found in the BROWSER, not by the unit
    tests — the role is display-only, and every count that uses `self` is
    already behind `ran`, so nothing was mis-counted. Regression test checked
    against the unfixed code first.
  - **EVERY PIECE OF TEXT IN `RepActivityTable` NAMES ITS OWN COLOUR.** The
    first version left `Stat`'s colour `undefined` when a column had no
    `tone`, so Rep / Set / Ran / Closed INHERITED — and nothing up the tree
    set a text colour, so they rendered `rgb(0,0,0)`, pure black on the dark
    page. Keaton hit it live ("the names are black. very hard to see"). It
    hid from me because the two columns that DID set a colour (Leads Ran
    violet, Closed teal) looked right, and I read a thumbnail screenshot as
    "fine" instead of checking `getComputedStyle` — which is the only
    evidence that settles a colour question. The panel root now carries
    `text-white` and `Stat` falls back to an explicit `FG`, belt and braces.
  - **`revenue` + `leadRevenue` ride on every row** (added for My Card, which
    renders one row of this engine): owner-credited baseline, and the
    baseline of deals the rep CLOSED for another setter. Baseline, never
    `job_price` (convention #1). They are PER-PERSON figures — summing both
    columns across a team double-counts a deal whose setter and closer are
    both on it.
  - 45 engine assertions (`test/repActivity.test.mjs`), mutation-checked:
    breaking the distinct count, the self-gen/lead separation, the rate
    blanking, the revenue side it lands on, or swapping `job_price` for
    `baseline_revenue` each fails a named test. Browser pass on view switching, the
    drill-down, and a cross-team lead surviving the team filter.
  - `src/utils/estimates.js` now imports `./dateRanges.js` with the
    extension so the chain resolves under bare node for tests — the same
    reason `needsReview.js` and `dealAudit7.js` already do.
  **Duplicates + `leads.ignored` (migration 049).** RepCard creates a NEW
  appointment record when one is REASSIGNED to another closer instead of
  updating the original, so the same doorstep arrives twice with two
  different `external_id`s — dedup can't help, both are genuine records to
  the feed (real case: "Eda", 6:30pm, 860132 → Jordan and 860191 → Stephen,
  52 minutes apart; six such pairs live). `duplicateIds` groups by
  source + lowercased customer + exact `appointment_at` (NOT address — a
  reassignment can reformat it), skips unnamed rows, and ignores... ignored
  ones, so ignoring one of a pair clears the flag on its survivor. The
  single **"Needs attention"** filter = `needsAttention` (a gap OR a
  duplicate, never an ignored row). An admin's **Ignore** button sets
  `ignored` — NOT `pinned`, which is a different decision (pinning freezes
  status/people against the feed). An ignored row stays visible but greyed
  and is skipped by `perfSummary`, `estimates.js` and the Leads KPIs/day
  counts. It is a FLAG, not a delete, because the feed is keyed on
  `(source, external_id)` and would recreate a deleted row on the next event;
  it survives because the feed only writes columns its payload supplied.
  NOTE the deliberate asymmetry with DEALS:
  `saleOwnerId` still falls back to the closer so no deal vanishes, so a
  setter-less deal is a self-gen DEAL while a setter-less appointment is a
  lead RAN) and **Results · Site** (**Self-gen deals** = the
  owner-credited deals, **SG close %** = self-gen deals ÷ self-gen ran,
  Lead closes, **Lead close %** = lead closes ÷ leads ran. **Both
  deal-over-appointment rates render BLANK when they would exceed 100%**
  (`rateOrNull`, per Keaton): DEALS come from the site (ArcSite sync) and
  APPOINTMENTS come from the CRM, and **a rep can close a sale without ever
  logging an appointment**, so some deals will always have no appointment
  behind them. A rate over 100% measures that gap, not performance — one row
  read "250% close". Never CAP it at 100% either: blank says "can't be read
  as a rate", a cap would lie. `showRate` needs no guard since `setRan`
  counts a subset of `set`. **Revenue** =
  self-gen (owner-credited) baseline, **Total revenue** = self-gen revenue +
  baseline of the deals the rep CLOSED for another setter (`leadRevenue`;
  a per-rep view — a team's Total revenue double-counts a deal whose setter
  and closer are both on it), Markup, Commission — admin/VP only). The
  three conversion rates come from the engine
  (`showRate`/`sgCloseRate`/`leadCloseRate` in `finish()`), muted in the
  table, and echo on the org funnel tiles. The "Field activity · RepCard" /
  "Results · Site" group labels were removed (per Keaton) — a thin divider
  still separates the two halves.
  **Default team + hidden people (per Keaton):** `buildPerformance` takes
  `defaultTeamId` (everything that would be Unassigned — no owner, owner on
  no team, reps with no team — is filed under that head; the section is
  tagged "includes unassigned" and never rendered as "Former team") and
  `excludedIds` (people who are not reps, e.g. Tanner Arnett: no row, AND
  their deals/appointments/knocks leave every total ON THIS PAGE, so org
  totals here can differ from the Dashboard by exactly their production;
  a lead close by an excluded closer is dropped but the setter keeps the
  deal). Stored as `app_settings.perf_default_team` (head id, '' = keep an
  Unassigned section) and `perf_excluded_ids` (ids), edited in the page's
  admin **Settings** panel (with the floors). Until saved, the page SEEDS
  them from the roster: default team = "Garrison Shaker" (else the active
  director), excluded = anyone named "Tanner Arnett". A saved value, even
  empty, always wins over the seed. The footer names both. First/last knock, field time and knock days were REMOVED
  from the table + mapper (per Keaton: RepCard's knock webhook carries only
  the knock; the engine still computes them and the DB keeps the columns).
  **Lead closes** = deals where the rep is the CLOSER and someone else set
  it — the setter keeps the deal (owner credit), the closer gets the lead
  close, like the Home card; never an extra deal. Head pinned first, then
  revenue desc; a Team total row.
  **Every rep row is attributed by date** — a rep who moved mid-range
  appears under EACH team with only that team's work ("Moved teams" note),
  so a team's total always equals the sum of its rows. Current members with
  nothing in range still get a zero row. Ghost rows hidden from non-admins.
- **Appointments: TWO DATES (per Keaton, migration 051).** A **SET counts on
  the day it was BOOKED** (`leads.set_at`, RepCard's `createdAt`); a **RAN /
  SOLD counts on the day the appointment HAPPENED** (`appointment_at`). Before
  051 everything keyed off the appointment day, so a rep who booked ten
  appointments on Tuesday for the following week showed zero Set on Tuesday.
  One range therefore answers two questions about two different sets of
  appointments — what was booked in it, and what ran in it. A row is kept when
  EITHER date lands in range (`setIn` / `ranIn` in `accumulate`) and each
  counter fires only for its own date. **`set_at` is null on everything the
  feed sent before 051, so it falls back to the appointment day** — no
  appointment ever drops out of a count. `LEAD_DEFAULTS` in server.js resolves
  it from `createdAt`/`created_at`/`dateCreated`/… with no admin mapping
  needed; a mapping still wins.
  **`showRate` is a COHORT rate** — of the appointments BOOKED in the range,
  how many have run, counted whenever they ran (`setRan / set`). The old
  `sgRan / set` compares two different date bases now and would be
  meaningless. It renders as the sub-line under **Set**, not under Self-gen
  ran, because it describes the Set cohort.
  **An appointment that RAN with nobody creditable still counts in the ORG
  funnel.** `ranBy = closer_id || setter_id`; when neither resolved the row
  used to `continue` before `org.ran`/`org.sold` were touched, so a real
  appointment that ran and sold was counted nowhere and the company funnel
  undercounted. It now increments the org (and `leadRan`) and is still
  reported in `gaps` for fixing.
- **Attribution rules** (engine header comment is canonical): deal count +
  revenue → owner (`saleOwnerId`) on the owner's team as of the sale date;
  **commission per rep = that rep's OWN share only** (`dealAmounts.setter` /
  `.closer`, never overrides), landing on each rep's own team — so team
  commission can differ from "commission on the team's deals". SET credits
  the setter on the day it was BOOKED (any status — a canceled appointment
  was still set); RAN = `RAN_STATUSES` on the APPOINTMENT day, credited to
  whoever ran it (the setter gets self-gen ran, a different sitter gets leads
  ran); SOLD = status `sold`, appointment day. Field activity credits `profile_id` on `activity_date`.
  Canceled deals never count. `apptDay` for appointment days (never a UTC
  slice).
- **Red flags** (`repFlags`): a figure below the admin floor turns red.
  Door floors (doors/day, knock days, field time) apply only once the TEAM
  has field activity in range — before the feed is wired every doors figure
  is 0 and flagging them all would be noise; set/ran floors always apply.
  Field columns show "—" for a rep with no activity rows while the feed is
  dark.
- **There is NO data-quality banner, and it has now been removed TWICE.**
  The first version said the same three things on every load and dominated the
  top of the page. It came back anyway as three amber lines under the goal card
  — past due with no outcome, appointments set by someone not on the roster,
  and likely duplicates — each linking to `/leads?missing=info`. Keaton killed
  it again on sight (Dec 16 2026, from his phone): **"i hate that. Remove those
  alerts from the dashboard"**. Removed with it: the three `<a>` blocks, the
  `apptIssues` memo that fed them, and the `likelyDuplicateGroups` / `apptDay` /
  `AlertCircle` imports that nothing else on the page used.
  - **Why it keeps coming back is the trap**: each line is individually TRUE and
    individually useful, so it always looks like an improvement. The objection
    is not accuracy, it is that **this page is the company's scoreboard** and a
    standing amber list sits above the numbers on every single load, whether or
    not anyone intends to act on it today. Three lines is worse than one, not
    better.
  - **The engine is untouched** — `buildPerformance` still returns `gaps`
    (`noSetter` / `noSetterRan` / `unmatchedSetter` / `unmatchedSetters`) and
    `unmatched`, and `stats.pastDue` is still computed. Nothing on the Dashboard
    renders them. Re-surfacing them is re-adding JSX, not re-deriving anything.
  - **Gaps belong where they can be ACTED ON**: the Leads page's "Needs
    attention" filter, which states the reason under each customer's name
    (`gapReasons` in `leadGaps.js` — the surviving "not on the roster" wording
    lives there and is correct), and the `feed_non_reps` list for names that
    will never match. `/api/analyst/site/data-issues` is the other reader.
  - **Do not re-add a banner to the Dashboard.** If a gap genuinely needs a
    home on this page, ask first — the answer has been no twice.
  - Proved by the BUNDLE, not the browser: the Dashboard chunk carried 3
    occurrences of those strings before and 0 after. **A browser assertion
    would have passed vacuously** — demo data produces no past-due appointment,
    no unmatched setter and no duplicate, so the lines never rendered there in
    the first place. The browser pass was kept only to show the page still
    renders with no errors at phone width.

## Field activity feed (door knocks, migration 048)

`field_activity` = ONE row per rep per ARIZONA day (`doors_knocked`,
`first_knock_at`/`last_knock_at`, `field_minutes` when the CRM reports time
in field, else derived last − first at display time; `rep_key` is a
GENERATED column = profile id else lowercased name so the day UNIQUE key
`(source, rep_key, activity_date)` works for unmatched reps too).
`field_knocks` = the raw per-door event log (UNIQUE `(source, external_id)`
so a re-fired webhook is a no-op) with an AFTER INSERT trigger
`field_knocks_rollup()` that upserts the rep's day row (doors +1, first/last
min/max; day = `knock_at AT TIME ZONE 'America/Phoenix'`).
- **ONE URL HANDLES BOTH FEEDS.** RepCard posts the SAME contact object for
  an appointment and for a door knock, and a vendor webhook usually points at
  one url — so a knock sent to `/api/leads/ingest` became a junk "Not Home"
  appointment and never reached Performance. `routeCrmEvents(rawBody,
  arrivedAt)` now CLASSIFIES every event and hands it to the right handler
  regardless of which endpoint it hit: an appointment time → leads, a knock
  flag / doors count / admin-mapped knock time → field activity, BOTH → both
  (a knock that booked an appointment is genuinely both), neither → the
  endpoint it arrived at. **A knock TIME alone is not a knock signal unless
  the admin explicitly mapped that field** — the default path reads RepCard's
  `createdAt`, which every contact carries, so trusting it would turn every
  appointment into a door knock. An explicit knock flag decides outright
  (truthy = knock, falsy = never a knock). The router records the payload +
  result under the feed(s) that actually handled the call, so the right
  Settings panel shows it.
- **Last result** (`lead_last_result` / `field_last_result` in app_settings,
  rendered under "Last received" in each feed panel): what the site DID with
  the last call — knocks recorded, appointments upserted, per-event lines
  (who, knock/day-summary/skipped + why, roster match), unmatched names, or
  the write error. The vendor's webhook screen never shows our response, so
  this is the only place to read it.
- **Ingest:** `POST /api/field/ingest` on `server.js`, same auth as the
  leads feed (`LEADS_INGEST_SECRET` / service key). Admin-mapped fields
  (`app_settings.field_activity_field_map`, Admin → Settings → "Field
  Activity Feed" — the same `FeedEditor` component as the lead feed; the
  last payload is stored as `field_last_payload`). People resolve by email
  then name via the shared `loadRosterResolver()`. A payload with a
  `doors_knocked` count is a DAILY SUMMARY (upserted on the day key, its
  numbers win); one with a `knock_at` is a PER-KNOCK EVENT (→ field_knocks →
  trigger). Partial-update rule as for leads: only columns the payload
  supplied are written. Unmatched people come back as `unmatched_people`.
- **CSV fallback:** `csvToFieldActivity(text, profiles)` in
  `utils/fieldActivity.js` (lenient headers: Rep/User, Date, Doors Knocked,
  First/Last Door Knock, Time Spent In Field; hours if the header says
  hours) → `upsertFieldActivity` with source `repcard`, so a report replaces
  the feed's day row rather than duplicating it.
- `summarizeActivity(rows)` is the one aggregation rule: doors, knockDays
  (days with ≥1 door), doorsPerDay, fieldMinutes, and first/last knock as
  AVERAGE local clock times across knock days (`fmtClock`/`fmtHours`).

## User management (Admin page)

- **Create login / reset password** for roster members happens on Admin → Users,
  served by the site's OWN `/api/user-admin` endpoint in `server.js` (the
  Express server that also serves the SPA — no Apps Script involved). It needs
  the `SUPABASE_SERVICE_KEY` variable on the frontend Railway service; the key
  never reaches the browser. The frontend (`userAdmin()` in `db.js`) calls it
  with the admin's own Supabase access token — the server verifies the caller
  is an active admin before acting. `create_login` links `profiles.auth_id`
  explicitly, VERIFIES the link stuck (migration 032's guard bypass makes that
  possible), and self-heals half-created logins by adopting an existing auth
  user with that email. (`scripts/UserAdmin.gs` was the old Apps Script
  version — LEGACY, do not deploy; `VITE_USER_ADMIN_URL` is no longer read.)
  The Edit User modal also has a **Login Password** field — an admin types a
  password of their choice and it's set via
  `userAdmin('reset_password'|'create_login', { email, password })` (creates the
  login if none yet), so admins manage known passwords directly.
- **Invite flow (preferred) vs manual passwords.** The Admin → Users key
  button offers two paths: EMAIL AN INVITE (server `invite` action → GoTrue
  `/auth/v1/invite` — creates+links the auth user, emails a link landing on
  `/set-password` where the user picks their own password; self-heals
  half-created logins by adopting + sending a recovery email) or the legacy
  manual temporary password. Password resets likewise: `send_reset` (GoTrue
  `/recover` email) or manual. The login page has "Forgot password?"
  (`sendPasswordReset` in db.js → same `/set-password` landing).
  `/set-password` (`src/pages/SetPassword.jsx`) reads the hash-token session
  and calls `supabase.auth.updateUser`. ALL email paths require SMTP
  configured on the GoTrue service (see SETUP.md "Email" section — Resend +
  `GOTRUE_SMTP_*` vars + `GOTRUE_URI_ALLOW_LIST` including `/set-password`);
  until then they return a clear error and manual passwords remain the
  fallback. The frontend passes `window.location.origin` so redirect links
  always target the calling site.
- **Email = login, always.** Changing a user's email (Edit modal or the
  password flow) goes through `userAdmin('change_email', { email, newEmail })`
  — the server updates the GoTrue login FIRST, then mirrors `profiles.email`,
  so the roster email and the sign-in email can never diverge. Never write
  `profiles.email` directly for a user who has an `auth_id`.
- **People tab (`src/components/PeopleChart.jsx`, replaced the Users list —
  per Keaton, approved from a mockup):** the roster as an ORG CHART.
  Leadership row (every admin/VP/director, ranked) across the top; then one
  COLUMN per team head (`headIdSet`, sorted by name; managers always get a
  column even when empty; a director/VP head's column is labeled "led by
  their <role>"), reps stacked beneath; **Unassigned is a real column**
  (dashed, amber) and a valid drag source. **Drag a rep onto another column
  to move them** — the QUICK one-off, always effective TODAY, and the confirm
  says so. The chart only allows non-heads to drag (moving a head triggers
  the reports cascade, which stays in the Edit form via `saveUser`); the
  page's `moveUser` goes through the same `move_team_members` RPC the Move-
  people modal uses (058) rather than writing `manager_id` directly, so there
  is ONE write path and one definition of "today". **A reorg goes through
  "Move people"** (toolbar button → `TeamMoveModal`): several people at once,
  any effective date including a future one, and a preview of what changes
  hands — see "Moving people between teams". A person with a scheduled move
  carries a blue "→ <Team> on <date>" line on their card, and a **Scheduled
  moves** card under the chart lists them with Cancel.
  **Deactivated people appear ONLY in a collapsed drawer**
  at the bottom (never faded in place), each with the Reactivate button;
  toolbar has a "Deactivated · N" pill that opens it. Phones: columns stack,
  each collapsible (`tt_people_collapsed`; first open by default), row
  actions fold into a ⋯ menu that also offers a **"Move to…"** select since
  touch has no HTML5 drag. **A column's header is ONLY the team name** (the
  editable banner + count); **the head is a normal person card pinned to the
  top of the column's list**, role tag showing, with the same hover actions
  as every rep (per Keaton). Earlier versions put the head's name + actions
  in the header and the action overlay floated over the rename pencil. Row badges (role/admin/ghost/no login) are
  display-only; edits go through the Edit modal (`UserModal`), which shows a
  **Team History** panel (that user's dated reports-to moves from
  `team_changes`, newest first, plus current lead + since-date). The Team
  change log stays a collapsible below the chart.
- **Setter/Closer in the DealModal are type-to-search pickers**
  (`PersonPicker` in DealModal.jsx — the roster outgrew dropdowns); the
  small selects (manager/director/VP/status/office/payment) stay native.
- **What teams exist (`src/utils/team.js`, the ONE shared rule — ROLE-based,
  per Keaton):** the `manager` ROLE is what makes a team — having people report
  to you never makes you a head (a rep pointed at by a stale reports-to link is
  NOT a team). Leadership exception: a director/VP shows as a head when ACTIVE
  people report directly to them (Garrison's directs). Reporting to a non-head
  groups as Unassigned. Moving/demoting someone WITH direct reports prompts a
  cascade in Admin `saveUser` — "move their reports to the new lead too?" —
  with each move date-stamped in `team_changes`. Dissolving/absorbing a team is
  done by CHANGING THE PERSON'S ROLE (Colt: manager → rep when Team Niznik
  merged into Team Jones), not by rewiring reports. Used by the Admin roster,
  Team page (comparison + card grouping + visibleReps), Dashboard
  breakdown/filter, and Weekly Stats — never re-derive headship inline.
  **Team NAMES go through `teamLabel(head)` / `teamShortLabel(head)` in
  `utils/team.js` — never build `"<name>'s Team"` inline.** The official name
  is `profiles.team_name` on the HEAD (migration 046; teams are keyed by head
  everywhere, so it rides along wherever `users` is loaded); empty = default
  "<Head>'s Team". Edited inline on Admin → People by clicking the column
  banner (`onRenameTeam` → `patchUser(head.id, { team_name })`). Consumers:
  Dashboard team filter + breakdown rows, Deals scope options, Performance
  (scope name, Teams-vs-Goal, chart series, target picker, rep-breakdown
  groups), Goals + Leads team groups, Competitions (team-type entrants,
  squad pickers), the Record Book's team records, and the People chart's
  columns / Move-to menu / drawer.
- **Deal manager auto-fill — `dealManagerId(lookup, {setterId, closerId})` in
  `utils/team.js` is the ONE rule**, mirrored by `schDealManager_` in
  ScheduleSync.gs (keep the two in step; a parity test asserts they agree on
  every id pair). Three call sites: the DealModal's `pickPerson`, the sync's
  Jobs-pass create, and the sync's Schedule-pass backfill. It tries the
  CLOSER, then the SETTER, and for each person:
  - they ARE a `manager` → **themselves** (per Keaton: "manager earns
    override on themselves"), so a manager's own sale earns their override;
  - else their lead is a `manager` → that lead;
  - else nothing, and the next person is tried.
  A **director/VP-managed rep still gets none** — that person already earns
  their own override and stamping them would double-pay. Never overwrites an
  assigned manager.
  **THE FALLTHROUGH IS THE POINT.** The old code resolved ONE person
  (`profById[closer] || profById[setter]`) and gave up: the `||` fell through
  only when the closer's PROFILE was missing, not when the closer had no
  manager. So whenever a team lead or director CLOSED a rep's set deal, the
  lead had no manager above them and the setter's manager was never
  consulted — the override silently vanished. Live cases: Isaias Santovena
  (Ricky Ortiz set, Jordan Bagwell closed), Jackie Stewart (Corbin set,
  Keaton closed), Stephanie Donion (Bryan set, Conner closed).
  **History was NOT backfilled** (per Keaton: "just fix it for new deals
  moving forward") — stamping a manager on Paid deals would create override
  commission that was never paid, on runs that are mostly locked.
  **A missing manager is deliberately NOT in `dealMissingInfo`.** It looks
  correct and is sometimes right (a director-managed rep, a VP's own sale),
  and `dealMissingInfo(deal)` takes only the deal — it has no roster, so it
  could only test TODAY's reports-to. That would flag every pre-28-Jul deal
  of Stephen Long's and Scott Hershman's, who reported to Garrison (a
  DIRECTOR) at the time and correctly got no manager. Flagging those would
  be a worklist that never empties, for deals that are right.
- **"Reports to" (`profiles.manager_id`) can be a manager, DIRECTOR, or VP** —
  some reps are managed directly by Garrison (director). It drives Team-page
  grouping (team heads = managers + anyone with direct reports), goal
  permissions, and Dashboard team breakdowns. BUT the deal-level
  manager-override default only applies when the reports-to person is an
  actual MANAGER — the sync (`profById` role guard) stamps `deal.manager_id`
  null otherwise, so a director never double-dips manager + director override.
- **Deactivation:** the **Deactivate** button (UserMinus) on a person's row in
  the People chart, beside Edit and Delete, flips `profiles.active`.
  **Deactivate is how someone LEAVES; Delete is only for a row created by
  mistake** — a real person's deals still reference them. The action lived
  only in the old Users list, so when `PeopleChart` replaced that list it was
  lost and Delete became the only exit on the row: `onToggleActive` was wired
  through but called ONLY by the drawer's Reactivate, and `UserModal` has no
  Active field. Keep both directions reachable. A deactivated
  user is signed out and blocked at login (`AuthContext.fetchProfile` checks
  `active`), but **all their deals/stats stay and still count** — never filter
  aggregates by `active`. When user admin is configured (SUPABASE_SERVICE_KEY
  on the site service), deactivating also
  bans their auth login so a live token can't keep them in. **Reactivation
  is the labeled "Reactivate" button on the deactivated row** (same
  `toggleActive` → `set_active true` lifts the ban); a "Deactivated · N"
  filter pill next to the roster search isolates them. The old grey toggle
  on a 50%-faded row read as a disabled control, so nobody could find it.
  Deactivated people stay listed in their team's section (dimmed) — never
  filtered out of `fetchUsers`, since their deals still count everywhere.

## Recruiting branches on the org chart (migration 068, Dec 2026)

Per Keaton: "I need it to work with branches now, so if someone has recruited
someone, they show up under that person. In the reps fields we need a to a user
pick with recruited by as well." Plus: "the squares a little small and
crowded." Mocked and revised four times before a line of code was written.

**IT IS A SECOND TREE OVER THE SAME PEOPLE.** `manager_id` says who you answer
to — it decides which COLUMN you are in and drives teams, overrides and
attribution. `recruited_by` says who brought you in, and decides only where
you sit INSIDE that column. A person has both, and both are "above" them, so
one chart cannot nest both. What makes this cheap is a fact Keaton supplied:
**a recruit is always on their recruiter's team**, so the branch never has to
reach across a column.

- **ONE INDENT. NEVER TWO.** `recruitBranches(people)` in `utils/team.js`
  returns `[{ user, depth, by }]` where depth is 0 or 1 and nothing else, per
  Keaton: "everyone who is non-recruited rep, i would want in the same line as
  Jordan, not indented. Then every person who is recruited by someone on the
  team, has the indent but its not a growing staircase."
  - **The top line is the lead PLUS everyone nobody recruited.** That is what
    makes an EMPTY column render exactly as it does today — so this shipped
    with no backfill and gets filled in a person at a time.
  - A recruit's own recruits stay at depth 1, listed under them. So a
    second-generation recruit sits at the same depth as a first and **the
    `by <name>` line on the card is the only thing carrying the chain**. That
    trade was made deliberately, with the alternative on screen: these columns
    sit five across, and a staircase costs 20px a level forever. Three
    treatments were drawn (flat / two-step / full staircase) and Keaton picked
    this, which is none of them — he described it after seeing all three.
  - **`by` is the FIRST name**, full name on hover. "by Jeremy Gillon ·
    mattj@turftime.com" pushed the e-mail out of the column — measured, it
    truncated to "matt…".
- **Three cases all collapse to "top line", which is why the leave rule needed
  no code of its own**: nobody recruited them; their recruiter is not in this
  column; or they are in a recruiting CYCLE. The second one IS Keaton's rule —
  "when a recruiter leaves, the person recruited should just fall back in the
  main line with the team. They would not be recruited by someone anymore" —
  because a deactivated person is in the drawer, so the lookup misses and they
  render at the top level. **He changed his mind on this**: the first answer
  was "move up to their recruiter", and the clarification replaced it.
  - **THE STORED VALUE SURVIVES — only the display rule changes.** Keaton said
    they "would not be recruited by someone anymore", and the visible result is
    exactly that, but clearing the column would destroy who actually brought
    someone in, which is unrecoverable and is precisely the history the first
    recruiting payout will need. Reactivating restores the branch.
- **A CYCLE HAS NO TOP, so a naive walk silently drops EVERYONE in the ring
  off the chart.** `recruitBranches` detects a non-terminating chain and puts
  those people on the top line instead. `wouldLoop(personId, recruiterId,
  people)` catches it on the way IN: the modal filters anyone whose own chain
  runs through the person being edited OUT of the picker, so a ring cannot be
  chosen at all. 068's CHECK only covers self-recruitment — a one-step ring is
  the only half SQL can see cheaply.
- **THE FIRST ENTRY IS ALWAYS A ROOT.** The caller passes the lead first; a
  stray `recruited_by` on a head would otherwise hang the entire column off
  one of their own reps, which reads as a broken chart rather than as data.
- **It changes NO number.** Not the column's rep count, not the team, not a
  dollar. Nesting is display only, and the column header — team name, count,
  drop target for drag-to-move — is untouched.
- **GUARDED FROM DAY ONE, unlike `sales_role` (061).** Keaton on whether it
  pays: "Not yet, but it will." A field that will eventually move money must
  never have been self-editable, or the history behind the first payout is
  worthless. It joins role / is_admin / ghost / roster_status in
  `guard_profile_columns()`, and 068 re-asserts that function carrying forward
  032's `auth.uid() IS NULL` service bypass **verbatim** — dropping that line
  breaks login creation again.

**The card: three bands, not one wrapping line.** The crowding was never size.
The name shared a line with up to six chips, so on the people carrying the most
information — a manager who is also an admin, a flex rep with no login — the
chips shoved the name and it landed at a different x on every row. Now: name
(+ role when not a plain rep), then the chips on their own line, then who
recruited them and the e-mail or join date. The row grew 44px → 52px as a
consequence of that, not as the goal. **Every badge that existed still
renders.**

**THE SUB-LINE WRAPS, IT NEVER TRUNCATES** (per Keaton, on the live chart:
"make the cars with better visuals and not cut off"). The roster's real
addresses are long personal gmail ones — measured at 184px against a 168px
branched cell — so "firstname.lastname15@gmail.c…" was the NORMAL case, not an
edge one. It hid in demo mode, where every address is a short
`@turftime.com`, which is why the first build shipped with `truncate` on that
line. A width-based fix (wider column, smaller type) only moves the
threshold; wrapping removes it, whatever the address or the window. A `<wbr>`
at the `@` offers the one break a person would choose — without it an e-mail
is a single word and the browser breaks it at whatever character runs out of
room. The recruiter gets its OWN line rather than "by Cody · <email>", because
once the e-mail wraps a mid-sentence separator is left stranded at the end of
a line.

**PROBE TRAP, THE THIRD OF ITS FAMILY: `scrollWidth > clientWidth` DOES NOT
DETECT ELLIPSIS TRUNCATION.** Under `text-overflow: ellipsis` the ellipsis
REPLACES the overflow, so there is nothing to scroll — measured
`scrollWidth 316 === clientWidth 316` on a box with a 41-character address
forced into it. A `Range` over the contents fails too: it reports only the
text that survived clipping. The text has to be re-measured OUTSIDE the
constrained box, in the same font, by a hidden probe span — the same
`probeWidth` shape the Competitions board already uses, and the same family
as `getComputedStyle().color` ignoring opacity and `canvas.measureText`
ignoring `tabular-nums`. The first two versions of this test passed against a
build that was visibly clipping; **the probe was validated against the broken
build FIRST** (3 clipped as rendered, all 20 with real addresses forced in)
before being trusted on the fix. A clipping test that has never seen a clip
proves nothing.

**A BOX MEANS AN EXCEPTION** (per Keaton, on the live chart: "still dont love
how crowded it is, especially for the cards that are recruits" and "i think we
are giving the tags to much space as well"). Measured: the columns are
**272px** with **six** of them, so after the avatar, the drag handle and the
22px branch indent a recruit has ~**178px** of text width while
`setter flex no login` needs ~**190px**. Recruits were therefore the busiest
cards AND the narrowest — exactly backwards.
- **The sales role is plain text beside the name, not a chip.** EVERY rep has
  one, so boxing it carried no information while costing 60-70px on every
  card. That one change is what empties the tag row: on a roster where people
  have logins, **19 of 25 cards lose their tag row entirely and the median card
  goes 82px → 60px**.
- **ONE role word per card, never two.** A leader carrying both
  ("Jordan Bagwell MANAGER closer") is wider than 272px, so it WRAPPED —
  spending the line this change exists to save. The ORG TITLE wins on an org
  chart; a leader's `sales_role` is still on their Edit form and My Card.
- **The remaining tags lose the border and the padding, keeping the word and
  the colour.** The border is what made them read as badges competing with the
  name; the word and colour are what carry the meaning. They keep their own
  line so they still scan down a column, and each is ~16px narrower.
  Deliberately NOT folded into the sub-line: that saves a whole band but
  demotes **no login** from a flag to a word mid-sentence, and it is the one
  tag here that is a TO-DO rather than a fact.
- **DEMO HIDES THIS WIN — every demo profile lacks `auth_id`**, so `no login`
  keeps the tag row alive on nearly every card and the median barely moves
  there (82 → 82). The production shape was measured by hiding those tags in
  the DOM. **Measure a density change against a roster shaped like the real
  one**, or the demo set will report no improvement.

**NO E-MAIL ON THE CARD** (per Keaton: "I dont think we need to display the
emails. That would help the space issue"). It was a whole line on EVERY card
for the least-used fact on the page — and the longest one, which is what
forced the wrapping fix above in the first place. **Nothing is lost**: the
toolbar search still MATCHES on it (that is a filter, not a render — asserted
by searching a local-part that appears nowhere on screen), the Edit form shows
it, the deactivated drawer prints it, and it rides on the name's `title` so a
hover still reveals it. A card with no join date now has no third line at all.
With it gone the median card is **55px on a roster with logins**, against 82px
before any of this. The `<wbr>`-at-the-@ helper went with it; if the e-mail
ever comes back, so does that problem.

**"by <name>" PRINTS ONLY WHERE THE BRANCH LINE DOESN'T ALREADY SAY IT**
(per Keaton: "dont need the label of who recruited them since thats already
show by their line"). `recruiterLabels(rows, head)` in `utils/team.js` is the
rule, and it is a DISPLAY rule — `recruitBranches` still carries the true
recruiter on every row, which is what keeps the chart honest while showing the
label only where it adds something. On the live chart it now renders **once**.
- **THE DRAWING NAMES THE TRUNK'S OWNER, NOT THE ROW ABOVE YOU.** The first
  version compared against the previous ROW and was wrong: every recruit on one
  branch shares a single trunk that starts at the person who opened it, so
  three siblings under Jeremy are all visibly Jeremy's — including the second
  and third, whose neighbour above is a sibling. That version printed a
  redundant label on every sibling but the first. **A test caught it**, and the
  failure is what exposed the rule rather than the other way round.
- **It survives for the one case a single indent cannot draw**: because depth
  never exceeds 1, a SECOND-generation recruit sits at the same depth as a
  first, so the row above is a sibling and nothing else would name their
  recruiter. Dayton (by Matt, on Jeremy's trunk) prints; Matt (by Jeremy, on
  Jeremy's trunk) does not.
- 6 more assertions (17 total in `test/recruitBranches.test.mjs`), each with a
  control, mutation-checked three ways: comparing against the previous row,
  never printing, and always printing each fail named tests.

**Surfaces.** One new field, "Recruited By", beside "Reports To" in the
Add/Edit person form — a `PersonPicker` (exported from DealModal), not a
`<select>`, for the reason the deal editor switched: a 23-person roster opens a
list most of the height of a laptop screen with no way to filter it. The list
offers every ACTIVE person except the one being edited and anyone a pick would
loop through. `fetchUsers` is `select('*')` so the column arrives with no db.js
change.

- 11 engine assertions (`test/recruitBranches.test.mjs`), each paired with a
  control so none passes vacuously, mutation-checked four ways: restoring the
  staircase, dropping recruits whose recruiter is missing, removing the cycle
  guard, and letting the lead nest under a rep each fail named tests.
  **573 tests pass.**
- Browser pass on the real chart (5 assertions) and on the picker end to end
  (5 more): the field renders, the picker opens and filters, the selection
  saves, and the chart then shows "by Colt". The indent assertion measures
  `getBoundingClientRect().left` and asserts **exactly two x positions** across
  the whole column — a top line and one indent — which is what pins "never a
  staircase" to the rendered page rather than to the engine.
- **Two probe bugs worth remembering**, both of which looked like code faults:
  a seeding script ate the trailing comma off three `demoData.js` lines, so the
  browser was silently testing a STALE bundle while the build error scrolled
  past; and `p.locator('text=Colt Niznik').last()` clicked the CHART BEHIND THE
  MODAL rather than the dropdown option, which read as "the save doesn't work".
  **Scope a locator to `[role=dialog]` when a modal is open**, and read the
  build output before believing a browser result.
- The step-8 `user-modal` fixture failed honestly and was regenerated only
  after proving the delta: one line replaced by its extended self, three added
  (the field through BLANK, load and save), all three named writers intact.
- Demo mode seeds three recruits on Jordan's team (Matt and Dayton under
  Jeremy, John under Cody) so the branch — including the second generation —
  is exercisable without a database.
- **Open, and it does not block anything**: when a RECRUITER moves teams, do
  their recruits move with them? The chart renders either way. It matters the
  day recruiting starts paying.

## Exclusions — what doesn't count (Decision 7d, migration 069, Jan 2027)

Keaton's addition, and it closes a real hole: **nothing stopped a rep winning
a deal-count contest on five tiny jobs.**

> "I would add a page to the builder as well — things that dont count: such as
> deals below x revenue, cancels, status is x, etc."

**Named "Exclusions" (his word, over my "What counts"), and the SAME word is
used on both sides deliberately** — a rep and an admin must read the same
heading when there is a dispute.

- **`ruleExclusion(deal, comp)` is the one rule**, read by `scores()`, so
  standings, rounds, team averages and the Team-Average divisor can never
  disagree about which deals count. Three rules: **smallest deal that scores**,
  **which statuses count**, **which offices count** — plus the
  **minimum-volume floor** the rate metrics (7e) already read.
- **EVERY RULE IS OFF WHEN UNSET**, so a contest that has never been near this
  panel scores exactly as it did before. **An empty list means "all of them",
  never "none"** — otherwise turning the feature on once would silently zero
  every contest. Pinned, and mutation-checked.
- **The minimum is measured on BASELINE, never the job price** (convention #1).
  A contest filtering on the headline figure would exclude a different set of
  deals than the one it scores. It applies to a DEAL-COUNT contest too — that
  is the whole point of it.
- **A deal with NO OFFICE is not dropped by an office filter.** That column is
  blank on a real chunk of history (the gap `/site/data-issues` reports), and
  dropping those would quietly shrink a contest for a reason nobody chose.
- **CANCELED AND HIDDEN ARE NOT EXCLUSIONS AND MUST NEVER BE ADDED.** `scores()`
  already gates on `countsInTotals`; a second copy of that rule is exactly how
  the two come to disagree. They render as **locked, dashed, non-interactive**
  labels read from the engine — which is how the existing behaviour stops being
  invisible without being duplicated. **Canceled is not even offered as a
  pickable status** (found in the browser, not by eye): ticking it would imply
  a canceled deal could count, and a switch that does nothing is the precise
  fault the locked labels exist to avoid.
- **SALES ISSUE IS OFF BY DEFAULT on a NEW contest** (`EXCLUSION_DEFAULTS`) —
  a job in dispute is not a win yet. **An EXISTING contest keeps exactly what
  it was saved with**: seeding defaults on load would silently change a running
  contest's rules the next time anyone opened it to fix a typo.
- **A list is stored only when it is a REAL narrowing.** Everything ticked is
  the same as unset, and storing it would freeze a contest against a later
  change to the admin's status or office list.

**The rep's side** (per Keaton, "so there's no disputes"): `exclusionFacts`
states the rules as FACTS in the contest's own words, collapsed to one line by
default, and the always-on line is the one people are surprised by — *a deal
that cancels mid-contest drops out of the standings then and there*.
**`myExcludedDeals` names THEIR OWN excluded deal in amber** — *"1 of your
deals is excluded. Rivera — $4,200, under the minimum."* A rep almost never
disputes the policy; they dispute where their deal went. Only deals IN THE
WINDOW are reported: one outside it was never in the contest, and calling it
excluded would send them to argue about an unrelated rule. `dealExclusion`
reports a deal's OWN state before a rule, so a canceled job never reads "under
the minimum".

**THE PAYLOAD MAP IS THE WRITE, and nothing was catching a dropped key.** A
probe showed that renaming `exclusions:` in `handleSubmit` left the whole suite
green — the same fault that nearly shipped 067's per-prize metric as a feature
that threw itself away on first save. `redesign-competition-modal-logic` now
pins every key the editor writes, and that pin survives a fixture
regeneration, which is the path that would otherwise hide it. **Add a field to
the editor, add it to that list.**

- 19 engine assertions (`test/comp-exclusions.test.mjs`), each with a control,
  mutation-checked five ways: measuring the minimum on job price, an empty
  status list meaning none, an office filter dropping blank-office deals,
  Sales Issue ticked by default, and exclusions not reaching `scores()` at all
  each fail named tests.
- 13 browser assertions: the panel renders, the minimum and both pick lists
  work, canceled and hidden are locked and Canceled is unpickable, Sales Issue
  starts off while Paid starts on, a rate metric reveals the volume floor (with
  a revenue contest as the control), nothing clipped, no page errors.

## The competition builder (Decision 7c, Jan 2027)

Per Keaton: **"The builder is very cheap feeling and isnt well outlined or
explained. It needs polished and more robust options as well."** Measured,
which is what turned a feeling into a fix: **21 fields, 1,244px of content in
an 855px modal, four abstract dropdowns and ONE line of explanatory text.**

- **"What are you running?" REPLACES "Type" as the first thing you meet.**
  The deeper problem was never the field count — it is that the interesting
  contests are PRODUCTS of two dropdowns. "Self-gen deals" is `METRIC: Deals
  closed` × `WHO GETS CREDIT: Solo only`, so nobody could discover it by
  reading either list. Six templates set the dropdowns behind the scenes.
  **`custom` ("Something else — all the options") keeps every existing
  combination, so NOTHING IS REMOVED** — it is just no longer the first thing
  you meet.
- **`templateFor` is DERIVED, never stored.** A saved contest re-opens on the
  template it actually is, and reads `custom` rather than mislabelling itself
  when it matches none. There is no column and no migration.
- **`applyTemplate` keeps everything the template does not speak to** — name,
  prize, dates, rules. A template that wiped them would make switching
  template a destructive act. Pinned.
- **NO TEMPLATE IS OFFERED FOR A FEATURE THAT DOES NOT EXIST.** Keaton caught
  that the design's first draft omitted head-to-head and bracket, and both are
  in the design — but **a "Bracket" button that silently produces an ordinary
  head-to-head is worse than no button**, so it arrives with 7b, which is what
  builds brackets. Pinned by a test, so it cannot be added absent-mindedly.
- **THE SIX CREDIT RULES ARE SHOWN AS ONE WORKED DEAL** — *Jeremy sets it,
  Stephen closes it, $10,000* — with what each rule scores them.
  **`creditExample` COMPUTES IT WITH THE REAL SCORER**, never a typed-out
  table: a hand-written one is a second definition of credit that drifts the
  first time a rule changes, and it would be wrong in the most expensive place
  there is — the screen where someone chooses the rule. It also follows the
  contest's OWN closer share, so a builder set to 25% never shows a flat 50%.
  - **The last row teaches something currently undiscoverable without saving a
    contest and looking at it**: under *Solo deals only*, a deal with two
    people on it does not count at all.
  - Plain-English rule names, asserted: **nobody ever has to learn what
    `lead_bonus` means**, and no engine key reaches the screen.
- **The worked deal sits BESIDE the dropdown it explains.** A GLOBAL
  two-column grid over the whole form was built and **reverted**: CSS
  auto-placement pairs blocks by row, which separated the credit table from
  its dropdown and left a column of dead space. Only blocks that belong
  together are paired, and the shell widened to `md:max-w-4xl` to give the
  pairing room. Height 1,774 → **1,683** at a laptop, 1,955 on a phone, with
  nothing clipped at 390 / 768 / 1280 / 1440.
- **Explaining things without restructuring made the reported symptom WORSE**
  before it got better — the modal hit 1,774px once the picker and the table
  were added, taller than the 1,244px being complained about. Worth
  remembering when adding anything else here.

**The left rail and the live preview were deliberately left for a focused
pass, and that pass has now happened** — see "The rail and the live preview"
below.

**THE CSS-VARIABLE FAULT CLASS BIT AGAIN, and measuring is what caught it.**
The selected template chip used `background: color-mix(… var(--accent) …)` and
`border: 1px solid var(--accent)` — **`--accent` does not exist in this
stylesheet** (the accent is `--gold`), so both declarations were DROPPED
ENTIRELY and the chosen chip rendered with no box at all: measured
`backgroundColor: rgba(0,0,0,0)`, `borderTopWidth: 0px`, while every unchosen
chip rendered correctly. It now reuses **`GOLD_WASH`**, which this same file
already uses for its selected chips. Same family as the People-chart badges
and the Payroll status chips: **a CSS variable that does not exist takes the
whole declaration with it, silently.** A browser assertion now pins that the
chosen chip has a real background and border and differs from the unchosen.

- 12 engine assertions (`test/comp-builder.test.mjs`), mutation-checked four
  ways: a template that wipes the rest of the form, `templateFor` always
  claiming the first template, the credit table hard-coding a half share, and
  a bracket template added anyway each fail named tests.
- 25 browser assertions: the picker leads the modal and comes before Type,
  every template is offered and none for brackets, picking one sets the
  dropdowns (org → target, ladder → locker), the worked deal renders with
  plain names and aligned figure columns, the selected chip is visibly
  selected, and the metric explains what revenue means here — with no page
  errors and no React warnings.

### The rail and the live preview (Decision 8, Jan 2027)

7c fixed the builder's CONTENT and recorded its own deferral in as many words:
*"the design's left rail carrying your answers, and the live preview card
beside the form … are a layout restructure rather than a content fix, and the
content fix is what the complaint was about."* This is that pass.

- **`contestAnswers(comp, { users, todayISO })` is the ONE engine behind BOTH**,
  so the rail and the preview can never describe the same contest differently.
  That is not hypothetical: three copies of "is this standings row mine" had
  drifted, and one person's Close ratio read two different numbers on two
  screens. It returns nine lines — `name · running · who · scored · win ·
  credit · when · prize · limits` — each `{ key, label, value, blank }`.
- **IN PLAIN ENGLISH, NEVER AN ENGINE KEY.** The whole point of 7c was that
  nobody should have to learn what `lead_bonus` means; a rail printing the key
  would undo it.
- **THE ORDER IS THE ORDER THE FORM ASKS.** A rail that reads in a different
  order from the fields beneath it is worse than no rail.
- **A head-to-head NAMES THE TWO PEOPLE** ("Ann v Ben"). "Individual · 2 reps"
  is literally true and useless on the one contest whose entire subject is
  which two.
- **`company` and `org` read "Everyone" and are NOT blank.** They derive their
  entrants from the roster by role, so there is nothing to pick — "0 reps" on a
  contest everybody is in reads as a broken form, and dimming it would tell the
  builder to go and pick somebody.
- **A target and a ladder state their NUMBER**, not just their mode. "Target"
  alone says nothing a person can check.
- **The dates line reuses `compDateRange`** — the formatter whose year rule was
  settled by measuring a 177px tile. A second format here would disagree with
  the badge a rep sees.
- **A FRESH CONTEST ALREADY CARRIES ONE RULE and says so.** `EXCLUSION_DEFAULTS`
  turns Sales Issue off on a new contest ("a job in dispute is not a win yet"),
  so something really is excluded before anyone opens that panel. The rail
  counts it rather than pretending nothing is configured, and the count matches
  what the panel shows ticked.
- **A blank answer is DIMMED, not hidden.** The question still has to be
  visible or the rail stops being a map of the form.
- **Jumping back sets the MODAL's own `scrollTop`**, never `scrollIntoView`,
  which walks every scrollable ancestor and would yank the page behind the
  dialog — the same reason `MyLocker` scrolls its own box.

**The preview is the TERMS, not a second standings board.** The real
`CompetitionCard` lives in `Competitions.jsx`, which imports this modal, so
rendering it here would be a circular import — and a half-populated board is
not what anyone needs while filling in a form. What a rep disputes is the
rules, so the preview reuses **`exclusionFacts`**, the rep-facing wording that
exists because Keaton asked for the rules to be visible "so there's no
disputes". The person writing them should read the same sentences.

**MEASURED, at 1440: modal 1152px wide — rail 188 · form 566 · preview 300**,
nothing clipped and no sideways scroll at 390 / 768 / 1024 / 1280 / 1440 /
1920. Three columns genuinely fit; had the preview clipped, the fallback was
to stack the rail and the preview in one side column.

- **`xl` (1280), NOT `lg`.** Every iPad meets `lg` in landscape — the documented
  mistake this project has already paid for. Below `xl` the modal is exactly
  what it was, the rail is not rendered, and **the preview simply stacks at the
  end of the form**, which is where 7c put it when the phone version was drawn.
  One element, two placements: rendering it twice would put two copies in the
  DOM and let them disagree.
- **`Field` took only `(label, children)`, so `data-field` was DROPPED
  SILENTLY** on three of the rail's anchors and those links pointed at nothing.
  It now forwards `...rest`. Worth remembering before adding any attribute to a
  local wrapper component.
- **THE WRITE-LOGIC GUARD NEEDED NO REGENERATION, and that was a choice.** The
  components were first placed between `const BLANK` and `const nameOf`, which
  is exactly the region `redesign-competition-modal-logic` pins byte-for-byte —
  so the guard failed. The delta proved to be +87 lines and **0 removed**, all
  of it markup, but rather than regenerate, the components MOVED above `BLANK`.
  They carry no write logic, so they do not belong in a region that exists to
  pin the save payload. **Prefer moving code out of a guarded region over
  regenerating its fixture.**
- 15 engine assertions (`test/comp-builder-rail.test.mjs`), mutation-checked six
  ways: the rail printing an engine key, "0 reps" on a company contest, a target
  hiding its number, the rail rendering on a phone, the preview dropping the
  exclusion facts, and a blank form throwing — each fail named tests.
  **Three of those guards passed their mutation first and were sharpened**:
  matching `/Everyone/i` was satisfied by the type LABEL ("Company-wide —
  everyone ranked"), greping the file for `exclusionFacts` was satisfied by the
  IMPORT line (the `salesRole` sharpening, for the third time), and the
  no-throw test passed only objects, so dropping the `|| {}` guard broke
  nothing — it now passes `undefined` and `null`, which is what the modal
  renders with before a form exists.
- 43 browser assertions. **Probe trap, a new one worth recording: Playwright's
  `hasText` matches `textContent`, which carries the leading whitespace of a
  multi-line JSX button** — so a `^`-anchored regex matches NOTHING and reads
  as "the builder does not open". Match unanchored. A second probe asserted
  "1 rule in force" after setting a minimum, which is wrong for the reason
  above; the code was right both times.

## Competitions can score APPOINTMENTS (Decision 7e, Jan 2027)

Per Keaton, after being shown the six metrics the site could support: **"No on
the mark up and commission earned. The rest are good."** That rejection
collapsed the scope usefully — every survivor is appointment-side, so this is
ONE change (the scorers learn to read `leads`) and four metrics fall out of it:
**Appointments set**, **Appointments ran**, **Close ratio**, **Show rate**.

- **THE DEFINITIONS ARE NOT NEW AND MUST NOT BE.** `repActivity` already
  computes set / ran / closed per rep, carrying the two appointment dates
  (051), the ignored-row rule (049) and the cross-source blanking rule, and it
  is the engine My Card and the Leads by-rep board already share. A third
  definition of "ran" living in `competition.js` is the exact fault this project
  has paid for twice — once when "Set" meant DEALS on one page and
  APPOINTMENTS on another, and once when one person's Close ratio read two
  different numbers on two screens. `apptContext` runs that engine once per
  standings build, windowed to the competition (or to the displayed ROUND,
  since the page passes the displayed comp), and entrants read their members
  off it. **Never re-derive an appointment count here.**
- **The two DENOMINATORS are the ones the Dashboard settled on**, the second of
  them twice: a close ratio divides by appointments **HELD**, never booked,
  because a no-show is a setting problem and must never drag a closing rate
  down. Setting quality has its own metric, the show rate (held ÷ booked).
- **A GROUP RATE IS COMPUTED FROM THE SUMS, never averaged from the rows.**
  Ann 3 of 4 and Ben 1 of 2 is 4 of 6 = 67%, not the mean of 75 and 50 = 63% —
  averaging weights Ben's two appointments as heavily as Ann's four. Pinned,
  and mutation-checked with a scorer that averages the per-row rates.
- **THE VOLUME FLOOR is what makes a rate safe to score at all.** Without one a
  rep who runs a single appointment and closes it has a 100% close rate and
  wins the contest. It reads `comp.exclusions.min_volume` (migration 069),
  which is why the Exclusions page had to exist before rates could be offered.
  A below-floor row scores 0 and **says what it needed** ("1 of 3 held
  needed"), never a bare 0% that looks like a real result.
- **`rateOrNull` is still THE cross-source rule.** Over 100% and a zero
  denominator both read as "this cannot be read as a rate" — deals come from
  the site and appointments from the CRM, so a rep can close with no
  appointment logged. A null cannot be RANKED, so it scores 0 and the row
  carries `rateUnreadable` rather than stating a false number. **Never cap at
  100%.**
- **`rateSub(entry, comp)` names the denominator, always** — "2 of 3 held",
  "3 of 4 booked". A bare percentage hides which population it came from; a
  team row once read "11% · 12 of 106 set" having never run 106 appointments.
  It lives beside the specs so the board, the width measurement and the export
  cannot disagree, and it feeds `scoreParts`, which is already the one rule for
  the two trailing figures.
- **CREDIT MODE does not apply.** An appointment is not a deal: `set` belongs to
  whoever booked it and `ran` to whoever sat it, which `repActivity` already
  decides. Applying `lead_bonus` — setter full credit plus closer part share on
  top — would make one appointment worth 1.5 appointments. Asserted.
- **A PRIZE LOCKER IS NOT OFFERED on an appointment metric**, and switching to
  one drops an existing ladder (the same shape as `changeType` moving an org
  contest off a race). Migration 067 gives each rung its OWN `metric` and that
  column only knows `deals | revenue`, so `compTiers` would fall a rung back to
  revenue and the ladder would compare an appointment count against
  money-labelled prizes. Half-working is worse than not offered. Extending the
  ladder to appointment rungs means extending 067's per-prize metric too.
- **THE PAGE HAS TO PASS `leads`, and that was the one real gap** — the engine
  reads `opts.leads` and `Competitions.jsx` fetched deals, users and team
  changes but not appointments, so every entrant scored 0 while the unit
  rendered correctly. Found in the browser, not by the unit tests, which pass
  leads directly. It is threaded beside `teamCtx` to all six standings call
  sites IN THAT FILE (the card, the export card, Your spot, the tiles, Present
  mode and `PastCompRow`); **a new standings call site needs it too, or that
  surface silently reads zero** — which is exactly what had happened to the
  SEVENTH, My Card's `myComps` in `Home.jsx`, found and fixed under 7h below. With an empty feed every entrant reads 0 rather than
  the page failing, which is what a deploy before the feed lands looks like.
- `fmtScore` renders the new units ("4 appointments", "75%"); the target
  field in the builder names the unit it is asking for.
- 17 engine assertions (`test/comp-appt-metrics.test.mjs`), each with a
  control, mutation-checked SIX ways: dividing a close ratio by booked,
  averaging a group rate from the rows, removing the volume floor, capping a
  rate at 100%, counting a Set on the day it ran, and dropping the noun from
  the sub-line each fail named tests.
- **Browser pass, and what it did and did not prove.** It verified the four
  metrics are offered, that a locker is withheld on a rate metric (with a deal
  metric as the control), that the target field names the unit, that a contest
  saves, and that the board prints appointment counts and percentages with no
  money figure. It did **not** get a multi-appointment board on screen: the
  demo appointments sit in the recent past and I could not drive `DateField`
  to a past window from Playwright (neither Page keys nor arrows reached the
  day grid). The multi-row figures were verified instead by running the REAL
  demo data through the engine directly — Stephen reads 4 set / 2 ran / 100%
  close / 50% show — and the sub-line wording is pinned in node. The board did
  score exactly the one appointment booked inside the window that was actually
  set, which it could not do unless the feed were reaching the engine.
- **FIVE PROBE BUGS in one session, all of them reading as code faults.**
  `button[aria-expanded]` is not the same set as "the tiles"; `innerText`
  UPPERCASES css-transformed text; `document.documentElement.scrollHeight` does
  not grow in this layout (measure `main`); **`input[type=text]` does not match
  an `<input>` with no type attribute**, so a field silently never got filled
  and the save button stayed disabled; and **PageUp moved the calendar
  FORWARD**, so a probe built a contest starting next month and read its
  correct zeros as a bug. Check that a probe's selector matches, and that the
  fixture it built is the one you meant, before believing what it says.

## Call-outs and the rest of Decision 7's schema (migration 069, Jan 2027)

Four jsonb columns on `competitions`, the same family `rounds` / `tiers` /
`sides` already use, so Decision 7's whole schema cost ONE migration and no new
table: **`prizes`** `[{place, prize}]` with a last-place entry (7f),
**`exclusions`** `{min_deal, statuses, offices, min_volume}` (7d), **`bracket`**
(7b), and the call-out columns (7a).

**EVERY EXISTING CONTEST IS UNCHANGED BY CONSTRUCTION**: `prizes` defaults to
`[]`, `exclusions` to `{}`, `kind` to `'admin'` and `callout_state` to
`'active'`. Asserted, not assumed.

- **`competitions.prize` (064) STAYS as the headline stake.** `prizes` is the
  full table for the board; the tile has room for one line. Two columns, two
  jobs.
- **Canceled and Hidden are NOT in `exclusions` and must never be added** —
  `scores()` already gates on `countsInTotals`, and a second copy of that rule
  is exactly how the two come to disagree. The Exclusions UI renders them as
  locked toggles read from the engine.
- **`bracket` is separate from `rounds` (038)** because a 038 round is a DATE
  RANGE and a bracket round is a PAIRING; a contest can have either alone.

### The one permission widening, and how narrow it actually is

A rep may now create a competition — the first time anyone but VP/admin could.
Per Keaton: reps set up their own mini comps, the person called out accepts or
declines, **then** an admin approves ("It needs admin approval for now").

- **`competitions_callout_own` is a SECOND permissive policy**; the VP/admin
  one is untouched and still governs every admin contest. Each clause is
  load-bearing, and each is mutation-checked: a rep cannot create anything that
  is not a call-out, cannot create one in someone else's name, **cannot
  self-approve** (`callout_state = 'pending_accept'` is in the WITH CHECK, so
  `'active'` is refused on the way in AND on the way out of an update), cannot
  touch a call-out once it has been accepted, and cannot touch an admin
  contest at all.
- **Creating a contest exposes nothing.** Competitions carry no money;
  standings are computed in the browser from the deal feed the viewer already
  reads. That is the reason this widening is safe at all — state it when
  anyone asks.
- **"DECLINING IS QUIET" IS A DATABASE RULE, NOT A FRONTEND FILTER.** Per
  Keaton: "A public decline means nobody ever declines, which means people
  avoid being called out at all." `competitions_read` was `USING (TRUE)`, so a
  pending or refused call-out would be on the whole floor's screen. It now
  short-circuits `kind <> 'callout'` to TRUE — **byte-identical behaviour for
  every row that exists today** — and otherwise needs the contest to be
  `active`, or the caller to be an admin, the challenger, or invited.
  `callout_invites` is a flat id array duplicating what is inside
  `participant_ids`/`sides` precisely so a row-security check never has to walk
  the side structure.
- **The state only ever moves through two SECURITY DEFINER functions**, which
  re-check the caller themselves (057/058's shape): `respond_to_callout` (only
  someone actually invited may answer) and `approve_callout` (admin only).
- **The approval gate is a SETTING, not a branch** —
  `app_settings.callout_requires_approval`, seeded ON. "For now" means he will
  want to loosen it. **A missing key reads TRUE**: the safe answer when nobody
  has configured it keeps a human in the loop.
- **`callout_rule` is the one piece of call-out logic that lives in SQL**,
  because the RPC has to decide when to advance: `'all'` (a TEAM call-out needs
  everyone — `squads` scores by side total, so 3v2 is a formality) or `'any2'`
  (a free-for-all runs with whoever says yes). The SHAPE that picks the rule is
  decided in the app, where the entrant types live.

### Verified against a real Postgres, and the harness is committed

`bash test/sql/run.sh` spins up a throwaway Postgres 16, loads the migrations
069 depends on, applies it and runs **26 assertions**. Mutation-checked SIX
ways — dropping the pending-state pin, the `created_by` pin or the `kind` pin
from the WITH CHECK, reverting the read policy to `USING (TRUE)`, and removing
the admin check or the invite check from the RPCs — each fails a NAMED test.

- **069 DEPENDS ON 006** (`app_settings`) as well as 009 and 002/013. Found by
  running it against an empty database, not by reading it.
- **TWO TEST TRAPS, both of which gave a confident wrong answer first:**
  - **An UPDATE inside a helper and a SELECT of its result cannot share one
    statement.** The subquery reads the statement's snapshot, taken BEFORE the
    function ran, so it sees the old value, the assertion raises, and the
    UPDATE rolls back with it — which reads exactly like "the policy refused
    the write". It cost a real debugging detour; the three compound assertions
    are now split.
  - **A mutation that fails to APPLY reports a full pass**, which is
    indistinguishable from "this guard does not matter". One mutation's
    quoting collided with the shell heredoc, printed `pass=26`, and nearly
    banked a guard as unnecessary. Assert the mutation landed first.
- Postgres refuses to run as root, so the runner starts the cluster as a
  `pgtest` user, and it stops a previous instance BEFORE deleting the data
  directory — removing it under a live postmaster leaves the port held and the
  next start fails with no useful message.

**Nothing in the app reads these columns yet** — this is the schema and its
permissions, landed and proven first. 7a/7b/7d/7f are still to build.

## Competitions as TILES (Decision 7g, Jan 2027)

Per Keaton, from three mocked shapes — he picked the one where **the prize is
the picture**. The Live tab was a stack of full cards (one pinned full-width
plus a two-column grid of the rest), so four contests cost ~5,220px and you
scrolled past three boards to reach the fourth.

- **Tiles two across, clicked into, with the board beneath.** Measured: 4 tiles
  at 177px/390px and 283px/1280px, 2 per row on a phone and 4 on a laptop,
  nothing clipped at 390 / 768 / 1280 / 1440, and the page goes 844px closed →
  1,593px with one board open.
- **THE PIN IS NOT LOST, IT IS WHAT A TILE NOW DOES.** `tt_comps_featured` held
  which ONE contest went full width, per browser; opening a tile writes the same
  key, so the remembered choice survives and the interaction replaces the
  control rather than removing it.
- **`myEntryMatcher` gives the tile its "#2 of 22" line** — the same rule
  `YourSpot` and the card use. It exists precisely because three copies had
  drifted; a fourth on the tile would be the same bug again.
- **A tile carries the TOP prize only** (`comp.prize`, else the first rung with
  one). Measured in the design pass: two-across leaves ~159px of text and two
  prizes need ~200px. The full list is on the board, one tap away.
- **The photo is migration 067's, finally shown.** `tilePhoto` takes the first
  rung carrying an `image`; with none, the tile draws an icon on the gold wash
  — ONE layout in two states, never two layouts. 067 caps those at 128px/~8KB
  because fifteen ride in one row, so they are soft when stretched; the upgrade
  067 names (Supabase Storage, `image` holds a URL) changes nothing here.

### The badge is the DATES, and the year rule was settled by measuring

Per Keaton, dates over a days-left countdown: "1–31 Jan" says by itself whether
a contest is running or upcoming, which removes the second meaning a bare
number had to carry (`compCountdown` returns `left` **or** `until`, and nothing
on the badge said which). The badge still turns gold at ≤3 days left, so
urgency survives without spending the badge on a number.

**`compDateRange(comp, todayISO)` in `competition.js` is the rule**, and it
prints a year ONLY where its absence would mislead — a year on every badge is
noise in the common case:
- crossing a year → **two-digit** years on both ends (`1 Dec '26–31 Jan '27`),
  or "1 Dec–31 Jan" reads as a range running backwards. **Two digits because
  four CLIPPED**: `20 Nov 2026–31 Jan 2027` did not fit a 177px tile at 390px,
  measured, and a clipped date is worse than a terse one. The design doc left
  this open ("the format needs a rule for when"); the measurement decided it.
- wholly in another year → one year at the end (`1–31 Mar 2026`);
- otherwise → no year.
A single day prints once (`9 Feb`), never as a range of itself, and a missing
or impossible date returns **null** so the tile omits the badge — a half-written
"1 Jan–" reads as a bug. Dates come from `parseDay` (the local `(y, m, d)`
constructor), never `new Date(iso)`, which is UTC midnight and renders as the
day before in Arizona.

**PROBE TRAP, the third of this family in one session: `button[aria-expanded]`
is not the same set as "the tiles".** The page has other expandable controls,
so `.first()` clicked one of those and the test reported "clicking a tile does
not open the board" against code that worked perfectly. Filter to the tiles
(by their text or their height) before believing what a click test says.
Same lesson as the `\d`-in-a-generated-script bug and the PersonPicker
`onMouseDown` one: **check that a probe's selector matches before believing
what it says about the code.**

## The winning moment (Decision 7h, Jan 2027)

Keaton's SECOND complaint about this page, and the reason it is worth more than
it looks: **"When someone wins nothing happens other than we can see it."** A
contest that ends and vanishes is worth less than one that adds to something you
keep, so this is three surfaces reading ONE engine — announced, kept, recorded.

- **A RACE IS THE UNIT THAT GETS WON**, and `compRaces` decides what one is: a
  finished ROUND when a contest has rounds, else the finished contest itself.
  038 calls a round "a fresh race with its own prize" and the card defaults to
  the active round, so on a contest split into weeks the rounds ARE the races;
  counting the overall board as well would credit a dominant rep twice for the
  same period. **A LIVE contest can have finished rounds, and those are
  already wins** — which is what makes this work for the weekly contests
  Keaton actually runs.
- **ONE ENTRANT CANNOT WIN, so an `org` contest has no winner anywhere.** Its
  moment is the bar filling, which its own card already shows. Giving it one
  would also hand EVERY rep a win, since `myEntryMatcher` matches everyone on
  an org contest by design.
- **ON A TARGET OR A LADDER, WINNING MEANS THE GOAL WAS MET.** A contest whose
  prize was for reaching $500k and whose best was $120k was not won by whoever
  came closest — it ended unachieved, and recording it would put a prize nobody
  earned in the Hall of Fame. A race has no such test; its winner is the top.
- **A TIE IS SHARED, NOT BROKEN.** `competitionStandings` numbers rows 1..n for
  display and sorts equal scores in entrant order, so `standings[0]` among
  equals is whoever happens to sit first in `participant_ids`. Deals,
  appointments and rate contests tie constantly (3 each, 100% each) — ties were
  rare when every contest was revenue and are not rare since 7e — so a tie
  names both and both are credited.
- **A GHOST'S WIN IS HIDDEN WHOLE, NEVER REASSIGNED.** Standings here are built
  with NO `hiddenIds`: dropping their row renumbers the board and would
  announce the RUNNER-UP as the winner. Suppression happens after, by hiding
  that race from a non-admin. A gap is what ghosting means; promoting second
  place is a lie. (This is deliberately unlike `records.js`, where the
  next-best non-ghost genuinely does hold the record — a record is a high-water
  mark, a win is a fact about one race.)
- **THE WINS BOARD IS A BOARD OF PEOPLE** (`entrantMembers`, exported for this).
  A team or a 3v3 side win is credited to its MEMBERS, because `sides[].id` is
  generated per contest — "Red Team" in two contests is two different ids, so a
  tally keyed on it could never add up. It is also what makes Keaton's own
  example ("4 contests won · last: 3 v 3 Call-out") mean anything on a person's
  card. A team win therefore credits every member, which is how team sports
  work.
- **Call-out wins are counted SEPARATELY and NOT policed.** If reps create
  their own challenges, someone can farm wins by calling out the same weak rep
  repeatedly; the approval gate blocks the extreme case, and the board simply
  states that a win you set up yourself is not the same as one you were put in.
  With 069's `kind` column absent, nothing reads as a call-out and the tally is
  0 — it degrades to silence, not to an error.

**Surfaces.**
1. **Announced** — `WinnerBanner` at the very top of the Live tab for a week:
   who, their score, the prize. **It renders even when NOTHING is live**, which
   is the case it exists for — the contest that just ended is exactly the one
   whose winner has not been announced, and that tab would otherwise read "no
   live competitions" on the very day someone won. **NOT dismissible**, unlike
   the Dashboard's record banners: those were an alert about a problem and
   Keaton killed them twice, whereas recognition only works if other people see
   it, and this expires by itself in seven days so it can never become a
   fixture.
2. **Kept** — a gold row in My Card's "Your best ever" card. That card now also
   renders for a win with no deal bests, since an appointment contest can be
   won with none. The tally is **LIFETIME and deliberately unwindowed**: one
   labelled "contests won" that quietly meant "this year" is the silent cap
   this project has a rule against. Cost is one standings build per finished
   race; if that ever bites, cache the races — do not shrink the label.
3. **Recorded** — `HallOfFame` in the Records tab: a most-wins board plus every
   win with its prize. **It computes INSIDE the component on purpose** —
   `wonRaces` with no `sinceISO` is one standings build per finished race, and
   a year of weekly rounds is 52 of them, so mounting only on that tab is what
   keeps the cost off the Live tab (where the banner asks for a week via
   `sinceISO`). A separate card from the Record Book because that card's two
   copy buttons snapshot their own subtree, and folding this in would
   photograph contest history into a records slide nobody asked for.

**Two pre-existing My Card bugs were fixed here, both in the file this touched,
and the first one is documented in this file as already fixed:**
- **My Card rolled its OWN "is this row mine" matcher.** `myEntryMatcher`'s own
  comment says it is "what puts the contest on every rep's Your spot strip AND
  My Card" — and My Card never called it. Its copy matched neither a **SQUAD**
  side (so a rep in a grouped-teams contest was told they were not in it) nor
  an **ORG** goal (which every rep is in by definition, so **the company goal
  appeared on nobody's card at all** — a regression against the org-goal
  decision). Pinned as a RULE guard rather than a value test, because demo mode
  has no live org or squad contest to drive in a browser and the engine's own
  behaviour is already pinned; what was missing was the CALL.
- **My Card never passed `leads`**, so an appointment contest (7e) read 0 for
  everyone there while reading correctly on the Competitions page — the same
  one-missed-call-site bug 7e hit on that page. **My Card is a SEVENTH
  standings call site in a different file**; the note under 7e says "all SIX"
  and meant six in `Competitions.jsx`.

**THE PERMISSIONS HARNESS NOW OPENS THE RECORDS TAB**, for the same reason it
learned to expand a rep on `/team`: the Hall of Fame only MOUNTS there, and a
fresh browser always opens on Live, so a snapshot of the default tab could not
see it. **Mutation-proven, both directions**: an `Override $1,234.00` planted
inside the Hall of Fame is CAUGHT with the tab click and completely INVISIBLE
without it. The entry merges both tabs (counts add, booleans OR, link lists
union) so one key answers for both. Any future page that hides content behind a
tab or a drawer needs the same treatment.

- 19 engine assertions (`test/comp-wins.test.mjs`), each paired with a control,
  mutation-checked TEN ways: letting an org contest be won, a target won by
  whoever came closest, a broken tie, crediting a side id instead of its
  people, dropping the separate call-out tally, a ghost on a non-admin's board,
  an unfinished round counting as won, the overall board counting as a second
  win alongside its rounds, My Card rolling its own matcher again, and My Card
  dropping the appointment feed — each fail named tests.
- 24 browser assertions: the banner names winner/score/prize and sits above
  Your spot, the older call-out is withheld from it while appearing in the Hall
  of Fame (which is what proves the 7-day window narrows), the board credits
  the PERSON for a side win, a rep's card reads "2 contests won · last: …", a
  rep who has won nothing gets NO row while their best-ever card still renders,
  and nothing clips at 390/768/1280/1440.
- **Demo mode seeds two FINISHED contests** (a December race that ended inside
  the announcement window, and an older 1v1 call-out), dated relative to today
  like every other demo date. Without them both new surfaces render empty and
  **every browser assertion would have passed vacuously** — the four existing
  demo contests are all live.
- Two probe faults, both reading as code faults: `/login` REDIRECTS AWAY when a
  session exists, so re-logging-in as a second user silently timed out waiting
  for the email field (clear storage first); and `YourSpot` renders NOTHING for
  an admin with no deals, so an "is the banner above Your spot" check run as
  the admin passed on its own null branch. **Check a probe's fixture is the one
  you meant before believing what it says.**
- The step-8 guard on `Home.jsx` failed HONESTLY and its fixture was
  regenerated only after proving the delta mechanically: the 12 write-bearing
  lines are byte-identical (none added, none removed) and all five named
  writers survive — +27/-5 lines, all reads and comments.

## Prizes by place (Decision 7f, migration 069, Jan 2027)

`competitions.prize` (064) is ONE line, so until now **2nd place was worth
nothing**. Per Keaton: a prize per finishing place, plus a line for LAST place —
he already runs contests that way ("loser buys lunch"). The reason it earns its
keep is the gap line on the board: **"$3,100 behind 2nd" only means something
when 2nd is worth something.**

- **`compPrizes(comp)` is the one reader** — `[{ place, prize }]` → `{ places
  ascending, last }`. Order is never trusted from the column (hand-editable
  jsonb), and `place: 'last'` is accepted however it is spelled. **A PLACE WITH
  NO PRIZE IS NOT A PRIZE**: a blank row is what a half-filled editor looks
  like and "2nd — " reads as a bug, the same rule `compTiers` applies to a rung
  with no threshold. A duplicate place keeps the FIRST.
- **`prizeForRank(rank, total, comp)`** answers what a row is in line for.
  **LAST PLACE NEEDS SOMEBODY TO BE BEHIND**: in a field of one, first and last
  are the same person, so the last line is not awarded. Where a place prize
  reaches the bottom of a small field, **the PLACE wins** — being paid for
  coming 2nd *and* for coming last in a field of two is a contradiction, and the
  place is the more specific statement.
- **`competitions.prize` STAYS as the headline stake**; `prizes` is the full
  table for the board. Two columns, two jobs. A contest given a table but no
  headline falls back to its top place on the tile, so it never shows nothing.
- **A TIE ACROSS A PRIZE BOUNDARY IS NAMED, NEVER RESOLVED BY ROW ORDER**
  (`prizeBoundaryTies`). `competitionStandings` numbers rows 1..n for DISPLAY
  and sorts equal scores in entrant order, so handing one of two tied reps the
  1st prize and the other the 2nd comes down to `participant_ids` order — the
  same arbitrary-order fault `raceWinner` reports as a tie instead. But a prize
  table is a PAYOUT and only a person can split it, so the board states it and
  an admin decides. Ties were rare when every contest was revenue; since the
  appointment and rate metrics (7e) they are routine.
  - **A TIE AT ZERO IS NOT A DISPUTE WHILE A CONTEST IS STILL RUNNING.** In week
    one everybody is on nothing, so the bottom of the board is one big tie
    straddling the last-place line — found in demo, where four reps on 0 spanned
    3rd through 6th. Same "week one of every contest" noise the gap line already
    had fixed ("$0.00 behind X" became "level with X"). Pass `todayISO` and a
    FINISHED contest still reports it, because then it is a real unresolved
    payout.
- **Surfaces.** The stake band lists both ends (short by nature — two to four
  rows, unlike a fifteen-rung ladder — so it wraps in place rather than hiding
  behind a collapse); each standings row carries what it is in line for; and the
  gap line names it ("$5,400.00 behind Stephen Long · **1st takes Steak
  dinner**"). The row chip sits in the BADGE ZONE with `manual` and `🎉 Earned`,
  because it is variable-width and only on some rows — anything after it would
  push the fixed columns a different distance on every row, which is the
  raggedness those measured columns exist to remove. It is hidden below `sm`:
  on a phone the name and the figure are what the row is for.
- **`fieldSize` rides with `rowCols`** so all four `StandRow` call sites get it
  at once — last place cannot be known from a rank alone.
- **The builder offers the next UNUSED place**, so clicking Add twice gives 1st
  then 2nd and never two of the same; the engine keeps only the first of a
  duplicate, so a silent duplicate would read as the editor losing a row. The
  last-place button disappears once one exists.
- 16 engine assertions (`test/comp-prizes.test.mjs`), each paired with a
  control, mutation-checked six ways: awarding last place in a field of one,
  last outranking an explicit place prize, a blank prize row rendering, every
  tie being flagged rather than only boundary ones, a duplicate keeping the last
  instead of the first, and a zero tie flagged on a live contest — each fail
  named tests. **One guard passed a mutation and was SHARPENED**: asserting a
  lone entrant is not last proved nothing against a table with a 1st-place
  prize, because `own` returns before the last-place line is ever reached. It
  now uses a table with a last line and nothing for 1st.
- 22 browser assertions: both ends on the band, exactly the four prize-bearing
  rows of six carrying a chip, the zero tie NOT flagged while running, the gap
  line naming the prize above, and the builder's place sequencing — with
  nothing clipped at 390/768/1280/1440.
- **The payload key is pinned and the pin survives a fixture regeneration** —
  mutation-checked BOTH ways: renaming `prizes:` in `handleSubmit` fails, and
  renaming it *and* regenerating the fixture from the broken code still fails.
  That second path is the one that would otherwise hide a dropped key.
- **Demo seeds a four-line prize table** on Top Closer (1st/2nd/3rd/last);
  without it every assertion about the table would have passed while proving
  nothing.
- Probe trap, the documented one again: a flat "is this text dark?" contrast
  check fails the **gold-filled Create button**, which has dark text on gold and
  is correct by design. **Measure against each element's OWN background.**

## The milestone moment (Decision 7i, Jan 2027)

**`clubCrossings` has always DETECTED every club crossing** — it feeds the
Dashboard's "recently happened" strip, which tells everyone ELSE — and the
person who crossed was never told anything. Per Keaton, the moment names **what
is next** ("$14,600 to the $25k Club"), which turns a milestone into momentum
rather than a full stop.

It lands on **My Card**, which also closes a gap from Decision 4: Keaton said
"their revenue club should definitely be added though" and it never was.

- **`clubProgress(value, ladder)` in `utils/standings.js` is the ONE rule** for
  "where am I on the club ladder", shared with the board and with 7j's clubs
  tile when that lands. They already draw the same pips, the same "N to the
  next" and the same gold rung two or three times over.
  - **THE CLIMB IS FROM THE RUNG BELOW TO THE NEXT ONE**, never across the whole
    ladder — measured against the full ladder the bar barely moves near the top,
    which is exactly where the clubs worth chasing are. Same rule
    `lockerProgress` follows. (Asserted: $175k between $100k and $250k reads
    50%, not 35%.)
  - **AN EMPTY LADDER IS NEVER COMPLETE** — a ladder nobody has configured has
    not been cleared, so a card cannot congratulate someone for a contest that
    does not exist. Same rule again.
  - A club is the **HIGHEST rung cleared — an identity, never a count.** That is
    the load-bearing difference from the prize locker, which is an inventory
    ("4 of 15"). You would never say "you're in 4 clubs".
- **YEAR LADDER, YTD REVENUE, and the strip says "YTD" out loud.** The rest of
  My Card follows the month picker, so an unlabelled longer-period figure beside
  it is the two-periods-in-one-card trap the goal block already has a rule
  against. Keaton picked YTD for the label.
- **The figure is REVENUE SOLD** (owner-credited + leads closed) — the same
  number as the hero directly above it and the same default the standings board
  counts by, so the card cannot disagree with the board about which club
  someone is in.
- **Its own strip, not a fourth thing in the hero**, which already carries
  revenue, commission and two ranks. It renders only where a year ladder is
  configured; with none there is no club to be in.
- A rep below the first rung reads **"Chasing your first club"** with the gap to
  it, never a blank — the first rung is still a thing to aim at.

**DEMO'S CLUB THRESHOLDS WERE UNREACHABLE AND THE WHOLE FEATURE WAS
UNEXERCISABLE.** They were seeded at the real Turf Time numbers ($100k/$250k/
$500k a year) while demo's entire roster tops out around $10k — so **nobody was
ever in a club, in any period**, and the board's club chips, its gap line and
this strip could not be driven without a database. That is the opposite of what
demo data is for. Now scaled to the demo deal set ($10k/$25k/$50k a year), which
puts one rep in a club and another chasing their first, so both paths render.
The live ladders come from `app_settings` and are untouched. **Check a demo
fixture is reachable by the demo data before trusting a green pass over it.**

- 8 engine assertions (`test/club-milestone.test.mjs`), each paired with a
  control, mutation-checked three ways: measuring the bar across the whole
  ladder, an empty ladder reading as cleared, and the gap printing the threshold
  instead of the distance — each fail named tests.
- 13 browser assertions at 390/430/768/1280: the club named, the YTD label, the
  gap to the next club, the bar at 3% (from the rung below) rather than 21%
  (across the ladder), the chasing-first-club path, and the Dashboard board's
  chips now rendering in demo at all.
- Probe note: the four clipped lines in "Your best ever" are the deliberate
  `truncate` on LABEL lines and are **pre-existing — verified by measuring the
  previous commit, same four, all `text-overflow: ellipsis`.** The probe now
  skips an intentional ellipsis on a label but still flags any clipped MONEY
  figure, since a truncated number reads as a real, smaller one.
- The step-8 guard on `Home.jsx` failed honestly; regenerated only after proving
  the write surface is byte-identical (12 lines, none added or removed, all five
  named writers intact) — +26/-1 lines, all reads and markup.

## Call-outs — a rep can start a contest (Decision 7a, migration 069, Jan 2027)

Per Keaton: "I'd also like reps to be able to do 'call outs' of their own so
rep x can set up their own mini comp and challenge rep y", then "you can do
more than one person as well if wanted AND you can even set up team call outs,
like a 3v3 for example a 3 people in a free for all", then — having first said
no approval was needed — **"Actually i changed my mind. It needs admin approval
for now"**.

Every contest until now depended on an admin setting one up, so the floor was
only ever as competitive as Keaton's calendar. This is also the one
notification that writes itself: somebody challenged you, by name.

**THE SCORING ENGINE ALREADY HAD THIS.** `matchup`, `individual` and `squads`
all exist and score correctly — a matchup runs through the individual branch
and `myEntryMatcher` matches it by id (checked, not assumed: a test builds a
call-out and runs it through the real `competitionStandings`). What was missing
was that a rep could not create a contest, and there was no challenge-and-accept
flow. **Nothing in `src/utils/callout.js` scores anything**; it is the flow, the
shape and the wording.

- **THE REP NEVER PICKS A TYPE — `calloutShape(n, mode)` derives it.** One
  person is a duel (`matchup`); two or more reveals the free-for-all / teams
  choice (`individual` / `squads`). A rep choosing between five entrant types
  and six credit modes is the 21-field admin builder, which is the thing
  Decision 7c exists to get away from.
- **THE ACCEPTANCE RULE DIFFERS BY SHAPE, AND HAS TO.** A FREE-FOR-ALL runs
  with whoever says yes (`any2`) — a decline is one fewer player, and it would
  be perverse for one no to kill four people's yes. A TEAM call-out needs
  EVERYONE (`all`), because `squads` scores by SIDE TOTAL and 3v2 is a
  formality rather than a contest. Those two words are what 069's RPC branches
  on, so the app decides the shape and the database enforces the consequence.
- **THE NAME WRITES ITSELF** ("Ann v Ben", "Ann v 3 others", "Ann's side v the
  rest"). A call-out is the one contest nobody should have to title, and making
  a rep invent one is a field that stops them starting it.
- **THE CHALLENGER IS NOT AN INVITEE.** `callout_invites` is only the people
  being called out — the challenger is in by having started it, and
  `participant_ids` carries them both so the board scores everyone. That is
  also why a free-for-all's floor is ONE yes and not two.
- **HOW LONG, not two dates.** A week / two weeks / a month, with the end
  derived and printed. A rep setting up a challenge on the spot should not be
  doing date arithmetic; the start is still a `DateField`.
- **A half-built call-out is an ERROR, never a broken contest.** `buildCallout`
  returns `{ error }` for no invitees, no dates, an end before the start,
  calling only yourself out, or a team call-out with nobody on the other side.
  **Sides need not be even** — `squads` allows 2v4 and sometimes that is the
  joke.

**THE STATE MACHINE IS IN THE DATABASE** (069's `respond_to_callout` /
`approve_callout`, SECURITY DEFINER, proven by the SQL harness). The app never
writes `callout_state`; RLS refuses it. `nextCalloutState` in `callout.js` is
the SAME RULE written out **for DEMO MODE, which has no database at all** —
the same arrangement as `dealManagerId` / `schDealManager_`, and its branches
are in the same order as the SQL's so the two read side by side. **CHANGE ONE
AND CHANGE THE OTHER**; eight SQL assertions pin the branches it claims
(`--- PARITY with utils/callout.js nextCalloutState ---`), so the two copies
are provably in step rather than hopefully.

- **A CALL-OUT THAT IS NOT RUNNING IS NOT A CONTEST.** `competitionStatus`
  reads DATES only, so a pending call-out whose window had already started
  would render as live and score. `calloutIsRunning` filters `sorted`, which
  every tab, tile and standings build downstream reads. Pinned as a CALL-SITE
  rule guard, not a value test — the fault class found in My Card under 7h was
  a helper that was never called.
- **DECLINING IS QUIET, and that is a DATABASE rule** (069's read policy shows
  a non-active call-out only to an admin, the challenger, or someone invited).
  So the UI never has to hide a row the viewer should not have received; it
  just does not make a performance of the button.
- **ACCEPT FIRST, APPROVE SECOND.** The other order has an admin reviewing
  challenges that then get declined. The gate is a SETTING
  (`callout_requires_approval`, seeded ON) because "for now" means he will want
  to loosen it; a missing key reads TRUE.

**Surfaces — three panels, ABOVE the tabs** ("anything needing an answer sits
above the contests"), because an answer is an ACTION and is not scoped to
whichever tab someone happens to have open: **`CalloutInbox`** (waiting on you —
who challenged you, what is being scored, the stake, I'm in / No thanks),
**`CalloutApprovals`** (admin only), and **`MyPendingCallouts`** — one quiet
line so a challenger's own call-out does not simply vanish after they send it,
being neither live nor in their own inbox.

**The one permission widening, and how narrow it is:** a **"Call out" button
for everyone**. Everything else on the page stays behind `canManage = isAdmin`.
Creating a contest exposes nothing — competitions carry no money, and standings
are computed in the browser from the deal feed the viewer already reads. State
that when anyone asks.

- **`PersonPicker`'s prop is `users`, NOT `people`** — passing the wrong name
  hands it an empty roster, so the search matches nobody and no option ever
  renders. It reads exactly like a broken picker. The browser probe caught it;
  **the probe was right and the code was wrong**, which is the other half of the
  "check the selector first" rule.
- 25 assertions (`test/callout.test.mjs`), each paired with a control, plus 3
  call-site rule guards. Mutation-checked EIGHT ways: a team call-out running
  3v2, a duel that is not a matchup, a pending call-out sitting among the live
  contests (engine AND page), the challenger invited to accept their own, a junk
  state passed through, a one-sided team call-out allowed, and the approval
  queue opened to non-admins — each fail named tests. 32 SQL assertions.
- 37 browser assertions across two identities, ending on the real claim: a rep
  creates one, the invitee is asked, the admin approves it, **and it becomes a
  contest tile**. Also pinned: a rep is offered no approval control, neither
  pending call-out appears as a tile, the mode choice is withheld until there
  are two people, and nothing clips at 390/768/1280.
- Demo seeds two call-outs mid-flow (one waiting on Stephen, one in front of
  the admin) — without them every assertion about the two panels would have
  passed while proving nothing.

## Revenue clubs absorb a prize (Decision 7j, Jan 2027)

Per Keaton, asked whether the revenue clubs and the prize locker should be
merged: **"I say the clubs are in there as a standing thing and I'd probably
want to include prizes on them with only some of the higher tiers."** Simpler
than the recommendation and better — **nothing merges**, and the club ladder
gains the one thing it was missing.

They were always the same structure with one load-bearing difference: **a club
is an IDENTITY** ("you're in the $35k Club" — singular, the highest rung
cleared), **a locker is an INVENTORY** ("4 of 15 prizes" — everything earned).
You would never say "you're in 4 clubs". Both are right for their purpose, so
neither adopts the other.

- **NO MIGRATION.** `standings_clubs` is an `app_settings` value and
  `clubLadder` spreads the stored row, so a `prize` key rides through for free.
  The whole change is the editor, the renderer and five engine helpers.
- **ONLY THE HIGHER RUNGS CARRY A PRIZE, AND THAT IS THE POINT** — if every
  rung paid, the prize rungs would stop reading as the ones worth chasing and
  the ladder would be a locker with different wording. A rung with no prize is
  the normal case and renders as **a name and a dash**, never a blank where a
  prize would be, which reads as a missing one.
- **THE NEXT PRIZE IS NOT THE NEXT CLUB.** Most rungs pay nothing, so the prize
  a rep is chasing can be several rungs above the club they are chasing — the
  difference between "$2,400 to the $15k Club" and "$27,400 to the steak
  dinner". `nextClubPrize` finds it by asking PER RUNG, never by indexing: the
  same rule 067 had to learn for the locker's `next`, where a count said
  nothing about where the gap was.
- **A PRIZE EARNED STAYS EARNED even though a CLUB is only the highest.**
  `earnedClubPrizes` returns every prize rung cleared — the locker's own rule
  ("they earn every prize they hit, not just the one they end on"). That is
  precisely what lets the two ideas share one ladder without fighting.
- **NO FIRST COME** (the locker's rule again): the tile shows **"N in"** per
  rung, which is a COUNT of who has reached it, never a claim on it. Four reps
  at $50k is four prizes. **The thing to price before setting thresholds**: a
  prize rung pays once a year per rep and the headcount is the control, so set
  the threshold accordingly rather than adding a race to claim.
- **CLUBS KEEP THEIR OWN SEMANTICS and no number moves.** `clubProgress` —
  shared with the Dashboard board and My Card's milestone strip — is untouched,
  asserted: the same figure against a ladder with prizes and one without gives
  the same club, the same next rung, the same bar and the same gap. A rep must
  never be in the $25k Club on one screen and another on the next. Clubs also
  take **no Exclusions**, deliberately.

**Surfaces.** A **standing tile on the Competitions page, pinned above the
running contests** and rendered in BOTH live branches — a standing tier does
not stop existing on a week when no contest happens to be running, which is the
whole difference from a competition. It is **the one contest that never ends**,
so where every other card carries a date range this one says **"all year"**; a
countdown would be meaningless. The ladder is **biggest-first** (Keaton's
earlier call on the locker: "smaller prizes on bottom and they scroll up to see
the bigger items"). An **outlined pip marks a rung that pays, a filled one is
cleared** — fill and shape, never hue alone, the rule the gold seal had to
learn. The editor gains one optional **Prize** field per rung.

- **THE EDITOR'S SAVE MAP IS THE WRITE, and it rebuilds each row explicitly**
  (`{ at, name }`), so a key it does not list is thrown away SILENTLY on the
  first save — the fault that nearly shipped 067's per-prize metric and 7d's
  exclusions as features that destroyed themselves. Pinned by a rule guard, and
  **that guard had to be SHARPENED after it passed its mutation**: a bare
  `/prize/` was satisfied by the COMMENT explaining the line. It now strips
  comments and asserts the assignment (`row.prize =`). A blank prize is omitted
  rather than stored as `''`, so a rung that pays nothing stays a plain rung.
- **Considered and rejected: making clubs a permanent locker contest.** One
  engine, and clubs would inherit prize photos and the Hall of Fame for free —
  but a contest can be deleted, has a countdown, appears in Live and carries
  exclusions, all wrong for a standing recognition tier. It would need four
  flags saying "this contest isn't really a contest".
- 11 engine assertions (`test/club-prizes.test.mjs`), each paired with a
  control, mutation-checked five ways: the next prize reading as the next club,
  only the highest prize counting as earned, the ladder rendering
  smallest-first, a blank prize counting as one, and the editor dropping it on
  save — each fail named tests.
- 25 browser assertions at 390/768/1280/1440: the tile, "all year" with no
  countdown, biggest-first **measured by `getBoundingClientRect`**, both prizes
  named, the dash on the unpaid rung, the "N in" counts, the outlined pip, the
  editor round-trip showing `["", "Steak dinner for two", "Scottsdale golf
  weekend"]`, and nothing clipped.
- **PROBE TRAP, and three of the four failures were mine**: the tile's own
  header reads "$10k Club · $14,600.00 to $25k Club", so an `indexOf` search for
  a rung name finds the HEADER and reports the ladder as out of order. Measure
  the DOM. A fourth checked the FIRST prize input, which is the $10k rung and
  correctly empty — it was asserting the opposite of the feature. And the order
  check first passed on its own **null branch** (`first tile y-1`); it is now
  anchored on the Your-spot strip, which is asserted present.
- Demo seeds prizes on the top two year rungs — without them every assertion
  about the tile would have passed while proving nothing.

## Brackets — knockout rounds (Decision 7b, migration 069, Jan 2027)

Picked by Keaton from the Enzy / RepCard reading: seed eight, three rounds, a
final. The spec called it "the only genuinely new engine work in Competitions"
and that was right — every other 7x decision composed with something that
already existed.

- **A BRACKET ROUND IS A PAIRING; A 038 ROUND IS A DATE RANGE — and a bracket
  COMPOSES the two rather than duplicating either.** The Nth knockout round is
  scored over the Nth date round, through `roundStandings`, which is the same
  scorer everything else on this page reads. Giving a bracket its own
  start/end would be a second definition of a round's window and the two would
  drift; it also inherits credit modes, exclusions, `comp_excluded`, canceled
  deals and the appointment metrics for free. **A bracket with fewer date
  rounds than it needs does not guess** — the later rounds read `upcoming`,
  nobody advances, and no champion is invented.
- **IT IS A FLAG, NOT A TYPE** (`bracket.on`), the same call the prize locker
  made in reverse: `type` answers WHO competes and a bracket does not change
  that. So it composes with the entrant types and needs no seventh
  `COMP_TYPES` entry. `isBracket` is declared up beside `isLocker`, not in the
  bracket section at the foot of the file, because `templateFor` reads it —
  a `const` read above its own declaration builds fine and throws when that
  line runs (the `no-use-before-define` rule caught it).
- **THE CLASSIC SEEDING ORDER, so #1 and #2 cannot meet before the final.**
  `seedPositions(8)` is `[1,8,4,5,2,7,3,6]`, built by the standard recursion
  (a bracket of 2n is the bracket of n with each position followed by its
  mirror). A naive 1v2, 3v4 pairing is the thing seeding exists to prevent,
  and is asserted against. A field is padded to the next power of two, so six
  entrants give the top two seeds a **bye** — which resolves without a round
  being played.
- **A LIVE ROUND SHOWS BOTH SCORES AND ADVANCES NOBODY.** A half-run week is
  not a result, and the next round cannot be drawn from one. Only a round that
  has ENDED decides — or a bye, or an admin override.
- **A TIE ADVANCES THE HIGHER SEED, and this is the ONE place on this page
  where a tie is resolved at all.** Everywhere else a tie is named and left to
  a person (`raceWinner`, `prizeBoundaryTies`) because nothing forces a
  resolution; a bracket is the exception that proves that rule. The seed is a
  deliberate, admin-ordered fact — unlike `participant_ids` order inside a
  standings list, which is incidental — so it is a real tiebreak, the same
  shape as a league's regular-season record. It is still FLAGGED and the card
  says "Level on the week — the better seed advances". **0–0 counts**: a week
  where nobody sold still ends.
- **ROUNDS ARE NAMED BY DISTANCE FROM THE FINAL** — Quarters · Semis · Final —
  never "Round 3". Only a bracket of 16 needs a plain number, and only at its
  top.
- **`bracket.winners` is an admin override per match**, keyed `r<N>m<M>`, and
  clicking the current winner CLEARS it so a match can be handed back to the
  scores. The builder's payload **carries `winners` through untouched**
  (`{ ...competition.bracket, on: true, seeds }`) — rebuilding the object from
  the form alone would wipe every override on the next save.
- **Surfaces.** Per the spec, **a tree does not fit a phone**, so the card
  shows ONE ROUND AT A TIME with the path above it and the knocked-out
  **named** below — being named after you are out is a record of having been
  in it. It opens on the first unfinished round (`bracketFocus`). A real
  bracket diagram needs four columns and connector lines; at 390px that is
  either unreadable or sideways-scrolling.
  - **THE BOARD REPLACES THE RANKED LIST.** A knockout has no standings, it
    has pairings, and showing both would invite the question of which one
    decides it.
  - **The 038 round chips are SUPPRESSED on a bracket** — found in the
    browser, not by eye: the card rendered two rows of round pills, each
    selecting a round, and the chips switch a standings list the board
    replaces. The rounds still date the stages; the path is what selects one.
- **The Bracket template arrived WITH the feature**, which is the slot 7c's
  guard was holding ("a Bracket button that silently produces an ordinary
  head-to-head is worse than no button"). That guard was REVERSED, not
  deleted: it now pins that the template actually sets `bracket.on`, since a
  template that moved the dropdowns and left the flag false is exactly the
  silent no-op the original existed to prevent. `templateFor` checks the
  bracket FIRST — it is an individual revenue race plus a flag, so
  `top_closer` would otherwise claim it and re-opening the contest would offer
  to strip the bracket.
- 16 engine assertions (`test/comp-bracket.test.mjs`), each paired with a
  control, mutation-checked six ways: naive seeding, a tie leaving the bracket
  stuck, a live round advancing the current leader, a bye not advancing, every
  round scoring the whole contest window, and numbered rounds instead of named
  ones — each fail named tests. **One guard passed its mutation and was
  SHARPENED**: the shared-scorer test put every deal inside week one, so
  scoring the whole contest window gave identical figures and the test passed
  against a build that ignored the round entirely. It now carries a week-three
  deal and asserts the two readings differ.
- 29 browser assertions at 390/768/1280/1440 across two identities: the path,
  the four-of-eight Out list named with its round, the board opening on the
  round that is running, one control per stage, a decided round printing its
  figures, the eight override controls on round one, a rep offered none, and
  the builder's template.
- **The payload key is pinned and the pin survives a fixture regeneration** —
  mutation-checked BOTH ways, including regenerating the fixture from the
  broken code, which is the path that would otherwise hide a dropped key.
- **Demo seeds a live bracket** (`comp-bracket`, eight reps, three weekly
  rounds with the first already run) — without it every assertion about the
  board would have passed while proving nothing, since no other demo contest
  has `bracket.on`.
- **Three of the four initial browser failures were the probe's**, all
  documented traps: `innerText` UPPERCASES css-transformed text (so the heading
  reads `OUT`); each Out chip is an outer span wrapping an inner one, so a
  naive count doubled; and an assertion written against round one failed
  against a board correctly opening on the semis. The fourth was real — the
  duplicate round chips above.

**Decision 7 is complete.** Shipped: call-outs (7a), brackets (7b), the
builder rework (7c), Exclusions (7d), the appointment metrics (7e), prizes by
place (7f), the tiles (7g), the winning moment (7h), the milestone moment (7i)
and clubs absorbing a prize (7j).

## Admin is a TAB for admins (Jan 2027) — reversing part of Decision 1

Decision 1 folded **Admin + Import into the account menu**, per Keaton, to get
the phone nav from ten items (560px on a 390px screen, needing a sideways
swipe) down to five tabs. That was right for the rep nav and WRONG for Keaton,
who reported it as **"I don't have an admin page anymore"**.

**THE PAGE WAS NEVER GONE — it was behind a control that does not read as one
on a phone.** On a laptop the account button renders "Keaton Shaker · Turf Time
· KS ⌄", which is obviously a profile. At 390px it collapses to a bare
**two-letter circle**, and he read it as a logo. Behind that circle was the
ONLY route to Admin and Import. His words: "makes sense to have it tucked in
there on the laptop, but the app version doesn't have a profile button".

- **The fix is a SIXTH NAV ITEM gated to `roles: ['admin']`**, so a rep's and a
  manager's nav is still the five we designed — it is a sixth tab only for the
  people who can open it. Measured at 390px: **6 tabs × 65px, no overflow, no
  clipped label**; reps and managers still measure 5 × 78px.
- **The menu entries STAY.** This is a second door, not a move — Keaton likes
  it tucked away on the laptop, and the sidebar there is icon-only so a sixth
  icon costs nothing.
- **It was NOT put in the top bar**, which was the obvious first idea. Both
  side blocks of `NavBar` are `w-28 sm:w-48` and must stay EQUAL or the centred
  `<h1>` stops being centred; at 390px the bell (44px) and the account button
  (55px) already nearly fill 112px, so a third icon would have overflowed.
- Mutation-checked: opening the tab to `ALL` fails the harness's "a rep and a
  manager are offered no admin route ANYWHERE" assertion.

**THE LESSON IS ABOUT THE PHONE, not about Admin.** A control whose only
affordance is a person's initials is invisible on a phone. Before putting
anything behind the account menu again, ask whether it is reachable by someone
who has never been told where it is.

## The Dashboard rebuild (Decision 2, Jan 2027)

Per Keaton, from an approved mockup. The page was **3,863px** with the teams it
exists for starting at **1,889px**; it is now **~1,570px** at 1280 with the
summary at the top. Order: **summary box → records → standings → team rows**,
with the two charts behind a glyph.

- **ONE SUMMARY BOX replaces the five KPI tiles AND the goal card.** Two cards
  were answering one question — what the company sold, and whether that is
  enough. Revenue is the headline; **total job price is its own SUB-LINE, never
  a chip beside it** (per Keaton) so both figures carry their own label and
  neither can be read as the other. Then the goal bar, the pace line, then
  **six chips in two rows of three: Ran · Closed · Close% / Avg deal · Markup ·
  Commission**.
- **`closeRatio` IS THE SHARED DENOMINATOR RULE — the card calls the same
  helper the table below it does**, and a REP scope reads its own side via
  `closeRatioSide`. Rolling a second expression here is how the Dashboard and
  Advanced stats came to print two different Close ratios for one person.
- **AVG COMM % IS THE ONE FIGURE DELETED rather than relocated** (per Keaton:
  "arent they the same thing?"). It is `repCommission ÷ baseline`; markup is
  `(job − baseline) ÷ baseline` — the same quantity either side of deductions.
  It goes because **Commission $ and Revenue are both on the card, so comm % is
  one chip divided by another**, while markup is derivable from nothing else
  there. `markupPct` is NOT on `totals` and is derived in the page.
- **The month's revenue stays inside the goal**, and it is not a repeat of the
  headline: the headline follows the DATE RANGE, the goal follows the MONTH, so
  they coincide only on the default MTD preset. Avg job price rides under Avg
  deal for the same reason — nothing is quietly lost.
- **TEAM ROWS ARE `rank · name · ran · closed · % · revenue · trend`, and NO
  ICONS** (per Keaton — icons are a rep-level thing and live on the team page).
  `RowCells` replaced `StatCells` + `GoalCell`, so every row type in that table
  changed together and the drilling, in-place team expansion, rep deal panels
  and total row are untouched.
  - **THE COST, stated because it is real: Markup, Commission, Goal and Set are
    no longer side by side across teams.** They follow the SCOPE now — click a
    team and the summary box's chips are that team's. Nothing is unreachable,
    but comparing five teams' commission at a glance takes five clicks. The REP
    LEADERBOARD below is untouched and keeps every column plus Copy table,
    which is the board Keaton actually pastes into a meeting.
  - **THE RED-FLAG FLOORS WERE KEPT, deliberately.** `perf_floors` is
    admin-editable (Admin → Settings) and its ONLY surface was the Set column.
    Dropping it would have left that panel driving nothing — the same silent
    staleness as the `rep_goals` mirror. `flagSet` now colours the activity
    cell, which is what the floor measures.
- **The records strip lost its sub-text** (per Keaton: one line). The count is
  already in the header, so "6 company · 6 team · 6 rep" only broke it down.
- **Standings moved DOWN.** It used to lead the page, which put a board of
  names above the company's own revenue. The full board is under Comps; this is
  the teaser, and one engine is behind both.
- **The charts are behind a bar-chart GLYPH beside the date pill** (per
  Keaton — a glyph, not a worded button, so it does not compete with the pill).
  They are the tallest blocks here and the least looked at, so closed by
  default.

**TWO FAULTS OF MINE, both caught before pushing and both worth remembering:**
- **A `useMemo` placed after the `if (loading)` early return is React error
  #310** ("more hooks than the previous render"), and the ErrorBoundary
  swallows it into "Something broke on this page" — the page renders *nothing*,
  with no `pageerror` for a probe to catch. Hooks go above every return.
- **A JSX comment cannot be the expression inside `{cond && ( … )}`** — it
  parses as two expressions. Put the comment above the condition.

**PROBE TRAPS, two more in the same family as the rest of this file:**
- **`innerText` UPPERCASES CSS-transformed text.** The `TH` class carries
  `uppercase`, so a case-sensitive regex for "Ran · Closed · Close %" fails
  against a header that is rendering perfectly. Fourth time this session.
- **`document.documentElement.scrollHeight` DOES NOT GROW in this layout** —
  the scroll container is inside it, so a page-height probe reads the viewport
  height and a fully-rendered page looks empty. Measure `main`, and verify
  block ORDER from `main.innerText` (which follows DOM order) rather than from
  `getBoundingClientRect` on text matches, which happily finds the first
  coincidental match at the top of the page.

## The laptop layouts (Decision 8, Jan 2027)

Decisions 1–7 were drawn at 390px on purpose — reps are in the field and the
phone is the harder constraint. But payroll is run from a laptop, the Dashboard
is a desk page and My Card is the default landing spot, so each needed a second
shape. Keaton's instruction was **"let's go page by page"**.

**MEASURED, not eyeballed, at 390 / 768 / 1280 / 1400 / 1920** — `main`'s
scrollHeight plus every leaf element checked for `scrollWidth > clientWidth`,
with a deliberate ellipsis on a label skipped and any clipped MONEY figure
still flagged. Dashboard **1,608px → 1,059px** at 1400; My Card **1,790 →
1,655** for a rep with leads; the Team page was already a good laptop page at
844. **Nothing clipped and no sideways scroll at any width.**

- **THE BREAKPOINT IS `xl` (1280), NOT `lg`.** `lg` is 1024, which every iPad
  meets in landscape — the mistake the tablet pass already paid for. A layout
  that needs two columns of figures belongs at `xl`.
- **EVERY CHANGE IS ADDITIVE: the phone shape still renders below `xl`.** Each
  of the three is a second rendering of the same figures, never a replacement,
  and each is pinned that way (`hidden xl:block` beside `xl:hidden`). A
  five-column table on a 390px screen is the failure this guards against.

**The Dashboard.**
- **THE TEAM TABLE AND THE STANDINGS BECOME PEERS**, side by side, so
  reporting and recognition are visible at once — on the phone the standings
  is a whole screen above the teams, so the order there stays summary →
  records → standings → teams.
  - **The split is `1.5fr 1fr`, table-favoured, never even.** The table
    carries six columns of figures against the board's name-and-two; an even
    split clipped the Commission column, measured. `StandingsBoard` takes a
    `className` and is given `xl:order-2` so it sits to the RIGHT while the
    table stays first in the DOM.
- The six chips become **one row with dividers** (`divide-x` on the ROW, so
  nothing is added to `SumChip` and the phone keeps its 2×3 grid), and the
  **goal sits beside the headline** rather than under it — the divider flips
  from a top border to a left one at the same breakpoint.
- **Deliberately NOT done: refilling the columns cut in November** (markup,
  avg deal, set). There is room at this width. The cut was deliberate and the
  point of the width is breathing room, not more data.
- Known, pre-existing: the `GoalEditor` rows overflow their flex box by 8px at
  **every** width including 1600, so it is intrinsic to that input and not the
  two-column split; no figure is clipped.

**My Card — this REVISES the earlier "it stays a single column" trade** (per
Keaton: "yes let's visit a different view for laptop"). The win is one change:
**the two stat groups become ONE TABLE**, self-gens and leads as rows, the four
stats as columns, so 36% closing on self-gens sits directly above 33% on leads
instead of being two stacked blocks compared by scrolling.
- **A TOTALS ROW TOTALS EVERY COLUMN, AND A RATE IS COMPUTED, NEVER AVERAGED.**
  Keaton asked to "average the closing rate between self gens and leads"; the
  arithmetic is the pushback. **A mean of two rates is not the rate of the
  combined population**: 5/14 is 35.7%, 2/6 is 33.3%, the mean is 34.5%, but 7
  closed ÷ 20 ran is **35.0%**. Trivial there and ugly when the populations are
  uneven — 100 self-gens at 40% and 2 leads at 0% averages to 20% against a
  true 39%. So it is `rateOrNull(tClosed, tRan)`, the same rule every other
  rate on the site uses, which also means it can never disagree with the rows
  above it.
- **BLANK, NOT A DASH, where a label already explains the absence** (per
  Keaton). The Leads row's "Appts set" cell is EMPTY: the row says Leads, so
  the reader already knows the rep did not set them, and a dash plus a caption
  were both explaining what two labels already said. `<Cell blank />`
  short-circuits to an empty `<td>` — which is not the same thing as rendering
  the em dash `pct(null)` would give.
- **19 set against 20 ran is honest and stays.** On the Totals row a rep can
  have sat more appointments than he booked, because some were another rep's
  leads. It invites a double-take; the alternative was hiding a true figure to
  avoid one. There is deliberately **no rate under Appts ran** on that row —
  its denominator would be `set`, which does not cover the leads.
- The two recognition cards (Contests · Your best ever) sit side by side. The
  approved drawing paired Contests with **"Open deals"**, which was never
  built as its own block (the stat drill-down serves it), so the pairing is
  with the adjacent card instead — stated rather than silently substituted.
  **A FLEX, not a 2-column grid**: "Your best ever" is conditional, and with
  one child a grid leaves half the row empty while `flex-1` fills it.

**The Team page.** The row's packed sub-line becomes **real columns with
headers, EACH NAMING ITS OWN DENOMINATOR** ("of 19 held", "of 4 sat") — which
is what stops a rate being read without knowing what it is a rate of. Column
headers are what the phone cannot afford, which is why the one packed line
survives there.
- **The columns are fixed-width and LEFT-aligned**, so the figures start on
  one x down the list — the same rule the Competitions board had to learn
  (measured: two x positions, one per column).
- **THE DENOMINATOR NOUN COMES FROM `sides()`, never written out at the call
  site.** It is "held" for a setting unit and "sat" for a closer, resolved by
  `closeRatioSide`. Hard-coding a noun here is how the Dashboard and Advanced
  stats came to print two different Close ratios for one person.

**Still NOT built from Decision 8, and deliberately**: the builder's left rail
and the preview beside the form (7c already records that as "a layout
restructure rather than a content fix", left for a focused pass), and the Comps
club hero with the ladder laid out left to right.

- 7 assertions (`test/laptop-layouts.test.mjs`) — the two arithmetic rules plus
  the call-site rules a measurement cannot catch — mutation-checked six ways:
  the totals rate as a mean, the Leads cell as a dash, the table rendering on a
  phone, the rep list losing its columns, an even Dashboard split, and the
  board on the left each fail named tests.
- 25 browser assertions. **Three of the first four failures were the probe's**,
  each a documented trap: the admin has NO leads so the Leads and Totals rows
  correctly did not render (**check the fixture is the one you meant** — rerun
  as Stephen, who has 2 lead closes); the denominator noun `sat` was missing
  from the probe's alternation; and a `[^}]+` in a source regex could not cross
  the `}` inside `${s.ran}`. The code was right in all three.
- **Demo cannot drive the totals RATE** — its appointment store is empty, so
  `ran` is 0 and the rate blanks. That is why the arithmetic is pinned in node
  and the browser only checks the sums.

## One labelled-figure primitive (Decision 3, Jan 2027)

Decision 3 asked for "a shared row component" across the Dashboard and the
leader's team page. **Half of that request was right and half would have made
the code worse**, so only half was done — say which, rather than reporting the
decision as shipped.

- **DONE: `Figure` in `src/components/ui`.** `Fig` on `/team` and `SumChip` on
  the Dashboard were the same five lines at two type sizes, which is how one
  card's labels end up a different size from another's. One component, `size`
  `sm` (the in-expand figure: 9/15/11px) or `md` (the summary chip:
  10/17–19/11px). **Measured before and after — every size is unchanged** (6
  chips at 10/19px, 6 team figures at 9/15px).
- **NOT DONE, deliberately: merging `RowCells` and `Row`.** They look like the
  same idea and are not. **`RowCells` emits two `<td>` elements** for a table
  row; **`Row` is a standalone clickable CARD** with a rank, flag icons, a
  sub-line, an expand and a chevron. A component that renders either would be
  worse than two clear ones — and the thing Decision 3 was protecting against,
  two definitions of the same FIGURE, is already prevented by `closeRatio` /
  `closeRatioSide`, which both call. This is the same judgement
  `test/breakdown-activity.test.mjs` exists to protect: two expressions that
  read alike can answer different questions.

## The leader's team page (`/team`, "My Team" under Card)

Per Keaton, from an approved mockup. Kept SEPARATE from the Dashboard even
though five of its seven blocks are identical: Card is you and your people,
Stats is the company. `/team` had been a redirect to `/home` since the old
Team page was deleted; this reclaims the path.

- **SCOPE DECIDES THE ROWS.** A director, VP or admin sees the teams and drills
  into one with a breadcrumb back; everyone else opens straight onto their own
  team, because there is nothing else for them to pick. Tapping a rep expands
  in place. **No role guard** (per Keaton: "i dont see the harm in reps seeing
  the new manage pages") — it exposes nothing the company-wide Dashboard
  leaderboard does not already show every rep.
- **THE ROW SUB-LINE IS `ran · closed · %`, never a headcount** — per Keaton the
  single most valuable change in the design, because one number cannot separate
  two different problems. A rep running 36 appointments and closing 2 has a
  CLOSING problem; a rep running 19 and closing 1 has an ACTIVITY problem.
- **WHICH ran/closed A PERSON'S ROW SHOWS IS `closeRatioSide`**, the shared rule
  in `utils/salesRole.js` — never an expression rolled here. That is the whole
  reason the function exists: the Dashboard and Advanced stats each had their
  own and one person read two different Close ratios on two screens. A GROUP
  (a team row) is always the setting unit and uses `setRan`/`deals`, the
  `!isPerson` branch every page keeps.
- **COMMISSION IS `repCommission` — setter + closer, NEVER `+ overrides`.**
  `buildPerformance`'s per-rep `commission` is already that rep's own share.
- It reads **`fetchCompanyDeals()`, never `fetchDeals()`** (a rep's restricted
  feed would report one person's work as their whole team's), and
  `saleOwnerId` for last-sale ownership — not `setter_id || closer_id`
  written out again.
- **THE FLAGS ARE ONE LINE OF FACT WITH A NUMBER IN IT** (`utils/teamFlags.js`),
  bare icons on the row, explained only on expand (per Keaton: "I dont want the
  red description"). 😴 `No sale in 45 days` — a rep who has NEVER sold is not
  quiet, there being no day to count from. 📉 `Close rate 24% → 6% since
  November` — the rate must at least have HALVED from a rate worth having
  (`SLIDE_FLOOR`), because without a floor 4% → 1% "halves twice over" and says
  nothing. 🏆 `Best month ever — beats $94,100, October` — via `personalBests`,
  so "best" is not defined twice, a tie is not a record, and **it is about the
  CURRENT month**: a huge December does not flag in January. An AWAY rep gets
  no flags, the rule `repFlags` already follows.

**THE PERMISSIONS HARNESS MUST OPEN WHAT A PAGE COLLAPSES.** This page hides
every per-rep figure — revenue, commission, the funnel — behind a row click,
and `test/browser/permissions.browser.mjs` snapshotted the page closed. Proven
by mutation: adding an `Override` figure to the rep expand left **all 10
assertions green**. The harness now drills into a team and expands a rep before
snapshotting. Any future page that collapses detail needs the same treatment —
a test that never opens the drawer proves nothing about what is inside it. The
harness also **starts its own preview server** now: it silently reported 0/10
against a dead one twice in one session, which looks identical to a
catastrophic permissions failure.

**A CHARACTER COUNT IS A PROXY FOR "DID THIS RENDER" AND IT MISREADS A SHORT
EMPTY STATE.** A rep's own team over a one-day range is 239 chars of fully
working page, under the harness's 300-char floor. `/team` is asserted on its
own eight date presets instead, which render in every state — a stronger claim
than length, not a weaker one.

## Goals flow DOWN (Decision 5, Jan 2027)

Per Keaton on the old goals page: *"no one uses it and the information doesnt
really go anywhere."*

**THE CAUSE WAS NEVER THE UI, which is why removing the page in December did
not fix it.** Goals flowed **UPWARD**: fifteen people each set a personal
number in `personal_goals`, the monthly revenue one mirrored into `rep_goals`
scope `'rep'`, and a team's target was the **SUM of its members' rows** —
fifteen people's homework producing a figure nobody asked for, against which
nothing was ever measured.

Now the company goal is the only number anyone sets from scratch, and
everything below is derived from it.

- **`resolveScopeGoal` (`src/utils/scorecard.js`) is the one resolver**, and
  `teamGoalShare(companyGoal, members, companyHeadcount)` is the one definition
  of a team's share — exported, because the goal card and the per-row Goal
  percentage in the breakdown both need it and must never disagree about the
  same team's number.
- **THE SPLIT IS BY COUNTED HEADCOUNT, not by last year's revenue share.** My
  call, and the reason is that a share has to be defensible to the team and
  has to MOVE when the team does: last year's share rewards the team that did
  well, punishes a new one, and cannot follow three people transferring in.
  `members` is the COUNTED headcount (migration 062), so a flex or away rep is
  already out of it.
- **THE DIVISOR COUNTS CURRENT TEAMS ONLY** — not "Unassigned" (the bucket that
  exists so the rows sum to the company total) and not a HISTORICAL team (a
  dissolved one whose lead has moved on). Neither has anybody who could own a
  target, so counting their reps would shrink every real team's share and park
  the difference on a row nobody reads. Excluding them is also what makes the
  shares add back to the company goal.
- **Each share rounds independently**, so five teams can come to a few dollars
  either side of the company figure. That is fine and is deliberately NOT the
  whole-cents remainder rule from `commission.js`: that rule exists because
  somebody is paid the money. Nobody is paid a goal.
- **ZERO AT EITHER END YIELDS NULL, never `Infinity` or `NaN`.** A team whose
  reps are all flex or away counts nobody, and the company divisor is a sum of
  those — so both ends really can be zero, and a bare division would render as
  a goal.
- **NO COMPANY GOAL MEANS NO TEAM GOAL.** A share of nothing is not a target;
  the card falls back to its labelled "Auto: 3-month avg ×1.1" instead.
- **A SHARE IS NOT A CUSTOM GOAL.** `isCustom` used to drive both the card's
  label and its Reset button, and a share is neither: nobody set it and there
  is no stored row to delete. The label now reads **"Share of the company
  goal"**, an override reads **"Set for this team"**, and Reset appears only
  where there is something to reset — which is the one control that puts a
  team back on its share.
- **A REP HAS NO GOAL AT ALL, and stale rows are deliberately NOT read.**
  `rep_goals` scope `'rep'` survives as history. A target nobody can edit is
  worse than the auto average, which at least says in so many words that it is
  automatic. The per-rep Goal slot is gone from the breakdown's phone rows
  too — a permanently empty labelled slot reads as a missing figure, not as a
  level that carries no target.
- **My Card no longer writes anything.** Its goals card, its `personal_goals`
  upsert and the `rep_goals` mirror are all gone; it also stopped fetching
  `weekly_stats`, which only ever fed `repProduction`.

**PERMISSIONS — the one thing this pass widened, and it is narrow.** Per
Keaton, *"us and managers can edit that number as well"*, so a TEAM's goal is
editable by an admin, by that team's own lead, or by the lead's direct
manager. That is **exactly** the set `rep_goals` RLS (024) already permits for
a row whose subject is the head, so the pencil can never promise a write the
database will refuse. Company, office and weekly goals stay admin-only — they
are the company's revenue number. No read widened, and no override money is
anywhere near this.

- **THE PERMISSIONS HARNESS NOW SNAPSHOTS TWO TEAM SCOPES**, because the gate
  depends on the scope and one snapshot of the default (company) view stopped
  answering for the page. It checks that a lead reaches their OWN team's editor
  and NOT another team's. Same lesson as the `/team` expand and the Records
  tab: a harness that only ever sees one state proves nothing about the others.
  Mutation-proven — opening the gate to every team node fails that test by
  name.

**A FABRICATED TEST NODE PROVED NOTHING, AND THE BROWSER CAUGHT IT.** The first
version of `test/goals-flow-down.test.mjs` hand-rolled `{ level: 'team', stats:
{ members } }` and passed — against a shape `pickScope` does not produce. **A
team node's `stats` is `t.totals`**, which holds the money and has never
carried a roster figure, so `stats.members` was always `undefined` and the
share was always null. Every team read "Auto: 3-month avg" on the live page
while eight unit tests said the feature worked. The fix was `members: t.members`
on the node itself, and the test now **builds its node through the real
`pickScope`** — re-applying the bug fails four named tests. Build a node the
way the engine does, or assert on nothing.

**Demo had no company goal for 2027 at all** — `DEMO_GOALS` was hard-coded to
2026 — so on 1 January the whole goal feature fell out of reach of a browser
pass on the one dataset meant to exercise it. It is now derived from the
current year. Same trap as the club thresholds seeded at real Turf Time
numbers that the demo deal set could never reach: **check a demo fixture is
reachable by the demo data before trusting a green pass over it.**

- 11 engine assertions (`test/goals-flow-down.test.mjs`), each paired with a
  control, mutation-checked six ways: the old sum-of-members fallback, a
  divisor including Unassigned and dissolved teams, a team goal not editable by
  its lead, My Card writing a goal again, the zero-headcount guard removed, and
  stale rep goals read again — each fail named tests.
- 29 browser assertions at 390 / 768 / 1280 / 1440 across four identities: the
  goals card gone, the share labelled and carrying a real figure, an admin and
  a lead reaching the team editor, a lead blocked on another team, a rep
  blocked everywhere, nothing clipped and no page errors.
- **Probe trap, the documented one again**: clicking a team row at company
  level **EXPANDS it in place and does not scope the page** ("Click a team to
  drop its reps in below"), so the first probe reported a working feature as
  broken. Scope with `?scope=team:<id>`, the documented shareable form.

## The next check (Decision 4, Jan 2027)

Per Keaton: **"Next check · estimated"** — the American spelling, and the
hedge, *because he verifies and approves pay before it goes out*. The LABEL
carries that, so there is no sub-line, and **no deduction appears on it**
(also his call).

- **`src/utils/paycheck.js` is the ONE rule**, shared with the Commissions
  page, which already computed an upcoming payday with its own inline
  expression. Two answers to "which deals ride on the next run" is the fault
  this codebase has paid for twice — once when "Set" meant DEALS on one page
  and APPOINTMENTS on another, and once when one person's Close ratio read two
  different numbers on two screens.
  - `payableAhead(deal, todayISO)` — a pay date that has not passed, and not
    `Sales Issue`. **TODAY COUNTS**: a run dated today is the next check, not a
    past one. A deal already marked `Paid` ahead of its run is still ON that
    run, which is why the status test names only Sales Issue.
  - `holdsRole(deal, userId)` — the population, any of the five roles. Shared
    for the same reason: if the two pages disagree about which deals are
    "mine", they disagree about the cheque.
  - `nextPaycheck(deals, todayISO, amountOf)` — the SOONEST run only, never a
    total of everything ahead. `amountOf` is a callback, so the only engine
    that decides what a deal is worth to somebody stays `commission.js`.
- **DEALS ONLY — no `payroll_adjustments`**, so no deduction and no spiff. The
  deduction ledger has its own two surfaces on the Commissions page, where
  every row names the cheque it comes off. The Commissions page's own payday
  list DOES fold adjustments in, which is correct there: that page is the full
  accounting.
- **A zero-dollar share still counts as a deal on the run** (a setter whose
  pool went to the closer), and **a negative share is not clamped** — a job
  sold below baseline really does take money off the cheque. The count is
  "deals on this run", so dropping one makes the figure impossible to check
  against the run itself.
- **Nothing ahead renders nothing**, not a `$0.00` check on `—`, which reads as
  a broken figure.
- 8 assertions (`test/paycheck.test.mjs`), mutation-checked five ways: today
  excluded, every future run totalled together, the Commissions page rolling
  its own predicate again, the hedge dropped from the label, and a zero share
  dropped from the count — each fail named tests.
- **One guard passed its mutation and was SHARPENED**: the "says estimated"
  check matched the block's OWN comment, which quotes `"Next check ·
  estimated"` verbatim, so removing the hedge from the rendered label left it
  green. Comments are now stripped before the check, and the comment is
  asserted separately so the strip cannot make it pass for the opposite
  reason. Third time this trap has been recorded here — the club prize and the
  removed Appointments paragraph were the others.

## Permissions model — who can SEE vs CHANGE

**Editing data anywhere is admin-only** (`isAdmin` from `useAuth()` = the `admin`
title OR the `is_admin` flag). Everyone else gets a read-only view; they can
still filter, sort, and read/post/edit-their-own notes. Concretely, every
data-mutation affordance is gated on `isAdmin`, NOT on sales title:
- Deals page: inline cell edits, status/office/payment dropdowns, date fields,
  the edit (pencil) + delete buttons, the gold-check seal, and the "+" create
  FAB (`canEdit`/`canVerify` in `DealTable.jsx`, the FAB in `Deals.jsx`).
- `DealModal` is only ever opened by admins (Deals via `canEdit`, Payroll via
  `openEdit` which no-ops for non-admins).
- Payroll: advancing status (`canApprove`/`canPay` require `isAdmin`) and the
  edit-modal openers. Non-admins (a future non-admin VP) get a read-only run.
- Competitions: create/edit/delete (`canManage = isAdmin`); everyone can VIEW.
- Team: coach notes + weekly stats are admin-only (`canEditNotes = isAdmin`).
- Dashboard **company and office** monthly revenue goals, and the weekly goal
  (`canEditGoal = isAdmin`). A **TEAM's** goal is the one carve-out — see
  below.
When adding a new edit/mutate control, gate it on `isAdmin` — never on `role`.

**GOALS are the one carve-out** (they're targets, not commission data), and
since Decision 5 the carve-out is NARROWER than it was: **a team's goal is
editable by an admin, by that team's own lead, or by the lead's direct
manager** — per Keaton, "us and managers can edit that number as well". There
are no rep goals left to edit at all. The UI gate (`canEditThisGoal` in
`Dashboard.jsx`) matches exactly what `rep_goals` RLS (024) permits for a row
whose subject is the head, so the pencil can never promise a write the
database will refuse. Pinned in `test/browser/permissions.browser.mjs`, which
snapshots BOTH a lead's own team and another team — opening the gate to every
team node fails a named test.

**THE STANDALONE GOALS PAGE WAS REMOVED** (per Keaton, Dec 15 2026: "can we
remove the goals page from the site… They are never used. Dont remove goals
from other places they exist, just the stand alone page"). `src/pages/Goals.jsx`
is deleted and **both `/goals` and `/team` redirect to `/home`** — redirects
rather than nothing, so bookmarks and the Team page's long-standing redirect
still land somewhere real. It had itself replaced the Team page (`Team.jsx` +
`WeeklyStats.jsx` deleted; MVP/Recent Wins/coach notes retired), so that whole
lineage now ends at My Card.

**GOALS THEMSELVES WERE UNTOUCHED AT THE TIME — and Decision 5 has since
removed the rep's half entirely. Read "Goals flow down" below for the current
state; the three bullets that follow are history, kept because they name the
trap (a table with no writer left) that the removal had to clear.**
- **The rep's own targets** were edited in place on **My Card** (which had been
  the live editor since that page was rebuilt — the Goals page was the second
  way to do the same thing). **GONE since Decision 5.**
- **`src/utils/goals.js` is unchanged and still the engine** — `currentPeriods`
  / `resolveGoal` (a period with no row INHERITS the latest earlier row of the
  same type — "carried"; any save materializes the full current-period row) /
  `repProduction` / `periodElapsed` / `metricProgress` / `suggestFromRevenue` /
  `estimateStreak`. **It now has NO CONSUMER** — the same arrangement as
  `dealAudit` after the Requires-Audit page went: the engine is kept, only the
  screen went. Do not delete it as dead code without first deciding that
  nothing will ever want period-resolved rep production again.
- **THE `rep_goals` MIRROR MOVED INTO MY CARD, and without it the Dashboard
  would have gone quietly stale.** Saving a MONTHLY revenue goal mirrored into
  `rep_goals`, which was what the Dashboard's per-rep **Goal** column and its
  team goal (the SUM of members' goals) read. The Goals page had been the ONLY
  writer of that table — My Card wrote `personal_goals` alone — so deleting the
  page would have left `rep_goals` with no writer at all: the Dashboard's goals
  would have frozen at whatever was already stored and silently ignored every
  goal set afterwards. Nothing would have errored; the column would just have
  stopped telling the truth. **Decision 5 then removed both the mirror and the
  readers that needed it**, which is the only reason dropping it is safe now —
  a rep's Goal figure is gone from every surface, rather than stale on one.
- Lost with the page, deliberately and not reimplemented: the roster-wide
  grid (every rep's week+month blocks on one screen), the pace bars, the
  estimate-streak flame, the "No goals set" amber flag and the goal-math
  helper ("Use as targets"). If any of those are wanted back, they belong on My
  Card or the Dashboard — **do not rebuild the standalone page.**
- `personal_goals` (migration 040) and `rep_goals` (024) both remain as tables;
  since Decision 5 `personal_goals` has no reader or writer at all and
  `rep_goals` is read and written only for `scope='team'`.
- The redesign guard `test/redesign-goals-logic.test.mjs` + its fixture were
  deleted with the page — a byte-identical guard on a file that no longer
  exists. The step-8 guard on **Home.jsx** did fail honestly, because the
  mirror genuinely changes that page's write logic; its fixture was
  regenerated ONLY after proving the delta is **purely additive** (9 lines
  added, 0 removed, all 5 named writers intact) by a script that refuses
  otherwise.

**THE REQUIRES-AUDIT PAGE WAS ALSO REMOVED** (per Keaton, same day: "can we
remove… the audit page from the site. They are never used"). He asked whether
it would be a mistake, which was the right question — **the answer turned on
one fact: whether it was currently listing anything.** It was empty, so it
went. `/audit` redirects to `/deals`.

- **What it caught, and why it mattered**: deals where a **stored**
  `setter_amount` / `closer_amount` / `manager_amount` / `director_amount` /
  `vp_amount` disagreed with the engine by more than `AUDIT_TOLERANCE` ($1),
  plus Tucson deals whose stored director/VP amount reflected the 5% DEFAULT
  instead of the 3.75% office rate. Per convention #2 a stored `*_amount`
  **WINS over the computed value**, so such a deal pays a commission the
  engine disagrees with — silently, on every page, in payroll and in the
  backup spreadsheet. Those stored values came from the retired
  `scripts/Sync.gs`; nothing writes them now, which is why the list had
  emptied out.
- **THE ENGINE IS KEPT — only the screen went.** `dealAudit` and
  `dealsRequiringAudit` stay in `commission.js` (pure, cutoff-aware). The
  check therefore still exists and has no surface: if a stored amount is ever
  written again, nothing will report it. **Do not delete them as dead code**
  without first putting the check somewhere — folding stored-vs-computed into
  `/api/analyst/site/data-issues` was offered and is the obvious home.
- `audit_overrides` (migration 023) and its feed
  (`/api/analyst/site/audit-overrides`) remain; the page was its only WRITER,
  so the table is now read-only history.
- **Nothing else covered this.** The Deals "Needs review" tab checks different
  things (missing fields, gold check, change alerts) and the Watchdog
  deliberately checks no deal money at all — which is exactly why the
  empty/not-empty question had to be answered before deleting.
- Removed with it: the nav item, the page-title entry, its step-8 write-logic
  guard entry + fixture, and **`isKeaton` from `Layout.jsx`**, which existed
  only to show this tab. `Deals.jsx` keeps its OWN `isKeaton` → `canAudit` for
  the Needs-review strip; that is a different gate and is untouched.
- Verified in the browser **as Keaton** — the one identity that could see the
  page — 14 assertions: no link to `/audit` anywhere, the nav no longer lists
  it, the redirect lands on `/deals`, and **all ten other routes still
  render**. That last group is there because a careless regex in this change
  briefly deleted every main route and the `Layout` wrapper; the parse error
  caught it, `git checkout` restored it, and the edit was redone with an exact
  string match. **Never regex a JSX route block.**

**COMPANY-WIDE PAGES READ A DIFFERENT DEAL FEED — `fetchCompanyDeals()`,
never `fetchDeals()`.** `deals_select` (002_rls) shows a REP only the deals
they set, closed or hold an override on. That is correct for the Deals page,
and it silently broke every company-wide figure: a rep's Dashboard reported
their own two deals as the company's revenue and goal progress, and the Record
Book put their name on every line (found live — Corbin saw $30,600 / 2 deals,
with company, rep and team records all reading the same $103,079.18, which is
what a one-person dataset looks like). Consumers: **Dashboard** and
**Competitions** (standings + Record Book). The Deals page, Payroll,
Commissions and the audit queue keep the restricted `fetchDeals()` — per
Keaton, "no new information should be shared in the deals section".
- **It is a SERVER endpoint (`POST /api/company/deals`), not a database view,
  and that is forced by the commission engine.** A rep's OWN commission
  depends on override data: `dealAmounts` clamps a management-funded rep bonus
  to what that manager earns (`Math.min(manager, bonus_manager)`). Strip the
  override columns naively and the clamp sees 0, so the bonus vanishes and the
  rep's commission comes out UNDERSTATED. The clamp cannot be reproduced in
  SQL either — the override is usually not stored, it is computed from the
  admin-editable rate eras in `app_settings`. So the server runs the REAL
  engine over the full row and emits the already-clamped contribution in the
  `*_amount` slot. That value is the rep's own bonus money, not the manager's
  override; the browser's engine then reproduces setter/closer exactly while
  `manager`/`director`/`vp` resolve to 0.
- **The override RATES are ZEROED, not deleted.** `dealAmounts` falls back to
  the OFFICE rate when a director/VP pct is null, so merely removing the
  columns let the browser rebuild the override as `baseline x 5%` — the exact
  figure the feed exists to withhold. A masking test caught this; it asserts
  rep pay is identical through both paths and that `overrides` reads 0, across
  bonuses, clamped bonuses, splits, deductions, solo deals, stored amounts and
  the Tucson rate. **Keep that test honest**: it also asserts the naive strip
  WOULD understate the rep, so it can never pass vacuously.
- Any ACTIVE signed-in user may call it (a deactivated person is blocked at
  login; the check stops a live token outliving that). It falls back to
  `fetchDeals()` with `limited: true` if the endpoint is unavailable, so an
  older deploy degrades to what it always showed rather than to nothing.
- **"Viewing as <user>" is now REAL impersonation — see below.** The old
  `previewAs` swapped only the profile object, so queries still ran with the
  admin's JWT: a rep's INTERFACE over an admin's DATA, which always looked
  correct and is exactly why this bug hid.

## Viewing as another user (`/api/impersonate`)

Per Keaton, after the preview feature gave him false reassurance on the bug
above: "I want true impersonation… viewing just like the user, but cant edit
anything." Two DIFFERENT features now share the account menu — keep them
distinct:
- **Role preview** (`previewAs`, unchanged) — stay yourself, clamp permissions
  to rep/manager level. For screen-sharing. AMBER banner.
- **View as <person>** (`viewAsUser`) — the server mints a REAL session for
  that person (GoTrue admin magic link, generated and redeemed server-side,
  never emailed), and the browser swaps to it. RLS then treats the browser as
  them, so the DATA is theirs too. RED banner, because it is a borrowed
  identity rather than a permissions preview.
- **Admin-only, active targets only** (a deactivated person cannot sign in, so
  there is nothing to view), target must have a login, and every use appends to
  `app_settings.impersonation_log` (last 100: who, whom, when). Deliberately
  app_settings rather than a table — this needed no migration.
- **The admin's own session is parked in `sessionStorage`**, not React state,
  so a reload mid-view can still get back out. `stopViewingAs` clears the flag
  BEFORE restoring: if the restore fails the user must not be stranded
  read-only with no exit — landing on the login page is recoverable, a silent
  read-only state is not.
- **READ-ONLY is enforced at ONE chokepoint in `db.js`** (`setReadOnly`): a
  Proxy over the Supabase client turns every `insert`/`update`/`upsert`/
  `delete` and every `rpc` into a polite refusal, and `auditPost` blocks every
  server action except the company-deals READ. Because all data access goes
  through db.js (convention #3), that one guard covers every write in the app.
  `blockedBuilder()` returns a chainable thenable — callers chain
  `.update().eq().select()`, so a thin `{select}` stub breaks the moment
  someone adds an `.eq()`.
  **It is an APP-level stop, not a database one.** The browser holds that
  person's real token, so a deliberate out-of-app call could still write.
  Closing that needs a claim on the token plus a rule change on every table;
  judged not worth it for an internal tool where the only holder of the button
  is the admin. Say so plainly rather than implying it is airtight.
  **`startImpersonation` uses the RAW client on purpose** — read-only must
  never block switching back out of read-only.
- `new Proxy(null, …)` throws at module load, which took the whole app down in
  DEMO_MODE where there is no client: the wrapper is skipped unless a real
  client exists. Verified by 6 write paths refusing with 0 network calls.
- **REDEEMING the link is version-dependent, so it tries a LADDER.** The first
  live attempt died with `Could not complete the session (400)` — and that
  message carried only a status code, which told nobody anything. Both the
  generate and the verify step now carry the auth service's own response text
  into the error. The order is deliberate:
  1. **The `action_link` itself**, fetched with `redirect: 'manual'` — exactly
     what clicking the email does, so it is the form least likely to disagree
     with whatever GoTrue version is deployed. The tokens come back in the URL
     FRAGMENT, which a browser never sends to a server but which is readable
     here in the `Location` header.
  2. `POST /verify { type, token_hash }` (newer GoTrue)
  3. `POST /verify { type, token: email_otp, email }` (the classic OTP form)
  4. `POST /verify { type, token: hashed_token, email }` (older)
  **The action link must go FIRST because a magic-link token is single-use**:
  a POST attempt that half-consumed it would leave nothing to redeem. If every
  form fails the error names each one with its status and body, so the next
  diagnosis starts from evidence instead of a guess.

**Visibility (view scoping, NOT edit) by sales title:**
- **Deals page SCOPE dropdown (per Keaton, mirrors the Dashboard's team
  filter):** `scope` state in `Deals.jsx`, options built by role in
  `scopeOptions` — **admins** pick any team (a head id, filtered via the same
  date-effective `teamOfSale` the Dashboard uses, so "X's Team" matches on
  both pages); **managers/directors/VPs** get All / **My team** (`teamOfSale
  === profile.id`); **reps** get **My deals** (setter or closer = them) / All.
  Reps DEFAULT to My deals — what the page always showed them — and opt into
  All; everyone else defaults to All. This is a UI filter: reps can now see
  every deal's rep commission, which the company-wide Dashboard leaderboard
  already exposed. The DealTable commission cell renders ONLY
  `repCommission`/setter/closer — never override $ — so widening the rep view
  leaks no management money. The bell deep-link resets scope to All so the
  target deal can't be hidden.
- **Rep:** NEVER any override amounts, anywhere. Reps DO have Goals-page
  access (to set their own goals and see the roster), consistent with the
  company-wide Dashboard.
- **Manager/Director/VP:** their OWN override on the Commissions page. The
  Commissions page is siloed by identity (`myParts(deal, id)` only emits roles
  the viewer personally holds), so nobody sees anyone else's
  commission/override there. **The Earned tab's Override column + card only
  render when the viewed person actually earns one** (`showOverride` =
  any row with a non-zero override — tested PER ROW, never on the sum, since a
  positive and a negative could cancel while the column still carries real
  numbers). A plain rep never holds an override role, so it used to be a
  permanent $0.00 for most of the roster (per Keaton). When it's hidden,
  `total === rep` by construction, so **Rep $ / Total $ collapse to one
  "Commission $" column** and the Rep/Total cards to one "Commission Earned"
  card — otherwise the same figure printed twice replaces the noise that was
  removed. The owed/paid tabs needed no change: `DealRow` sums `myParts`, so
  a rep's roles are all it can ever show.
- **Admin:** sees and adjusts everything.
- **Dashboard + Competitions are company-wide for everyone** (full leaderboards
  / standings), by design — ghost names still hidden from non-admins.
- Payroll/Import are route-guarded to `vp`/admin; Admin page to `admin`;
  The Requires-Audit PAGE is gone (below); `isKeaton` survives only in
  `Deals.jsx` (`canAudit`, for the Needs-review strip), not in `Layout.jsx`.
- **There is no Performance page** — it merged into the Dashboard, which every
  role can reach. Commission figures on it stay admin/VP-gated as before.

## Security notes (already fixed — keep them fixed)

- `profiles_update_self` has a `WITH CHECK` plus a `guard_profile_columns()`
  trigger so non-admins cannot change `role`, `email`, `auth_id`, hierarchy,
  `active`, or timestamps. Do not loosen this for SIGNED-IN users. (Migration
  032 deliberately bypasses the guard when `auth.uid() IS NULL` — GoTrue's
  auto-link trigger, service-key calls, Studio SQL — because anon API traffic
  can't reach a profiles UPDATE anyway and the guard was silently undoing
  `auth_id` links on login creation.)
- `deals_update` has a `WITH CHECK` so a rep cannot reassign a deal off
  themselves.

## Demo mode

Toggle via env (`DEMO_MODE` / `VITE_*` — see @.env.example). Demo login works
offline with any seeded account, password `TurfTime2026!`. Demo data is the
real Turf Time roster (23 people) with stable ids (`u-keaton`, `u-garrison`,
etc.) mirroring the seed file.

## Deal statuses & other config lists (admin-editable)

Deal statuses, payment methods, and offices are NOT hard-coded — they live in
`app_settings` and are edited live from **Admin → Settings**. Read them through
`useSettings()` (`src/contexts/SettingsContext.jsx`): `statusLabels`,
`statusColor(label)`, `paymentMethods`, `offices`. Never re-introduce a
hard-coded status/office/payment list in a page or component. (The per-deal
checklist feature was retired; `deals.checklist` and
`app_settings.checklist_items` remain in the DB but drive nothing.)
The default seed is `Deal Review`, `Pending Install`, `Change Order`,
`Pay Finalized`, `Paid`, `Sales Issue`, `Canceled` (each with a color). Because
statuses are configurable, there is no longer a DB CHECK on `deals.status` (see
`006_settings.sql`).

**Override rates are admin-configurable (`app_settings.override_rates`).**
Admin → Settings → Override Rates holds effective-dated rate "eras":
`{ effective, manager, default, byOffice: { <office lc>: pct } }` with HUMAN
percents (3.75 = 3.75%). A deal's era is picked by its SALE DATE (last era
effective on/before it), so adding a new era never re-prices older deals; a
deal's own stored `*_override_pct` always wins over these defaults. Consumers:
`officeOverrideRate(deal)` / `managerDefaultRate(saleDate)` /
`rateEraFor(saleDate)` in `commission.js` (schedule injected by
SettingsContext via `setOverrideRateSchedule`); DealModal's stamped defaults;
`officeChangePatch` in DealTable; and the sync (`SCH_RATES` +
`schOfficeRate_`/`schManagerRate_`, read per run). No schedule configured →
legacy constants (manager 3%; dir/VP 5%, Tucson 3.75%).

**More admin-configurable behavior (`app_settings`, Admin → Settings).**
`pay_date_rule` = `{ day: 1..7 Mon..Sun, weeks_after }` — the auto pay date is
that weekday of the Nth week after the install week (default Friday/1 =
historical Monday+11). Injected into `payDateFromInstall` via
`setPayDateRule` (SettingsContext) and read per run by the sync
(`SCH_PAY_RULE`/`schPayDate_`). Only applies when an install date is set or
changed — existing pay dates never move. `note_notify` =
`{ closer, setter, manager, admins }` booleans — who gets the bell when a deal
note posts (default closer+admins; exposed as `noteNotify` from
`useSettings()`, consumed in `NotesThread`). `weekly_goal` (number or null) —
the Dashboard's company weekly revenue goal (shown inside the Monthly Goal
card, always tracking the CURRENT Sun–Sat week regardless of the page's date
range; null/absent = auto: monthly goal ÷ weeks in the month; admin edits it
inline on the card via `save('weekly_goal', v)` from `useSettings()`).
`sync_excluded_reps` +
`sync_skip_names` (string arrays) — the sync's never-import rep list and
junk-customer-name substrings (defaults rhett/ronnie + test/cute; read per run;
a SAVED empty list means "no exclusions" while a missing key means "use
defaults"). `sync_skip_names` is still a lowercased SUBSTRING match on the
customer name. **`sync_excluded_reps` is matched on NAME TOKENS**
(`schRepExcluded_` / `schNameTokens_`, the ONE rule — all four call sites go
through it): the shorter side must sit inside the longer one, so a list entry
of "Tanner Arnett" catches a sheet cell of "Tanner", "Arnett" or "Arnett,
Tanner", and an entry of "rhett" still catches "Rhett Smith". It used to be
`sheetName.indexOf(listEntry)`, which only worked ONE WAY — short entries like
rhett/ronnie caught full names, but a FULL-name entry silently missed an
abbreviated sheet cell. Tokens also close the substring trap `isNonRep` already
avoids — "jack" can never swallow "Jackson" — at the cost of "rhett" no longer
matching "Rhettford", which is the safer direction. This was a LATENT bug found
by READING the code: no deal is known to have entered through it. It was
briefly blamed for the "Maria" deal and that was WRONG — see below.
**A NAME LIST CANNOT FIX A SHARED LOGIN — the sheet's Sales Rep is not
necessarily who sold it.** Keaton and Tanner Arnett (inside sales) share an
ArcSite login, so Tanner's jobs arrive stamped with KEATON's name. That is how
the "Maria" deal (project `282300034356964`, Sep 7 2026) reached the site, and
no excluded-reps entry could ever have stopped it. `schDiagnose('Maria')`
proved it: the exclusion gate sits ONE LINE ABOVE the existing-deal check
(`:873`/`:875`), so a row that logs "MATCHED AN EXISTING DEAL" demonstrably got
past the gate. **When a deal carries the wrong rep, read the SHEET CELL before
touching the exclusion list** — if the cell doesn't name that person, no entry
can ever match, and the diagnostic's MATCHED branch does NOT print the rep name
so the log alone won't tell you.
**The list only ever blocks at IMPORT; it never removes a deal already in the
database, and nothing re-scans.** So adding someone is always two jobs: the
list entry, and cleaning up what already landed.
**To keep ONE job out for good: add its Project ID to the `SCHED_BASELINE_IDS`
script property** (comma-separated; read at `:158`, enforced at `:377` on the
create path only), and only THEN delete the deal — deleting alone re-imports it
within the minute, under whatever name the sheet carries. **Never run
`schBaselineNow()` for this**: it OVERWRITES that property with every Project
ID on the Jobs tab, which stops every current job from ever importing.
**It is NOT the same list as `perf_excluded_ids`** (Performance page → Settings
→ "Hidden from this page"), which hides a profile on that ONE page and seeds
itself by name with "Tanner Arnett" until saved over — the two get confused
because only the Performance one renders as a visible list of people.
KNOWN HOLE: the SCHEDULE pass resolves a setter from Lead Source (`:495`)
WITHOUT consulting this list, so an excluded name can still be attached as the
setter of somebody else's deal. Not fixed — it would change setter splits.

**Legacy data cutoff (`data_start_date`).** Admin → Settings has a "Data Start
Date" (an `app_settings` value, default `2026-06-01`, read as
`dataStartDate` from `useSettings()`). Deals closed before it (`sale_date <
dataStartDate`) predate our atomized data (office/pay date/payment weren't
captured until June 1), so they're treated as "it is what it is": they STILL
count in every historical total, but background nags leave them alone —
excluded from the Deals "Needs review" staging (`dealNeedsReview(deal,
dataStartDate)`), the Payroll overdue list (`overdueDeals`),
`dealsRequiringAudit(deals, dataStartDate)` (whose PAGE is gone — see below —
though the engine still honours the cutoff), and the Watchdog's
"overdue" + "negative pool" checks (`wdDataStart_`). What's deliberately KEPT
(pay-time prompts, so old deals get corrected as they approach payout): the
Payroll current-run banners, the amber missing-field flags, and the Watchdog's
"paying within 7 days" missing-info/unverified checks. When changing the
cutoff, never filter it through `activeDeals`/aggregate roll-ups — legacy deals
must keep counting; the cutoff ONLY gates alert/task surfaces.

**Status lifecycle:** new deals (manual or scheduler-imported) default to
`Deal Review`; statuses are changed manually via the inline dropdown. The
sync's PAID PASS auto-moves `Pay Finalized` → `Paid` once the deal's `pay_date`
arrives. (The old per-deal checklist UI and its checklist-driven status
automation were removed — the `deals.checklist` column and the Admin →
Settings checklist editor still exist but drive nothing.)

**Deals page filter bar (`FilterBar.jsx`) + pagination.** Laid out like the
Dashboard's filter row: date-range preset pills ALWAYS visible (one click, no
hidden sliders toggle), the which-date picker (`DATE_FIELDS`) and the scope
dropdown beside them, then search + rep/status/office/payment selects, then
active-filter chips. **The rep filter is MULTI-select and searchable**
(`repFilters` = array of profile ids, empty = everyone; a deal matches when
ANY selected rep set or closed it). `src/components/RepMultiSelect.jsx`
exports `RepMultiSelect` (trigger + popover, used by FilterBar) and
`RepPickList` (the search + checkbox body, used inside the Deals table's
column-header menu) so both surfaces share state. One chip per selected rep.
**Custom-chevron selects need `appearance-none`** — a native `<select>` draws
its own arrow under the overlaid `ChevronDown` and shows as a faint double
arrow (fixed in FilterBar's `Select` and DealTable's `DateFilterPanel`; apply
it to any new select that overlays an icon). The table is PAGINATED (`Pager` in `Deals.jsx`, 50/page
default, 25–200 remembered in `tt_deals_page_size`); KPIs and Export CSV
cover the WHOLE filtered set, never just the visible page. Page resets to 1
on any filter/sort/scope/tab change, clamps when the list shrinks, and the
bell deep-link jumps to the page holding the deal.

**Deals table alignment — three faults the bank-token redesign left behind**
(per Keaton: "the layout on the deals page got messed up… isnt symmetrically
laid out anymore - kinda crammed in"). All three were measured, not eyeballed:
- **`uppercase` on a header BUTTON is not redundant with `TH`.** Tailwind's
  preflight carries normalize's `button, select { text-transform: none }`, so
  the six SORTABLE headers (rendered as buttons by `HeaderMenu`) silently
  dropped `TH`'s uppercase while the non-sortable Notes span and the plain
  Actions cell kept it — six title-case headers beside two shouting ones.
  Any new header rendered as a button needs the class spelled out.
- **The gold seal must land in the same place on every row.** `CommissionCell`
  laid it out `flex items-center justify-end` against an AUTO-width money
  block, so a SPLIT deal — which adds a 14px initial bubble per line — shoved
  it 20px left (measured: x alternated 1215/1195 down the page), and
  `items-center` floated it vertically against a block that is two lines, three
  lines, or four with a deduction tag. The money block is now a FIXED
  `w-[116px]` (pins x) and the row is `items-start` (pins y to the first figure
  it signs off). Asserted aligned at 1920/1600/1440/1280/1024 with nothing
  clipped.
- **A control that appears only when its field is filled makes the column
  jitter.** The clear-× rendered only for a filled date, so the Dates block's
  right edge moved row to row (measured: 1, 3, 3, 3, 3, 1 buttons per row) —
  most of why that column read as crammed. The × now sits in an always-present
  `w-5` slot; all 33 date lines end flush on one x. The amber "missing" box on
  an empty install/pay date STAYS — that signal is deliberate, and both states
  were already the same 112px wide.

**Three more, from Keaton looking at the live page** (same session, all
measured):
- **CHECKED AND UNCHECKED MUST NOT BE THE SAME CONTROL IN TWO SHADES.** The
  seal was `--fa #8c8a84` unchecked against `--pos #a9c4b2` checked — a
  contrast ratio of **1.8:1** at 16px, which is no signal at all ("the
  checkmark is still barely visibly different when checked"). Checked now
  reads as a FILLED badge (tinted disc + ring + full-strength sage), unchecked
  as a faint outline at 0.38 opacity: **4.97:1** composited, and the
  difference is FILL AND SHAPE, not just hue, so it survives a glance down
  twenty rows. Measure the COMPOSITED colour — `getComputedStyle().color`
  ignores `opacity` and reported no change at all.
- **`base $X` must never wrap.** A six-figure baseline broke
  "base $115,614.55" over two lines, so some rows read "base" above the
  number while shorter ones stayed inline — the column stopped lining up at
  exactly the job sizes that matter most. Both Revenue spans are
  `whitespace-nowrap`.
- **The deal's second line (id · office · payment) is ONE height and does not
  wrap.** The office badge was a full-size 30px capsule beside 20px of plain
  text, and `flex-wrap` dropped the payment onto a line of its own (measured:
  id y668, office y663, payment y701) — three ragged heights reading as
  "the office and payment are centered when the rest of the fields arent".
  `StatusBadge` gained a **`compact`** variant (`px-2 py-0`) used ONLY here —
  the Status COLUMN keeps the full size — and the line dropped `flex-wrap`
  with `min-w-0` so the project id truncates instead. Now 22px, all three
  items on one top edge.

**A PAID, GOLD-CHECKED DEAL CAN COME BACK INTO NEEDS REVIEW — by design, and
the sheet is what does it.** `dealNeedsReview` is an OR: not gold-checked, OR
carrying a `change_alert`, OR missing a required field. The sync's JOBS pass
stamps `change_alert` on ANY existing deal whose sheet baseline/sale price
moved — it has NO status or gold-check guard (that guard is on the SCHEDULE
pass, `:480`), and migration 039 deliberately lets that one write through a
LOCKED pay run so the alert can be stamped and dismissed. So a job that paid
out in July reappears in the queue the moment someone edits its Jobs row.
That is the intended alarm, not a bug — but note what it does NOT do: the
alert patch writes only `change_alert` / `synced_baseline` / `synced_job_price`
(+ `project_id` when a re-sign came in under a new ID). **The sync never
rewrites a paid deal's money, status, people or gold check**, so "it overrode
my changes" is worth checking before believing: the ❗ panel prints the SHEET's
old→new figures, which look like a claim about the deal even when the stored
numbers are untouched. **`deal_history` (migration 019) is the authority** —
it logs every UPDATE diff on every path, service-role writes included (editor
null = the sync), and it renders in the edit modal's collapsible "Edit
history" panel. Read that before theorising about who changed what.

**THE AUDIT CACHE MUST NEVER SERVE A SHAPE THE STRIP CANNOT RENDER.** The
Needs-review audit (054/055) caches the whole queue in localStorage for an
hour (`useAudit.js`, `tt_audit_queue_cache_v2`). `AuditStrip` guarded that the
audit OBJECT existed (`if (!a) return null`) and then mapped `a.items` — so a
cached entry carrying no `items` array threw
`Cannot read properties of undefined (reading 'map')` during render and the
ErrorBoundary swallowed the whole tab. **It was self-perpetuating**: the bad
entry came from STORAGE, the crash happened at render before anything could
refresh it, and every reload re-read the same cache. Keaton hit it live and
could not get the tab back by reloading. Three guards now, all needed:
- `AuditStrip` tests the ARRAY (`!a || !Array.isArray(a.items)`), not the
  object. The strip is an aid — a missing one must never cost the page.
- `usableAudit(a)` (exported from `useAudit.js`) is the one shape rule, applied
  on the way OUT of the cache, on the way IN from the server, and in
  `applyAudit`, so a malformed audit can't reach the cache in the first place.
  `readCache` discards the WHOLE cache if any entry fails rather than
  filtering, since a fresh audit rebuilds every deal correctly while filtering
  would silently leave one deal with no checklist and no explanation.
- The cache KEY was bumped to `_v2`, which abandons every poisoned cache
  already sitting in a browser — nobody has to clear site data.
**Verified by reproducing it**: demo ids were temporarily made deterministic
so a poisoned cache could match real rows; the unfixed build crashed with 0
rows rendered, the fixed one rendered 27. A fix test that passes against the
unfixed code proves nothing — check that it fails first.

**Staging ("Needs review").** The Deals page gives VP/admin two tabs: **Needs
review** (deals not yet vetted) and **All deals**. A deal graduates out of
staging when its commission gets the gold check (`commission_verified` —
`dealNeedsReview`, exported from `src/components/DealTable.jsx`). UNchecking a
deal sends it back to staging — even a Paid deal — and an undismissed
`change_alert` (❗) also holds a deal in staging even while gold-checked, so
the only state-based exclusions are Canceled and legacy (`sale_date` before
`dataStartDate`). The Needs-review list is also scoped by the page's current
filters/date range.

**Payroll totals are finalized-only.** The pay-run headline (`Total payout`,
Remaining, per-payee totals) counts only `Pay Finalized` + `Paid` deals
(`isFinalized` in `src/pages/Payroll.jsx`); other deals on the run show in a
separate "not yet finalized" line. The run also flags deals missing an `office`
(their override % likely defaulted to 5% instead of the office rate).
**Run deals are listed in INSTALL-DATE order** (`runDeals`), matching the
Google Calendar so a run can be checked against it top-to-bottom (per
Keaton); same-day ties fall back to sale date then name, no-install-date
deals sink to the bottom. The sheet carries no install TIME, so within a day
the calendar's order can't be reproduced. The per-payee statement copy
(`copyPayee`) keeps its ROLE grouping — that's a pay stub, not a job list.

**Payroll page layout (rebuilt from a design review Keaton approved).** The
page had drifted into FOURTEEN stacked blocks with the actual work at 13 and
14: three separate amber banners of identical construction (unassigned
commission / missing office / not gold-checked), plus the deductions tray, all
sat between the money and the payee list. Now:
1. **Run status card** — total payout + a **three-segment progress bar**
   (`runStage.segments`: verified ÷ total, approved ÷ total, paid ÷ finalized)
   plus a stage label `In review` → `Approved — ready to pay` → `Paid — ready
   to lock` → `Locked`. It replaced four flat tiles, one of which
   ("Deals 2/19") was a progress bar pretending to be a statistic. **One bar
   tied to paid ÷ finalized was wrong** — it read 0% on a run that was fully
   verified AND fully approved, which is where most of the work is; it only
   moved at the last step. One segment per stage, aligned with the three
   counts printed beneath it. The not-yet-finalized line lives inside it.
2. **"Before you pay"** — ONE amber card, one row per problem, each expanding
   to the same deal chips as before (`checks` = the three deal-level lists,
   filtered to non-empty; the deduction ledger is a fourth row). A CLEAN run
   renders a single green "Everything checks out" line instead of nothing,
   which reads as reassurance rather than absence. **Do not re-add a
   standalone banner here** — add a row to `checks` instead.
3. **"Who gets paid"** — the payee panel, which is the workspace (statement
   copy, adjustments, deduction takes). The rep filter and the bulk actions
   (Approve all / Mark all paid / Lock run) moved INTO its header rather than
   occupying two more strips above it. It is a **single aligned table**
   (widths in `PCOL`, shared by heading/rows/total — same shape as the deals
   table below, so the page reads as one thing): Person · Deals · **Deal pay**
   · **Adjustments** · **Net pay** · actions. It replaced a TWO-COLUMN grid
   that went ragged because each person carries a different number of
   adjustment lines, so nothing aligned across the gutter and the order
   snaked (biggest top-left, second top-RIGHT). Keaton accepted the extra
   height for the alignment.
   **`p.total` has always folded adjustments in**, so the headline per person
   silently mixed the two and *what someone earned from deals appeared nowhere* —
   `payees` now also computes `adjTotal` and `dealPay = total − adjTotal`.
   `adjSummary(adjustments)` writes the reason ONTO the row (one item shows its
   note; several show "3 items · 2 deductions, 1 addition"), replacing the word
   "adjustment" repeated eleven times down the panel.
   **"ADD PAY" — paying someone with NO deal on the run** (per Keaton: "I do
   little incentives and such where i have to pay people out and they dont
   always have a deal to be paid on when i owe them that money"). A button in
   this panel's header opens a three-field bar: who (the whole active roster,
   not just people on the run), amount, and what for. It writes an ordinary
   dated `payroll_adjustments` row, so **nothing downstream changed**: the run
   headline, the payee row, the pay statement, the CSV export and the lock
   guard already handled it, because `payees`'s `ensure` has always been able
   to build a row from an adjustment alone (027). The ONLY thing missing was a
   way to create that first adjustment — the per-row `+` calls
   `saveAdjustment(p.id)`, so it can only ever top up someone who already has
   a row.
   - **THE NOTE IS REQUIRED.** It is the line's label on the pay statement, and
     a blank one renders as a bare "—" — the money-line-with-no-label bug
     already fixed once for deductions. Verified by reading the clipboard:
     "• Door-knock contest — 2nd place: $250.00".
   - **Someone already on the run is LABELLED, not filtered out** of the
     picker ("— already on this run"): a deal plus a spiff is normal, and
     silently dropping them from the list would read as broken.
   - A negative works (it is the same column as the `+` editor), but the hint
     points at **Log a deduction** for anything tied to a job, since only that
     path tracks what is still owed (050).
   - **`distinctPayDates` now reads ADJUSTMENTS as well as deals.** A run used
     to exist only if a deal carried that `pay_date`, so an incentive paid on
     a week where that person — or anyone — had no deal could land on a date
     the run picker never offers, and the money would be invisible on every
     screen. Both call sites pass them.
   **The RUN TOTAL row sums its own column** (`payTotals.net = dealPay + adj`),
   never `summary.total`. The two differ when a deal carries a share with
   nobody assigned: that money is in the run headline but reaches no payee, so
   pinning the footer to the headline would make the column visibly fail to
   add up. Any gap renders as an amber line under the total explaining it.
4. **Deals in this run** — below, the audit trail, now a real COLUMN table
   (per Keaton, from a mockup drawn at 1100px = a 1280 laptop minus the
   sidebar, because he always runs payroll from a laptop): Deal · Install ·
   Office · Setter · Closer · Overrides · Baseline · Commission · Status ·
   actions, with a heading row. The row was previously a name and ~600px of
   nothing, and **the INSTALL DATE — the sort key, the whole reason the list
   matches the Google Calendar — was hidden inside the expander.**
   `rowFacts(d, a, userById)` feeds the people columns; it reads the deal's
   own ids rather than `dealPayouts`, which drops zero-dollar shares (a setter
   earning $0 must still show as the setter). A share with money and nobody to
   pay reads amber "Unassigned"; a solo deal's closer reads "self-gen"; the
   Overrides column is a COUNT + total (`3 · $389.36`) because at laptop width
   there is room for two people, not five. Columns drop as the window
   narrows: below `xl` office/overrides/baseline, below `lg` the people,
   below `md` everything but name/commission/actions (phones get install +
   setter as a second line under the name).
   **Widths live in one `COL` object** shared by the heading row and every
   deal row so the two can't drift apart. `COL.act` is 128px — wide enough for
   "Approve" + "Paid" TOGETHER. The box is RIGHT-aligned, so anything that does
   not fit overflows LEFT and paints over the status text: at 52px one button
   did it, and at 108px the PAIR did it again (Keaton, Nov 30 2026 — "status no
   longer fits on the payroll screen", with "Pending Instal" cut off exactly
   where Approve began). **The root cause was a Tailwind class-order trap, not
   the width.** The call sites passed `px-2 text-[12px]`, but `SecondaryButton`
   hardcodes `px-3 text-[13px]` BEFORE `${className}` — and Tailwind resolves
   equal-specificity conflicts by STYLESHEET order, not by the order of the
   class attribute, so the caller's compact sizing silently LOST (measured:
   computed padding 12px, font 13px, with both classes present). Approve
   therefore rendered 79px against a column sized from a guess of ~57px.
   `SecondaryButton` now takes a real **`compact`** prop (a variant, so the base
   classes are never emitted) which keeps the 44px touch target on phones and
   tightens only from `md` up; the pair measures 114px, and 128 leaves ~12%
   slack. **Same trap as `uppercase` on a header button — a utility passed in
   `className` does not reliably beat one baked into the component.** Deal/Setter/Closer GROW (`flex`)
   and share the spare width — the deal name was briefly the only flexible
   column, so on a wide screen every bit of slack piled into it while the
   rest of the table looked starved. **The Status column is MEASURED from
   the longest configured label** (`statusWidth(statusLabels)`, clamped
   92–190px): statuses are admin-editable, so a fixed width can't be right —
   84px clipped "Pay Finalized" at every window size. It measures the REAL text
   with `canvas.measureText` in the font the cell renders (13px, body family),
   not a per-character constant: a constant is only ever right for the letters
   it was calibrated on — 6.4px/char fits "Pending Install" (6.0/char) and is
   1px short of "Change Order" (7.3/char), because capitals are wider. It was
   also documented as 11px while the cell has rendered at 13px since the
   redesign. Measuring TIGHTENS the column (120px → 108px) instead of padding
   it for a worst case that usually isn't there. `STATUS_ICON` (20px) reserves
   the gold verified check; with no DOM (tests) it falls back to the constant,
   erring wide. Asserted: every configured label fits inside the cell with the
   check present, worst case 4px spare.
   **Clicking anywhere on the row still expands it** (per Keaton) — only the
   NAME (opens the editor) and the action buttons stop propagation. The
   expanded card carries what the row can't: sale date, job price, rep pool,
   pay date, payment method, every payee with their role and **a % on EVERY
   payee row — `amount ÷ baseline`, setter and closer included** (per Keaton:
   "next to setter and closer, can we add the % for the reps like you have
   next to leadership"). One unit down the whole list, and the same figure
   the pay statement and the CSV export have always printed for setter/closer
   — the card was the odd one out, showing it only for mgmt. For mgmt it is
   the EFFECTIVE override rate, so exclusions read 2.7% not 3%; for a rep it
   is what they NET, so a deal carrying a deduction reads lower than its split
   would suggest. **Deliberately NOT the rep's share of the REP POOL** (the
   50/50 split): that is a percentage of a different denominator, and printing
   it one row above an override % would put two meanings in one column — the
   same two-definitions-in-one-place trap the Dashboard merge exists to
   prevent. On real deals both land in the same 2–5% range (a 7% markup split
   50/50 = 3.5% each), so the column reads evenly; demo data's inflated
   markups make a self-gen read 94%, which is arithmetically right and not a
   bug. Also in the card: the deduction breakdown, and Edit deal.
   A "Show amounts" density toggle was mocked and NOT built: Keaton picked the
   single-line table plus the existing expander instead.
The rep filter is now `RepMultiSelect` (searchable, MULTI-select — `repFilters`
is an array pruned to people on the run, `effFilters`/`effSet`/`filtered`),
matching the Deals page instead of a bare `<select>`.
**`markAll` names the outstanding problems in its confirm** — "Mark 19 deals as
Paid? Of those, 3 not gold-checked, 2 missing an office. $810 in logged
deductions has not been taken off this run yet." The warnings are a scroll away
and this is money going out, so the confirm repeats them.
Deliberately KEPT (all judged right in the review): the DB-guarded lock system,
install-date ordering of run deals, inline deal expansion, and the role-grouped
pay statement.

**Deductions owed — the ledger (migration 050, `src/utils/deductions.js`).**
The case: the office emails a deduction for a job that ALREADY PAID OUT. A
payroll adjustment forces a pay date on the spot, and when the rep has no pay
that week there is no right answer, so it fell back on Keaton's memory. The
missing concept is a **balance owed**, not another adjustment. It all lives in
`payroll_adjustments`:
- **`pay_date` NULL = the DEBT.** What is owed, no run attached. It shows on
  every run until recovered or written off.
- **`pay_date` set + `parent_id` = a RECOVERY** of that debt. A recovery is an
  ordinary dated adjustment, which is exactly what Payroll already sums — so
  run totals, payee rows, pay statements, the CSV export and the lock guard
  needed NO changes. Migration 034's guard already tests `pay_date IS NOT
  NULL`, so a debt row passes through it and **no trigger changed**.
- **`pay_date` set, no parent** = the plain +/− that existed before. Untouched.
- **NEVER write to `deals.deduction_amount` for this.** That column feeds
  `dealAmounts()`, so editing it on a paid job silently rewrites that deal's
  commission on every page and in the backup spreadsheet — and the lock trigger
  rejects it anyway. A debt REFERENCES its deal (`deal_id`, nullable: a tool or
  an advance has no job).
- `buildLedger(adjustments)` is the ONE rule — returns each debt with `owed` /
  `recovered` / `remaining` / `recoveries` / `status` (`open` | `partial` |
  `settled` | `written_off`), in POSITIVE dollars though the rows stay signed.
  Over-collection clamps to settled, never to "we owe them" (that needs a
  human, not arithmetic). Sorted as a worklist: anything owed above anything
  closed.
- **A deduction can be SPLIT between the setter and the closer** (per Keaton,
  matching the deal editor's slider). A split writes **TWO DEBT ROWS, one per
  person** — never one row with a split flag — because each share then
  recovers on that rep's OWN pay run, and the ledger, the Payroll tray, the
  pay statement and the rep's Commissions card all work unchanged with no
  schema change. The slider defaults to the deal's own `deduction_split_pct`.
  Rounding gives the remainder to the first share so the two always add back
  to the cent (11 cases asserted, including a 1¢ deduction and 33/67).
  **SPLIT IS CREATE-ONLY**: re-splitting a debt that already has recoveries
  against it would mean unpicking money already paid. `saveDeduction` takes
  `rows` (one entry, or two) and writes them in sequence; if the second write
  fails it says "saved 1 of 2 shares" rather than reporting success, because a
  half-saved split leaves one rep owing money nobody logged.
- **The modal shows what each person EARNED on that job** (`dealAmounts`
  setter/closer, under their button, amber when the deduction exceeds it) and
  the job's **install date** alongside the sale date — both per Keaton, so you
  can see whether the deduction fits inside their pay before choosing who
  absorbs it.
- **…and what their WHOLE CHEQUE is on the run it would come off** (per
  Keaton: "show what their paycheck is for the upcoming paycheck so I know if
  I can take it out or not. If it's a split deal, I'd need to see both reps'
  pay for the week"). What they earned on ONE job does not answer that — the
  run is what the money leaves. `payByRun` in `Payroll.jsx` is a
  `{ payDate: { payeeId: { net, pending } } }` map passed to the modal; a
  `PayLine` under each person's button reads it. Because both people's buttons
  are always on screen, a split shows both reps' pay with no extra layout.
  - It is built **only while the modal is open** (`if (!dedModal) return null`)
    — it walks every deal, and the rest of the page is one run.
  - It counts **exactly what the payee panel counts** — finalized deals plus
    dated adjustments — so the figure equals the panel's Net pay for that
    person to the cent (verified against it in the browser). Money on the run
    that is NOT finalized yet rides as `pending` and prints as a separate
    muted "· $X pending", never folded in: a future run would otherwise read
    $0, and folding it in would put two definitions of pay on one line.
  - **The line follows the "when" choice** — the picked run, this run, or (for
    a held debt, which has no run of its own) `nextRun`, the first cheque it
    can reach. `nextRun` falls back to the most recent run when nothing is
    scheduled ahead, the same rule the page opens on; the line always names
    the date, so a past run can't be misread as a future one.
  - When a share exceeds that pay, the line turns amber and an
    **`overshoot`** sentence spells it out ("Bryan is $180.00 short on Oct 2")
    and points at Hold, which is the feature built for exactly that case. It
    never blocks the save — Keaton types the amount, always.
- **Nothing is ever taken automatically and KEATON TYPES THE AMOUNT** (both
  per Keaton). The Payroll tray's Apply opens a number box prefilled with
  `suggestedTake` = min(remaining, their pay this run) — a starting point, not
  a cap; typing more warns (`wouldGoNegative`) and still allows it. A part
  payment leaves the rest outstanding and it carries to the next run by itself.
- **EVERY ADJUSTMENT NAMES ITS JOB on the pay statement** (per Keaton: "it
  doesn't include the job for the deduction on the copied email. I need it to
  show the name of the job"). Two separate faults produced one bare "—" row:
  - `copyPayee` RESOLVED the job name into `item.deal` and then the HTML
    adjustment row rendered only `item.role`, dropping it. The plain-text
    branch had always printed it, so the two flavours of the same clipboard
    disagreed.
  - The job was only looked up for a RECOVERY (`adj.parent_id`). A deduction
    taken straight onto a run — the common path out of the "Log a deduction"
    button — has a `deal_id` and NO parent, so it fell to the literal string
    "Adjustment", and with the note left blank the label resolved to "—".
  Now: the job is named whenever `deal_id` resolves, regardless of
  `parent_id`, and the label is `"<job> · <note or Deduction>"`. **The
  separator is a MIDDOT, not an em dash** — deal names themselves contain one
  ("Whitaker — 9 Birchwood Ct"), so an em dash split the line into three
  fragments. `adjSummary(adjustments, dealById)` does the same on the
  on-screen payee row; it takes `dealById` optionally for exactly that.
  **Never render a money line whose only label is "—".**
- **A partial take shows BOTH numbers on the cheque** (per Keaton):
  `recoveryLine(recovery, debt)` renders "partial — $310.00 of $640.00,
  $330.00 still owed" on the payee row, the pay statement (plain text AND the
  HTML email copy) and the rep's Commissions page. Statement items are tagged
  `grp: 'deal' | 'adj'` at push time — never inferred from the deal name, which
  would misfile a recovery whose job the rep is also being paid for that run.
- **Write-off** (`written_off_at`) closes a debt that will never be collected —
  a rep who left never has another run, so it would nag on every run forever.
  Stamped, never deleted. A debt with recoveries can't be deleted at all (it
  would erase money already paid); the UI says to write it off instead.
- **THE REP'S COMMISSIONS CARD SHOWS HELD *AND* DATED DEDUCTIONS — one list.**
  Per Keaton (Dec 1 2026): "I added deductions to this weeks payroll and its
  not showing up in the reps commission section." The card was built from
  `openDebts(ledger)`, which is **held debts only** (`pay_date` null), so the
  moment a deduction was attached to a run it fell OUT of the card — and the
  paycheck card it fell into lists only adjustments dated **on or after
  today**. The Payroll page can sit on a PAST run (`nextRun` falls back to
  `payDates[payDates.length - 1]`), so a deduction logged there was invisible
  to the rep **everywhere**: not a debt, not a future paycheck. Reproduced in
  the browser across all three "when" choices before changing anything.
  - `myDeductions` merges the two: each held debt's `remaining`, plus every
    DATED negative adjustment for that person (a recovery, or a deduction
    taken straight onto a run). **No double-counting** — `buildLedger` already
    subtracts a recovery from its debt's `remaining`, so a held row shows only
    what is LEFT while the recovery shows on the run it comes off.
  - **Every row names WHEN**: "Comes off your Fri, Dec 4 paycheck" / "Came off
    your Thu, Sep 24 paycheck" / "Not scheduled yet". The date is the thing a
    rep can check a cheque against, and it is what the old card never had.
  - **The HEADLINE only promises what has not come out yet** (held + dated on
    or after today). Counting a past run in the headline would claim money the
    rep has already lost from a cheque.
  - Past-dated rows are KEPT, not filtered — "why was my cheque short" is
    exactly what this card is for.
  - **The paycheck row names the job, not "Manual adjustment".** It read
    `debt ? dealName : 'Manual adjustment'`, and `debt` needs a `parent_id` —
    so a deduction taken straight onto a run (deal_id, no parent: the common
    path out of "Log a deduction") lost its job AND the word "deduction".
    **This is the SAME fault, in a second place, as the pay statement's
    `adjSummary` fix** — name the job whenever `deal_id` resolves, regardless
    of `parent_id`. When a deduction is logged, check BOTH surfaces.
  - 8 browser assertions, mutation-checked: 6 fail against the unfixed page
    (headline $300 not $450, the past-dated row absent, no dates on any row,
    the paycheck row reading "Manual adjustment").
- **…BUT THE TWO HALVES ARE TWO CARDS, NOT ONE** (per Keaton, Dec 15 2026:
  "that section should only show deductions coming out of the current paycheck
  being viewed or upcoming deductions that havent been scheduled yet… maybe
  move the deduction history to a smaller button at the bottom of the page").
  Dec 1 put held and dated in ONE amber block, and over a year that block
  becomes a lifetime log wearing a warning triangle: Keaton's own card read
  **"⚠ $10,265.71 in deductions · 26 items"** with nothing actually owed,
  because when `toCome` hit 0 the headline silently flipped to the all-time
  total. **An alert has to be about something that can still be changed**, so
  the card now disappears entirely when nothing is coming.
  - `myDeductions` returns **`upcoming`** (unscheduled + dated today or later)
    and **`history`** (dated before today) instead of one `rows`. The amber
    card renders `upcoming` and is gated on `upcoming.length`; `history` is a
    plain collapsed `Expandable` at the FOOT of the page, below the Owed/Paid
    tiles — no amber border, no triangle, nothing open until asked for.
  - **`DeductionRow` is ONE component used by both**, so the two can never
    describe the same money differently; only the date line's colour changes.
  - **"Upcoming" is deliberately NOT scoped to the paycheck on screen.** Keaton
    asked for the viewed cheque + unscheduled; a deduction set for a LATER run
    then appears nowhere until you click forward to that payday, which is the
    surprise-short-cheque this whole card exists to prevent. He chose "show all
    upcoming". Each row still names its own date, so the one on the viewed
    cheque is identifiable, and the paycheck breakdown above lists it too.
  - Say **"upcoming"**, not "still to come" (per Keaton).
  - 22 browser assertions, mutation-checked twice: putting `history` back in
    the amber card fails 3 named tests (including "no amber card at all" for a
    rep who owes nothing — the exact complaint), and summing `already` instead
    of `toCome` in the headline fails another. **Demo's adjustment store is
    empty (`_payrollAdjustments = []`), so the card cannot be exercised there
    without temporarily seeding it** — which is how this was verified, then
    reverted.
- Surfaces: a **"Log a deduction" button in the Payroll page header**, always
  there on the Pay run tab for admins (per Keaton) — the tray's copy was
  removed because the tray only renders once something is owed, so logging the
  FIRST one meant switching tabs; a **row of the run's "Before you pay" card**
  (see the Payroll layout note below) that expands to the per-rep take boxes;
  the **Deductions tab**'s "Logged after payout" list (Outstanding/All,
  with per-instalment history) — which sits ABOVE the older read-only report of
  deductions already priced into deals, a different thing; and the rep's own
  **Commissions page** card ("$X in deductions still to come out"), because a
  rep seeing it beats being surprised by a short cheque (per Keaton). Admins
  write; a rep only ever sees their own.

**Spreadsheet sync (`scripts/ScheduleSync.gs`, entry `schSync`).** One Apps
Script trigger (every minute) drives everything: the **Jobs** tab (ArcSite
"sold" feed) is the source of truth — every APPROVED job becomes a deal as soon
as it lands (status `Deal Review`; Rhett/Ronnie excluded; hand-entered deals
protected by name).
**A PROJECT ID IDENTIFIES A JOB; A CUSTOMER NAME DOES NOT** (per Keaton —
ArcSite keeps the Project ID constant across change orders, so the ID is the
reliable key). The name fallback used to cover EVERY deal, which meant the
SECOND job sold to an existing customer matched that customer's FIRST deal:
the row-dedup (`targetOf`) kept only one of the two sheet rows, the matcher
read the new job's money as a change order, raised a ❗ on the wrong deal and
RE-POINTED that deal's `project_id` at the new job — after which the two rows
fought over one deal and **one real sale stayed permanently invisible**,
revenue and commission included. Some ❗ alerts dismissed as re-signs were
probably second sales; the alert looks identical either way.
The fallback now covers **only deals with NO `project_id`** — the case it was
written for: a hand-entered deal the sheet later catches up with, adopted and
stamped rather than duplicated. Once a deal carries an ID it can only ever be
matched by that ID. FOUR places had to change together, and missing any one
of them still loses the sale: the `dealByName` build, `targetOf` (an
unmatched row keys on `pid:` now, not `cust:` — two jobs for one customer
collided there and the dedup threw one away before the write loop saw it),
the `existing` lookup, and the `handEnteredNames` create guard (was
`namesSeen`, which tested every existing deal name). `schDiagnose` builds the
same narrowed map and says "CUSTOMER NAME (a hand-entered deal with no
Project ID)" so it can never explain a match the sync would not make.
Simulated before/after on five cases: second job → CREATE (was: dropped +
bogus alert), change order → unchanged, hand-entered adopt → unchanged,
duplicate rows on one ID → still deduped, and two new jobs for one new
customer in a single run → both created (one was silently dropped). **THE SYNC CANNOT TELL A RE-SIGN FROM A SECOND JOB, SO IT NO LONGER TRIES.**
Matching strictly on Project ID fixed the second-sale bug and introduced its
mirror image: ArcSite sometimes re-issues the SAME job under a FRESH Project
ID, which the old name fallback used to catch (raising a change alert on the
original). With the fallback narrowed to deals with no `project_id`, that
re-sign now imports as a SECOND DEAL — found live on Alex Lieberman, two
Project IDs (…28338629 / …33196248) carrying identical baseline, closing
date, install date and people, one Paid and one sitting in Deal Review.
Both guesses are lossy: adopting the old deal makes a real second sale
invisible, creating blindly leaves a silent duplicate that inflates revenue.
So the rule is **always CREATE, and always SAY SO** — a sale must never be
invisible, and a duplicate must never be silent. Two surfaces:
- The sync pushes a detail line when a brand-new Project ID arrives for a
  customer that already has a deal (`allByName`, built for this warning only
  and NEVER used for matching). Same baseline AND closing date reads
  `LIKELY DUPLICATE`; different figures read `Repeat customer`. A likely
  duplicate is `unshift`ed so it survives the heartbeat's 8-detail slice.
- `duplicateDealIds(deals)` in `utils/needsReview.js` flags the pairs in-app
  — an amber **2x** badge in the Deals name cell. The signature is TIGHT on
  purpose (same customer + same baseline + same closing date): repeat
  customers are common here and flagging every one would be noise, while a
  genuine second job differs in at least one of the three. It requires a
  **positive** baseline — `Number(null)` is 0, so a finite-only check made
  the entire un-priced backlog flag as duplicates of each other. Canceled
  and hidden deals drop out, so **hiding one of a pair is how you resolve
  it** and the flag clears. Returns a Map of id → how many OTHERS share the
  signature, not a Set, so a row can say "1 other deal" instead of counting
  every pair on the page.
The **Schedule** tab then layers on install date (+pay
date), payment, office (detected by VALUE — Tucson/Phoenix/Mesa — since the
column header is blank; office sets the 3.75%/5% dir+VP rate), and the real
setter from Lead Source (names resolved leniently: "JC" → "JC Correa" via
`schResolvePerson_`). **Automatic change orders were RETIRED (migration 031)
— the sync never rewrites an existing deal's financials.** When the sheet's
baseline or sale price changes for an already-imported deal (matched by
project_id with a deal-name fallback for re-signs under a new ID), the sync
only stamps `deals.change_alert` = `{ prev_baseline, prev_job_price, baseline,
job_price, sale_date, at }` and advances the `synced_*` snapshot (migration 023) so each
sheet version alerts exactly once. Nothing else changes: numbers, status, gold
check, and stored amounts all stay put. The deal wears a clickable amber ❗
next to its name (`ChangeAlertTag` in `DealTable.jsx`, both table + mobile
card) showing old → new figures; admins apply the new numbers by hand if the
re-sign is real, then **Dismiss** (sets `change_alert` null). An undismissed
alert also holds the deal in the Needs-review tab (`dealNeedsReview`).
**A THIRD answer: "Create as a separate deal" (`src/utils/splitDeal.js`)** —
see the section below. The
detection is still driven by the SHEET changing, not "stored differs" — a
manual in-app edit or a duplicate sheet row with the same numbers does NOT
fire. The SCHEDULE pass (install/pay/payment/office/override %s/setter) is
still locked by the gold check. (The PAID pass that advances Pay Finalized →
Paid still runs. The `Change Order` status label still exists in
`app_settings` for manual use only.)
**Splitting a change alert into a SECOND DEAL (`src/utils/splitDeal.js`).**
Per Keaton: "occasionally, rare but it happens, this updated deal isnt
actually a change order, its a secondary project sold for this job.
Unfortunately the rep did it under the same project ID so the system thinks
its a change order… instead of just apply or dismiss, allow me to create it
as a new deal." Reps are *supposed* to raise a fresh ArcSite project for a
second job; when they don't, the sheet row's figures move and the alert is
indistinguishable from a re-sign. **Apply and Dismiss are both destructive
here** — Apply overwrites the first job's money with the second job's,
Dismiss throws the second sale away. This is the third button.
- **`planSplit(deal, { names, projectIds, todayISO })` is the ONE rule** and
  is PURE — it returns `{ newDeal, originalPatch, summary }` and the page
  does the two writes. The confirm dialog prints from `summary`, so the
  dialog and the write can never describe different things.
- **The NEW deal** takes the alert's `baseline`/`job_price`, lands in
  `Deal Review` unverified, and inherits setter, closer, split %, manager/
  director/VP + their override %s, office and payment method — same crew,
  same site. It gets **no install date, no pay date, no gold check** and
  none of the first job's money (`NOT_INHERITED`: stored `*_amount`s,
  deduction, financing, bonus, exclusions, notes, hidden/comp flags).
- **The ORIGINAL is untouched.** The patch is exactly three keys —
  `change_alert: null` plus the advanced `synced_*` snapshot. Its money,
  status and **gold check all stay**: none of its numbers changed, so a
  sign-off on them is still valid (unlike Apply, which has to clear it).
  Those three columns are also precisely what migration 039 lets through a
  LOCKED pay run, so the split needs no lock override.
- **The new deal gets a DERIVED project id, `<original>-2`** (Keaton's
  choice). Migration 033's UNIQUE index means the two physically cannot
  share one; the original keeps the real ArcSite id and stays under the
  sync's control, and `-2` matches no sheet row, so the sync ignores the new
  deal entirely. Leaving it blank was the alternative and is worse — the
  sync's name fallback adopts deals with no `project_id`, so it could later
  be claimed by an unrelated job. **Say the consequence out loud, as the
  dialog does: because one project covers two jobs, the Schedule tab can
  only ever feed install/pay dates to one of them. The second deal is
  hand-managed.**
- **A COUNTER SUFFIX IS A SINGLE DIGIT 2-9, never multi-digit** — in both
  `nextSplitName` and `nextSplitProjectId`. Stripping `(\d+)` read a house
  number as a counter (`Smith 1420` → `Smith 1421`, a different address) and,
  far worse, read `TT-1003` as stem `TT` + counter `1003` and produced
  `TT-1004` — **a different job's id**, which is the exact collision the
  derived id exists to prevent (caught in the browser; `TT-1004` is a real
  row two lines below it). The `taken` sets are no defence: they only know
  the deals loaded on the page.
- **ORDER OF WRITES: insert first, clear the alert second.** Clearing the ❗
  with nothing created would lose the second sale silently — the whole
  failure this feature exists to prevent. A failed insert leaves the alert
  up and says nothing was changed.
- `ScheduleSync.gs` now puts the sheet's APPROVED date on the alert as
  `sale_date` so the new deal dates from the sheet, not from the minute the
  sync noticed; sale date drives the rate era, team attribution and the pay
  run. Alerts written before this fall back to the LOCAL day of `at` (never
  its UTC slice), then today.
- Admin-only (`onSplit` is passed only when `isAdmin`), one surface: the
  third button in the ❗ popover, under a divider and visually subordinate
  to Apply/Dismiss. `EST_H` in `ChangeAlertTag` had to grow with it or the
  panel stops flipping above the icon on a bottom row — the bug that once
  made Dismiss unreachable.
- 56 engine assertions + a browser pass that ends on the real claim: the row
  is created, the ❗ clears, and the original's figures are unchanged.

**CANCELLED schedule rows are IGNORED** — the sync never cancels a deal;
cancellation is manual in the site. The sync never overrides
`Pay Finalized`/`Paid`/`Sales Issue`/`Canceled` with schedule info.
Preview mode (`SCH_DRY_RUN`) now lives in SCRIPT PROPERTIES, not code —
re-pasting the script can no longer silently disable the sync (absent
property = LIVE; set the property to `true` only to preview). The sync also
reports `version` (SCH_VERSION), an `issues` list (unmatched setters, failed
writes), and `sheet_issue` (missing sheet columns — the format tripwire) in
its heartbeat; System Health displays them and the Watchdog CRITs on sheet
issues. Office detection follows the admin-editable `offices` settings list.
schSync holds a script lock (no overlapping runs) and pages its deal fetch.

**`scripts/Sync.gs` is LEGACY — never re-enable its trigger.** It writes stored
`*_amount` fields that override the in-site math and would stomp manually
corrected per-deal rates. All commission is computed in-site now.

**Database backups are Railway volume snapshots** (Postgres service → Volume →
Backups → daily schedule; restore from the same list — see SETUP.md). The old
`scripts/Backup.gs` Drive export was retired; the Watchdog no longer checks a
backup heartbeat.

**`scripts/Watchdog.gs` (`watchdogRun`, hourly trigger).** A SITE/BACKEND
sentry only: pings the site, checks the sync heartbeat (incl. the DRY_RUN
trap), reports recent `client_errors` rows, and watches **permission/roster
changes** — it snapshots every profile's role + `is_admin` + `active` (stored in
the `WATCHDOG_PERMS` script property) and alerts (CRIT) when a role flips, admin
is granted/removed, an account is (de)activated, or accounts are added/removed.
Writes `watchdog_heartbeat` to app_settings (shown on Admin → System Health) and
emails ALERT_EMAIL a digest — only when findings CHANGE. It deliberately does
NOT report deal/payroll status (overdue deals, below-baseline pricing, missing
fields) — those are surfaced in-app (Payroll banners, the Deals "Needs review"
tab). It can't see what a user's browser renders; a UI permission leak is
guarded by the app's role-gating + RLS, plus a tripwire on `Commissions.jsx`
that `logClientError`s if a plain rep is ever shown override $ (which the
Watchdog then reports). Detect-and-notify only; it never edits data. Frontend side: an ErrorBoundary in Layout + global
error/unhandledrejection handlers report crashes to `client_errors`
(migration 020) via `logClientError` in db.js.

**A STOLEN AUTH LOCK IS A RECOVERY, NOT AN ERROR** (Keaton, Dec 3 2026: "I keep
receiving this error, what is it? … /deals: Unhandled rejection: Lock broken by
another request with the 'steal' option."). Supabase serialises token refreshes
behind a **Web Locks** lock and deliberately STEALS one that looks stuck, to
recover from an orphaned holder; the browser then rejects whoever was holding
it. Nothing is lost — the winning refresh completes and the read retries, and a
refresh that genuinely fails raises the `tt-session-expired` banner instead. It
reached the Watchdog only because `main.jsx` reported EVERY unhandled rejection.
Two halves, and the first is the one that mattered:
- **WE WERE MANUFACTURING THE CONTENTION.** The Deals page fires FOUR reads in
  parallel (`Promise.all` over deals / payments / users / team changes), each
  wrapped in `readWithAuthRetry` — so a token that lapsed on an idle tab made
  all four bounce with a JWT error at the same moment and all four call
  `supabase.auth.refreshSession()`. Four contenders for one lock; the queued
  ones time out; the client steals to recover; the losers reject. **`singleFlight`
  (`src/utils/singleFlight.js`) is the ONE rule** — concurrent callers share one
  in-flight promise, so N callers cause ONE refresh. It **never rejects** (a
  failure resolves to `null`): every call site treats a failed refresh as "carry
  on and let the retry report the real error", and a rejection from a SHARED
  promise lands on whichever caller happened not to await it — precisely the
  unhandled rejection this exists to stop. It de-duplicates, it does NOT cache:
  the slot clears on settle, so the next refresh an hour later really refreshes.
- **`isBenignRejection` (`src/utils/benignRejection.js`)** then keeps the
  recovery out of `client_errors`. **TWO wordings** — the browser's own
  DOMException and the typed error newer auth-js converts it to — because which
  one arrives depends on the auth-js version and which branch of its lock
  handling the rejection takes. **Matched NARROWLY on purpose: it is a named
  exception for one known-benign recovery, not a mute button.** Do not widen it
  to "anything mentioning a lock" — `deadlock detected` and
  `could not obtain lock on row` are real and must still report (asserted;
  widening the regex to `/lock/i` fails the test).
- 12 assertions (`test/singleFlight.test.mjs`, `test/benignRejection.test.mjs`),
  mutation-checked four ways: removing the de-dup, never clearing the slot
  (turning it into a cache), letting a failure reject, and widening the regex
  each fail named tests. The FILTER is pinned in node rather than the browser
  because `logClientError` no-ops in DEMO_MODE, so a browser pass could not
  observe whether a rejection was reported — it only proved the pages still
  render and the Deals table still loads through the changed retry path.

## Timestamps vs calendar days — a recurring bug class

**Never `.slice(0, 10)` a timestamptz to get its calendar day.** Arizona is
UTC−7, so anything after 5pm local is stored as the NEXT day in UTC, and the
slice puts it on tomorrow. This bit three times in one session: appointments
after 5pm vanished from "today" (`apptDay` in `utils/estimates.js`),
competition rounds ending today read as over, and a rep moved after 5pm had
same-day sales attributed to their OLD team (`localDay` in `utils/team.js`,
used by `managerAsOf`). Derive the local day from `new Date(ts)` with
`getFullYear/getMonth/getDate`; only plain `date` columns (`sale_date`,
`pay_date`, `period_start`, `team_changes.effective_date`) are safe to compare
as strings. **`localDay` is EXPORTED from `utils/team.js` — use it rather than
writing a fourth copy.** It bit a fifth time while building 058: the team
change log's "recorded <date>" sub-line sliced `changed_at` and printed
tomorrow for every move made after 5pm. Note also that a DATE rendered via
`new Date('2026-10-20')` parses as UTC midnight and displays as the 19th west
of Greenwich — `fmtDay` in `utils/teamMove.js` splits the string instead,
which is why it exists.

## Tablet / narrow-laptop layout (Dec 2026)

Per Keaton: "The site doesn't fit on my iPad screen. Certain elements are cut
off and inaccessible." Four separate defects, all MEASURED across eight
viewports (768×1024, 810×1080, 820×1180, 834×1112, 1024×768, 1080×810,
1180×820, 1366×1024) on ten pages — never judged by eye.

- **AN iPAD IS NOT A PHONE AND NOT A DESKTOP, and `lg` is the wrong place to
  draw the line.** Tailwind's `lg` is 1024, which every iPad meets in
  LANDSCAPE — so the desktop table rendered on a screen 250px too narrow to
  hold it. **iPad widths run 744–1366: above `md`, below `xl`.** Any layout
  that needs more than ~1100px belongs at `xl`, not `lg`.
- **`overflow-hidden` ATE THE ACTIONS COLUMN.** The Deals table wrapper
  carried it for the rounded corners, and the table's minimum content width
  is **1271px** — so on any window under ~1390px the Commission column and
  the WHOLE Actions column (Notes, Edit, Hide, Delete) were painted outside
  the box **with no way to scroll to them**: measured 361px cut at 1024,
  252 at 1133, 205 at 1180, 105 at 1280, 19 at 1366. **29 buttons were
  unreachable** on a landscape iPad. This is the literal "cut off and
  inaccessible" and it hit laptops too, not just tablets.
  - The wrapper is now **`overflow-x-auto`**: it SCROLLS, it does not clip.
    That is the safety net, and it must stay — nothing may ever be
    unreachable at any width.
  - The table itself moved to **`xl:table`** (and both card blocks to
    `xl:hidden`), so an iPad gets the CARD layout, which carries every field
    AND every action with no horizontal scrolling at all. The scroll net
    only catches the 1280–1390 laptop band.
  - 8 `lg:min-[hw]-0` touch-target overrides moved to `xl:` with it, or the
    cards would have rendered with desktop-sized hit areas.
- **A LABEL CLIPS BEFORE ITS NUMBER DOES.** The Dashboard and Deals KPI rows
  were `md:grid-cols-5`, which at 768px gives each tile ~100px for a label
  needing **103px** — so every caption truncated on a portrait iPad. Now
  `md:grid-cols-3 lg:grid-cols-5`.
- **`flex-wrap` CANNOT WRAP CHILDREN THAT ARE `min-w-0`.** `KpiFigure`'s pair
  of figures already had `flex-wrap` and it could never fire: both children
  were `min-w-0`, so instead of wrapping they SHRANK and the `truncate` on
  each took over — **"$40,500.00" rendered as "$40,50…"** (measured: needs
  137px, had 100). A truncated number that still looks like a number is the
  worst failure on this site; the fix is `min-w-[9rem] flex-1` on each half so
  the pair stacks when it cannot sit side by side.
- **TOUCH SIZING ASKS THE POINTER, NOT THE WIDTH.** An iPad is a finger at
  1180px just as much as at 768. `@media (pointer: coarse)` in `index.css`
  raises the 44px floors; under `pointer: fine` the same controls stay 26×26,
  so the desktop is untouched. Verified both ways in Chromium.
  **THE CLASS SELECTOR IS DOUBLED (`.min-h-\[44px\].min-h-\[44px\]`) and that
  is load-bearing**: source order alone loses, because Tailwind emits its
  responsive variants AFTER this file's rules (measured in the built CSS — the
  coarse block landed at byte 27169 and `.md\:min-h-0` at 32965). Doubling
  takes specificity to (0,2,0) without `!important`. **Same fault class as
  `uppercase` on a header button and the Payroll `compact` prop: a utility
  that merely appears later in the class attribute does not win.**
- **Payroll's Commission header clipped at EVERY width** — it needs 91px and
  had `w-[86px]`. Now 96. Not tablet-specific; found by the same sweep.
- Verified: the survey is **CLEAN** across all 8 viewports × 10 pages (was 6
  findings including the 29 unreachable buttons), and **mutation-checked** —
  reverting `overflow-x-auto`, `xl:table` or the Deals grid brings every
  finding back. Desktop regression at 1440/1600/1920 shows `scrollNeeded: 0`
  and no page-level overflow anywhere; 1280 now scrolls 105px instead of
  hiding it. Sub-44px touch targets dropped from 24 to 4.
- Known, NOT fixed: four small controls remain under 44px ("All Reps" 150×36,
  "Notes" 30×44, "Clear sale date" 28×44, and one unlabeled 28×28), and at
  320px the shared layout still scrolls sideways (pre-existing, documented
  under the Competitions revamp — 320px is not a width this app holds).

## Known low-severity items (not yet addressed)

- `getMonths` / `monthRange` slice dates in UTC, which can be off-by-one at
  month boundaries for users in negative-offset timezones. Left as-is.

## Pairing an outside AI with the site — the MCP server (Dec 2026)

Per Keaton: "I need to create an api in this site so i can let outside sources
pair with this site, specifically at the moment is i want grok to pair on with
the api."

**THE API ALREADY EXISTED.** `/api/analyst/*` is 30 read-only feeds with an
OpenAPI 3.1 spec at `/api/analyst/openapi.json`. What was missing was the
PROTOCOL: **Grok's custom connectors speak MCP (JSON-RPC 2.0 over HTTP), not
REST + OpenAPI**, so a spec URL cannot be pasted into Grok. `/api/mcp` is the
adapter. It adds no data, no permission and no write path.

- **THE TOOL LIST IS GENERATED FROM `analystSpec`, never hand-written.** The
  OpenAPI handler was turned into a function so the REST spec and the MCP tool
  list come from ONE object: a feed added to the spec becomes a Grok tool
  automatically, and the description an analyst reads is the description the
  model reads. Hand-listing them is how a tool ends up pointing at a route
  renamed a year ago. 33 spec paths → 33 tools.
- **A tool call is dispatched as a GET to our own analyst route, carrying the
  CALLER'S OWN KEY** (`mcpRunTool` → `127.0.0.1`). So MCP can never exceed
  that key's REST access — the full-access gate, the freshness block and the
  401/403 all apply unchanged, and there is one code path to keep right.
  Asserted: the dispatch is GET, and every spec path starts `/api/analyst/`.
- **FULL ACCESS IS A SET, NOT A STRING COMPARE.** `caller !== 'jarvis'` was
  written out in SEVEN places; adding a second full-access consumer meant
  finding all seven, and missing one silently refuses that key on that view
  alone — which reads as a broken feed, not a permissions bug. Now
  `ANALYST_FULL = new Set(['jarvis','grok'])` + `analystFull(caller)`.
  **Add a name there and every gated view follows.** The SET now covers only
  the three fixed ENV keys, whose NAME still carries their access because a
  Railway variable has nowhere else to put it; a key managed from Admin →
  Settings carries access on its ROW and arrives as `full:<label>` /
  `dashboard:<label>` — see "API keys live in Admin → Settings" below.
  **Both declarations must stay ONE LINE each**: five test files lift them out
  of server.js by regex rather than stubbing them, so a multi-line rewrite
  breaks all five at once.
- **`GROK_API_KEY` is its own key** (Railway env), so it rotates alone and an
  access log can tell Grok from Jarvis. Per Keaton it is FULL access —
  everything Jarvis sees, which is the whole business read-only: payroll and
  every payee's net, the deductions ledger, the roster with emails, deal edit
  history, and GHL customer names/phones/emails/addresses. **He was asked
  explicitly and chose this knowing the data reaches xAI's servers.** The
  three things no read key can reach are unchanged: any WRITE, the login link
  (`auth_id` is stripped), and secrets (settings are allow-listed to 21 named
  keys, so the service key, ingest tokens and the impersonation log are out).
- **THE GROK KEY CAN NEVER WRITE**, pinned in `test/analyst-access.test.mjs`:
  `verifiedTriggerAuthorized` and `ingestAuthorized` refuse it like every
  other read key. That is the point of the read/write split — the key lives in
  a third party's config, and a write path would let it change payroll.
- **`/api/mcp/:key` takes the key as the last PATH segment** because a Grok
  connector is configured as a bare URL with nowhere to put a header. Same key,
  same access — not a weaker credential. **A URL carrying a key IS a secret;**
  it belongs in the connector config, never in a chat or a link.
- **`initialize` is answered BEFORE the key is checked, deliberately.** A
  client that cannot finish the handshake reports "server unreachable" and
  sends the operator after the wrong fault. Nothing is disclosed — no tool
  list, no data; every other method needs a key.
- **`initialize` ECHOES the client's `protocolVersion`.** MCP revises its
  version string on a date cadence, and a server that hard-answers one version
  refuses clients newer than the day it shipped — which looks like "the
  connector is broken", not "a date moved". Junk falls back to a known value.
- **A notification (no `id`) gets 202 and an EMPTY body.** Answering one with a
  result makes strict clients drop the connection mid-handshake, so the
  connector pairs and then goes silent.
- **GET returns 405 + `Allow: POST`** — this server offers no server-initiated
  SSE stream, and saying so stops a client hanging on a stream that never opens.
- **An oversized result is TRUNCATED WITH A WARNING, never silently clipped**
  (`MCP_MAX_CHARS`, 380k). A model handed a quietly cut-off object reads the
  missing rows as absence and reports "no deals" rather than "I couldn't see
  them all". The text says it is truncated, that it is no longer valid JSON,
  and to re-run with `limit=` / `days=` / `q=`.
- **NOT VERIFIED AGAINST xAI's OWN DOCS.** `docs.x.ai` and
  `modelcontextprotocol.io` are blocked by the environment's network policy and
  the request to open them was declined, so the protocol here is written from
  knowledge of MCP, not read off the spec. It is proven to be a correct MCP
  server by `test/mcp-server.integration.test.mjs` (10 assertions against the
  real sliced routes, mutation-checked four ways). Auth accepts a header, a
  bearer token AND a path segment — the three realistic shapes — because which
  one Grok would send was unknown when this shipped.
  **PAIRING IS NOW CONFIRMED (Keaton, Dec 15 2026: "Grok is running now").**
  It connects with the key carried in the CONNECTOR URL's path segment and
  does NOT demand OAuth, which was the one unknown worth worrying about. Do
  not go looking for a handshake problem that has been ruled out. What is
  still unproven is everything AFTER the handshake — whether every one of the
  33 tools returns usefully at real data volumes, and whether `MCP_MAX_CHARS`
  truncation reads sensibly to the model. A tool that returns badly is a
  BOUNDED, per-feed problem; the protocol layer is settled.
- `npm test` 463 pass. **FIVE pre-existing guard tests pinned the old
  `!=='jarvis'` gate** and were updated, not loosened — `analyst-access`,
  `verified-sheet-batch`, `server-integration`, `website-lead-monitor` and
  `verified-sheet-daily-http`.
  **CHANGING THIS GATE BREAKS TESTS IN THREE DIFFERENT SHAPES, and only one of
  them is an honest failure:**
  - a **source regex** that pins the literal old text — fails clearly;
  - a **sandboxed route** (`new Function`) that was never given `analystFull`,
    so the route throws, no response is sent and the fetch **HANGS FOREVER**;
  - the same fault landing as an **unhandledRejection**, which raced through
    green locally three times and **only failed in CI** (`verified-sheet-daily-http`).
  So after touching the gate: grep `test/` for `analystAuthorized`, check
  every `new Function` sandbox supplies `analystFull`, and do not trust one
  green local run. Sandboxes lift `ANALYST_FULL`/`analystFull` from server.js
  verbatim rather than stubbing them — a stub could say yes where production
  says no, certifying an access model that is not the one running.

## The analyst feeds: the bundle is a CAPPED SNAPSHOT (Dec 2026)

Requested through Keaton by the outside assistant, to "fill gaps in the
read-only analyst API so my assistant can see everything the site shows".
Read-only throughout: no commission math, payroll logic or write path moved.

- **A ROUTE FILTER CANNOT REACH ROWS THE BUNDLE NEVER FETCHED, and that is the
  whole lesson.** `siteSnapshot()` is rebuilt hourly and held in memory, so it
  bounds what it reads: `deal_history` is the newest **3,000 of 276k+** rows,
  notes and leads stop at 180 days, field activity at 90, field knocks at 90,
  client errors at 30. Adding `since` to a route alone would have answered
  "nothing older" — which a model reads as ABSENCE, not as a cap, and then
  reports as fact.
  - So an explicit **`since` switches that feed to a bounded DIRECT read**
    (`siteTableQuery`): a date range is an indexed query, so a narrow window is
    cheap even on a huge table, and `limit`/`offset` page through it.
  - **Every response carries `served_from: 'bundle' | 'direct'`**, because the
    difference decides whether `total` means "in the table" or "in the
    snapshot". Do not drop that field, and do not add a feed that can serve
    either way without it.
  - **A CALLER NAMES VALUES, NEVER A TABLE, A COLUMN OR AN OPERATOR.**
    `siteTableQuery` never touches `req`; the table comes from
    `SITE_TABLE_FEEDS`, the date column from `SITE_DATE_KEY`, the `eq` column
    names from the feed definition — and every interpolated value is
    `encodeURIComponent`'d (asserted with a path-escape payload).
  - It asks for `limit + 1` rows, which is how `more` / `next_offset` are known
    without a second count query.
- **A NEW FEED IS THREE EDITS, AND MISSING ONE FAILS QUIETLY**: the table in
  `siteSnapshot`, the entry in `SITE_TABLE_FEEDS`, and the path in
  `analystSpec`. A feed whose table the snapshot never fetches answers 200 with
  `rows: []` forever; a route with no spec entry is invisible as an MCP tool.
  `test/analyst-expansion.test.mjs` asserts all three line up — and that is how
  **`team-changes` and `pending-team-moves` were found**, which had had working
  routes and no spec entry all along.
- **`analystSpec` IS the MCP tool list**, so a path with a `{param}` needs
  `mcpRunTool` to substitute it. It used to build `${mcpSelfBase()}${tool._path}`
  verbatim, so the first such route would have been requested with the braces
  intact and the id hung on the query string. Path params are now substituted
  and encoded, `mcpTools` marks them `required`, and a missing one returns a
  message naming it rather than a broken request.
- **A bad PARAMETER answers 400, naming it** (`badRequest`; `analystRoute`
  passes any 4xx through). A model handed a 500 retries the same call.
- **`since` REPLACES `days` rather than stacking with it** — two date floors on
  one query silently returns less than either asked for. `date_field`
  (`sold` | `install` | `pay`) is a closed set, so a caller cannot filter on an
  arbitrary column.
- **`/api/analyst/deals` deliberately has NO `offset`**: it is grouped by
  month, and an offset into a nested shape reads as a row count while skipping
  whole groups. `/site/deals` is the flat paginated view of the same deals.
- **`/site/deals/{id}`** takes a deal id OR an ArcSite `project_id`, and reads
  its checklist, notes, history and audit overrides **per-deal, straight from
  their tables** — sliced out of the capped bundle, a deal from last spring
  looks like it was never edited or discussed.
- **`/site/data-issues` is REPORT ONLY** and counts each gap twice: `all`, and
  `counting` (excluding canceled and hidden deals — the number worth acting
  on). **A blank office is the expensive one BECAUSE fixing it changes money**:
  `dealAmounts` falls back to the DEFAULT director/VP rate when the office is
  unknown, 5% where Tucson should be 3.75%, so stamping an office *rewrites
  that deal's override commission*. **Keaton decided against any backfill**
  (Dec 15 2026: "yeah no need to backfill") — do not add one; an already-paid
  deal would have its override rewritten, and on a locked run the trigger
  rejects it anyway.
- **`/api/mcp/:key` was asked to be removed and was KEPT, deliberately.** It is
  the route the connector pairs through, and the header form is unproven with
  that client, so removing it first loses the connector with no way back. The
  order is: confirm a header-based connector pairs, THEN remove the path route.
  The concern itself is sound — a key in a URL lands in logs.
- 14 assertions (`test/analyst-expansion.test.mjs`), mutation-checked four
  ways: dropping a table from the snapshot, removing a spec entry,
  interpolating a filter value unencoded, and reverting the path-param fix each
  fail named tests. One pre-existing guard in `analyst-access` was UPDATED, not
  loosened — it pinned the literal URL construction, and the replacement keeps
  that intent while adding two assertions it never had (the path still comes
  from the spec; path params are encoded).

## API keys live in Admin → Settings, not in `app_settings` (migration 065)

Per Keaton: "Can the api just exist in the admin settings?" — the SCREEN does;
the key does not, and the distinction is the whole feature.

**`app_settings` IS READABLE BY EVERY SIGNED-IN USER** (`app_settings_read` is
`FOR SELECT TO authenticated USING (TRUE)`) and `fetchSettings` in db.js does a
bare `.select('key,value')`, so **every rep's browser downloads every settings
row on page load**. A full-access analyst key stored there would hand every rep
a credential that reads payroll, the roster and customer contact details — a
privilege escalation dressed as a settings field. Never put a secret in
`app_settings`, and never add one to `SITE_SETTINGS_KEYS`.

- **`api_keys` (065) has RLS ON and DELIBERATELY NO POLICIES.** With RLS on and
  no policy there is nothing for the anon/authenticated roles to satisfy, so
  only the SERVICE ROLE reaches it; grants to those roles are revoked as well.
  **Do not add a policy "so the frontend can read it"** — the frontend must not.
- **One door: `POST /api/admin/api-keys`**, admin-verified by
  **`adminCaller(token)`** — now the ONE definition of "an active admin asked
  for this", shared with `/api/user-admin`. It identifies the caller by THEIR
  OWN Supabase access token (the browser never holds a service key) and then
  re-checks the roster, so a deactivated person's live token opens nothing.
- **THE LABEL IS FREE TEXT AND THE ACCESS LEVEL IS ITS OWN COLUMN.** This
  REVERSES the first version, which keyed the table on a fixed `name`
  (`grok` | `jarvis` | `dashboard`) and let the gate read access off that name
  — so **the name WAS the permission**, there could only ever be one key per
  consumer, and a second full-access tool would have had to share Grok's key
  (revoking it then cutting off both). Keaton asked for the ordinary shape
  ("you can give it a name and then just paste that key into the other tool"),
  which requires the two ideas to come apart: `label` is only ever displayed,
  `access` (`full` | `dashboard`, CHECKed in the database) is what the gate
  reads. Keys are identified by `id`, so `label` is deliberately NOT unique —
  two may share a name while one is rotated out.
  - **A LABEL CAN NEVER PROMOTE ITSELF.** `managedKeyCaller` always PREPENDS
    the access prefix, so a key labelled `full:sneaky` with dashboard access
    comes back as `dashboard:full:sneaky` and `analystFull` says no. Asserted
    with that exact label.
  - **A NAME IS REQUIRED on generate.** Several keys can hold one access level
    now, so the label is the only thing telling them apart on screen and in
    `last_used_at` — and "which of these is Grok?" has to be answerable when
    revoking.
  - **`generate` is a PLAIN INSERT, never an upsert.** Pinned on the REQUEST
    (no `on_conflict`, no `merge-duplicates`), because a fake row store
    appends either way — asserting on the store let the old upsert pass a
    mutation check. **Mutation-check against the wire call, not the stub.**
- **A LISTING NEVER CARRIES THE SECRET** — label, access, created/last-used and
  a 4-character tail, which is enough to tell two keys apart. `reveal` is its
  own action so handing the token back is deliberate, not something a status
  poll quietly includes. Mutation-checked.
- **TWO THINGS ARE COPYABLE PER KEY, and which you need depends on the tool:**
  the bare **key** (most services) and the **connector URL**
  (`<origin>/api/mcp/<key>`, for an MCP client such as Grok, which is
  configured as one URL with nowhere to put a header). They are separate
  buttons rather than inferred from a name — inferring is what the fixed-slot
  version did.
- **ENV STILL WINS.** `ANALYST_API_KEY` / `DASHBOARD_READ_KEY` / `GROK_API_KEY`
  are checked before the managed table, so a Railway variable keeps working and
  stays the recovery path if the database is unreachable — losing the admin UI
  must never lock the feeds out. They are **LISTED in their own "Set in
  Railway" block**, read-only, with a tail but never their token: a key nobody
  can find on this page must not keep working unexplained. They cannot be
  revealed or revoked here, and with labels now free text there is no name
  collision, so the old `still_env_backed` warning on revoke is gone — the
  listing carries that fact instead.
- **`managedKeyCaller(supplied)` IS THE ONE NAME THE AUTH PATH DEPENDS ON.**
  It first shipped as three free variables (refresh, map, usage-stamp) and that
  broke five test sandboxes at once, because `analystAuthorized` is sliced out
  of server.js and run with injected dependencies by several files — and a
  missed dependency does NOT fail loudly, it throws inside a request and hangs
  the fetch. Refresh, lookup and `last_used_at` stamping now live behind that
  one function. **Keep the auth path's free variables to a minimum**; every new
  one is a stub each of those files must add.
- **The cache is why auth can stay SYNCHRONOUS.** `analystAuthorized` sits in
  front of every analyst request; making it async would ripple through ~30 call
  sites and put a database round trip on a hot path. The table is read into
  memory on a TTL (`API_KEY_TTL_MS`, 60s) and generate/revoke update the map
  in-process, so a new key works on the very next request. **With more than one
  server instance the others pick a change up within the TTL** — worth knowing
  before blaming a key that "doesn't work yet".
- `last_used_at` answers "did Grok ever actually connect", throttled to one
  write per key per 5 minutes because it is a write on a read path.
- **A step-8 redesign fixture had to be regenerated** (`settings-panel.main.txt`)
  because that guard compares the whole Settings render tree against main
  byte-for-byte. It was regenerated ONLY after proving the delta is exactly one
  added line (`<ApiKeysEditor />`) and all 13 named writers survive — the
  regeneration script re-checks that and refuses otherwise. Do not regenerate
  one of these to make a test go away; prove additivity first.
- **MIGRATION 065 IS RUN BY HAND IN STUDIO, so there is a real window where
  the code is deployed and the table is not there.** "No keys yet" and "no
  table" look identical in an empty list, and a raw PostgREST error on
  Generate reads like a bug in the site rather than a setup step. `list`
  therefore returns **`setup_needed` + `setup_message`** naming
  `065_api_keys.sql`, the panel shows it as an amber setup line (not a red
  failure), and generate/revoke translate the same condition into the same
  instruction. `loadApiKeys` records WHY a read failed for exactly this.
  **`API_KEY_NO_TABLE` is matched narrowly** (`42P01` / `PGRST205` /
  "does not exist" / "schema cache") — widening it to catch everything would
  make a real outage read as a setup step and nobody would chase the actual
  fault (asserted: "permission denied" survives untranslated).
- **The 065 migration is written as an IN-PLACE UPGRADE, not a
  drop-and-recreate**, because the first version of the table may already have
  been created and a key generated into it and pasted into a connector —
  dropping it would silently kill that key. A `DO` block detects the old
  `name` column, backfills `label`/`access` from it (the fixed names carried
  the level: `dashboard` was restricted, the others full), then swaps the
  primary key to `id`. It no-ops on a fresh install.
- 11 engine assertions (`test/api-keys-admin.test.mjs`), mutation-checked
  eight ways: leaking the token into a listing, dropping the admin gate,
  making `analystFull` ignore the row's access, making `managedKeyCaller`
  report every key as full, upserting on label (BOTH at the wire and in the
  cache), dropping the name requirement, clearing every cached token on a
  revoke instead of one, widening the missing-table detector, and dropping
  `setup_needed` each fail named tests. Browser pass on the panel, 15
  assertions (renders, the new-key form, both access levels offered, the
  blurb changing with the level and naming what full access hands over, no
  64-hex token in the DOM, nothing clipped at 390px, no React prop warnings,
  no page errors, and **contrast measured against each element's OWN
  background** — a flat "is this text dark?" check failed the gold-filled
  Create button, which is correct by design). **The populated list is still
  not exercisable in demo mode** — `apiKeyAdmin` returns before it fetches —
  so row rendering, reveal and revoke are unit-tested on the server side
  instead.

## Vertical budget: the chrome above the data (Dec 2026)

Per Keaton, from an approved before/after mockup. A screen audit at 1280×800
(a 13″ laptop — where payroll actually gets run) and 1440×900, measured with
`getBoundingClientRect` rather than judged by eye. Three changes, each traced
to a number; everything else was checked and deliberately left alone.

- **THE KPI ROW STRETCHES TO ITS TALLEST CARD, so a card with less to say is
  padded with nothing.** Measured on Deals: every card 171px, with **100px
  dead in Commissions and in Deals** and 77px in Avg Comm, because Revenue and
  Avg Deal carried five lines (label, figure, label, figure, label) against
  their two. `KpiFigure`'s `value2` now rides in the CAPTION — one headline
  plus "Baseline · $127,200.00 job price" — and the short cards gained the
  one-line caption they never had. Row: **171px → 114px, dead space 100px →
  19px, uniform across all five.**
  - **Which figure is the headline follows convention #1**: revenue is ALWAYS
    `baseline_revenue`, and `job_price` is the secondary figure. That is why
    the pair collapses this way round and not the other.
  - **The caption WRAPS; it must never truncate.** The old pair carried
    `truncate` on each figure, which is what rendered "$40,500.00" as
    "$40,50…" on an iPad — a truncated number reads as a real, smaller one.
    The headline now has the whole tile to itself, so that failure is gone
    rather than relocated.
  - **"Baseline = company's cost basis" came off the Dashboard's Revenue
    card.** With the caption now reading "Baseline · …" directly under the
    figure, it was a second explanation of the same word, and it alone made
    that card 60px taller than its neighbours — which is the exact fault the
    change exists to remove.
- **DEALS: 631px of chrome before the first deal.** At 1280×800 the first row
  sat at y 631 of an 800px window — 79% chrome — with **2 of 12 rows visible**.
  Four stacked blocks came first, and the date range was stated **three times**
  (the preset pill, the from/to fields, and a "Filtered by" chip repeating it).
  - The four `All ___` selects (rep / status / office / payment) fold into one
    **Filters** button carrying a COUNT; the panel holds `RepPickList` and the
    three selects. **The preset pills do NOT fold** — they were put on screen
    deliberately (quick-click like the Dashboard, no hidden sliders toggle),
    and hiding them is a change this file has already reverted once.
  - The custom from → to moved onto row 2 beside search (`DateRangeFilter`
    gets `showCustom={false}`; the shared component is untouched, so the
    Dashboard is unaffected).
  - **The date chip is gone from the chip row**; the rep/status/office/payment
    chips STAY. The date now has two controls showing it and a chip was the
    third. The field chips are what make a filter set from a column header
    visible and undoable up top, which is why that row still exists at all —
    it just renders only when a field filter is on, which is not the common case.
  - Tabs, the row count and Export CSV share ONE row instead of three.
  - Result: **first row y 631 → 464 at 1280 (2 rows → 4), → 444 at 1440 (6
    rows)**. The cost is one click to reach the four selects; everything is
    still reachable and nothing was removed.
- **THE DASHBOARD GOAL CARD WAS 341px — 43% of a 13″ window — for two
  progress bars**, which left the team breakdown the page exists for **166px
  below the fold**. Each goal is now one title line (with the custom/auto note
  inline), the bar, then one figures line (`$X of [GoalEditor]` … `$Y to go`).
  **341px → 236px, and the first team row moved from y 966 to y 780 — above
  the fold.**
  - **EVERY FIGURE IS STILL THERE, including the month's revenue.** The audit
    flagged `$66,600.00` printed twice above the fold (Revenue tile at y 281,
    "Month revenue" at y 598) and the first plan was to drop the second one.
    **That was wrong and was reversed before shipping**: the tile follows the
    DATE RANGE while the goal follows the MONTH, so they coincide only on the
    default MTD preset. On any other range they are different numbers and
    dropping it would lose the month entirely. The duplication is real at MTD
    and is the honest price of keeping both correct.
  - `GoalEditor` is unchanged and still inline-editable in place.
- **Checked and deliberately NOT changed**: Payroll (the rebuilt run card,
  "Before you pay" and the payee table are the strongest screens here), the
  deals table itself, My Card's phone-shaped column on a laptop (a documented
  trade), and the preset pills. **No contrast or overflow problem exists** —
  one `$0k` label measures pure black but sits at `top: -20000px`, which is
  Recharts' off-screen text-measuring node and is not a bug. The 9–29px
  sideways scroll at 360px is the shared layout's top-bar user menu (`w-48` in
  `Layout.jsx`), present on untouched pages too. **FIXED SINCE, and measured:
  0px at 360 / 390 / 430.** The top bar's two side blocks are `w-28 sm:w-48`
  in `NavBar.jsx` — 112px each on a phone, which fits — so the responsive class
  is the fix and Decision 10c's "let that menu shrink below 192px on a phone"
  was already done. Do not go looking for it.
- Verified: 545 tests pass, build clean, and a sweep of Deals + Dashboard at
  **360 / 390 / 430 / 768 / 820 / 1024 / 1280 / 1440 / 1920** with zero page
  errors, zero overflow from 768 up and **no money figure clipped at any
  width**. The Filters panel was driven in the browser: it opens, picking
  Status = Paid filters the table, the chip appears and the button reads
  "Filters 1".

## Build / verify

- `npm install && npm run build` should pass with zero warnings (prebuild
  runs ESLint with `no-undef` AND **`no-use-before-define` (variables)** as
  errors). The second rule exists because a `const` read ABOVE its own
  declaration builds fine and only throws when that line runs: a `useMemo`
  in `Leads.jsx` read `scoped` two hooks before `scoped` was declared, which
  white-screened the page in production while every node-level unit test
  passed. Hoisted `function` declarations are exempt — the codebase relies
  on those. If the rule fires, MOVE the declaration above its use (or the
  handler below it); never silence it.
- **The DealModal saves only CHANGED fields** (diff vs the deal it opened
  with, `saveDeal` in DealModal.jsx) so a save can't stomp fields the sync or
  an inline edit updated while the modal sat open; stored `*_amount` values
  are cleared only when a money-relevant field changed. Every db.js UPDATE
  goes through `requireRow` (zero-row writes = error, never silent success),
  and reads on deals/users retry once through `readWithAuthRetry` after
  refreshing an expired session (`tt-session-expired` → the red banner in
  `Notices.jsx`). Use `toast.error/info/success` from `src/lib/toast.js` for
  user-facing notices — never `alert()`.
- **A page rewrite gets a BROWSER smoke test, not just a build.** `npm run
  build` passing proves nothing renders-wise — a `const` read above its own
  declaration white-screened Leads in production while every node test passed.
  With no Supabase env vars the build runs in DEMO_MODE, so
  `npx vite preview` + playwright-core against the chromium under
  `/opt/pw-browsers/` can log in
  (any seeded account, `TurfTime2026!`), click through, and fail on `pageerror`.
  That is how the merged Dashboard was verified: render, drill, breadcrumb,
  `?scope=` round-trip. **Check the paths before reusing a smoke script**:
  the chromium build number changes between containers (1194 → 1243 within
  one session, `chrome-linux/` → `chrome-linux64/`), and `playwright-core`
  is not a project dependency, so a rebuilt container may need it installed
  into a scratch prefix. Neither is a code failure — read the error.
- `server.js` exposes `GET /api/health` (`{ ok, userAdmin, build }`) — the
  Watchdog pings it hourly and warns if the user-admin key is missing.
- Deals are created via the Deals page "+" modal only — the old New Deal page
  and the per-deal checklist were retired. Each deal's edit history (from
  migration 019) shows in the edit modal's collapsible "Edit history" panel.

## Redesign rules (UI-only redesign, branch `redesign/private-bank`, Nov 2026)

Per Garrison. These override anything else in this file while the redesign is in flight.

1. **Branch:** work only on `redesign/private-bank`. Never commit to `main`, never merge, never deploy, never touch live Supabase data or Railway settings without his explicit approval.
2. **UI only.** Allowed: JSX markup, Tailwind classes, inline styles, CSS. **Not allowed:** anything in `src/utils/`, `src/lib/`, `src/contexts/`, `server.js`, `scripts/`, `supabase/`, or any commission, payroll, permission, routing, or data-fetching logic. If a visual change seems to require touching logic, STOP and ask.
3. **Nothing disappears.** Never remove a field, column, filter, button, export, tab, modal, or menu option. If something must move, list where it moved to. `docs/redesign-inventory.md` is the checklist; verify every page against it after restyling.
4. **Role visibility is frozen** exactly as it is: rep / manager / director / vp / admin, plus the team-lead special case in `Layout.jsx` (`canSeeTeam`; the `isKeaton` one went with the Requires-Audit page in Dec 2026), the `vp`/`admin` route guards (Payroll, Import), and the admin-only Admin page.
5. **Numbers never change.** `test/redesign-baseline.test.mjs` runs every demo deal through `src/utils/commission.js` for every demo user and compares against the committed snapshot `test/fixtures/redesign-baseline.json`. It must pass before and after every restyle. The snapshot is regenerated ONLY when the engine itself is intentionally changed on `main`, never from this branch.
6. **One dates-only exception (step 4, Nov 13 2026).** Garrison granted a single narrow exception to rule 2 for `src/lib/demoData.js`: ONLY `sale_date`, `install_date` and `pay_date` values may be changed, relative to today, so demo mode always shows at least two upcoming paydays, at least one deal each in Projected / Finalized / Paid, a Sales Issue deal, and the existing deduction deal. No amount, person, status, split, override or other field changes; no deals added or removed; the baseline fixture must stay byte-for-byte unchanged (it carries no dates). This is NOT general permission to edit `src/lib/`.
