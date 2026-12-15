// The analyst-API expansion (Dec 2026), requested through Keaton by the
// outside assistant: feeds for tables nothing exposed, since/until/offset so a
// caller is not stuck inside the hourly snapshot's caps, a single-deal view,
// and a read-only data-quality report.
//
// WHAT THIS FILE EXISTS TO PROVE, in order of what would actually hurt:
//  1. A feed, its spec entry and its snapshot table cannot drift apart. A feed
//     with no table serves [] forever and reads as "nothing there"; a table
//     with no spec entry is invisible to the assistant, which is the whole
//     complaint this work answers.
//  2. A caller can never name a table, a column or an operator — only values.
//  3. `since` really does escape the cap, and says which path served it.
//  4. The default response of every pre-existing feed is unchanged.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8')
const slice = (a, b) => { const i = source.indexOf(a), j = source.indexOf(b, i); assert.ok(i >= 0 && j > i, `${a} … ${b}`); return source.slice(i, j) }
// Lifting code to RUN it needs the closing brace that `slice` stops short of —
// without it every sandbox fails as a syntax error rather than a real result.
const block = (a, b = '\n}') => slice(a, b) + b

// The feed list and the snapshot's table map, read out of the real source.
const feedNames = [...slice('const SITE_TABLE_FEEDS = [', '\n]').matchAll(/\['([a-z-]+)', '([a-z_]+)'/g)].map(m => ({ feed: m[1], table: m[2] }))
const snapshotTables = [...slice('  const tables = {', '\n  }').matchAll(/^\s{4}([a-z_]+):/gm)].map(m => m[1])
const specPaths = [...slice('function analystSpec', '\n}').matchAll(/^\s+'(\/api\/analyst\/[^']+)':/gm)].map(m => m[1])

const NEW_FEEDS = ['checklists', 'checklist-history', 'targets', 'audit-overrides', 'lead-history', 'notifications', 'field-knocks', 'client-errors']

test('EVERY TABLE FEED IS WIRED END TO END — route, snapshot table, and spec entry', () => {
  // The failure this prevents: a feed whose table the snapshot never fetches
  // answers 200 with `rows: []`, which an assistant reads as "this is empty",
  // not as "this was never loaded".
  for (const { feed, table } of feedNames) {
    assert.ok(snapshotTables.includes(table), `/site/${feed} serves "${table}", which siteSnapshot never fetches — it would return [] forever`)
    assert.ok(specPaths.includes(`/api/analyst/site/${feed}`), `/site/${feed} has a route but no spec entry, so it is invisible as an MCP tool`)
  }
  // And the reverse: a spec entry with no route 404s for anyone who follows it.
  const routed = new Set(feedNames.map(f => `/api/analyst/site/${f.feed}`))
  const handWritten = new Set(['/api/analyst/site/roster', '/api/analyst/site/deals', '/api/analyst/site/deals/{id}', '/api/analyst/site/payroll', '/api/analyst/site/ledger', '/api/analyst/site/goals', '/api/analyst/site/teams', '/api/analyst/site/settings', '/api/analyst/site/data-issues'])
  for (const p of specPaths.filter(p => p.startsWith('/api/analyst/site/'))) {
    assert.ok(routed.has(p) || handWritten.has(p), `${p} is in the spec but has no route`)
  }
})

test('the eight new feeds are all present and all behind the full-access gate', () => {
  for (const name of NEW_FEEDS) {
    const f = feedNames.find(x => x.feed === name)
    assert.ok(f, `/site/${name} is missing from SITE_TABLE_FEEDS`)
  }
  // Every table feed is registered with J (jarvisOnly), so a dashboard-level
  // key gets 403 rather than payroll-adjacent data.
  const loop = slice('for (const [name, table, dateKey, opts = {}] of SITE_TABLE_FEEDS)', '\n}')
  assert.match(loop, /\}, J\)/, 'the table-feed loop must register every feed with the full-access gate')
  for (const p of ['/api/analyst/site/deals/{id}', '/api/analyst/site/data-issues']) assert.ok(specPaths.includes(p), `${p} missing from the spec`)
  assert.match(slice("analystRoute('/api/analyst/site/data-issues'", '\n}, J)'), /analystRoute/, 'data-issues exists')
  assert.match(source, /analystRoute\('\/api\/analyst\/site\/deals\/:id'[\s\S]*?\n\}, J\)/, 'the single-deal route is gated with J')
})

// ── siteTableQuery: the only place a request reaches the database ──────────
function buildQuery() {
  const src = block('async function siteTableQuery')
  const keyMap = block('const SITE_DATE_KEY = {')
  const calls = []
  const restGet = async path => { calls.push(path); return [] }
  const fn = new Function('restGet', `${keyMap}\n${src}\n; return siteTableQuery`)(restGet)
  return { fn, calls }
}

