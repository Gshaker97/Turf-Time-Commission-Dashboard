// API keys managed from Admin → Settings (Keaton, Dec 2026: "Can the api just
// exist in the admin settings?").
//
// WHAT THIS FILE EXISTS TO PROVE is that the convenience did not cost the
// access model. The key is a credential that reads payroll, the roster and
// customer contact details, so: only an active admin may touch it, a listing
// must never carry the secret, and it must not be reachable through the
// ordinary settings path that every browser loads.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import crypto from 'node:crypto'

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8')
const slice = (a, b) => { const i = source.indexOf(a), j = source.indexOf(b, i); assert.ok(i >= 0 && j > i, `${a} … ${b}`); return source.slice(i, j) }
const adminCallerSrc = source.match(/^async function adminCaller\(token\) \{[\s\S]*?\n\}/m)[0]
const handlerSrc = slice('const API_KEY_NAMES =', "app.post('/api/admin/api-keys'")

// A roster + auth service just real enough to exercise the gate.
function build({ profile = { id: 'p1', name: 'Keaton', role: 'admin', is_admin: true, active: true }, tokenValid = true, rows = [], env = {}, writeFails = null, loadError = '' } = {}) {
  const calls = []
  const state = { rows: [...rows], byToken: new Map(rows.map(r => [r.token, r.name])) }
  const fakeFetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET' })
    if (String(url).includes('/auth/v1/user')) {
      return tokenValid ? { ok: true, json: async () => ({ id: 'auth-1' }) } : { ok: false, text: async () => 'bad' }
    }
    if (String(url).includes('/rest/v1/api_keys')) {
      if (opts.method === 'POST') {
        if (writeFails) return { ok: false, text: async () => writeFails }
        const row = JSON.parse(opts.body); state.rows = [...state.rows.filter(r => r.name !== row.name), row]; return { ok: true, text: async () => '' }
      }
      if (opts.method === 'DELETE') { state.rows = state.rows.filter(r => !String(url).includes(`name=eq.${r.name}`)); return { ok: true, text: async () => '' } }
      return { ok: true, text: async () => '' }
    }
    return { ok: true, json: async () => ([]), text: async () => '' }
  }
  const restGet = async path => {
    if (path.includes('/profiles')) return profile ? [profile] : []
    if (path.includes('/api_keys')) return state.rows
    return []
  }
  const _apiKeys = { at: Date.now(), loading: null, byToken: state.byToken, rows: state.rows, error: loadError }
  const loadApiKeys = async () => { _apiKeys.rows = state.rows; return _apiKeys }
  const fn = new Function(
    'err', 'restGet', 'fetch', 'jsonHeaders', 'crypto', 'SUPABASE_URL', 'SERVICE_KEY',
    'loadApiKeys', '_apiKeys', 'ANALYST_API_KEY', 'DASHBOARD_READ_KEY', 'GROK_API_KEY',
    adminCallerSrc + '\n' + handlerSrc + '\n; return { handleApiKeys, apiKeyPublic }')(
    m => ({ ok: false, error: m }), restGet, fakeFetch, { 'Content-Type': 'application/json' }, crypto,
    'https://db.invalid', 'service-key', loadApiKeys, _apiKeys,
    env.jarvis || '', env.dashboard || '', env.grok || '')
  return { ...fn, state, _apiKeys, calls }
}
const body = o => JSON.stringify(o)

test('ONLY AN ACTIVE ADMIN gets through — no token, bad token, rep, deactivated admin', async () => {
  assert.equal((await build().handleApiKeys(body({ action: 'list' }))).error, 'Not signed in')
  assert.equal((await build({ tokenValid: false }).handleApiKeys(body({ action: 'list', token: 't' }))).error, 'Session invalid — sign in again')
  // A plain rep.
  assert.equal((await build({ profile: { id: 'p2', role: 'rep', is_admin: false, active: true } }).handleApiKeys(body({ action: 'list', token: 't' }))).error, 'Admins only')
  // Someone who HAS left: a live token must not still open this door.
  assert.equal((await build({ profile: { id: 'p1', role: 'admin', is_admin: true, active: false } }).handleApiKeys(body({ action: 'list', token: 't' }))).error, 'Admins only')
  // No profile at all for that auth id.
  assert.equal((await build({ profile: null }).handleApiKeys(body({ action: 'list', token: 't' }))).error, 'Admins only')
})

