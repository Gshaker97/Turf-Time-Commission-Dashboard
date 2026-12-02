-- ============================================================
-- 064_competition_prize.sql — WHAT YOU ARE PLAYING FOR.
-- ------------------------------------------------------------
-- Part of the competitions revamp (Dec 2026). Per Keaton: "I dont like the
-- active competition on the website really only takes up a small part of the
-- page. I feel like we can make it look more official and have more hype!"
--
-- A contest's prize had nowhere to live. The page could state the stake for
-- exactly two kinds of contest:
--   • a LOCKER (063) — the top rung's `prize`, and
--   • a ROUND (038) — each round's own `prize`.
-- Every plain race or target had its prize buried in the `rules` PARAGRAPH
-- ("Counts deals you set or closed during the month. Highest revenue wins a
-- steak dinner."), which cannot be read out of prose and so was never shown
-- anywhere above the fold. The seeded demo competitions all do this, which is
-- the evidence that it is how the field is actually being used.
--
-- So: one short, nullable text column, rendered as the stake band under the
-- contest's name. `rules` stays what it is — the terms, in sentences; this is
-- the headline, in a few words ("Steak dinner", "Half-day Friday", "$250").
--
-- Deliberately NOT a number or a structured reward: prizes here are days off,
-- dinners, golf weekends and cash in any mix, and the one thing the page needs
-- to do with the value is print it.
--
-- A locker still reads its ladder for the per-rung prizes; this column is the
-- contest's headline, so on a locker it is the thing the whole ladder is
-- selling ("the Scottsdale golf weekend at the top"). Nothing falls back to
-- anything: an empty prize simply shows no band.
-- ============================================================

ALTER TABLE competitions
  ADD COLUMN IF NOT EXISTS prize TEXT;

COMMENT ON COLUMN competitions.prize IS
  'The contest''s headline prize, in a few words, shown as the stake band on the card. Free text (days off, dinners, cash). `rules` remains the long-form terms; a locker''s per-rung prizes remain in `tiers`.';

-- PostgREST caches the schema; without this the site reports the column as
-- unknown and every competition write fails.
NOTIFY pgrst, 'reload schema';
