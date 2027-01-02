/**
 * Thin data-access layer — the SINGLE gateway to data.
 * Every page goes through here. In demo mode it returns in-memory data;
 * in live mode it queries Supabase. No page should import `supabase` directly.
 */
import { supabase as rawSupabase, DEMO_MODE } from './supabase'
import { singleFlight } from '../utils/singleFlight.js'
import { nextCalloutState } from '../utils/callout.js'

// ── READ-ONLY MODE (viewing as another user) ─────────────────
// While an admin is impersonating a rep the browser holds that rep's real
// session, so the DATABASE would happily accept writes made in their name.
// Every write in this app goes through this file — that is the documented
// gateway rule — so ONE guard here covers all of them: no edits, no deletes,
// no status changes, no notes, no server actions.
//
// This is an APP-level stop, not a database one. It makes accidental writes
// impossible; it is not a defence against someone deliberately going around
// the app with the same token. Enforcing it in the database would mean a
// claim on the token plus a rule change on every table — see CLAUDE.md.
let READ_ONLY = false
export function setReadOnly(on) { READ_ONLY = !!on }
export const isReadOnly = () => READ_ONLY

const READ_ONLY_MESSAGE = "You're viewing as someone else — switch back to make changes."
const blocked = () => ({ data: null, error: { message: READ_ONLY_MESSAGE, readOnly: true } })

// Wrap the client so a write attempt fails politely instead of reaching the
// database. Reads pass straight through.
const WRITE_METHODS = ['insert', 'update', 'upsert', 'delete']

// A stand-in for PostgREST's query builder that swallows any chain and
// resolves to the refusal. Callers chain freely (.update().eq().select()),
// so every method has to return something chainable AND awaitable — a thin
// object with just .select() breaks the moment someone adds an .eq().
function blockedBuilder() {
  const proxy = new Proxy({}, {
    get(_t, m) {
      if (m === 'then')    return (resolve) => resolve(blocked())
      if (m === 'catch')   return () => proxy
      if (m === 'finally') return (f) => { try { f?.() } catch { /* ignore */ } return proxy }
      return () => proxy
    },
  })
  return proxy
}

// In DEMO_MODE there is no client to wrap (and no writes reach it anyway),
// so pass it straight through — `new Proxy(null, …)` throws at module load
// and took the whole app down with it.
const supabase = !rawSupabase || typeof rawSupabase !== 'object' ? rawSupabase : new Proxy(rawSupabase, {
  get(target, prop) {
    if (!READ_ONLY) return Reflect.get(target, prop)
    if (prop === 'from') {
      return (table) => new Proxy(target.from(table), {
        get(b, m) {
          if (WRITE_METHODS.includes(m)) return () => blockedBuilder()
          return Reflect.get(b, m)
        },
      })
    }
    if (prop === 'rpc') return async () => blocked()
    return Reflect.get(target, prop)
  },
})
import {
  DEMO_USERS,
  DEMO_DEALS_JOINED,
  DEMO_PAYMENTS,
  DEMO_GOALS,
  DEMO_WEEKLY_STATS,
  DEMO_SETTINGS,
  DEMO_COMPETITIONS,
  DEMO_AUDIT_OVERRIDES,
  DEMO_LEADS,
  DEMO_FIELD_ACTIVITY,
} from './demoData'

// Local mutable copies for demo CRUD
let _deals       = DEMO_DEALS_JOINED.map(d => ({ ...d }))
let _users       = DEMO_USERS.map(u => ({ ...u }))
let _payments    = DEMO_PAYMENTS.map(p => ({ ...p }))
let _goals       = { ...DEMO_GOALS } // keyed "YYYY|M|office" -> baseline_target
let _weeklyStats = DEMO_WEEKLY_STATS.map(s => ({ ...s }))
let _settings    = JSON.parse(JSON.stringify(DEMO_SETTINGS))
let _competitions = (DEMO_COMPETITIONS || []).map(c => ({ ...c }))
let _auditOverrides = (DEMO_AUDIT_OVERRIDES || []).map(o => ({ ...o }))
// Team moves (029 + 058). Declared up here with the other demo stores, not
// beside their helpers further down: updateUser() logs into _teamChanges and
// sits above them, and the prebuild treats no-use-before-define as an error.
let _teamChanges  = []
let _pendingMoves = []

const goalKey = (y, m, office = '') => `${y}|${m}|${office}`   // office '' = company (migration 053)

const DEAL_SELECT = `
  *,
  setter:setter_id(id,name),
  closer:closer_id(id,name),
  manager:manager_id(id,name),
  director:director_id(id,name),
  vp:vp_id(id,name)
`

// ── Deals ─────────────────────────────────────────────────────

// A write that PostgREST rejects for an UNKNOWN COLUMN must never be reported
// as saved.
//
// This used to drop the offending column and retry until the write succeeded,
// as pre-migration safety so new fields could ship ahead of their migration.
// That traded a loud error for SILENT DATA LOSS: the stripped field never
// reached the database, the call returned `{ error: null }`, the optimistic UI
// kept showing the new value, and the edit was simply gone on the next reload.
// It also fires for columns that genuinely EXIST — PostgREST caches the schema,
// so until its cache is reloaded after a migration every write to a new column
// looks "unknown". That is the "my saved details don't stick" bug: some fields
// on a save land, others vanish without a word.
//
// Now the column is named in a real error, so the caller reverts and says so.
// Losing an edit quietly is far worse than refusing it out loud.
// ── ONE REFRESH AT A TIME ────────────────────────────────────────────────
// The Deals page fires FOUR reads in parallel (deals / payments / users /
// team changes). When the token has lapsed on an idle tab, all four bounce
// with a JWT error at the same moment — and each used to call
// `refreshSession()` itself, so four refreshes raced for one session.
//
// Supabase serialises refreshes behind a Web Locks lock, so the extra callers
// queue; if one waits too long its client STEALS the lock to recover, and the
// browser rejects the losers with "Lock broken by another request with the
// 'steal' option." Nothing was ever lost — the winning refresh completes and
// the read retries — but it surfaced as a frontend error in `client_errors`
// and the Watchdog warned on it hourly. We were manufacturing the contention.
//
// `singleFlight` is the one rule and is tested on its own — N callers cause
// ONE refresh and all await it, and it never rejects. DEMO_MODE has no client
// at all, so the call resolves to null and the caller carries on.
const refreshOnce = singleFlight(() =>
  (supabase?.auth?.refreshSession ? supabase.auth.refreshSession() : null))

async function writeWithSchemaFallback(run, payload) {
  let res = await run(payload)
  // Expired-session recovery: an access token that lapsed while the tab sat
  // idle makes every write bounce with a JWT error. Refresh the session once
  // and retry before giving up, so "I came back to the tab and nothing saves"
  // heals itself instead of requiring a reload.
  if (res?.error && /jwt|token|expired/i.test(res.error.message || '')) {
    await refreshOnce()
    res = await run(payload)
  }
  const col = res?.error && /Could not find the '([^']+)' column/.exec(res.error.message || '')?.[1]
  if (col && col in payload) {
    return { ...res, error: {
      ...res.error,
      message: `The database doesn't recognize the "${col}" column, so this change was NOT saved. `
        + `If its migration has been run, the API's schema cache is stale — run `
        + `NOTIFY pgrst, 'reload schema'; in Studio's SQL editor.`,
    } }
  }
  return res
}

// Reads that bounce off an expired session refresh the token once and retry.
// If the session is truly gone, broadcast it so the Layout shows a "session
// expired — sign in again" banner instead of quietly-empty pages.
async function readWithAuthRetry(run) {
  let res = await run()
  if (res?.error && /jwt|token|expired/i.test(res.error.message || '')) {
    await refreshOnce()
    res = await run()
    if (res?.error && /jwt|token|expired/i.test(res.error.message || '')) {
      try { window.dispatchEvent(new Event('tt-session-expired')) } catch { /* SSR/test */ }
    }
  }
  return res
}

