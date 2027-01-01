-- 069: the four Competitions columns Decision 7 implies, plus call-outs.
--
-- Per Keaton, from the 2027 rebuild: prizes by place (7f), Exclusions (7d),
-- brackets (7b) and rep-created call-outs (7a). All four are jsonb on
-- `competitions`, the same family `rounds` (038), `tiers` (063) and `sides`
-- (038) already use — so this is one migration and no new table.
--
-- THE ONLY PART THAT TOUCHES PERMISSIONS IS CALL-OUTS, and it is deliberately
-- the narrowest widening that makes the feature work. Everything else here is
-- a column an admin already had the right to write.
--
-- DEPENDS ON 006 (`app_settings`) as well as 009 (`competitions`) and 002/013
-- (`my_role` / `my_profile_id`). The seed INSERT at the bottom needs the
-- settings table, which is easy to miss when reading this as "a competitions
-- migration" — it was found by running it against an empty database.
--
-- Verified against real Postgres 16: `bash test/sql/run.sh`, 26 assertions,
-- mutation-checked six ways.
--
-- Idempotent. Safe to re-run.

-- ───────────────────────────────────────────────────────────────────────────
-- 1. The columns
-- ───────────────────────────────────────────────────────────────────────────

-- 7f — A PRIZE PER FINISHING PLACE, plus a line for last.
--   [{ place: 1, prize: 'Steak dinner' }, { place: 'last', prize: 'Buys lunch' }]
-- `competitions.prize` (064) stays as the contest's HEADLINE stake and is what
-- the tile prints; this is the full table, shown on the board. Keeping both is
-- deliberate: "$3,100 behind 2nd" only means something when 2nd is worth
-- something, and a tile has room for one line.
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS prizes JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 7d — EXCLUSIONS: what does not count toward this contest.
--   { min_deal: 0, statuses: [], offices: [], min_volume: 0 }
-- Nothing stopped a rep winning a deal-count contest on five tiny jobs. An
-- EMPTY object means "nothing excluded", which is exactly what every existing
-- contest gets — so no standing moves when this ships.
--
-- Canceled and Hidden are NOT in here and must never be added: they are
-- already gated by `countsInTotals` inside `scores()`, and a second copy of
-- that rule is how the two come to disagree. The UI renders them as locked
-- toggles reading from the engine, not from this column.
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS exclusions JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 7b — BRACKET: pairings and advancement for a knockout contest.
--   { seeds: [id…], rounds: [{ name, matches: [{ a, b, winner }] }] }
-- `rounds` (038) already carries the round WINDOWS; this carries who plays
-- whom. They are separate because a bracket round is a pairing while a 038
-- round is a date range, and a contest can have either without the other.
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS bracket JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 7a — CALL-OUTS.
--
-- `kind` is what separates a rep's challenge from an admin's contest, and it
-- is the column every permission below hangs off. An admin contest is 'admin'
-- and behaves exactly as it does today; only a 'callout' is reachable by a
-- rep. Defaulting every existing row to 'admin' is what makes this migration
-- change nothing for contests that already exist.
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES profiles(id) ON DELETE SET NULL;

-- The lifecycle, per Keaton: the person called out ACCEPTS first, then an
-- admin APPROVES ("It needs admin approval for now"). Accept-then-approve is
-- the order deliberately — the other way round has an admin reviewing
-- challenges that then get declined.
--   pending_accept  → waiting on the people invited
--   pending_approval→ they said yes, waiting on an admin
--   active          → running; this is the only state everyone can see
--   declined        → dead (refused by an invitee, or refused by an admin)
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS callout_state TEXT NOT NULL DEFAULT 'active';

-- WHO WAS INVITED, as a flat array of profile ids. It duplicates what is
-- already inside participant_ids / sides[].rep_ids, and that is on purpose:
-- the READ POLICY below has to ask "is the caller involved in this?" and a
-- policy cannot afford to walk the side structure. One flat list, one `?`
-- lookup, no jsonb spelunking inside a row-security check.
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS callout_invites JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Each invitee's answer: { "<profile id>": "accepted" | "declined" }.
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS callout_accepts JSONB NOT NULL DEFAULT '{}'::jsonb;

