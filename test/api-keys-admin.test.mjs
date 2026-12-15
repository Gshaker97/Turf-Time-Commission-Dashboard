// API keys managed from Admin → Settings (Keaton, Dec 2026: "Can the api just
// exist in the admin settings?", then "you can give it a name and then just
// paste that key into the other tool, like grok").
//
// WHAT THIS FILE EXISTS TO PROVE is that the convenience did not cost the
// access model. The key is a credential that reads payroll, the roster and
// customer contact details, so: only an active admin may touch it, a listing
// must never carry the secret, and it must not be reachable through the
// ordinary settings path that every browser loads.
//
// AND, since keys became free-text named: that the LABEL is only ever
// displayed while the ROW'S `access` is what the gate reads. The first version
// keyed access off a fixed name, so a name was a permission — the tests below
// pin that a label can no longer promote itself.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import crypto from 'node:crypto'

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8')
const slice = (a, b) => { const i = source.indexOf(a), j = source.indexOf(b, i); assert.ok(i >= 0 && j > i, `${a} … ${b}`); return source.slice(i, j) }
const adminCallerSrc = source.match(/^async function adminCaller\(token\) \{[\s\S]*?\n\}/m)[0]
const handlerSrc = slice('const API_KEY_ACCESS =', "app.post('/api/admin/api-keys'")

// A roster + auth service just real enough to exercise the gate.
function build({ profile = { id: 'p1', name: 'Keaton', role: 'admin', is_admin: true, active: true }, tokenValid = true, rows = [], env = {}, writeFails = null, loadError = '' } = {}) {
  const calls = []
  const state = { rows: [...rows], byToken: new Map(rows.map(r => [r.token, r])) }
  const fakeFetch = async (url, opts = {}) => {
    // The HEADERS and URL are recorded too: whether a write replaces an
    // existing row is decided by on_conflict / Prefer, which a fake row store
    // cannot reveal — asserting on the store alone let an upsert pass.
    calls.push({ url: String(url), method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body })
    if (String(url).includes('/auth/v1/user')) {
      return tokenValid ? { ok: true, json: async () => ({ id: 'auth-1' }) } : { ok: false, text: async () => 'bad' }
    }
    if (String(url).includes('/rest/v1/api_keys')) {
      if (opts.method === 'POST') {
        if (writeFails) return { ok: false, text: async () => writeFails }
        state.rows = [...state.rows, JSON.parse(opts.body)]; return { ok: true, text: async () => '' }
      }
      if (opts.method === 'DELETE') {
        const m = String(url).match(/id=eq\.([^&]+)/)
        state.rows = state.rows.filter(r => String(r.id) !== decodeURIComponent(m ? m[1] : ''))
        return { ok: true, text: async () => '' }
      }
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
    adminCallerSrc + '\n' + handlerSrc + '\n; return { handleApiKeys, apiKeyPublic, API_KEY_ACCESS }')(
    m => ({ ok: false, error: m }), restGet, fakeFetch, { 'Content-Type': 'application/json' }, crypto,
    'https://db.invalid', 'service-key', loadApiKeys, _apiKeys,
    env.jarvis || '', env.dashboard || '', env.grok || '')
  return { ...fn, state, _apiKeys, calls }
}
const body = o => JSON.stringify(o)
const row = (o = {}) => ({ id: o.id || 'k1', label: o.label || 'Grok', token: o.token || 'tok-1', access: o.access || 'full', created_at: 'x', last_used_at: null, note: null })

// The real gate, lifted verbatim — a stub could say yes where production says
// no, certifying an access model that is not the one running.
function gate(rows) {
  const authSrc = source.match(/^function analystAuthorized\(req[^)]*\) \{[\s\S]*?\n\}/m)[0]
  const fullSrc = source.match(/^const ANALYST_FULL = new Set\(\[[^\]]*\]\)$/m)[0] + '\n' + source.match(/^const analystFull = .*$/m)[0]
  const callerSrc = source.match(/^function managedKeyCaller\(supplied\) \{[\s\S]*?\n\}/m)[0]
  const _apiKeys = { byToken: new Map(rows.map(r => [r.token, r])) }
  const touched = []
  const f = new Function('ANALYST_API_KEY', 'DASHBOARD_READ_KEY', 'GROK_API_KEY', '_apiKeys', 'apiKeysMaybeRefresh', 'apiKeyTouch',
    fullSrc + '\n' + callerSrc + '\n' + authSrc + ';return { analystAuthorized, analystFull, managedKeyCaller }')(
    'env-jarvis', '', '', _apiKeys, () => {}, id => touched.push(id))
  return { ...f, touched, req: k => ({ headers: { 'x-api-key': k }, query: {} }) }
}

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
  const rep = build({ profile: { id: 'p2', role: 'rep', is_admin: false, active: true }, rows: [row()] })
  for (const action of ['generate', 'reveal', 'revoke']) {
    const r = await rep.handleApiKeys(body({ action, id: 'k1', label: 'Grok', token: 't' }))
    assert.equal(r.error, 'Admins only', `${action} must be admin-gated`)
  }
  // And nothing was written on the way to being refused.
  assert.equal(rep.calls.filter(c => c.method === 'POST' || c.method === 'DELETE').length, 0)
})