export async function fetchDeals() {
  if (DEMO_MODE) return { data: _deals, error: null }
  return readWithAuthRetry(() => supabase.from('deals').select(DEAL_SELECT).order('sale_date', { ascending: false }))
}

export async function insertDeal(data, profileId) {
  if (DEMO_MODE) {
    const id = 'deal-' + Math.random().toString(36).slice(2, 9)
    const newDeal = {
      ...data,
      id,
      created_by: profileId,
      created_at: new Date().toISOString(),
      setter:   _users.find(u => u.id === data.setter_id)  ?? null,
      closer:   _users.find(u => u.id === data.closer_id)  ?? null,
      manager:  _users.find(u => u.id === data.manager_id) ?? null,
      director: _users.find(u => u.id === data.director_id)?? null,
      vp:       _users.find(u => u.id === data.vp_id)      ?? null,
    }
    _deals = [newDeal, ..._deals]
    return { error: null }
  }
  return writeWithSchemaFallback(
    p => supabase.from('deals').insert([p]),
    { ...data, created_by: profileId }
  )
}

// Edit history for one deal (written by the 019 DB trigger, newest first).
// Returns [] in demo mode or before the migration has run, so callers can
// render unconditionally.
export async function fetchDealHistory(dealId) {
  if (DEMO_MODE) return { data: [], error: null }
  const { data, error } = await supabase
    .from('deal_history')
    .select('*')
    .eq('deal_id', dealId)
    .order('changed_at', { ascending: false })
    .limit(50)
  return { data: error ? [] : (data ?? []), error }
}

export async function updateDeal(id, data) {
  if (DEMO_MODE) {
    _deals = _deals.map(d =>
      d.id === id
        ? {
            ...d, ...data,
            setter:   _users.find(u => u.id === (data.setter_id   ?? d.setter_id))   ?? d.setter,
            closer:   _users.find(u => u.id === (data.closer_id   ?? d.closer_id))   ?? d.closer,
            manager:  _users.find(u => u.id === (data.manager_id  ?? d.manager_id))  ?? d.manager,
            director: _users.find(u => u.id === (data.director_id ?? d.director_id)) ?? d.director,
            vp:       _users.find(u => u.id === (data.vp_id       ?? d.vp_id))       ?? d.vp,
          }
        : d
    )
    return { error: null }
  }
  // `.select('id')` makes PostgREST return the rows it actually updated. An
  // update that matches ZERO rows (expired session, RLS mismatch) is a
  // "success" with an empty array — without this check it looked saved in the
  // UI and silently reverted on the next reload. Turn it into a real error so
  // callers alert + resync instead of lying.
  return requireRow(await writeWithSchemaFallback(
    p => supabase.from('deals').update(p).eq('id', id).select('id'),
    { ...data }
  ))
}

// ADMIN OVERRIDE of a locked pay run (migration 057). The ONLY path that gets
// past guard_locked_payroll(); the DB re-checks that the caller is an admin,
// insists on a reason and logs the override, so this wrapper adds no trust of
// its own. Returns the same `{ data, error }` shape as updateDeal.
export async function overrideLockedDeal(id, patch, reason) {
  if (DEMO_MODE) return updateDeal(id, patch)
  const { data, error } = await supabase.rpc('override_locked_deal', {
    p_deal_id: id, p_patch: patch, p_reason: reason,
  })
  return { data, error }
}

// Overrides already made, newest first — the Payroll run's audit line.
export async function fetchLockOverrides(payDate) {
  if (DEMO_MODE) return { data: [], error: null }
  let q = supabase.from('payroll_lock_overrides')
    .select('id, deal_id, pay_date, profile_id, reason, patch, created_at')
    .order('created_at', { ascending: false }).limit(100)
  if (payDate) q = q.eq('pay_date', payDate)
  const { data, error } = await q
  return { data: error ? [] : (data ?? []), error }
}

// Shared zero-row check for every UPDATE path (deals, profiles, competitions,
// notes): a write that touched no rows must read as a failure, never a success.
function requireRow(res) {
  if (!res?.error && Array.isArray(res?.data) && res.data.length === 0) {
    return { ...res, error: { message: 'The change did not reach the database (no row was updated). Your session may have expired — reload the page and sign in again.' } }
  }
  return res
}

export async function deleteDeal(id) {
  if (DEMO_MODE) {
    _deals = _deals.filter(d => d.id !== id)
    return { error: null, data: [{ id }] }
  }
  // .select() returns the rows actually deleted — so the caller can tell when
  // RLS silently blocked the delete (0 rows, no error).
  return supabase.from('deals').delete().eq('id', id).select('id')
}

// ── Competitions ──────────────────────────────────────────────
export async function fetchCompetitions() {
  if (DEMO_MODE) return { data: _competitions, error: null }
  const res = await supabase.from('competitions').select('*').order('created_at', { ascending: false })
  // Table may not exist yet (before 009 is run) — degrade gracefully.
  if (res.error) return { data: [], error: res.error }
  return res
}

export async function insertCompetition(data, profileId) {
  if (DEMO_MODE) {
    const c = { ...data, id: 'comp-' + Math.random().toString(36).slice(2, 9), created_by: profileId, created_at: new Date().toISOString() }
    _competitions = [c, ..._competitions]
    return { data: [c], error: null }
  }
  return writeWithSchemaFallback(
    p => supabase.from('competitions').insert([p]).select(),
    { ...data, created_by: profileId }
  )
}

export async function updateCompetition(id, data) {
  if (DEMO_MODE) {
    _competitions = _competitions.map(c => c.id === id ? { ...c, ...data } : c)
    return { error: null }
  }
  return requireRow(await writeWithSchemaFallback(
    p => supabase.from('competitions').update(p).eq('id', id).select('id'),
    { ...data }
  ))
}

// ── Call-outs (Decision 7a, migration 069) ───────────────────────────────
// Both of these go through SECURITY DEFINER functions that re-check the caller
// themselves — only someone actually invited may answer, and only an admin may
// approve. The app never writes `callout_state` directly; RLS refuses it.
// `profileId` is only read in DEMO MODE — the real path resolves the caller
// from their own JWT inside the SECURITY DEFINER function, which is the whole
// point: a client cannot answer on someone else's behalf. Same shape as
// `insertCompetition(data, profileId)`.
export async function respondToCallout(id, accept, profileId) {
  if (DEMO_MODE) {
    const c = _competitions.find(x => x.id === id)
    if (!c) return { data: null, error: { message: 'No such competition' } }
    // DEMO HAS NO DATABASE, so the state machine is the JS mirror of the SQL.
    // The real path below is the authoritative one.
    const needsApproval = _settings?.callout_requires_approval !== false
    const r = nextCalloutState(c, profileId, accept, needsApproval)
    if (r.error) return { data: null, error: { message: r.error } }
    _competitions = _competitions.map(x => x.id === id
      ? { ...x, callout_accepts: r.answers, callout_state: r.state } : x)
    return { data: r.state, error: null }
  }
  return supabase.rpc('respond_to_callout', { p_comp: id, p_accept: !!accept })
}

export async function approveCallout(id, approve) {
  if (DEMO_MODE) {
    const c = _competitions.find(x => x.id === id)
    if (!c) return { data: null, error: { message: 'No such competition' } }
    if (!['pending_accept', 'pending_approval'].includes(c.callout_state)) {
      return { data: null, error: { message: 'This call-out has already been settled' } }
    }
    const state = approve ? 'active' : 'declined'
    _competitions = _competitions.map(x => x.id === id ? { ...x, callout_state: state } : x)
    return { data: state, error: null }
  }
  return supabase.rpc('approve_callout', { p_comp: id, p_approve: !!approve })
}

