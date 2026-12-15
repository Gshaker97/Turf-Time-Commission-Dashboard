-- ============================================================
-- 067_locker_per_prize_metric.sql — a metric, a photo and an order per prize.
-- ------------------------------------------------------------
-- Per Keaton (Dec 2026): "i need it to let me add as many items as wanted
-- individually with the metric for each item as well… let me upload a photo
-- of the item as well."
--
-- This REVERSES 063's "ONE metric per ladder" (his earlier "It'll be one
-- metric per ladder"), so a single locker can now mix "10 deals" with
-- "$250,000 revenue". Three keys are added to each `tiers` entry:
--
--   metric  'deals' | 'revenue' — what THIS prize is won on. Falls back to
--           the competition's own `metric` when absent, so a tier written
--           before this migration still resolves.
--   image   a data URL of the item's photo, resized in the browser exactly
--           the way the site logo already is. No storage bucket to set up.
--   (order) NOT a column — the ARRAY ORDER is now the display order.
--
-- **THE ARRAY ORDER IS THE WHOLE REASON THIS MIGRATION TOUCHES DATA.**
-- 063 sorted the ladder by `at` on read, which only works while every rung
-- is the same unit: $250,000 and 40 deals have no order between them. From
-- here the app preserves the order the admin set by dragging — so the
-- backfill below BAKES THE OLD SORT INTO THE ARRAY before that stops
-- happening. Without it, an existing locker's rungs would render in whatever
-- order they happen to sit in the column, which is not the order anyone set.
--
-- jsonb needs no DDL for new keys, so there is no ALTER TABLE and PostgREST
-- needs no schema reload. The data change is idempotent: a tier that already
-- carries `metric` is left exactly as it is.
-- ============================================================

UPDATE competitions c
   SET tiers = (
     SELECT jsonb_agg(
              CASE WHEN t ? 'metric'
                   THEN t
                   ELSE t || jsonb_build_object('metric', COALESCE(NULLIF(c.metric, ''), 'revenue'))
              END
              -- Ascending by threshold: the order 063 produced on read, now
              -- made permanent. NULLS LAST so an unreachable rung (no number,
              -- which compTiers drops anyway) cannot jump the queue.
              ORDER BY (t->>'at')::numeric NULLS LAST
            )
       FROM jsonb_array_elements(c.tiers) t
   )
 WHERE c.goal_mode = 'locker'
   AND jsonb_typeof(c.tiers) = 'array'
   AND jsonb_array_length(c.tiers) > 0
   -- Only ladders that still have a tier without its own metric, so re-running
   -- this never re-sorts an order an admin has since set by hand.
   AND EXISTS (
     SELECT 1 FROM jsonb_array_elements(c.tiers) t2 WHERE NOT (t2 ? 'metric')
   );

COMMENT ON COLUMN competitions.tiers IS
  'Prize locker when goal_mode = ''locker'': [{ id, at, metric, prize, image }]. `metric` is ''deals'' or ''revenue'' PER PRIZE, falling back to competitions.metric when absent. `image` is a data URL resized in the browser. THE ARRAY ORDER IS THE DISPLAY ORDER — it is no longer sorted by `at`, because mixed metrics have no order between them. Every prize passed stays earned; no limited stock.';
