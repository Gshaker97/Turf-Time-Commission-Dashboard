// The MCP server Grok pairs with (Keaton, Dec 2026). The analyst REST API
// already existed; this is the protocol adapter in front of it, so what is
// pinned here is the PROTOCOL and the ACCESS MODEL — not the data, which the
// analyst routes own and other tests cover.
//
// The real routes are sliced out of server.js and run against a stub analyst
// route, so a rename or an auth refactor in server.js fails HERE rather than
// silently leaving Grok unable to pair (which presents to the user as "the
// connector is broken", with nothing in any log).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8')
const slice = (a, b) => { const i = source.indexOf(a), j = source.indexOf(b, i); assert.ok(i >= 0 && j > i, `${a} … ${b}`); return source.slice(i, j) }
const mcpSrc = slice('const MCP_SERVER_NAME', '// Health check — pinged hourly')
const authSrc = (() => {
  const set = source.match(/^const ANALYST_FULL = new Set\(\[[^\]]*\]\)$/m)[0]
  const fnl = source.match(/^const analystFull = .*$/m)[0]
  const auth = source.match(/^function analystAuthorized\(req[^)]*\) \{[\s\S]*?\n\}/m)[0]
  // analystAuthorized also consults managedKeyCaller; no managed keys here.
  return `const managedKeyCaller = () => null\n${set}\n${fnl}\n${auth}`
})()

// A tiny stand-in spec: tool generation must work off whatever analystSpec
// returns, so the test does not depend on the real feed list.
const STUB_SPEC = {
  info: { version: '9.9.9' },
  paths: {
    '/api/analyst/summary': { get: { operationId: 'getSummary', summary: 'Counts', description: 'Start here.', parameters: [] } },
    '/api/analyst/deals': { get: { operationId: 'getDeals', summary: 'Deals', description: 'Commission math.', parameters: [{ name: 'limit', in: 'query', description: 'Max rows.', schema: { type: 'integer' } }] } },
  },
}

async function harness() {
  const { default: express } = await import('express')
  const app = express()
  app.use(express.text({ type: '*/*', limit: '1mb' }))
  let lastHit = null
  // Stand-in analyst route: records what the dispatcher asked for.
  app.get('/api/analyst/summary', (req, res) => { lastHit = { path: '/api/analyst/summary', method: req.method, query: { ...req.query }, key: req.headers['x-api-key'] }; res.json({ ok: true, stub: 'summary' }) })
  app.get('/api/analyst/deals', (req, res) => { lastHit = { path: '/api/analyst/deals', method: req.method, query: { ...req.query }, key: req.headers['x-api-key'] }; res.json({ ok: true, stub: 'deals' }) })

  const server = await new Promise(r => { const l = app.listen(0, '127.0.0.1', () => r(l)) })
  const port = server.address().port
  const saved = process.env.PORT
  process.env.PORT = String(port)   // mcpSelfBase() loops back to this app

  // analystAuthorized / analystFull are DEFINED by authSrc, so they must not
  // also be parameters — a `const` sharing a parameter name is a redeclaration
  // error, and the harness would then throw before it could close its server.
  try {
    new Function('app', 'analystSpec', 'specBase', 'ANALYST_API_KEY', 'DASHBOARD_READ_KEY', 'GROK_API_KEY',
      authSrc + '\n' + mcpSrc)(
      app, () => STUB_SPEC, () => 'https://example.test', 'jarvis-key', 'dashboard-key', 'grok-key')
  } catch (e) {
    process.env.PORT = saved; server.closeAllConnections(); await new Promise(r => server.close(r))
    throw e
  }

  const base = `http://127.0.0.1:${port}`
  const rpc = async (body, { key, path = '/api/mcp' } = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) }, body: JSON.stringify(body) })
    const text = await r.text()
    return { status: r.status, json: text ? JSON.parse(text) : null }
  }
  return {
    base, rpc, hit: () => lastHit,
    close: async () => { process.env.PORT = saved; server.closeAllConnections(); await new Promise((res, rej) => server.close(e => e ? rej(e) : res())) },
  }
}

test('initialize completes WITHOUT a key and echoes the client protocol version', async () => {
  const h = await harness(); try {
    const r = await h.rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
    assert.equal(r.status, 200)
    // Answering the handshake unauthenticated is deliberate: a client that
    // cannot initialize reports "unreachable", sending the operator after the
    // wrong fault. No tool list and no data are disclosed here.
    assert.equal(r.json.result.protocolVersion, '2025-03-26', 'must echo, not impose, the version')
    assert.ok(r.json.result.capabilities.tools, 'advertises tools')
    assert.equal(r.json.result.serverInfo.version, '9.9.9', 'version comes from the spec, not a literal')
    assert.match(r.json.result.instructions, /source/i, 'tells the model to read the freshness block')
  } finally { await h.close() }
})

test('a junk protocol version falls back instead of being echoed', async () => {
  const h = await harness(); try {
    const r = await h.rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 'drop-table' } })
    assert.match(r.json.result.protocolVersion, /^\d{4}-\d{2}-\d{2}$/)
  } finally { await h.close() }
})