test('A LISTING NEVER CARRIES THE SECRET — only a 4-char tail to tell keys apart', async () => {
  const h = build({ rows: [row({ token: 'abcdef0123456789' })] })
  const r = await h.handleApiKeys(body({ action: 'list', token: 't' }))
  assert.ok(r.ok)
  assert.ok(!JSON.stringify(r).includes('abcdef0123456789'), 'the token must not appear anywhere in a listing')
  assert.equal(r.keys.length, 1)
  assert.equal(r.keys[0].tail, '6789')
  assert.equal(r.keys[0].label, 'Grok')
  assert.equal(r.keys[0].access_label, 'Full access')
  assert.ok(!('token' in r.keys[0]))
})

test('SEVERAL KEYS COEXIST — generating one does not replace another', async () => {
  // The point of the rework. The old handler upserted on a fixed name, so a
  // second full-access consumer had to share Grok's key and revoking cut off
  // both.
  const h = build()
  const a = await h.handleApiKeys(body({ action: 'generate', label: 'Grok', access: 'full', token: 't' }))
  const b = await h.handleApiKeys(body({ action: 'generate', label: 'Claude', access: 'full', token: 't' }))
  assert.ok(a.ok && b.ok)
  assert.notEqual(a.token, b.token)
  assert.notEqual(a.id, b.id)
  assert.match(a.token, /^[0-9a-f]{64}$/, '32 random bytes, hex')
  // Both are live on the NEXT request: the in-process map is what the
  // synchronous auth path reads, so without this a new key would be refused
  // until the cache TTL expired.
  assert.equal(h._apiKeys.byToken.get(a.token).label, 'Grok')
  assert.equal(h._apiKeys.byToken.get(b.token).label, 'Claude')

  // IT IS A PLAIN INSERT. Asserted on the actual request rather than on the
  // fake's row store, because on_conflict is what would silently make two
  // keys one and the stub would happily append either way.
  const writes = h.calls.filter(c => c.method === 'POST' && c.url.includes('/rest/v1/api_keys'))
  assert.equal(writes.length, 2)
  for (const w of writes) {
    assert.ok(!w.url.includes('on_conflict'), 'generate must not upsert over an existing row')
    assert.ok(!String(w.headers.Prefer || '').includes('merge-duplicates'), 'nor resolve duplicates by merging')
  }

  // Two keys MAY share a label while one is rotated out — the id identifies a
  // row, not the name — and the older one must keep working until revoked.
  const c = await h.handleApiKeys(body({ action: 'generate', label: 'Grok', access: 'full', token: 't' }))
  assert.notEqual(c.id, a.id)
  assert.equal(h._apiKeys.rows.length, 3, 'a same-named key is added, never substituted')
  for (const t of [a.token, b.token, c.token]) assert.ok(h._apiKeys.byToken.has(t), 'every generated key stays live')
})