export async function deleteCompetition(id) {
  if (DEMO_MODE) {
    _competitions = _competitions.filter(c => c.id !== id)
    return { error: null, data: [{ id }] }
  }
  return supabase.from('competitions').delete().eq('id', id).select('id')
}

// ── Requires-Audit overrides (append-only correction log) ─────
// History of manual commission corrections from the Requires-Audit panel.
// Newest first. Joins the corrector's name for display.
export async function fetchAuditOverrides() {
  if (DEMO_MODE) {
    const rows = _auditOverrides
      .map(o => ({
        ...o,
        corrected_by_profile: _users.find(u => u.id === o.corrected_by) ?? null,
      }))
      .sort((a, b) => (b.corrected_at || '').localeCompare(a.corrected_at || ''))
    return { data: rows, error: null }
  }
  const { data, error } = await supabase
    .from('audit_overrides')
    .select('*, corrected_by_profile:corrected_by(id,name)')
    .order('corrected_at', { ascending: false })
    .limit(500)
  if (error) return { data: [], error }
  return { data: data ?? [], error: null }
}

// Append correction rows (one per corrected field). Append-only: never updates
// or deletes. The caller writes the corrected amounts back onto the deal via
// updateDeal separately.
export async function insertAuditOverrides(rows) {
  if (!rows || !rows.length) return { data: [], error: null }
  if (DEMO_MODE) {
    const stamped = rows.map(r => ({
      ...r,
      id: 'ao-' + Math.random().toString(36).slice(2, 9),
      corrected_at: new Date().toISOString(),
    }))
    _auditOverrides = [..._auditOverrides, ...stamped]
    return { data: stamped, error: null }
  }
  return supabase.from('audit_overrides').insert(rows).select()
}

// ── Users / Profiles ──────────────────────────────────────────
export async function fetchUsers() {
  if (DEMO_MODE) return { data: _users, error: null }
  return readWithAuthRetry(() => supabase.from('profiles').select('*').order('name'))
}

export async function insertUser(data) {
  if (DEMO_MODE) {
    const id = 'u-new-' + Math.random().toString(36).slice(2, 7)
    const { password, ...rest } = data
    const newUser = { ...rest, id, active: true }
    _users = [..._users, newUser]
    return { data: newUser, error: null }
  }
  // Live: profile row only. The matching auth user must be created in Studio.
  // `.select()` so the caller gets the NEW ROW BACK — the id is what the
  // "add them to a running competition?" prompt needs, and without it the
  // only way to find the person you just created is to guess by email.
  const { password, ...rest } = data
  return writeWithSchemaFallback(p => supabase.from('profiles').insert([p]).select(), rest)
}

// ── Deal notes (threads) + notifications ─────────────────────
let _dealNotes = []      // demo-mode thread store
let _notifications = []  // demo-mode bell store

export async function fetchDealNotes(dealId) {
  if (DEMO_MODE) return { data: _dealNotes.filter(n => n.deal_id === dealId), error: null }
  const { data, error } = await supabase
    .from('deal_notes')
    .select('*, author:author_id(id,name)')
    .eq('deal_id', dealId)
    .order('created_at', { ascending: true })
  return { data: error ? [] : (data ?? []), error }
}

// Count of thread notes per deal (one query) — drives the 💬 badge on rows.
export async function fetchDealNoteCounts() {
  if (DEMO_MODE) {
    const m = {}
    _dealNotes.forEach(n => { m[n.deal_id] = (m[n.deal_id] || 0) + 1 })
    return { data: m, error: null }
  }
  const { data, error } = await supabase.from('deal_notes').select('deal_id')
  if (error) return { data: {}, error }
  const m = {}
  for (const r of data ?? []) m[r.deal_id] = (m[r.deal_id] || 0) + 1
  return { data: m, error: null }
}

// Edit your own note (RLS enforces author-only). The DB trigger snapshots the
// previous text into `edits` and stamps `edited_at` — the trail can't be faked.
export async function updateDealNote(id, body) {
  if (DEMO_MODE) {
    _dealNotes = _dealNotes.map(n => {
      if (n.id !== id) return n
      const edits = [...(n.edits || []), { at: new Date().toISOString(), body: n.body }]
      return { ...n, body, edited_at: new Date().toISOString(), edits }
    })
    return { error: null }
  }
  return requireRow(await supabase.from('deal_notes').update({ body }).eq('id', id).select('id'))
}

// Delete a note (RLS enforces admin-only).
export async function deleteDealNote(id) {
  if (DEMO_MODE) { _dealNotes = _dealNotes.filter(n => n.id !== id); return { error: null, data: [{ id }] } }
  return supabase.from('deal_notes').delete().eq('id', id).select('id')
}

// Post a note and fan out bell notifications to everyone on the deal except
// the author. Notification failure never fails the note itself.
export async function addDealNote({ dealId, dealName, body, author, recipientIds }) {
  const uniq = [...new Set((recipientIds || []).filter(id => id && id !== author.id))]
  if (DEMO_MODE) {
    _dealNotes.push({ id: 'n-' + Math.random().toString(36).slice(2, 9), deal_id: dealId, author_id: author.id, author: { id: author.id, name: author.name }, body, created_at: new Date().toISOString() })
    uniq.forEach(uid => _notifications.push({ id: 'nf-' + Math.random().toString(36).slice(2, 9), user_id: uid, deal_id: dealId, body: `${author.name} commented on ${dealName}`, read: false, created_at: new Date().toISOString() }))
    return { error: null }
  }
  const { error } = await supabase.from('deal_notes').insert([{ deal_id: dealId, author_id: author.id, body }])
  if (error) return { error }
  if (uniq.length) {
    try {
      await supabase.from('notifications').insert(
        uniq.map(uid => ({ user_id: uid, deal_id: dealId, body: `${author.name} commented on ${dealName}` }))
      )
    } catch { /* bell is best-effort */ }
  }
  return { error: null }
}

export async function fetchNotifications(profileId) {
  if (DEMO_MODE) return { data: _notifications.filter(n => n.user_id === profileId).slice().reverse().slice(0, 20), error: null }
  const { data, error } = await supabase
    .from('notifications').select('*')
    .eq('user_id', profileId)
    .order('created_at', { ascending: false })
    .limit(20)
  return { data: error ? [] : (data ?? []), error }
}

export async function markNotificationsRead(profileId) {
  if (DEMO_MODE) { _notifications = _notifications.map(n => n.user_id === profileId ? { ...n, read: true } : n); return { error: null } }
  return supabase.from('notifications').update({ read: true }).eq('user_id', profileId).eq('read', false)
}

// ── Client error reporting (Watchdog feed) ───────────────────
// Best-effort: must NEVER throw or recurse (an error logger that errors is a
// crash loop). Dedupes per session so a render-loop crash logs once, not 1000x.
const _seenErrors = new Set()
export async function logClientError({ message, stack }) {
  try {
    if (DEMO_MODE) return
    const key = String(message).slice(0, 120)
    if (_seenErrors.has(key) || _seenErrors.size > 20) return
    _seenErrors.add(key)
    const { data: { session } } = await supabase.auth.getSession()
    let profileId = null
    if (session?.user?.id) {
      const { data } = await supabase.from('profiles').select('id').eq('auth_id', session.user.id).single()
      profileId = data?.id ?? null
    }
    await supabase.from('client_errors').insert([{
      path: window.location?.pathname ?? null,
      message: String(message).slice(0, 500),
      stack: String(stack || '').slice(0, 4000),
      user_agent: navigator.userAgent?.slice(0, 200) ?? null,
      profile_id: profileId,
    }])
  } catch { /* swallow — never let the logger crash the app */ }
}

