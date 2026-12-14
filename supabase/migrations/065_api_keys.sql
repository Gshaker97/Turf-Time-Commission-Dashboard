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
CREATE TABLE IF NOT EXISTS api_keys (
  name        TEXT PRIMARY KEY,           -- 'grok', and whatever is paired next
  token       TEXT NOT NULL,              -- the secret itself
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by  UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ,               -- stamped on use, for "is this live?"
  note        TEXT
);

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
-- Belt and braces: revoke the table grants too, so a future policy added by
-- mistake still cannot expose it to a signed-in browser without someone also
-- re-granting SELECT on purpose.
REVOKE ALL ON api_keys FROM anon, authenticated;