test('A KEY MUST BE NAMED, and the access level is a closed set', async () => {
  const h = build()
  // Several keys can hold one access level now, so the label is the only thing
  // telling them apart when revoking. An unnamed key makes that unanswerable.
  for (const label of [undefined, '', '   ']) {
    const r = await h.handleApiKeys(body({ action: 'generate', label, token: 't' }))
    assert.match(r.error, /Give the key a name/, `empty label (${JSON.stringify(label)}) must be refused`)
  }
  assert.match((await h.handleApiKeys(body({ action: 'generate', label: 'X', access: 'root', token: 't' }))).error, /Unknown access level/)
  assert.match((await h.handleApiKeys(body({ action: 'sudo', token: 't' }))).error, /Unknown action/)
  assert.equal(h.state.rows.length, 0, 'nothing was written by any of those')
  // Access defaults to full when not stated — the panel always sends it, but a
  // missing value must not silently become the restricted level and leave a
  // consumer mysteriously unable to read.
  const d = await h.handleApiKeys(body({ action: 'generate', label: 'Grok', token: 't' }))
  assert.equal(d.access, 'full')
})

test("THE ROW'S ACCESS DECIDES, NOT THE NAME — a label cannot promote itself", () => {
  const g = gate([
    row({ id: 'a', label: 'Grok', token: 'full-tok', access: 'full' }),
    row({ id: 'b', label: 'Metabase', token: 'dash-tok', access: 'dashboard' }),
    // A label chosen to look like the full-access prefix the gate matches on.
    row({ id: 'c', label: 'full:sneaky', token: 'sneaky-tok', access: 'dashboard' }),
  ])
  assert.equal(g.analystAuthorized(g.req('full-tok')), 'full:Grok')
  assert.equal(g.analystFull('full:Grok'), true)

  const dash = g.analystAuthorized(g.req('dash-tok'))
  assert.equal(dash, 'dashboard:Metabase')
  assert.equal(g.analystFull(dash), false, 'a dashboard key must NOT reach the full-access views')

  // The prefix is prepended by us, always, so a free-text label lands behind
  // it and can never start the string.
  const sneaky = g.analystAuthorized(g.req('sneaky-tok'))
  assert.equal(sneaky, 'dashboard:full:sneaky')
  assert.equal(g.analystFull(sneaky), false, 'a label that mimics the prefix must not grant full access')

  // Env keys still win and still carry their access by name.
  assert.equal(g.analystAuthorized(g.req('env-jarvis')), 'jarvis')
  assert.equal(g.analystFull('jarvis'), true)
  assert.equal(g.analystFull('dashboard'), false)
  assert.equal(g.analystAuthorized(g.req('nope')), false)
  // Using a key stamps THAT key, so "did Grok ever connect" is answerable per
  // key rather than per access level.
  assert.deepEqual(g.touched, ['a', 'b', 'c'])
})

test('reveal and revoke work by ID, and a stale id is refused rather than ignored', async () => {
  const h = build({ rows: [row({ id: 'k1', label: 'Grok', token: 'tok-1' }), row({ id: 'k2', label: 'Claude', token: 'tok-2' })] })
  const r = await h.handleApiKeys(body({ action: 'reveal', id: 'k1', token: 't' }))
  assert.equal(r.token, 'tok-1')
  assert.equal(r.label, 'Grok')
  assert.match((await h.handleApiKeys(body({ action: 'reveal', id: 'gone', token: 't' }))).error, /no longer exists/)

  const rv = await h.handleApiKeys(body({ action: 'revoke', id: 'k1', token: 't' }))
  assert.ok(rv.ok)
  assert.equal(rv.label, 'Grok', 'the response names what went, for the toast')
  assert.equal(h._apiKeys.byToken.has('tok-1'), false, 'a revoked key must stop working immediately')
  assert.equal(h._apiKeys.byToken.has('tok-2'), true, 'and the OTHER key must be untouched')
  assert.deepEqual(h.state.rows.map(x => x.id), ['k2'])
  // A second revoke of the same id is refused, not reported as success.
  assert.match((await h.handleApiKeys(body({ action: 'revoke', id: 'k1', token: 't' }))).error, /no longer exists/)
  assert.equal(h.calls.filter(c => c.method === 'DELETE').length, 1, 'and it did not issue a second delete')
})