// ── Privileged user-admin actions (create login / reset password / enable
// /disable login). These need the service-role key, so they go through the
// The site's OWN user-admin endpoint (/api/user-admin, hosted by server.js on
// the same Railway service — no Apps Script in the critical path), authorized
// by the caller's own Supabase session token; the server verifies they're an
// admin and holds the service key. Returns { ok, ... } or { ok:false, error }.
export function userAdminConfigured() { return !DEMO_MODE }
// API keys for outside services (Grok etc.), managed on Admin → Settings.
// It goes through the SERVER, not Supabase, because `api_keys` is unreadable
// to every client role on purpose (migration 065) — the browser could not
// select it if it tried, and must not be given a way to.
export async function apiKeyAdmin(action, payload = {}) {
  if (DEMO_MODE) return { ok: false, error: 'Disabled in demo mode.' }
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return { ok: false, error: 'Not signed in.' }
  try {
    const resp = await fetch('/api/admin/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token: session.access_token, ...payload }),
    })
    return await resp.json()
  } catch (e) {
    return { ok: false, error: e.message || 'Request failed.' }
  }
}

export async function userAdmin(action, payload = {}) {
  if (DEMO_MODE) return { ok: false, error: 'Disabled in demo mode.' }
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return { ok: false, error: 'Not signed in.' }
  try {
    const resp = await fetch('/api/user-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token: session.access_token, origin: window.location.origin, ...payload }),
    })
    return await resp.json()
  } catch (e) {
    return { ok: false, error: e.message || 'Request failed.' }
  }
}

export async function updateUser(id, data) {
  if (DEMO_MODE) {
    // Mirror the 029 trigger: a reports-to change is logged, dated today in
    // Arizona, so demo mode shows the same "since" dates and change log the
    // live site does.
    const prev = _users.find(u => u.id === id)
    if (prev && 'manager_id' in data && (data.manager_id ?? null) !== (prev.manager_id ?? null)) {
      _demoLog(id, prev.manager_id, data.manager_id, _azToday(), null, null)
    }
    _users = _users.map(u => u.id === id ? { ...u, ...data } : u)
    return { error: null }
  }
  const { password, ...rest } = data
  return requireRow(await writeWithSchemaFallback(p => supabase.from('profiles').update(p).eq('id', id).select('id'), rest))
}

export async function deleteUser(id) {
  if (DEMO_MODE) {
    _users = _users.filter(u => u.id !== id)
    return { error: null }
  }
  return supabase.from('profiles').delete().eq('id', id)
}

// ── Payments ──────────────────────────────────────────────────
export async function fetchPayments() {
  if (DEMO_MODE) return { data: _payments, error: null }
  return supabase.from('payments').select(
    '*, deal:deal_id(deal_name), user:user_id(name)'
  ).order('pay_date', { ascending: false })
}

export async function deletePayment(id) {
  if (DEMO_MODE) {
    _payments = _payments.filter(p => p.id !== id)
    return { error: null }
  }
  return supabase.from('payments').delete().eq('id', id)
}

// ── Monthly goals ─────────────────────────────────────────────
// `office` is '' for the COMPANY goal and an office name for that office's
// (migration 053). Never null — see the migration for why.
const OFFICE_ALL = ''
const officeKey = (office) => String(office || '').trim()

export async function fetchGoal(year, month, office = OFFICE_ALL) {
  if (DEMO_MODE) {
    const t = _goals[goalKey(year, month, officeKey(office))]
    return { data: t != null ? t : null, error: null }
  }
  const { data, error } = await supabase
    .from('monthly_goals').select('baseline_target')
    .eq('year', year).eq('month', month).eq('office', officeKey(office)).maybeSingle()
  return { data: data?.baseline_target != null ? parseFloat(data.baseline_target) : null, error }
}

// Every goal for a month in ONE round trip — the Dashboard needs the company
// figure and each office's at once, and asking per office would be N requests
// that all have to land before the table can render a Goal column.
// Returns { '': 1050000, Phoenix: 800000, … }.
export async function fetchGoalsForMonth(year, month) {
  if (DEMO_MODE) {
    const out = {}
    for (const [k, v] of Object.entries(_goals)) {
      const [y, m, off = ''] = k.split('|')
      if (Number(y) === year && Number(m) === month) out[off] = v
    }
    return { data: out, error: null }
  }
  const { data, error } = await supabase
    .from('monthly_goals').select('office,baseline_target')
    .eq('year', year).eq('month', month)
  const out = {}
  for (const r of data || []) {
    if (r.baseline_target != null) out[officeKey(r.office)] = parseFloat(r.baseline_target)
  }
  return { data: out, error }
}

export async function saveGoal(year, month, target, office = OFFICE_ALL) {
  if (DEMO_MODE) {
    _goals = { ..._goals, [goalKey(year, month, officeKey(office))]: target }
    return { error: null }
  }
  return supabase.from('monthly_goals')
    .upsert({ year, month, office: officeKey(office), baseline_target: target },
            { onConflict: 'year,month,office' })
}

export async function deleteGoal(year, month, office = OFFICE_ALL) {
  if (DEMO_MODE) {
    const next = { ..._goals }
    delete next[goalKey(year, month, officeKey(office))]
    _goals = next
    return { error: null }
  }
  return supabase.from('monthly_goals').delete()
    .eq('year', year).eq('month', month).eq('office', officeKey(office))
}

// ── Per-rep + per-team goals (shared, see migration 024) ──────
// scope 'rep' → subject is a rep (personal goal); 'team' → subject is a manager
// (their team goal). Returns all goals for a month so the Team page can map them.
let _repGoals = []   // demo store: { subject_id, scope, year, month, target }

export async function fetchRepGoals(year, month) {
  if (DEMO_MODE) {
    return { data: _repGoals.filter(g => g.year === year && g.month === month), error: null }
  }
  const { data, error } = await supabase
    .from('rep_goals').select('subject_id,scope,target')
    .eq('year', year).eq('month', month)
  return {
    data: (data ?? []).map(g => ({ ...g, target: g.target != null ? parseFloat(g.target) : null })),
    error,
  }
}

export async function saveRepGoal(subjectId, scope, year, month, target) {
  if (DEMO_MODE) {
    _repGoals = _repGoals.filter(g => !(g.subject_id === subjectId && g.scope === scope && g.year === year && g.month === month))
    _repGoals.push({ subject_id: subjectId, scope, year, month, target })
    return { error: null }
  }
  return supabase.from('rep_goals')
    .upsert({ subject_id: subjectId, scope, year, month, target }, { onConflict: 'subject_id,scope,year,month' })
}

export async function deleteRepGoal(subjectId, scope, year, month) {
  if (DEMO_MODE) {
    _repGoals = _repGoals.filter(g => !(g.subject_id === subjectId && g.scope === scope && g.year === year && g.month === month))
    return { error: null }
  }
  return supabase.from('rep_goals').delete()
    .eq('subject_id', subjectId).eq('scope', scope).eq('year', year).eq('month', month)
}

// ── Leads / appointments (fed by the CRM, migration 041) ──────
let _leads = DEMO_LEADS.map(l => ({ ...l }))   // demo store

export async function fetchLeads() {
  if (DEMO_MODE) return { data: _leads.map(l => ({ ...l })), error: null }
  return supabase.from('leads')
    .select('*, setter:setter_id(id,name), closer:closer_id(id,name)')
    .order('appointment_at', { ascending: false })
    .limit(3000)
}

// Edit history for one appointment (migration 043) — who changed what, from
// any path (CRM feed, importer, admin).
export async function fetchLeadHistory(leadId) {
  if (DEMO_MODE) return { data: [], error: null }
  return supabase.from('lead_history')
    .select('id,changed_at,changes,changed_by,editor:changed_by(name)')
    .eq('lead_id', leadId).order('changed_at', { ascending: false }).limit(50)
}

