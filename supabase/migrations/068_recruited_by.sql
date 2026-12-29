-- 068: profiles.recruited_by — who brought this person into the company.
--
-- Per Keaton: "I need it to work with branches now, so if someone has recruited
-- someone, they show up under that person."
--
-- THIS IS A SECOND TREE OVER THE SAME PEOPLE, and it is NOT the reports-to
-- tree. `manager_id` says who you answer to and drives teams, overrides and
-- attribution; `recruited_by` says who brought you in and drives nothing but
-- the shape of the People chart — for now. Keaton's words were "not yet, but
-- it will" pay, which is the whole reason the column is GUARDED from day one:
-- a field that will eventually move money must never have been self-editable,
-- or the history behind the first payout is worthless.
--
-- A recruit is always on their recruiter's team (per Keaton), so the chart can
-- nest within a team column and never has to reach across one. Nothing here
-- enforces that — it is a policy about how people are assigned, not a
-- constraint, and enforcing it in SQL would block a legitimate mid-year team
-- reorg. The chart simply shows a recruit at the top level of their own team
-- when their recruiter isn't in the same column.
--
-- Idempotent. Safe to re-run.

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS recruited_by UUID REFERENCES profiles(id) ON DELETE SET NULL;

COMMENT ON COLUMN profiles.recruited_by IS
  'Who recruited this person. NULL = nobody did, which is the default and renders at the top level of their team. NOT the reports-to chain (manager_id) — this one does not affect teams, overrides, attribution or any dollar.';

-- Finding a person's recruits is the chart's hot path: once per column, per
-- render. Small table, but the index costs nothing and the lookup is by value.
CREATE INDEX IF NOT EXISTS profiles_recruited_by_idx ON profiles (recruited_by);

-- NOBODY IS THEIR OWN RECRUITER. A one-step loop is the easy half of the cycle
-- problem and the only half SQL can check cheaply; a longer cycle (A→B→A) is
-- refused by the app before the write, since a CHECK cannot walk the chain.
ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_recruited_by_not_self;
ALTER TABLE profiles ADD CONSTRAINT profiles_recruited_by_not_self
  CHECK (recruited_by IS NULL OR recruited_by <> id);

-- Re-assert the privileged-column guard with recruited_by protected.
-- Carried forward verbatim from 062 (and 032 before it), INCLUDING the
-- `auth.uid() IS NULL` service bypass — dropping that line would silently
-- break login creation again (GoTrue's auto-link trigger writes
-- profiles.auth_id with no session).
CREATE OR REPLACE FUNCTION guard_profile_columns()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF auth.uid() IS NULL OR my_role() = 'admin' THEN
    RETURN NEW;
  END IF;
  NEW.role             := OLD.role;
  NEW.is_admin         := OLD.is_admin;
  NEW.ghost            := OLD.ghost;
  NEW.roster_status    := OLD.roster_status;
  NEW.away_until       := OLD.away_until;
  NEW.recruited_by     := OLD.recruited_by;
  NEW.email            := OLD.email;
  NEW.auth_id          := OLD.auth_id;
  NEW.manager_id       := OLD.manager_id;
  NEW.director_id      := OLD.director_id;
  NEW.vp_id            := OLD.vp_id;
  NEW.active           := OLD.active;
  NEW.hire_date        := OLD.hire_date;
  NEW.termination_date := OLD.termination_date;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.guard_profile_columns() SET search_path = public;

-- No seed, deliberately. An empty column renders exactly today's chart —
-- everyone on the top line of their team — so this can be filled in a person
-- at a time instead of needing a backfill before it is useful.