test('every WRITE action is behind the same gate, not just list', async () => {
  const rep = build({ profile: { id: 'p2', role: 'rep', is_admin: false, active: true } })
  for (const action of ['generate', 'reveal', 'revoke']) {
    const r = await rep.handleApiKeys(body({ action, name: 'grok', token: 't' }))
    assert.equal(r.error, 'Admins only', `${action} must be admin-gated`)
  }
  // And nothing was written on the way to being refused.
  assert.equal(rep.calls.filter(c => c.method === 'POST' || c.method === 'DELETE').length, 0)
})

test('A LISTING NEVER CARRIES THE SECRET — only a 4-char tail to tell keys apart', async () => {
  const h = build({ rows: [{ name: 'grok', token: 'abcdef0123456789', created_at: 'x', last_used_at: null }] })
  const r = await h.handleApiKeys(body({ action: 'list', token: 't' }))
  assert.ok(r.ok)
  const blob = JSON.stringify(r)
  assert.ok(!blob.includes('abcdef0123456789'), 'the token must not appear anywhere in a listing')
  const grok = r.keys.find(k => k.name === 'grok')
  assert.equal(grok.tail, '6789')
  assert.equal(grok.configured, true)
  assert.ok(!('token' in grok))
  // Keys that do not exist yet are still listed, so the panel can offer
  // "Generate" instead of making an admin guess the name.
  assert.deepEqual(r.keys.map(k => k.name).sort(), ['dashboard', 'grok', 'jarvis'])
  assert.equal(r.keys.find(k => k.name === 'jarvis').configured, false)
})

test('generate: a long random token, saved, and live on the NEXT request (cache updated in process)', async () => {
  const h = build()
  const r = await h.handleApiKeys(body({ action: 'generate', name: 'grok', token: 't' }))
  assert.ok(r.ok)
  assert.match(r.token, /^[0-9a-f]{64}$/, '32 random bytes, hex')
  // The in-process map is what analystAuthorized reads synchronously; without
  // this the new key would be refused until the cache TTL expired.
  assert.equal(h._apiKeys.byToken.get(r.token), 'grok')
  assert.equal(h.state.rows.find(x => x.name === 'grok').token, r.token)
  // Two generates never collide.
  const again = await build().handleApiKeys(body({ action: 'generate', name: 'grok', token: 't' }))
  assert.notEqual(again.token, r.token)
})

test('reveal returns the token to an admin, and says so plainly when it lives in Railway', async () => {
  const have = build({ rows: [{ name: 'grok', token: 'tok-123', created_at: 'x' }] })
  assert.equal((await have.handleApiKeys(body({ action: 'reveal', name: 'grok', token: 't' }))).token, 'tok-123')
  const envOnly = build({ env: { grok: 'from-railway' } })
  const r = await envOnly.handleApiKeys(body({ action: 'reveal', name: 'grok', token: 't' }))
  assert.equal(r.ok, false)
  assert.match(r.error, /Railway/, 'an env-backed key cannot be shown here and must say why')
  assert.ok(!JSON.stringify(r).includes('from-railway'), 'and must not leak it in the refusal')
  const none = build()
  assert.match((await none.handleApiKeys(body({ action: 'reveal', name: 'jarvis', token: 't' }))).error, /generate one/)
})

test('revoke clears the cache AND warns when a Railway variable still authorizes', async () => {
  const h = build({ rows: [{ name: 'grok', token: 'tok-9', created_at: 'x' }] })
  const r = await h.handleApiKeys(body({ action: 'revoke', name: 'grok', token: 't' }))
  assert.ok(r.ok)
  assert.equal(h._apiKeys.byToken.has('tok-9'), false, 'a revoked key must stop working immediately')
  assert.equal(r.still_env_backed, false)
  // The dangerous case: revoking the row while an env var of the same name
  // still grants access. Reporting ok with no warning would read as "revoked".
  const both = build({ rows: [{ name: 'grok', token: 'tok-9', created_at: 'x' }], env: { grok: 'from-railway' } })
  assert.equal((await both.handleApiKeys(body({ action: 'revoke', name: 'grok', token: 't' }))).still_env_backed, true)
})

test('an unknown key name is refused rather than silently created', async () => {
  const h = build()
  assert.match((await h.handleApiKeys(body({ action: 'generate', name: 'anything', token: 't' }))).error, /Unknown key/)
  assert.match((await h.handleApiKeys(body({ action: 'sudo', name: 'grok', token: 't' }))).error, /Unknown action/)
})