// Bulk upsert of appointments (CSV import / backfill). Keyed the same way as
// the webhook feed, so importing a row the feed already delivered updates it
// rather than duplicating.
export async function upsertLeads(rows) {
  if (DEMO_MODE) {
    for (const r of rows) {
      _leads = [..._leads.filter(l => !(l.source === r.source && l.external_id === r.external_id)),
        { ...r, id: 'lead-' + (r.external_id || Math.random().toString(36).slice(2)) }]
    }
    return { error: null }
  }
  return supabase.from('leads').upsert(rows, { onConflict: 'source,external_id' })
}

// ── Field activity (door knocking, fed by the CRM — migration 048) ──
let _fieldActivity = DEMO_FIELD_ACTIVITY.map(r => ({ ...r }))   // demo store

// Day rows (one per rep per Arizona day). Newest first; the Performance page
// filters to its range client-side like every other aggregate here.
export async function fetchFieldActivity() {
  if (DEMO_MODE) return { data: _fieldActivity.map(r => ({ ...r })), error: null }
  return supabase.from('field_activity')
    .select('id,source,profile_id,rep_name,rep_email,activity_date,doors_knocked,first_knock_at,last_knock_at,field_minutes,office,updated_at')
    .order('activity_date', { ascending: false })
    .limit(5000)
}

// Admin CSV import / backfill of daily summaries — keyed like the feed
// (source, rep_key, activity_date) so a day the feed already built is
// replaced by the report's figures rather than duplicated.
export async function upsertFieldActivity(rows) {
  if (DEMO_MODE) {
    for (const r of rows) {
      const key = (x) => `${x.source}|${x.profile_id || String(x.rep_name || '').toLowerCase()}|${x.activity_date}`
      _fieldActivity = [..._fieldActivity.filter(x => key(x) !== key(r)), { ...r, id: 'fa-' + Math.random().toString(36).slice(2) }]
    }
    return { error: null }
  }
  return supabase.from('field_activity').upsert(rows, { onConflict: 'source,rep_key,activity_date' })
}

// Admin correction of a single lead (status/owner fixes).
export async function updateLead(id, patch) {
  if (DEMO_MODE) { _leads = _leads.map(l => l.id === id ? { ...l, ...patch } : l); return { error: null } }
  return requireRow(await supabase.from('leads').update(patch).eq('id', id).select('id'))
}

// ── Self-serve auth flows (invite / forgot password) ──────────
// "Forgot password" on the login page — GoTrue emails a reset link that lands
// on /set-password (needs SMTP configured on the auth service).
export async function sendPasswordReset(email) {
  if (DEMO_MODE) return { error: { message: 'Password reset is disabled in demo mode.' } }
  return supabase.auth.resetPasswordForEmail(String(email).trim(), {
    redirectTo: window.location.origin + '/set-password',
  })
}

// Set the signed-in user's own password (the /set-password page, reached from
// an invite or reset email link).
export async function updateOwnPassword(password) {
  if (DEMO_MODE) return { error: { message: 'Disabled in demo mode.' } }
  return supabase.auth.updateUser({ password })
}

// ── Personal goals (weekly + monthly per rep, migration 040) ──
let _personalGoals = []   // demo store

export async function fetchPersonalGoals() {
  if (DEMO_MODE) return { data: _personalGoals.map(g => ({ ...g })), error: null }
  return supabase.from('personal_goals').select('*')
    .order('period_start', { ascending: false }).limit(2000)
}

export async function upsertPersonalGoal({ rep_id, period, period_start, est_target, deals_target, revenue_target }, profileId) {
  const row = { rep_id, period, period_start, est_target, deals_target, revenue_target }
  if (DEMO_MODE) {
    _personalGoals = [
      ..._personalGoals.filter(g => !(g.rep_id === rep_id && g.period === period && g.period_start === period_start)),
      { ...row, id: 'pg-' + Date.now() },
    ]
    return { error: null }
  }
  return supabase.from('personal_goals')
    .upsert({ ...row, updated_by: profileId }, { onConflict: 'rep_id,period,period_start' })
}

// ── Payroll adjustments (per-rep, per-pay-date +/- $, see migration 027) ──
let _payrollAdjustments = []   // demo store

export async function fetchPayrollAdjustments() {
  if (DEMO_MODE) return { data: _payrollAdjustments, error: null }
  return supabase.from('payroll_adjustments').select('*').order('created_at', { ascending: true })
}

export async function addPayrollAdjustment({ payeeId, payDate, amount, note, dealId, parentId }, createdBy) {
  const row = {
    payee_id: payeeId,
    // NULL pay_date is the whole point of migration 050: a DEBT with no run
    // attached. Anything with a date is an ordinary adjustment or a recovery.
    pay_date: payDate || null,
    amount,
    note: note || null,
    deal_id: dealId || null,
    parent_id: parentId || null,
  }
  if (DEMO_MODE) {
    const r = { id: 'adj-' + Math.random().toString(36).slice(2, 9), ...row, created_at: new Date().toISOString() }
    _payrollAdjustments = [..._payrollAdjustments, r]
    return { data: [r], error: null }
  }
  return supabase.from('payroll_adjustments').insert([{ ...row, created_by: createdBy }]).select()
}

// Edit a debt that hasn't been collected against yet (amount, note, deal).
export async function updatePayrollAdjustment(id, patch) {
  if (DEMO_MODE) {
    _payrollAdjustments = _payrollAdjustments.map(a => a.id === id ? { ...a, ...patch } : a)
    return { data: _payrollAdjustments.filter(a => a.id === id), error: null }
  }
  return requireRow(await supabase.from('payroll_adjustments').update(patch).eq('id', id).select())
}

// Close a debt that will never be collected (a rep who has left). Stamped,
// never deleted — the record of what happened is the point.
export async function writeOffDeduction(id, note, byProfileId) {
  const patch = { written_off_at: new Date().toISOString(), written_off_by: byProfileId || null, written_off_note: note || null }
  return updatePayrollAdjustment(id, patch)
}

export async function reopenDeduction(id) {
  return updatePayrollAdjustment(id, { written_off_at: null, written_off_by: null, written_off_note: null })
}

export async function deletePayrollAdjustment(id) {
  if (DEMO_MODE) {
    _payrollAdjustments = _payrollAdjustments.filter(a => a.id !== id)
    return { error: null, data: [{ id }] }
  }
  return supabase.from('payroll_adjustments').delete().eq('id', id).select('id')
}

