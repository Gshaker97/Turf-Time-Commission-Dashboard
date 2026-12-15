-- ============================================================
-- 066_sales_role_drop_both.sql — two sales roles, not three.
-- ------------------------------------------------------------
-- Per Keaton (Dec 15 2026): "for roles, we dont need the 'both.' just need
-- setters and closers. Closers also set so theres no need for both to exist.
-- Please remove both and update anyones role who is on both to closer."
--
-- `both` was never only a label. Two pages read it and DISAGREED about what
-- it meant for the Close ratio:
--   • Dashboard  (`closeRatio`)      — `role === 'closer' || role === 'both'`
--                                      → the CLOSER view (closes ÷ ran)
--   • Advanced stats                 — `isCloser(role) && !isSetter(role)`,
--                                      which is FALSE for 'both'
--                                      → the SETTER view (deals ÷ setRan)
-- So one person's Close ratio read two different numbers on two screens.
-- `both` was the only value they differed on, which is why deleting it fixes
-- the disagreement rather than moving it: 'setter' and 'closer' already
-- resolve the same way under both expressions.
--
-- Everyone on 'both' becomes 'closer', which is what Keaton asked for and
-- what the Dashboard already treated them as — so no figure on that page
-- moves. On Advanced stats their Close ratio DOES change, to the one the
-- Dashboard has been showing all along.
--
-- Still display/filter only: no commission, override, payroll or permission
-- logic reads this column. Still unguarded by guard_profile_columns() (see
-- 062's note) — nothing here changes that.
--
-- Idempotent: re-running is a no-op once no row is on 'both'.
-- ============================================================

-- 1. Migrate the data BEFORE tightening the constraint, or the ALTER fails
--    on the rows it is meant to be protecting.
UPDATE profiles SET sales_role = 'closer' WHERE sales_role = 'both';

-- 2. Swap the CHECK. The constraint was created inline by 061, so Postgres
--    named it automatically — find it by the column it references rather
--    than guessing a name, and drop whatever is there before adding ours.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = rel.relnamespace
     WHERE ns.nspname = 'public'
       AND rel.relname = 'profiles'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%sales_role%'
  LOOP
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE profiles
  ADD CONSTRAINT profiles_sales_role_check
  CHECK (sales_role IS NULL OR sales_role IN ('setter', 'closer'));

COMMENT ON COLUMN profiles.sales_role IS
  'setter | closer | NULL (unset). A closer is understood to set as well, so there is no third value. Display/filter only; per-deal credit stays on deals.setter_id / deals.closer_id.';

NOTIFY pgrst, 'reload schema';