test('A CALLER CAN NAME VALUES, NEVER A TABLE, A COLUMN OR AN OPERATOR', () => {
  const src = slice('async function siteTableQuery', '\n}')
  // The column comes from the dateKey argument or the SITE_DATE_KEY map, and
  // the eq COLUMN names come from the feed definition — never from req.query.
  assert.doesNotMatch(src, /req\./, 'siteTableQuery must not read the request directly')
  // Every value interpolated into a filter is encoded.
  assert.match(src, /gte\.\$\{encodeURIComponent\(since\)\}/)
  assert.match(src, /lte\.\$\{encodeURIComponent\(until\)\}/)
  assert.match(src, /eq\.\$\{encodeURIComponent\(v\)\}/)
})

test('it asks for one row more than the limit, which is how `more` is known without a count', async () => {
  const src = block('async function siteTableQuery')
  const keyMap = block('const SITE_DATE_KEY = {')
  let seen = ''
  const rows = Array.from({ length: 4 }, (_, i) => ({ i }))
  const restGet = async path => { seen = path; return rows }
  const q = new Function('restGet', `${keyMap}\n${src}\n; return siteTableQuery`)(restGet)

  const out = await q('deal_history', { since: '2026-01-01', until: '2026-02-01', limit: 3, offset: 6 })
  assert.match(seen, /limit=4/, 'asks for limit + 1')
  assert.match(seen, /offset=6/)
  assert.match(seen, /changed_at=gte\.2026-01-01/, 'uses the table\'s own date column from the map')
  assert.match(seen, /changed_at=lte\.2026-02-01/)
  assert.equal(out.rows.length, 3, 'the extra row is not returned')
  assert.equal(out.more, true)
  assert.equal(out.next_offset, 9)
})

test('a short page reports no more pages, so paging terminates', async () => {
  const { fn } = buildQuery()
  const out = await fn('client_errors', { since: '2026-01-01', limit: 50 })
  assert.equal(out.more, false)
  assert.equal(out.next_offset, null, 'a null next_offset is what stops a caller looping forever')
})

test('a value with a slash or an operator in it is encoded, not interpreted', async () => {
  const { fn, calls } = buildQuery()
  await fn('deal_notes', { eq: { deal_id: 'abc/../../deals?select=*' }, limit: 1 })
  assert.ok(!calls[0].includes('abc/../'), `an unencoded path escape reached the query: ${calls[0]}`)
  assert.match(calls[0], /deal_id=eq\.abc%2F/, 'the value is percent-encoded')
})

// ── The parameter guards ──────────────────────────────────────────────────
test('a malformed since / until is the CALLER\'s error — 400, naming the parameter', () => {
  // A model handed a 500 retries the same call; a 400 that names the parameter
  // gets corrected. analystRoute honours e.status for any 4xx.
  assert.match(source, /const badRequest = msg => \{ const e = new Error\(msg\); e\.status = 400; return e \}/)
  assert.match(source, /res\.status\(e && e\.status >= 400 && e\.status < 500 \? e\.status : 500\)/, 'analystRoute must pass a 4xx through rather than flattening it to 500')
  const loop = slice('for (const [name, table, dateKey, opts = {}] of SITE_TABLE_FEEDS)', '\n}')
  assert.match(loop, /throw badRequest\('since \/ until must be YYYY-MM-DD'\)/)
  // A feed with no date column says so rather than silently ignoring `since`
  // and returning the whole snapshot as if it had been filtered.
  assert.match(loop, /has no date column, so since \/ until do not apply/)
})

test('isDay and isUuid reject the shapes that would reach the database as junk', () => {
  const fns = new Function(`${slice('const isUuid =', '// Reads ONE page')}\n; return { isUuid, isDay }`)()
  assert.equal(fns.isDay('2026-02-01'), true)
  assert.equal(fns.isDay('2026-2-1'), false)
  assert.equal(fns.isDay('last tuesday'), false)
  assert.equal(fns.isDay(''), false)
  assert.equal(fns.isUuid('3f2504e0-4f89-11d3-9a0c-0305e82c3301'), true)
  assert.equal(fns.isUuid('TT-1003'), false, 'a project id is not a uuid — the single-deal view branches on exactly this')
})