// ── Team change log + the move process (029, extended by 058) ──
// Every one of these goes through a SECURITY DEFINER function, not a table
// write: the log is trigger-written and client-read-only, and each function
// re-checks that the caller is an admin, stamps the effective date through a
// transaction-local GUC, and keeps the roster in step with the log. Nothing
// here is trusted by the database — see migration 058.
//
// Demo mode mirrors those semantics in memory (ordered by effective day,
// scheduled moves held until their date, undo restoring the old lead) so the
// whole flow is exercisable with no database attached. Its two stores are
// declared at the top of this file with the others.
// Today in ARIZONA — the company's day and the one tt_today() uses. A hoisted
// declaration on purpose: updateUser() above calls it.
function _azToday() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  } catch { return new Date().toISOString().slice(0, 10) }
}
// Mirrors utils/team's changeDay. The fallback derives a LOCAL day rather
// than slicing the UTC string, for the same reason it does there.
const _changeDay = (c) => {
  if (c.effective_date) return c.effective_date
  const t = new Date(c.changed_at)
  if (Number.isNaN(t.getTime())) return String(c.changed_at || '').slice(0, 10)
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`
}
// Latest by EFFECTIVE day, then by when it was recorded — the same ordering
// tt_resync_profile_manager() uses, since a correction can reorder the log.
const _latestChange = (profileId) =>
  _teamChanges.filter(c => c.profile_id === profileId)
    .sort((a, b) => _changeDay(a).localeCompare(_changeDay(b)) || String(a.changed_at).localeCompare(String(b.changed_at)))
    .slice(-1)[0] || null
function _demoResync(profileId) {
  const latest = _latestChange(profileId)
  if (!latest) return
  _users = _users.map(u => u.id === profileId ? { ...u, manager_id: latest.new_manager_id ?? null } : u)
}
function _demoLog(profileId, oldMgr, newMgr, effective, note, by) {
  _teamChanges = [{
    id: 'tc-' + Math.random().toString(36).slice(2, 9),
    profile_id: profileId, old_manager_id: oldMgr ?? null, new_manager_id: newMgr ?? null,
    changed_by: by ?? null, changed_at: new Date().toISOString(),
    effective_date: effective, note: note || null, edited_at: null, edited_by: null, prior_effective: null,
  }, ..._teamChanges]
}

export async function fetchTeamChanges() {
  if (DEMO_MODE) return { data: _teamChanges, error: null }
  return supabase.from('team_changes').select('*').order('changed_at', { ascending: false }).limit(1000)
}

// Scheduled (future-dated) moves. Applied ones are kept so the card can say
// "moved on <date>" rather than having the row vanish.
export async function fetchPendingTeamMoves() {
  if (DEMO_MODE) return { data: _pendingMoves, error: null }
  const { data, error } = await supabase.from('pending_team_moves')
    .select('*').is('applied_at', null).is('canceled_at', null)
    .order('effective_date', { ascending: true })
  return { data: error ? [] : (data ?? []), error }
}

// Move a LIST of people to one lead on one effective date. Applied straight
// away when that date is today or past (and backdated in the log); held in
// pending_team_moves when it is future. The result says which happened —
// never infer it from the date, because "today" is Arizona's today in the
// database and the browser may disagree by a few hours.
// `opts.demote` also makes them reps, dissolving any team they lead (059) —
// moving a lead without it changes their reports-to and leaves them heading
// their own column, which looks on the chart like the move never happened.
export async function moveTeamMembers(profileIds, newManagerId, effectiveDate, opts = {}) {
  const { note = null, demote = false, by = null } = opts
  const ids = [...new Set((profileIds || []).filter(Boolean))]
  if (DEMO_MODE) {
    const eff = effectiveDate || _azToday()
    const future = eff > _azToday()
    let applied = 0, scheduled = 0, skipped = 0, demoted = 0
    for (const pid of ids) {
      const u = _users.find(x => x.id === pid)
      if (!u) continue
      const needsDemote = demote && u.role !== 'rep'
      if (future) {
        _pendingMoves = _pendingMoves.filter(m => !(m.profile_id === pid && !m.applied_at && !m.canceled_at))
        _pendingMoves = [..._pendingMoves, {
          id: 'pm-' + Math.random().toString(36).slice(2, 9),
          profile_id: pid, new_manager_id: newManagerId ?? null, effective_date: eff,
          note: note || null, created_by: by ?? null, created_at: new Date().toISOString(),
          applied_at: null, canceled_at: null, canceled_by: null, demote_to_rep: !!demote,
        }]
        scheduled++
      } else if ((u.manager_id ?? null) === (newManagerId ?? null) && !needsDemote) {
        skipped++
      } else {
        if ((u.manager_id ?? null) !== (newManagerId ?? null)) {
          _demoLog(pid, u.manager_id, newManagerId, eff, note, by)
          applied++
        }
        _users = _users.map(x => x.id === pid
          ? { ...x, manager_id: newManagerId ?? null, ...(demote ? { role: 'rep' } : {}) } : x)
        if (needsDemote) demoted++
      }
    }
    return { data: { applied, scheduled, skipped, demoted, effective_date: eff, future }, error: null }
  }
  const { data, error } = await supabase.rpc('move_team_members', {
    p_profile_ids: ids,
    p_new_manager_id: newManagerId ?? null,
    p_effective: effectiveDate,
    p_note: note || null,
    p_demote: !!demote,
  })
  return { data, error }
}

// Perform every scheduled move whose day has arrived. Called on Admin →
// People load AND by the site server on a timer, so one being down does not
// strand a reorg; it is idempotent either way.
export async function applyDueTeamMoves() {
  if (DEMO_MODE) {
    let applied = 0
    const today = _azToday()
    for (const m of _pendingMoves) {
      if (m.applied_at || m.canceled_at || m.effective_date > today) continue
      const u = _users.find(x => x.id === m.profile_id)
      const needsDemote = m.demote_to_rep && u && u.role !== 'rep'
      if (u && ((u.manager_id ?? null) !== (m.new_manager_id ?? null) || needsDemote)) {
        if ((u.manager_id ?? null) !== (m.new_manager_id ?? null)) {
          _demoLog(m.profile_id, u.manager_id, m.new_manager_id, m.effective_date, m.note, m.created_by)
          applied++
        }
        _users = _users.map(x => x.id === m.profile_id
          ? { ...x, manager_id: m.new_manager_id ?? null, ...(m.demote_to_rep ? { role: 'rep' } : {}) } : x)
      }
      m.applied_at = new Date().toISOString()
    }
    return { data: { applied }, error: null }
  }
  const { data, error } = await supabase.rpc('apply_due_team_moves')
  return { data, error }
}

export async function cancelPendingTeamMove(id) {
  if (DEMO_MODE) {
    const m = _pendingMoves.find(x => x.id === id)
    if (!m || m.applied_at || m.canceled_at) return { error: { message: 'That scheduled move has already been applied or canceled' } }
    m.canceled_at = new Date().toISOString()
    return { error: null }
  }
  const { error } = await supabase.rpc('cancel_pending_team_move', { p_id: id })
  return { error }
}

// Correct a logged move's effective date. This DELIBERATELY rewrites team
// attribution either side of that day — the caller states how many deals
// change hands before committing.
export async function setTeamChangeDate(id, effectiveDate, byProfileId) {
  if (DEMO_MODE) {
    const c = _teamChanges.find(x => x.id === id)
    if (!c) return { error: { message: 'That log entry no longer exists' } }
    c.prior_effective = c.prior_effective || c.effective_date || String(c.changed_at).slice(0, 10)
    c.effective_date = effectiveDate
    c.edited_at = new Date().toISOString()
    c.edited_by = byProfileId ?? null
    _demoResync(c.profile_id)
    return { error: null }
  }
  const { error } = await supabase.rpc('set_team_change_date', { p_id: id, p_effective: effectiveDate })
  return { error }
}

// Remove a log entry. `restore` also puts the person's reports-to back to
// what the entry says it was — the "I moved the wrong person" undo, allowed
// only on their most recent entry (on an older one, old_manager_id is not
// where they are now, so restoring it would move them somewhere nobody asked).
export async function deleteTeamChange(id, restore = false) {
  if (DEMO_MODE) {
    const c = _teamChanges.find(x => x.id === id)
    if (!c) return { error: { message: 'That log entry no longer exists' } }
    if (restore && _latestChange(c.profile_id)?.id !== id) {
      return { error: { message: 'Only the most recent move can be undone — this one has a later move after it' } }
    }
    _teamChanges = _teamChanges.filter(x => x.id !== id)
    if (restore) _users = _users.map(u => u.id === c.profile_id ? { ...u, manager_id: c.old_manager_id ?? null } : u)
    else _demoResync(c.profile_id)
    return { error: null }
  }
  const { error } = await supabase.rpc('delete_team_change', { p_id: id, p_restore: !!restore })
  return { error }
}

// ── Payroll run locks (freeze a completed pay run, see migration 028) ──
let _payrollLocks = []   // demo store: { pay_date, locked_at, locked_by, snapshot }

export async function fetchPayrollLocks() {
  if (DEMO_MODE) return { data: _payrollLocks, error: null }
  return supabase.from('payroll_locks').select('*')
}

export async function lockPayrollRun(payDate, snapshot, lockedBy) {
  if (DEMO_MODE) {
    _payrollLocks = [..._payrollLocks.filter(l => l.pay_date !== payDate),
      { pay_date: payDate, locked_at: new Date().toISOString(), locked_by: lockedBy, snapshot }]
    return { error: null }
  }
  return supabase.from('payroll_locks')
    .upsert({ pay_date: payDate, snapshot, locked_by: lockedBy }, { onConflict: 'pay_date' })
}

export async function unlockPayrollRun(payDate) {
  if (DEMO_MODE) {
    _payrollLocks = _payrollLocks.filter(l => l.pay_date !== payDate)
    return { error: null }
  }
  const res = await supabase.from('payroll_locks').delete().eq('pay_date', payDate)
  if (!res?.error) {
    // Record the unlock so the sync's auto-lock pass leaves this run alone for
    // 24h (otherwise it would re-lock a fully-paid past-due run within a
    // minute, before the admin could make their correction).
    try {
      const { data } = await supabase.from('app_settings').select('value').eq('key', 'payroll_unlocks').maybeSingle()
      const map = (data?.value && typeof data.value === 'object') ? data.value : {}
      map[payDate] = new Date().toISOString()
      await supabase.from('app_settings')
        .upsert({ key: 'payroll_unlocks', value: map }, { onConflict: 'key' })
    } catch { /* best-effort — worst case the run re-locks and can be re-unlocked */ }
  }
  return res
}

// ── Weekly stats (rep estimates → close rate) ─────────────────
export async function fetchWeeklyStats() {
  if (DEMO_MODE) return { data: _weeklyStats, error: null }
  return supabase.from('weekly_stats').select('*').order('week_start', { ascending: false })
}

export async function upsertWeeklyStat({ rep_id, week_start, self_gen_estimates = 0, lead_estimates = 0 }, profileId) {
  const sg = Math.max(0, Number(self_gen_estimates) || 0)
  const ld = Math.max(0, Number(lead_estimates) || 0)
  const row = { rep_id, week_start, self_gen_estimates: sg, lead_estimates: ld, estimates: sg + ld }
  if (DEMO_MODE) {
    _weeklyStats = [
      ..._weeklyStats.filter(s => !(s.rep_id === rep_id && s.week_start === week_start)),
      row,
    ]
    return { error: null }
  }
  // schema-fallback: if the split columns aren't there yet, it still saves `estimates`.
  return writeWithSchemaFallback(
    p => supabase.from('weekly_stats').upsert(p, { onConflict: 'rep_id,week_start' }),
    { ...row, created_by: profileId }
  )
}

// ── Performance targets (migration 037) ───────────────────────
// "What we should be doing" — scoped, per-grain, effective-dated target values
// read by the Performance page. Resolution logic lives in utils/performance.js.
let _targets = []   // demo-mode store

export async function fetchTargets() {
  if (DEMO_MODE) return { data: _targets.map(t => ({ ...t })), error: null }
  return supabase.from('targets').select('*').order('effective', { ascending: true })
}

export async function saveTarget(row, profileId) {
  if (DEMO_MODE) {
    if (row.id) {
      _targets = _targets.map(t => t.id === row.id ? { ...t, ...row } : t)
    } else {
      _targets = [..._targets, { ...row, id: 'tgt-' + Date.now() }]
    }
    return { error: null }
  }
  if (row.id) {
    const { id, ...patch } = row
    return requireRow(await supabase.from('targets').update(patch).eq('id', id).select('id'))
  }
  return supabase.from('targets').insert({ ...row, created_by: profileId })
}

export async function deleteTarget(id) {
  if (DEMO_MODE) { _targets = _targets.filter(t => t.id !== id); return { error: null } }
  return supabase.from('targets').delete().eq('id', id)
}

// ── App settings (admin-editable config lists) ────────────────
export async function fetchSettings() {
  if (DEMO_MODE) return { data: JSON.parse(JSON.stringify(_settings)), error: null }
  const { data, error } = await supabase.from('app_settings').select('key,value')
  if (error) return { data: null, error }
  const obj = {}
  for (const row of data ?? []) obj[row.key] = row.value
  return { data: obj, error: null }
}

export async function saveSetting(key, value, profileId) {
  if (DEMO_MODE) {
    _settings = { ..._settings, [key]: value }
    return { error: null }
  }
  return supabase.from('app_settings')
    .upsert({ key, value, updated_by: profileId }, { onConflict: 'key' })
}

// ── Sales teams + monthly team-revenue bonus (migration 045) ──
// The private "My Team" bonus view, for a team LEAD or an admin. Access is
// enforced server-side: sales_teams RLS returns only teams you lead (admins see
// all), and the team_month_summary() RPC re-checks the caller before returning
// any numbers (→ 403 otherwise). Never trust the frontend to hide this.

// Demo fixtures. Joseph Burgos isn't in the demo roster, so he's synthesized
// here; Ricky (u-ricky) and Bryan (u-bryan) already exist in demoData. The demo
// team mirrors the seed in migration 045; joined_at is set far in the past so
// the demo widget shows populated numbers offline.
const DEMO_TEAM_ID = 'team-ricky'
const DEMO_SALES_TEAMS = [
  { id: DEMO_TEAM_ID, name: "Ricky's Team", team_lead_user_id: 'u-ricky', active: true },
]
const DEMO_TEAM_MEMBERS = [
  { user_id: 'u-ricky',  name: 'Ricky Marrugo', role: 'lead',   joined_at: '2000-01-01', left_at: null },
  { user_id: 'u-bryan',  name: 'Bryan Burgos',  role: 'closer', joined_at: '2000-01-01', left_at: null },
  { user_id: 'u-joseph', name: 'Joseph Burgos', role: 'closer', joined_at: '2000-01-01', left_at: null },
]
const DEMO_BONUS_TIERS = [
  { min_revenue: 200000, bonus_amount: 2000 },
  { min_revenue: 300000, bonus_amount: 4000 },
  { min_revenue: 400000, bonus_amount: 6000 },
  { min_revenue: 500000, bonus_amount: 8000 },
  { min_revenue: 600000, bonus_amount: 10000 },
  { min_revenue: 700000, bonus_amount: 12000 },
]

const isAdminProfile = (p) => p?.role === 'admin' || p?.is_admin === true

// Who may see a team (demo mirror of the server rule): the lead, an admin, or
// the lead's management chain (the lead's manager/director/vp).
function demoCanView(team, profile) {
  if (isAdminProfile(profile)) return true
  if (team.team_lead_user_id === profile?.id) return true
  const lead = DEMO_USERS.find(u => u.id === team.team_lead_user_id)
  return !!lead && [lead.manager_id, lead.director_id, lead.vp_id].includes(profile?.id)
}

// Teams the signed-in user may see — their own (as lead), all (admin), or a
// team whose lead reports up to them. Drives the "My Team" nav item + page
// access; everyone else gets an empty list.
export async function fetchMyTeams(profile) {
  if (DEMO_MODE) {
    const mine = DEMO_SALES_TEAMS.filter(t => demoCanView(t, profile))
    return { data: mine.map(t => ({ ...t })), error: null }
  }
  return readWithAuthRetry(() =>
    supabase.from('sales_teams')
      .select('id,name,team_lead_user_id,active')
      .eq('active', true)
      .order('name'))
}

// Server-authorized monthly bonus summary for one team + month. Live mode calls
// the SECURITY DEFINER RPC (re-verifies the caller = lead or admin, else 403);
// demo mode recomputes the identical rules in memory from _deals.
export async function fetchTeamMonthSummary(teamId, year, month, profile) {
  if (DEMO_MODE) return { data: demoTeamMonthSummary(teamId, year, month, profile), error: null }
  const { data, error } = await supabase.rpc('team_month_summary', {
    p_team_id: teamId, p_year: year, p_month: month,
  })
  return { data: data ?? null, error }
}

// Demo replica of team_month_summary — same field (baseline_revenue), same date
// basis (sale_date), canceled excluded, and the same one-owner attribution
// (setter first, else closer) so the member rows reconcile to the team total.
function demoTeamMonthSummary(teamId, year, month, profile) {
  const team = DEMO_SALES_TEAMS.find(t => t.id === teamId)
  if (!team) return null
  if (!demoCanView(team, profile)) return null // mirror the 403

  const members = DEMO_TEAM_MEMBERS
  const pad = (n) => String(n).padStart(2, '0')
  const start = `${year}-${pad(month)}-01`
  const endD  = new Date(year, month, 1)            // first day of the next month
  const end   = `${endD.getFullYear()}-${pad(endD.getMonth() + 1)}-01`
  const canceled = (s) => { const x = String(s || '').trim().toLowerCase(); return x === 'canceled' || x === 'cancelled' }
  const activeOn = (uid, date) =>
    !!uid && members.some(m => m.user_id === uid && date >= m.joined_at && (m.left_at == null || date < m.left_at))

  const per = {}
  let revenue = 0
  for (const d of _deals) {
    const sd = d.sale_date
    if (!sd || sd < start || sd >= end || canceled(d.status)) continue
    const sm = activeOn(d.setter_id, sd)
    const cm = activeOn(d.closer_id, sd)
    if (!sm && !cm) continue
    const rev   = parseFloat(d.baseline_revenue) || 0
    const owner = sm ? d.setter_id : d.closer_id
    revenue += rev
    per[owner] = per[owner] || { deals: 0, revenue: 0 }
    per[owner].deals   += 1
    per[owner].revenue += rev
  }

  const memberRows = members
    .map(m => ({ user_id: m.user_id, name: m.name, role: m.role,
                 deals: per[m.user_id]?.deals || 0, revenue: per[m.user_id]?.revenue || 0 }))
    .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name))

  const tiers   = DEMO_BONUS_TIERS
  const cleared = tiers.filter(t => t.min_revenue <= revenue)
  const bonus   = cleared.length ? cleared[cleared.length - 1].bonus_amount : 0
  const next    = tiers.find(t => t.min_revenue > revenue) || null
  const topMin  = tiers.length ? tiers[tiers.length - 1].min_revenue : 0

  return {
    team_id: team.id, team_name: team.name, year, month,
    revenue, bonus,
    next_target: next ? next.min_revenue : null,
    next_bonus:  next ? next.bonus_amount : null,
    gap:         next ? Math.max(next.min_revenue - revenue, 0) : null,
    max_tier:    !next && revenue >= topMin,
    tiers:       tiers.map(t => ({ ...t })),
    members:     memberRows,
  }
}

// ── Deal audit (migration 054; server endpoints in server.js) ───────────────
// All writes run server-side with the service key after verifying the caller
// is an admin or Keaton — the browser only ever sends its session token.
async function auditPost(pathname, payload) {
  if (DEMO_MODE) return { ok: false, error: 'Disabled in demo mode.' }
  // The company-deals feed is a READ, so it stays available while viewing as
  // someone else; every other server action is a write.
  if (READ_ONLY && pathname !== '/api/company/deals') return { ok: false, error: READ_ONLY_MESSAGE }
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return { ok: false, error: 'Not signed in.' }
  try {
    const resp = await fetch(pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: session.access_token, ...payload }),
    })
    return await resp.json()
  } catch (e) { return { ok: false, error: e.message || 'Request failed.' } }
}
// RepCard D2D leaderboard door/appointment totals for a date range (YYYY-MM-DD).
// Read-only, no auth — returns { ok, configured, rows:[{ item_id, name, doors,
// appts, ran, sold, knockDays }] }. Fails soft so the Home card can hide doors.
export async function fetchRepcardLeaderboard(from, to) {
  if (DEMO_MODE) return { ok: false, configured: false, rows: [] }
  try {
    const resp = await fetch(`/api/repcard/leaderboard?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
    return await resp.json()
  } catch (e) { return { ok: false, configured: false, rows: [], error: e.message || 'Request failed.' } }
}