test('a notification gets 202 and an EMPTY body (JSON-RPC: no reply without an id)', async () => {
  const h = await harness(); try {
    const r = await fetch(h.base + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
    assert.equal(r.status, 202)
    assert.equal(await r.text(), '', 'a body here makes strict clients drop the connection mid-handshake')
  } finally { await h.close() }
})

test('ACCESS: tools/list needs a key, takes all three read keys, refuses anything else', async () => {
  const h = await harness(); try {
    assert.equal((await h.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401, 'no key → 401')
    for (const key of ['grok-key', 'jarvis-key', 'dashboard-key']) {
      const r = await h.rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { key })
      assert.equal(r.json.result.tools.length, 2, `${key} lists tools`)
    }
    assert.equal((await h.rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { key: 'nonsense' })).status, 401)
  } finally { await h.close() }
})

test('the key may ride in the URL PATH, and a bad path key is refused the same way', async () => {
  const h = await harness(); try {
    const good = await h.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { path: '/api/mcp/grok-key' })
    assert.equal(good.json.result.tools.length, 2, 'a Grok connector is a bare URL with nowhere for a header')
    const bad = await h.rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { path: '/api/mcp/nonsense' })
    assert.equal(bad.status, 401, 'the path is a fallback credential, not a bypass')
  } finally { await h.close() }
})

test('tools are GENERATED from the spec: names, descriptions and parameters all come across', async () => {
  const h = await harness(); try {
    const r = await h.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { key: 'grok-key' })
    const byName = Object.fromEntries(r.json.result.tools.map(t => [t.name, t]))
    assert.deepEqual(Object.keys(byName).sort(), ['getDeals', 'getSummary'], 'one tool per spec operation')
    // The model chooses a tool from this text alone, so summary AND the long
    // description AND the route must all be in it.
    assert.match(byName.getSummary.description, /Counts/)
    assert.match(byName.getSummary.description, /Start here/)
    assert.match(byName.getSummary.description, /GET \/api\/analyst\/summary/)
    assert.deepEqual(byName.getDeals.inputSchema.properties.limit, { type: 'integer', description: 'Max rows.' })
    assert.equal(byName.getSummary.inputSchema.type, 'object')
    for (const t of r.json.result.tools) assert.ok(!('_path' in t), 'the internal path must not go on the wire')
  } finally { await h.close() }
})

test('tools/call dispatches a GET to the analyst route, carrying the caller\'s OWN key', async () => {
  const h = await harness(); try {
    const r = await h.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'getDeals', arguments: { limit: 5 } } }, { key: 'grok-key' })
    assert.equal(r.json.result.content[0].type, 'text')
    assert.equal(JSON.parse(r.json.result.content[0].text).stub, 'deals')
    const hit = h.hit()
    assert.equal(hit.method, 'GET', 'MCP must never dispatch a write')
    assert.equal(hit.path, '/api/analyst/deals')
    assert.deepEqual(hit.query, { limit: '5' }, 'arguments become query params')
    // The caller's own key is forwarded, so MCP can never exceed that key's
    // REST access — the jarvisOnly gate still applies downstream.
    assert.equal(hit.key, 'grok-key')
  } finally { await h.close() }
})

test('empty and absent arguments are dropped, not sent as empty query params', async () => {
  const h = await harness(); try {
    await h.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'getDeals', arguments: { limit: '', q: null, days: undefined } } }, { key: 'grok-key' })
    assert.deepEqual(h.hit().query, {}, 'a blank arg must not become ?limit= and change the route\'s defaults')
  } finally { await h.close() }
})

test('errors are protocol-correct: unknown tool, unknown method, bad JSON, no stream on GET', async () => {
  const h = await harness(); try {
    assert.equal((await h.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope' } }, { key: 'grok-key' })).json.error.code, -32602)
    assert.equal((await h.rpc({ jsonrpc: '2.0', id: 2, method: 'resources/list' }, { key: 'grok-key' })).json.error.code, -32601)
    const parse = await fetch(h.base + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' })
    assert.equal(parse.status, 400)
    assert.equal((await parse.json()).error.code, -32700)
    // No server-initiated SSE: say so with 405 + Allow rather than letting a
    // client hang waiting for a stream that never opens.
    const get = await fetch(h.base + '/api/mcp')
    assert.equal(get.status, 405)
    assert.match(get.headers.get('allow') || '', /POST/)
  } finally { await h.close() }
})

test('an oversized response is TRUNCATED WITH A WARNING, never silently clipped', async () => {
  // A model handed a quietly cut-off object reads the missing rows as absence
  // — it would report "no deals" rather than "I could not see them all".
  const run = source.match(/^async function mcpRunTool[\s\S]*?\n\}/m)[0]
  assert.match(run, /\[TRUNCATED\]/, 'truncation must announce itself in the text')
  assert.match(run, /NOT valid JSON/, 'and say the payload is no longer parseable')
  assert.match(run, /limit=|days=|q=/, 'and tell the model how to narrow the call')
})