test('THE KEY IS NOT A SETTING: api_keys is closed to every client role', () => {
  const sql = readFileSync(new URL('../supabase/migrations/065_api_keys.sql', import.meta.url), 'utf8')
  assert.match(sql, /ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY/)
  // RLS on with NO policy is the whole mechanism: there is nothing for the
  // anon/authenticated roles to satisfy, so only the service role gets in.
  assert.doesNotMatch(sql, /CREATE POLICY/, 'adding a policy here would open the table to signed-in browsers')
  assert.match(sql, /REVOKE ALL ON api_keys FROM anon, authenticated/)
  // And it must never be fetched through the ordinary settings path, which
  // every signed-in user loads in full.
  const db = readFileSync(new URL('../src/lib/db.js', import.meta.url), 'utf8')
  assert.doesNotMatch(db, /from\('api_keys'\)/, 'the browser must never query api_keys directly')
  assert.match(db, /\/api\/admin\/api-keys/, 'it goes through the admin-verified server endpoint')
})

test('analystAuthorized accepts a MANAGED key and maps it to its own name', () => {
  // Pinned on the real function so a managed key is a first-class caller and
  // not a special case bolted on beside the env keys.
  const auth = source.match(/^function analystAuthorized\(req[^)]*\) \{[\s\S]*?\n\}/m)[0]
  const full = source.match(/^const ANALYST_FULL = new Set\(\[[^\]]*\]\)$/m)[0] + '\n' + source.match(/^const analystFull = .*$/m)[0]
  // The auth path depends on exactly ONE name for managed keys, so that is
  // what gets injected — refresh, lookup and usage-stamping live behind it.
  const map = new Map([['managed-grok-token', 'grok']])
  const f = new Function('ANALYST_API_KEY', 'DASHBOARD_READ_KEY', 'GROK_API_KEY', 'managedKeyName',
    full + '\n' + auth + ';return { analystAuthorized, analystFull }')('env-jarvis', '', '', k => map.get(k) || null)
  const req = k => ({ headers: { 'x-api-key': k }, query: {} })
  assert.equal(f.analystAuthorized(req('managed-grok-token')), 'grok')
  assert.equal(f.analystFull('grok'), true, 'and it is full-access, as Keaton chose')
  assert.equal(f.analystAuthorized(req('env-jarvis')), 'jarvis', 'env keys still win')
  assert.equal(f.analystAuthorized(req('nope')), false)
})

test('A MISSING TABLE IS A SETUP STEP, not a mystery database error', async () => {
  // Migration 065 is run by hand in Studio, so there is a real window where
  // the code is deployed and the table is not there. "No keys yet" and "no
  // table" look identical in an empty list; the second is something the admin
  // must act on, and a raw PostgREST error reads like the site is broken.
  const missing = build({ loadError: 'Could not find the table \'public.api_keys\' in the schema cache (PGRST205)' })
  const list = await missing.handleApiKeys(body({ action: 'list', token: 't' }))
  assert.equal(list.setup_needed, true)
  assert.match(list.setup_message, /065_api_keys\.sql/, 'it must name the migration to run')
  assert.ok(Array.isArray(list.keys), 'and still render the panel rather than failing outright')

  // Writing hits the same wall and must give the same instruction.
  const w = build({ writeFails: '{"code":"42P01","message":"relation \\"public.api_keys\\" does not exist"}' })
  const gen = await w.handleApiKeys(body({ action: 'generate', name: 'grok', token: 't' }))
  assert.equal(gen.ok, false)
  assert.match(gen.error, /065_api_keys\.sql/)
  assert.doesNotMatch(gen.error, /42P01/, 'the raw database error is translated, not pasted')
})

test('a DIFFERENT failure is never mistaken for "run the migration"', async () => {
  // The detector is matched on table-missing wordings only. If it swallowed
  // every error, a real outage would read as a setup step and nobody would
  // chase the actual fault.
  const w = build({ writeFails: '{"message":"permission denied for table api_keys"}' })
  const r = await w.handleApiKeys(body({ action: 'generate', name: 'grok', token: 't' }))
  assert.equal(r.ok, false)
  assert.match(r.error, /permission denied/, 'the real error must survive')
  assert.doesNotMatch(r.error, /065_api_keys/)
  const healthy = await build().handleApiKeys(body({ action: 'list', token: 't' }))
  assert.equal(healthy.setup_needed, false, 'a working table never asks for setup')
})