// Every deal, for the COMPANY-WIDE pages (Dashboard, Competitions + the
// Record Book). `deals_select` trims a rep to their own deals, which made
// those pages report one person's numbers as the company's — so they read
// this instead, which serves all deals with the management override columns
// removed server-side. See /api/company/deals in server.js for why that has
// to happen on the server and not in a view.
//
// Falls back to the restricted fetchDeals() if the endpoint is unavailable
// (older deploy, missing service key): the page then shows what it always
// showed rather than nothing at all. `limited: true` says so.
export async function fetchCompanyDeals() {
  if (DEMO_MODE) return { data: _deals, error: null, limited: false }
  const res = await auditPost('/api/company/deals', {})
  if (res?.ok && Array.isArray(res.deals)) return { data: res.deals, error: null, limited: false }
  const fallback = await fetchDeals()
  return { ...fallback, limited: true, reason: res?.error || 'company feed unavailable' }
}

// Start viewing as another user. Returns their session + profile; the caller
// (AuthContext) swaps the session in. Uses the RAW client deliberately —
// read-only mode must not block switching back out of it.
export async function startImpersonation(profileId) {
  if (DEMO_MODE) return { ok: false, error: 'Disabled in demo mode.' }
  const { data: { session } } = await rawSupabase.auth.getSession()
  if (!session?.access_token) return { ok: false, error: 'Not signed in.' }
  try {
    const resp = await fetch('/api/impersonate', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: session.access_token, profile_id: profileId }),
    })
    return await resp.json()
  } catch (e) { return { ok: false, error: e.message || 'Request failed.' } }
}

