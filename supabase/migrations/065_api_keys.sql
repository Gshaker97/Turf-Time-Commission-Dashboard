-- 065: API keys for outside services (Grok, and anything paired later), managed
-- from Admin → Settings instead of a Railway variable.
--
-- WHY THIS IS ITS OWN TABLE AND NOT AN `app_settings` ROW — the whole point:
-- `app_settings_read` is `FOR SELECT TO authenticated USING (TRUE)`, and
-- `fetchSettings` in src/lib/db.js does a bare `.select('key,value')`, so EVERY
-- signed-in user's browser downloads EVERY settings row on page load. A
-- full-access analyst key stored there would be handed to every rep, and that
-- key reads payroll, the roster and customer contact details. It would be a
-- privilege escalation dressed as a settings field.
--
-- RLS IS ENABLED AND THERE ARE DELIBERATELY NO POLICIES. With RLS on and no
-- policy, PostgREST's anon and authenticated roles can neither read nor write
-- this table — there is no policy for them to satisfy. Only the SERVICE ROLE,
-- which bypasses RLS, reaches it, and the only service-role path is the
-- admin-verified /api/admin/api-keys endpoint in server.js. Do not add a
-- policy here "so the frontend can read it"; the frontend must never read it.
--
-- THE NAME IS A LABEL AND THE ACCESS LEVEL IS ITS OWN COLUMN. The first draft
-- keyed the table on a FIXED name ('grok' | 'jarvis' | 'dashboard') and the
-- auth gate matched on that name to decide access — so the name WAS the
-- permission, and there could only ever be one key per consumer. Keaton asked
-- for the ordinary shape ("you can give it a name and then just paste that key
-- into the other tool"), which needs the two ideas separated: `label` is free
-- text for a person to read, `access` is what the gate reads. That also means
-- two tools can hold full access under separate keys, so revoking one does not
-- cut off the other, and `last_used_at` says which of them is actually calling.
--
-- `label` is deliberately NOT unique — two keys may legitimately be called the
-- same thing while one is being rotated out, and the id is what identifies a
-- row. The TOKEN is unique, because two rows sharing one secret would make
-- `last_used_at` and revocation ambiguous.
CREATE TABLE IF NOT EXISTS api_keys (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label        TEXT NOT NULL,              -- what a person calls it: 'Grok'
  token        TEXT NOT NULL,              -- the secret itself
  access       TEXT NOT NULL DEFAULT 'full',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ,                -- stamped on use, for "is this live?"
  note         TEXT
);

-- Upgrade a table created by the FIRST version of this migration (name as the
-- primary key, no label/access). It is written as an in-place upgrade rather
-- than a drop-and-recreate because a key may already have been generated and
-- pasted into a connector, and dropping the table would silently kill it.
-- No-ops on a fresh install, where `name` never existed.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'api_keys' AND column_name = 'name'
  ) THEN
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid();
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS label TEXT;
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS access TEXT;
    -- The old fixed names carried the access level, so it can be read off them:
    -- 'dashboard' was the restricted key, 'grok' and 'jarvis' were full.
    UPDATE api_keys
       SET label  = COALESCE(label, initcap(name)),
           access = COALESCE(access, CASE WHEN name = 'dashboard' THEN 'dashboard' ELSE 'full' END);
    ALTER TABLE api_keys DROP CONSTRAINT IF EXISTS api_keys_pkey;
    ALTER TABLE api_keys ADD PRIMARY KEY (id);
    ALTER TABLE api_keys DROP COLUMN name;
    ALTER TABLE api_keys ALTER COLUMN label SET NOT NULL;
    ALTER TABLE api_keys ALTER COLUMN access SET NOT NULL;
    ALTER TABLE api_keys ALTER COLUMN access SET DEFAULT 'full';
  END IF;
END $$;

-- Both paths converge here, so a fresh install and an upgraded table end up
-- with the same constraints. CHECK has no ADD ... IF NOT EXISTS, hence the
-- catalogue lookup.
CREATE UNIQUE INDEX IF NOT EXISTS api_keys_token_key ON api_keys (token);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_access_check') THEN
    ALTER TABLE api_keys ADD CONSTRAINT api_keys_access_check CHECK (access IN ('full', 'dashboard'));
  END IF;
END $$;

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
-- Belt and braces: revoke the table grants too, so a future policy added by
-- mistake still cannot expose it to a signed-in browser without someone also
-- re-granting SELECT on purpose.
REVOKE ALL ON api_keys FROM anon, authenticated;

-- POSTGREST CACHES THE SCHEMA, so a brand-new table it has not been told
-- about comes back as PGRST205 "could not find the table in the schema
-- cache" — which is indistinguishable, from the server's side, from the
-- table genuinely not existing. Without this the Settings panel keeps
-- telling an admin to run the migration they have just run. Every recent
-- migration here ends with the same line (045, 048, 054, 057, 058); this one
-- was missed, and it surfaced the moment the table was created live.
NOTIFY pgrst, 'reload schema';