test('THE DEFAULT RESPONSE OF EVERY EXISTING FEED IS UNCHANGED — since/days do not stack', () => {
  // The contract Keaton relayed: "existing feeds return exactly what they did
  // before". The additions are opt-in: `days` keeps its old default and
  // `offset` defaults to 0, so an unchanged call slices [0, limit) as before.
  const loop = slice('for (const [name, table, dateKey, opts = {}] of SITE_TABLE_FEEDS)', '\n}')
  assert.match(loop, /clampInt\(req\.query\.offset, 0, 1e6\)/, 'offset defaults to 0')
  assert.match(loop, /clampInt\(req\.query\.days, 0, 2000\)/, 'days keeps its old default of 0 on the table feeds')
  // deal_history gained a date key so that since/until CAN work — but days
  // still defaults to 0, so the default response is the same 3,000-row slice.
  const feeds = slice('const SITE_TABLE_FEEDS = [', '\n]')
  assert.match(feeds, /\['history', 'deal_history', 'changed_at'/, 'history has a date column now')
  // `since` REPLACES the rolling window on the two feeds that have both.
  const deals = slice("analystRoute('/api/analyst/site/deals'", '\n}, J)')
  assert.match(deals, /const floor = since \|\| dayFloor\(days\)/, 'since replaces days rather than stacking a second floor')
})

test('date_field is a closed set, so a caller cannot filter on an arbitrary column', () => {
  const deals = slice("analystRoute('/api/analyst/site/deals'", '\n}, J)')
  assert.match(deals, /if \(!\(df in DEAL_DATE_FIELDS\)\) throw badRequest/)
  const map = slice('const DEAL_DATE_FIELDS =', '\n')
  for (const k of ['sold', 'install', 'pay']) assert.ok(map.includes(`${k}:`), `${k} missing`)
  assert.ok(!/office|setter|status/.test(map), 'only date columns belong in this map')
})

// ── The MCP tool list ─────────────────────────────────────────────────────
test('a path parameter is substituted into the PATH, not hung on the query string', async () => {
  const src = block('async function mcpRunTool')
  let seen = ''
  const fetchStub = async url => { seen = String(url); return { ok: true, text: async () => '{}' } }
  const run = new Function('fetch', 'mcpSelfBase', 'MCP_MAX_CHARS', 'AbortSignal', `${src}\n; return mcpRunTool`)(
    fetchStub, () => 'http://127.0.0.1:1', 380000, { timeout: () => undefined })

  await run({ _path: '/api/analyst/site/deals/{id}' }, { id: 'TT-1003', live: '1' }, 'k')
  assert.match(seen, /\/api\/analyst\/site\/deals\/TT-1003\?live=1$/, 'the id lands in the path and other args stay in the query')
  assert.ok(!seen.includes('{id}'), 'the literal placeholder must never be requested')

  // Missing path arg: say what is needed rather than request a broken URL.
  const bad = await run({ _path: '/api/analyst/site/deals/{id}' }, {}, 'k')
  assert.equal(bad.isError, true)
  assert.match(bad.text, /needs id/)
})

test('a tool built from a path-parameter route marks that parameter required', () => {
  const src = slice('function mcpTools', '\n}')
  assert.match(src, /required: \(g\.parameters \|\| \[\]\)\.filter\(p => p\.in === 'path'\)\.map\(p => p\.name\)/)
})

// ── The data-quality report ───────────────────────────────────────────────
test('data-issues is REPORT ONLY and counts each issue two ways', () => {
  const r = slice("analystRoute('/api/analyst/site/data-issues'", '\n}, J)')
  assert.match(r, /report_only: true/)
  // Nothing in it may write.
  assert.doesNotMatch(r, /method:\s*'(POST|PATCH|PUT|DELETE)'/i, 'the report must never write')
  assert.doesNotMatch(r, /siteTableQuery|restGet|fetch\(/, 'it reads the bundle only')
  // `all` vs `counting` — canceled and hidden deals are in the table but reach
  // no total, so a single number would overstate the work to be done.
  assert.match(r, /const tally = key => \(\{ all: .*counting: /s)
  for (const k of ['no_office', 'no_setter', 'no_rep_at_all', 'no_project_id']) assert.ok(r.includes(`'${k}'`) || r.includes(`${k}:`), `${k} missing from the report`)
  // The office gap is the one that costs money; the report has to say so.
  assert.match(r, /3\.75/, 'why_it_matters must name the actual override consequence')
})

test('the single-deal view reads its child rows directly, not from the capped bundle', () => {
  const r = source.match(/analystRoute\('\/api\/analyst\/site\/deals\/:id'[\s\S]*?\n\}, J\)/)[0]
  // The point of the endpoint: a deal from last spring must not look unedited
  // because the bundle holds only the newest 3,000 history rows site-wide.
  for (const t of ['deal_checklist', 'deal_notes', 'deal_history', 'audit_overrides']) assert.ok(r.includes(`'${t}'`), `${t} not read for the deal`)
  assert.match(r, /siteTableQuery/, 'child rows come from a direct per-deal read')
  assert.match(r, /isUuid\(key\)/, 'it accepts a deal id or a project_id')
  assert.match(r, /throw notFound/, 'an unknown id is a 404, not a 200 with an empty body')
})