export const auditDeal  = (dealId) => auditPost('/api/audit/deal', { deal_id: dealId })
export const auditQueue = () => auditPost('/api/audit/queue', {})
export const setChecklistItem = (dealId, itemKey, checked) =>
  auditPost('/api/audit/check', { deal_id: dealId, item_key: itemKey, checked })
// Fill the empty GHL fields for a deal from the site's values, then re-audit.
export const ghlFill = (dealId) => auditPost('/api/audit/ghl-fill', { deal_id: dealId })

// Stored checklist rows for a set of deals → { [deal_id]: { [item_key]: row } }.
export async function fetchDealChecklists(dealIds) {
  if (DEMO_MODE || !dealIds || !dealIds.length) return { data: {}, error: null }
  const { data, error } = await supabase
    .from('deal_checklist')
    .select('deal_id,item_key,checked,source,checked_by,checked_at,note')
    .in('deal_id', dealIds)
  if (error) return { data: {}, error }
  const by = {}
  for (const r of data || []) { (by[r.deal_id] = by[r.deal_id] || {})[r.item_key] = r }
  return { data: by, error: null }
}

// Deals a rep set or closed that have NO manager assigned — for the team-
// assignment backfill modal. Writes go through updateDeal (admin RLS).
export async function fetchNullManagerDeals(repId) {
  if (DEMO_MODE || !repId) return { data: [], error: null }
  const { data, error } = await supabase
    .from('deals')
    .select('*')
    .is('manager_id', null)
    .or(`setter_id.eq.${repId},closer_id.eq.${repId}`)
    .order('sale_date', { ascending: false })
  return { data: data || [], error }
}