test('RAILWAY KEYS ARE LISTED, read-only, and never leaked', async () => {
  // They still authorize. A key nobody can find on this page must not keep
  // working unexplained — but it is removed in Railway, not here, so it gets
  // no reveal and no revoke.
  const h = build({ env: { grok: 'railway-grok-9876', dashboard: 'railway-dash-4321' } })
  const r = await h.handleApiKeys(body({ action: 'list', token: 't' }))
  assert.deepEqual(r.env_keys.map(k => k.slot).sort(), ['dashboard', 'grok'])
  const g = r.env_keys.find(k => k.slot === 'grok')
  assert.equal(g.tail, '9876')
  assert.equal(g.access, 'full')
  assert.equal(r.env_keys.find(k => k.slot === 'dashboard').access, 'dashboard', 'the dashboard variable is the restricted level')
  assert.ok(!JSON.stringify(r).includes('railway-grok-9876'), 'the env token must not be echoed')
  assert.ok(!JSON.stringify(r).includes('railway-dash-4321'))
  // An unset variable is simply absent rather than listed as empty.
  const none = await build().handleApiKeys(body({ action: 'list', token: 't' }))
  assert.deepEqual(none.env_keys, [])
})

test('THE KEY IS NOT A SETTING: api_keys is closed to every client role', () => {
  const sql = readFileSync(new URL('../supabase/migrations/065_api_keys.sql', import.meta.url), 'utf8')
  assert.match(sql, /ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY/)
  // RLS on with NO policy is the whole mechanism: there is nothing for the
  // anon/authenticated roles to satisfy, so only the service role gets in.
  assert.doesNotMatch(sql, /CREATE POLICY/, 'adding a policy here would open the table to signed-in browsers')
  assert.match(sql, /REVOKE ALL ON api_keys FROM anon, authenticated/)
  // Access is constrained in the DATABASE too, so a bad write cannot invent a
  // level the gate has never heard of.
  assert.match(sql, /CHECK \(access IN \('full', 'dashboard'\)\)/)
  // PostgREST caches the schema, so a new table it has not been told about
  // reads as PGRST205 — the SAME condition the panel reports as "run the
  // migration". Without this line an admin is told to run the migration they
  // have just run, which is exactly what happened live.
  assert.match(sql, /NOTIFY pgrst, 'reload schema';/, 'the migration must reload the PostgREST schema cache')
  // And it must never be fetched through the ordinary settings path, which
  // every signed-in user loads in full.
  const db = readFileSync(new URL('../src/lib/db.js', import.meta.url), 'utf8')
  assert.doesNotMatch(db, /from\('api_keys'\)/, 'the browser must never query api_keys directly')
  assert.match(db, /\/api\/admin\/api-keys/, 'it goes through the admin-verified server endpoint')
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
  const gen = await w.handleApiKeys(body({ action: 'generate', label: 'Grok', token: 't' }))
  assert.equal(gen.ok, false)
  assert.match(gen.error, /065_api_keys\.sql/)
  assert.doesNotMatch(gen.error, /42P01/, 'the raw database error is translated, not pasted')
})

test('a DIFFERENT failure is never mistaken for "run the migration"', async () => {
  // The detector is matched on table-missing wordings only. If it swallowed
  // every error, a real outage would read as a setup step and nobody would
  // chase the actual fault.
  const w = build({ writeFails: '{"message":"permission denied for table api_keys"}' })
  const r = await w.handleApiKeys(body({ action: 'generate', label: 'Grok', token: 't' }))
  assert.equal(r.ok, false)
  assert.match(r.error, /permission denied/, 'the real error must survive')
  assert.doesNotMatch(r.error, /065_api_keys/)
  const healthy = await build().handleApiKeys(body({ action: 'list', token: 't' }))
  assert.equal(healthy.setup_needed, false, 'a working table never asks for setup')
})