-- WHEN IS IT READY, and it differs by shape because it has to (per Keaton):
--   'all'  — a TEAM call-out needs everyone. `squads` scores by side total, so
--            3v2 is a formality rather than a contest.
--   'any2' — a free-for-all runs with whoever says yes, as long as two do. A
--            decline just means fewer players.
-- This is the ONE piece of call-out logic that lives in SQL, because the RPC
-- below has to decide when to advance the state. The SHAPE that picks the rule
-- is decided in the app, where the entrant types live.
ALTER TABLE competitions ADD COLUMN IF NOT EXISTS callout_rule TEXT NOT NULL DEFAULT 'all';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'competitions_kind_chk') THEN
    ALTER TABLE competitions ADD CONSTRAINT competitions_kind_chk
      CHECK (kind IN ('admin','callout'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'competitions_callout_state_chk') THEN
    ALTER TABLE competitions ADD CONSTRAINT competitions_callout_state_chk
      CHECK (callout_state IN ('pending_accept','pending_approval','active','declined'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'competitions_callout_rule_chk') THEN
    ALTER TABLE competitions ADD CONSTRAINT competitions_callout_rule_chk
      CHECK (callout_rule IN ('all','any2'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS competitions_kind_state_idx ON competitions (kind, callout_state);

-- ───────────────────────────────────────────────────────────────────────────
-- 2. Reading a call-out — "declining is quiet" is a DATABASE rule
-- ───────────────────────────────────────────────────────────────────────────
--
-- Per Keaton: "Declining is quiet — only the challenger sees it. A public
-- decline means nobody ever declines, which means people avoid being called
-- out at all."
--
-- The existing policy is `USING (TRUE)` for every signed-in user, so a
-- pending or declined call-out would be on the floor's screen the moment it
-- was created. Leaving that to a frontend filter would make the promise a
-- convention rather than a guarantee — and this one is the difference between
-- the feature working and nobody using it.
--
-- ADMIN CONTESTS ARE UNAFFECTED: `kind <> 'callout'` short-circuits to TRUE,
-- which is byte-for-byte today's behaviour for every row that exists.
DROP POLICY IF EXISTS competitions_read ON competitions;
CREATE POLICY competitions_read ON competitions
  FOR SELECT TO authenticated
  USING (
    kind <> 'callout'                         -- every contest that exists today
    OR callout_state = 'active'               -- "everyone can see a RUNNING call-out"
    OR my_role() = 'admin'                    -- admins approve them, so they see them
    OR created_by = my_profile_id()           -- the challenger sees their own
    OR callout_invites ? my_profile_id()::text  -- and so does anyone invited
  );

-- ───────────────────────────────────────────────────────────────────────────
-- 3. Writing — a rep may create a call-out and nothing else
-- ───────────────────────────────────────────────────────────────────────────
--
-- The VP/admin policy is untouched and still governs every admin contest.
-- This is a SECOND permissive policy, so the two OR together.
--
-- WHAT A REP CAN DO: insert a call-out they created, in the pending state,
-- and edit or delete it WHILE IT IS STILL PENDING ACCEPTANCE.
--
-- WHAT THEY CANNOT DO, and each clause is load-bearing:
--   * create anything that is not a call-out (`kind = 'callout'`);
--   * create one in anyone else's name (`created_by = my_profile_id()`);
--   * SELF-APPROVE — `callout_state = 'pending_accept'` appears in the
--     WITH CHECK, so a rep cannot write 'active' on the way in OR on the way
--     out of an update. Advancing the state is only ever done by the two
--     SECURITY DEFINER functions below, which check who is calling;
--   * touch a call-out once it has been accepted or approved (the USING
--     clause stops matching), so the rules cannot change under a contest that
--     people have already agreed to;
--   * touch an admin contest at all.
--
-- NOTE what creating a contest does NOT expose: competitions carry no money.
-- Standings are computed in the browser from the deal feed the viewer already
-- reads, so a call-out grants its creator no figure they could not already
-- see. That is why this widening is safe at all.
DROP POLICY IF EXISTS competitions_callout_own ON competitions;
CREATE POLICY competitions_callout_own ON competitions
  FOR ALL TO authenticated
  USING (
    kind = 'callout'
    AND created_by = my_profile_id()
    AND callout_state = 'pending_accept'
  )
  WITH CHECK (
    kind = 'callout'
    AND created_by = my_profile_id()
    AND callout_state = 'pending_accept'
  );

-- ───────────────────────────────────────────────────────────────────────────
-- 4. Responding and approving — the only paths that move the state
-- ───────────────────────────────────────────────────────────────────────────
--
-- Both are SECURITY DEFINER and both re-check the caller themselves rather
-- than trusting anything passed in, the same shape as 057's
-- `override_locked_deal` and 058's team-move functions.

-- Does this contest need an admin's sign-off? Keaton said "for now", which is
-- the whole reason this is a SETTING and not a hard-coded branch — he will
-- want to loosen it, and it belongs beside the other admin-editable behaviour.
-- A MISSING KEY MEANS TRUE: the safe answer when nobody has configured it is
-- the one that keeps a human in the loop.
CREATE OR REPLACE FUNCTION callout_needs_approval()
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT value::text <> 'false' FROM app_settings WHERE key = 'callout_requires_approval'),
    TRUE
  );
$$;

-- An invitee accepts or declines. Returns the call-out's new state.
CREATE OR REPLACE FUNCTION respond_to_callout(p_comp UUID, p_accept BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  me        UUID := my_profile_id();
  c         competitions%ROWTYPE;
  answers   JSONB;
  yes_count INT;
  all_in    BOOLEAN;
  next_state TEXT;
BEGIN
  IF me IS NULL THEN
    RAISE EXCEPTION 'No profile for this login' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO c FROM competitions WHERE id = p_comp FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such competition' USING ERRCODE = 'P0002';
  END IF;
  IF c.kind <> 'callout' THEN
    RAISE EXCEPTION 'Not a call-out' USING ERRCODE = '22023';
  END IF;
  IF c.callout_state <> 'pending_accept' THEN
    RAISE EXCEPTION 'This call-out is no longer waiting on answers' USING ERRCODE = '22023';
  END IF;
  -- Only someone actually invited may answer. Without this, anyone could
  -- accept on a stranger's behalf and push the contest to an admin.
  IF NOT (c.callout_invites ? me::text) THEN
    RAISE EXCEPTION 'You were not called out on this one' USING ERRCODE = '42501';
  END IF;

  answers := c.callout_accepts || jsonb_build_object(
    me::text, CASE WHEN p_accept THEN 'accepted' ELSE 'declined' END);

  SELECT COUNT(*) INTO yes_count
  FROM jsonb_each_text(answers) WHERE value = 'accepted';

  -- Has everyone invited answered yes?
  SELECT bool_and(COALESCE(answers ->> x, '') = 'accepted') INTO all_in
  FROM jsonb_array_elements_text(c.callout_invites) AS t(x);
  all_in := COALESCE(all_in, FALSE);

  next_state := CASE
    -- A TEAM call-out needs everyone; one decline kills it, and the app
    -- offers a swap rather than leaving five people's yes wasted.
    WHEN c.callout_rule = 'all' AND NOT p_accept THEN 'declined'
    WHEN c.callout_rule = 'all' AND all_in THEN
      CASE WHEN callout_needs_approval() THEN 'pending_approval' ELSE 'active' END
    -- A free-for-all runs with whoever says yes, as long as two do. The
    -- challenger counts as one of them, which is why the floor is 1 here:
    -- `callout_invites` lists the people CALLED OUT, not the creator.
    WHEN c.callout_rule = 'any2' AND yes_count >= 1
         AND (SELECT COUNT(*) FROM jsonb_each_text(answers)) = jsonb_array_length(c.callout_invites) THEN
      CASE WHEN callout_needs_approval() THEN 'pending_approval' ELSE 'active' END
    WHEN c.callout_rule = 'any2'
         AND (SELECT COUNT(*) FROM jsonb_each_text(answers)) = jsonb_array_length(c.callout_invites)
         THEN 'declined'
    ELSE 'pending_accept'
  END;

  UPDATE competitions
     SET callout_accepts = answers,
         callout_state   = next_state
   WHERE id = p_comp;

  RETURN next_state;
END $$;

-- An admin approves or refuses. Keaton reversed an earlier "no approval
-- needed" to "It needs admin approval for now", so this is the gate.
CREATE OR REPLACE FUNCTION approve_callout(p_comp UUID, p_approve BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c competitions%ROWTYPE;
  next_state TEXT;
BEGIN
  IF my_role() <> 'admin' THEN
    RAISE EXCEPTION 'Only an admin can approve a call-out' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO c FROM competitions WHERE id = p_comp FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such competition' USING ERRCODE = 'P0002';
  END IF;
  IF c.kind <> 'callout' THEN
    RAISE EXCEPTION 'Not a call-out' USING ERRCODE = '22023';
  END IF;
  -- Deliberately allows approving straight from pending_accept as well: an
  -- admin waving one through before everyone has answered is a judgement
  -- call, and refusing it here would only send them to raw SQL.
  IF c.callout_state NOT IN ('pending_accept','pending_approval') THEN
    RAISE EXCEPTION 'This call-out has already been settled' USING ERRCODE = '22023';
  END IF;

  next_state := CASE WHEN p_approve THEN 'active' ELSE 'declined' END;
  UPDATE competitions SET callout_state = next_state WHERE id = p_comp;
  RETURN next_state;
END $$;

REVOKE ALL ON FUNCTION respond_to_callout(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION approve_callout(UUID, BOOLEAN)   FROM PUBLIC;
REVOKE ALL ON FUNCTION callout_needs_approval()         FROM PUBLIC;
GRANT EXECUTE ON FUNCTION respond_to_callout(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION approve_callout(UUID, BOOLEAN)    TO authenticated;
GRANT EXECUTE ON FUNCTION callout_needs_approval()          TO authenticated;

-- The gate, seeded ON so the first call-out cannot go live unseen. Admin →
-- Settings edits it from here on; ON CONFLICT DO NOTHING means re-running
-- this migration never re-arms a gate an admin has deliberately turned off.
INSERT INTO app_settings (key, value)
VALUES ('callout_requires_approval', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;
