-- ============================================================
-- 063_competition_tiers.sql — the PRIZE LOCKER: a ladder of prizes.
-- ------------------------------------------------------------
-- Per Keaton (Dec 2026): "a prize locker with tiers. For example: For Q1, it
-- can have 15 prizes, each prize earned once they hit a certain revenue or
-- sale count."
--
-- IT IS A GOAL MODE, NOT A NEW TYPE. `goal_mode` already says how winning
-- works — 'race' (highest score wins) or 'target' (one number to reach). A
-- locker is simply MANY targets, so it becomes a third value rather than a
-- seventh entry in COMP_TYPES (which answers a different question: WHO
-- competes). That one decision is why this migration adds a single column:
-- a locker composes with individual / team / squads / team_avg for free and
-- inherits rounds, excluded_ids, deals.comp_excluded, the standings
-- drill-down and the Record Book without any of them being touched.
--
-- `goal_mode` carries no CHECK constraint (see 015), so 'locker' needs no
-- constraint change — only the tiers themselves are new.
--
-- Shape mirrors `rounds` (038) exactly — a jsonb array of objects each
-- carrying their own id, edited as a list in the modal:
--   [{ id, at: <number>, prize: <text> }, …]
--   • at    the score that unlocks it, in the competition's OWN metric
--           (baseline revenue, or deal count — ONE metric per ladder, per
--           Keaton: "It'll be one metric per ladder")
--   • prize what they get
-- Order is NOT trusted from the column; `compTiers()` sorts by `at`, so a
-- hand-edited row or a generated ladder can arrive in any order.
--
-- Two rules Keaton confirmed, both of which live in the engine, not here:
--   1. EVERY TIER PASSED STAYS EARNED — "they earn every prize they hit, not
--      just the one they end on". The locker fills up; nothing is taken back
--      when somebody overtakes them.
--   2. NO LIMITED STOCK — everyone who reaches a tier earns it. There is
--      deliberately no `claimed_by` here: if four reps reach $310k, that is
--      four prizes. Adding scarcity later would need that column AND a rule
--      for who wins a tie, so it is not stubbed speculatively.
--
-- The credit rule Keaton described alongside this — self-gens and set leads
-- counting full, closed leads counting a part share — is NOT new and needs no
-- column: it is `credit_mode = 'lead_bonus'` with `credit_split_pct` (015),
-- which already multiplies REVENUE as well as deal counts in `personScore`.
-- ============================================================

ALTER TABLE competitions
  ADD COLUMN IF NOT EXISTS tiers JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN competitions.tiers IS
  'Prize locker ladder when goal_mode = ''locker'': [{ id, at, prize }]. `at` is in the competition''s own metric. Every tier passed stays earned; no limited stock. Sorted by the app, not stored sorted.';

-- PostgREST caches the schema; without this the site reports the column as
-- unknown and every competition write fails.
NOTIFY pgrst, 'reload schema';
