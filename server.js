import { isDeepStrictEqual } from 'node:util'
import { createMonitor, collectWebsiteRequests, buildReport } from './lib/website-lead-monitor.mjs'
import * as overdue from './lib/overdue-jobs.mjs'
/**
 * Turf Time dashboard server — serves the built SPA and hosts the user-admin
 * API, so the site is completely standalone (no Apps Script in the critical
 * path; the Apps Scripts only FEED data in via the sync).
 *
 * POST /api/user-admin — create logins, reset passwords, ban/unban a login.
 * Security model: the SUPABASE_SERVICE_KEY lives here (a Railway variable,
 * never in the browser). Every request carries the calling admin's own
 * Supabase access token; the endpoint verifies that token with GoTrue, looks
 * up the caller's profile, and only proceeds if they're an active admin
 * (role 'admin' OR is_admin = true).
 *
 * Railway variables on this service:
 *   VITE_SUPABASE_URL      — Kong URL (already set; used at build AND here)
 *   VITE_SUPABASE_ANON_KEY — already set (build-time only)
 *   SUPABASE_SERVICE_KEY   — the service_role key (runtime only, this file)
 */
import express from 'express'
import { createVerifiedSheetRuntime } from './lib/verified-sheet-runtime.mjs'
import { createVerifiedBatch, batchGuards } from './lib/verified-sheet-batch.mjs'
import { createVerifiedRetry, retryRequestValid } from './lib/verified-sheet-retry.mjs'
import { createVerifiedDaily, dailyGuards } from './lib/verified-sheet-daily.mjs'
import { createDailyStore, DAILY_WORKER_KEY, dailyDayKey, dailyCasPath } from './lib/verified-sheet-daily-store.mjs'
import { validatePrivatePolicy } from './lib/verified-sheet-policy.mjs'
import * as arcViews from './lib/analyst-arcsite-views.mjs'
import { readBackAndRepair } from './lib/ghl-opp-readback.mjs'
import { buildEodReport, eodSmsText } from './lib/eod-check.mjs'
import { arcJobValue, sheetTotalFor, describeJobValue, sheetRollupFor } from './lib/arcsite-job-value.mjs'
import { ghlContractState, calendarContractState, calendarPushSource, newestSigned, newestSizeUnique, auditSummaryLine, auditItemLine } from './lib/contract-audit.mjs'
import { pickLiveOpp, projectBelongsToOpp, scheduleState, statusPlan, fieldPlan, carryoverPlan, unsignedClosed, samePerson } from './lib/job-sync.mjs'
import { parseSignedPdfText } from './lib/parse-signed-pdf.mjs'
import { readVerifiedSheetSnapshot } from './lib/verified-sheet-snapshot.mjs'
import {
  normalizeHighLevelPhone, scanLocationOpportunities, resolveSaleContacts, decideUnmatchedProject,
  createSaleLedger, saleEventId, messageIdentifiers, createOutcomeFromError,
} from './lib/arcsite-sale-guard.mjs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dealAmounts, setOverrideRateSchedule } from './src/utils/commission.js'
import {
  computeAudit, parseSetterName, cleanRep, resolvePerson, saleTypeFromLead,
  AUDIT_ITEM_KEYS, MANUAL_ITEM_KEYS,
} from './src/utils/dealAudit7.js'
import { dealNeedsReview } from './src/utils/needsReview.js'
import { buildRosterIndex, matchRosterPerson } from './src/utils/rosterMatch.js'
import { crmPerson, crmAppointmentDeleted, PERSON_PATHS } from './src/utils/leadIngest.js'
import { appointmentIssues } from './src/utils/leadGaps.js'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist')
const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ''

const svcHeaders = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }
const jsonHeaders = { ...svcHeaders, 'Content-Type': 'application/json' }

async function restGet(pathname) {
  const resp = await fetch(SUPABASE_URL + pathname, { headers: svcHeaders })
  if (!resp.ok) throw new Error(`Lookup failed (${resp.status}): ${(await resp.text()).slice(0, 200)}`)
  return resp.json()
}

async function restWrite(method, pathname, body, prefer) {
  const resp = await fetch(SUPABASE_URL + pathname, {
    method,
    headers: { ...jsonHeaders, ...(prefer ? { Prefer: prefer } : {}) },
    body: JSON.stringify(body),
  })
  if (!resp.ok) throw new Error(`Write failed (${resp.status}): ${(await resp.text()).slice(0, 200)}`)
  const text = await resp.text()
  return text ? JSON.parse(text) : null
}
const restPatch = (pathname, body) => restWrite('PATCH', pathname, body, 'return=minimal')

const ok  = (data) => ({ ok: true, ...data })
const err = (msg)  => ({ ok: false, error: msg })

const tempPassword = () =>
  'TT-' + Math.random().toString(36).slice(2, 8) + Math.floor(10 + Math.random() * 89)

// Find an existing GoTrue user by email via the admin list endpoint (the
// roster is small, so paging through is fine).
async function findAuthUser(email) {
  const want = String(email).trim().toLowerCase()
  for (let page = 1; page <= 20; page++) {
    const resp = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=${page}&per_page=100`, { headers: svcHeaders })
    if (!resp.ok) return null
    const body = await resp.json()
    const users = body?.users || (Array.isArray(body) ? body : [])
    if (!users.length) return null
    const hit = users.find(u => String(u.email || '').toLowerCase() === want)
    if (hit) return hit
    if (users.length < 100) return null
  }
  return null
}

// Create the GoTrue auth login (auto-confirmed), link it to the profile
// explicitly, and VERIFY the link stuck. Self-healing: if the create fails
// because an auth user with this email already exists (a half-created login
// from an earlier attempt), ADOPT it — set the requested password and link it.
async function createLogin(target, password) {
  if (target.auth_id) return err(`${target.name} already has a login.`)
  const pw = password || tempPassword()
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST', headers: jsonHeaders,
    body: JSON.stringify({ email: target.email, password: pw, email_confirm: true }),
  })

  let authUser
  if (resp.ok) {
    authUser = await resp.json()
  } else {
    const createErr = (await resp.text()).slice(0, 200)
    const existing = await findAuthUser(target.email)
    if (!existing) return err('Create failed: ' + createErr)
    const put = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${existing.id}`, {
      method: 'PUT', headers: jsonHeaders,
      body: JSON.stringify({ password: pw, email_confirm: true, ban_duration: 'none' }),
    })
    if (!put.ok) return err('A login for this email already exists but its password could not be set: ' + (await put.text()).slice(0, 200))
    authUser = existing
  }

  await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${target.id}`, {
    method: 'PATCH', headers: { ...jsonHeaders, Prefer: 'return=minimal' },
    body: JSON.stringify({ auth_id: authUser.id }),
  })
  const check = await restGet(`/rest/v1/profiles?select=auth_id&id=eq.${target.id}`)
  if (check[0]?.auth_id !== authUser.id) {
    return err('The login exists but the profile would not link to it — run migration 032 (guard service bypass) and try again.')
  }
  return ok({ created: true, email: target.email, password: pw })
}

async function resetPassword(target, password) {
  if (!target.auth_id) return err(`${target.name} has no login yet — create one first.`)
  const pw = password || tempPassword()
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${target.auth_id}`, {
    method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ password: pw }),
  })
  if (!resp.ok) return err('Reset failed: ' + (await resp.text()).slice(0, 200))
  return ok({ reset: true, email: target.email, password: pw })
}

// Change a user's email — the LOGIN follows the email. Updates GoTrue first
// (that's the credential), then mirrors it onto the profile row, so the two
// can never diverge: whatever email is on the roster is the email they sign
// in with. Works pre-login too (profile only; the future login adopts it).
async function changeEmail(target, newEmail) {
  newEmail = String(newEmail || '').trim().toLowerCase()
  if (!newEmail || !/^\S+@\S+\.\S+$/.test(newEmail)) return err('That does not look like a valid email address.')
  if (target.auth_id) {
    const resp = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${target.auth_id}`, {
      method: 'PUT', headers: jsonHeaders,
      body: JSON.stringify({ email: newEmail, email_confirm: true }),
    })
    if (!resp.ok) return err('Could not change the login email: ' + (await resp.text()).slice(0, 200))
  }
  const patch = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${target.id}`, {
    method: 'PATCH', headers: { ...jsonHeaders, Prefer: 'return=minimal' },
    body: JSON.stringify({ email: newEmail }),
  })
  if (!patch.ok) return err('The login email changed but the roster row did not — retry the save: ' + (await patch.text()).slice(0, 200))
  return ok({ changed: true, email: newEmail, login: !!target.auth_id })
}

// Disable/enable the login at the auth layer (ban). profiles.active is set by
// the dashboard separately; this makes the block real even for a live token.
async function setActive(target, active) {
  if (!target.auth_id) return ok({ note: 'No login to toggle.' })   // profile-only user
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${target.auth_id}`, {
    method: 'PUT', headers: jsonHeaders,
    body: JSON.stringify(active ? { ban_duration: 'none' } : { ban_duration: '876000h' }),   // ~100y
  })
  if (!resp.ok) return err('Toggle failed: ' + (await resp.text()).slice(0, 200))
  return ok({ active: !!active })
}

// Password-reset email (GoTrue /recover) — the link lands on /set-password.
async function recoverEmail(email, redirectTo) {
  const qs = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : ''
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/recover${qs}`, {
    method: 'POST', headers: jsonHeaders,
    body: JSON.stringify({ email }),
  })
  if (!resp.ok) {
    const t = (await resp.text()).slice(0, 300)
    const hint = /smtp|mail|sending|dial|connect/i.test(t)
      ? ' Email sending is not configured on the auth service yet (SMTP) — see SETUP.md, or set a password manually instead.'
      : ''
    return err(`Could not send the email: ${t}${hint}`)
  }
  return ok({ sent: true })
}

// Email an INVITE: GoTrue creates the auth user and emails them a link to set
// their own password (lands on /set-password). Links the profile with the
// same verify step as createLogin. Self-healing: if an auth user already
// exists for this email (half-created login), adopt it and send a
// password-reset email instead — same end result for the user.
async function inviteUser(target, redirectTo) {
  if (target.auth_id) return err(`${target.name} already has a login — send them a password-reset email instead.`)
  const qs = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : ''
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/invite${qs}`, {
    method: 'POST', headers: jsonHeaders,
    body: JSON.stringify({ email: target.email }),
  })
  let authUser = null
  if (resp.ok) {
    authUser = await resp.json()
  } else {
    const t = (await resp.text()).slice(0, 300)
    const existing = await findAuthUser(target.email)
    if (!existing) {
      const hint = /smtp|mail|sending|dial|connect/i.test(t)
        ? ' Email sending is not configured on the auth service yet (SMTP) — see SETUP.md, or use "set a password manually".'
        : ''
      return err(`Invite failed: ${t}${hint}`)
    }
    authUser = existing   // adopt the half-created login, then email a reset link
  }
  await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${target.id}`, {
    method: 'PATCH', headers: { ...jsonHeaders, Prefer: 'return=minimal' },
    body: JSON.stringify({ auth_id: authUser.id }),
  })
  const check = await restGet(`/rest/v1/profiles?select=auth_id&id=eq.${target.id}`)
  if (check[0]?.auth_id !== authUser.id) {
    return err('The invite went out but the profile would not link to the login — run migration 032 (guard service bypass) and try again.')
  }
  if (!resp.ok) {
    const rec = await recoverEmail(target.email, redirectTo)
    if (!rec.ok) return rec
  }
  return ok({ invited: true, email: target.email })
}

// ONE definition of "an active admin asked for this", shared by the user-admin
// endpoint and the API-key manager. Two steps, and both matter: the caller is
// identified by THEIR OWN Supabase access token (so a stolen service key is
// not enough, and the browser never holds one), then looked up on the roster —
// a deactivated person's token must not still open admin doors.
async function adminCaller(token) {
  if (!token) return { ok: false, error: 'Not signed in' }
  const meResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${token}` },
  })
  if (!meResp.ok) return { ok: false, error: 'Session invalid — sign in again' }
  const authId = (await meResp.json()).id
  const caller = (await restGet(`/rest/v1/profiles?select=id,name,role,is_admin,active&auth_id=eq.${authId}`))[0]
  if (!caller || caller.active === false || !(caller.role === 'admin' || caller.is_admin === true)) {
    return { ok: false, error: 'Admins only' }
  }
  return { ok: true, authId, profile: caller }
}

async function handleUserAdmin(rawBody) {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return err('User admin is not configured — set the SUPABASE_SERVICE_KEY variable on the site\'s Railway service and redeploy.')
  }
  let body
  try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad request body.') }

  // Authenticate + authorize the caller (shared with /api/admin/api-keys).
  const gate = await adminCaller(body.token)
  if (!gate.ok) return err(gate.error)

  // 3) Resolve the target profile by email (must already be on the roster).
  const email = String(body.email || '').trim().toLowerCase()
  if (!email) return err('Missing email')
  const target = (await restGet(`/rest/v1/profiles?select=id,email,auth_id,name&email=eq.${encodeURIComponent(email)}`))[0]
  if (!target) return err('No roster profile with that email — add the user first')

  // Where invite / reset emails should land — the site's own origin (sent by
  // the frontend; GoTrue's redirect allow-list is the real gate).
  const redirectTo = typeof body.origin === 'string' && /^https?:\/\/[^\s]+$/.test(body.origin)
    ? body.origin.replace(/\/+$/, '') + '/set-password'
    : null

  switch (body.action) {
    case 'create_login':   return createLogin(target, body.password)
    case 'reset_password': return resetPassword(target, body.password)
    case 'invite':         return inviteUser(target, redirectTo)
    case 'send_reset':     return target.auth_id
      ? recoverEmail(target.email, redirectTo)
      : err(`${target.name} has no login yet — send an invite instead.`)
    case 'change_email':   return changeEmail(target, body.newEmail)
    case 'set_active':     return setActive(target, body.active)
    default:               return err('Unknown action')
  }
}

// ── Deals export (feeds the daily Google Sheets backup) ─────────────────────
// ── Company-wide deals for the Dashboard / Competitions ──────
// WHY THIS EXISTS. `deals_select` (002_rls) shows a REP only the deals they
// set, closed, or hold an override on. That is right for the Deals page — but
// the Dashboard, the Record Book and competition standings are company-wide
// for everyone (per Keaton), and over that trimmed dataset they silently
// reported one rep's numbers as the company's. Corbin's phone showed $30,600
// revenue, 2 deals, and his own name on every record.
//
// So this endpoint serves every deal, read-only, to any signed-in user — with
// the override columns taken OUT. Reps must never see management override
// figures (a standing rule), and they do not need to: the Dashboard's
// commission is setter + closer only.
//
// THE SUBTLE PART, and the reason this is a server endpoint and not a database
// view. A rep's OWN commission depends on override data: `dealAmounts` clamps a
// management-funded rep bonus to what that manager actually earns
// (`Math.min(manager, bonus_manager)`). Strip the override columns naively and
// that clamp sees 0, the bonus vanishes, and the rep's commission comes out
// UNDERSTATED. The clamp cannot be reproduced in SQL either — the override is
// usually not stored, it is computed from the admin-editable rate eras.
//
// The fix: run the REAL engine here, where the full row is available, and emit
// the already-clamped contribution in place of each override amount. That value
// is the rep's own bonus money, not the manager's override. The browser's
// engine then computes an identical setter/closer, while `manager`/`director`/
// `vp` resolve to 0. One engine, exact figures, nothing sensitive sent.
const OVERRIDE_COLUMNS = [
  'manager_override_pct', 'director_override_pct', 'vp_override_pct',
  'manager_amount', 'director_amount', 'vp_amount',
]

async function companyDeals() {
  // Rate eras from settings so the engine here matches the site exactly.
  try {
    const cfg = await restGet(`/rest/v1/app_settings?select=value&key=eq.override_rates`)
    if (Array.isArray(cfg[0]?.value) && cfg[0].value.length) setOverrideRateSchedule(cfg[0].value)
  } catch { /* no schedule configured — legacy constants apply */ }

  const select = encodeURIComponent('*,setter:setter_id(id,name),closer:closer_id(id,name)')
  const rows = []
  for (let offset = 0; ; ) {
    const page = await restGet(`/rest/v1/deals?select=${select}&order=sale_date.desc&limit=1000&offset=${offset}`)
    rows.push(...page)
    if (!page.length) break
    offset += page.length
  }

  return rows.map(d => {
    const { bonusFrom } = dealAmounts(d)
    const safe = { ...d }
    for (const c of OVERRIDE_COLUMNS) delete safe[c]
    // ZERO the rates rather than leaving them absent. `dealAmounts` falls back
    // to the OFFICE rate when a director/VP pct is null, so simply deleting the
    // columns let the browser reconstruct the override as baseline x 5% — the
    // very figure this feed exists to withhold. Caught by the masking test.
    safe.manager_override_pct = 0
    safe.director_override_pct = 0
    safe.vp_override_pct = 0
    // The clamped contribution, carried in the *_amount slot so the browser's
    // engine reproduces the bonus exactly. Null when the role contributed
    // nothing, which keeps `manager`/`director`/`vp` at 0 for the viewer.
    safe.manager_amount  = d.manager_id  && bonusFrom.manager  > 0 ? bonusFrom.manager  : null
    safe.director_amount = d.director_id && bonusFrom.director > 0 ? bonusFrom.director : null
    safe.vp_amount       = d.vp_id       && bonusFrom.vp       > 0 ? bonusFrom.vp       : null
    // The people on a deal are needed for attribution, but management names
    // are not shown on these pages — drop the joins we did not request.
    delete safe.manager; delete safe.director; delete safe.vp
    return safe
  })
}

// GET /api/export/deals?since=YYYY-MM-DD  ·  Authorization: Bearer <service key>
//
// Serves deal rows COMPUTED BY THE SAME ENGINE the site/payroll uses (stored
// amounts, override exclusions, bonuses, splits, rate eras all respected) so
// the spreadsheet backup can never drift from what the site pays. Rows are
// grouped by closing month; the Apps Script exporter (scripts/DealsExport.gs)
// formats them into tabs. Auth = the service key itself, which only the Apps
// Script project holds.
const money = (v) => Math.round((Number(v) || 0) * 100) / 100
const pctOf = (amt, base) => (base > 0 ? Math.round((amt / base) * 10000) / 100 : null)

async function exportDeals(since) {
  // Rate eras from settings so engine defaults match the site.
  try {
    const cfg = await restGet(`/rest/v1/app_settings?select=value&key=eq.override_rates`)
    if (Array.isArray(cfg[0]?.value) && cfg[0].value.length) setOverrideRateSchedule(cfg[0].value)
  } catch { /* no schedule configured — legacy constants apply */ }

  const select = encodeURIComponent('*,setter:setter_id(name),closer:closer_id(name),manager:manager_id(name),director:director_id(name),vp:vp_id(name)')
  const deals = []
  for (let offset = 0; ; ) {
    const page = await restGet(`/rest/v1/deals?select=${select}&sale_date=gte.${since}&order=sale_date.asc&limit=1000&offset=${offset}`)
    deals.push(...page)
    if (!page.length) break
    offset += page.length
  }

  const months = {}
  for (const d of deals) {
    if (!d.sale_date) continue
    // Hidden deals (migration 052) count toward nothing, so they stay out of
    // the backup spreadsheet entirely — including its per-month rep summary.
    // Canceled ones still ship: the script tints them red and the summary
    // excludes them, which is the right treatment for a job that fell through.
    if (d.hidden === true) continue
    const a = dealAmounts(d)
    const solo = !d.closer_id || d.setter_id === d.closer_id
    const row = {
      deal: d.deal_name || '—',
      closing_date: d.sale_date,
      install_date: d.install_date || '',
      office: d.office || '',
      payment: d.payment_method || '',
      setter: d.setter?.name || '',
      closer: solo ? (d.setter?.name || d.closer?.name || '') : (d.closer?.name || ''),
      baseline: money(a.baseline),
      total_price: money(a.job),
      setter_commission: money(a.setter),
      closer_commission: solo ? null : money(a.closer),
      commission_pct: pctOf(a.repCommission, a.baseline),
      manager: d.manager?.name || '',
      manager_pct: d.manager_id ? pctOf(a.manager, a.baseline) : null,
      manager_amount: d.manager_id ? money(a.manager) : null,
      director: d.director?.name || '',
      director_pct: d.director_id ? pctOf(a.director, a.baseline) : null,
      director_amount: d.director_id ? money(a.director) : null,
      vp: d.vp?.name || '',
      vp_pct: d.vp_id ? pctOf(a.vp, a.baseline) : null,
      vp_amount: d.vp_id ? money(a.vp) : null,
      status: d.status || '',
    }
    const key = d.sale_date.slice(0, 7)   // YYYY-MM
    ;(months[key] ||= []).push(row)
  }
  const monthName = (key) => new Date(key + '-15T12:00:00Z')
    .toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  // Newest first, matching the site: tabs order + row order within each tab.
  for (const key of Object.keys(months)) {
    months[key].sort((a, b) => b.closing_date.localeCompare(a.closing_date) || a.deal.localeCompare(b.deal))
  }
  return {
    generatedAt: new Date().toISOString(),
    since,
    months: Object.keys(months).sort().reverse().map(key => ({ key, label: monthName(key), rows: months[key] })),
  }
}

// ── Lead / appointment ingest (feeds the Leads tab) ─────────────────────────
// POST /api/leads/ingest  ·  Authorization: Bearer <service key>
//
// ONE normalized contract for every possible pipe — a CRM webhook posting
// directly, a Zapier/Make step, or a polling script. Whichever we end up
// with, only the thin adapter that shapes the payload changes; everything
// downstream (table, page, estimate counts) stays put.
//
// Body: a single appointment object, or { leads: [ … ] } for a batch.
//   external_id*   the CRM's own appointment id — the dedup key
//   customer_name, address, phone, email, office, notes
//   appointment_at ISO timestamp of the appointment (when it will HAPPEN)
//   set_at         ISO timestamp of when it was BOOKED — "Set" counts on this
//                  day, "ran"/"sold" on the appointment day (per Keaton).
//                  RepCard sends it as `createdAt` on every contact.
//   status         scheduled | completed | sold | no_show | canceled
//                  (or send `disposition` and let the map below normalize it)
//   setter_email / closer_email   matched to profiles by email
//   setter_name  / closer_name    fallback labels when no match
//
// Upserts on (source, external_id) so a webhook firing twice is harmless.
const LEAD_STATUSES = ['scheduled', 'completed', 'sold', 'no_show', 'canceled']

// Fallback field names, tried in order when the admin hasn't mapped one.
// Only `set_at` needs them: RepCard has no field called that — it sends the
// booking time as `createdAt` on every contact — and Set now counts on the
// day the appointment was BOOKED, so it has to resolve without anyone
// configuring it first. The admin's mapping still wins.
const LEAD_DEFAULTS = {
  set_at: ['createdAt', 'created_at', 'dateCreated', 'created', 'date_set', 'setDate'],
  // RepCard puts the rep on `user` / `setter`, not on a top-level
  // setter_email. Without these, matching fell through to the exact name
  // and "Zackary Fisher" never met "Zack Fisher" even when the emails
  // matched. An admin mapping still wins — these run only when unset.
  setter_email: PERSON_PATHS.setter.email,
  setter_name: PERSON_PATHS.setter.name,
  setter_user_id: PERSON_PATHS.setter.userId,
  closer_email: PERSON_PATHS.closer.email,
  closer_name: PERSON_PATHS.closer.name,
  closer_user_id: PERSON_PATHS.closer.userId,
}
// Common CRM dispositions → our lifecycle. Anything unrecognized stays
// 'scheduled' and keeps its raw text in `disposition` for review.
const DISPOSITION_MAP = {
  scheduled: 'scheduled', set: 'scheduled', booked: 'scheduled', upcoming: 'scheduled', pending: 'scheduled',
  completed: 'completed', complete: 'completed', ran: 'completed', run: 'completed', demoed: 'completed',
  presented: 'completed', quoted: 'completed', 'not sold': 'completed', 'no sale': 'completed', lost: 'completed',
  sold: 'sold', closed: 'sold', won: 'sold', 'closed won': 'sold',
  'no show': 'no_show', no_show: 'no_show', noshow: 'no_show', missed: 'no_show',
  'no showed': 'no_show', 'no-showed': 'no_show',
  canceled: 'canceled', cancelled: 'canceled',
  // A RESCHEDULE IS NOT A CANCELLATION. Keaton confirmed with RepCard that a
  // rescheduled appointment KEEPS ITS external_id, so the feed updates the
  // same row and moves `appointment_at` to the new time — the appointment is
  // still going to happen. Mapping it to `canceled` (which it was, back when
  // we assumed a reschedule spawned a second record) left a live appointment
  // marked dead: it stopped counting as Ran even after it ran, until some
  // later event happened to carry a real outcome. It goes back to
  // `scheduled`. This is checked BEFORE the category fallback, so the
  // "(Not Held)" that rides along with it doesn't drag it back to canceled.
  rescheduled: 'scheduled', 're-scheduled': 'scheduled', reschedule: 'scheduled',
  'reschedule requested': 'scheduled', moved: 'scheduled',
  'canceled appointment': 'canceled', 'cancelled appointment': 'canceled',
  // RepCard's "Held" dispositions — the appointment RAN, sale or no sale.
  'signed up': 'sold',
  'not interested': 'completed', 'bad credit / not cash': 'completed',
  'follow up scheduled': 'completed', 'lost to competition': 'completed',
  'no urgency': 'completed', 'getting multiple bids': 'completed',
  // "Confirmation" dispositions say nothing about the outcome yet.
  confirmed: 'scheduled', 'not confirmed': 'scheduled',
}

// Some CRMs (RepCard) send the outcome as "<Disposition> (<Category>)" —
// "Signed Up (Held)", "No Showed (Not Held)", "Confirmed (Confirmation)".
// The category alone answers the only question we care about — did the
// appointment RUN? — so it backs up the disposition wording. That way a team
// inventing a new disposition still lands in the right lifecycle instead of
// silently falling through to 'scheduled'. "Not Held" defaults to canceled
// rather than no_show: two of its three options are cancel-ish, and pinning
// an unrecognised outcome on the customer as a no-show is the worse guess.
const CATEGORY_MAP = { held: 'completed', 'not held': 'canceled', confirmation: 'scheduled' }

// statusMap = the admin's own disposition → lifecycle overrides (Settings),
// checked before the built-in list so a team's custom wording always wins.
const normalizeStatus = (status, disposition, statusMap = {}) => {
  const raw = String(disposition ?? status ?? '').trim()
  const custom = statusMap[raw] || statusMap[raw.toLowerCase()]
  if (LEAD_STATUSES.includes(custom)) return custom
  const s = String(status || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (LEAD_STATUSES.includes(s)) return s
  const paren = raw.match(/^(.*?)\s*\(([^)]*)\)\s*$/)
  const d = (paren ? paren[1] : raw).toLowerCase().trim()
  const category = paren ? paren[2].toLowerCase().trim() : ''
  return DISPOSITION_MAP[d]
    || DISPOSITION_MAP[d.replace(/[\s-]+/g, '_')]
    || CATEGORY_MAP[category]
    || 'scheduled'
}

// Read a possibly-nested value by dot path ("data.customer.name") so a
// mapping can reach into whatever shape the CRM sends.
function atPath(obj, path) {
  if (!path) return undefined
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

// Flatten a payload to dot-path → value, so the Settings mapper can list the
// exact field names the CRM sent (capped so a huge payload can't blow up).
function flattenPayload(obj, prefix = '', out = {}, depth = 0) {
  if (depth > 4 || Object.keys(out).length > 200) return out
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenPayload(v, key, out, depth + 1)
    else out[key] = Array.isArray(v) ? `[${v.length} items]` : v
  }
  return out
}

// Admin-defined field + disposition mapping (Admin → Settings → Lead Feed).
async function loadLeadConfig() {
  try {
    const rows = await restGet('/rest/v1/app_settings?select=key,value&key=in.(lead_field_map,lead_status_map)')
    const cfg = {}
    for (const r of rows) cfg[r.key] = r.value
    return { fieldMap: cfg.lead_field_map || {}, statusMap: cfg.lead_status_map || {} }
  } catch { return { fieldMap: {}, statusMap: {} } }
}

// Remember the most recent payload so the Settings mapper can show exactly
// what the CRM sent, with real field names to pick from.
async function recordLastPayload(sample, key = 'lead_last_payload') {
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/app_settings?on_conflict=key`, {
      method: 'POST',
      headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{
        key,
        value: { at: new Date().toISOString(), fields: flattenPayload(sample), sample },
      }]),
    })
  } catch { /* diagnostics only — never fail an ingest over this */ }
}

// Resolve people by email, FALLING BACK TO NAME — shared by every CRM feed.
// A CRM identifies a rep by their login there, which is usually a personal
// address (firstname.lastname@gmail.com) — not the company email on our
// roster. So email alone matched nobody and every feed event arrived
// ownerless. Names ("Garrison Shaker") do match, and the roster is small
// enough to fetch whole. A name shared by two people resolves to NEITHER —
// no owner beats the wrong owner.
async function loadRosterIndex() {
  const profs = await restGet('/rest/v1/profiles?select=id,name,email')
  let aliases = [], userIds = {}
  try {
    const rows = await restGet('/rest/v1/app_settings?select=key,value&key=in.(roster_aliases,repcard_user_ids)')
    for (const r of rows || []) {
      if (r.key === 'roster_aliases' && Array.isArray(r.value)) aliases = r.value
      if (r.key === 'repcard_user_ids' && r.value && typeof r.value === 'object' && !Array.isArray(r.value)) userIds = r.value
    }
  } catch { /* email and name still match when the setting isn't there yet */ }
  return buildRosterIndex(profs, { aliases, userIds })
}

// (email, name, userId) → profile id, or null. Shared by the appointment
// feed and the door-knock feed so the two can't resolve a rep differently.
async function loadRosterResolver() {
  const index = await loadRosterIndex()
  return (email, name, userId) => matchRosterPerson(index, { email, name, userId })
}

// Our field ← whatever the admin mapped it to, else the same-named field.
// A mapping may name SEVERAL paths separated by spaces — their values are
// joined with a space, so a CRM that splits "first name" / "last name"
// (very common) still fills one Customer Name field.
// `defaults` = per-field candidate paths tried IN ORDER when the admin hasn't
// mapped that field — how a known CRM shape (RepCard) works out of the box.
function makePicker(fieldMap, defaults = {}) {
  return (item, field) => {
    const mapped = fieldMap[field]
    if (!mapped) {
      for (const path of [field, ...(defaults[field] || [])]) {
        const v = atPath(item, path)
        if (v !== '' && v !== undefined && v !== null) return v
      }
      return null
    }
    const parts = String(mapped).trim().split(/\s+/)
      .map(p => atPath(item, p))
      .filter(v => v !== null && v !== undefined && v !== '')
    if (!parts.length) return null
    return parts.length === 1 ? parts[0] : parts.map(String).join(' ')
  }
}

async function ingestLeads(rawBody) {
  let body
  try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad JSON body.') }
  const items = Array.isArray(body) ? body : Array.isArray(body.leads) ? body.leads : [body]
  if (!items.length) return err('No leads in the payload.')
  if (items.length > 500) return err('Too many leads in one call (max 500).')

  const { fieldMap, statusMap } = await loadLeadConfig()
  const pick = makePicker(fieldMap, LEAD_DEFAULTS)

  const resolvePerson = await loadRosterResolver()

  const rows = []
  const unmatched = []
  for (const i of items) {
    const setter = crmPerson(i, 'setter', {
      email: pick(i, 'setter_email'), name: pick(i, 'setter_name'), userId: pick(i, 'setter_user_id'),
    })
    const closer = crmPerson(i, 'closer', {
      email: pick(i, 'closer_email'), name: pick(i, 'closer_name'), userId: pick(i, 'closer_user_id'),
    })
    const setterId = resolvePerson(setter.email, setter.name, setter.userId)
    const closerId = resolvePerson(closer.email, closer.name, closer.userId)
    const setterNamed = setter.name, setterEmail = setter.email
    const closerNamed = closer.name, closerEmail = closer.email
    if ((setterEmail || setterNamed || setter.userId) && !setterId) unmatched.push(setterNamed || setterEmail || setter.userId)
    if ((closerEmail || closerNamed || closer.userId) && !closerId) unmatched.push(closerNamed || closerEmail || closer.userId)
    const extId = pick(i, 'external_id')
    // A delete event with no id cannot be matched to a row, and inserting
    // one would create a ghost appointment. Skip it.
    if (crmAppointmentDeleted(i) && (extId == null || extId === '')) continue
    const rawStatus = pick(i, 'status')
    const disposition = pick(i, 'disposition') ?? rawStatus

    // A WEBHOOK EVENT IS A PARTIAL UPDATE, NOT A FULL RECORD.
    // RepCard's event types carry different blocks — an appointment-update
    // may omit the closer, an outcome may omit the contact. Writing every
    // column unconditionally meant any absent block landed as NULL and
    // silently erased good data (real bug: setters/closers vanishing).
    // So: only send a column when this payload actually provided it;
    // anything omitted keeps its stored value.
    const row = {
      source: String(pick(i, 'source') || 'repcard'),
      external_id: extId != null ? String(extId) : null,
      raw: i,
    }
    const put = (col, v) => { if (v !== null && v !== undefined && v !== '') row[col] = v }
    put('customer_name', pick(i, 'customer_name'))
    put('address', pick(i, 'address'))
    put('phone', pick(i, 'phone'))
    put('email', pick(i, 'email'))
    put('appointment_at', pick(i, 'appointment_at'))
    // When it was BOOKED, which is the date the Set stat counts on. Distinct
    // from appointment_at (when it happens) and from our own created_at (when
    // we first saw the row, which for a status-update event is long after).
    put('set_at', pick(i, 'set_at'))
    put('office', pick(i, 'office'))
    put('notes', pick(i, 'notes'))
    // People: THE FEED CAN SET SOMEONE, NEVER UNSET SOMEONE.
    // An id is written only on a positive roster match. If the event names a
    // person we can't match, we keep the name as text but leave the existing
    // id alone; if it says nothing about them, nothing is touched. A CRM event
    // that simply omits (or fails to resolve) a rep must never blank one that
    // was already correct — clearing a person stays a deliberate admin action.
    if (setterId) row.setter_id = setterId
    if (setterNamed || setterEmail) row.setter_name = setterNamed ?? setterEmail
    if (closerId) row.closer_id = closerId
    if (closerNamed || closerEmail) row.closer_name = closerNamed ?? closerEmail
    // Deleted in RepCard: mark ignored so every metric drops it, and do not
    // also write a status. `deleted` is not one of the lead statuses, and a
    // normal outcome must not be wiped by the delete event's wording.
    // ignored is only ever set, never cleared — a later update that doesn't
    // say "deleted" leaves a human restore in place.
    if (crmAppointmentDeleted(i)) row.ignored = true
    // Same rule for the outcome: most events carry an empty disposition, and
    // writing the 'scheduled' default from those would wipe a real Sold/Ran.
    else if (disposition != null && String(disposition).trim() !== '') {
      row.status = normalizeStatus(rawStatus, disposition, statusMap)
      row.disposition = disposition
    }
    rows.push(row)
  }

  // PostgREST requires every object in a bulk upsert to have identical keys,
  // and rows now carry only the columns their event actually supplied — so
  // group by key signature and send one batch per shape.
  const batches = new Map()
  for (const r of rows) {
    const sig = Object.keys(r).sort().join(',')
    if (!batches.has(sig)) batches.set(sig, [])
    batches.get(sig).push(r)
  }
  for (const batch of batches.values()) {
    if (!batch.length) continue
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/leads?on_conflict=source,external_id`, {
      method: 'POST',
      headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(batch),
    })
    if (!resp.ok) return err(`Write failed (${resp.status}): ${(await resp.text()).slice(0, 300)}`)
  }
  return ok({
    received: rows.length,
    // Surfaced so a rep the CRM names but the roster can't place is visible
    // immediately instead of silently landing without an owner.
    unmatched_people: [...new Set(unmatched)],
  })
}

// ── Field activity feed (door knocking — migration 048) ─────────────────
// Same contract as the leads feed: admin-mapped fields (Admin → Settings →
// Field Activity Feed, `field_activity_field_map`), people resolved by email
// then name, partial updates only. Two payload shapes are accepted and both
// end up as ONE day row per rep:
//   • a DAILY SUMMARY carries a doors count (`doors_knocked`) for a day →
//     upserted on (source, rep_key, activity_date); the summary's numbers win.
//   • a PER-KNOCK EVENT carries a knock timestamp (`knock_at`) and the CRM's
//     event id → inserted into field_knocks (duplicates ignored) and the DB
//     trigger rolls it into the day row: doors +1, first/last knock min/max.
// The activity day is the ARIZONA calendar day of the timestamp (the DB does
// this for knocks; summaries send a plain date).
const FIELD_KEYS = ['field_activity_field_map']
// RepCard's door-knock event shape, seen live 2026-09-18: one contact object
// per knock — `id`, `createdAt` ("2026-09-18 23:07:45+00:00"), `user`/`owner`
// { name, email (personal — name is what matches), team }, `hasDoorKnock` /
// `verifiedDoorKnock` = 1. These paths are tried when the admin hasn't mapped
// the field, so the feed works the moment it is pointed here; an admin
// mapping always wins.
const FIELD_DEFAULTS = {
  external_id:  ['id', 'eventId', 'event_id'],
  rep_email:    ['user.email', 'owner.email', 'rep.email'],
  rep_name:     ['user.name', 'owner.name', 'rep.name', 'userName'],
  knock_at:     ['createdAt', 'created_at', 'knockedAt', 'timestamp'],
  knock_flag:   ['hasDoorKnock', 'verifiedDoorKnock', 'isDoorKnock'],
  activity_date: ['date', 'day'],
  doors_knocked: ['doors', 'doorsKnocked', 'door_knocks'],
  // no office default: RepCard's `user.location` is "Corporate Office", not a sales office
}
async function loadFieldConfig() {
  try {
    const rows = await restGet(`/rest/v1/app_settings?select=key,value&key=in.(${FIELD_KEYS.join(',')})`)
    const cfg = {}
    for (const r of rows) cfg[r.key] = r.value
    return { fieldMap: cfg.field_activity_field_map || {} }
  } catch { return { fieldMap: {} } }
}

const AZ_DAY = (ts) => {
  // 'yyyy-MM-dd' in America/Phoenix (no DST) for a timestamp — never a UTC slice.
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  const az = new Date(d.getTime() - 7 * 3600 * 1000)
  return az.toISOString().slice(0, 10)
}

async function ingestFieldActivity(rawBody) {
  let body
  try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad JSON body.') }
  const items = Array.isArray(body) ? body
    : Array.isArray(body.activity) ? body.activity
    : Array.isArray(body.knocks) ? body.knocks
    : Array.isArray(body.events) ? body.events
    : [body]
  if (!items.length) return err('No activity in the payload.')
  if (items.length > 2000) return err('Too many rows in one call (max 2000).')

  const { fieldMap } = await loadFieldConfig()
  const pick = makePicker(fieldMap, FIELD_DEFAULTS)
  const resolvePerson = await loadRosterResolver()

  const summaries = [], knocks = [], unmatched = new Set(), skipped = [], detail = []
  for (const i of items) {
    const email = pick(i, 'rep_email'), name = pick(i, 'rep_name')
    const repUserId = pick(i, 'rep_user_id') || crmPerson(i, 'setter', { email, name }).userId
    const who = name || email || '(no rep on the event)'
    // RepCard posts the same contact shape for every door interaction; only
    // events flagged as a knock count. No flag at all = trust the webhook.
    const flag = pick(i, 'knock_flag')
    if (flag !== null && ['0', 'false', 'no', 'n'].includes(String(flag).trim().toLowerCase())) {
      skipped.push('not a door knock'); detail.push({ who, did: 'skipped', why: 'not a door knock (knock flag was 0/false)' }); continue
    }
    const profileId = resolvePerson(email, name, repUserId)
    if ((email || name) && !profileId) unmatched.add(name || email)
    if (!profileId && !name && !email) { skipped.push('no rep on the event'); detail.push({ who, did: 'skipped', why: 'no rep name or email on the event' }); continue }
    const source = String(pick(i, 'source') || 'repcard')
    const office = pick(i, 'office')
    const doors = pick(i, 'doors_knocked')
    const knockAt = pick(i, 'knock_at')
    const extId = pick(i, 'external_id')

    if (doors !== null && doors !== undefined && doors !== '') {
      // Daily summary. The day is the payload's date, else the day of its
      // first knock, else today (Arizona).
      const dayRaw = pick(i, 'activity_date')
      const first = pick(i, 'first_knock_at'), last = pick(i, 'last_knock_at')
      const day = (dayRaw && /^\d{4}-\d{2}-\d{2}/.test(String(dayRaw))) ? String(dayRaw).slice(0, 10)
        : (dayRaw ? AZ_DAY(dayRaw) : null) || (first ? AZ_DAY(first) : null) || AZ_DAY(new Date().toISOString())
      const row = {
        source, activity_date: day, doors_knocked: Math.max(0, Math.round(Number(doors) || 0)),
        rep_name: name ?? email ?? null, raw: i,
      }
      const put = (col, v) => { if (v !== null && v !== undefined && v !== '') row[col] = v }
      if (profileId) row.profile_id = profileId
      put('rep_email', email ? String(email).trim().toLowerCase() : null)
      put('first_knock_at', first)
      put('last_knock_at', last)
      put('office', office)
      put('external_id', extId != null ? String(extId) : null)
      const mins = pick(i, 'field_minutes'), hrs = pick(i, 'field_hours')
      if (mins !== null && mins !== undefined && mins !== '') row.field_minutes = Math.round(Number(mins) || 0)
      else if (hrs !== null && hrs !== undefined && hrs !== '') row.field_minutes = Math.round((Number(hrs) || 0) * 60)
      summaries.push(row)
      detail.push({ who, did: 'day summary', matched: !!profileId, day, doors: row.doors_knocked })
    } else if (knockAt) {
      // Per-knock event — needs the CRM's event id so a re-fire is a no-op.
      const id = extId != null ? String(extId) : `${profileId || name || email}|${new Date(knockAt).toISOString()}`
      knocks.push({
        source, external_id: id, knock_at: knockAt,
        profile_id: profileId, rep_name: name ?? email ?? null,
        rep_email: email ? String(email).trim().toLowerCase() : null,
        office: office || null, raw: i,
      })
      detail.push({ who, did: 'knock', matched: !!profileId, day: AZ_DAY(knockAt), at: knockAt })
    } else {
      skipped.push('neither a doors count nor a knock time')
      detail.push({ who, did: 'skipped', why: 'neither a doors count nor a knock time — map Knock Time (or Doors Knocked + Date) in Settings' })
    }
  }

  // PostgREST needs identical keys within one bulk write → batch by shape.
  const byShape = (rows) => {
    const m = new Map()
    for (const r of rows) { const sig = Object.keys(r).sort().join(','); if (!m.has(sig)) m.set(sig, []); m.get(sig).push(r) }
    return [...m.values()]
  }
  for (const batch of byShape(summaries)) {
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/field_activity?on_conflict=source,rep_key,activity_date`, {
      method: 'POST',
      headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(batch),
    })
    if (!resp.ok) return err(`Write failed (${resp.status}): ${(await resp.text()).slice(0, 300)}`)
  }
  for (const batch of byShape(knocks)) {
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/field_knocks?on_conflict=source,external_id`, {
      method: 'POST',
      headers: { ...jsonHeaders, Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(batch),
    })
    if (!resp.ok) return err(`Write failed (${resp.status}): ${(await resp.text()).slice(0, 300)}`)
  }
  return ok({
    received: items.length, summaries: summaries.length, knocks: knocks.length,
    skipped: skipped.length ? [...new Set(skipped)] : [],
    unmatched_people: [...unmatched],
    detail: detail.slice(0, 20),
  })
}

// Remember what the site DID with the last webhook call (not just what it
// received) so Admin → Settings can say "1 knock recorded for Joseph Burgos"
// or "skipped: not a door knock" or the write error — the vendor's webhook
// screen never shows our response, so this is the only place to read it.
async function recordLastResult(key, result) {
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/app_settings?on_conflict=key`, {
      method: 'POST',
      headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ key, value: { at: new Date().toISOString(), ...result } }]),
    })
  } catch { /* diagnostics only */ }
}


// ── One webhook URL, two kinds of event ─────────────────────────────────────
// RepCard posts the SAME contact object for an appointment and for a door
// knock, and a vendor webhook usually points at ONE url. So both endpoints
// CLASSIFY each event and hand it to the right handler instead of trusting
// the url it arrived at:
//   • an appointment time  → the leads feed
//   • a knock flag / knock time / doors count → the field-activity feed
//   • both  → both (a knock that booked an appointment is genuinely both)
//   • neither → whichever endpoint it was sent to
// Without this, a door knock posted to /api/leads/ingest became a junk
// "Not Home" appointment and never reached the Performance page.
const TRUTHY = (v) => v !== null && v !== undefined && v !== ''
  && !['0', 'false', 'no', 'n'].includes(String(v).trim().toLowerCase())

async function routeCrmEvents(rawBody, arrivedAt) {
  let body
  try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad JSON body.') }
  const items = Array.isArray(body) ? body
    : Array.isArray(body.leads) ? body.leads
    : Array.isArray(body.activity) ? body.activity
    : Array.isArray(body.knocks) ? body.knocks
    : Array.isArray(body.events) ? body.events
    : [body]
  if (!items.length) return err('No events in the payload.')
  if (items.length > 2000) return err('Too many events in one call (max 2000).')

  const [{ fieldMap: leadMap }, { fieldMap: fldMap }] = await Promise.all([loadLeadConfig(), loadFieldConfig()])
  const lp = makePicker(leadMap), fp = makePicker(fldMap, FIELD_DEFAULTS)

  // A knock time alone is NOT a knock signal unless the admin mapped that
  // field on purpose: the default path reads RepCard's `createdAt`, which
  // every contact carries, so trusting it would turn every appointment into
  // a door knock too.
  const knockTimeIsExplicit = !!fldMap.knock_at
  const apptItems = [], knockItems = []
  for (const i of items) {
    const hasAppt = TRUTHY(lp(i, 'appointment_at'))
    const flag = fp(i, 'knock_flag')
    const hasKnock = flag !== null && flag !== undefined && flag !== ''
      ? TRUTHY(flag)                                   // an explicit flag decides it outright
      : TRUTHY(fp(i, 'doors_knocked')) || (knockTimeIsExplicit && TRUTHY(fp(i, 'knock_at')))
    if (hasAppt) apptItems.push(i)
    if (hasKnock) knockItems.push(i)
    if (!hasAppt && !hasKnock) (arrivedAt === 'field' ? knockItems : apptItems).push(i)
  }

  const leadRes  = apptItems.length  ? await ingestLeads(JSON.stringify(apptItems)) : null
  const fieldRes = knockItems.length ? await ingestFieldActivity(JSON.stringify(knockItems)) : null

  const routed = { appointments: apptItems.length, knocks: knockItems.length }
  const merged = {
    received: items.length,
    routed,
    // Field-feed figures so the Settings "Last result" box reads the same
    // whichever panel you look at.
    knocks: fieldRes?.knocks ?? 0,
    summaries: fieldRes?.summaries ?? 0,
    appointments: leadRes?.received ?? 0,
    skipped: [...new Set([...(fieldRes?.skipped || []), ...(leadRes?.skipped || [])])],
    detail: fieldRes?.detail || [],
    unmatched_people: [...new Set([...(leadRes?.unmatched_people || []), ...(fieldRes?.unmatched_people || [])])],
  }
  const failed = [leadRes, fieldRes].find(r => r && r.ok === false)
  const result = failed ? { ...failed, routed } : ok(merged)

  // Record the payload + outcome under the feed(s) that actually handled it,
  // so the right Settings panel shows it no matter which url the CRM uses.
  const jobs = []
  if (apptItems.length)  jobs.push(recordLastPayload(apptItems[0]), recordLastResult('lead_last_result', result))
  if (knockItems.length) jobs.push(recordLastPayload(knockItems[0], 'field_last_payload'), recordLastResult('field_last_result', result))
  await Promise.all(jobs)
  return result
}

// ── Deal audit — install sheet (read-only) + 7-item checklist ───────────────
// Reads the install Google Sheet with a service account (server-side only;
// never exposed to the browser), matches each deal to its booking, and persists
// the auto-check results into deal_checklist. See src/utils/dealAudit7.js.
const INSTALL_SHEET_ID = (process.env.INSTALL_SHEET_ID || '').trim()
const AUDIT_TABS = ['Jobs', 'Schedule']

let _sheetCache = { at: 0, data: null }
let _sheetInflight = null   // the one batchGet in progress, shared by every concurrent reader
let _googleToken = { token: null, exp: 0 }

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

// Service-account access token (RS256 JWT → oauth2), cached until ~1m before
// expiry. No google client library needed — Node's crypto signs the assertion.
async function googleAccessToken(signal) {
  if (_googleToken.token && Date.now() < _googleToken.exp - 60000) return _googleToken.token
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set on the site service')
  let sa
  try { sa = JSON.parse(raw) } catch { throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON') }
  if (!sa.client_email || !sa.private_key) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON missing client_email/private_key')
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  }))
  const signer = crypto.createSign('RSA-SHA256')
  signer.update(`${header}.${claim}`)
  const assertion = `${header}.${claim}.${b64url(signer.sign(sa.private_key))}`
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    ...(signal ? {signal} : {}),
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  })
  if (!resp.ok) throw new Error(`Google token failed (${resp.status}): ${(await resp.text()).slice(0, 160)}`)
  const j = await resp.json()
  _googleToken = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 }
  return _googleToken.token
}

function parseTab(rows) {
  if (!rows || rows.length < 2) return { headers: [], rows: [] }
  const headers = rows[0].map(x => String(x || '').trim())
  const out = []
  for (let r = 1; r < rows.length; r++) {
    const o = {}
    headers.forEach((h, i) => { o[h] = rows[r][i] != null ? String(rows[r][i]) : '' })
    out.push(o)
  }
  return { headers, rows: out }
}

// Both tabs in one values.batchGet, cached 60s (maxAgeMs lowers that for a caller that
// wants a fresher row). Concurrent callers share ONE in-flight request: Google allows 60
// reads a minute per service account, and the Nov 2026 install-date-sync 429s came from
// the pending reconciler forcing a separate read for every one of ~60 queued projects.
const SHEET_CACHE_MS = 60000
async function readInstallSheet({ maxAgeMs = SHEET_CACHE_MS } = {}) {
  if (_sheetCache.data && Date.now() - _sheetCache.at < Math.min(maxAgeMs, SHEET_CACHE_MS)) return _sheetCache.data
  if (_sheetInflight) return _sheetInflight
  _sheetInflight = readInstallSheetNow().finally(() => { _sheetInflight = null })
  return _sheetInflight
}
async function readInstallSheetNow() {
  if (!INSTALL_SHEET_ID) throw new Error('INSTALL_SHEET_ID is not set on the site service')
  const token = await googleAccessToken()
  const qs = AUDIT_TABS.map(t => `ranges=${encodeURIComponent(t)}`).join('&')
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${INSTALL_SHEET_ID}/values:batchGet?${qs}&majorDimension=ROWS`
  const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!resp.ok) throw new Error(`Install sheet read failed (${resp.status}): ${(await resp.text()).slice(0, 160)}`)
  const j = await resp.json()
  const byTab = {}
  for (const vr of j.valueRanges || []) {
    const tab = String(vr.range || '').split('!')[0].replace(/^'|'$/g, '')
    byTab[tab] = vr.values || []
  }
  const data = { jobs: parseTab(byTab.Jobs), schedule: parseTab(byTab.Schedule) }
  _sheetCache = { at: Date.now(), data }
  return data
}

// ── Deal audit — GoHighLevel (read-only) ────────────────────────────────────
// Item 8 (ghl_information): confirm the deal's GHL contact has the sales rep,
// install date, commission, and payment method filled in. Uses a read-only
// Private Integration token (GHL_API_TOKEN) scoped to contacts + custom fields;
// the location defaults to Turf Time's sub-account. Entirely non-fatal — any
// failure (no token, Cloudflare block, no match) just fails item 8 and leaves
// the other seven checks working.
// Two tokens, least-privilege: GHL_API_TOKEN (read-only) does every read — the
// verify side that runs on every audit — and GHL_WRITE_TOKEN (write-scoped) is
// used ONLY for the "Fill blanks" write. GHL_WRITE_TOKEN falls back to
// GHL_API_TOKEN when unset, so a single-token setup still works.
const GHL_API_TOKEN   = (process.env.GHL_API_TOKEN || '').trim()
const GHL_WRITE_TOKEN = (process.env.GHL_WRITE_TOKEN || '').trim() || GHL_API_TOKEN
// Media upload needs its OWN token: GHL scopes medias.write separately, so the
// opportunity-write token 401s on /medias. Falls back to the write token.
const GHL_MEDIA_TOKEN = (process.env.GHL_MEDIA_TOKEN || '').trim() || GHL_WRITE_TOKEN
const GHL_LOCATION_ID = (process.env.GHL_LOCATION_ID || 'lm0glrcKsZ05EcZrGS9t').trim()
// New-sale TEXT alerts need their OWN token: GHL scopes conversations
// message-send separately, so the opportunity token 401s on /conversations.
// Without this set, sale-alert texts simply don't send (everything else works).
const GHL_SMS_TOKEN = (process.env.GHL_SMS_TOKEN || '').trim()
// Who gets the new-sale text — GHL contact ids, comma-separated. Defaults to
// Tanner / Keaton / Garrison; override with SALE_ALERT_CONTACT_IDS.
// New-sale text recipients: Tanner Arnett, Keaton Shaker, Garrison Shaker (GHL
// contact ids). Nov 12 2026: the middle id had pointed at a contact GHL no longer
// knows (every send to it 400'd), so Keaton was getting no sale texts.
const SALE_ALERT_CONTACTS = (process.env.SALE_ALERT_CONTACT_IDS
  || 'OjhxskL9Tc6kE6wXPcFU,5J7WLToG7PBneC7yxxnA,tyHlLNS6nuB1BdQRe1hH')
  .split(',').map(s => s.trim()).filter(Boolean)
const GHL_BASE = 'https://services.leadconnectorhq.com'
// Known custom-field ids (fallbacks when name resolution misses them).
const GHL_KNOWN_FIELDS = { sales_rep: 'QoJSUx7z3LIeaZw6fwDb', install_date: 'IMYajaM4Jv4eOG65exQZ' }
// GHL custom-field NAMES (lowercased) that map to each thing we confirm.
const GHL_FIELD_NAMES = {
  sales_rep:      ['sales rep', 'sales representative', 'rep', 'closer'],
  install_date:   ['install date', 'installation date'],
  commission:     ['commission'],
  payment_method: ['payment method', 'payment type', 'payment'],
}
let _ghlFields = { at: 0, map: null }  // our key -> resolved field id

// GHL sits behind Cloudflare, which 1010-blocks non-browser agents — a browser
// User-Agent + the Version header are required.
function ghlHeaders(token = GHL_API_TOKEN) {
  return {
    Authorization: `Bearer ${token}`,
    Version: '2021-07-28',
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
  }
}

async function ghlGet(path) {
  const resp = await fetch(`${GHL_BASE}${path}`, { headers: ghlHeaders() })
  if (!resp.ok) throw new Error(`GHL ${resp.status}: ${(await resp.text()).slice(0, 120)}`)
  return resp.json()
}

// Resolve the 4 target fields by NAME (cached 10m) → { id, dataType }, with the
// known ids as fallbacks — so a renamed/added GHL field is picked up without a
// code change. dataType drives how a written value is formatted.
async function ghlFieldMap() {
  if (_ghlFields.map && Date.now() - _ghlFields.at < 600000) return _ghlFields.map
  const j = await ghlGet(`/locations/${GHL_LOCATION_ID}/customFields`)
  const byName = {}
  for (const f of j.customFields || []) {
    byName[String(f.name || '').trim().toLowerCase()] = {
      id: f.id, dataType: f.dataType || null,
      options: f.picklistOptions || f.options || null,   // dropdown choices, when any
    }
  }
  const map = {}
  for (const [key, names] of Object.entries(GHL_FIELD_NAMES)) {
    map[key] = names.map(n => byName[n]).find(Boolean)
      || (GHL_KNOWN_FIELDS[key] ? { id: GHL_KNOWN_FIELDS[key], dataType: null, options: null } : null)
  }
  _ghlFields = { at: Date.now(), map }
  return map
}

// GHL custom-field value → a comparable 'YYYY-MM-DD' (install date is epoch ms).
function ghlFieldToYMD(v) {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!isNaN(n) && n > 10000000000) return toYMD(new Date(n).toISOString())
  return toYMD(String(v))
}
const ghlToNumber = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isNaN(n) ? null : n }

// Match a site value to one of a dropdown field's options (exact first, then
// either-contains), returning the option's exact text or null. Options may be
// plain strings or { name|label|value } objects.
function matchGhlOption(value, options) {
  if (!options || !options.length) return null
  const optText = (o) => String(typeof o === 'string' ? o : (o.name || o.label || o.value || '')).trim()
  // Strip spaces/punctuation so "Self-Pay" matches "Self Pay",
  // "Self-Pay + Sunlight" matches "Selfpay + Sunlight", etc.
  const strip = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const want = strip(value)
  if (!want) return null
  let hit = options.find(o => strip(optText(o)) === want)
  if (!hit) hit = options.find(o => { const n = strip(optText(o)); return n && (n.includes(want) || want.includes(n)) })
  return hit ? optText(hit) : null
}

const ghlDigits = (s) => String(s || '').replace(/\D/g, '').slice(-10)
const ghlNorm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
// Customer name = the deal name up to the first dash/comma (deal names look
// like "Smith — 1 Maple Rd" / "Smith, 1 Maple Rd").
const ghlCustomerName = (deal) => String(deal.deal_name || '').split(/[—–-]|,/)[0].trim()

// Find the GHL contact for a deal: phone first (exact 10 digits), then name.
async function ghlFindContact(deal) {
  const phone = ghlDigits(deal.customer_phone)
  if (phone) {
    try {
      const j = await ghlGet(`/contacts/search/duplicate?locationId=${GHL_LOCATION_ID}&number=%2B1${phone}`)
      if (j.contact && j.contact.id) return j.contact.id
    } catch { /* fall through to a name match */ }
  }
  const name = ghlCustomerName(deal)
  if (name) {
    const j = await ghlGet(`/contacts/?locationId=${GHL_LOCATION_ID}&query=${encodeURIComponent(name)}&limit=10`)
    const want = ghlNorm(name)
    const hit = (j.contacts || []).find(c => ghlNorm(c.contactName || `${c.firstName || ''} ${c.lastName || ''}`) === want)
    if (hit) return hit.id
  }
  return null
}

const GHL_KEYS = ['install_date', 'sales_rep', 'commission', 'payment_method']

// The GHL side of item 8 for ONE deal. Never throws — returns the shape
// computeAudit() reads: the per-field GHL value, whether the field exists, and
// whether it's populated. computeAudit does the three-way compare vs site/sheet.
async function readDealGhl(deal) {
  if (!GHL_API_TOKEN) return { configured: false }
  try {
    const fields = await ghlFieldMap()
    const contactId = await ghlFindContact(deal)
    if (!contactId) return { configured: true, matched: false }
    const { contact } = await ghlGet(`/contacts/${contactId}`)
    const cf = {}
    for (const f of (contact && contact.customFields) || []) cf[f.id] = f.value
    const raw = (key) => (fields[key] ? cf[fields[key].id] : undefined)
    const present = (v) => Array.isArray(v) ? v.length > 0 : String(v ?? '').trim() !== ''
    const nm = contact && (contact.contactName || `${contact.firstName || ''} ${contact.lastName || ''}`.trim())
    const fieldExists = {}, isPresent = {}, values = {}
    for (const key of GHL_KEYS) {
      fieldExists[key] = !!fields[key]
      isPresent[key] = present(raw(key))
      values[key] = !isPresent[key] ? null
        : key === 'install_date' ? ghlFieldToYMD(raw(key))
        : key === 'commission'   ? ghlToNumber(raw(key))
        : String(raw(key)).trim()
    }
    return { configured: true, matched: true, contactId, contactName: nm || null, fieldExists, present: isPresent, values }
  } catch (e) {
    return { configured: true, error: e.message || 'request failed' }
  }
}

// "9626 W MITCHELL DR, Phoenix, AZ 85037" → { address1, city, state, postalCode }.
function parseAddress(s) {
  const parts = String(s || '').split(',').map(x => x.trim()).filter(Boolean)
  if (!parts.length) return null
  const out = { address1: parts[0] }
  if (parts[1]) out.city = parts[1]
  const m = parts.slice(2).join(' ').match(/([A-Za-z]{2})\s*(\d{5})?/)
  if (m) { out.state = m[1].toUpperCase(); if (m[2]) out.postalCode = m[2] }
  return out
}

// WRITE: fill ONLY the empty GHL fields with the site's values — never
// overwrites a value already there (a conflicting value is flagged by the
// audit, not clobbered). Fills the 4 custom fields AND the customer's phone /
// address on the contact. Needs a write-scoped token; a 401/403 says so.
async function ghlFillBlanks(deal, usersById) {
  if (!GHL_API_TOKEN) throw new Error('GHL is not connected (GHL_API_TOKEN not set).')
  const fields = await ghlFieldMap()
  const contactId = await ghlFindContact(deal)
  if (!contactId) throw new Error('No GHL contact matched this deal (by phone or name).')
  const { contact } = await ghlGet(`/contacts/${contactId}`)
  const cf = {}
  for (const f of (contact && contact.customFields) || []) cf[f.id] = f.value
  const present = (v) => Array.isArray(v) ? v.length > 0 : String(v ?? '').trim() !== ''

  const amt = dealAmounts(deal)
  const closerName = (deal.closer_id && usersById[deal.closer_id] && usersById[deal.closer_id].name)
    || (deal.setter_id && usersById[deal.setter_id] && usersById[deal.setter_id].name) || null
  const site = {
    install_date: deal.install_date || null,
    sales_rep: closerName,
    commission: amt.repCommission != null ? Math.round(amt.repCommission * 100) / 100 : null,
    payment_method: deal.payment_method || null,
  }

  const writes = []
  for (const key of GHL_KEYS) {
    const f = fields[key]
    if (!f) continue                                      // no such GHL field
    if (present(cf[f.id])) continue                       // already set — never overwrite
    if (site[key] == null || site[key] === '') continue   // nothing to write
    const dt = String(f.dataType || '').toUpperCase()
    const isSingleOpt = dt === 'SINGLE_OPTIONS' || dt === 'RADIO'
    const isMultiOpt  = dt === 'MULTIPLE_OPTIONS' || dt === 'CHECKBOX'
    let value
    // GHL DATE custom fields want a 'YYYY-MM-DD' string on write (epoch ms is
    // rejected with "Invalid Custom Field Value"), even though reads come back
    // as epoch ms. site.install_date is already 'YYYY-MM-DD'.
    if (key === 'install_date' || dt.includes('DATE')) value = String(site[key])
    else if (dt.includes('MONET') || dt.includes('NUMER') || dt === 'NUMBER') value = Number(site[key])
    else if (isSingleOpt || isMultiOpt) {
      // A dropdown/radio/checkbox only accepts one of its own options — send the
      // matching option, never a raw string (which 400s like the date did). No
      // match → skip this field rather than break the whole write.
      const opt = matchGhlOption(site[key], f.options)
      if (!opt) continue
      value = isMultiOpt ? [opt] : opt
    }
    else value = String(site[key])
    writes.push({ id: f.id, value })
  }

  // Customer info → standard contact fields (phone + address), blanks only.
  const std = {}
  if (!present(contact && contact.phone) && String(deal.customer_phone || '').trim()) {
    std.phone = String(deal.customer_phone).trim()
  }
  if (!present(contact && contact.address1) && String(deal.customer_address || '').trim()) {
    const a = parseAddress(deal.customer_address)
    if (a) Object.assign(std, a)
  }

  const count = writes.length + Object.keys(std).length
  if (!count) return { filled: 0 }
  const body = { ...std }
  if (writes.length) body.customFields = writes
  const resp = await fetch(`${GHL_BASE}/contacts/${contactId}`, {
    method: 'PUT',
    headers: { ...ghlHeaders(GHL_WRITE_TOKEN), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!resp.ok) {
    const txt = (await resp.text()).slice(0, 160)
    if (resp.status === 401 || resp.status === 403) throw new Error(`GHL write denied (${resp.status}) — the token needs the contacts.write scope. ${txt}`)
    throw new Error(`GHL write failed (${resp.status}): ${txt}`)
  }
  return { filled: count }
}

// A sheet date cell → 'YYYY-MM-DD' (date only). Handles ISO, M/D/YYYY, and a
// parseable date (resolved in Phoenix). null when unparseable/empty.
function toYMD(v) {
  const s = String(v || '').trim()
  if (!s) return null
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/)
  if (m) {
    let [, mo, d, y] = m
    if (y.length === 2) y = '20' + y
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  }
  const dt = new Date(s)
  if (!isNaN(dt.getTime())) {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(dt)
    const g = (t) => p.find(x => x.type === t).value
    return `${g('year')}-${g('month')}-${g('day')}`
  }
  return null
}

// Match ONE deal to its calendar booking (see the prompt's matching rules).
function buildBooking(deal, sheet, profiles) {
  const dealPid = String(deal.project_id || '').trim()
  if (!dealPid) return { onCalendar: false, matched: false }

  const jIx = {}
  for (const j of sheet.jobs.rows) {
    const pid = String(j['Proposal ID'] || '').trim()
    if (!pid) continue
    jIx[pid] = {
      projectId: String(j['Project ID'] || '').trim(),
      phone: String(j['Customer Phone'] || '').trim(),
      address: String(j['Install Address'] || '').trim(),
    }
  }

  const cands = []
  sheet.schedule.rows.forEach((row, i) => {
    const prop = String(row['Proposal ID'] || '').trim()
    if (!prop || prop.indexOf('CAL-') === 0) return
    const job = jIx[prop]
    const projectId = job && job.projectId ? job.projectId : prop
    if (projectId === dealPid || prop === dealPid) cands.push({ row, i, job })
  })
  if (!cands.length) return { onCalendar: false, matched: false }

  const isCancelled = (c) => String(c.row['Status'] || '').trim().toUpperCase() === 'CANCELLED'
  const live = cands.filter(c => !isCancelled(c))
  // Most recent non-cancelled wins (later sheet row = more recent); if all are
  // cancelled, treat as not on the calendar.
  if (!live.length) return { onCalendar: false, matched: true, allCancelled: true }
  const win = live.reduce((a, b) => (b.i >= a.i ? b : a))

  const row = win.row
  const lead = String(row['Lead Source'] || '').trim()
  const closerName = cleanRep(row['Sales Rep'])
  const setterName = parseSetterName(lead) || closerName
  const setterP = resolvePerson(setterName, profiles)
  const closerP = resolvePerson(closerName, profiles)
  return {
    onCalendar: true,
    matched: true,
    installDate: toYMD(row['Install Date']),
    status: String(row['Status'] || '').trim(),
    leadSourceRaw: lead || null,
    saleType: saleTypeFromLead(lead),
    setterName, closerName,
    setterId: setterP ? setterP.id : null,
    closerId: closerP ? closerP.id : null,
    setterResolved: !!setterP,
    closerResolved: !!closerP,
    payment: String(row['Payment'] || '').trim() || null,
    customerPhone: win.job ? win.job.phone : '',
    customerAddress: win.job ? win.job.address : '',
  }
}

// Authenticate + authorize the caller as an admin OR Keaton (same rule as the
// /audit page). Returns the caller profile, or throws a message string.
async function verifyAuditor(body) {
  if (!body.token) throw new Error('Not signed in')
  const meResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${body.token}` },
  })
  if (!meResp.ok) throw new Error('Session invalid — sign in again')
  const authId = (await meResp.json()).id
  const caller = (await restGet(`/rest/v1/profiles?select=id,name,email,role,is_admin,active&auth_id=eq.${authId}`))[0]
  const isKeaton = caller && (String(caller.email || '').toLowerCase() === 'keaton@turftime.com' || caller.name === 'Keaton Shaker')
  if (!caller || caller.active === false || !(caller.role === 'admin' || caller.is_admin === true || isKeaton)) {
    throw new Error('Admins (or Keaton) only')
  }
  return caller
}

async function auditDataStart() {
  try {
    const r = await restGet(`/rest/v1/app_settings?select=value&key=eq.data_start_date`)
    const v = r[0] && r[0].value
    return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '2026-06-01'
  } catch { return '2026-06-01' }
}

// Run the audit for ONE deal (deal object already loaded), with the shared
// sheet + roster. Persists auto items, backfills contact info, flips the deal
// to Deal Reviewed when all items are checked. Returns the per-item result.
async function auditOneDeal(deal, sheet, profiles, usersById, callerId, autoFill = false) {
  const booking = buildBooking(deal, sheet, profiles)

  // Item 5 backfill: fill empty contact fields from the Jobs tab, never
  // overwrite a non-empty value. Informational only.
  if (booking.matched) {
    const patch = {}
    if (!String(deal.customer_phone || '').trim() && booking.customerPhone) patch.customer_phone = booking.customerPhone
    if (!String(deal.customer_address || '').trim() && booking.customerAddress) patch.customer_address = booking.customerAddress
    if (Object.keys(patch).length) {
      await restPatch(`/rest/v1/deals?id=eq.${deal.id}`, patch)
      Object.assign(deal, patch)
    }
  }

  // Item 8 (GHL) — read-only, non-fatal; failures just fail that one item.
  let ghl = await readDealGhl(deal)
  // Auto-fill: when asked (the queue + per-deal re-run), push the site's values
  // into the empty GHL fields automatically — no button click. Fills blanks
  // only, never overwrites a conflict, and is non-fatal (a write failure just
  // leaves the field blank + the manual "Fill blanks" button). Re-read after a
  // successful write so the row reflects what GHL now holds.
  if (autoFill && ghl.matched && GHL_WRITE_TOKEN) {
    const blanks = GHL_KEYS.some(k => ghl.fieldExists?.[k] && !ghl.present?.[k])
    if (blanks) {
      try { const r = await ghlFillBlanks(deal, usersById); if (r.filled > 0) ghl = await readDealGhl(deal) }
      catch { /* non-fatal — manual fill stays available */ }
    }
  }
  const { items } = computeAudit(deal, booking, usersById, ghl)

  // Existing checklist rows for this deal.
  const existing = {}
  for (const row of await restGet(`/rest/v1/deal_checklist?select=item_key,checked,source,note&deal_id=eq.${deal.id}`)) {
    existing[row.item_key] = row
  }

  // Persist AUTO items only — manual items are never touched by the audit.
  for (const it of items) {
    if (it.manual) continue
    const want = !!it.pass
    const prev = existing[it.key]
    if (prev && prev.source === 'audit' && prev.checked === want && (prev.note || null) === (it.reason || null)) continue
    await restWrite('POST', '/rest/v1/deal_checklist?on_conflict=deal_id,item_key',
      { deal_id: deal.id, item_key: it.key, checked: want, source: 'audit', checked_by: null, checked_at: new Date().toISOString(), note: it.reason || null },
      'resolution=merge-duplicates,return=minimal')
    await restWrite('POST', '/rest/v1/deal_checklist_history',
      { deal_id: deal.id, item_key: it.key, checked: want, source: 'audit', checked_by: null, note: it.reason || null }, 'return=minimal')
    existing[it.key] = { item_key: it.key, checked: want, source: 'audit', note: it.reason || null }
  }

  // Current checked state per item: auto items follow the computed pass; manual
  // items follow the stored row.
  const result = items.map(it => ({
    key: it.key, label: it.label, manual: it.manual,
    pass: it.manual ? null : !!it.pass,
    checked: it.manual ? !!(existing[it.key] && existing[it.key].checked) : !!it.pass,
    reason: it.reason || null,
    fix: it.fix || null,
  }))
  const doneCount = result.filter(r => r.checked).length
  const allChecked = doneCount === AUDIT_ITEM_KEYS.length

  // All items checked → Deal Reviewed + gold check, in one write. Never auto-revert.
  if (allChecked && (deal.status !== 'Deal Reviewed' || deal.commission_verified !== true)) {
    await restPatch(`/rest/v1/deals?id=eq.${deal.id}`, { status: 'Deal Reviewed', commission_verified: true })
    deal.status = 'Deal Reviewed'; deal.commission_verified = true
  }

  return {
    deal_id: deal.id, deal_name: deal.deal_name,
    done: doneCount, total: AUDIT_ITEM_KEYS.length,
    reviewed: allChecked, on_calendar: !!booking.onCalendar,
    items: result,
  }
}

async function loadRosterForAudit() {
  const profiles = await restGet('/rest/v1/profiles?select=id,name')
  const usersById = {}
  profiles.forEach(p => { usersById[p.id] = p })
  return { profiles, usersById }
}

const DEAL_COLS = 'id,deal_name,project_id,status,sale_date,install_date,pay_date,baseline_revenue,job_price,office,payment_method,setter_id,closer_id,manager_id,director_id,vp_id,setter_split_pct,manager_override_pct,director_override_pct,vp_override_pct,manager_to_rep_pct,director_to_rep_pct,vp_to_rep_pct,setter_amount,closer_amount,manager_amount,director_amount,vp_amount,deduction_amount,deduction_paid_by,deduction_split_pct,financed_amount,dealer_fee_pct,override_exclusions,bonus_company,bonus_manager,bonus_director,bonus_vp,bonus_recipient,bonus_split_pct,commission_verified,change_alert,customer_phone,customer_address,hidden'

async function handleAuditDeal(rawBody) {
  if (!SUPABASE_URL || !SERVICE_KEY) return err('Audit is not configured — SUPABASE_SERVICE_KEY is missing on the site service.')
  let body; try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad request body.') }
  let caller; try { caller = await verifyAuditor(body) } catch (e) { return err(e.message) }
  if (!body.deal_id) return err('Missing deal_id')
  const deal = (await restGet(`/rest/v1/deals?select=${DEAL_COLS}&id=eq.${body.deal_id}`))[0]
  if (!deal) return err('Deal not found')
  let sheet; try { sheet = await readInstallSheet() } catch (e) { return err(e.message) }
  const { profiles, usersById } = await loadRosterForAudit()
  return ok({ audit: await auditOneDeal(deal, sheet, profiles, usersById, caller.id, true) })
}

async function handleAuditQueue(rawBody) {
  if (!SUPABASE_URL || !SERVICE_KEY) return err('Audit is not configured — SUPABASE_SERVICE_KEY is missing on the site service.')
  let body; try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad request body.') }
  let caller; try { caller = await verifyAuditor(body) } catch (e) { return err(e.message) }
  let sheet; try { sheet = await readInstallSheet() } catch (e) { return err(e.message) }
  const { profiles, usersById } = await loadRosterForAudit()
  const cutoff = await auditDataStart()
  // The queue is EXACTLY the frontend's Deals → Needs review set: fetch all
  // deals and filter with the shared dealNeedsReview() (same rule, same
  // data-start-date + dealMissingInfo conditions, canceled/hidden excluded).
  const all = await restGet(`/rest/v1/deals?select=${DEAL_COLS}&order=sale_date.desc`)
  const deals = all.filter(d => dealNeedsReview(d, cutoff))
  const audits = []
  for (const d of deals) {
    try { audits.push(await auditOneDeal(d, sheet, profiles, usersById, caller.id, true)) }
    catch (e) { audits.push({ deal_id: d.id, deal_name: d.deal_name, error: e.message }) }
  }
  return ok({ count: audits.length, audits })
}

async function handleAuditCheck(rawBody) {
  if (!SUPABASE_URL || !SERVICE_KEY) return err('Audit is not configured — SUPABASE_SERVICE_KEY is missing on the site service.')
  let body; try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad request body.') }
  let caller; try { caller = await verifyAuditor(body) } catch (e) { return err(e.message) }
  const { deal_id, item_key } = body
  if (!deal_id || !item_key) return err('Missing deal_id or item_key')
  if (!MANUAL_ITEM_KEYS.includes(item_key)) return err('Only manual items can be toggled by hand.')
  const checked = body.checked === true
  await restWrite('POST', '/rest/v1/deal_checklist?on_conflict=deal_id,item_key',
    { deal_id, item_key, checked, source: 'manual', checked_by: caller.id, checked_at: new Date().toISOString(), note: body.note || null },
    'resolution=merge-duplicates,return=minimal')
  await restWrite('POST', '/rest/v1/deal_checklist_history',
    { deal_id, item_key, checked, source: 'manual', checked_by: caller.id, note: body.note || null }, 'return=minimal')
  // Re-run the full audit so auto items are fresh and the deal flips to
  // Reviewed if this was the last box. Never auto-reverts a reviewed deal.
  const deal = (await restGet(`/rest/v1/deals?select=${DEAL_COLS}&id=eq.${deal_id}`))[0]
  if (!deal) return err('Deal not found')
  let sheet; try { sheet = await readInstallSheet() } catch (e) { return err(e.message) }
  const { profiles, usersById } = await loadRosterForAudit()
  return ok({ audit: await auditOneDeal(deal, sheet, profiles, usersById, caller.id) })
}

// Fill the empty GHL fields for ONE deal from the site's values, then re-audit.
async function handleGhlFill(rawBody) {
  if (!SUPABASE_URL || !SERVICE_KEY) return err('Audit is not configured — SUPABASE_SERVICE_KEY is missing on the site service.')
  let body; try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad request body.') }
  let caller; try { caller = await verifyAuditor(body) } catch (e) { return err(e.message) }
  if (!body.deal_id) return err('Missing deal_id')
  const deal = (await restGet(`/rest/v1/deals?select=${DEAL_COLS}&id=eq.${body.deal_id}`))[0]
  if (!deal) return err('Deal not found')
  const { profiles, usersById } = await loadRosterForAudit()
  let fill; try { fill = await ghlFillBlanks(deal, usersById) } catch (e) { return err(e.message) }
  let sheet; try { sheet = await readInstallSheet() } catch (e) { return err(e.message) }
  return ok({ filled: fill.filled, audit: await auditOneDeal(deal, sheet, profiles, usersById, caller.id) })
}

// Admin/Keaton discovery: the location's custom fields + which ones we resolved
// to install date / sales rep / commission / payment. Used to confirm the
// mapping once the token is live (no secret ever leaves the server).
async function handleGhlFields(rawBody) {
  let body; try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad request body.') }
  try { await verifyAuditor(body) } catch (e) { return err(e.message) }
  if (!GHL_API_TOKEN) return err('GHL_API_TOKEN is not set on the site service.')
  try {
    const j = await ghlGet(`/locations/${GHL_LOCATION_ID}/customFields`)
    const fields = (j.customFields || []).map(f => ({ name: f.name, id: f.id, dataType: f.dataType }))
    return ok({ resolved: await ghlFieldMap(), fields })
  } catch (e) { return err(e.message) }
}

// ── RepCard leaderboard (door knocks + appointments) ────────────────────────
// RepCard tallies every pin a rep drops onto its D2D leaderboard; its public
// API returns those per-rep totals for any date range. We read that board so
// the Home card shows the SAME door numbers reps see inside RepCard. The
// /customers API and the knock WEBHOOK only expose pins attached to a saved
// contact card, so both badly undercount (Charlie read 3 of 33 one week); the
// leaderboard is the only source that reconciles. Entirely non-fatal: no token
// → { configured: false } and the card simply hides its door metrics.
const REPCARD_API_TOKEN   = (process.env.REPCARD_API_TOKEN || '').trim()
const REPCARD_API_BASE    = (process.env.REPCARD_API_BASE_URL || 'https://app.repcard.com/api/').replace(/\/*$/, '/')
const REPCARD_LEADERBOARD = (process.env.REPCARD_LEADERBOARD_NAME || 'D2D Leaderboard').trim()
const _rcCache = new Map()            // `${from}|${to}` -> { at, rows }
const RC_TTL = 10 * 60 * 1000         // 10 min — every rep loads the same board

// RepCard sits behind the same Cloudflare posture as GHL; a browser User-Agent
// avoids the 1010 bot block.
function repcardHeaders() {
  return {
    'x-api-key': REPCARD_API_TOKEN,
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
  }
}

// Per-rep rows of the D2D board for [from,to] (YYYY-MM-DD): each is
// { item_id, name, doors, appts, ran, sold, knockDays }. Metrics are resolved
// by the board's own short_name → mapped_field map (DK/APPT/RAN/SALE/DKD), so a
// renamed stat column fails soft instead of reading a stale field name.
async function repcardLeaderboard(from, to) {
  if (!REPCARD_API_TOKEN) return { configured: false, rows: [] }
  const key = `${from}|${to}`
  const hit = _rcCache.get(key)
  if (hit && Date.now() - hit.at < RC_TTL) return { configured: true, cached: true, rows: hit.rows }

  const url = `${REPCARD_API_BASE}leaderboards?from_date=${encodeURIComponent(from)}&to_date=${encodeURIComponent(to)}`
  const resp = await fetch(url, { headers: repcardHeaders() })
  if (!resp.ok) throw new Error(`RepCard ${resp.status}: ${(await resp.text()).slice(0, 120)}`)
  const body = await resp.json()

  const boards = Array.isArray(body?.result) ? body.result : []
  const board = boards.find(b => String(b?.leaderboard_name || '').trim().toLowerCase() === REPCARD_LEADERBOARD.toLowerCase()) || boards[0]
  const headers = board?.stats?.headers || []
  const fieldFor = (short) => headers.find(h => String(h?.short_name || '').toUpperCase() === short)?.mapped_field || null
  const fDK = fieldFor('DK'), fAPPT = fieldFor('APPT'), fRAN = fieldFor('RAN'), fSALE = fieldFor('SALE'), fDKD = fieldFor('DKD')
  const num = (v) => { const n = Number(v); return isNaN(n) ? 0 : n }

  const rows = (board?.stats?.stats || [])
    .filter(r => r && r.item_type !== 'team' && r.item_type !== 'office' && String(r.item_title || '').trim())
    .map(r => ({
      item_id: r.item_id,
      name: String(r.item_title || '').trim(),
      doors: fDK ? num(r[fDK]) : 0,
      appts: fAPPT ? num(r[fAPPT]) : 0,
      ran: fRAN ? num(r[fRAN]) : 0,
      sold: fSALE ? num(r[fSALE]) : 0,
      knockDays: fDKD ? num(r[fDKD]) : 0,
    }))
  _rcCache.set(key, { at: Date.now(), rows })
  return { configured: true, rows }
}

// ============================================================================
// ArcSite → site → GHL native integration (replaces the Zapier ArcSite→GHL zap)
// ----------------------------------------------------------------------------
// ArcSite POSTs `proposal.status_changed` here when a proposal is committed. We
// verify the signature, fetch full detail from ArcSite's API, and upsert the
// GHL contact + opportunity keyed by ArcSite's project_id (stable across change
// orders, so a re-fire UPDATES the same opportunity instead of duplicating).
//
// Routing: a deal CLOSED by an estimator (Rhett/Ronnie/Josh) goes to the Inside
// Sales (Estimators) pipeline; everyone else to Outside Sales. Field sources:
// price/PDF/line-items from ArcSite; baseline/install/payment/setter/closer/
// commission from the dashboard deal (which the sheet sync already populated).
// Estimator deals have no dashboard deal (outside-sales only) and no commission
// (salaried) — their setter/closer come from the ArcSite sales rep.
// Non-fatal everywhere: anything missing (no token, no deal yet, a GHL error)
// is logged and the call still 200s so ArcSite does not retry forever.
// ============================================================================
const ARCSITE_API_TOKEN      = (process.env.ARCSITE_API_TOKEN || '').trim()
const ARCSITE_API_BASE       = (process.env.ARCSITE_API_BASE || 'https://api.arcsite.com/v1').replace(/\/+$/, '')
const ARCSITE_WEBHOOK_SECRET = (process.env.ARCSITE_WEBHOOK_SECRET || '').trim()
// Statuses that mean "a real deal exists" (lower-cased, punctuation-insensitive).
// A committed proposal. The webhook sends API-style status CODES (APPROVED,
// APPROVED_ON_DEVICE, ESIGNED, SIGNED_ON_DEVICE, …), NOT the UI labels
// ("Approved Online"), so match on the key words rather than an exact list —
// any "approved"/"signed"/"esigned", excluding pending/draft/expired/paid/void.
function arcCommitted(status) {
  const n = arcNorm(status)
  if (!n) return false
  if (/pending|draft|expired|void|cancel|reject|paid/.test(n)) return false
  return /approv|sign/.test(n)
}
// Inside-sales estimators → Estimators pipeline. Name tokens, admin-overridable.
const ARC_ESTIMATORS = (process.env.ARCSITE_ESTIMATOR_NAMES || 'rhett,ronnie,josh')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean)

// GHL opportunity custom-field ids (Turf Time location). Resolved live by name
// too (ghlOppFields) so a renamed field still works; these are the fallback.
const GHL_OPP_FIELD_IDS = {
  project_id: 'OEpWsIX1eOfXHqrSI273', price: 'dScpoYWZbeghBsAMBR4o',
  baseline: 'rI6UeVz5CTQcXsssBqIm', install_date: 'j3gHe7eeXd2yfujzpln8',
  payment_method: 'IpcldbuGsu2HeNCZeZYl', commission: 'P5PdaF8CnR4ru4Xru3UA',
  setter: 'u3sMxbOvn2jHK53XrAu0', closer: 'q2AwMVrGnqaLTeosTpd7',
  sales_rep: 'mVfmImqXyOUQacAOAX5K', markup: 'Vi6FxBjJ1iVcSPEH8tFE',
}
const GHL_CHANGE_ORDER_PRICE = '7V3m3DhffrhMuOurTQ0N'   // "Change Order Price" (MONETORY)
const GHL_PIPELINES = {
  outside:   { id: (process.env.GHL_OUTSIDE_PIPELINE_ID   || 'EWGmXwXP63Da5eBMNiDU').trim(), closed: (process.env.GHL_OUTSIDE_CLOSED_STAGE   || '7f686159-9e37-4ffb-9311-3f10106cf250').trim(), changeOrder: (process.env.GHL_OUTSIDE_CO_STAGE   || '7ee61ae8-7b86-4300-bdf7-d7a0fa4d8471').trim() },
  estimator: { id: (process.env.GHL_ESTIMATOR_PIPELINE_ID || 'jfhZWICxnmISGllte9Rv').trim(), closed: (process.env.GHL_ESTIMATOR_CLOSED_STAGE || '72a74bdf-a2ab-4412-89b0-52142a1e8c0b').trim(), changeOrder: (process.env.GHL_ESTIMATOR_CO_STAGE || 'be9cde80-5545-477c-8e27-706a529ac952').trim() },
}

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'
async function arcGet(path) {
  const resp = await fetch(`${ARCSITE_API_BASE}${path}`, { headers: { Authorization: `Bearer ${ARCSITE_API_TOKEN}`, Accept: 'application/json', 'User-Agent': BROWSER_UA } })
  if (!resp.ok) throw new Error(`ArcSite ${resp.status}: ${(await resp.text()).slice(0, 120)}`)
  return resp.json()
}
const arcNorm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()
const isEstimatorRep = (name) => { const n = arcNorm(name); return !!n && ARC_ESTIMATORS.some(e => n.includes(e)) }

// Opportunity custom-field definitions (id → {dataType, options}), cached 10m,
// so dropdown writes send a real option and date/money writes are typed right.
let _ghlOppFields = { at: 0, byId: null }
async function ghlOppFields() {
  if (_ghlOppFields.byId && Date.now() - _ghlOppFields.at < 600000) return _ghlOppFields.byId
  const byId = {}
  try {
    const j = await ghlGet(`/locations/${GHL_LOCATION_ID}/customFields?model=opportunity`)
    for (const f of (j.customFields || [])) byId[f.id] = { dataType: f.dataType, options: f.options || [], name: f.name }
  } catch { /* fall back to untyped writes */ }
  _ghlOppFields = { at: Date.now(), byId }
  return byId
}
// Format one opportunity custom-field write by its GHL data type.
function oppFieldWrite(fieldId, rawValue, defs) {
  if (rawValue == null || rawValue === '') return null
  const dt = String((defs[fieldId] || {}).dataType || '').toUpperCase()
  const opts = (defs[fieldId] || {}).options || []
  if (dt.includes('DATE')) { const d = toYMD(rawValue); return d ? { id: fieldId, field_value: d } : null }
  if (dt.includes('MONET') || dt.includes('NUMER') || dt === 'NUMBER') { const n = Number(rawValue); return isNaN(n) ? null : { id: fieldId, field_value: n } }
  if (dt === 'MULTIPLE_OPTIONS' || dt === 'CHECKBOX') {
    // Payment Method combos arrive as "Self Pay + Goodleap" (and the calendar's
    // order can differ from GHL's), so split on + / , / & and match EACH part to
    // an option — order-independent, multi-select friendly.
    const parts = String(rawValue).split(/\s*[+,]\s*/).map(s => s.trim()).filter(Boolean)
    const matched = []
    for (const part of parts) { const m = matchGhlOption(part, opts); if (m && !matched.includes(m)) matched.push(m) }
    if (!matched.length) { const m = matchGhlOption(rawValue, opts); if (m) matched.push(m) }   // whole string as one option
    return matched.length ? { id: fieldId, field_value: matched } : null
  }
  if (dt === 'SINGLE_OPTIONS' || dt === 'RADIO') {
    const opt = matchGhlOption(rawValue, opts); return opt ? { id: fieldId, field_value: opt } : null
  }
  return { id: fieldId, field_value: String(rawValue) }
}

// GHL contact upsert (dedupes by email/phone — one contact per person).
async function ghlUpsertContact(person) {
  const body = { locationId: GHL_LOCATION_ID }
  if (person.name) body.name = person.name
  if (person.phone) body.phone = person.phone
  if (person.email) body.email = person.email
  if (person.address1) body.address1 = person.address1
  if (person.city) body.city = person.city
  if (person.state) body.state = person.state
  if (person.postalCode) body.postalCode = person.postalCode
  const resp = await fetch(`${GHL_BASE}/contacts/upsert`, {
    method: 'POST', headers: { ...ghlHeaders(GHL_WRITE_TOKEN), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!resp.ok) throw new Error(`GHL contact upsert ${resp.status}: ${(await resp.text()).slice(0, 140)}`)
  const j = await resp.json()
  return (j.contact && j.contact.id) || j.id || null
}
const oppProjectId = (opp) => {
  for (const c of (opp.customFields || [])) if (c.id === GHL_OPP_FIELD_IDS.project_id) return String(c.fieldValueString || c.fieldValue || c.value || '').trim()
  return ''
}
// A custom field's raw value on an opportunity (search/GET shapes differ).
const oppFieldVal = (opp, fieldId) => {
  for (const c of (opp.customFields || [])) if (c.id === fieldId) return c.fieldValueString ?? c.fieldValueNumber ?? c.fieldValue ?? c.value ?? null
  return null
}
async function ghlCreateOpp(body) {
  const resp = await fetch(`${GHL_BASE}/opportunities/`, {
    method: 'POST', headers: { ...ghlHeaders(GHL_WRITE_TOKEN), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!resp.ok) throw new Error(`GHL opp create ${resp.status}: ${(await resp.text()).slice(0, 140)}`)
  const j = await resp.json(); return (j.opportunity && j.opportunity.id) || j.id || null
}
async function ghlUpdateOpp(id, body) {
  if (arcSkippedOpp(id)) throw new Error(`opportunity ${id} is excluded by ARC_AUDIT_SKIP_OPPS — nothing written`)
  const resp = await fetch(`${GHL_BASE}/opportunities/${id}`, {
    method: 'PUT', headers: { ...ghlHeaders(GHL_WRITE_TOKEN), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!resp.ok) throw new Error(`GHL opp update ${resp.status}: ${(await resp.text()).slice(0, 140)}`)
  return true
}

// Resolve a rep name → GHL user id, for the opportunity owner (assignedTo).
// Exact normalized full name first, then a UNIQUE first-name match; cached 10m.
let _ghlUsers = { at: 0, byName: null }
async function ghlUserIdByName(name) {
  if (!name) return null
  if (!_ghlUsers.byName || Date.now() - _ghlUsers.at > 600000) {
    const byName = {}
    try {
      const j = await ghlGet(`/users/?locationId=${GHL_LOCATION_ID}`)
      for (const u of (j.users || [])) {
        const nm = (u.name || `${u.firstName || ''} ${u.lastName || ''}`).trim()
        if (nm) byName[ghlNorm(nm)] = u.id
      }
    } catch { /* leave owner unset if users can't be read */ }
    _ghlUsers = { at: Date.now(), byName }
  }
  const want = ghlNorm(name)
  if (_ghlUsers.byName[want]) return _ghlUsers.byName[want]
  const first = want.split(' ')[0]
  const hits = Object.entries(_ghlUsers.byName).filter(([n]) => n.startsWith(want + ' ') || n.split(' ')[0] === first)
  return hits.length === 1 ? hits[0][1] : null
}

const GHL_PDF_FIELD = 'uluDL3vxcRVmeHSqpaj4'   // "Contract / PDF" (FILE_UPLOAD)
// Download the ArcSite PDF (its CDN link expires) and re-host it in GHL so the
// Contract/PDF field holds a permanent file. Needs the token's medias.write
// scope; a 401 here means that scope is missing. Returns the hosted URL.
// ── Is this ArcSite PDF the SIGNED render? SignNow stamps a signing timestamp
// ("2026-10-14 09:52 PM UTC") beside the signature line on every signed render
// (147/147 checked Oct 29); the pre-signature render has none. Oct 29 finding:
// 26 live-webhook uploads from Oct 10–16 were the UNSIGNED render even though
// the webhook ran 1–8 min AFTER the stamp time — ArcSite's pdf_url lags the
// signing. So a contract is hosted only once the stamp is present; otherwise it
// is queued and re-fetched by arcPdfPendingTick until it is, with a timeout and
// a visible failure list. `null` = text could not be read (never assumed
// unsigned — a signature could be an image), reported as unverified.
const ARC_SIGN_STAMP = /\d{4}-\d{2}-\d{2} \d{2}:\d{2} (AM|PM) UTC/
// This used to call require('pdf-parse') directly. pdf-parse is CommonJS and
// this file is ESM ("type": "module"), so that threw ReferenceError on EVERY
// call and the catch below turned each one into PDF_UNVERIFIABLE — it never
// worked once. The Nov 6 audit read "checked 187, ok 163, gaps 24, fixed 0,
// failed 24" with all 24 failing on an unreadable render while the PDFs were
// fine: four of them parse to 4,000+ characters with the stamp present.
// lib/parse-signed-pdf.mjs is the adapter that already solved this for the
// revision-evidence reader, and it also copies the buffer — bundled PDF.js
// ignores byteOffset on a pooled Node Buffer, which is exactly what
// Buffer.from(await res.arrayBuffer()) hands us.
//
// Why the reason is kept: without it a broken dependency, an expired link and
// a scanned image are one indistinguishable "text unreadable", which is what
// hid this for ten days.
let pdfUnreadable = null
async function pdfSigned(buf) {
  pdfUnreadable = null
  // A 200 that is not a PDF — an expired ArcSite link, a login page — must not
  // be reported as a render whose TEXT could not be read. ghlHostPdf checks
  // only dl.ok, so this is where that arrives.
  if (!Buffer.isBuffer(buf) || buf.length < 5 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    const head = Buffer.isBuffer(buf) ? JSON.stringify(buf.subarray(0, 24).toString('latin1')) : typeof buf
    pdfUnreadable = `the download is not a PDF (${Buffer.isBuffer(buf) ? buf.length + ' bytes' : 'no buffer'}, starts ${head})`
    return null
  }
  try {
    const text = await parseSignedPdfText(buf, { max: 4 })
    if (!text || text.trim().length < 50) {
      pdfUnreadable = `only ${text ? text.trim().length : 0} characters of text in the first 4 pages — a scanned or image-only render`
      return null
    }
    return ARC_SIGN_STAMP.test(text)
  } catch (e) {
    pdfUnreadable = (e && e.message) || String(e)
    return null
  }
}
const PDF_UNSIGNED = 'PDF_UNSIGNED', PDF_UNVERIFIABLE = 'PDF_UNVERIFIABLE'
// `detail` carries WHY, never the code — isPdfErr matches on code/message, so
// putting the reason in the message would break every one of those checks.
const pdfErr = (code, detail) => { const e = new Error(code); e.code = code; if (detail) e.detail = detail; return e }
const isPdfErr = (e, code) => !!e && (e.code === code || e.message === code)
// requireSigned: 'strict' (default) throws PDF_UNSIGNED for an unsigned render and
// PDF_UNVERIFIABLE when the text cannot be read — the caller must then decide, and
// an unverifiable copy is NEVER reported as verified signed (Jarvis, Oct 29).
// false = host whatever was fetched (callers use it only to label 'unverified').
async function ghlHostPdf(pdfUrl, name, { requireSigned = true } = {}) {
  const dl = await fetch(pdfUrl)
  if (!dl.ok) throw new Error(`pdf download ${dl.status}`)
  const buf = Buffer.from(await dl.arrayBuffer())
  if (requireSigned) {
    const signed = await pdfSigned(buf)
    if (signed === false) throw pdfErr(PDF_UNSIGNED)
    if (signed === null) throw pdfErr(PDF_UNVERIFIABLE, pdfUnreadable)
  }
  const form = new FormData()
  form.append('file', new Blob([buf], { type: 'application/pdf' }), name)
  form.append('hosted', 'false')
  form.append('name', name)
  form.append('locationId', GHL_LOCATION_ID)
  const resp = await fetch(`${GHL_BASE}/medias/upload-file`, { method: 'POST', headers: ghlHeaders(GHL_MEDIA_TOKEN), body: form })
  if (!resp.ok) throw new Error(`medias upload ${resp.status}: ${(await resp.text()).slice(0, 120)}`)
  const j = await resp.json()
  return j.url || j.fileUrl || (j.file && j.file.url) || j.link || null
}

// ── Signed-PDF retry queue (app_settings.arcsite_pdf_pending). A contract whose
// ArcSite render is not yet signed is parked here; every 10 min it is re-fetched
// and, once the signing stamp is present, hosted and APPENDED to the opp's
// Contract/PDF field (never clearing). After ARC_PDF_RETRY_HOURS it moves to
// arcsite_pdf_failures — the visible flag (GET /api/arcsite/pdf-pending, the
// daily contract audit, arcLog). Document only: no value/stage/contact/calendar.
const ARC_PDF_PENDING_KEY = 'arcsite_pdf_pending', ARC_PDF_FAIL_KEY = 'arcsite_pdf_failures'
const ARC_PDF_RETRY_HOURS = Number(process.env.ARC_PDF_RETRY_HOURS || 24)
async function arcPdfPendingRead(key = ARC_PDF_PENDING_KEY) {
  const rows = await restGet(`/rest/v1/app_settings?key=eq.${key}&select=value`).catch(() => [])
  const v = rows && rows[0] && rows[0].value
  return Array.isArray(v) ? v : []
}
async function arcPdfPendingWrite(list, key = ARC_PDF_PENDING_KEY) {
  await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key, value: list.slice(-500) }, 'resolution=merge-duplicates')
}
async function arcPdfPendingAdd(entry) {
  if (!SUPABASE_URL || !SERVICE_KEY || !entry || !entry.oppId || !entry.pdfUrl) return
  try {
    const list = await arcPdfPendingRead()
    const k = `${entry.oppId}|${entry.proposalId || entry.pdfUrl}`
    if (list.some(x => `${x.oppId}|${x.proposalId || x.pdfUrl}` === k)) return
    list.push({ ...entry, since: new Date().toISOString(), tries: 0 })
    await arcPdfPendingWrite(list)
  } catch { /* best-effort */ }
}
let _arcPdfTickRunning = false
async function arcPdfPendingTick() {
  if (_arcPdfTickRunning || !SUPABASE_URL || !SERVICE_KEY) return
  _arcPdfTickRunning = true
  try {
    const list = await arcPdfPendingRead()
    if (!list.length) return
    const keep = [], failures = []
    for (const e of list) {
      try {
        const url = await ghlHostPdf(e.pdfUrl, e.name)   // throws PDF_UNSIGNED while the render is still unsigned
        if (!url) throw new Error('upload returned no url')
        await ghlUpdateOpp(e.oppId, { customFields: [{ id: GHL_PDF_FIELD, field_value: url }] })
        await arcLog({ ok: true, via: 'pdf_retry', action: 'signed_pdf_attached', project_id: e.projectId, opportunity_id: e.oppId, customer: e.customer, proposal: e.proposalId, tries: (e.tries || 0) + 1, waited_min: Math.round((Date.now() - new Date(e.since)) / 60000) })
      } catch (err) {
        const ageH = (Date.now() - new Date(e.since)) / 36e5
        const unsigned = isPdfErr(err, PDF_UNSIGNED)
        if (isPdfErr(err, PDF_UNVERIFIABLE)) {
          // Unreadable text is not "signed": park it in the failure list as
          // UNVERIFIED so a human looks, instead of hosting it as verified.
          failures.push({ ...e, tries: (e.tries || 0) + 1, failed_at: new Date().toISOString(), reason: `signature could not be verified: ${err.detail || 'reason not recorded'} (not hosted)` })
        } else if (ageH >= ARC_PDF_RETRY_HOURS) failures.push({ ...e, tries: (e.tries || 0) + 1, failed_at: new Date().toISOString(), reason: unsigned ? `signed render never became available in ${ARC_PDF_RETRY_HOURS}h` : (err.message || 'error') })
        else keep.push({ ...e, tries: (e.tries || 0) + 1, last_error: unsigned ? 'still unsigned' : (err.message || 'error') })
      }
    }
    await arcPdfPendingWrite(keep)
    if (failures.length) {
      const prev = await arcPdfPendingRead(ARC_PDF_FAIL_KEY)
      await arcPdfPendingWrite([...prev, ...failures].slice(-200), ARC_PDF_FAIL_KEY)
      await arcLog({ ok: false, via: 'pdf_retry', action: 'signed_pdf_timeout', failures: failures.map(f => ({ customer: f.customer, project_id: f.projectId, proposal: f.proposalId, reason: f.reason })) })
    }
  } finally { _arcPdfTickRunning = false }
}

// Pull the dashboard deal (sheet-synced) + rep names for the money/people fields
// that live on OUR side, keyed by project_id. Null when no deal exists yet.
async function dealForProject(projectId) {
  if (!SUPABASE_URL || !SERVICE_KEY) return null
  const rows = await restGet(`/rest/v1/deals?project_id=eq.${encodeURIComponent(projectId)}&select=*&limit=1`).catch(() => [])
  const deal = Array.isArray(rows) ? rows[0] : null
  if (!deal) return null
  const ids = [deal.setter_id, deal.closer_id].filter(Boolean)
  let byId = {}
  if (ids.length) {
    const profs = await restGet(`/rest/v1/profiles?id=in.(${ids.join(',')})&select=id,name`).catch(() => [])
    for (const p of (profs || [])) byId[p.id] = p.name
  }
  const amt = dealAmounts(deal)
  return {
    deal,
    setter: deal.setter_id ? (byId[deal.setter_id] || null) : null,
    closer: deal.closer_id ? (byId[deal.closer_id] || null) : null,
    commission: amt.repCommission != null ? Math.round(amt.repCommission * 100) / 100 : null,
  }
}

// The Jobs-tab row for a project (the ArcSite "sold" sheet), keyed by Project
// ID. Source of truth for baseline, job price and commission across ALL reps —
// including estimators, who have no dashboard deal. Columns are matched by
// header keyword so a column move doesn't break it. Fails soft to null (sheet
// not reachable, or the row not written yet — it lands a few seconds after the
// sale). Parenthesised negatives like "($1,356.73)" parse as -1356.73.
const SHEET_FRESH_MS = 30000   // "fresh" = reuse the cache only while it is under 30s old
async function jobRowForProject(projectId, { fresh = false, data = undefined } = {}) {
  if (data === undefined) { try { data = await readInstallSheet({ maxAgeMs: fresh ? SHEET_FRESH_MS : SHEET_CACHE_MS }) } catch { return null } }
  const jobs = data && data.jobs
  if (!jobs || !jobs.headers || !jobs.headers.length) return null
  const h = (re) => jobs.headers.find(x => re.test(String(x).toLowerCase()))
  const pidH = h(/project\s*id/)
  if (!pidH) return null
  const want = String(projectId).trim()
  const row = jobs.rows.find(r => String(r[pidH] || '').trim() === want)
  if (!row) return null
  const num = (v) => {
    if (v == null || String(v).trim() === '') return null
    const s = String(v).trim(), neg = /^\(.*\)$/.test(s) || s.trim().startsWith('-')
    const n = Number(s.replace(/[^0-9.]/g, ''))
    return isNaN(n) ? null : (neg ? -n : n)
  }
  const baseH = h(/baseline/)
  // jobPrice = Approved Total: the customer's FULL job price, the figure the
  // signed contract, GHL value/Price and the PM calendar all carry. Pre-Tax Sale
  // is kept separately — it is the base Mark Up is derived from (Pre-Tax −
  // Baseline, never the tax-inclusive total). Commission is the sheet's own
  // Commission column, never recalculated here. (Oct 29: reading Pre-Tax as the
  // price held every change order on a taxed job as "disputed".)
  const priceH = h(/approved\s*total/) || h(/pre.?tax\s*sale/)
  const pretaxH = h(/pre.?tax\s*sale/)
  const commH = jobs.headers.find(x => /commission/.test(String(x).toLowerCase()) && !String(x).includes('%'))
  const baseline = baseH ? num(row[baseH]) : null, jobPrice = priceH ? num(row[priceH]) : null
  const pretax = pretaxH ? num(row[pretaxH]) : jobPrice
  return {
    baseline, jobPrice, pretax,
    markup:     pretax != null && baseline != null ? Math.round((pretax - baseline) * 100) / 100 : null,
    commission: commH  ? num(row[commH])  : null,
  }
}
// Every APPROVED Jobs-tab row for a project, newest first, with its Proposal ID
// — one row per signing, which is what the add-on rule needs (see arcSheetTotal).
async function jobRowsForProject(projectId) {
  let data
  try { data = await readInstallSheet() } catch { return [] }
  const jobs = data && data.jobs
  if (!jobs || !jobs.headers || !jobs.headers.length) return []
  const h = (re) => jobs.headers.find(x => re.test(String(x).toLowerCase()))
  const pidH = h(/project\s*id/), propH = h(/proposal\s*id/), statusH = h(/^status$/), priceH = h(/approved\s*total/) || h(/pre.?tax\s*sale/)
  if (!pidH || !propH || !priceH) return []
  const want = String(projectId).trim()
  const num = (v) => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).replace(/[^0-9.]/g, '')); return isNaN(n) ? null : n }
  return jobs.rows
    .filter(r => String(r[pidH] || '').trim() === want && (!statusH || /approved/i.test(String(r[statusH] || ''))))
    .map(r => ({ proposalId: String(r[propH] || '').trim(), jobPrice: num(r[priceH]) }))
}

// The LATE-arriving field values for an opp, re-pulled from their live sources:
// baseline/markup/commission from the Jobs sheet (lands seconds after the sale)
// and install_date/payment_method from the dashboard deal, which the Schedule
// sync fills from the INSTALL CALENDAR — usually a while after the sale. Only
// non-null values are returned; commission stays blank for salaried estimators.
async function arcLateValues(projectId, estimator, { sheet = undefined } = {}) {
  const [job, enriched] = await Promise.all([
    (sheet === undefined ? jobRowForProject(projectId, { fresh: true }) : jobRowForProject(projectId, { data: sheet })).catch(() => null),
    estimator ? Promise.resolve(null) : dealForProject(projectId).catch(() => null),
  ])
  const deal = enriched && enriched.deal
  const out = {}
  if (job) {
    if (job.baseline != null) out.baseline = job.baseline
    if (job.markup != null) out.markup = job.markup
    if (!estimator && job.commission != null) out.commission = job.commission
  }
  if (deal) {
    if (deal.payment_method) out.payment_method = deal.payment_method
  }
  // Install date: the SCHEDULE TAB (authoritative, exact by Project ID) wins;
  // the dashboard deal's date is only the fallback — it may be gold-check
  // frozen and must never overwrite a reschedule (Oct 29).
  if (ARC_INSTALL_SYNC_WRITES) {
    const sched = await arcScheduleDateForProject(projectId)
    if (sched.state === 'live') out.install_date = sched.date
    else out.install_date_hold = `schedule ${sched.state}${sched.error ? ': ' + sched.error : ''} — Install Date not written (no fallback to the dashboard deal)`
  } else if (deal && deal.install_date) out.install_date = deal.install_date   // pre-switch behaviour, unchanged
  // Setter/closer also live on the dashboard deal and used to be set ONLY at
  // webhook time — so a deal that landed late lost them. Back-fill them here.
  if (enriched) {
    if (enriched.setter) out.setter = enriched.setter
    if (enriched.closer) out.closer = enriched.closer
  }
  return out
}

// Reconciliation queue. Two jobs, both needed because the webhook fires before
// the data is ready:
//   1. HARDENING — if applying the custom fields right after creating the opp
//      failed (a transient GHL/Cloudflare blip left a blank opp, as happened to
//      Jalyn Robbins), re-apply the FULL field set (`baseFields`) so nothing is
//      lost.
//   2. LATE FIELDS — keep pulling the sheet money and the install-calendar
//      fields (install_date, payment_method) and patch them on as they land.
// Retries every 45s for ~30 min (MAX_TRIES), long enough for an install to be
// put on the calendar "shortly after" the sale. Writes only values that have
// CHANGED since last time, so it doesn't hammer GHL.
const ARC_ENRICH_MAX_TRIES = 40
const _arcEnrich = new Map()   // oppId -> { projectId, estimator, baseFields, needBase, alert, tries, wrote, alerted }
let _arcEnrichTimer = null
function arcEnrichQueue(oppId, projectId, estimator, { baseFields = null, needBase = false, alert = null } = {}) {
  if (!oppId || !projectId) return
  _arcEnrich.set(oppId, { projectId, estimator, baseFields, needBase, alert, tries: 0, wrote: {}, alerted: false })
  if (!_arcEnrichTimer) {
    _arcEnrichTimer = setInterval(arcEnrichSweep, 45000)
    _arcEnrichTimer.unref?.()   // don't keep the process alive just for the sweep
  }
}
async function arcEnrichSweep() {
  if (!_arcEnrich.size) return
  const sheet = await readInstallSheet({ maxAgeMs: SHEET_FRESH_MS }).catch(() => null)   // one read for the whole sweep
  for (const [oppId, item] of [..._arcEnrich]) {
    item.tries++
    try {
      // 1. Restore the full field set once, if the initial apply failed.
      if (item.needBase && item.baseFields && item.baseFields.length) {
        await ghlUpdateOpp(oppId, { customFields: item.baseFields })
        item.needBase = false
      }
      // 2. Patch on whatever late values have shown up since last tick.
      const vals = await arcLateValues(item.projectId, item.estimator, { sheet })
      const defs = await ghlOppFields()
      const toWrite = []
      for (const [k, v] of Object.entries(vals)) {
        if (item.wrote[k] === v) continue           // already pushed this value
        const w = oppFieldWrite(GHL_OPP_FIELD_IDS[k], v, defs)
        if (w) { toWrite.push(w); item.wrote[k] = v }
      }
      if (toWrite.length) await ghlUpdateOpp(oppId, { customFields: toWrite })

      // Send the deferred new-sale text as soon as the money (baseline) is known.
      if (item.alert && !item.alerted && vals.baseline != null) {
        await sendSaleAlert(item.projectId, { ...item.alert, baseline: vals.baseline, markup: vals.markup ?? null })
        item.alerted = true
      }

      // Done when the money AND (for outside sales) the calendar fields are in.
      const moneyDone = vals.baseline != null
      const schedDone = item.estimator || (vals.install_date != null && vals.payment_method != null)
      if (moneyDone && schedDone && !item.needBase) _arcEnrich.delete(oppId)
    } catch { /* transient — try again next tick */ }

    if (_arcEnrich.has(oppId) && item.tries >= ARC_ENRICH_MAX_TRIES) {
      // Gave up waiting on the calendar — never leave a new sale untexted.
      if (item.alert && !item.alerted) {
        const vals = await arcLateValues(item.projectId, item.estimator).catch(() => ({}))
        try { await sendSaleAlert(item.projectId, { ...item.alert, baseline: vals.baseline ?? null, markup: vals.markup ?? null }) } catch {}
      }
      _arcEnrich.delete(oppId)
    }
  }
  if (!_arcEnrich.size && _arcEnrichTimer) { clearInterval(_arcEnrichTimer); _arcEnrichTimer = null }
}

// ── Durable reconciliation (survives redeploys + long calendar lag) ─────────
// The in-memory sweep above only runs ~30 min and is wiped by a redeploy, so
// install_date / payment_method (put on the install calendar hours or days
// later) and setter/closer (when the deal lands late) could be missed for good.
// This persists the still-incomplete opps in app_settings and re-fills them on
// a 5-minute timer, using the stored oppId so no contact lookup is needed.
const ARC_PENDING_KEY = 'arcsite_pending'
const ARC_PENDING_MAX_DAYS = 21
async function arcPendingRead() {
  if (!SUPABASE_URL || !SERVICE_KEY) return {}
  const rows = await restGet(`/rest/v1/app_settings?key=eq.${ARC_PENDING_KEY}&select=value`).catch(() => [])
  return (Array.isArray(rows) && rows[0] && rows[0].value) || {}
}
async function arcPendingWrite(map) {
  if (!SUPABASE_URL || !SERVICE_KEY) return
  await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`,
    { key: ARC_PENDING_KEY, value: map }, 'resolution=merge-duplicates').catch(() => {})
}
async function arcPendingAdd(projectId, oppId, estimator) {
  if (!oppId || !projectId || !SUPABASE_URL || !SERVICE_KEY) return
  try {
    const map = await arcPendingRead()
    const prev = map[projectId] || {}
    map[projectId] = { oppId, estimator: !!estimator, firstAt: prev.firstAt || Date.now(), wrote: prev.wrote || {} }
    await arcPendingWrite(map)
  } catch { /* best-effort */ }
}
async function arcPendingReconcile() {
  let map
  try { map = await arcPendingRead() } catch { return }
  if (!map || !Object.keys(map).length) return
  const now = Date.now()
  let changed = false, defs = null
  const sheet = await readInstallSheet({ maxAgeMs: SHEET_FRESH_MS }).catch(() => null)   // ONE read for the whole pass, never one per project
  for (const [projectId, e] of Object.entries(map)) {
    try {
      if (!e || !e.oppId) { delete map[projectId]; changed = true; continue }
      const est = !!e.estimator
      const wrote = e.wrote || {}
      const vals = await arcLateValues(projectId, est, { sheet }).catch(() => ({}))
      const toWrite = []
      for (const [k, v] of Object.entries(vals)) {
        if (wrote[k] === v) continue
        if (!defs) defs = await ghlOppFields()
        const w = oppFieldWrite(GHL_OPP_FIELD_IDS[k], v, defs)
        if (w) { toWrite.push(w); wrote[k] = v }
      }
      if (toWrite.length) { await ghlUpdateOpp(e.oppId, { customFields: toWrite }); e.wrote = wrote; changed = true }
      // Done when the money is in and (for outside sales) the install-calendar
      // fields are too; setter/closer are filled opportunistically above.
      const complete = wrote.baseline != null && (est || (wrote.install_date != null && wrote.payment_method != null))
      if (complete || now - (e.firstAt || now) > ARC_PENDING_MAX_DAYS * 864e5) { delete map[projectId]; changed = true }
    } catch { /* keep for next tick */ }
  }
  if (changed) await arcPendingWrite(map)
}

// ── Value reconcile sweep ───────────────────────────────────────────────────
// Safety net for a committed proposal ArcSite never delivered a webhook for (or
// that failed): a CHANGE ORDER whose new signed total never reached the opp, or
// a brand-new sale missed entirely. Polls ArcSite's recently-approved proposals
// and, for any whose signed total doesn't match the GHL opportunity's value — or
// that has no opp yet — REPROCESSES the project through the same real mapping the
// webhook runs, so the change-order stage move, the PDF append and the new-sale
// text all apply exactly as they would have. A persistent "confirmed total" map
// (app_settings.arcsite_value_seen) keeps steady state nearly free: a project is
// looked up in GHL only when its ArcSite total changed or was never confirmed.
const ARC_VALUE_SEEN_KEY = 'arcsite_value_seen'
const ARC_VALUE_PAGES = Number(process.env.ARC_VALUE_PAGES || 4)         // recent proposal pages to scan (×20)
const ARC_VALUE_MAX_PROJECTS = Number(process.env.ARC_VALUE_MAX || 40)   // GHL lookups to spend per tick
const ARC_VALUE_SEEN_CAP = 1000                                          // keep the seen map bounded

async function arcValueSeenRead() {
  if (!SUPABASE_URL || !SERVICE_KEY) return {}
  const rows = await restGet(`/rest/v1/app_settings?key=eq.${ARC_VALUE_SEEN_KEY}&select=value`).catch(() => [])
  return (Array.isArray(rows) && rows[0] && rows[0].value) || {}
}
async function arcValueSeenWrite(map) {
  if (!SUPABASE_URL || !SERVICE_KEY) return
  await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`,
    { key: ARC_VALUE_SEEN_KEY, value: map }, 'resolution=merge-duplicates').catch(() => {})
}
// Location-wide Project ID search. A short contact query is not a complete
// answer: the sweep used to treat "not on the contacts this search reached"
// as "no opportunity" and create one. A failed or unfinished scan throws so
// the caller cannot create. A finished scan with no exact Project ID returns
// null. The raw opportunity is returned when the id is present anywhere.
const ARC_SALE_KEY = /^arcsite_(opp_create|sale_alert)(_evt)?_\d{6,24}(_[a-f0-9]{24})?$/
let _arcOppScanCache = { at: 0, scan: null }

async function arcSettingsRead(key) {
  if (!SUPABASE_URL || !SERVICE_KEY || !ARC_SALE_KEY.test(key)) return { ok: false, value: null }
  try {
    const rows = await restGet(`/rest/v1/app_settings?key=eq.${encodeURIComponent(key)}&select=key,value`)
    if (!Array.isArray(rows)) return { ok: false, value: null }
    return { ok: true, value: rows[0]?.value ?? null }
  } catch { return { ok: false, value: null } }
}
async function arcSettingsInsert(rows) {
  if (!SUPABASE_URL || !SERVICE_KEY || !Array.isArray(rows) || !rows.length) return { ok: false }
  if (rows.some(row => !row || !ARC_SALE_KEY.test(row.key) || !row.value || typeof row.value !== 'object')) return { ok: false }
  try {
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/app_settings`, {
      method: 'POST',
      headers: { ...jsonHeaders, Prefer: 'return=representation' },
      body: JSON.stringify(rows),
    })
    if (resp.status === 409) return { ok: false, conflict: true }
    if (!resp.ok) return { ok: false }
    const body = await resp.json().catch(() => null)
    if (!Array.isArray(body) || body.length !== rows.length) return { ok: false }
    return { ok: true, rows: body }
  } catch { return { ok: false } }
}
async function arcSettingsCas(key, fromState, value) {
  if (!ARC_SALE_KEY.test(key) || !['intent', 'uncertain', 'failed'].includes(fromState)) return { ok: false }
  if (!SUPABASE_URL || !SERVICE_KEY) return { ok: false }
  try {
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/app_settings?key=eq.${encodeURIComponent(key)}&value->>state=eq.${encodeURIComponent(fromState)}`, {
      method: 'PATCH',
      headers: { ...jsonHeaders, Prefer: 'return=representation' },
      body: JSON.stringify({ value }),
    })
    if (!resp.ok) return { ok: false }
    const body = await resp.json().catch(() => null)
    if (!Array.isArray(body) || body.length !== 1 || body[0].key !== key) return { ok: false }
    return { ok: true, value: body[0].value }
  } catch { return { ok: false } }
}
const arcSaleLedger = createSaleLedger({ read: arcSettingsRead, insert: arcSettingsInsert, patch: arcSettingsCas })

function scanProjectMatches(scan, projectId) {
  const list = scan?.byProject?.get(String(projectId)) || []
  return Array.isArray(list) ? list : []
}
async function arcScanLocation({ stopAtProjectId = null } = {}) {
  const cached = _arcOppScanCache
  if (cached.scan?.complete && Date.now() - cached.at < 20000) return cached.scan
  const scan = await scanLocationOpportunities({
    get: ghlGet, locationId: GHL_LOCATION_ID, origin: GHL_BASE, projectIdOf: oppProjectId,
    limit: 100, maxPages: 300, stopAtProjectId,
  })
  if (scan.complete) { _arcOppScanCache = { at: Date.now(), scan }; _arcScanHealth = { failingSince: null, reason: null, alerted: false } }
  else if (scan.status !== 'ambiguous' && !_arcScanHealth.failingSince) _arcScanHealth = { failingSince: Date.now(), reason: scan.reason || scan.status || 'incomplete', alerted: false }
  return scan
}
// Every new sale waits on this lookup. When it keeps failing, no sale reaches
// GHL and no sale text goes out, silently (Dec 4-5 2026: two days, six sales).
// After ARC_SCAN_ALARM_MIN of continuous failure, text the sale-alert team once
// per outage. In memory: a restart starts the clock again, which is fine.
let _arcScanHealth = { failingSince: null, reason: null, alerted: false }
const ARC_SCAN_ALARM_MIN = Number(process.env.ARC_SCAN_ALARM_MIN || 60)
async function arcScanOutageCheck({ now = Date.now(), send = ghlSendSms } = {}) {
  const h = _arcScanHealth
  if (!h.failingSince || h.alerted || now - h.failingSince < ARC_SCAN_ALARM_MIN * 60000) return { alarmed: false }
  if (!GHL_SMS_TOKEN || !SALE_ALERT_CONTACTS.length) return { alarmed: false, skipped: 'not configured' }
  h.alerted = true
  const mins = Math.round((now - h.failingSince) / 60000)
  const text = `Turf Time: new sales are NOT reaching GHL. The opportunity lookup has failed for ${mins} min (${String(h.reason).slice(0, 80)}). No sale texts will go out until it recovers.`
  let sent = 0
  for (const cid of SALE_ALERT_CONTACTS) { try { await send(cid, text); sent++ } catch { /* best effort */ } }
  return { alarmed: true, sent, text }
}
function arcSaleBlocked(projectId, action, extra = {}) {
  return {
    ok: action === 'held', action, project_id: projectId, fields_ok: false, alert: 'not_sent',
    opportunity_created: false, created: false, ...extra,
  }
}
async function arcOppForProposal(p) {
  const pid = String(p.project_id || '').trim()
  if (!pid) return null
  const scan = await arcScanLocation()
  const matches = scanProjectMatches(scan, pid)
  if (matches.length > 1 || scan.status === 'ambiguous') {
    const error = new Error('opportunity lookup is ambiguous')
    error.code = 'ambiguous'
    throw error
  }
  if (!scan.complete) {
    const error = new Error('opportunity lookup did not finish')
    error.code = scan.status || 'incomplete'
    throw error
  }
  return matches.length === 1 ? matches[0].raw : null
}
// ── Change orders: the targeted path ─────────────────────────────────────────
// A 2nd/3rd/… signed proposal on a Project ID. The live webhook handles it in
// arcsiteToGhl; everything below is for the SAFETY NET (a webhook ArcSite never
// sent) and the manual endpoint, and it deliberately does NOT run the full
// reprocess: that re-maps every field, re-assigns the owner and sets the stage
// to Closed — which knocked Jacob Smith's opp back from Ready For Install. This
// touches only what a change order means: the contracts, the value + stage,
// the contact's New Price, and the install calendar.
const GHL_CONTACT_NEW_PRICE_FIELD = 'X6s8Kc6QVEVyzSIISktA'   // contact "New Price" — the install calendar's 6h sync reads it FIRST
const GHL_CONTACT_JOB_PRICE_FIELD = 'gz5Xoix8Sd37hUbrvQuQ'   // contact "Job Price" — follows the change order too (per Garrison)
const GHL_CONTACT_INSTALL_DATE_FIELD = (process.env.GHL_CONTACT_INSTALL_DATE_FIELD || 'IMYajaM4Jv4eOG65exQZ').trim()   // contact "Install Date"
const GHL_CONTACT_CONTRACT_FIELD = (process.env.GHL_CONTACT_CONTRACT_FIELD || 'BxSAZYBEeT5iBI67CfVW').trim()   // contact contract file — the install calendar's 6h sync imports contracts from HERE
// The contact's contract field holds GHL documents keyed by uuid ({meta,url}),
// or an array, or a bare url. Deleted ones excluded.
function contactContractEntries(contact) {
  for (const c of ((contact && contact.customFields) || [])) {
    if (c.id !== GHL_CONTACT_CONTRACT_FIELD) continue
    let v = c.value ?? c.fieldValue ?? c.fieldValueFiles ?? null
    if (typeof v === 'string') v = v.trim() ? [v] : []
    if (v && !Array.isArray(v) && typeof v === 'object') v = Object.values(v)
    // A URL written through the API is stored by GHL as a bare STRING (no
    // document, no size); a document uploaded in GHL is an object with meta.
    // Both count as a file on the contact; only the object form has a size.
    return (Array.isArray(v) ? v : []).map(x => typeof x === 'string' ? { url: x } : x)
      .filter(x => x && !x.deleted && (x.url || (x.meta && (x.meta.url || x.meta.originalUrl))))
      .map(x => ({ url: x.url || x.meta.url || x.meta.originalUrl, name: (x.meta && (x.meta.originalname || x.meta.name || x.meta.filename)) || String(x.url || '').split('/').pop() || 'contract.pdf', size: (x.meta && Number(x.meta.size) > 0) ? Number(x.meta.size) : null }))
  }
  return []
}
const contactFieldNumber = (contact, id) => { const f = ((contact && contact.customFields) || []).find(x => x.id === id); const n = f ? Number(f.value ?? f.fieldValue) : NaN; return Number.isFinite(n) ? Math.round(n * 100) / 100 : null }
// The CONTACT follows the sale (Garrison, Nov 20 2026 — Jonathan Kim: one
// contact, a $6,200 deal in September, a $13,896.13 deal in November; the
// contact kept September's Job Price, Install Date and contract, and a GHL
// workflow copied that stale Job Price onto the new opportunity). New Price,
// Job Price, Install Date and the contract (appended, never cleared) are
// written whenever a sale or change order lands on a contact. Best-effort.
async function arcRefreshContactSale({ contactId, total = null, installDate = null, contractUrl = null }) {
  if (!contactId) return { ok: false, error: 'no contact' }
  if (arcSkippedContact(contactId)) return { ok: false, error: 'excluded by ARC_AUDIT_SKIP_CONTACTS' }
  const fields = []
  if (total != null) fields.push({ id: GHL_CONTACT_NEW_PRICE_FIELD, value: total }, { id: GHL_CONTACT_JOB_PRICE_FIELD, value: total })
  if (installDate && /^\d{4}-\d{2}-\d{2}$/.test(String(installDate))) fields.push({ id: GHL_CONTACT_INSTALL_DATE_FIELD, value: String(installDate) })
  // The contact's contract field is NOT written through the API any more.
  // GHL stores a URL written this way as a bare string — not a document with
  // a size — which the install calendar's import ignores; and re-writing the
  // field turns the documents already there into strings (Nov 21 2026 run:
  // 226 contacts). Contracts on the contact stay a human/GHL upload; the audit
  // only reports them. The opp's Contract/PDF field remains the system's copy.
  const contract = contractUrl ? 'not written (GHL stores API-written URLs as plain strings; the opp field carries the contract)' : 'unchanged'
  if (!fields.length) return { ok: true, set: [], contract }
  try { await ghlContactSetFields(contactId, fields); return { ok: true, set: fields.map(f => f.id), contract } }
  catch (e) { return { ok: false, error: e.message || 'contact update failed', contract } }
}
const CALENDAR_SYNC_URL = (process.env.CALENDAR_SYNC_URL || '').replace(/\/+$/, '')
const CALENDAR_SYNC_SECRET = (process.env.CALENDAR_SYNC_SECRET || '').trim()
const arcUsd = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// Money agreement tolerance. The AI sheet's formulas round differently from
// ArcSite by a cent (first sheet check: Soe Reh $11,262.52 vs $11,262.53), and
// no real change order is under a dollar — so anything within $1 is "the same".
const ARC_MONEY_TOL = 1
const arcSame = (a, b) => a != null && b != null && Math.abs(Number(a) - Number(b)) <= ARC_MONEY_TOL

// The contract files currently on an opp's Contract/PDF field (search and GET
// shapes differ; contact-style values are keyed objects). Deleted ones excluded.
function oppContractEntries(opp) {
  for (const c of (opp.customFields || [])) {
    if (c.id !== GHL_PDF_FIELD) continue
    let v = c.fieldValueFiles ?? c.fieldValue ?? c.fieldValueArray ?? c.value ?? null
    if (typeof v === 'string') v = v.trim() ? [{ url: v }] : []
    if (v && !Array.isArray(v) && typeof v === 'object') v = Object.values(v)
    return (Array.isArray(v) ? v : [])
      .filter(x => x && !x.deleted && (x.url || (x.meta && x.meta.url)))
      .map(x => ({ url: x.url || x.meta.url, name: (x.meta && (x.meta.originalname || x.meta.name)) || 'contract.pdf', size: (x.meta && Number(x.meta.size) > 0) ? Number(x.meta.size) : null }))
  }
  return []
}

// Every SIGNED contract ArcSite holds for a project — committed proposals with
// a proposal-level (signed) pdf — oldest first, so the newest contract is last.
async function arcSignedContracts(projectId, { strict = false } = {}) {
  // strict: an ArcSite failure (429 rate limit, 5xx) is thrown, never read as
  // "no signed proposals" — the daily audit of Nov 20 2026 checked 14 of 368
  // jobs during a rate limit and reported itself clean.
  const get = path => strict ? arcGet(path) : arcGet(path).catch(() => null)
  const refs = (await get(`/proposals?project_id=${projectId}&per_page=20`)) || []
  const list = Array.isArray(refs) ? refs : []
  // ArcSite HIDES a signed proposal from the per-project list once a change-order
  // draft is made from it: the draft takes its place and names it in
  // initial_proposal_id. Fetch every such parent directly, so an unsigned draft
  // never makes the signed original look unsigned (Quinn Macdonald, Nov 23 2026:
  // the audit read "2 proposals, none approved" and cleared his contact prices).
  const seen = new Set(list.map(p => String(p.proposal_id || '')))
  const hidden = []
  for (const pr of list) {
    const parent = String(pr.initial_proposal_id || pr.parent_proposal_id || '').trim()
    if (!parent || seen.has(parent)) continue
    seen.add(parent)
    const full = await get(`/proposals/${parent}`)
    if (full) hidden.push(full)
  }
  const out = []
  // the list is newest-first; a hidden parent is older than the draft that replaced it
  for (const pr of [...list, ...hidden]) {
    const full = pr.proposal_options ? pr : await get(`/proposals/${pr.proposal_id}`)
    if (full && arcCommitted(full.status) && full.pdf_url) {
      out.push({ proposal_id: String(full.proposal_id || ''), document_number: full.document_number || null, pdf_url: full.pdf_url, total: Number(full.total) || null,
        drawing_id: (full.approved_option && full.approved_option.drawing_id) || (((full.proposal_options || [])[0] || {}).drawing_id) || null })
    }
  }
  return out.reverse()
}
// The job's value from those contracts (lib/arcsite-job-value): same drawing
// re-signed → newest wins; a small extra drawing → an ADD-ON, a separate job that
// is never summed in (Garrison, Nov 23 2026). ARC_ADDON_MAX_SHARE = the share of
// the main contract below which another drawing counts as an add-on (default 0.5).
const ARC_ADDON_MAX_SHARE = Number(process.env.ARC_ADDON_MAX_SHARE || 0.5)
// Opportunities on a manual hold (Garrison, Nov 19 2026: Anna Lee). No path
// here may change their value, stage, contracts, contact price or calendar
// job: not the sale path, the change-order path, the daily audit or the value
// sweep. Released by editing ARC_VALUE_HOLD_OPPS (comma-separated opp ids).
// "Closed" in GHL means the deal was WON, not that the job is done (Garrison,
// Nov 20 2026), so a Closed-stage opportunity is still audited when it is the
// only one on its Project ID. Only when a LIVE opportunity shares the Project
// ID is the Closed-stage one treated as the handed-off copy: it is not counted
// as a duplicate and the live one is audited instead (Doug & Melissa Brown,
// David Yeskin: an Inside Sales copy in Closed beside the Outside Sales job).
const ARC_CLOSED_STAGES = new Set([GHL_PIPELINES.outside.closed, GHL_PIPELINES.estimator.closed].filter(Boolean))
const arcClosedStage = opp => !!(opp && ARC_CLOSED_STAGES.has(String(opp.pipelineStageId || '')))
// GHL has no cancelled STAGE in either pipeline (Nov 21 2026): a booking cancelled on
// the Schedule tab sets the opp STATUS to abandoned, unless a stage id is configured.
const ARC_CANCELLED_STAGE_ID = (process.env.ARC_CANCELLED_STAGE_ID || '').trim() || null
// The commission site's first deal (Garrison, Nov 21 2026): a job sold before this day never gets a deal created by the audit.
// Per-person amounts the site stores on a deal; they win over the computed split, so
// any write that changes job price or baseline clears them (as the site's Apply does).
const DEAL_STORED_AMOUNTS = ['setter_amount', 'closer_amount', 'manager_amount', 'director_amount', 'vp_amount']
const DEAL_AUDIT_COLS = ['id', 'deal_name', 'project_id', 'job_price', 'baseline_revenue', 'status', ...DEAL_STORED_AMOUNTS].join(',')
const ARC_SITE_FIRST_DEAL_DAY = (process.env.ARC_SITE_FIRST_DEAL_DAY || '2026-03-02').trim()
// Stage names for the audit's logs and reports (ids only where this file knows them).
const ARC_STAGE_NAMES = { [GHL_PIPELINES.outside.closed]: 'Closed', [GHL_PIPELINES.estimator.closed]: 'Closed', [GHL_PIPELINES.outside.changeOrder]: 'Change Order', [GHL_PIPELINES.estimator.changeOrder]: 'Change Order',
  '72691282-63f0-451b-9e38-a244dc9d3678': 'Deal Reviewed', 'c3f66652-edf5-49bf-8c24-1c10a2860da7': 'Deal Reviewed', '6f59c233-4ac0-4fbf-a0bc-9fc6b1e2b0fb': 'Ready For Install', '4335186c-102f-4d63-99d0-ea6d474b7649': 'Ready for Install',
  '930d83c6-7fd2-42cf-acbe-5d5bf2d25cfa': 'Sales Issue', '2bf90b31-3be7-468b-a4cf-42c1224c63c2': 'Sales Issue', '865e11ce-f9d3-4632-856a-f4bc98a996a5': 'Pending Payment', '6852e765-eb65-4a0f-b22e-5c9a63bc803b': 'Pending Payment', '04d32879-cd69-4001-8efe-09f2b4675d62': 'New Leads', '04ca42f5-6b23-4d8a-a2fa-3edb9eafe9ba': 'Project Prep' }
const arcStageName = id => (id && ARC_STAGE_NAMES[id]) || (id ? String(id).slice(0, 8) + '…' : 'none')
const ARC_DEAL_REVIEWED_STAGES = { outside: (process.env.GHL_OUTSIDE_DEAL_REVIEWED_STAGE || '72691282-63f0-451b-9e38-a244dc9d3678').trim(), estimator: (process.env.GHL_ESTIMATOR_DEAL_REVIEWED_STAGE || 'c3f66652-edf5-49bf-8c24-1c10a2860da7').trim() }
// Status ledger: what stage an opp had when the sync cancelled it, so a
// rebooking restores it. app_settings arcsite_status_ledger, opp id → {...}.
const ARC_STATUS_LEDGER_KEY = 'arcsite_status_ledger'
let _arcStatusLedger = null
async function arcStatusLedger() { if (_arcStatusLedger) return _arcStatusLedger; const r = await arcSetting(ARC_STATUS_LEDGER_KEY).catch(() => null); _arcStatusLedger = (r && r.value && typeof r.value === 'object') ? r.value : {}; return _arcStatusLedger }
async function arcStatusLedgerRecord(oppId, rec) { const l = await arcStatusLedger(); l[oppId] = { ...(l[oppId] || {}), ...rec }; if (SUPABASE_URL && SERVICE_KEY) await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: ARC_STATUS_LEDGER_KEY, value: l }, 'resolution=merge-duplicates').catch(() => {}) }
const GHL_CONTACT_PM_FIELD = (process.env.GHL_CONTACT_PM_FIELD || 'TaIA7I6tkXzCmOGnfxHV').trim()   // contact "Project Manager"
const arcHoldSet = () => new Set(String(process.env.ARC_VALUE_HOLD_OPPS || '').split(',').map(x => x.trim()).filter(Boolean))
const arcHeld = opp => !!(opp && opp.id && arcHoldSet().has(opp.id))
// ARC_AUDIT_SKIP_OPPS / ARC_AUDIT_SKIP_CONTACTS (Garrison, Nov 21 2026): opportunities
// and contacts the daily audit, the sale path and the calendar push must never
// touch — not audited, not written, listed once per run as excluded. Unlike the
// hold list (a watch list), this is a hard exclusion enforced at every write.
const arcSkipOpps = () => new Set(String(process.env.ARC_AUDIT_SKIP_OPPS || '').split(',').map(x => x.trim()).filter(Boolean))
const arcSkipContacts = () => new Set(String(process.env.ARC_AUDIT_SKIP_CONTACTS || '').split(',').map(x => x.trim()).filter(Boolean))
const arcSkippedOpp = id => !!(id && arcSkipOpps().has(String(id)))
const arcSkippedContact = id => !!(id && arcSkipContacts().has(String(id)))
// One opportunity = one signed proposal (Garrison, Nov 23 2026): the value is the
// proposal this opportunity OWNS (by its current value, else the signing named,
// else the main contract) — add-ons are never summed into the original.
const arcJobTotal = (signed, oppValue = null, ownProposalId = null) => arcJobValue(signed, { addonMaxShare: ARC_ADDON_MAX_SHARE, oppValue, ownProposalId })
// The sheet's figure for that same value: its rows for exactly the counted
// proposals (null = a row is still missing, i.e. not final). A job with no
// add-ons keeps the old single-row read when the rows carry no Proposal ID.
async function arcSheetTotal(projectId, value, singleRow) {
  const rows = await jobRowsForProject(projectId).catch(() => [])
  const sum = sheetTotalFor(value, rows)
  if (sum != null) return sum
  if (value && value.unowned && value.unowned.length) return null   // several signed proposals: the single-row read cannot tell which one
  return singleRow && singleRow.jobPrice != null ? Math.round(singleRow.jobPrice * 100) / 100 : null
}

async function ghlContactSetFields(contactId, fields) {
  if (arcSkippedContact(contactId)) throw new Error(`contact ${contactId} is excluded by ARC_AUDIT_SKIP_CONTACTS — nothing written`)
  const resp = await fetch(`${GHL_BASE}/contacts/${contactId}`, {
    method: 'PUT', headers: { ...ghlHeaders(GHL_WRITE_TOKEN), 'Content-Type': 'application/json' },
    body: JSON.stringify({ customFields: fields.map(f => ({ id: f.id, field_value: f.value })) }),
  })
  if (!resp.ok) throw new Error(`GHL contact update ${resp.status}: ${(await resp.text()).slice(0, 140)}`)
  return true
}

// What the CALENDAR needs from a change order, pushed the moment we have it:
// the contact's New Price (so the calendar's own 6h GHL sync agrees with the
// new total instead of reverting it) and the ingest call that sets the job's
// value, files the contracts, writes the PM note and logs the revenue-dashboard
// delta. Best-effort — the GHL opp is already right either way. ArcSite exposes
// no signing timestamp, so the signed date is the day we caught it (same day
// for the live webhook, minutes for the safety net).
async function arcPropagateChangeOrder({ oppId, contactId, projectId, customer, newTotal, previousTotal, contracts, newestContract, newestProposalId = null, installDate = null, contactPrices = true }) {
  const out = { contact_new_price: null, calendar: null }
  // The contact's contract field gets the newest contract too (the calendar's
  // 6h sync and the PM workflows read the CONTACT, not the opp).
  if (contactId && contracts && contracts.length) {
    const newestFile = contracts[contracts.length - 1]
    const r = await arcRefreshContactSale({ contactId, installDate, contractUrl: newestFile && newestFile.url }).catch(e => ({ ok: false, error: e.message }))
    out.contact_contract = r.ok ? r.contract : `failed: ${r.error}`
  }
  if (contactId && newTotal != null && contactPrices) {
    // Both contact price fields follow the change order: New Price (what the
    // calendar reads first) AND Job Price (per Garrison — the card's price).
    try {
      await ghlContactSetFields(contactId, [{ id: GHL_CONTACT_NEW_PRICE_FIELD, value: newTotal }, { id: GHL_CONTACT_JOB_PRICE_FIELD, value: newTotal }])
      out.contact_new_price = 'set (New Price + Job Price)'
    } catch (e) { out.contact_new_price = 'failed: ' + (e.message || 'update failed') }
  }
  if (!CALENDAR_SYNC_URL || !CALENDAR_SYNC_SECRET) { out.calendar = 'not configured'; return out }
  try {
    const resp = await fetch(`${CALENDAR_SYNC_URL}/api/change-orders/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sync-secret': CALENDAR_SYNC_SECRET },
      body: JSON.stringify({
        ghlOpportunityId: oppId, ghlContactId: contactId, projectId,
        customerName: customer.name || null,
        customerAddress: [customer.address1, customer.city, customer.state, customer.postalCode].filter(Boolean).join(', ') || null,
        customerPhone: customer.phone || null,
        newTotal, previousTotal, newestContract,
        // GHL's own file-field shape, so the calendar files each contract under
        // the same key its 6h import would — one attachment, never two.
        contracts: (contracts || []).map(c => ({ url: c.url, meta: { mimetype: 'application/pdf', name: c.name || 'contract.pdf' } })),
      }),
    })
    const j = await resp.json().catch(() => ({}))
    out.calendar = resp.ok ? j : { error: `calendar ${resp.status}`, ...j }
    if (resp.ok && j && j.job && newestProposalId) await arcCalendarLedgerRecord(oppId, { proposal_id: String(newestProposalId), job: j.job.jobNumber || null, imported: j.job.filesImported, source: 'change_order' })
  } catch (e) { out.calendar = { error: e.message || 'calendar push failed' } }
  return out
}

// The byte size of a hosted PDF (HEAD, no download) — how the daily audit
// recognises the newest signed contract wherever it is filed. null = unknown.
async function arcPdfSize(url) {
  if (!url) return null
  try {
    const r = await fetch(url, { method: 'HEAD' })
    const n = Number(r.headers.get('content-length'))
    return r.ok && Number.isFinite(n) && n > 0 ? n : null
  } catch { return null }
}

// What this server last pushed to each PM calendar job: opp id → { proposal_id,
// job, at, imported }. The calendar names files by order and may hold a
// re-encoded copy, so byte size alone cannot always say whether the newest
// contract is there; this record is the second identity (lib/contract-audit).
// One app_settings row, read once per audit run, written after every push.
const ARC_CAL_LEDGER_KEY = 'arcsite_calendar_contract_ledger'
let _arcCalLedger = null
async function arcCalendarLedger() {
  if (_arcCalLedger) return _arcCalLedger
  const r = await arcSetting(ARC_CAL_LEDGER_KEY).catch(() => null)
  _arcCalLedger = (r && r.value && typeof r.value === 'object') ? r.value : {}
  return _arcCalLedger
}
async function arcCalendarLedgerRecord(oppId, rec) {
  if (!oppId) return
  const l = await arcCalendarLedger()
  l[oppId] = { ...rec, at: new Date().toISOString() }
  if (SUPABASE_URL && SERVICE_KEY) await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: ARC_CAL_LEDGER_KEY, value: l }, 'resolution=merge-duplicates').catch(() => {})
}
function resetArcCalendarLedgerForTests() { _arcCalLedger = null }

// Push ONE contract (the newest signed PDF) to a PM calendar job, and nothing
// else: no GHL write, no contact price. Used by the daily audit when the
// calendar is behind ArcSite regardless of GHL's state. The value sent is the
// consensus value when there is one, otherwise the job's own current value, so
// the ingest changes a value only when it genuinely moved.
async function arcCalendarPushContract({ oppId, contactId, projectId, customerName, job, source, newTotal, previousTotal, newestLabel }) {
  if (!CALENDAR_SYNC_URL || !CALENDAR_SYNC_SECRET) return { ok: false, error: 'calendar not configured' }
  if (arcSkippedOpp(oppId) || arcSkippedContact(contactId)) return { ok: false, error: 'excluded by ARC_AUDIT_SKIP_OPPS' }
  try {
    const resp = await fetch(`${CALENDAR_SYNC_URL}/api/change-orders/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sync-secret': CALENDAR_SYNC_SECRET },
      body: JSON.stringify({
        ghlOpportunityId: oppId, ghlContactId: contactId, projectId, customerName: customerName || null,
        newTotal, previousTotal, newestContract: newestLabel,
        contracts: [{ url: source.url, meta: { mimetype: 'application/pdf', name: source.name || 'contract.pdf' } }],
      }),
    })
    const j = await resp.json().catch(() => ({}))
    if (!resp.ok) return { ok: false, error: `calendar ${resp.status}${j && j.error ? `: ${j.error}` : ''}`, job: job ? { jobNumber: job.jobNumber } : null }
    const imported = j.job ? j.job.filesImported : undefined
    if (source.proposal_id) await arcCalendarLedgerRecord(oppId, { proposal_id: source.proposal_id, job: (j.job && j.job.jobNumber) || (job && job.jobNumber) || null, imported, source: source.source })
    return { ok: true, job: j.job || (job ? { jobNumber: job.jobNumber } : null), imported, raw: j }
  } catch (e) { return { ok: false, error: e.message || 'calendar push failed' } }
}

async function arcApplyChangeOrder(projectId, { opp, contactId, customer, signed, newTotal, via, dry = false, contractsBehind = null, freezeValue = false }) {
  // A lost/abandoned opportunity is a dead deal: never re-valued, never moved
  // to Change Order, never re-filed (Garrison, Nov 20 2026 — a dead deal must
  // not come back to life; the live opportunity is the one to fix).
  if (['lost', 'abandoned'].includes(String(opp && opp.status || '').toLowerCase())) return { ok: false, lost: true, via, project_id: projectId, customer: customer && customer.name, opportunity_id: opp.id, error: `opportunity is ${opp.status} — a dead deal is never changed` }
  // A manual hold freezes the VALUE only (Garrison, Nov 21 2026): contracts and
  // fields still flow; the value/stage/contact-price writes are skipped and reported.
  // A manual hold (ARC_VALUE_HOLD_OPPS) freezes nothing (Garrison, Nov 21 2026): a
  // held job gets its value, prices, fields, dates, PM and newest contract like any
  // other; the hold is a watch list that is reported, never a freeze.
  freezeValue = !!freezeValue
  const pipe = opp.pipelineId === GHL_PIPELINES.estimator.id ? GHL_PIPELINES.estimator : GHL_PIPELINES.outside
  const cur = opp.monetaryValue != null ? Math.round(Number(opp.monetaryValue) * 100) / 100 : null
  // THE AI SHEET IS THE SOURCE OF TRUTH FOR THE MONEY (per Garrison): the value
  // is the Jobs row's sale price; ArcSite's signed total only stands in until
  // that row lands (seconds after a signing). ArcSite stays the truth for the
  // signed DOCUMENTS — the sheet has none. `sheet_lag` = the sheet doesn't
  // (yet) agree with ArcSite, so callers must not mark the project settled.
  const job = await jobRowForProject(projectId).catch(() => null)
  const value = arcJobTotal(signed, cur)
  // Only the owned proposal's revisions count as this opportunity's contracts.
  signed = value.signed.length ? value.signed : signed
  const arcTotal = newTotal != null ? Math.round(newTotal * 100) / 100 : value.total
  // Add-ons: the sheet is compared on the SAME set of proposals the value counts
  // (one row per signing), so a $800 add-on row never "disputes" the $9,346 job.
  const sheetPrice = await arcSheetTotal(projectId, value, job)
  // CONSENSUS RULE. The sheet is the truth for the money, but the first GHL
  // reconcile (Oct 28) showed the sheet does NOT always carry a change order:
  // Patrick Vogel's row still said $16,947.83 against a signed $16,012.92, and
  // Ariel / Daryl / Rocio / Spencer likewise. Writing the sheet's number then
  // would UNDO a correct signed total. So the value is written only when the
  // sheet and ArcSite agree (or the sheet has no row yet, in which case
  // ArcSite stands in); when they DISAGREE nothing is written — the dispute is
  // reported (daily audit `sheet_gaps`, reconcile view) for a human to settle.
  const disputed = sheetPrice != null && arcTotal != null && !arcSame(sheetPrice, arcTotal)
  // Rounding rule (Kipperlee: sheet $6,711.17 vs signed $6,711.16): when the
  // two agree within $1 the SIGNED total is the figure written everywhere, so
  // GHL, the contact and the calendar never differ by a cent of sheet tax math.
  const want = disputed ? cur : (arcTotal != null && (sheetPrice == null || arcSame(sheetPrice, arcTotal)) ? arcTotal : (sheetPrice != null ? sheetPrice : cur))
  const totalChanged = !freezeValue && !disputed && want != null && cur != null && !arcSame(want, cur)
  const attached = oppContractEntries(opp)
  const r = {
    ok: true, via, action: 'change_order', project_id: projectId, customer: customer.name, opportunity_id: opp.id,
    was: cur, now: want, value_source: disputed ? 'DISPUTED — sheet ≠ ArcSite, value left unchanged' : (sheetPrice != null ? 'ai_sheet' : 'arcsite'),
    sheet_price: sheetPrice, sheet_pretax: job ? job.pretax : null, arcsite_total: arcTotal, disputed, value_rule: describeJobValue(value, arcUsd),
    sheet_lag: sheetPrice == null,
    stage_moved: false, contracts: `${attached.length} attached / ${signed.length} signed`, pdf: 'kept',
    value_frozen: freezeValue && want != null && cur != null && !arcSame(want, cur) ? `manual hold: value stays ${arcUsd(cur)} (ArcSite/Sheet say ${arcUsd(want)})` : undefined,
  }
  const estimator = pipe === GHL_PIPELINES.estimator
  // Sheet money, each from its OWN column: Baseline = Baseline Cost, Mark Up =
  // Pre-Tax Sale − Baseline (never the tax-inclusive total), Commission = the
  // sheet's Commission column (blank for salaried estimators).
  const money = job ? { baseline: job.baseline != null ? job.baseline : null, markup: job.markup != null ? job.markup : null, commission: estimator ? null : (job.commission != null ? job.commission : null) } : null
  // Baseline-only change: the signed total did not move, but the sheet's
  // Baseline/Mark Up/Commission did — re-stamp those without touching the
  // value, the stage, the contact or the calendar.
  const moneyChanged = !!money && !disputed && !totalChanged && ['baseline', 'markup', 'commission'].some(k => money[k] != null && !arcSame(money[k], numOf(ghlFld(opp.customFields || [], k === 'markup' ? 'Mark Up' : k === 'baseline' ? 'Baseline Price' : 'Commission'))))
  if (dry) {
    return { ...r, dry: true, plan: {
      contracts: (signed.length > attached.length || contractsBehind) ? `rebuild ${signed.length} (currently ${attached.length}${contractsBehind ? `; ${contractsBehind}` : ''})` : 'kept',
      stage: totalChanged ? 'move to Change Order' : 'unchanged',
      value: totalChanged ? `${arcUsd(cur)} → ${arcUsd(want)}` : 'unchanged', price_field: totalChanged ? arcUsd(want) : 'unchanged',
      sheet_money: (totalChanged || moneyChanged) ? money : 'unchanged',
      contact_new_price_and_job_price: totalChanged ? arcUsd(want) : 'unchanged', calendar_value: totalChanged ? arcUsd(want) : 'unchanged',
    } }
  }
  let contracts = attached
  // 1. Contracts: ArcSite has more signed proposals than the opp carries — or the
  //    daily audit found the right COUNT but not the newest PDF among them
  //    (`contractsBehind`, by byte size: Derick Jones / Alfonso Vasquez / Jalyn
  //    Robbins, Nov 20 2026, were logged "fixed" with the files untouched) →
  //    rebuild the FULL set (host every signed pdf fresh, then clear + set each),
  //    so the opp ends with exactly today's contracts, oldest → newest. Host
  //    everything BEFORE clearing: a failed download must never cost the
  //    existing document.
  if (signed.length > attached.length || contractsBehind) {
    try {
      const hosted = []
      for (const s of signed) {
        const name = `${customer.name} - contract ${s.document_number || s.proposal_id}.pdf`.replace(/[\/\\]/g, '-')
        hosted.push({ url: await ghlHostPdf(s.pdf_url, name), name })
      }
      if (hosted.some(h => !h.url)) throw new Error('upload returned no url')
      await ghlUpdateOpp(opp.id, { customFields: [{ id: GHL_PDF_FIELD, field_value: '' }] })
      for (const h of hosted) await ghlUpdateOpp(opp.id, { customFields: [{ id: GHL_PDF_FIELD, field_value: h.url }] })
      contracts = hosted; r.pdf = `rebuilt ${hosted.length}`
    } catch (e) {
      if (isPdfErr(e, PDF_UNVERIFIABLE)) {
        // A render whose text cannot be read: nothing is cleared or replaced,
        // and it is reported — never counted as a verified signed copy.
        // Name the reason. "PDF text unreadable" on all 24 jobs of the Nov 6
        // run was a broken require, not a single unreadable render, and the
        // message gave nobody a way to tell those apart.
        r.ok = false; r.pdf = `skipped: a signed render could not be verified — ${e.detail || 'reason not recorded'} — existing attachments untouched`
      } else if (isPdfErr(e, PDF_UNSIGNED)) {
        // Newest render not signed yet: nothing is cleared or replaced; the
        // signed copy is appended by the retry queue when it appears.
        const s = signed[signed.length - 1]
        await arcPdfPendingAdd({ projectId, oppId: opp.id, contactId, customer: customer.name, proposalId: s.document_number || s.proposal_id, pdfUrl: s.pdf_url, name: `${customer.name} - contract ${s.document_number || s.proposal_id}.pdf`.replace(/[\/\\]/g, '-') })
        r.pdf = 'pending: newest render not signed yet — queued for retry, existing attachments untouched'
      } else { r.ok = false; r.pdf = 'skipped: ' + (e.message || 'upload failed') }
    }
  }
  // 2. Value + stage — the same rule as the live webhook: a changed total lands
  //    in Change Order, and the value is re-sent ALONE (GHL drops it on a stage move).
  if (totalChanged) {
    try {
      await ghlUpdateOpp(opp.id, { pipelineId: pipe.id, pipelineStageId: pipe.changeOrder })
      await ghlUpdateOpp(opp.id, { monetaryValue: want })
      const defs = await ghlOppFields().catch(() => null)
      const w = defs ? oppFieldWrite(GHL_OPP_FIELD_IDS.price, want, defs) : null
      if (w) await ghlUpdateOpp(opp.id, { customFields: [w] }).catch(() => {})
      r.stage_moved = true
      // Sheet money follows the change order too (the ArcSite feed updates the
      // Jobs row's baseline / sale price): re-read the row and re-stamp Baseline,
      // Markup and Commission exactly as the live webhook does (commission blank
      // for salaried estimators). If the sheet hasn't caught up yet, the durable
      // reconciler keeps re-applying the sheet money for up to 21 days.
      if (money && defs) {
        const fields = Object.entries(money).map(([k, v]) => oppFieldWrite(GHL_OPP_FIELD_IDS[k], v, defs)).filter(Boolean)
        if (fields.length) await ghlUpdateOpp(opp.id, { customFields: fields }).catch(() => {})
        r.sheet_money = money
      } else r.sheet_money = job ? 'fields unavailable' : 'no Jobs-sheet row yet (reconciler will fill it)'
      arcPendingAdd(projectId, opp.id, estimator).catch(() => {})
    } catch (e) { r.ok = false; r.error = e.message || 'value update failed' }
  } else if (moneyChanged) {
    // Same total, new Baseline / Mark Up / Commission on the sheet.
    try {
      const defs = await ghlOppFields().catch(() => null)
      const fields = defs ? Object.entries(money).map(([k, v]) => oppFieldWrite(GHL_OPP_FIELD_IDS[k], v, defs)).filter(Boolean) : []
      if (fields.length) await ghlUpdateOpp(opp.id, { customFields: fields })
      r.sheet_money = money; r.money_only = true
    } catch (e) { r.ok = false; r.error = e.message || 'sheet money update failed' }
  }
  // 3. The calendar + the contact's New Price.
  const newest = signed[signed.length - 1]
  Object.assign(r, await arcPropagateChangeOrder({
    oppId: opp.id, contactId, projectId, customer, newTotal: freezeValue ? cur : want, previousTotal: cur, contracts, contactPrices: !freezeValue,
    newestContract: newest ? `Proposal ${newest.document_number || newest.proposal_id}${newest.total ? ` (${arcUsd(newest.total)})` : ''}` : null,
    // The ledger (what the calendar now holds) is written only when the pushed
    // set really contains the newest contract — not after a failed rebuild that
    // could only re-send the old files.
    newestProposalId: newest && contracts.length >= signed.length ? newest.proposal_id : null,
  }))
  return r
}

// Manual entry point (and the backfill tool): run the targeted change-order
// path for one project. Finds the opp by the project's customer; a project
// with NO opp yet is a missed sale — that is what /reprocess is for.
async function arcChangeOrderForProject(projectId, via, { dry = false } = {}) {
  const project = await arcGet(`/projects/${projectId}`)
  const c = project.customer || {}, a = c.address || {}
  const customer = { name: c.name || project.name || 'Customer', phone: c.phone || null, email: c.email || null, address1: a.street || null, city: a.city || null, state: a.state || null, postalCode: a.zip_code || null }
  const signed = await arcSignedContracts(projectId)
  if (!signed.length) return { ok: false, via, project_id: projectId, customer: customer.name, error: 'no signed proposal in ArcSite' }
  const opp = await arcOppForProposal({ project_id: projectId, customer_name: customer.name, customer_email: customer.email })
  if (!opp) return { ok: false, via, project_id: projectId, customer: customer.name, error: 'no GHL opportunity for this project — /api/arcsite/reprocess creates one' }
  const newest = signed[signed.length - 1]
  return arcApplyChangeOrder(projectId, { opp, contactId: opp.contactId || null, customer, signed, newTotal: arcJobTotal(signed, opp.monetaryValue).total, via, dry })
}

// ── Daily contract audit ─────────────────────────────────────────────────────
// The 10-min sweep only sees the ~80 newest ArcSite proposals. This is the daily
// FULL pass (per Garrison: "a daily check that will make sure all the change
// orders are in"): every GHL opp with a Project ID installing in the last
// ARC_AUDIT_DAYS_BACK days or the future, compared against ArcSite — signed
// contracts vs attached, newest signed total vs value — and any gap fixed through
// the targeted change-order path (GHL + the calendar), never the full reprocess.
// Runs once a day in the ARC_AUDIT_HOUR hour (Phoenix); the result is stored in
// app_settings.arcsite_contract_audit (GET /api/arcsite/contract-audit) and the
// stored day stops a redeploy from running it twice. POST the same path to run
// it by hand ({ fix: false } = report only).
const ARC_AUDIT_KEY = 'arcsite_contract_audit'
const ARC_AUDIT_HOUR = Number(process.env.ARC_AUDIT_HOUR || 6)
const ARC_AUDIT_DAYS_BACK = Number(process.env.ARC_AUDIT_DAYS_BACK || 14)
// A fixed start instead of a rolling window (per Garrison, Nov 19 2026: "just
// since the beginning of October"): ARC_AUDIT_SINCE=2026-10-01 audits every
// job installing (or created) on/after that day, whatever the date today.
const ARC_AUDIT_SINCE = /^\d{4}-\d{2}-\d{2}$/.test(String(process.env.ARC_AUDIT_SINCE || '')) ? String(process.env.ARC_AUDIT_SINCE) : null
const ARC_AUDIT_MAX_FIX = Number(process.env.ARC_AUDIT_MAX_FIX || 60)
// A one-day cap override that needs no one to put it back (Garrison, Nov 20
// 2026: 300 for the Nov 21 run, then 60 again): ARC_AUDIT_MAX_FIX_ONCE applies
// only on ARC_AUDIT_MAX_FIX_ONCE_DAY (Phoenix); every other day uses the normal cap.
const ARC_AUDIT_MAX_FIX_ONCE = Number(process.env.ARC_AUDIT_MAX_FIX_ONCE || 0)
const ARC_AUDIT_MAX_FIX_ONCE_DAY = /^\d{4}-\d{2}-\d{2}$/.test(String(process.env.ARC_AUDIT_MAX_FIX_ONCE_DAY || '')) ? String(process.env.ARC_AUDIT_MAX_FIX_ONCE_DAY) : null
const arcAuditCapForDay = (day, base = ARC_AUDIT_MAX_FIX) => (ARC_AUDIT_MAX_FIX_ONCE > 0 && ARC_AUDIT_MAX_FIX_ONCE_DAY === day) ? ARC_AUDIT_MAX_FIX_ONCE : base
// ARC_AUDIT_DRY=1: the scheduled run decides but sends nothing (its result is
// stored under its own key so a real run the same day is not blocked).
const ARC_AUDIT_DRY = process.env.ARC_AUDIT_DRY === '1'
const ARC_AUDIT_DRY_KEY = ARC_AUDIT_KEY + '_dry'   // fixes per run; the rest are listed as gaps for tomorrow

// The opp's Install Date as yyyy-mm-dd. The search endpoint returns DATE fields
// as fieldValueDate (epoch ms); GET-by-id returns the string.
function oppInstallDay(opp) {
  for (const c of (opp.customFields || [])) {
    if (c.id !== GHL_OPP_FIELD_IDS.install_date) continue
    if (c.fieldValueDate != null) return new Date(Number(c.fieldValueDate)).toISOString().slice(0, 10)
    const v = c.fieldValueString || c.fieldValue || c.value
    return v ? String(v).slice(0, 10) : null
  }
  return null
}
function phoenixNow(dt = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }).formatToParts(dt)
  const g = t => (p.find(x => x.type === t) || {}).value || ''
  return { day: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) % 24 }   // en-CA can report midnight as "24"
}

// Projects the AI Sheet's Schedule tab marks CANCELLED (every booking row for
// the project cancelled, none live): the customer backed out, so the audit
// never writes the CONTACT for them (Garrison, Nov 20 2026 — Renee Hallack,
// Kyle Moreo, Uriel Curiel…). Proposal ID → Project ID via the Jobs tab; a
// Schedule row whose Proposal ID is itself a Project ID counts too.
function arcCancelledProjects(sheet) {
  const out = new Set()
  out.proposals = new Set()   // the cancelled rows' Proposal IDs too, for a project whose Jobs row is missing
  if (!sheet || !sheet.schedule || !Array.isArray(sheet.schedule.rows)) return out
  const pidByProp = new Map()
  for (const j of ((sheet.jobs && sheet.jobs.rows) || [])) { const prop = String(j['Proposal ID'] || '').trim(), pid = String(j['Project ID'] || '').trim(); if (prop && pid) pidByProp.set(prop, pid) }
  const cancelled = new Set(), live = new Set()
  for (const row of sheet.schedule.rows) {
    const prop = String(row['Proposal ID'] || '').trim()
    if (!prop || prop.startsWith('CAL-')) continue
    const pid = pidByProp.get(prop) || prop
    if (/cancel/i.test(String(row['Status'] || ''))) cancelled.add(pid); else live.add(pid)
  }
  for (const pid of cancelled) if (!live.has(pid)) { out.add(pid); out.proposals.add(pid) }
  return out
}
const arcIsCancelled = (set, pid, signed) => set.has(pid) || (signed || []).some(s => set.proposals && set.proposals.has(String(s.proposal_id || '')))

async function arcContractAudit({ fix = true, dry = false, daysBack = ARC_AUDIT_DAYS_BACK, since = ARC_AUDIT_SINCE, maxFix = null } = {}) {
  if (maxFix == null) maxFix = arcAuditCapForDay(phoenixNow().day)
  // dry (or fix:false) = decide everything, send nothing: every planned push is
  // listed in `would_fix` with its target and source. ARC_AUDIT_DRY=1 makes the
  // scheduled 6 AM run behave the same way.
  dry = !!dry || !fix
  const out = { at: new Date().toISOString(), day: phoenixNow().day, fix: !dry, dry, days_back: daysBack, since: since || null, scanned: 0, candidates: 0, checked: 0, ok: 0,
    max_fix: maxFix, gaps: [], fixed: [], failed: [], skipped_jobs: [], would_fix: [], sheet_gaps: [], values: {}, held: [], skipped: null }
  const log = (kind, item) => console.log(`[contract-audit] ${auditItemLine(kind, item)}`)
  const finish = async () => {
    if (out.arcsite_errors) out.skipped = `ArcSite did not answer for ${out.arcsite_errors} of ${out.candidates} jobs (${out.arcsite_error_sample || 'error'}) — those were not checked`
    console.log(`[contract-audit] ${auditSummaryLine(out)}`)
    if (SUPABASE_URL && SERVICE_KEY) {
      await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`,
        { key: dry ? ARC_AUDIT_DRY_KEY : ARC_AUDIT_KEY, value: { ...out, gaps: out.gaps.slice(0, 100), sheet_gaps: out.sheet_gaps.slice(0, 100), would_fix: out.would_fix.slice(0, 200) } }, 'resolution=merge-duplicates').catch(() => {})
    }
    return out
  }
  if (!ARCSITE_API_TOKEN || !GHL_WRITE_TOKEN) { out.skipped = 'not configured'; return finish() }
  const floor = since || new Date(Date.now() - daysBack * 864e5).toISOString().slice(0, 10)
  out.floor = floor
  const pause = ms => new Promise(res => setTimeout(res, ms))
  // The same location-wide Project ID scan the sale path uses, before any
  // update. A full page with no next-page proof is not the end. A Project ID
  // on an opportunity outside this date window still counts.
  _arcOppScanCache = { at: 0, scan: null }
  _arcCalLedger = null   // one fresh read of the calendar ledger per run
  _arcStatusLedger = null
  const scan = await arcScanLocation()
  const lookupBlocked = !scan.complete || scan.status === 'incomplete' || scan.status === 'uncertain' || scan.status === 'failed'
  out.scanned = (scan.opportunities || []).length
  if (lookupBlocked) out.skipped = 'opportunity lookup did not finish'
  // The PM calendar too (per Garrison: crews order material from the calendar
  // job's contract, so a calendar still holding the old design is the costly
  // miss). Read from the calendar's JOBS export — the only feed that lists each
  // job's contract files with their byte sizes (the analyst export has none,
  // which is why this check used to find nothing). One read per run; if it
  // fails, the GHL checks still run and every calendar check is recorded as
  // skipped for that reason, never passed as ok.
  let calByOpp = null
  const calCancelledByOpp = new Map()
  out.calendar = null
  if (!lookupBlocked && CALENDAR_SYNC_URL && CALENDAR_EXPORT_KEY) {
    try {
      const cf = await calendarExport('/api/export/jobs?canceled=include')
      calByOpp = new Map()
      for (const j of listOf(cf)) if (j && j.ghlOpportunityId && !j.canceledAt) calByOpp.set(j.ghlOpportunityId, j)
      // Cancelled PM jobs are kept apart: the audit only cancels from the Schedule tab, so an
      // open opp whose PM job was cancelled on the calendar is LISTED (calendar_cancelled), never written.
      for (const j of listOf(cf)) if (j && j.ghlOpportunityId && j.canceledAt && !calByOpp.has(j.ghlOpportunityId)) calCancelledByOpp.set(j.ghlOpportunityId, j)
      out.calendar = { jobs: calByOpp.size, behind: 0, no_contract: 0, unverified: 0, no_job: 0, current: 0 }
    } catch (e) { out.calendar = { error: String(e.message || e).slice(0, 160) } }
  } else if (!lookupBlocked) out.calendar = { error: 'calendar export not configured' }
  // Which opps this run audits. The date window is read against the opp's Install
  // Date, else its PM calendar job's install date, else its created date — an
  // Inside opp created in September with an empty Install Date whose calendar job
  // installs in October (Dhan Harnanan, Samer Darraj, Pamela Thompson) qualifies.
  const cands = [], queued = new Set()
  if (!lookupBlocked) {
    for (const light of scan.opportunities || []) {
      const op = light.raw
      const pid = light.projectId
      // A LOST deal is history and is never touched. An ABANDONED one is a
      // cancelled booking that may be rebooked on the Schedule tab, so it stays.
      if (String(op.status || '').toLowerCase() === 'lost') continue
      if (arcSkippedOpp(op.id)) { const it = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'ghl', reason: 'excluded by ARC_AUDIT_SKIP_OPPS — not audited, nothing written' }; out.skipped_jobs.push(it); log('SKIPPED', it); continue }
      const inst = oppInstallDay(op)
      const cj = calByOpp ? calByOpp.get(op.id) : null
      const calInst = cj && cj.installDate ? String(cj.installDate).slice(0, 10) : null
      const key = inst || calInst || String(op.createdAt || '').slice(0, 10)
      if (pid && key && key >= floor) { cands.push({ op, pid, inst: inst || null }); queued.add(op.id) }
    }
  }
  out.candidates = cands.length
  // Bookings cancelled on the Schedule tab: their contacts are never written.
  const cancelledProjects = arcCancelledProjects(await readInstallSheet().catch(() => null))
  out.cancelled_on_schedule = cancelledProjects.size
  // The Schedule tab (install date, cancelled / rebooked) per project — the
  // source of truth for dates and for an opp's cancelled state.
  let schedByPid = {}, scheduleOk = true
  try { schedByPid = (await arcScheduleByProject()).byPid || {} } catch (e) { out.schedule_error = String(e.message || e).slice(0, 120); scheduleOk = false }
  // Without the Schedule tab nothing that depends on it is written: no status
  // moves, no install dates, no contact prices (a cancelled booking could not be
  // told apart), no created records. Reported once; the contract checks still run.
  if (!scheduleOk) log('SCHEDULE UNAVAILABLE', { customer: 'all jobs', reason: `Schedule tab could not be read (${out.schedule_error}) — status, dates, contact prices and record creation held this run` })
  const oppFieldDefs = dry ? null : await ghlOppFields().catch(() => null)
  const calendarOppIds = calByOpp ? [...calByOpp.keys()] : []
  out.duplicate_copies = []; out.project_mismatch = []; out.unsigned_closed = []; out.status_changes = []
  const projectCache = new Map()
  const arcProject = async pid => { if (!projectCache.has(pid)) projectCache.set(pid, await arcGet(`/projects/${pid}`).catch(() => null)); return projectCache.get(pid) }
  const skip = (gap, target, reason) => { const item = { ...gap, target, reason }; out.skipped_jobs.push(item); log('SKIPPED', item) }
  const plan = (gap, target, detail) => { const item = { ...gap, target, ...detail }; out.would_fix.push(item); log('WOULD FIX', item) }
  const capReached = () => out.fixed.length + out.failed.length >= maxFix
  // 2. Compare each against ArcSite. A gap is re-read by id before acting — the
  //    search index lags writes by minutes, so a fix from an hour ago can still
  //    look missing there. More than one opportunity for a Project ID, anywhere
  //    in the finished scan, is left for review.
  out.cancelled_bookings = []
  out.later_projects = []   // finished jobs whose calendar job now carries a later project's PM
  out.calendar_cancelled = []   // open opps whose PM calendar job is cancelled while the Schedule tab is not (Landrum / Bolden, Nov 24 2026) — report only
  out.deals_skipped = []    // commission-site deals the audit would have created but must not (Inside Sales, or sold before the site's first deal)
  out.deals_split_held = [] // deals whose Project ID also has a SPLIT deal (<pid>-2…): the add-on is paid on the split, so the parent is never re-priced to the sum — listed for review
  out.proposals_without_opp = [] // signed proposals (add-on, or the original beside an add-on opp) inside a project whose opportunity owns a different proposal: reported for the 9 PM text, never summed or pushed
  out.deals_paid_changed = []   // Paid deals whose newest change order differs from the deal: listed with old/new, never rewritten
  const audited = new Set()   // opps that went through the contract/value check — the only ones that may get a commission-site deal
  const arcErrored = new Set()
  for (let ci = 0; ci < cands.length; ci++) {
    const { op, pid, inst } = cands[ci]
    if (lookupBlocked) continue
    // The live copy of a duplicate that does not qualify for the window on its own
    // (Todd Vietzen: installed and paid in July, dragged in by an October $0 copy;
    // ArcSite holds three approved proposals on that one Project ID and the
    // commission site two Paid deals) is REPORTED, never written: it is old
    // business, and the value rule cannot tell one job from two on a shared ID.
    if (cands[ci].via) {
      const item = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'ghl', reason: `live copy of ${cands[ci].via} — outside the audit window on its own (Install Date ${inst || 'none'}, created ${String(op.createdAt || '').slice(0, 10) || '?'}); listed for review, nothing written` }
      out.skipped_jobs.push(item); log('SKIPPED', item)
      continue
    }
    // Duplicates (Garrison, Nov 21 2026): several non-lost opps on one Project ID
    // → ONE is live (an Inside/Outside pair: Outside; else the one the PM calendar
    // job points to; else the newest). The live one is audited and gets the
    // contract; each copy is reported for closing and nothing is written to it.
    const sharing = scanProjectMatches(scan, pid).map(m => m.raw || m).filter(o => String(o.status || '').toLowerCase() !== 'lost')
    const liveOpen = sharing.filter(o => o.id !== op.id && !arcClosedStage(o))
    if (arcClosedStage(op) && liveOpen.length) {
      // The Closed-stage copy beside a live opportunity: the live one is audited.
      out.closed_copies = out.closed_copies || []
      out.closed_copies.push({ project_id: pid, customer: op.name, opportunity_id: op.id, live_opportunity: liveOpen.map(o => o.name || o.id).join(', ') })
      continue
    }
    const group = sharing.filter(o => o.id === op.id || !arcClosedStage(o))
    const pick = group.length > 1 ? pickLiveOpp(group, { outsidePipelineId: GHL_PIPELINES.outside.id, calendarOppIds }) : null
    if (pick && !pick.live) { out.skipped_jobs.push({ project_id: pid, customer: op.name, opportunity_id: op.id, target: 'ghl+calendar', reason: `more than one open opportunity carries this Project ID (also ${pick.copies.filter(o => o.id !== op.id).map(o => o.name || o.id).join(', ')}) — ${pick.reason}` }); continue }
    if (pick && pick.live && pick.live.id !== op.id) {
      const item = { project_id: pid, customer: op.name, opportunity_id: op.id, pipeline: op.pipelineId === GHL_PIPELINES.outside.id ? 'Outside Sales' : 'Inside Sales', live_opportunity: pick.live.name || pick.live.id, live_opportunity_id: pick.live.id, reason: `${pick.reason} — this copy should be closed by hand; nothing written to it` }
      // A $0 copy with no calendar job is not a sale at all (Todd Vietzen "Turf
      // Replacement", a survey-made repair request): its Project ID is removed so
      // it stops shadowing the real job. Anything with a value is only reported.
      if (!(Number(op.monetaryValue) > 0) && !calendarOppIds.includes(op.id)) {
        const ci = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'ghl', action: 'clear_project_id', before: { project_id: pid, value: op.monetaryValue }, after: { project_id: null }, reason: `$0 copy with no calendar job beside the live ${pick.live.name || pick.live.id} — not a sale; Project ID removed` }
        if (dry) { out.would_fix.push(ci); log('WOULD FIX', ci) }
        else if (capReached()) skip(ci, 'ghl', `daily fix cap (${maxFix}) reached — tomorrow's run continues`)
        else { try { await ghlUpdateOpp(op.id, { customFields: [{ id: GHL_OPP_FIELD_IDS.project_id, field_value: '' }] }); out.fixed.push(ci); log('FIXED', ci) } catch (e) { ci.error = e.message; out.failed.push(ci); log('FAILED', ci) } }
        item.reason = ci.reason
      }
      out.duplicate_copies.push(item); log('DUPLICATE COPY', item)
      // A live copy that did not qualify on its own (no Install Date, no calendar
      // install date, created before the window) is still accounted for: queued,
      // and listed for review in this copy's place — see the `via` rule above.
      if (!queued.has(pick.live.id)) { queued.add(pick.live.id); cands.push({ op: pick.live, pid, inst: oppInstallDay(pick.live), via: op.id }); item.live_listed = true }
      continue
    }
    const dupNote = pick && pick.copies.length ? `shares its Project ID with ${pick.copies.map(o => `${o.name || o.id} (${o.pipelineId === GHL_PIPELINES.outside.id ? 'Outside' : 'Inside'})`).join(', ')} — ${pick.reason}` : null
    // A manual hold freezes the opp VALUE only: fields and contracts still flow,
    // and the value mismatch is reported.
    const held = arcHeld(op)
    if (held) out.held.push({ opportunity_id: op.id, customer: op.name, project_id: pid })
    // ── Schedule tab: cancelled → abandoned (or the configured stage); rebooked → open + Closed.
    const schedule = scheduleOk ? scheduleState(schedByPid[pid]) : { state: 'unknown', date: null }
    // Rebooking ALWAYS goes to Deal Reviewed in the opp's own pipeline (Garrison,
    // Nov 21 2026) — never the stage it had before: a restore to Closed or Pending
    // Payment would fire the Welcome Email / Satisfaction workflows at the
    // customer. A pipeline with no Deal Reviewed stage gets a report, no write.
    const rebookStage = op.pipelineId === GHL_PIPELINES.estimator.id ? ARC_DEAL_REVIEWED_STAGES.estimator : op.pipelineId === GHL_PIPELINES.outside.id ? ARC_DEAL_REVIEWED_STAGES.outside : null
    // A cancelled booking loses its Install Date on the opp and the contact until
    // the Schedule tab books it again; the rebook path then fills both from the
    // Schedule tab (Garrison, Nov 21 2026).
    const clearInstall = async why => {
      let contactInst = null
      if (op.contactId) { const got = await ghlGet(`/contacts/${op.contactId}`).catch(() => null); const contact = (got && got.contact) || null; const f = contact ? (contact.customFields || []).find(x => x.id === GHL_CONTACT_INSTALL_DATE_FIELD) : null; const v = f ? (f.value ?? f.fieldValue) : null; contactInst = v ? String(v).slice(0, 10) : null }
      if (!inst && !contactInst) return null
      const item = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'fields', action: 'clear_install_date', before: { oppInstall: inst || null, contactInstall: contactInst }, after: { oppInstall: null, contactInstall: null }, reason: `${why} — Install Date removed from the opp and the contact until the job is back on the calendar` }
      if (dry) { out.would_fix.push(item); log('WOULD FIX', item); return item }
      if (capReached()) { skip(item, 'fields', `daily fix cap (${maxFix}) reached — tomorrow's run continues`); return item }
      try {
        if (inst) await ghlUpdateOpp(op.id, { customFields: [{ id: GHL_OPP_FIELD_IDS.install_date, field_value: '' }] })
        if (contactInst) await ghlContactSetFields(op.contactId, [{ id: GHL_CONTACT_INSTALL_DATE_FIELD, value: '' }])
        out.fixed.push(item); log('FIXED', item)
      } catch (e) { item.error = e.message; out.failed.push(item); log('FAILED', item) }
      return item
    }
    const sp = scheduleOk ? statusPlan({ schedule, opp: op, closedStageId: rebookStage, cancelledStageId: ARC_CANCELLED_STAGE_ID }) : { action: null }
    if (sp.action === 'rebook' && !rebookStage) {
      skip({ project_id: pid, customer: op.name, opportunity_id: op.id, before: { status: op.status, stage: op.pipelineStageId } }, 'ghl', `rebooked on the Schedule tab for ${schedule.date}, but pipeline ${op.pipelineId} has no Deal Reviewed stage — nothing written`)
      continue
    }
    if (sp.action) {
      const item = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'ghl', action: sp.action, before: { status: op.status, stage: op.pipelineStageId, stage_name: arcStageName(op.pipelineStageId) }, after: sp.write, reason: sp.reason }
      if (dry) { out.would_fix.push(item); log('WOULD FIX', item) }
      else if (capReached()) skip(item, 'ghl', `daily fix cap (${maxFix}) reached — tomorrow's run continues`)
      else {
        try { await ghlUpdateOpp(op.id, sp.write); const back = (await ghlGet(`/opportunities/${op.id}`).catch(() => null)) || {}; const b = back.opportunity || back; item.read_back = { status: b.status, stage: b.pipelineStageId }; out.fixed.push(item); out.status_changes.push(item); log('FIXED', item); Object.assign(op, sp.write); await arcStatusLedgerRecord(op.id, sp.action === 'cancel' ? { stage_before: item.before.stage, cancelled_at: new Date().toISOString() } : { rebooked_at: new Date().toISOString() }) }
        catch (e) { item.error = e.message || 'status update failed'; out.failed.push(item); log('FAILED', item) }
      }
      // A cancelled booking gets nothing else written — but it IS a checked job:
      // counted, and listed under its own heading with what the run did to it.
      if (sp.action === 'cancel') { const cl = await clearInstall('cancelled on the Schedule tab'); out.checked++; out.ok++; out.cancelled_bookings.push({ project_id: pid, customer: op.name, opportunity_id: op.id, schedule_date: schedule.date || null, outcome: dry ? 'would move to abandoned' : (item.error ? 'move to abandoned FAILED' : 'moved to abandoned'), install_date: cl ? (dry ? 'would be removed from opp and contact' : (cl.error ? 'removal FAILED' : 'removed from opp and contact')) : 'already empty' }); continue }
    }
    if (schedule.state === 'cancelled' || String(op.status || '').toLowerCase() === 'abandoned') {   // cancelled and not rebooked: nothing else
      const cl = await clearInstall(String(op.status || '').toLowerCase() === 'abandoned' ? 'already abandoned' : 'cancelled on the Schedule tab')
      out.checked++; out.ok++
      out.cancelled_bookings.push({ project_id: pid, customer: op.name, opportunity_id: op.id, schedule_date: schedule.date || null, outcome: String(op.status || '').toLowerCase() === 'abandoned' ? 'already abandoned' : 'cancelled on the Schedule tab, status left as is', install_date: cl ? (dry ? 'would be removed from opp and contact' : (cl.error ? 'removal FAILED' : 'removed from opp and contact')) : 'already empty' })
      continue
    }
    try {
      let signed
      try { signed = await arcSignedContracts(pid, { strict: true }) }
      catch (e) {
        // ArcSite did not answer (rate limit / outage): this job was NOT checked.
        // Counted and named once per run — never read as "nothing signed".
        out.arcsite_errors = (out.arcsite_errors || 0) + 1
        if (!out.arcsite_error_sample) out.arcsite_error_sample = String(e.message || e).slice(0, 120)
        arcErrored.add(op.id)
        continue
      }
      if (!signed.length) {
        // A won deal with nothing signed: VOID-only, or no approved proposal at all.
        // Reported every day under its own heading; never moved.
        const raw = (await arcGet(`/proposals?project_id=${pid}&per_page=20`).catch(() => [])) || []
        const list = Array.isArray(raw) ? raw : []
        const why = unsignedClosed({ isClosedStage: arcClosedStage(op) || true, signedCount: 0, proposalsCount: list.length, voidOnly: list.length > 0 && list.every(p => /void/i.test(String(p.status || ''))), installDate: inst })
        const item = { project_id: pid, customer: op.name, opportunity_id: op.id, stage: op.pipelineStageId, install: inst, value: op.monetaryValue, reason: why || 'no signed ArcSite contract' }
        out.unsigned_closed.push(item); log('UNSIGNED', item)
        // A contact price with no signed contract behind it is a carry-over from
        // another deal (Courtney Spillers): cleared so no workflow copies it.
        if (op.contactId) {
          const got = await ghlGet(`/contacts/${op.contactId}`).catch(() => null); const contact = (got && got.contact) || null
          const cp = contact ? carryoverPlan({ contactJobPrice: contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), contactNewPrice: contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD), hasSignedContract: false, otherDealValues: sharing.filter(o => o.id !== op.id).map(o => o.monetaryValue).filter(v => v > 0) }) : { action: null }
          if (cp.action === 'clear') {
            const ci = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'contact', action: 'clear_contact_prices', before: { job_price: contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), new_price: contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD) }, after: { job_price: null, new_price: null }, reason: cp.reason }
            if (dry) { out.would_fix.push(ci); log('WOULD FIX', ci) }
            else if (capReached()) skip(ci, 'contact', `daily fix cap (${maxFix}) reached — tomorrow's run continues`)
            else { try { await ghlContactSetFields(op.contactId, [{ id: GHL_CONTACT_JOB_PRICE_FIELD, value: '' }, { id: GHL_CONTACT_NEW_PRICE_FIELD, value: '' }]); out.fixed.push(ci); log('FIXED', ci) } catch (e) { ci.error = e.message; out.failed.push(ci); log('FAILED', ci) } }
          }
        }
        continue
      }
      // The Project ID must really be this customer's (Courtney Spillers carried
      // Aaron Spillers' project after the Oct 14 backfill): otherwise nothing of
      // that deal is written here, the mismatch is reported, and a carried-over
      // contact price is cleared.
      const proj = await arcProject(pid)
      const ident = projectBelongsToOpp({ arcCustomer: proj && proj.customer && proj.customer.name, arcProject: proj && proj.name, oppName: op.name, contactName: null })
      if (!ident.ok) {
        const item = { project_id: pid, customer: op.name, opportunity_id: op.id, arcsite_customer: proj && proj.customer && proj.customer.name, reason: `${ident.reason} — Project ID stamped on the wrong customer (the Oct 14 2026 backfill matched by surname); nothing of that deal written here` }
        out.project_mismatch.push(item); log('PROJECT ID MISMATCH', item)
        if (op.contactId) {
          const got = await ghlGet(`/contacts/${op.contactId}`).catch(() => null); const contact = (got && got.contact) || null
          const cp = contact ? carryoverPlan({ contactJobPrice: contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), contactNewPrice: contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD), hasSignedContract: false, otherDealValues: [arcJobTotal(signed).total] }) : { action: null }
          if (cp.action === 'clear') {
            const ci = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'contact', action: 'clear_contact_prices', before: { job_price: contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), new_price: contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD) }, after: { job_price: null, new_price: null }, reason: cp.reason }
            if (dry) { out.would_fix.push(ci); log('WOULD FIX', ci) }
            else if (capReached()) skip(ci, 'contact', `daily fix cap (${maxFix}) reached — tomorrow's run continues`)
            else { try { await ghlContactSetFields(op.contactId, [{ id: GHL_CONTACT_JOB_PRICE_FIELD, value: '' }, { id: GHL_CONTACT_NEW_PRICE_FIELD, value: '' }]); out.fixed.push(ci); log('FIXED', ci) } catch (e) { ci.error = e.message; out.failed.push(ci); log('FAILED', ci) } }
          }
        }
        continue
      }
      // One opportunity = one signed proposal: the opp owns the head its value
      // matches (else the main contract); the other heads are different jobs.
      // Every check below — value, contracts, calendar PDF, deal — is scoped to
      // the owned proposal; the others are reported, never summed or pushed.
      const value = arcJobTotal(signed, op.monetaryValue)
      const allSigned = signed
      signed = value.signed.length ? value.signed : signed
      const newest = newestSigned(signed)
      const want = value.total
      out.values[pid] = { total: want, rule: describeJobValue(value, arcUsd), newest: `Proposal ${newest.document_number || newest.proposal_id}`, newest_id: String(newest.proposal_id || ''), signed: signed.length, signed_on_project: allSigned.length, counted_ids: (value.counted || []).map(c => String(c.proposal_id || '')), owned_by: value.owned_by, owned_kind: value.owned_kind, unowned: (value.unowned || []).map(u => ({ proposal_id: String(u.proposal_id || ''), document_number: u.document_number || null, total: u.total, kind: u.kind })) }
      if (value.unowned && value.unowned.length) {
        const it = { project_id: pid, customer: op.name, opportunity_id: op.id, install: inst, opp_value: op.monetaryValue, owned: `Proposal ${value.owned.document_number || value.owned.proposal_id} (${arcUsd(value.total)}, ${value.owned_kind})`, proposals: out.values[pid].unowned,
          reason: `${value.unowned.map(u => `${u.kind} proposal ${u.document_number || u.proposal_id} (${arcUsd(u.total)})`).join(', ')} signed inside this ArcSite project with no opportunity of its own — the opportunity keeps its own proposal's value ${arcUsd(want)}; nothing summed, nothing written. Draw add-ons as a new ArcSite project, or create the opportunity by hand` }
        out.proposals_without_opp.push(it); log('PROPOSAL WITHOUT OPP', it)
      }
      // The AI sheet is the truth for the value; ArcSite only when there is no
      // row. And the sheet itself gets checked: a signed proposal with no row,
      // or a row whose sale price disagrees with ArcSite, is a commission being
      // computed on the wrong number — listed, never written (the sheet is
      // read-only, always).
      const job = await jobRowForProject(pid).catch(() => null)
      const sheet = job ? await arcSheetTotal(pid, value, job) : null
      const disputed = sheet != null && want != null && !arcSame(sheet, want)
      if (!job) out.sheet_gaps.push({ project_id: pid, customer: op.name, install: inst, reason: 'missing from AI sheet', arcsite_total: want })
      else if (disputed) out.sheet_gaps.push({ project_id: pid, customer: op.name, install: inst, reason: 'AI sheet differs from ArcSite — value NOT changed, needs a human', sheet_price: sheet, arcsite_total: want, ghl_value: op.monetaryValue })
      // Consensus rule (see arcApplyChangeOrder): a disputed value is never
      // "fixed" to either side — only contracts are checked for that job.
      const wantValue = disputed ? null : (sheet != null ? sheet : want)
      // The newest signed PDF, identified by its byte size — a size match only
      // proves identity when no older revision shares that size, so every
      // signed PDF's size is read (HEAD, no download). See lib/contract-audit.
      const sizes = []
      for (const sgn of signed) sizes.push(await arcPdfSize(sgn.pdf_url))
      const newestSize = sizes[sizes.length - 1]
      const sizeUnique = newestSizeUnique(sizes)
      // The EOD check compares the calendar against THIS size (not GHL's last file, whose order is not chronological).
      out.values[pid].newest_size = newestSize; out.values[pid].size_unique = sizeUnique
      let ghlUnverified = null, ghlContractsBehind = null
      const stale = o => {
        const cur = o.monetaryValue != null ? Math.round(Number(o.monetaryValue) * 100) / 100 : null
        const c = ghlContractState({ signed, entries: oppContractEntries(o), newestSize, sizeUnique, newest })
        if (!c.behind && !c.verified) ghlUnverified = c.reason
        ghlContractsBehind = c.behind ? c.reason : null
        return c.behind ? c.reason : (wantValue != null && cur != null && !arcSame(cur, wantValue) ? `value ${arcUsd(cur)} vs ${arcUsd(wantValue)}` : null)
      }
      out.checked++; audited.add(op.id)
      const calJob = calByOpp ? calByOpp.get(op.id) || null : null
      const base = { project_id: pid, customer: op.name, opportunity_id: op.id, install: inst, calendar_job: calJob ? calJob.jobNumber : null, value: op.monetaryValue, signed_total: want, sheet_price: sheet, newest: `Proposal ${newest.document_number || newest.proposal_id}${newest.total ? ` (${arcUsd(newest.total)})` : ''}`, shared_project_id: dupNote || undefined }
      // ── GHL ─────────────────────────────────────────────────────────────
      let ghlPushedCalendar = false
      let ghlReason = stale(op)
      let opp = op
      if (ghlReason) {
        const fresh = (await ghlGet(`/opportunities/${op.id}`).catch(() => null)) || {}
        opp = fresh.opportunity || fresh
        ghlReason = opp.id ? stale(opp) : null
      }
      // GHL files the count says are complete, but which neither size nor file
      // name can prove hold the newest revision: not fixed, not passed — listed.
      if (!ghlReason && ghlUnverified) skip({ ...base, target: 'ghl', contracts: `${oppContractEntries(opp).length} attached / ${signed.length} signed` }, 'ghl', `could not verify the newest contract is attached: ${ghlUnverified}`)
      if (ghlReason) {
        const gap = { ...base, target: 'ghl', contracts: `${oppContractEntries(opp).length} attached / ${signed.length} signed`, reason: ghlReason }
        out.gaps.push(gap)
        const valueOff = wantValue != null && !arcSame(wantValue, opp.monetaryValue)
        if (dry) plan(gap, 'ghl', { action: 'change_order', source: 'arcsite', note: `${ghlContractsBehind ? 'rebuild contracts from ArcSite' : 'contracts kept'}${valueOff ? `, value → ${arcUsd(wantValue)}` : disputed ? ', value left (sheet ≠ ArcSite)' : ''}` })
        else if (capReached()) skip(gap, 'ghl', `daily fix cap (${maxFix}) reached — tomorrow's run continues`)
        else {
          const project = await arcGet(`/projects/${pid}`).catch(() => null)
          const c = (project && project.customer) || {}, a = c.address || {}
          const customer = { name: c.name || opp.name || 'Customer', phone: c.phone || null, email: c.email || null, address1: a.street || null, city: a.city || null, state: a.state || null, postalCode: a.zip_code || null }
          const r = await arcApplyChangeOrder(pid, { opp, contactId: opp.contactId || null, customer, signed, newTotal: want, via: 'daily_audit', contractsBehind: ghlContractsBehind, freezeValue: false })
          if (r.value_frozen) skip({ ...gap, contracts: undefined }, 'ghl', r.value_frozen)
          await arcLog(r)
          const cal = r.calendar && typeof r.calendar === 'object' ? (r.calendar.job ? r.calendar.job.jobNumber : r.calendar.error || null) : r.calendar
          // "Fixed" means the files really changed: read the opp back and judge it again.
          if (r.ok && ghlContractsBehind) {
            const back = (await ghlGet(`/opportunities/${op.id}`).catch(() => null)) || {}
            const after = ghlContractState({ signed, entries: oppContractEntries(back.opportunity || back), newestSize, sizeUnique, newest })
            if (after.behind) { r.ok = false; r.error = `attached files unchanged after the rebuild (${r.pdf}): ${after.reason}` }
            else r.verified_after = true
          }
          ghlPushedCalendar = !!(r.ok && r.calendar && typeof r.calendar === 'object' && r.calendar.job)
          const item = { ...gap, action: 'change_order', pdf: r.pdf, stage_moved: r.stage_moved, calendar: cal, verified_after: r.verified_after, before: { value: r.was, contracts: gap.contracts }, after: { value: r.now, contracts: r.pdf }, error: r.error || (r.ok ? undefined : r.pdf) }
          ;(r.ok ? out.fixed : out.failed).push(item); log(r.ok ? 'FIXED' : 'FAILED', item)
          await pause(500)
        }
      }
      // ── FIELDS, every run (Garrison, Nov 21 2026): Install Date from the Schedule
      //    tab → opp, contact and calendar; Project Manager from the calendar job
      //    → opp and contact; the Price field and the contact's Job/New Price →
      //    the consensus value (frozen by a hold, left alone when disputed).
      {
        const got = op.contactId ? await ghlGet(`/contacts/${op.contactId}`).catch(() => null) : null
        const contact = (got && got.contact) || null
        const cf = id => { const f = ((contact && contact.customFields) || []).find(x => x.id === id); return f ? f.value : null }
        const cur = {
          oppInstall: oppInstallDay(opp), contactInstall: cf(GHL_CONTACT_INSTALL_DATE_FIELD) ? String(cf(GHL_CONTACT_INSTALL_DATE_FIELD)).slice(0, 10) : null, calendarInstall: calJob ? String(calJob.installDate || '').slice(0, 10) || null : undefined,
          oppPm: oppFieldVal(opp, GHL_OPP_PM_FIELD), contactPm: cf(GHL_CONTACT_PM_FIELD),
          oppPrice: oppFieldVal(opp, GHL_OPP_FIELD_IDS.price), contactJobPrice: contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), contactNewPrice: contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD),
          oppBaseline: oppFieldVal(opp, GHL_OPP_FIELD_IDS.baseline), oppMarkup: oppFieldVal(opp, GHL_OPP_FIELD_IDS.markup), oppCommission: oppFieldVal(opp, GHL_OPP_FIELD_IDS.commission),
        }
        // Sheet money for the counted proposals (same rollup the deal update uses). Null when a
        // counted row is missing or the rollup's price is not the consensus value → nothing re-stamped.
        let wantMoney = null
        if (wantValue != null && !disputed && out.values[pid] && out.values[pid].counted_ids && out.values[pid].counted_ids.length) {
          const sheetFields = await readInstallSheet().catch(() => null)
          const pidRowsF = ((sheetFields && sheetFields.jobs && sheetFields.jobs.rows) || []).filter(r => String(r['Project ID'] || '').trim() === pid)
          const roll = sheetRollupFor(out.values[pid].counted_ids, pidRowsF)
          if (roll && arcSame(roll.jobPrice, wantValue)) wantMoney = { baseline: roll.baseline, markup: roll.markup, commission: op.pipelineId === GHL_PIPELINES.estimator.id ? null : roll.commission }
        }
        const calCancelled = calCancelledByOpp.get(op.id) || null
        if (calCancelled && !calJob && schedule.state !== 'cancelled' && String(op.status || '').toLowerCase() === 'open') {
          const cc = { ...base, target: 'fields', pm_job: calCancelled.jobNumber, pm_install: String(calCancelled.installDate || '').slice(0, 10) || null, pm_cancelled_at: String(calCancelled.canceledAt || '').slice(0, 10) || null, reason: `PM calendar job ${calCancelled.jobNumber} is cancelled but the Schedule tab still shows ${schedule.state === 'live' ? `a live booking on ${schedule.date}` : 'no cancellation'} — opp left open, nothing written; cancel it on the Schedule tab (or review) to settle` }
          out.calendar_cancelled.push(cc); log('CALENDAR CANCELLED', cc)
        }
        // A finished job (its install date has passed) never takes the Project
        // Manager of a later project that reuses its calendar job (Jacob Bietsch,
        // Laura Otero, Nov 21 2026: the calendar job's PM was switched to Eli
        // Larson for a second project weeks after the first was installed). A
        // calendar PM that differs on a finished job is reported as a later
        // project with no opp of its own; nothing is written.
        const calPm = calJob && calJob.pm && calJob.pm.name ? calJob.pm.name : null
        const jobDay = (schedule.state === 'live' ? schedule.date : null) || cur.oppInstall || cur.calendarInstall || null
        const finished = !!(jobDay && jobDay < out.day)
        let wantPm = calPm
        if (finished && calPm && String(calPm).trim() !== String(cur.oppPm || '').trim()) {
          wantPm = null
          const lp = { ...base, target: 'fields', reason: `installed ${jobDay}; the calendar job ${calJob.jobNumber} now shows Project Manager ${calPm} (the opp has ${cur.oppPm || 'none'}) — a later project reusing this job, with no opp of its own; nothing written` }
          out.later_projects.push(lp); log('LATER PROJECT', lp)
        }
        // Money (Baseline / Mark Up / Commission) is re-stamped from the AI sheet on EVERY
        // audited job, finished or upcoming (Garrison, Nov 27 2026). Until then finished jobs
        // were listed only (money_behind); the 61 listed that day were backfilled by hand.
        const wantFields = { install: schedule.state === 'live' ? schedule.date : null, pm: wantPm, value: wantValue, money: wantMoney }
        const fp = fieldPlan(cur, wantFields, { held: false, disputed })   // a hold freezes nothing
        if (fp.frozen.length) skip({ ...base, target: 'fields' }, 'fields', `manual hold: ${fp.frozen.join(', ')} stay as they are (would be ${arcUsd(wantValue)})`)
        if (fp.any && !scheduleOk) skip({ ...base, target: 'fields', reason: fp.reasons.join('; ') }, 'fields', `Schedule tab unavailable this run (${out.schedule_error}) — field writes held`)
        else if (fp.any) {
          const item = { ...base, target: 'fields', action: 'sync_fields', before: cur, after: { opp: fp.opp, contact: fp.contact, calendar: fp.calendar }, reason: fp.reasons.join('; ') }
          if (dry) { out.would_fix.push(item); log('WOULD FIX', item) }
          else if (capReached()) skip(item, 'fields', `daily fix cap (${maxFix}) reached — tomorrow's run continues`)
          else {
            const errs = []
            try {
              if (Object.keys(fp.opp).length && oppFieldDefs) {
                const writes = [fp.opp.install ? oppFieldWrite(GHL_OPP_FIELD_IDS.install_date, fp.opp.install, oppFieldDefs) : null, fp.opp.pm ? oppFieldWrite(GHL_OPP_PM_FIELD, fp.opp.pm, oppFieldDefs) : null, fp.opp.price != null ? oppFieldWrite(GHL_OPP_FIELD_IDS.price, fp.opp.price, oppFieldDefs) : null, fp.opp.baseline != null ? oppFieldWrite(GHL_OPP_FIELD_IDS.baseline, fp.opp.baseline, oppFieldDefs) : null, fp.opp.markup != null ? oppFieldWrite(GHL_OPP_FIELD_IDS.markup, fp.opp.markup, oppFieldDefs) : null, fp.opp.commission != null ? oppFieldWrite(GHL_OPP_FIELD_IDS.commission, fp.opp.commission, oppFieldDefs) : null].filter(Boolean)
                if (writes.length) await ghlUpdateOpp(op.id, { customFields: writes })
              }
            } catch (e) { errs.push('opp: ' + (e.message || 'failed')) }
            try {
              if (contact && Object.keys(fp.contact).length) {
                const fields = [fp.contact.install ? { id: GHL_CONTACT_INSTALL_DATE_FIELD, value: fp.contact.install } : null, fp.contact.pm ? { id: GHL_CONTACT_PM_FIELD, value: fp.contact.pm } : null, fp.contact.jobPrice != null ? { id: GHL_CONTACT_JOB_PRICE_FIELD, value: fp.contact.jobPrice } : null, fp.contact.newPrice != null ? { id: GHL_CONTACT_NEW_PRICE_FIELD, value: fp.contact.newPrice } : null].filter(Boolean)
                if (fields.length) await ghlContactSetFields(op.contactId, fields)
              }
            } catch (e) { errs.push('contact: ' + (e.message || 'failed')) }
            try {
              if (fp.calendar.install && CALENDAR_SYNC_URL && CALENDAR_SYNC_SECRET) {
                const resp = await fetch(`${CALENDAR_SYNC_URL}/api/install-dates/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sync-secret': CALENDAR_SYNC_SECRET }, body: JSON.stringify({ dry: false, rows: [{ ghlOpportunityId: op.id, installDate: fp.calendar.install, cancelled: false, proposalId: schedule.row && schedule.row.proposal, eventId: schedule.row && schedule.row.eventId, revision: schedule.row && schedule.row.revision }] }) })
                const j = await resp.json().catch(() => ({})); const res = (j.results || [])[0]
                item.calendar_outcome = res ? res.outcome : `HTTP ${resp.status}`
                if (!resp.ok) errs.push('calendar: HTTP ' + resp.status)
              }
            } catch (e) { errs.push('calendar: ' + (e.message || 'failed')) }
            if (errs.length) { item.error = errs.join('; '); out.failed.push(item); log('FAILED', item) } else { out.fixed.push(item); log('FIXED', item) }
            await pause(300)
          }
        }
      }
      // ── The CONTACT, on its own: the calendar's 6h sync and the PM workflows
      //    read the contact's Job Price / New Price and its contract field, so a
      //    stale contact re-infects the opp (Jonathan Kim, Nov 20 2026).
      if (op.contactId && newest) {
        const got = await ghlGet(`/contacts/${op.contactId}`).catch(() => null)
        const contact = (got && got.contact) || null
        if (contact) {
          out.contact = out.contact || { checked: 0, current: 0, price_behind: 0, contract_behind: 0, unverified: 0 }
          out.contact.checked++
          const jp = contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), np = contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD)
          const priceBehind = false   // prices are synced by the field step above (held → frozen, reported there)
          void jp; void np
          const files = contactContractEntries(contact)
          const sizes = files.map(f => f.size).filter(Boolean)
          // The contact's contract field is REPORTED, never written (see
          // arcRefreshContactSale): a bare-URL entry has no size, so it is
          // 'unverified' — never "no contract", never pushed again.
          const contractState = !files.length ? 'no_contract' : (!newestSize || !sizes.length) ? 'unverified' : sizes.includes(newestSize) ? 'current' : (sizeUnique ? 'behind' : 'ambiguous')
          out.contact.contract = out.contact.contract || { current: 0, behind: 0, no_contract: 0, unverified: 0, ambiguous: 0 }
          out.contact.contract[contractState] = (out.contact.contract[contractState] || 0) + 1
          const contractBehind = false
          if (contractState === 'unverified' || contractState === 'ambiguous') out.contact.unverified++
          if (!priceBehind && !contractBehind) out.contact.current++
          else {
            const reasons = []
            if (priceBehind) { out.contact.price_behind++; reasons.push(`contact Job Price ${jp == null ? 'empty' : arcUsd(jp)} / New Price ${np == null ? 'empty' : arcUsd(np)} vs ${arcUsd(wantValue)}`) }
            const gap = { ...base, target: 'contact', reason: reasons.join('; ') }
            out.gaps.push(gap)
            const src = null
            if (arcIsCancelled(cancelledProjects, pid, signed)) skip(gap, 'contact', 'cancelled on the Schedule tab — contact left alone')
            else if (dry) plan(gap, 'contact', { action: 'contact_refresh', source: src ? src.source : null, value: priceBehind ? arcUsd(wantValue) : 'unchanged', contract: contractBehind ? 'append newest' : 'unchanged' })
            else if (capReached()) skip(gap, 'contact', `daily fix cap (${maxFix}) reached — tomorrow's run continues`)
            else {
              const r = await arcRefreshContactSale({ contactId: op.contactId, total: priceBehind ? wantValue : null, contractUrl: src ? src.url : null })
              const item = { ...gap, action: 'contact_refresh', source: src ? src.source : undefined, contract: r.contract, error: r.ok ? undefined : r.error }
              ;(r.ok ? out.fixed : out.failed).push(item); log(r.ok ? 'FIXED' : 'FAILED', item)
              await pause(300)
            }
          }
        }
      }
      // ── PM calendar, on its own ───────────────────────────────────────────
      // Judged against ArcSite's newest signed PDF directly: a GHL rebuild that
      // failed, a held or disputed value, or GHL simply being right already
      // never decides whether the calendar gets the newest contract.
      if (!out.calendar || out.calendar.error) {
        if (!ghlReason) out.ok++
        if (out.calendar && out.calendar.error && (signed.length > 1 || ghlReason)) skip({ ...base, target: 'calendar' }, 'calendar', `calendar not checked: ${out.calendar.error}`)
        continue
      }
      if (ghlPushedCalendar) { out.calendar.current++; continue }   // the change order just re-filed every contract there
      const ledger = (await arcCalendarLedger())[op.id] || null
      const cs = calendarContractState({ signed, newestSize, sizeUnique, job: calJob, ledger, newest })
      if (cs.state === 'no_job') { out.calendar.no_job++; if (!ghlReason) out.ok++; continue }
      if (cs.state === 'current' || cs.state === 'current_by_ledger') { out.calendar.current++; if (cs.state === 'current_by_ledger') out.calendar.by_ledger = (out.calendar.by_ledger || 0) + 1; if (!ghlReason) out.ok++; continue }
      if (cs.state === 'unverified') { out.calendar.unverified++; skip({ ...base, target: 'calendar' }, 'calendar', cs.reason); continue }
      // 'ambiguous' (an older revision shares the newest size): a push settles it —
      // the calendar ignores a file it already holds (filesImported 0), so this
      // writes nothing when the job is current, and the ledger then remembers.
      out.calendar[cs.state === 'no_contract' ? 'no_contract' : cs.state === 'ambiguous' ? 'ambiguous' : 'behind'] = (out.calendar[cs.state === 'no_contract' ? 'no_contract' : cs.state === 'ambiguous' ? 'ambiguous' : 'behind'] || 0) + 1
      const gap = { ...base, target: 'calendar', calendar: `${(calJob.contracts || []).length} on calendar job ${calJob.jobNumber || '?'}`, reason: cs.reason, ambiguous: cs.state === 'ambiguous' || undefined }
      out.gaps.push(gap)
      const src = calendarPushSource({ entries: oppContractEntries(opp), newestSize, newest, customerName: op.name })
      if (src) src.proposal_id = String(newest.proposal_id || '')
      if (!src) { skip(gap, 'calendar', 'no downloadable copy of the newest signed PDF'); continue }
      if (dry) { plan(gap, 'calendar', { action: 'calendar_push', source: src.source, file: src.name, value: wantValue != null ? arcUsd(wantValue) : `${arcUsd(calJob.value)} (left as is${disputed ? ' — sheet ≠ ArcSite' : ''})` }); continue }
      if (capReached()) { skip(gap, 'calendar', `daily fix cap (${maxFix}) reached — tomorrow's run continues`); continue }
      const project = await arcGet(`/projects/${pid}`).catch(() => null)
      const c = (project && project.customer) || {}
      // A disputed (or unknown) value leaves the calendar's value exactly as it
      // is: the ingest only changes a value that differs from what it is sent.
      const push = source => arcCalendarPushContract({ oppId: op.id, contactId: op.contactId || null, projectId: pid, customerName: c.name || op.name, job: calJob, source,
        newTotal: wantValue != null ? wantValue : calJob.value, previousTotal: calJob.value, newestLabel: base.newest })
      let used = src
      let r = await push(src)
      // "Nothing imported" from a GHL-hosted copy does not prove the calendar
      // has the file: the calendar keys a GHL file by the last part of its URL,
      // and GHL files named like the calendar's own ("isaac-rosas-contract-3.pdf")
      // collide with what it already stores (Nov 20 2026: nine jobs "confirmed"
      // while still holding the old design). When the sizes said BEHIND, the
      // same PDF is pushed again straight from ArcSite, whose URL cannot
      // collide; only a second "nothing imported" counts as already there.
      if (r.ok && r.imported === 0 && cs.state === 'behind' && src.source === 'ghl' && newest.pdf_url) {
        used = { source: 'arcsite', url: newest.pdf_url, name: `${c.name || op.name || 'Customer'} - contract ${newest.document_number || newest.proposal_id}.pdf`.replace(/[\/\\]/g, '-'), proposal_id: src.proposal_id }
        const r2 = await push(used)
        if (r2.ok) { r = r2; r.retried_from_ghl = true } else used = src
      }
      const item = { ...gap, action: 'calendar_push', source: used.source, retried: r.retried_from_ghl || undefined, calendar: r.ok ? (r.job && r.job.jobNumber) || calJob.jobNumber : null, imported: r.imported, error: r.ok ? undefined : r.error }
      if (r.ok && r.imported === 0) { item.already_had_it = true; item.reason = `${cs.reason} — the calendar already held it (nothing imported${r.retried_from_ghl ? ', from GHL and from ArcSite' : ''}); recorded so it is not pushed again` }
      ;(r.ok ? out.fixed : out.failed).push(item); log(r.ok ? (item.already_had_it ? 'CONFIRMED' : 'FIXED') : 'FAILED', item)
      await pause(500)
    } catch (e) { const item = { project_id: pid, customer: op.name, install: inst, error: e.message || 'audit failed' }; out.failed.push(item); log('FAILED', item) }
  }
  // ── Identity pass over EVERY non-lost opp with a Project ID, whatever its date
  //    (the Oct 14 2026 backfill adopted opps by contact/phone and stamped Project
  //    IDs on the wrong customer; those opps predate the audit window):
  //    • a $0 opp whose Project ID's customer (Sheet / ArcSite) is not this person
  //      → Project ID removed, carried-over contact prices cleared (Courtney Spillers);
  //    • a $0 opp with a Project ID while the same contact has a WON deal without
  //      one → the Project ID moves to the won deal (Cassandra Bojarski).
  //    An opp with a real value and a name that does not match is only reported.
  out.identity = { checked: 0, mismatches: [] }
  if (!lookupBlocked) {
    try {
      const sheetAll = await readInstallSheet().catch(() => null)
      const custByPid = new Map()
      for (const r of ((sheetAll && sheetAll.jobs && sheetAll.jobs.rows) || [])) { const p = String(r['Project ID'] || '').trim(); if (p && !custByPid.has(p)) custByPid.set(p, String(r['Customer'] || '').trim()) }
      const all = (scan.opportunities || []).map(l => l.raw).filter(o => o && String(o.status || '').toLowerCase() !== 'lost')
      const byContact = new Map(); for (const o of all) { if (!o.contactId) continue; if (!byContact.has(o.contactId)) byContact.set(o.contactId, []); byContact.get(o.contactId).push(o) }
      for (const o of all) {
        const pid = oppProjectId(o); if (!pid) continue
        out.identity.checked++
        const zero = !(Number(o.monetaryValue) > 0)
        const sheetCust = custByPid.get(pid) || null
        let ident = sheetCust ? projectBelongsToOpp({ arcCustomer: sheetCust, oppName: o.name, contactName: null }) : { ok: true }
        if (!ident.ok) { const pr = await arcProject(pid); if (pr) ident = projectBelongsToOpp({ arcCustomer: pr.customer && pr.customer.name, arcProject: pr.name, oppName: o.name, contactName: null }) }
        if (!ident.ok) {
          const rec = { project_id: pid, customer: o.name, opportunity_id: o.id, value: o.monetaryValue, sheet_customer: sheetCust, reason: ident.reason }
          out.identity.mismatches.push(rec)
          if (!zero) { out.project_mismatch.push({ ...rec, reason: `${ident.reason} — opportunity has a value, left for a human` }); continue }
          const ci = { ...rec, target: 'ghl', action: 'clear_project_id', before: { project_id: pid }, after: { project_id: null }, reason: `${ident.reason} — $0 opportunity, Project ID removed` }
          const got = o.contactId ? await ghlGet(`/contacts/${o.contactId}`).catch(() => null) : null; const contact = (got && got.contact) || null
          const cp = contact ? carryoverPlan({ contactJobPrice: contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), contactNewPrice: contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD), hasSignedContract: false, otherDealValues: [] }) : { action: null }
          if (cp.action === 'clear') { ci.contact_before = { job_price: contactFieldNumber(contact, GHL_CONTACT_JOB_PRICE_FIELD), new_price: contactFieldNumber(contact, GHL_CONTACT_NEW_PRICE_FIELD) }; ci.contact_after = { job_price: null, new_price: null }; ci.reason += `; ${cp.reason}` }
          if (dry) { out.would_fix.push(ci); log('WOULD FIX', ci); continue }
          if (capReached()) { skip(ci, 'ghl', `daily fix cap (${maxFix}) reached — tomorrow's run continues`); continue }
          try {
            await ghlUpdateOpp(o.id, { customFields: [{ id: GHL_OPP_FIELD_IDS.project_id, field_value: '' }] })
            if (cp.action === 'clear') await ghlContactSetFields(o.contactId, [{ id: GHL_CONTACT_JOB_PRICE_FIELD, value: '' }, { id: GHL_CONTACT_NEW_PRICE_FIELD, value: '' }])
            out.fixed.push(ci); log('FIXED', ci)
          } catch (e) { ci.error = e.message; out.failed.push(ci); log('FAILED', ci) }
          await pause(300)
          continue
        }
        if (zero) {
          const won = (byContact.get(o.contactId) || []).filter(x => x.id !== o.id && String(x.status || '').toLowerCase() === 'won' && !oppProjectId(x))
          if (won.length === 1) {
            const w = won[0]
            const mi = { project_id: pid, customer: o.name, opportunity_id: o.id, target: 'ghl', action: 'move_project_id', before: { from: o.id, from_value: o.monetaryValue, to: w.id, to_project_id: null }, after: { from_project_id: null, to: w.id, to_project_id: pid }, reason: `$0 opportunity carries the Project ID while the same contact's won deal (${w.name}, ${arcUsd(w.monetaryValue)}) has none — Project ID moved to the won deal` }
            if (dry) { out.would_fix.push(mi); log('WOULD FIX', mi); continue }
            if (capReached()) { skip(mi, 'ghl', `daily fix cap (${maxFix}) reached — tomorrow's run continues`); continue }
            try {
              await ghlUpdateOpp(w.id, { customFields: [{ id: GHL_OPP_FIELD_IDS.project_id, field_value: pid }] })
              await ghlUpdateOpp(o.id, { customFields: [{ id: GHL_OPP_FIELD_IDS.project_id, field_value: '' }] })
              const back = (await ghlGet(`/opportunities/${w.id}`).catch(() => null)) || {}
              mi.read_back = { to_project_id: oppProjectId(back.opportunity || back) }
              out.fixed.push(mi); log('FIXED', mi)
            } catch (e) { mi.error = e.message; out.failed.push(mi); log('FAILED', mi) }
            await pause(300)
          }
        }
      }
    } catch (e) { out.identity.error = String(e.message || e).slice(0, 160) }
  }
  out.candidates = cands.length   // includes live copies queued in a duplicate's place
  // ── Missing records (Garrison, Nov 21 2026): a Sheet-approved project with a
  //    signed ArcSite contract and NO GHL opportunity (JJ Patchin) → created
  //    through the normal sale path, quietly (no team text for an old sale); an
  //    opportunity with a Sheet row but NO commission-site deal (Dave Soelberg)
  //    → the deal is created from the Sheet row and ArcSite.
  out.created = { opportunities: [], deals: [] }
  if (!scheduleOk) out.created.error = `Schedule tab unavailable (${out.schedule_error}) — nothing created this run`
  if (!lookupBlocked && scheduleOk) {
    try {
      const sheet = await readInstallSheet().catch(() => null)
      const jrows = (sheet && sheet.jobs && sheet.jobs.rows) || []
      const seenPid = new Set()
      for (const row of jrows) {
        const pid = String(row['Project ID'] || '').trim(), approved = toYMD(row['Approved Date']) || ''
        if (!pid || seenPid.has(pid) || !approved || approved < floor || !/approved/i.test(String(row['Status'] || 'APPROVED'))) continue
        seenPid.add(pid)
        if (scanProjectMatches(scan, pid).length) continue
        const item = { project_id: pid, customer: String(row['Customer'] || '').trim(), target: 'ghl', action: 'create_opportunity', reason: `approved on the Sheet ${approved} for ${String(row['Approved Total'] || '').trim()} (${String(row['Sales Rep'] || '').trim()}) — no GHL opportunity carries this Project ID` }
        if (dry) { out.would_fix.push(item); log('WOULD FIX', item); continue }
        if (capReached()) { skip(item, 'ghl', `daily fix cap (${maxFix}) reached — tomorrow's run continues`); continue }
        try {
          const r = await arcsiteToGhl(JSON.stringify({ status: 'APPROVED', project_id: pid }), { quiet: true })
          await arcLog(r)
          item.result = { ok: r.ok, action: r.action, opportunity_id: r.opportunity_id, error: r.error }
          if (r.ok && r.opportunity_id) { out.fixed.push(item); out.created.opportunities.push(item); log('FIXED', item) } else { item.error = r.error || 'sale path did not create'; out.failed.push(item); log('FAILED', item) }
        } catch (e) { item.error = e.message; out.failed.push(item); log('FAILED', item) }
        await pause(500)
      }
    } catch (e) { out.created.error = String(e.message || e).slice(0, 160) }
    // Commission-site deals: every candidate with a Sheet row and a value, no deal with its Project ID.
    try {
      const dealPlanned = new Set()   // one deal per Project ID per run
      for (const { op, pid } of cands) {
        // Only the opp that was audited for this Project ID: a duplicate copy (Todd
        // Vietzen "Turf Replacement"), an unresolved pair or a cancelled booking never gets a deal.
        if (!audited.has(op.id) || dealPlanned.has(pid)) continue
        if (String(op.status || '').toLowerCase() !== 'open' && String(op.status || '').toLowerCase() !== 'won') continue
        if (!out.values[pid] || out.values[pid].total == null) continue
        const have = await restGet(`/rest/v1/deals?project_id=eq.${encodeURIComponent(pid)}&select=${DEAL_AUDIT_COLS}&limit=1`).catch(() => null)
        if (!Array.isArray(have)) continue
        // Split deals: the site's "Create as a separate deal" gives the add-on its own
        // deal with Project ID <pid>-2 (-3…). Those are NOT the Sheet's Project ID, so
        // the exact lookup above never sees them — and until Nov 22 2026 the audit
        // then re-priced the parent to main + add-on, paying the add-on twice.
        const splits = await restGet(`/rest/v1/deals?project_id=like.${encodeURIComponent(pid + '-*')}&select=id,project_id,deal_name,job_price,baseline_revenue,status&order=project_id.asc`).catch(() => null)
        if (!Array.isArray(splits)) continue   // could not read the split deals — decide nothing on this project today
        const splitDeals = splits.filter(d => new RegExp('^' + pid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-\\d+$').test(String(d.project_id || '')))
        const row = await jobRowForProject(pid).catch(() => null)
        if (!row) continue
        const sheetNow = await readInstallSheet().catch(() => null)
        const pidRows = ((sheetNow && sheetNow.jobs && sheetNow.jobs.rows) || []).filter(r => String(r['Project ID'] || '').trim() === pid)
        const raw = pidRows[0] || {}
        const approvedDate = toYMD(raw['Approved Date']) || null, rep = String(raw['Sales Rep'] || '').replace(/\(you\)/i, '').trim() || null
        // Estimators (salaried) never have commission-site deals — the site does not import them.
        if (rep && isEstimatorRep(rep)) continue
        // Rule (Garrison, Nov 21 2026): deals are for Outside Sales opps only, and
        // only for jobs sold on or after the commission site's first deal day. The
        // sale day is the EARLIEST evidence — ArcSite project created, GHL opp
        // created, Sheet Approved Date — so a re-sign never makes an old job look new.
        const proj = await arcProject(pid)
        const evidence = [['ArcSite project created', toYMD(proj && proj.created_at) || null], ['GHL opp created', toYMD(op.createdAt) || null], ['Sheet Approved Date', approvedDate]].filter(e => e[1])
        const earliest = evidence.slice().sort((a, b) => a[1] < b[1] ? -1 : 1)[0] || null
        const skipDeal = reason => { const it = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'site', sold: earliest ? earliest[1] : null, sold_evidence: earliest ? earliest[0] : null, pipeline: op.pipelineId === GHL_PIPELINES.outside.id ? 'Outside Sales' : op.pipelineId === GHL_PIPELINES.estimator.id ? 'Inside Sales' : String(op.pipelineId), would_have: { deal_name: op.name, job_price: out.values[pid].total, sale_date: approvedDate, closer: rep }, reason }; out.deals_skipped.push(it); log('DEAL NOT CREATED', it) }
        if (op.pipelineId !== GHL_PIPELINES.outside.id) { skipDeal(`${op.pipelineId === GHL_PIPELINES.estimator.id ? 'Inside Sales' : 'pipeline ' + op.pipelineId} opp — commission-site deals are created for Outside Sales only; report only`); continue }
        if (earliest && earliest[1] < ARC_SITE_FIRST_DEAL_DAY) { skipDeal(`sold ${earliest[1]} (${earliest[0]}), before the commission site's first deal on ${ARC_SITE_FIRST_DEAL_DAY}; report only`); continue }
        dealPlanned.add(pid)
        if (have.length) {
          // ── Change order → the existing deal (Garrison, Nov 21 2026). The Sheet's
          // row for the NEWEST signed proposal carries the job price, the baseline
          // and the commission the site should hold. A deal that is not Paid is
          // updated (job price + baseline; the site recomputes commission). A Paid
          // deal is never rewritten: it is listed with old and new numbers.
          const deal = have[0]
          if (!(out.values[pid].signed >= 2) || deal.job_price == null) continue   // the owned proposal was re-signed (a revision); an add-on elsewhere on the project never reaches here
          if (splitDeals.length) {
            const it = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'site', action: 'hold_split_deal', deal_id: deal.id, deal_status: deal.status, newest: out.values[pid].newest,
              parent: { deal_id: deal.id, job_price: deal.job_price, baseline_revenue: deal.baseline_revenue, status: deal.status },
              splits: splitDeals.map(s => ({ deal_id: s.id, project_id: s.project_id, deal_name: s.deal_name, job_price: s.job_price, baseline_revenue: s.baseline_revenue, status: s.status })),
              arcsite_total: out.values[pid].total, counted: out.values[pid].counted_ids,
              reason: `split deal${splitDeals.length > 1 ? 's' : ''} ${splitDeals.map(s => `${s.project_id} (${arcUsd(s.job_price)}, ${s.status || '?'})`).join(', ')} already carr${splitDeals.length > 1 ? 'y' : 'ies'} the add-on — the parent (${arcUsd(deal.job_price)}, ${deal.status || '?'}) is not re-priced to the ArcSite sum ${arcUsd(out.values[pid].total)}; review by hand` }
            out.deals_split_held.push(it); log('DEAL SPLIT — HELD', it); continue
          }
          // The Sheet rows for exactly the proposals the value counts (newest redraw +
          // add-ons), summed: an add-on's row holds only the add-on (Amanda
          // Pogorzelski 2: $15,895.75 + $1,802.60), never the whole job.
          const roll = sheetRollupFor(out.values[pid].counted_ids, pidRows)
          if (!roll) continue   // the Sheet lags a signing: not final, never $0
          const newJob = roll.jobPrice, newBase = roll.baseline, newComm = roll.commission
          const differs = (a, b) => a == null || b == null ? a !== b : Math.abs(Number(a) - Number(b)) > 1
          if (!differs(deal.job_price, newJob) && !differs(deal.baseline_revenue, newBase)) continue
          const coDate = roll.changeOrder || null
          const upd = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'site', action: 'update_deal', deal_id: deal.id, deal_status: deal.status, change_order: coDate, newest: out.values[pid].newest,
            before: { job_price: deal.job_price, baseline_revenue: deal.baseline_revenue, commission: null, ...Object.fromEntries(DEAL_STORED_AMOUNTS.map(k => [k, deal[k] ?? null])) },
            after: { job_price: newJob, baseline_revenue: newBase, commission: newComm, ...Object.fromEntries(DEAL_STORED_AMOUNTS.map(k => [k, null])) },
            // Same write as the site's "Apply new numbers": stored per-person amounts are
            // cleared so the engine recomputes from the new numbers. Stored amounts WIN
            // over computed ones (src/utils/commission.js), so leaving them meant the
            // payout did not change even though the numbers did (Nov 22 2026).
            patch: { job_price: newJob, baseline_revenue: newBase, ...Object.fromEntries(DEAL_STORED_AMOUNTS.map(k => [k, null])) },
            reason: `change order signed ${coDate || '?'} (${out.values[pid].newest}): job price ${arcUsd(deal.job_price)} → ${arcUsd(newJob)}, baseline ${arcUsd(deal.baseline_revenue)} → ${arcUsd(newBase)}; the site recomputes commission (Sheet says ${newComm == null ? '?' : arcUsd(newComm)})` }
          if (/^paid$/i.test(String(deal.status || ''))) { upd.reason = `PAID deal — not rewritten; ` + upd.reason; out.deals_paid_changed.push(upd); log('PAID DEAL CHANGED', upd); continue }
          if (dry) { out.would_fix.push(upd); log('WOULD FIX', upd); continue }
          if (capReached()) { skip(upd, 'site', `daily fix cap (${maxFix}) reached — tomorrow's run continues`); continue }
          try {
            await restWrite('PATCH', `/rest/v1/deals?id=eq.${encodeURIComponent(deal.id)}`, upd.patch)
            const back = await restGet(`/rest/v1/deals?id=eq.${encodeURIComponent(deal.id)}&select=id,job_price,baseline_revenue,status,${DEAL_STORED_AMOUNTS.join(',')}&limit=1`).catch(() => [])
            upd.read_back = back && back[0]
            const amountsCleared = back && back[0] && DEAL_STORED_AMOUNTS.every(k => back[0][k] == null)
            if (back && back[0] && !differs(back[0].job_price, newJob) && !differs(back[0].baseline_revenue, newBase) && amountsCleared) { out.fixed.push(upd); log('FIXED', upd) } else { upd.error = amountsCleared === false ? 'deal numbers updated but a stored amount is still set on read-back' : 'deal not updated on read-back'; out.failed.push(upd); log('FAILED', upd) }
          } catch (e) { upd.error = e.message; out.failed.push(upd); log('FAILED', upd) }
          await pause(300)
          continue
        }
        const item = { project_id: pid, customer: op.name, opportunity_id: op.id, target: 'site', action: 'create_deal', reason: `on the Sheet (approved ${approvedDate || '?'}, ${rep || 'rep unknown'}) and in GHL, no commission-site deal with this Project ID`, after: { deal_name: op.name, job_price: out.values[pid].total, baseline_revenue: row.baseline ?? null, sale_date: approvedDate, status: 'Pending Install', closer: rep } }
        if (dry) { out.would_fix.push(item); log('WOULD FIX', item); continue }
        if (capReached()) { skip(item, 'site', `daily fix cap (${maxFix}) reached — tomorrow's run continues`); continue }
        try {
          const resolvePerson = await loadRosterResolver()
          const deal = { deal_name: op.name, project_id: pid, status: 'Pending Install', sale_date: approvedDate, install_date: scheduleState(schedByPid[pid]).date || null, job_price: out.values[pid].total, baseline_revenue: row.baseline ?? null, closer_id: rep ? (resolvePerson(null, rep) || null) : null }
          await restWrite('POST', '/rest/v1/deals', deal)
          const back = await restGet(`/rest/v1/deals?project_id=eq.${encodeURIComponent(pid)}&select=id,deal_name,job_price,status&limit=1`).catch(() => [])
          item.read_back = back && back[0]
          if (back && back[0]) { out.fixed.push(item); out.created.deals.push(item); log('FIXED', item) } else { item.error = 'deal not found after insert'; out.failed.push(item); log('FAILED', item) }
        } catch (e) { item.error = e.message; out.failed.push(item); log('FAILED', item) }
        await pause(300)
      }
    } catch (e) { out.created.deal_error = String(e.message || e).slice(0, 160) }
  }
  // Coverage: every candidate ends in exactly one place — checked (contracts /
  // value / fields), a cancelled booking, a duplicate copy, a Closed-stage copy,
  // listed for review, unsigned, a Project ID mismatch, or an ArcSite read
  // error. Anything else is a hole in the audit and is named here.
  if (!lookupBlocked) {
    const listed = new Set([...audited, ...arcErrored])
    for (const l of [out.cancelled_bookings, out.duplicate_copies, out.closed_copies || [], out.skipped_jobs, out.unsigned_closed, out.project_mismatch]) for (const it of l) if (it && it.opportunity_id) listed.add(it.opportunity_id)
    out.not_checked = cands.filter(c => !listed.has(c.op.id)).map(c => ({ project_id: c.pid, customer: c.op.name, opportunity_id: c.op.id, status: c.op.status, reason: 'left no trace — a hole in the audit, needs a look' }))
    for (const it of out.not_checked) log('NOT CHECKED', it)
  }
  return finish()
}
async function arcContractAuditLast() {
  if (!SUPABASE_URL || !SERVICE_KEY) return null
  const rows = await restGet(`/rest/v1/app_settings?key=eq.${ARC_AUDIT_KEY}&select=value`).catch(() => [])
  return (Array.isArray(rows) && rows[0] && rows[0].value) || null
}
let _arcAuditRunning = false
async function arcContractAuditTick() {
  if (_arcAuditRunning) return
  const { day, hour } = phoenixNow()
  if (hour !== ARC_AUDIT_HOUR) return
  const last = ARC_AUDIT_DRY ? (await arcSetting(ARC_AUDIT_DRY_KEY).catch(() => null) || {}).value : await arcContractAuditLast()
  if (last && last.day === day) return   // already ran today (survives a redeploy)
  _arcAuditRunning = true
  try { await arcContractAudit({ fix: true, dry: ARC_AUDIT_DRY }) } finally { _arcAuditRunning = false }
}

async function arcValueSweep() {
  const out = { scanned: 0, verified: 0, confirmed: 0, reprocessed: [], skipped: null }
  if (!ARCSITE_API_TOKEN || !GHL_WRITE_TOKEN || !SUPABASE_URL || !SERVICE_KEY) { out.skipped = 'not configured'; return out }
  // Newest committed proposal per project across the recent pages (list is
  // newest-first, so the first APPROVED we see for a project is the current one).
  // Its proposal_id is the change-order signal: a 2nd/3rd/… signing is a NEW
  // proposal id even when the total didn't move — watching the value alone let
  // a same-price re-sign (new signed contract, nothing to append) slip by forever.
  const latest = new Map()
  for (let page = 1; page <= ARC_VALUE_PAGES; page++) {
    let arr
    try { arr = await arcGet(`/proposals?per_page=20&page=${page}`) } catch { break }
    if (!Array.isArray(arr) || !arr.length) break
    for (const p of arr) {
      const pid = String(p.project_id || '').trim()
      if (!pid || latest.has(pid)) continue
      const total = Number(p.total)
      if (!arcCommitted(p.status) || !isFinite(total)) continue
      latest.set(pid, { total, proposal_id: String(p.proposal_id || ''), project_id: pid, customer_name: p.customer_name, customer_email: p.customer_email })
    }
  }
  out.scanned = latest.size
  if (!latest.size) return out
  const seen = await arcValueSeenRead()
  let changed = false
  for (const [pid, info] of latest) {
    if (out.verified >= ARC_VALUE_MAX_PROJECTS) break
    let want = Math.round(info.total * 100) / 100
    const s = seen[pid]
    // Confirmed at this total AND this newest proposal → nothing to do. (Entries
    // written before the proposal id was tracked are a bare number, so they get
    // one more verification, which also checks their contracts.)
    if (s && typeof s === 'object' && Math.round(Number(s.t) * 100) / 100 === want && s.p === info.proposal_id) continue
    out.verified++
    const mark = { t: want, p: info.proposal_id }
    try {
      const opp = await arcOppForProposal(info)
      if (!opp) {
        // Missed sale entirely → the real mapping creates it (contact, opp, fields, text).
        const r = await arcsiteToGhl(JSON.stringify({ status: 'APPROVED', project_id: pid })).catch(e => ({ ok: false, error: e.message }))
        await arcLog({ ...(r || { ok: false }), via: 'value_sweep' })
        out.reprocessed.push({ project_id: pid, customer: info.customer_name, was: null, now: want, action: r && r.action, ok: !!(r && r.ok && !r.ignored) })
        if (r && r.ok && !r.ignored && r.fields_ok !== false) { seen[pid] = mark; changed = true }
        continue
      }
      if (arcHeld(opp)) out.held = (out.held || 0) + 1   // on the watch list: counted, then treated like any other job
      const cur = opp.monetaryValue != null ? Math.round(Number(opp.monetaryValue) * 100) / 100 : null
      const allSigned = await arcSignedContracts(pid)
      // The proposal this opportunity owns — never the project's sum (Nov 23 2026).
      const value = arcJobTotal(allSigned, cur)
      const signed = value.signed.length ? value.signed : allSigned
      if (value.total != null) { want = value.total; mark.t = want }
      const attached = oppContractEntries(opp).length
      // Always enqueue the guarded field-aware check before legacy total/count short-circuit.
      verifiedSheetQueue(pid)
      // Value right AND every signed contract on the opp → confirmed.
      if (arcSame(cur, want) && signed.length <= attached) { seen[pid] = mark; changed = true; out.confirmed++; continue }
      // Stale value (missed change order) or a signed contract the opp doesn't
      // carry → the targeted change-order path, never the full reprocess.
      const project = await arcGet(`/projects/${pid}`).catch(() => null)
      const c = (project && project.customer) || {}, a = c.address || {}
      const customer = { name: c.name || info.customer_name || 'Customer', phone: c.phone || null, email: c.email || info.customer_email || null, address1: a.street || null, city: a.city || null, state: a.state || null, postalCode: a.zip_code || null }
      const r = await arcApplyChangeOrder(pid, { opp, contactId: opp.contactId || null, customer, signed, newTotal: want, via: 'value_sweep' }).catch(e => ({ ok: false, error: e.message }))
      await arcLog(r)
      out.reprocessed.push({ project_id: pid, customer: customer.name, was: cur, now: r.now, value_source: r.value_source, sheet_lag: r.sheet_lag, action: 'change_order', contracts: r.contracts, pdf: r.pdf, ok: !!r.ok })
      // Settled only once the AI sheet agrees with ArcSite — a lagging sheet row
      // means the value isn't final yet, so re-verify next tick rather than stamp.
      if (r.ok && !r.sheet_lag) { seen[pid] = mark; changed = true }
    } catch { /* retry next tick */ }
  }
  if (changed) {
    const keys = Object.keys(seen)
    const map = keys.length > ARC_VALUE_SEEN_CAP
      ? Object.fromEntries(keys.slice(-ARC_VALUE_SEEN_CAP).map(k => [k, seen[k]]))
      : seen
    await arcValueSeenWrite(map)
  }
  out.scan_alarm = await arcScanOutageCheck().catch(() => ({ alarmed: false }))
  return out
}

// ── Duplicate-opportunity audit ─────────────────────────────────────────────
// One Project ID should map to exactly ONE opportunity; two usually means a job
// landed in BOTH the outside and estimator pipelines (a routing slip) or was
// created twice. Pages the whole location, groups by Project ID, returns every
// group with 2+ opps. READ-ONLY: fixing a duplicate (deleting the stray) is a
// per-case human call — the keeper is normally the one in the correct pipeline.
async function arcDuplicateOppScan({ max = 20000 } = {}) {
  const PIPE = { [GHL_PIPELINES.outside.id]: 'outside', [GHL_PIPELINES.estimator.id]: 'estimator' }
  const byProj = new Map()
  let path = `/opportunities/search?location_id=${GHL_LOCATION_ID}&limit=100`
  let pages = 0, seen = 0
  while (path && seen < max && pages < 300) {
    const j = await ghlGet(path).catch(() => null)
    if (!j) break
    for (const op of (j.opportunities || [])) {
      seen++
      const pid = oppProjectId(op)
      if (!pid) continue
      if (!byProj.has(pid)) byProj.set(pid, [])
      byProj.get(pid).push({ id: op.id, name: op.name, value: op.monetaryValue, pipeline: PIPE[op.pipelineId] || op.pipelineId, status: op.status, created: op.createdAt })
    }
    pages++
    const next = j.meta && j.meta.nextPageUrl
    path = next && next.startsWith(GHL_BASE) ? next.slice(GHL_BASE.length) : null
  }
  const duplicates = [...byProj.entries()]
    .filter(([, v]) => v.length > 1)
    .map(([project_id, opps]) => ({ project_id, name: opps[0].name, count: opps.length, opps }))
    .sort((a, b) => b.count - a.count)
  return { scanned: seen, pages, distinct_projects: byProj.size, duplicate_count: duplicates.length, duplicates }
}

// ── New-sale text alert ─────────────────────────────────────────────────────
// When a deal comes in, text a fixed set of GHL contacts a one-line summary.
// Fires once per project; needs GHL_SMS_TOKEN (a key with the Conversations
// message-send scope — the opportunity token lacks it). Safe no-op otherwise.
const _arcAlerted = new Set()
function usd(n) {
  if (n == null || isNaN(n)) return 'n/a'
  const s = '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return n < 0 ? '-' + s : s
}
function saleAlertText(d) {
  return [
    `Customer Name: ${d.customer || 'Customer'}`,
    `Address: ${d.address || 'n/a'}`,
    `Job Price: ${usd(d.price)}`,
    `Sales Rep: ${d.rep || 'n/a'}`,
    `Baseline: ${usd(d.baseline)}`,
    `Markup: ${usd(d.markup)}`,
    ...(d.held ? [`NOT IN GHL YET - needs review: ${d.held}`] : []),
  ].join('\n')
}
// Plain words for why a sale was parked (kept short and GSM-only so the text
// stays cheap: no em dashes or curly quotes).
const ARC_HOLD_TEXT = {
  existing_won_without_project_id: 'customer already has a Won opp with no Project ID, so new job vs revision is unclear',
  ambiguous_blank_project_id: 'customer has 2+ open opps with no Project ID',
}
async function ghlSendSms(contactId, message) {
  const resp = await fetch(`${GHL_BASE}/conversations/messages`, {
    method: 'POST',
    headers: { ...ghlHeaders(GHL_SMS_TOKEN), 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'SMS', contactId, message }),
  })
  if (!resp.ok) throw new Error(`GHL SMS ${resp.status}: ${(await resp.text()).slice(0, 120)}`)
  return resp.json()
}
async function sendSaleAlert(projectId, data) {
  const intended = Array.isArray(data?.recipients) && data.recipients.length
    ? data.recipients.map(id => String(id || '').trim()).filter(Boolean)
    : SALE_ALERT_CONTACTS.slice()
  if (!GHL_SMS_TOKEN || !intended.length) return { sent: 0, skipped: 'not configured' }
  const eventId = data?.eventId || saleEventId(projectId, '', 'sale')
  let gate
  try { gate = await arcSaleLedger.claimAlert({ projectId, eventId, recipients: intended }) }
  catch { return { sent: 0, skipped: 'unresolved', uncertain: true } }
  if (!gate.send) return { sent: 0, skipped: gate.reason || 'unresolved', uncertain: gate.reason !== 'sent', reconciled: true }
  const text = saleAlertText(data)
  const outcomes = []
  for (const cid of gate.pending || []) {
    try {
      const body = await ghlSendSms(cid, text)
      const messageIds = messageIdentifiers(body)
      if (!messageIds.length) outcomes.push({ contactId: cid, ok: false, messageIds: [], reason: 'no_acceptance' })
      else outcomes.push({ contactId: cid, ok: true, messageIds })
    } catch { outcomes.push({ contactId: cid, ok: false, messageIds: [], reason: 'send_error' }) }
  }
  let finished
  try { finished = await arcSaleLedger.finishAlert({ projectId, eventId, outcomes, reason: 'send_error' }) }
  catch { return { sent: outcomes.filter(row => row.ok).length, uncertain: true } }
  const resolved = finished?.record?.state === 'sent'
  if (resolved && projectId) _arcAlerted.add(projectId)
  const messageIds = finished?.record?.messageIds || outcomes.flatMap(row => row.messageIds || [])
  return resolved ? { sent: outcomes.filter(row => row.ok).length, messageIds } : { sent: outcomes.filter(row => row.ok).length, uncertain: true, messageIds }
}

// In-memory dedupe: collapse a burst of retries for the same project+status.
const _arcSeen = new Map()
function arcRecentlyHandled(key) {
  const now = Date.now()
  for (const [k, t] of _arcSeen) if (now - t > 120000) _arcSeen.delete(k)
  if (_arcSeen.has(key) && now - _arcSeen.get(key) < 120000) return true
  _arcSeen.set(key, now); return false
}

// Verify ArcSite-Signature: header `t=<ts>,v=<hmac>`, HMAC-SHA256 of `<ts>.<body>`
// with the shared secret. Skipped (returns true) until the secret is configured,
// so the endpoint can be wired up before the signing secret is set in ArcSite.
// (If a real delivery shows ArcSite signs the body alone, drop the `t.` prefix.)
function arcSignatureOk(rawBody, header) {
  if (!ARCSITE_WEBHOOK_SECRET) return true
  const m = String(header || '').match(/t=(\d+)\s*,\s*v=([a-f0-9]+)/i)
  if (!m) return false
  const [, ts, v] = m
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 600) return false   // 10-min window
  const expect = crypto.createHmac('sha256', ARCSITE_WEBHOOK_SECRET).update(`${ts}.${rawBody}`).digest('hex')
  try { return crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(v)) } catch { return false }
}

// Today's sale events for the end-of-day check (in memory; a redeploy clears it).
const _eodEvents = []
function eodRemember(result) {
  try { _eodEvents.push({ at: new Date().toISOString(), action: result.action || null, ok: !!result.ok, ignored: !!result.ignored, project_id: result.project_id || null, customer: result.customer || null, code: result.code || null }); if (_eodEvents.length > 300) _eodEvents.splice(0, _eodEvents.length - 300) } catch { /* never block a sale on bookkeeping */ }
}
async function arcLog(result) {
  eodRemember(result)
  if (!SUPABASE_URL || !SERVICE_KEY) return
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/app_settings?on_conflict=key`, {
      method: 'POST', headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ key: 'arcsite_last_result', value: { ...result, at: new Date().toISOString() } }),
    })
  } catch { /* logging is best-effort */ }
}

// The orchestrator. `dryRun` returns the plan without writing to GHL.
async function arcsiteToGhl(rawBody, { dryRun = false, quiet = false } = {}) {
  if (!ARCSITE_API_TOKEN) return { ok: false, error: 'ARCSITE_API_TOKEN not set' }
  if (!GHL_WRITE_TOKEN)   return { ok: false, error: 'GHL token not set' }

  let evt
  try { evt = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody } catch { return { ok: false, error: 'invalid JSON' } }
  const type = evt.event || evt.type || evt.event_type || ''
  const status = evt.status || (evt.proposal && evt.proposal.status) || (evt.data && evt.data.status) || ''
  let projectId = String(evt.project_id || (evt.proposal && evt.proposal.project_id) || (evt.data && evt.data.project_id) || '').trim()
  const proposalId = evt.proposal_id || (evt.proposal && evt.proposal.proposal_id) || null

  // Only act on a committed proposal.
  const normStatus = arcNorm(status)
  if (type && !/status.?changed|proposal/i.test(type)) return { ok: true, ignored: true, reason: `event ${type}` }
  if (!arcCommitted(status)) return { ok: true, ignored: true, reason: `status "${status}" not a committed status` }

  // Resolve project_id from the proposal if the payload didn't carry it.
  if (!projectId && proposalId) {
    const p = await arcGet(`/proposals/${proposalId}`).catch(() => null)
    if (p) projectId = String(p.project_id || '').trim()
  }
  if (!projectId) return { ok: false, error: 'no project_id in event' }

  if (!dryRun && arcRecentlyHandled(`${projectId}:${normStatus}`)) return { ok: true, deduped: true, project_id: projectId, fields_ok: false, alert: 'not_sent' }

  // ── Pull ArcSite detail: project (customer/address/rep) + proposal total + PDF.
  const project = await arcGet(`/projects/${projectId}`)
  const customer = project.customer || {}
  const rep = (project.sales_rep && project.sales_rep.name) || evt.sales_representative || ''
  const estimator = isEstimatorRep(rep)

  // Approved total + PDF url: from the event, else the committed proposal.
  // IMPORTANT: ArcSite exposes TWO PDFs per proposal. The PROPOSAL-level
  // `pdf_url` is the SIGNED contract — the customer's signature is rendered on
  // it. The option-level `proposal_options[].pdf_url` is the UNSIGNED estimate
  // (blank signature lines). Always upload the signed proposal-level pdf; only
  // fall back to the option pdf if a proposal has no top-level pdf at all.
  let sellTotal = Number(evt.total) || (evt.approved_option && Number(evt.approved_option.total)) || null
  let pdfUrl = null, signedDoc = null
  if (proposalId || projectId) {
    const refs = proposalId
      ? [{ proposal_id: proposalId }]
      : ((await arcGet(`/proposals?project_id=${projectId}&per_page=20`).catch(() => [])) || [])
    let fallbackOptPdf = null
    for (const pr of refs) {
      const full = pr.proposal_options ? pr : await arcGet(`/proposals/${pr.proposal_id}`).catch(() => null)
      if (!full) continue
      const opt = (full.proposal_options || [])[0]
      // Take the total ONLY from a committed proposal. With an explicit
      // proposalId (the real webhook) that one IS the committed one; without it
      // (reprocess / value sweep) the list is newest-first, so the newest
      // APPROVED wins — never a later PENDING/DRAFT edit's option total, which
      // used to overwrite the signed amount with an unsigned estimate.
      if (sellTotal == null && (proposalId || arcCommitted(full.status))) {
        sellTotal = Number(full.total) || (opt && Number(opt.total)) || null
      }
      if (!fallbackOptPdf && opt && opt.pdf_url) fallbackOptPdf = opt.pdf_url
      // Signed proposal-level pdf from the committed/approved proposal wins.
      if (!pdfUrl && full.pdf_url && (proposalId || arcCommitted(full.status))) {
        pdfUrl = full.pdf_url; signedDoc = full.document_number || full.proposal_id || null
      }
      if (pdfUrl && sellTotal != null) break
    }
    if (!pdfUrl) pdfUrl = fallbackOptPdf   // keep a document if no signed pdf exists yet
  }
  // One opportunity = one signed proposal (Garrison, Nov 23 2026): the value is
  // the proposal this signing belongs to — a revision of the main contract takes
  // the newest signing; an add-on signed inside the project is a separate job and
  // is NEVER added to the original. Only once the signing is visible in ArcSite's
  // list; a webhook that beats the list keeps the event's own total for this pass.
  let saleValue = null
  if (projectId) {
    const signedAll = await arcSignedContracts(projectId).catch(() => [])
    saleValue = arcJobTotal(signedAll, null, proposalId ? String(proposalId) : null)
    if (saleValue.total != null && (!proposalId || signedAll.some(x => x.proposal_id === String(proposalId)))) sellTotal = saleValue.total
  }

  // ── Money from the SHEET (Jobs tab), the source of truth for ALL reps —
  // baseline, job price and commission. install/payment/setter-closer still come
  // from the dashboard deal (outside sales), and estimators have no deal.
  const [job, enriched] = await Promise.all([
    jobRowForProject(projectId).catch(() => null),
    estimator ? Promise.resolve(null) : dealForProject(projectId).catch(() => null),
  ])
  const deal = enriched && enriched.deal
  const pipeline = estimator ? GHL_PIPELINES.estimator : GHL_PIPELINES.outside

  const baseline = job && job.baseline != null ? job.baseline : null
  // Markup = job price − baseline (per Keaton). Both from the sheet so they agree.
  const markup = job && job.markup != null ? job.markup : null
  // Commission = the sheet's Commission column (a formula, source of truth);
  // BLANK for salaried estimators.
  const commission = estimator ? null : (job && job.commission != null ? job.commission : null)

  // People: outside sales from the deal; estimator = the ArcSite rep (inside
  // sales sets+closes, salaried → no commission).
  const setterName = estimator ? rep : (enriched && enriched.setter) || null
  const closerName = estimator ? rep : (enriched && enriched.closer) || rep || null
  const custName = customer.name || evt.customer_name || (deal && deal.deal_name) || 'Customer'

  // ── Field plan.
  const addr = customer.address || {}
  const phoneNorm = normalizeHighLevelPhone(customer.phone)
  const person = {
    name: custName, phone: phoneNorm.ok ? phoneNorm.e164 : null, email: customer.email || evt.customer_email || null,
    address1: addr.street || null, city: addr.city || null, state: addr.state || null, postalCode: addr.zip_code || null,
  }
  const defs = await ghlOppFields()
  const F = GHL_OPP_FIELD_IDS
  const planned = {
    project_id: projectId,
    price: sellTotal,
    baseline, markup, commission,
    install_date: ARC_INSTALL_SYNC_WRITES ? await arcScheduleDateForProject(projectId).then(x => x.state === 'live' ? x.date : null) : (deal && deal.install_date || null),   // after the switch: schedule only; before: unchanged
    payment_method: deal && deal.payment_method || null,
    setter: setterName, closer: closerName, sales_rep: closerName,
  }
  const customFields = []
  for (const [key, id] of Object.entries(F)) {
    const w = oppFieldWrite(id, planned[key], defs)
    if (w) customFields.push(w)
  }

  // Opportunity owner = the closer/rep, matched to a GHL user.
  const ownerId = await ghlUserIdByName(closerName).catch(() => null)

  let adoptRefused = null
  const plan = {
    project_id: projectId, pipeline: estimator ? 'estimator' : 'outside', rep, estimator,
    customer: custName, sell: sellTotal, hasDeal: !!deal, fields: customFields.length,
    owner: ownerId ? closerName : null, pdf: !!pdfUrl,
  }
  if (dryRun) return { ok: true, dryRun: true, plan, planned }

  // ── Match the Project ID before any HighLevel write. Phone format is not a
  // reason to skip this search, and it is not what decides whether a second
  // opportunity can be created. An unfinished search does not create.
  const saleEvent = saleEventId(projectId, proposalId || signedDoc || '', normStatus)
  const scan = await arcScanLocation({ stopAtProjectId: projectId })
  const projectMatches = scanProjectMatches(scan, projectId)
  let existing = null
  let createClaim = null
  let releaseHold = false
  if (projectMatches.length > 1 || scan.status === 'ambiguous') {
    try { await arcSaleLedger.holdCreate({ projectId, eventId: saleEvent, reason: 'ambiguous_project_id' }) } catch { /* still do not pick one */ }
    return arcSaleBlocked(projectId, 'ambiguous', { reason: 'ambiguous_project_id' })
  }
  if (projectMatches.length === 1 && scan.complete) existing = projectMatches[0].raw
  else if (!scan.complete) return arcSaleBlocked(projectId, 'lookup_blocked', { code: scan.status || 'incomplete' })
  if (!existing) {
    const contacts = await resolveSaleContacts({
      phone: customer.phone || null, email: person.email, name: custName, get: ghlGet,
      locationId: GHL_LOCATION_ID, origin: GHL_BASE,
    })
    if (!contacts.complete) return arcSaleBlocked(projectId, 'lookup_blocked', { code: contacts.status || 'incomplete' })
    const decision = decideUnmatchedProject({ contacts: contacts.rows, opportunities: scan.opportunities, pipelineId: pipeline.id })
    // A sale parked earlier may go ahead once a person has linked the customer's
    // other live opportunity to ITS OWN project (a different Project ID). See
    // claimCreate: nothing else releases a hold.
    {
      const mine = new Set((contacts.rows || []).map(c => c && c.id).filter(Boolean))
      releaseHold = (scan.opportunities || []).some(o => o && o.contactId && mine.has(o.contactId) && o.projectId && o.projectId !== String(projectId)
        && ['won', 'open'].includes(String(o.status || '').toLowerCase()))
    }
    if (decision.action === 'hold' || decision.action === 'ambiguous') {
      let held
      try { held = await arcSaleLedger.holdCreate({ projectId, eventId: saleEvent, reason: decision.reason }) }
      catch { held = { ok: false } }
      if (!held.ok) return arcSaleBlocked(projectId, 'create_blocked', { state: 'uncertain' })
      // A parked sale is still a sale: text the team NOW, with the reason, so it is
      // never silent (Josh Bruss, Dec 10 2026, sat held with no text for a day).
      // The alert ledger is per project, so the text goes once; when a person
      // fixes the blocker and the sweep creates the opp, it does not text again.
      let heldAlert = null
      if (!quiet) {
        heldAlert = await sendSaleAlert(projectId, {
          customer: custName, address: [addr.street, addr.city, addr.state].filter(Boolean).join(', ') || null,
          price: sellTotal, rep: closerName, eventId: saleEvent, baseline, markup,
          held: ARC_HOLD_TEXT[decision.reason] || decision.reason || 'held for review',
        }).catch(() => null)
      }
      return arcSaleBlocked(projectId, decision.action === 'ambiguous' ? 'ambiguous' : 'held', { state: held.record?.state || 'uncertain', reason: decision.reason, held_alert: heldAlert ? heldAlert.sent ?? heldAlert.skipped : 'not_sent' })
    }
    if (decision.action === 'adopt' && decision.opportunity?.raw?.id) {
      // Adoption matched by contact (phone / email). The opp must still be THIS
      // person: a spouse's lead opp on a shared phone (Courtney Spillers took
      // Aaron Spillers' project, Oct 14 2026) is never adopted — a new opp is made.
      const adoptee = decision.opportunity.raw
      const adopteeName = String(adoptee.name || '').replace(/·.*$/, '').trim()
      if (adopteeName && custName && !samePerson(custName, adopteeName)) {
        adoptRefused = `contact-matched opportunity "${adopteeName}" is not ${custName} — not adopted, a new opportunity is created`
        plan.adopt_refused = adoptRefused
      } else existing = adoptee
    }
  }
  if (!existing) {
    try { createClaim = await arcSaleLedger.claimCreate({ projectId, eventId: saleEvent, releaseHold }) }
    catch { return arcSaleBlocked(projectId, 'create_blocked', { state: 'uncertain' }) }
    if (!createClaim.proceed) {
      const recordedId = createClaim.record?.state === 'created' ? createClaim.record.opportunityId : null
      if (recordedId) {
        const fresh = await ghlGet(`/opportunities/${recordedId}`).catch(() => null)
        existing = (fresh && (fresh.opportunity || fresh)) || { id: recordedId, monetaryValue: null, customFields: [], pipelineId: pipeline.id, status: 'open' }
        if (!existing.id) existing.id = recordedId
      } else {
        _arcOppScanCache = { at: 0, scan: null }
        const again = await arcScanLocation({ stopAtProjectId: projectId })
        const againMatches = scanProjectMatches(again, projectId)
        if (againMatches.length > 1 || again.status === 'ambiguous') return arcSaleBlocked(projectId, 'ambiguous', { reason: 'ambiguous_project_id' })
        const recovered = againMatches.length === 1 && again.complete ? againMatches[0].raw : null
        if (recovered?.id && (createClaim.record?.state === 'intent' || createClaim.record?.state === 'uncertain' || createClaim.record?.state === 'failed')) {
          try { await arcSaleLedger.finishCreate({ projectId, eventId: saleEvent, state: 'created', opportunityId: recovered.id, reason: 'read_back' }) } catch { /* the found id is still not a new create */ }
          existing = recovered
        } else return arcSaleBlocked(projectId, 'create_blocked', { state: createClaim.record?.state || 'uncertain' })
      }
    }
  }

  if (existing && arcSkippedOpp(existing.id)) return arcSaleBlocked(projectId, 'excluded', { reason: 'ARC_AUDIT_SKIP_OPPS', opportunity_id: existing.id })
  // Contact upsert happens after the Project ID decision. An invalid phone is
  // omitted; a failed upsert must not turn into a second opportunity.
  let contactId = existing?.contactId || existing?.contact_id || null
  try {
    const upserted = await ghlUpsertContact(person)
    if (upserted) contactId = upserted
  } catch (error) {
    if (!existing && createClaim?.proceed) {
      try { await arcSaleLedger.finishCreate({ projectId, eventId: saleEvent, state: 'uncertain', reason: 'contact_upsert_error' }) } catch { /* stay uncreated */ }
    }
    if (!contactId) return arcSaleBlocked(projectId, 'create_blocked', { state: 'uncertain', error: 'contact upsert failed' })
  }
  if (!contactId) return { ok: false, error: 'contact upsert returned no id', plan, fields_ok: false, alert: 'not_sent' }
  let oppId = existing ? existing.id : null

  // CHANGE ORDER: a committed proposal for a Project ID that ALREADY has an
  // opportunity whose value differs from the new total = a 2nd (revised)
  // contract. Move it to the Change Order stage and KEEP BOTH drawings (append
  // the new PDF). The VALUE itself updates to the new total just like any other
  // sync (per Keaton — the opp always shows the current job amount). Compare
  // against the opp's live monetaryValue, since the Price custom field is often
  // empty on older opps (an empty field read as $0 made every 2nd proposal look
  // like a change order and the value never updated).
  const curVal = existing && existing.monetaryValue != null
    ? Math.round(Number(existing.monetaryValue) * 100) / 100 : NaN
  const sameProject = !!existing && oppProjectId(existing) === projectId
  const priceChanged = sameProject
    && sellTotal != null && !isNaN(curVal) && Math.abs(Math.round(sellTotal * 100) / 100 - curVal) > 0.01
  // A change order can be a PRODUCT swap at the SAME price (Holland Slate →
  // Townscape Slate, per Garrison), so a signed proposal the opp doesn't carry
  // yet counts as one too — those used to take the plain path below, which
  // CLEARED the field and replaced the original contract with the new one.
  // (Only consulted when the price didn't move and the opp already has a
  // contract; a re-fired webhook for the same contract shows signed == attached.)
  const attachedCount = sameProject ? oppContractEntries(existing).length : 0
  let signedCount = null
  if (sameProject && !priceChanged && pdfUrl && attachedCount > 0) {
    // Only the revisions of the proposal this opportunity owns count — an add-on
    // signed inside the project is another job, not a missing contract here.
    signedCount = arcJobTotal(await arcSignedContracts(projectId).catch(() => []), curVal, proposalId ? String(proposalId) : null).signed.length
  }
  const isChangeOrder = priceChanged || (signedCount != null && signedCount > attachedCount)

  const oppBody = {
    pipelineId: pipeline.id,
    pipelineStageId: isChangeOrder ? pipeline.changeOrder : pipeline.closed,
    name: custName, contactId, status: 'open', customFields,
  }
  if (sellTotal != null) oppBody.monetaryValue = sellTotal   // value always reflects the current total
  if (ownerId) oppBody.assignedTo = ownerId

  let action, fieldsOk = true, readBack = null
  if (oppId) {
    await ghlUpdateOpp(oppId, oppBody); action = isChangeOrder ? 'change_order' : 'updated'
    // GHL drops monetaryValue when the SAME update also moves the pipeline stage
    // (same class of quirk as CREATE dropping monetary custom fields). On a change
    // order the stage moves to Change Order, so the new total silently didn't
    // stick — re-send it alone so it always lands (verified: value-only PUT works).
    if (isChangeOrder && sellTotal != null) {
      try { await ghlUpdateOpp(oppId, { monetaryValue: sellTotal }) } catch { fieldsOk = false }
    }
    // Read the opportunity back and re-apply ONLY what the PUT dropped. An
    // ADOPTED opportunity (matched by contact, not Project ID — a hand-made opp
    // or a website lead) has twice landed without its Project ID (Durward #2,
    // Sibold), which breaks every exact-ID match downstream. The CREATE path
    // already re-applies fields; this gives the update path the same guard.
    // Stage is corrected for adopted opps only; same-project updates unchanged.
    // Still wrong after the repair → fields_ok=false, so the enrich queue and the
    // value sweep keep reconciling exactly as they do for a blipped create.
    readBack = await readBackAndRepair({
      oppId, customFields, exactIds: [F.project_id], adopted: !sameProject,
      targetStageId: oppBody.pipelineStageId, get: id => ghlGet(`/opportunities/${id}`), put: ghlUpdateOpp,
    })
    if (!readBack.ok) fieldsOk = false
  }
  else if (createClaim?.proceed) {
    oppBody.locationId = GHL_LOCATION_ID
    try {
      oppId = await ghlCreateOpp(oppBody)
      if (!oppId) throw new Error('GHL opp create returned no id')
      await arcSaleLedger.finishCreate({ projectId, eventId: saleEvent, state: 'created', opportunityId: oppId })
      action = 'created'
    } catch (error) {
      const state = createOutcomeFromError(error)
      try { await arcSaleLedger.finishCreate({ projectId, eventId: saleEvent, state, reason: 'create_error' }) } catch { /* do not create again */ }
      _arcOppScanCache = { at: 0, scan: null }
      const again = await arcScanLocation({ stopAtProjectId: projectId })
      const againMatches = scanProjectMatches(again, projectId)
      if (againMatches.length > 1 || again.status === 'ambiguous') return arcSaleBlocked(projectId, 'ambiguous', { reason: 'ambiguous_project_id' })
      const recovered = againMatches.length === 1 && again.complete ? againMatches[0].raw : null
      if (!recovered?.id) return arcSaleBlocked(projectId, 'create_blocked', { state, error: 'create outcome uncertain' })
      try { await arcSaleLedger.finishCreate({ projectId, eventId: saleEvent, state: 'created', opportunityId: recovered.id, reason: 'read_back' }) } catch { /* found, so this call still must not create another */ }
      oppId = recovered.id
      existing = recovered
      action = 'created'
    }
    // GHL's opportunity CREATE silently drops MONETARY custom fields (Price,
    // Baseline, Commission) though it keeps text ones; a follow-up UPDATE sets
    // every field type, so re-apply them so a brand-new opp isn't missing price.
    // If that UPDATE blips (it left Jalyn Robbins' opp blank once), DON'T throw
    // the whole push away — flag it so the sweep re-applies the full set.
    if (customFields.length && oppId) {
      try { await ghlUpdateOpp(oppId, { customFields }) }
      catch { fieldsOk = false }
    }
  } else return arcSaleBlocked(projectId, 'create_blocked', { state: 'uncertain' })

  // ── Contract PDF (best-effort; needs the token's medias.write scope). On a
  // change order the new contract is APPENDED so both contracts are kept.
  let pdf = pdfUrl ? 'pending' : 'none', hostedUrl = null
  if (pdfUrl && oppId && sameProject && !isChangeOrder && attachedCount > 0) {
    // The opp already carries every signed contract ArcSite has — this is a
    // re-fired webhook for a contract that's on it. Nothing to add, and never
    // clear: the field is only ever APPENDED to now.
    pdf = 'already attached'
  } else if (pdfUrl && oppId) {
    try {
      const hosted = await ghlHostPdf(pdfUrl, `${custName} - contract.pdf`.replace(/[\/\\]/g, '-'))
      if (hosted) {
        hostedUrl = hosted
        // GHL's FILE_UPLOAD field takes a single URL STRING per write and APPENDS
        // it (an array 400s). A change order appends beside the original; a
        // first contract lands on an empty field. The old "clear first" step is
        // gone — it was how a same-price change order wiped the original.
        await ghlUpdateOpp(oppId, { customFields: [{ id: GHL_PDF_FIELD, field_value: hosted }] })
        pdf = isChangeOrder ? 'appended' : 'uploaded'
      } else pdf = 'skipped: no url from upload'
    } catch (e) {
      if (isPdfErr(e, PDF_UNSIGNED)) {
        // ArcSite's render is not signed yet (its pdf_url lags the signing by
        // minutes or more). Park it; arcPdfPendingTick appends the signed copy
        // once the stamp appears, or flags a timeout after ARC_PDF_RETRY_HOURS.
        await arcPdfPendingAdd({ projectId, oppId, contactId, customer: custName, proposalId: signedDoc, pdfUrl, name: `${custName} - contract${signedDoc ? ' ' + signedDoc : ''}.pdf`.replace(/[\/\\]/g, '-') })
        pdf = 'pending: render not signed yet — queued for retry'
      } else if (isPdfErr(e, PDF_UNVERIFIABLE)) {
        // Text unreadable: keep the document (a signature may be an image) but
        // say so — this is NOT a verified signed copy.
        try {
          const hosted = await ghlHostPdf(pdfUrl, `${custName} - contract (signature unverified).pdf`.replace(/[\/\\]/g, '-'), { requireSigned: false })
          if (hosted) { hostedUrl = hosted; await ghlUpdateOpp(oppId, { customFields: [{ id: GHL_PDF_FIELD, field_value: hosted }] }) }
          pdf = `uploaded — SIGNATURE UNVERIFIED (${e.detail || 'reason not recorded'})`
        } catch (e2) { pdf = 'skipped: ' + (e2.message || 'upload failed') }
      } else pdf = 'skipped: ' + (e.message || 'upload failed')
    }
  }

  // ── The contact follows the sale: New Price, Job Price, Install Date and the
  // contract (appended). A known contact buying again used to keep its old
  // deal's fields (Jonathan Kim). Best-effort; the opp above is already right.
  let contactRefresh = null
  if (contactId && oppId) {
    contactRefresh = await arcRefreshContactSale({ contactId, total: sellTotal, installDate: planned && planned.install_date ? String(planned.install_date).slice(0, 10) : null, contractUrl: hostedUrl }).catch(e => ({ ok: false, error: e.message }))
  }

  // ── Change order → the install calendar + the contact's "New Price" (so the
  // calendar's own 6h GHL sync agrees with the new total instead of reverting
  // it). Best-effort: the opp above is already right either way.
  let calendar
  if (isChangeOrder && oppId) {
    calendar = await arcPropagateChangeOrder({
      oppId, contactId, projectId, customer: person, newTotal: sellTotal, previousTotal: isNaN(curVal) ? null : curVal,
      contracts: hostedUrl ? [{ url: hostedUrl, name: `${custName} - contract.pdf` }] : [],
      newestContract: signedDoc ? `Proposal ${signedDoc}${sellTotal != null ? ` (${arcUsd(sellTotal)})` : ''}` : null,
    }).catch(e => ({ calendar: { error: e.message } }))
  }

  // ── New-sale text alert. A brand-new opportunity = a deal just came in, so
  // text the team the summary. (Updates and change orders don't re-text.)
  // A sale that ADOPTS an existing lead opportunity (a website / Nextdoor
  // estimate request the sale path claims — matched by contact, not Project ID)
  // is a brand-new deal for the team even though the update path ran, so it
  // texts like a create. The alert ledger still fires once per project.
  // (Richard Gober, Nov 13 2026: adopted, fully populated, no text sent.)
  const adoptedLead = !!oppId && !!existing && !sameProject && action === 'updated'
  const isNewSale = (action === 'created' || adoptedLead) && !isChangeOrder
  const alertData = {
    customer: custName,
    address: [addr.street, addr.city, addr.state].filter(Boolean).join(', ') || null,
    price: sellTotal, rep: closerName, eventId: saleEvent,
  }
  // What still has to catch up after the webhook: the sheet money (seconds) and
  // the install-calendar fields (install_date / payment_method, often a while
  // later). Plus: did the field apply above actually stick?
  const scheduleIncomplete = !estimator && (planned.install_date == null || planned.payment_method == null)
  if (isChangeOrder) verifiedSheetQueue(projectId)
  const needEnrich = !isChangeOrder && (!fieldsOk || !job || scheduleIncomplete)

  let alert
  const moneyKnown = job && baseline != null
  if (isNewSale && fieldsOk && moneyKnown && !quiet) {
    // Numbers already in hand and the opp is populated — text now.
    alert = await sendSaleAlert(projectId, { ...alertData, baseline, markup }).catch(() => null)
  }
  if (needEnrich) {
    // Keep reconciling: re-apply fields if the push blipped, fill the sheet
    // money, and fill install_date/payment_method once the job hits the
    // calendar. Defer the text to the sweep only if it hasn't gone out yet.
    arcEnrichQueue(oppId, projectId, estimator, {
      baseFields: customFields, needBase: !fieldsOk,
      alert: (isNewSale && !alert) ? alertData : null,
    })
    // Also persist it so the durable reconciler keeps filling setter/closer/
    // payment/install after the in-memory window closes or a redeploy.
    arcPendingAdd(projectId, oppId, estimator).catch(() => {})
  }

  return { ok: true, ...plan, action, adopted: !!oppId && !sameProject && action !== 'created', read_back: readBack, change_order: isChangeOrder, opportunity_id: oppId, contact_id: contactId, owner: oppBody.assignedTo ? closerName : null, pdf, contact_refresh: contactRefresh, calendar, fields_ok: fieldsOk, enrich: needEnrich ? 'queued' : undefined, alert: alert ? alert.sent : (needEnrich && isNewSale ? 'deferred' : undefined) }
}

const app = express()
app.use(express.text({ type: '*/*', limit: '1mb' }))

// Read-only RepCard door/appointment numbers for a date range. Low-sensitivity
// (no money, already shown company-wide on the Home/Dashboard cards), so it is
// a plain GET with no per-user token. Always 200s: on any failure it returns
// { ok:false } with empty rows so the card degrades to hiding doors.
app.get('/api/repcard/leaderboard', async (req, res) => {
  const from = String(req.query.from || '').trim()
  const to   = String(req.query.to || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return res.status(400).json(err('from and to must be YYYY-MM-DD'))
  }
  try { res.json({ ok: true, ...(await repcardLeaderboard(from, to)) }) }
  catch (e) { res.json({ ok: false, configured: !!REPCARD_API_TOKEN, rows: [], error: e.message || 'RepCard read failed' }) }
})

app.get('/api/export/deals', async (req, res) => {
  if (!SUPABASE_URL || !SERVICE_KEY) return res.status(503).json(err('Export is not configured — SUPABASE_SERVICE_KEY is missing on the site service.'))
  const auth = String(req.headers.authorization || '')
  if (auth !== `Bearer ${SERVICE_KEY}`) return res.status(401).json(err('Unauthorized'))
  const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.since)) ? String(req.query.since) : '2026-07-01'
  try { res.json(await exportDeals(since)) }
  catch (e) { res.status(500).json(err(e.message || 'Export failed')) }
})

// ── Analyst feed — Garrison's daily-analysis Custom GPT ──────────────────────
// ONE door, ONE key for the bot: everything it analyzes comes from here, and no
// database password, GHL token, sheet credential or the calendar's own export
// key ever leaves our servers (the calendar is proxied with a dedicated key the
// bot never sees). The bundle is PRE-BUILT — at boot and every ANALYST_TTL_MIN —
// because a GPT Action gives up after ~45s and the calendar's sales crawl can
// take minutes; every endpoint serves the cache instantly and `?refresh=1`
// kicks a rebuild in the background. Full customer details are included by
// Garrison's choice. The schema the GPT needs is at /api/analyst/openapi.json.
const ANALYST_API_KEY = (process.env.ANALYST_API_KEY || '').trim()
const CALENDAR_EXPORT_KEY = (process.env.CALENDAR_EXPORT_KEY || '').trim()
const ANALYST_TTL_MS = Math.max(10, Number(process.env.ANALYST_TTL_MIN || 60)) * 60_000
const ANALYST_DEAL_DAYS = Number(process.env.ANALYST_DEAL_DAYS || 180)
const GHL_OPP_PM_FIELD = 'AhZIAHEvjwpCdNadOhpO'   // opportunity "Project Manager" dropdown
let _analyst = { at: 0, data: null, building: null }

// READ-ONLY keys, ONE PER CONSUMER, so none can be confused for another and
// any one can be rotated alone: ANALYST_API_KEY for Jarvis (the daily analysis
// bot), DASHBOARD_READ_KEY for a server-side dashboard, GROK_API_KEY for Grok
// (Keaton, Dec 2026 — paired through the MCP connector below). Returns the
// caller's name or false. Keys live only in Railway env — never in chat, never
// in browser code.
const DASHBOARD_READ_KEY = (process.env.DASHBOARD_READ_KEY || '').trim()
const GROK_API_KEY = (process.env.GROK_API_KEY || '').trim()
// FULL ACCESS IS A SET, NOT A STRING COMPARE. It used to be `caller !==
// 'jarvis'` written out in seven places, so adding a second full-access
// consumer meant finding all seven — miss one and that key is silently
// refused on that view alone, which reads as a broken feed rather than a
// permissions bug. Add a name here and every gated view follows.
//
// The SET covers the three fixed ENV keys, whose name still carries their
// access level because a Railway variable has nowhere else to put it. A key
// managed from Admin → Settings carries its access on the ROW instead and
// arrives here as 'full:<label>' or 'dashboard:<label>' (see
// managedKeyCaller) — so the label is free text and never decides permission.
// Both branches stay on ONE LINE each: test sandboxes lift these two
// declarations out of this file by regex rather than stubbing them, so a
// multi-line rewrite breaks five files at once.
const ANALYST_FULL = new Set(['jarvis', 'grok'])
const analystFull = caller => ANALYST_FULL.has(caller) || /^full:/.test(String(caller || ''))
// ── Keys managed from Admin → Settings (migration 065) ───────────────────
// Per Keaton: "Can the api just exist in the admin settings?" — yes, the
// SCREEN can, but the key itself cannot be an `app_settings` row: that table
// is world-readable to any signed-in user and `fetchSettings` pulls every row
// into every browser, so a full-access key there would be handed to every rep.
// It lives in `api_keys`, which no client role can read (RLS on, no policies);
// only the service role behind the admin-verified endpoint below touches it.
//
// THE CACHE EXISTS BECAUSE `analystAuthorized` IS SYNCHRONOUS and sits in
// front of every analyst request. Making it async would ripple through ~30
// call sites and put a database round trip on a hot path. Instead the table is
// read into memory and refreshed on a TTL; a generate or revoke updates the
// map in-process, so a new key works on the next request rather than in a
// minute. With more than one server instance the OTHER instances pick a change
// up within API_KEY_TTL_MS — worth knowing before blaming a key that "doesn't
// work yet".
const API_KEY_TTL_MS = Number(process.env.API_KEY_TTL_MS || 60_000)
let _apiKeys = { at: 0, loading: null, byToken: new Map(), rows: [] }
async function loadApiKeys() {
  if (!SUPABASE_URL || !SERVICE_KEY) return _apiKeys
  if (_apiKeys.loading) return _apiKeys.loading
  _apiKeys.loading = (async () => {
    try {
      const rows = await restGet('/rest/v1/api_keys?select=id,label,token,access,created_at,last_used_at,note') || []
      // token -> the whole ROW, because the gate needs the row's `access`. It
      // used to map token -> name and read access off the name, which is the
      // design this replaced.
      const byToken = new Map()
      for (const r of rows) if (r.token) byToken.set(String(r.token), r)
      _apiKeys = { at: Date.now(), loading: null, byToken, rows }
    } catch (e) {
      // Keep serving the last good map, but REMEMBER the failure: "no keys yet"
      // and "the table does not exist" look identical in an empty list, and the
      // second one is a setup step the admin has to be told about.
      _apiKeys = { ..._apiKeys, loading: null, at: Date.now(), error: e.message || 'read failed' }
    }
    return _apiKeys
  })()
  return _apiKeys.loading
}
// Fire-and-forget from the sync auth path: never awaited, never throws.
const apiKeysMaybeRefresh = () => { if (Date.now() - _apiKeys.at > API_KEY_TTL_MS && !_apiKeys.loading) loadApiKeys().catch(() => {}) }
if (SUPABASE_URL && SERVICE_KEY) loadApiKeys().catch(() => {})
// `last_used_at` answers "is this key actually in use / did Grok ever connect".
// Throttled hard: it is a write on a read path and the answer only needs to be
// roughly right.
const _apiKeyTouched = new Map()
function apiKeyTouch(id) {
  const now = Date.now()
  if (now - (_apiKeyTouched.get(id) || 0) < 300_000) return
  _apiKeyTouched.set(id, now)
  fetch(`${SUPABASE_URL}/rest/v1/api_keys?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: { ...jsonHeaders, Prefer: 'return=minimal' },
    body: JSON.stringify({ last_used_at: new Date().toISOString() }),
  }).catch(() => {})
}
// THE ONE NAME THE AUTH PATH DEPENDS ON. `analystAuthorized` is sliced into
// test sandboxes by several files, so every extra free variable it references
// is another thing each of those must stub — and a missed one does not fail
// loudly, it throws inside a request and hangs the fetch. Refresh, look up and
// stamp usage all live behind this single function, and auth knows nothing
// about caches or write throttling.
// It returns a CALLER STRING carrying the access level the row was given:
// 'full:<label>' or 'dashboard:<label>'. The prefix is ours and is always
// prepended here, so a key LABELLED "full:anything" still comes back as
// 'dashboard:full:anything' when its access is dashboard — a free-text label
// can never promote itself.
function managedKeyCaller(supplied) {
  apiKeysMaybeRefresh()
  const row = _apiKeys.byToken.get(supplied)
  if (!row) return null
  apiKeyTouch(row.id)
  return `${row.access === 'dashboard' ? 'dashboard' : 'full'}:${row.label || 'unnamed'}`
}

// A key may arrive as the x-api-key header, a bearer token, or (for MCP
// clients that cannot attach custom headers to a connector URL) as the last
// path segment — see the MCP route. `fromPath` is only ever passed by that
// route; nothing else accepts a key in a URL.
function analystAuthorized(req, fromPath = '') {
  const supplied = String(req.headers['x-api-key'] || '').trim()
    || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    || String(fromPath || '').trim()
  if (!supplied) return false
  if (ANALYST_API_KEY && supplied === ANALYST_API_KEY) return 'jarvis'
  if (DASHBOARD_READ_KEY && supplied === DASHBOARD_READ_KEY) return 'dashboard'
  if (GROK_API_KEY && supplied === GROK_API_KEY) return 'grok'
  // Keys managed from Admin → Settings. An ENV key still wins above, so a
  // Railway variable keeps working and stays the recovery path if the database
  // is unreachable — losing the admin UI must not lock the feeds out.
  const managed = managedKeyCaller(supplied)
  if (managed) return managed
  return false
}
// Private, read-only website request monitor. No timers, writes, new credentials,
// caller-supplied URLs or refresh parameters. A single bounded read is shared.
async function websiteMonitorJSON(url, headers, signal) {
  const resp = await fetch(url, {method:'GET',headers,redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])})
  if (!resp.ok) throw Error('monitor_upstream_http_' + resp.status)
  const reader = resp.body?.getReader()
  if (!reader) throw Error('monitor_body_missing')
  const chunks=[]; let size=0
  try { for (;;) { const {done,value}=await reader.read(); if(done)break; size+=value.byteLength; if(size>8*1024*1024)throw Error('monitor_response_limit');chunks.push(value) } }
  finally { await reader.cancel().catch(()=>{}) }
  const bytes=new Uint8Array(size); let offset=0
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
  return JSON.parse(new TextDecoder().decode(bytes))
}
const websiteLeadMonitor = createMonitor({load:async()=>{
  if(!GHL_API_TOKEN||!CALENDAR_SYNC_URL||!CALENDAR_EXPORT_KEY)throw Error('monitor_not_configured')
  const signal=AbortSignal.timeout(120000)
  const [website,calendar]=await Promise.all([
    collectWebsiteRequests({locationId:GHL_LOCATION_ID,signal,getGhl:(path,s)=>websiteMonitorJSON(GHL_BASE+path,ghlHeaders(),s)}),
    websiteMonitorJSON(CALENDAR_SYNC_URL+'/api/export/analyst?months=6&ahead=120',{Authorization:'Bearer '+CALENDAR_EXPORT_KEY,Accept:'application/json'},signal),
  ])
  return buildReport({...website,calendar})
}})
app.all('/api/analyst/website-lead-status', (req,res)=>{
  res.set('Cache-Control','private, no-store').set('X-Content-Type-Options','nosniff')
  if(!analystFull(analystAuthorized(req)))return res.status(401).json({ok:false,error:'Unauthorized'})
  if(req.method!=='GET')return res.status(405).set('Allow','GET').json({ok:false,error:'GET required'})
  if(Object.keys(req.query).length)return res.status(400).json({ok:false,error:'No parameters supported'})
  const result=websiteLeadMonitor.read()
  if(result.status===202)res.set('Retry-After','10')
  return res.status(result.status).json(result.body)
})

async function calendarExport(path) {
  if (!CALENDAR_SYNC_URL || !CALENDAR_EXPORT_KEY) throw new Error('calendar export not configured')
  const resp = await fetch(`${CALENDAR_SYNC_URL}${path}`, { headers: { Authorization: `Bearer ${CALENDAR_EXPORT_KEY}`, Accept: 'application/json' } })
  if (!resp.ok) {
    // Keep the upstream's own words — a bare status code hides the cause.
    const text = (await resp.text().catch(() => '')).replace(/\s+/g, ' ').trim()
    let detail = text.slice(0, 200)
    try { const j = JSON.parse(text); detail = j.error || j.message || detail } catch { /* not json */ }
    throw new Error(`calendar ${path} → ${resp.status}${detail ? `: ${detail}` : ''}`)
  }
  return resp.json()
}
// What the UPSTREAM says about its own data, kept even when our HTTP call
// succeeded — a 200 from the calendar can still carry a 6-hour-old GHL crawl
// or a crawl that FAILED (its rows then under-report sales by ~45%). Returns
// the upstream's generated/cache timestamps and error, and data_as_of = the
// OLDEST of them (the moment the data was last true), as opposed to
// fetched_at (when we copied it).
function upstreamMeta(name, value) {
  const m = {}
  if (!value) return m
  const meta = value.meta || {}
  if (name === 'sheet') m.upstream_generated_at = _sheetCache.at ? new Date(_sheetCache.at).toISOString() : null
  else if (name === 'change_order_audit') m.upstream_generated_at = (value.daily_audit && value.daily_audit.at) || null
  else if (name === 'calendar_sales') {            // a 6 h GHL crawl cache on the calendar
    m.upstream_cache_built_at = meta.builtAt || null
    m.upstream_error = meta.error || null
  } else if (name === 'calendar_estimates') {      // export time + the GHL "won index" cache behind it
    m.upstream_generated_at = meta.generatedAt || null
    m.upstream_cache_built_at = (meta.ghl && meta.ghl.builtAt) || null
    m.upstream_error = (meta.ghl && meta.ghl.error) || null
  } else if (name === 'pipeline') {                // our own GHL paging — partial pages are an error
    m.upstream_generated_at = (value.meta && value.meta.generatedAt) || null
    if (value.meta && value.meta.partial) m.upstream_error = `partial: ${(value.meta.errors || []).join('; ')}`
  } else if (name.startsWith('calendar_')) {
    m.upstream_generated_at = value.generatedAt || meta.generatedAt || meta.builtAt || null
    m.upstream_error = meta.error || null
  }
  const stamps = [m.upstream_generated_at, m.upstream_cache_built_at].filter(Boolean).map(s => Date.parse(s)).filter(Number.isFinite)
  if (stamps.length) m.data_as_of = new Date(Math.min(...stamps)).toISOString()
  for (const k of Object.keys(m)) if (m[k] == null) delete m[k]
  return m
}
const withAge = meta => {
  if (!meta) return meta
  const asOf = meta.data_as_of || meta.fetched_at
  const t = asOf ? Date.parse(asOf) : NaN
  return { ...meta, data_as_of: asOf, age_seconds: Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 1000)) : null }
}
// The first array inside an export payload, whatever it is called.
const listOf = x => Array.isArray(x) ? x : ((x && typeof x === 'object' && Object.values(x).find(Array.isArray)) || [])
const rowDate = r => String(r.installDate || r.install_date || r.closing_date || r.startAt || r.soldAt || r.sale_date || r.createdAt || r.updated || r.updatedAt || '').slice(0, 10)
const clampInt = (v, d, max) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : d }
const dayFloor = days => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
const matchesQ = (r, q) => !q || JSON.stringify(r).toLowerCase().includes(q)

// Every opp in both pipelines with its stage NAME, plus per-stage counts/value.
async function ghlPipelineSnapshot() {
  const pj = await ghlGet(`/opportunities/pipelines?locationId=${GHL_LOCATION_ID}`)
  const stageName = {}, pipeName = {}
  for (const p of (pj.pipelines || [])) { pipeName[p.id] = p.name; for (const s of (p.stages || [])) stageName[s.id] = s.name }
  const opps = [], stages = {}, errors = []
  let path = `/opportunities/search?location_id=${GHL_LOCATION_ID}&limit=100`, pages = 0, partial = false
  while (path && pages < 300) {
    let j = null
    // A page that fails (GHL rate limit / blip) is retried once; if it still
    // fails the snapshot is marked PARTIAL rather than silently short.
    for (let attempt = 0; attempt < 2 && !j; attempt++) {
      try { j = await ghlGet(path) } catch (e) { if (attempt) errors.push(`page ${pages + 1}: ${e.message || 'fetch failed'}`); else await new Promise(r => setTimeout(r, 1500)) }
    }
    if (!j) { partial = true; break }
    for (const op of (j.opportunities || [])) {
      const pipeline = pipeName[op.pipelineId] || op.pipelineId, stage = stageName[op.pipelineStageId] || op.pipelineStageId
      const k = `${pipeline} › ${stage}`
      stages[k] = stages[k] || { pipeline, stage, count: 0, value: 0 }
      stages[k].count++; stages[k].value = Math.round((stages[k].value + (Number(op.monetaryValue) || 0)) * 100) / 100
      opps.push({
        id: op.id, name: op.name, pipeline, stage, status: op.status, value: op.monetaryValue ?? null,
        project_id: oppProjectId(op) || null, install_date: oppInstallDay(op),
        price: oppFieldVal(op, GHL_OPP_FIELD_IDS.price), baseline: oppFieldVal(op, GHL_OPP_FIELD_IDS.baseline),
        markup: oppFieldVal(op, GHL_OPP_FIELD_IDS.markup), commission: oppFieldVal(op, GHL_OPP_FIELD_IDS.commission),
        setter: oppFieldVal(op, GHL_OPP_FIELD_IDS.setter), closer: oppFieldVal(op, GHL_OPP_FIELD_IDS.closer),
        project_manager: oppFieldVal(op, GHL_OPP_PM_FIELD), payment_method: oppFieldVal(op, GHL_OPP_FIELD_IDS.payment_method),
        contracts: oppContractEntries(op).length, contact_id: op.contactId || null, created: op.createdAt, updated: op.updatedAt,
      })
    }
    pages++
    const next = j.meta && j.meta.nextPageUrl
    path = next && next.startsWith(GHL_BASE) ? next.slice(GHL_BASE.length) : null
    await new Promise(r => setTimeout(r, 150))
  }
  opps.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))
  return { stages: Object.values(stages), opportunities: opps, meta: { generatedAt: new Date().toISOString(), pages, partial, errors } }
}

// The sources. Each is fetched straight from its system of record — the
// commission database (through the real commission engine), the Google Sheet,
// the calendar's database (via its export API), GHL's API — never a screen.
function analystTasks(since) {
  return {
    deals: () => exportDeals(since),
    sheet: () => readInstallSheet(),
    calendar_jobs: () => calendarExport('/api/export/jobs'),
    calendar_estimates: () => calendarExport('/api/export/estimates?months=6'),
    calendar_sales: () => calendarExport('/api/export/sales?months=6'),
    // Built for Jarvis after its review: jobs WITH checklists/to-dos, appointments
    // past AND upcoming, change orders, rep + weekly bonuses, commission fields.
    calendar_full: () => calendarExport('/api/export/analyst?months=6&ahead=120'),
    // The whole commission site, read-only, for Jarvis alone (see siteSnapshot).
    site: () => siteSnapshot(),
    // GHL in full — every opportunity's fields and contracts, the contacts' price/
    // install fields, pipelines/stages — so Jarvis can double-check our work.
    ghl: () => ghlFullSnapshot(),
    pipeline: () => ghlPipelineSnapshot(),
    change_order_audit: async () => ({
      daily_audit: await arcContractAuditLast(),
      last_event: ((await restGet(`/rest/v1/app_settings?key=eq.arcsite_last_result&select=value`).catch(() => []))[0] || {}).value || null,
    }),
  }
}
// Sources quick enough to fetch LIVE inside a bot's ~45s call budget. The other
// two are copies by nature: the calendar caches its GHL sales crawl for 6 h and
// the estimates export can take minutes.
const ANALYST_LIVE = { deals: true, sheet: true, pipeline: true, calendar_jobs: true, calendar_full: true, change_order_audit: true, site: true }   // ghl: ~45 GHL pages, bundle only
const ANALYST_SOURCE_NOTE = {
  ghl: 'GHL API, read only: every opportunity with all custom fields resolved to names and its attached contract files, the contacts behind them (Job Price, New Price, Install Date, PM, contract files), pipelines and stages',
  site: 'the commission site database (Supabase, service role, READ ONLY): roster, every deal with the commission engine\'s math, payroll runs, adjustments + deductions ledger, locks, payments, notes, edit history, goals, competitions, leads, teams, settings',
  calendar_full: "the install calendar's database via its /api/export/analyst feed: jobs + checklists, appointments past and upcoming, change orders, bonuses",
  deals: 'commission database, computed by the commission engine',
  sheet: 'Google Sheet "AI Commissions" (Jobs + Schedule tabs); the server keeps a 60 s cache',
  calendar_jobs: "the install calendar's database, via its export API",
  calendar_estimates: "the install calendar's database; its export can take minutes, so this is always the hourly copy",
  calendar_sales: "GHL, crawled by the install calendar and cached there for 6 h; always the hourly copy",
  pipeline: 'GHL opportunities API (every opportunity in both pipelines)',
  change_order_audit: "the ArcSite change-order audit's stored result",
}
async function fetchSource(name, fn) {
  const t0 = Date.now()
  try {
    const value = await fn()
    const up = upstreamMeta(name, value)
    // An upstream error inside a successful call = DEGRADED, never 'ok': the
    // rows arrived, but the source itself says they are incomplete.
    const status = up.upstream_error ? `degraded: ${up.upstream_error}` : 'ok'
    return { value, meta: { status, ...(up.upstream_error ? { error: up.upstream_error } : {}), fetched_at: new Date().toISOString(), ...up, ms: Date.now() - t0 } }
  } catch (e) {
    return { value: null, meta: { status: 'failed: ' + (e.message || 'error'), error: e.message || 'error', fetched_at: new Date().toISOString(), ms: Date.now() - t0 } }
  }
}
const withTimeout = (p, ms) => Promise.race([p, new Promise(res => setTimeout(() => res(null), ms))])

async function analystBuild() {
  if (_analyst.building) return _analyst.building
  _analyst.building = (async () => {
    const started = Date.now()
    const since = dayFloor(ANALYST_DEAL_DAYS)
    const data = { built_at: new Date().toISOString(), deals_since: since, sources: {} }
    await Promise.all(Object.entries(analystTasks(since)).map(async ([k, fn]) => {
      const r = await fetchSource(k, fn)
      data[k] = r.value
      // No `mode` is stored here: whether a RESPONSE is live or a copy is decided
      // per request in analystRoute, never inherited from how the slot was filled.
      data.sources[k] = { ...r.meta, last_fetch_mode: 'bundle', refreshed: `every ${Math.round(ANALYST_TTL_MS / 60_000)} min`, live_supported: !!ANALYST_LIVE[k], origin: ANALYST_SOURCE_NOTE[k] }
    }))
    data.build_ms = Date.now() - started
    _analyst = { at: Date.now(), data, building: null }
    return data
  })()
  _analyst.building.catch(() => { _analyst.building = null })
  return _analyst.building
}
// Serve the cache; rebuild in the background when it is past its TTL (or on
// ?refresh=1) rather than making the caller wait.
function analystData(req) {
  const stale = !_analyst.data || Date.now() - _analyst.at > ANALYST_TTL_MS
  if ((stale || String(req.query.refresh) === '1') && !_analyst.building) analystBuild().catch(() => {})
  return _analyst.data
}
// Every response says, per source, WHEN it was fetched and whether it is the
// hourly copy or a live read, and carries the source's error if it failed — so
// stale or incomplete data can never look current. `?live=1` fetches the
// route's source fresh (sources that support it; 30 s budget) and also
// refreshes that slot of the cache.
function analystRoute(path, sourceKey, pick, { jarvisOnly = false } = {}) {
  app.get(path, async (req, res) => {
    const caller = analystAuthorized(req)
    if (!caller) return res.status(401).json(err('Unauthorized'))
    // The commission-site views are for Jarvis's key alone (per Garrison: full
    // view for Jarvis only) — the dashboard key never sees payroll or the roster.
    if (jarvisOnly && !analystFull(caller)) return res.status(403).json(err('This view needs a full-access key'))
    let data = analystData(req)
    let liveNote, servedLive = false
    if (String(req.query.live) === '1' && sourceKey) {
      if (!ANALYST_LIVE[sourceKey]) liveNote = `live not supported for ${sourceKey} — served the copy (${ANALYST_SOURCE_NOTE[sourceKey]})`
      else {
        const since = data ? data.deals_since : dayFloor(ANALYST_DEAL_DAYS)
        const r = await withTimeout(fetchSource(sourceKey, analystTasks(since)[sourceKey]), 30_000)
        if (r && r.value != null) {
          // The slot remembers that a live read filled it (last_fetch_mode) and
          // when (fetched_at) — but NOT that it is "live": the next cached
          // request is a copy of this read and will say so.
          const meta = { ...r.meta, last_fetch_mode: 'live', live_supported: true, origin: ANALYST_SOURCE_NOTE[sourceKey], refreshed: `every ${Math.round(ANALYST_TTL_MS / 60_000)} min` }
          data = { ...(data || { built_at: null, deals_since: since, sources: {} }), [sourceKey]: r.value, sources: { ...(data ? data.sources : {}), [sourceKey]: meta } }
          if (_analyst.data) { _analyst.data[sourceKey] = r.value; _analyst.data.sources[sourceKey] = meta }
          servedLive = true
          if (r.meta.status !== 'ok') liveNote = `live read is ${r.meta.status}`
        } else liveNote = r ? `live fetch ${r.meta.status} — served the copy` : 'live fetch exceeded 30 s — served the copy'
      }
    }
    if (!data) return res.status(503).json({ ok: false, error: 'The analyst feed is still building its first bundle — try again in about a minute.', building: !!_analyst.building })
    const meta = sourceKey ? withAge(data.sources[sourceKey] || { status: 'missing' }) : undefined
    const served = servedLive ? 'live' : 'cached copy'
    try {
      const body = await pick(data, req)   // a view may be async (the field audit reads its stored result)
      // A view that could not READ its storage says so with a 503 — never a 200 that looks like "nothing stored".
      if (body && body.available === false && body.reason === 'error') return res.status(503).json({ ok: false, caller, error: 'storage read failed', detail: body.error || null })
      res.json({
        ...body,
        // envelope fields LAST so no view field can shadow them
        ok: true, caller, bundle_built_at: data.built_at,
        // served / served_at describe THIS response; fetched_at / data_as_of /
        // last_fetch_mode describe the data itself.
        ...(sourceKey ? { source: { name: sourceKey, served, mode: served, served_at: new Date().toISOString(), ...meta, ...(liveNote ? { note: liveNote } : {}) } } : {}),
      })
    // A view may mark an error as the CALLER's (a malformed parameter) with
    // e.status — a model handed a 500 retries, where a 400 naming the
    // parameter gets corrected.
    } catch (e) { res.status(e && e.status >= 400 && e.status < 500 ? e.status : 500).json(err(e.message || 'feed failed')) }
  })
}

analystRoute('/api/analyst/summary', null, d => {
  const audit = d.change_order_audit && d.change_order_audit.daily_audit
  return {
    sources: Object.fromEntries(Object.entries(d.sources).map(([k, m]) => [k, { served: 'cached copy', ...withAge(m) }])), build_ms: d.build_ms,
    served_at: new Date().toISOString(),
    freshness: 'Every figure here is served from the bundle (served = cached copy). Per source: fetched_at = when we last read it (last_fetch_mode says whether that read was the hourly bundle or a live=1 call), data_as_of = the oldest timestamp the upstream itself reports (e.g. the GHL crawl behind calendar_sales), age_seconds = how old that is right now, status = ok | degraded: <upstream error inside a successful call> | failed: <our call failed>. Treat degraded or failed as incomplete. Ask a feed with live=1 for a fresh read where live_supported is true.',
    deals: d.deals ? { since: d.deals_since, months: (d.deals.months || []).map(m => ({ month: m.key, label: m.label, deals: m.rows.length })) } : null,
    sheet: d.sheet ? {
      jobs: { rows: d.sheet.jobs ? d.sheet.jobs.rows.length : 0, columns: d.sheet.jobs ? d.sheet.jobs.headers : [] },
      schedule: { rows: d.sheet.schedule ? d.sheet.schedule.rows.length : 0, columns: d.sheet.schedule ? d.sheet.schedule.headers : [] },
    } : null,
    calendar: { jobs: listOf(d.calendar_jobs).length, estimates: listOf(d.calendar_estimates).length, sales: listOf(d.calendar_sales).length },
    pipeline: d.pipeline ? { stages: d.pipeline.stages, opportunities: d.pipeline.opportunities.length } : null,
    change_order_audit: audit ? { day: audit.day, checked: audit.checked, ok: audit.ok, gaps: (audit.gaps || []).length, fixed: (audit.fixed || []).length, failed: (audit.failed || []).length, sheet_gaps: (audit.sheet_gaps || []).length } : null,
  }
})
// Grouped BY MONTH, so there is deliberately no `offset` here: an offset into
// a nested shape reads as a row count while actually skipping whole groups.
// Narrow with since / until instead, or use /site/deals, which is the flat,
// offset-paginated view of the same deals.
analystRoute('/api/analyst/deals', 'deals', (d, req) => {
  const days = clampInt(req.query.days, 30, 400), limit = clampInt(req.query.limit, 300, 2000)
  const since = String(req.query.since || ''), until = String(req.query.until || '')
  if ((since && !isDay(since)) || (until && !isDay(until))) throw badRequest('since / until must be YYYY-MM-DD')
  const floor = since || dayFloor(days)
  const q = String(req.query.q || '').toLowerCase()
  const months = (d.deals && d.deals.months || [])
    .map(m => ({ month: m.key, label: m.label, rows: m.rows.filter(r => String(r.closing_date || '') >= floor && (!until || String(r.closing_date || '') <= until) && matchesQ(r, q)) }))
    .filter(m => m.rows.length)
  let n = 0
  for (const m of months) { m.rows = m.rows.slice(0, Math.max(0, limit - n)); n += m.rows.length }
  return { days: since ? undefined : days, since: floor, until: until || null, returned: n, months }
})
analystRoute('/api/analyst/sheet', 'sheet', (d, req) => {
  const tab = String(req.query.tab || 'jobs').toLowerCase() === 'schedule' ? 'schedule' : 'jobs'
  const t = d.sheet && d.sheet[tab]
  if (!t) return { tab, columns: [], total: 0, returned: 0, rows: [], error: (d.sources.sheet || {}).status }
  const q = String(req.query.q || '').toLowerCase(), limit = clampInt(req.query.limit, 300, 3000)
  const rows = t.rows.filter(r => matchesQ(r, q))
  // Both tabs are NEWEST FIRST (the Jobs tab adds a row per signed proposal, so
  // a change order is a new row above the original) — return the first n.
  return { tab, columns: t.headers, order: 'newest first; the Jobs tab has one row per signed proposal, so a change order appears as a newer row under the same Project ID', total: t.rows.length, matched: rows.length, returned: Math.min(rows.length, limit), rows: rows.slice(0, limit) }
})
for (const [name, key] of [['jobs', 'calendar_jobs'], ['estimates', 'calendar_estimates'], ['sales', 'calendar_sales']]) {
  analystRoute(`/api/analyst/calendar/${name}`, key, (d, req) => {
    const all = listOf(d[key])
    const days = clampInt(req.query.days, 0, 400), limit = clampInt(req.query.limit, 300, 2000), q = String(req.query.q || '').toLowerCase()
    const floor = days ? dayFloor(days) : ''
    const rows = all.filter(r => matchesQ(r, q) && (!floor || rowDate(r) >= floor))
    const st = (d.sources[key] || {}).status
    return { total: all.length, matched: rows.length, returned: Math.min(rows.length, limit), error: st === 'ok' ? undefined : st, rows: rows.slice(0, limit) }
  })
}
// ── The commission site itself, read-only, for Jarvis ────────────────────────
// Everything the site holds, through the SAME engine the Payroll and Deals
// pages use (src/utils/commission.js — stored amounts, override exclusions,
// bonuses, splits, rate eras all respected), so Jarvis never sees a number the
// site would not. Reads only: the service key is used for SELECTs and nothing
// here can write. Served to the Jarvis key alone.
// Page a PostgREST read (1000 a page) up to `max` rows. The cap matters: the
// first snapshot pulled every one of deal_history's 276,016 rows because the
// helper ignored the table's own limit.
async function restAll(path, max = Infinity) {
  const rows = []
  for (let offset = 0; rows.length < max; ) {
    const size = Math.min(1000, max - rows.length)
    const page = await restGet(`${path}${path.includes('?') ? '&' : '?'}limit=${size}&offset=${offset}`)
    if (!Array.isArray(page)) break
    rows.push(...page)
    if (page.length < size) break
    offset += page.length
  }
  return rows
}
// ── Paging past the bundle ────────────────────────────────────────────────
// THE BUNDLE IS A CAPPED SNAPSHOT, so a route filter alone cannot reach rows
// it never fetched: `deal_history` is the newest 3,000 of 276k+ rows, notes and
// leads stop at 180 days, field activity at 90. Adding `since` to the route
// without this would silently return "nothing older" — which a model reads as
// absence rather than as a cap.
//
// So an explicit `since` switches that feed to a DIRECT, BOUNDED read: a date
// range is an indexed query, so a narrow window is cheap even on a huge table,
// and `limit`/`offset` page through it. Every response says `served_from`
// ('bundle' | 'direct'), because the difference decides whether `total` means
// "in the table" or "in the snapshot".
//
// SAFETY: the table and column names are taken from the maps below, NEVER from
// the request — only VALUES come from the caller, and those are encoded. A
// caller cannot name a table, a column or an operator.
const SITE_DATE_KEY = {
  deals: 'sale_date', deal_notes: 'created_at', deal_history: 'changed_at',
  leads: 'appointment_at', field_activity: 'activity_date', field_knocks: 'knock_at',
  client_errors: 'at', deal_checklist: 'checked_at', deal_checklist_history: 'at',
  lead_history: 'changed_at', notifications: 'created_at', audit_overrides: 'corrected_at',
  payroll_adjustments: 'pay_date', payroll_locks: 'pay_date', targets: 'effective',
  team_changes: 'changed_at', weekly_stats: 'week_start', competitions: 'start_date',
}
// Which deal date `date_field` selects. Only these three; anything else is a 400.
const DEAL_DATE_FIELDS = { sold: 'sale_date', install: 'install_date', pay: 'pay_date' }
const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''))
const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))
// Reads ONE page and asks for one extra row, which is how `more` is known
// without a second count query.
async function siteTableQuery(table, { dateKey, since, until, eq = {}, limit = 300, offset = 0, desc = true } = {}) {
  const col = dateKey || SITE_DATE_KEY[table]
  const parts = ['select=*']
  if (col && since) parts.push(`${col}=gte.${encodeURIComponent(since)}`)
  if (col && until) parts.push(`${col}=lte.${encodeURIComponent(until)}`)
  for (const [k, v] of Object.entries(eq)) if (v !== undefined && v !== null && v !== '') parts.push(`${k}=eq.${encodeURIComponent(v)}`)
  if (col) parts.push(`order=${col}.${desc ? 'desc' : 'asc'}`)
  const rows = await restGet(`/rest/v1/${table}?${parts.join('&')}&limit=${limit + 1}&offset=${offset}`)
  const page = Array.isArray(rows) ? rows : []
  const more = page.length > limit
  return { rows: more ? page.slice(0, limit) : page, more, next_offset: more ? offset + limit : null }
}
const SITE_SETTINGS_KEYS = ['deal_statuses', 'statuses', 'payment_methods', 'offices', 'override_rates', 'pay_date_rule', 'data_start_date', 'weekly_goal', 'override_exclusion_items', 'sync_excluded_reps', 'sync_skip_names', 'estimates_from_leads_date', 'feed_non_reps', 'perf_default_team', 'perf_floors', 'note_notify', 'payroll_unlocks', 'sync_heartbeat', 'watchdog_heartbeat', 'arcsite_contract_audit', 'arcsite_last_result']
const SITE_FINALIZED = /pay finalized|^paid$/i
const siteCanceled = d => /cancel/i.test(String(d.status || ''))

async function siteSnapshot() {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error('site database not configured')
  // Rate eras from settings so engine defaults match the site (as exportDeals does).
  try {
    const cfg = await restGet(`/rest/v1/app_settings?select=value&key=eq.override_rates`)
    if (Array.isArray(cfg[0]?.value) && cfg[0].value.length) setOverrideRateSchedule(cfg[0].value)
  } catch { /* legacy constants apply */ }
  const d30 = dayFloor(30), d90 = dayFloor(90), d180 = dayFloor(180)
  const tables = {
    profiles: `/rest/v1/profiles?select=*&order=name.asc`,
    deals: `/rest/v1/deals?select=${encodeURIComponent('*,setter:setter_id(name),closer:closer_id(name),manager:manager_id(name),director:director_id(name),vp:vp_id(name)')}&order=sale_date.desc`,
    payments: `/rest/v1/payments?select=*`,
    payroll_adjustments: `/rest/v1/payroll_adjustments?select=*`,
    payroll_locks: `/rest/v1/payroll_locks?select=*`,
    payroll_lock_overrides: `/rest/v1/payroll_lock_overrides?select=*`,
    deal_notes: `/rest/v1/deal_notes?select=*&created_at=gte.${d180}&order=created_at.desc`,
    deal_history: [`/rest/v1/deal_history?select=*&order=changed_at.desc`, 3000],   // newest 3,000 edits (the table is 276k+ rows)
    monthly_goals: `/rest/v1/monthly_goals?select=*`,
    rep_goals: `/rest/v1/rep_goals?select=*`,
    personal_goals: `/rest/v1/personal_goals?select=*`,
    competitions: `/rest/v1/competitions?select=*`,
    leads: `/rest/v1/leads?select=*&appointment_at=gte.${d180}&order=appointment_at.desc`,
    weekly_stats: `/rest/v1/weekly_stats?select=*`,
    field_activity: `/rest/v1/field_activity?select=*&activity_date=gte.${d90}`,
    team_changes: `/rest/v1/team_changes?select=*`,
    pending_team_moves: `/rest/v1/pending_team_moves?select=*`,
    sales_teams: `/rest/v1/sales_teams?select=*`,
    team_members: `/rest/v1/team_members?select=*`,
    bonus_tiers: `/rest/v1/bonus_tiers?select=*`,
    // Tables the site uses that had no analyst feed. BOUNDS ARE DELIBERATE on
    // the three that grow per-event: the bundle is rebuilt hourly and held in
    // memory, so an unbounded per-door or per-error log would make every feed
    // slower for data almost nobody asks for. A caller who needs further back
    // passes `since`, which switches that feed to a bounded DIRECT read — see
    // siteTableQuery.
    deal_checklist: `/rest/v1/deal_checklist?select=*`,
    deal_checklist_history: [`/rest/v1/deal_checklist_history?select=*&order=at.desc`, 3000],
    targets: `/rest/v1/targets?select=*`,
    audit_overrides: `/rest/v1/audit_overrides?select=*&order=corrected_at.desc`,
    lead_history: [`/rest/v1/lead_history?select=*&order=changed_at.desc`, 3000],
    notifications: [`/rest/v1/notifications?select=*&order=created_at.desc`, 3000],
    field_knocks: `/rest/v1/field_knocks?select=*&knock_at=gte.${d90}&order=knock_at.desc`,
    client_errors: `/rest/v1/client_errors?select=*&at=gte.${d30}&order=at.desc`,
    app_settings: `/rest/v1/app_settings?select=key,value&key=in.(${SITE_SETTINGS_KEYS.join(',')})`,
  }
  const out = { generatedAt: new Date().toISOString(), tables: {}, errors: {} }
  await Promise.all(Object.entries(tables).map(async ([name, spec]) => {
    const [path, max] = Array.isArray(spec) ? spec : [spec, Infinity]
    try { out.tables[name] = await restAll(path, max) }
    catch (e) { out.tables[name] = []; out.errors[name] = e.message || 'read failed' }   // one missing table never hides the rest
  }))
  const T = out.tables
  // Roster: the login link and nothing else is withheld.
  const byId = {}
  for (const p of T.profiles) byId[p.id] = p
  const nameOf = id => (id && byId[id] && byId[id].name) || null
  out.roster = T.profiles.map(p => { const { auth_id, ...rest } = p; return { ...rest, reports_to: nameOf(p.manager_id), director: nameOf(p.director_id), vp: nameOf(p.vp_id) } })
  // Deals with the engine's math on each row.
  out.deals = T.deals.filter(d => d.sale_date).map(d => {
    const a = dealAmounts(d)
    const solo = !d.closer_id || d.setter_id === d.closer_id
    return {
      ...d,
      setter: d.setter?.name || null, closer: d.closer?.name || null, manager: d.manager?.name || null, director: d.director?.name || null, vp: d.vp?.name || null,
      counts_in_totals: !siteCanceled(d) && d.hidden !== true, canceled: siteCanceled(d), finalized: SITE_FINALIZED.test(String(d.status || '')),
      engine: {
        baseline: money(a.baseline), job_price: money(a.job), setter: money(a.setter), closer: solo ? 0 : money(a.closer), solo,
        rep_commission: money(a.repCommission), commission_pct: pctOf(a.repCommission, a.baseline),
        manager: d.manager_id ? money(a.manager) : 0, director: d.director_id ? money(a.director) : 0, vp: d.vp_id ? money(a.vp) : 0,
        overrides: money(a.overrides), total_commission: money(a.totalCommission),
        deduction: money(a.deduction), manual_deduction: money(a.manualDeduction), dealer_fee: money(a.dealerFee), financed: money(a.financed),
        bonus: money(a.bonus), bonus_setter: money(a.bonusSetter), bonus_closer: money(a.bonusCloser), bonus_from: a.bonusFrom,
        exclusions_total: money(a.exclusionsTotal), override_base: money(a.overrideBase),
      },
    }
  })
  // Payroll runs, the way the Payroll page counts them: one run per pay_date;
  // the headline counts FINALIZED deals (Pay Finalized / Paid) + the dated
  // adjustments; other deals on the run are listed as not-yet-finalized.
  const runs = {}
  for (const d of out.deals) {
    if (!d.pay_date || d.hidden === true) continue
    const r = (runs[d.pay_date] ||= { pay_date: d.pay_date, deals: [], payees: {}, finalized_deals: 0, pending_deals: 0, payout_finalized: 0, pending_payout: 0, adjustments: 0, unassigned: 0 })
    const e = d.engine
    const lines = [
      { role: 'setter', id: d.setter_id, name: d.setter, amount: e.setter },
      ...(e.solo ? [] : [{ role: 'closer', id: d.closer_id, name: d.closer, amount: e.closer }]),
      { role: 'manager', id: d.manager_id, name: d.manager, amount: e.manager },
      { role: 'director', id: d.director_id, name: d.director, amount: e.director },
      { role: 'vp', id: d.vp_id, name: d.vp, amount: e.vp },
    ].filter(l => l.amount)
    const total = money(lines.reduce((s, l) => s + l.amount, 0))
    r.deals.push({ id: d.id, deal: d.deal_name, status: d.status, finalized: d.finalized, canceled: d.canceled, install_date: d.install_date, sale_date: d.sale_date, baseline: e.baseline, job_price: e.job_price, commission_verified: d.commission_verified, lines, total })
    if (d.canceled) continue
    if (d.finalized) {
      r.finalized_deals++; r.payout_finalized = money(r.payout_finalized + total)
      for (const l of lines) {
        if (!l.id) { r.unassigned = money(r.unassigned + l.amount); continue }
        const p = (r.payees[l.id] ||= { id: l.id, name: l.name || nameOf(l.id), deal_pay: 0, adjustments: 0, net: 0, deals: 0 })
        p.deal_pay = money(p.deal_pay + l.amount); p.deals++
      }
    } else { r.pending_deals++; r.pending_payout = money(r.pending_payout + total) }
  }
  for (const adj of T.payroll_adjustments) {
    if (!adj.pay_date) continue
    const r = (runs[adj.pay_date] ||= { pay_date: adj.pay_date, deals: [], payees: {}, finalized_deals: 0, pending_deals: 0, payout_finalized: 0, pending_payout: 0, adjustments: 0, unassigned: 0 })
    const pid = adj.payee_id
    const p = (r.payees[pid] ||= { id: pid, name: nameOf(pid), deal_pay: 0, adjustments: 0, net: 0, deals: 0 })
    p.adjustments = money(p.adjustments + (Number(adj.amount) || 0)); r.adjustments = money(r.adjustments + (Number(adj.amount) || 0))
  }
  const lockByDate = {}
  for (const l of T.payroll_locks) lockByDate[l.pay_date] = l
  out.payroll = Object.values(runs).sort((a, b) => String(b.pay_date).localeCompare(String(a.pay_date))).map(r => {
    const payees = Object.values(r.payees).map(p => ({ ...p, net: money(p.deal_pay + p.adjustments) })).sort((a, b) => b.net - a.net)
    const lock = lockByDate[r.pay_date]
    return { ...r, payees, total_net: money(payees.reduce((s, p) => s + p.net, 0)), locked: !!lock, lock: lock || null, deals: r.deals.sort((a, b) => String(a.install_date || '9').localeCompare(String(b.install_date || '9'))) }
  })
  // Deductions ledger (migration 050): pay_date NULL = a debt; parent_id = a recovery of it.
  const adjs = T.payroll_adjustments
  out.ledger = adjs.filter(a => !a.pay_date).map(debt => {
    const recoveries = adjs.filter(a => a.parent_id === debt.id)
    const recovered = money(recoveries.reduce((s, a) => s + Math.abs(Number(a.amount) || 0), 0))
    const owed = Math.abs(Number(debt.amount) || 0)
    const remaining = money(Math.max(0, owed - recovered))
    return { ...debt, payee: nameOf(debt.payee_id), owed, recovered, remaining, status: debt.written_off_at ? 'written_off' : remaining === 0 ? 'settled' : recovered > 0 ? 'partial' : 'open', recoveries }
  })
  out.settings = Object.fromEntries(T.app_settings.map(s => [s.key, s.value]))
  out.summary = {
    profiles: T.profiles.length, deals: out.deals.length, payroll_runs: out.payroll.length, ledger_open: out.ledger.filter(l => l.status === 'open' || l.status === 'partial').length,
    payments: T.payments.length, adjustments: adjs.length, notes: T.deal_notes.length, history_rows: T.deal_history.length, leads: T.leads.length, competitions: T.competitions.length,
    table_errors: Object.keys(out.errors).length ? out.errors : undefined,
  }
  return out
}
const siteOf = d => d.site || { tables: {}, roster: [], deals: [], payroll: [], ledger: [], settings: {}, errors: {} }
const siteErr = d => (d.sources.site || {}).status === 'ok' ? undefined : (d.sources.site || {}).status
const J = { jarvisOnly: true }
analystRoute('/api/analyst/site/roster', 'site', (d, req) => {
  const q = String(req.query.q || '').toLowerCase(), active = String(req.query.active || '')
  const rows = siteOf(d).roster.filter(p => matchesQ(p, q) && (active === '' || String(p.active !== false) === active))
  return { total: siteOf(d).roster.length, returned: rows.length, error: siteErr(d), rows }
}, J)
// The deals table is fetched WHOLE into the bundle (no cap, no date floor), so
// this feed never needs the direct path — every deal is already here and the
// only limiter was the 120-day default. since / until / date_field / office /
// offset therefore all work against the snapshot.
analystRoute('/api/analyst/site/deals', 'site', (d, req) => {
  const all = siteOf(d).deals
  const days = clampInt(req.query.days, 120, 2000), limit = clampInt(req.query.limit, 300, 3000)
  const offset = clampInt(req.query.offset, 0, 1e6)
  const since = String(req.query.since || ''), until = String(req.query.until || '')
  if ((since && !isDay(since)) || (until && !isDay(until))) throw badRequest('since / until must be YYYY-MM-DD')
  const df = String(req.query.date_field || 'sold')
  if (!(df in DEAL_DATE_FIELDS)) throw badRequest(`date_field must be one of ${Object.keys(DEAL_DATE_FIELDS).join(', ')}`)
  const key = DEAL_DATE_FIELDS[df]
  // `since` REPLACES the rolling window rather than stacking with it — two
  // date floors on one query is the kind of thing that silently returns less
  // than either asked for.
  const floor = since || dayFloor(days)
  const q = String(req.query.q || '').toLowerCase(), status = String(req.query.status || '').toLowerCase()
  const rep = String(req.query.rep || '').toLowerCase(), office = String(req.query.office || '').toLowerCase()
  const rows = all.filter(x =>
    String(x[key] || '') >= floor && (!until || String(x[key] || '') <= until) &&
    matchesQ(x, q) &&
    (!status || String(x.status || '').toLowerCase().includes(status)) &&
    (!office || String(x.office || '').toLowerCase().includes(office)) &&
    (!rep || [x.setter, x.closer].some(n => n && n.toLowerCase().includes(rep))))
  const page = rows.slice(offset, offset + limit)
  const more = offset + limit < rows.length
  return {
    days: since ? undefined : days, date_field: df, since: floor, until: until || null,
    total: all.length, matched: rows.length, offset, returned: page.length,
    more, next_offset: more ? offset + limit : null,
    error: siteErr(d), rows: page,
  }
}, J)
analystRoute('/api/analyst/site/payroll', 'site', (d, req) => {
  const all = siteOf(d).payroll
  const payDate = String(req.query.pay_date || ''), days = clampInt(req.query.days, 120, 2000), limit = clampInt(req.query.limit, 12, 200)
  const offset = clampInt(req.query.offset, 0, 1e6)
  const since = String(req.query.since || ''), until = String(req.query.until || '')
  if ((since && !isDay(since)) || (until && !isDay(until))) throw badRequest('since / until must be YYYY-MM-DD')
  const floor = since || dayFloor(days)
  const runs = all.filter(r => payDate ? r.pay_date === payDate : (String(r.pay_date) >= floor && (!until || String(r.pay_date) <= until)))
  const summary = runs.map(r => ({ pay_date: r.pay_date, finalized_deals: r.finalized_deals, pending_deals: r.pending_deals, payout_finalized: r.payout_finalized, adjustments: r.adjustments, total_net: r.total_net, unassigned: r.unassigned, locked: r.locked }))
  const page = runs.slice(offset, offset + limit)
  const more = offset + limit < runs.length
  return { runs_total: all.length, matched: runs.length, since: floor, until: until || null, offset, returned: page.length, more, next_offset: more ? offset + limit : null, error: siteErr(d), summary, runs: String(req.query.detail || '1') === '0' ? undefined : page }
}, J)
analystRoute('/api/analyst/site/ledger', 'site', (d, req) => {
  const q = String(req.query.q || '').toLowerCase(), status = String(req.query.status || '').toLowerCase()
  const rows = siteOf(d).ledger.filter(l => matchesQ(l, q) && (!status || l.status === status))
  return { total: siteOf(d).ledger.length, returned: rows.length, error: siteErr(d), rows }
}, J)
// A bad PARAMETER is the caller's fault, so it answers 400, not the 500 that
// analystRoute gives a genuine failure — a model told "server error" retries,
// where "since must be YYYY-MM-DD" gets fixed.
const badRequest = msg => { const e = new Error(msg); e.status = 400; return e }
const notFound = msg => { const e = new Error(msg); e.status = 404; return e }
// Declared ABOVE the feed list because the list CALLS it while being built. A
// `const` read above its own declaration passes lint and build and throws at
// module load — the documented trap that white-screened Leads.
const repFilter = (...fields) => (rows, req) => {
  const rep = String(req.query.rep || '').toLowerCase()
  return rep ? rows.filter(r => fields.some(f => r[f] && String(r[f]).toLowerCase().includes(rep))) : rows
}
// name → [table, dateKey, extra?]. `extra(rows, req, d)` applies the per-feed
// filters Grok's spec asks for; `eq` names the columns a caller may pin on the
// DIRECT path (values encoded, column names from here only).
const SITE_TABLE_FEEDS = [
  ['adjustments', 'payroll_adjustments', 'pay_date'],
  ['locks', 'payroll_locks', 'pay_date'],
  ['lock-overrides', 'payroll_lock_overrides', null],
  ['payments', 'payments', null],
  ['notes', 'deal_notes', 'created_at', { eq: { deal_id: isUuid } }],
  // deal_history had NO date key, which is why it could not be paged past its
  // 3,000-row cap. `days` still defaults to 0, so the DEFAULT response is
  // unchanged — the key only enables since/until.
  ['history', 'deal_history', 'changed_at', { eq: { deal_id: isUuid } }],
  ['leads', 'leads', 'appointment_at'],
  ['competitions', 'competitions', null],
  ['team-changes', 'team_changes', null],
  ['pending-team-moves', 'pending_team_moves', null],
  ['weekly-stats', 'weekly_stats', null],
  ['field-activity', 'field_activity', 'activity_date'],
  // ── feeds added for tables the site uses that nothing exposed ──
  ['checklists', 'deal_checklist', 'checked_at', { eq: { deal_id: isUuid }, extra: checklistFilter }],
  ['checklist-history', 'deal_checklist_history', 'at', { eq: { deal_id: isUuid } }],
  ['targets', 'targets', 'effective'],
  ['audit-overrides', 'audit_overrides', 'corrected_at', { eq: { deal_id: isUuid } }],
  ['lead-history', 'lead_history', 'changed_at', { eq: { lead_id: isUuid }, extra: leadHistoryFilter }],
  ['notifications', 'notifications', 'created_at', { eq: { deal_id: isUuid } }],
  ['field-knocks', 'field_knocks', 'knock_at', { extra: repFilter('rep_name', 'rep_email') }],
  ['client-errors', 'client_errors', 'at'],
]
// `pay_date`, `project_id` and `open_only` are properties of the DEAL, not of
// the checklist row, so they resolve through the bundle's deals — there is no
// payroll-checklist table, and "a pay run's checklist" can only mean "the
// checklists of the deals on that run".
function checklistFilter(rows, req, d) {
  const payDate = String(req.query.pay_date || ''), projectId = String(req.query.project_id || '')
  const openOnly = String(req.query.open_only || '') === '1'
  let out = openOnly ? rows.filter(r => r.checked === false) : rows
  if (payDate || projectId) {
    const deals = (siteOf(d).tables || {}).deals || []
    const ids = new Set(deals.filter(x =>
      (!payDate || String(x.pay_date || '') === payDate) &&
      (!projectId || String(x.project_id || '') === projectId)).map(x => x.id))
    out = out.filter(r => ids.has(r.deal_id))
  }
  return out
}
function leadHistoryFilter(rows, req, d) {
  const rep = String(req.query.rep || '').toLowerCase()
  if (!rep) return rows
  const leads = (siteOf(d).tables || {}).leads || []
  const ids = new Set(leads.filter(l => [l.setter_name, l.closer_name].some(n => n && String(n).toLowerCase().includes(rep))).map(l => l.id))
  return rows.filter(r => ids.has(r.lead_id))
}
for (const [name, table, dateKey, opts = {}] of SITE_TABLE_FEEDS) {
  analystRoute(`/api/analyst/site/${name}`, 'site', async (d, req) => {
    const q = String(req.query.q || '').toLowerCase()
    const limit = clampInt(req.query.limit, 300, 3000), offset = clampInt(req.query.offset, 0, 1e6)
    const since = String(req.query.since || ''), until = String(req.query.until || '')
    if ((since && !isDay(since)) || (until && !isDay(until))) throw badRequest('since / until must be YYYY-MM-DD')
    if (since && !dateKey) throw badRequest(`${name} has no date column, so since / until do not apply`)
    // An explicit `since` means "go past the snapshot", so it reads the table
    // directly within those bounds. Without one, nothing about this feed moves.
    if (since) {
      const eq = {}
      for (const [col, ok] of Object.entries(opts.eq || {})) { const v = String(req.query[col] || ''); if (v) { if (!ok(v)) throw badRequest(`${col} must be a uuid`); eq[col] = v } }
      const page = await siteTableQuery(table, { dateKey, since, until, eq, limit, offset })
      let rows = page.rows.filter(r => matchesQ(r, q))
      if (opts.extra) rows = opts.extra(rows, req, d)
      return { table, served_from: 'direct', since, until: until || null, offset, returned: rows.length, more: page.more, next_offset: page.next_offset, note: 'Read straight from the table within these bounds, so it is not limited by the hourly snapshot. `total` is not reported here — counting the whole table would cost a second query.', error: (siteOf(d).errors || {})[table], rows }
    }
    const all = (siteOf(d).tables || {})[table] || []
    const days = dateKey ? clampInt(req.query.days, 0, 2000) : 0, floor = days ? dayFloor(days) : ''
    let rows = all.filter(r => matchesQ(r, q) && (!floor || String(r[dateKey] || '').slice(0, 10) >= floor))
    for (const [col, ok] of Object.entries(opts.eq || {})) { const v = String(req.query[col] || ''); if (v) { if (!ok(v)) throw badRequest(`${col} must be a uuid`); rows = rows.filter(r => String(r[col] || '') === v) } }
    if (opts.extra) rows = opts.extra(rows, req, d)
    const page = rows.slice(offset, offset + limit)
    return { table, served_from: 'bundle', total: all.length, matched: rows.length, offset, returned: page.length, more: offset + limit < rows.length, next_offset: offset + limit < rows.length ? offset + limit : null, error: siteErr(d) || (siteOf(d).errors || {})[table], rows: page }
  }, J)
}
// ── One deal, everything about it ─────────────────────────────────────────
// Takes a deal id OR an ArcSite project_id, because those are the two handles
// anyone actually has: the site uses the uuid, the sheet and ArcSite use the
// project id.
//
// The checklist, notes and history are read DIRECTLY by deal_id rather than
// sliced out of the bundle. For a single deal that is three tiny indexed
// queries, and it is the only way the answer is COMPLETE: the bundle holds the
// newest 3,000 history rows and 180 days of notes, so a deal from last spring
// would come back looking like it had never been edited or discussed.
analystRoute('/api/analyst/site/deals/:id', 'site', async (d, req) => {
  const key = String(req.params.id || '').trim()
  if (!key) throw badRequest('give a deal id (uuid) or an ArcSite project_id')
  const byId = isUuid(key)
  const deal = (siteOf(d).deals || []).find(x => byId ? x.id === key : String(x.project_id || '') === key)
  if (!deal) throw notFound(`no deal with that ${byId ? 'id' : 'project_id'} in the snapshot (deals with no sale_date are not included)`)
  const one = async (table, col = 'deal_id', limit = 500) => {
    try { return (await siteTableQuery(table, { eq: { [col]: deal.id }, limit })).rows }
    catch (e) { return { error: e.message || 'read failed' } }
  }
  const [checklist, notes, history, overrides] = await Promise.all([
    one('deal_checklist'), one('deal_notes'), one('deal_history', 'deal_id', 1000), one('audit_overrides'),
  ])
  return {
    matched_on: byId ? 'deal id' : 'project_id',
    deal,
    // Named so nothing reads as "the deal has no history" when a read failed.
    checklist, notes, history, audit_overrides: overrides,
    counts: { checklist: Array.isArray(checklist) ? checklist.length : null, notes: Array.isArray(notes) ? notes.length : null, history: Array.isArray(history) ? history.length : null, audit_overrides: Array.isArray(overrides) ? overrides.length : null },
    note: 'checklist / notes / history / audit_overrides are read straight from their tables for this one deal, so they are complete rather than limited by the hourly snapshot.',
    error: siteErr(d),
  }
}, J)

// ── Data quality, REPORT ONLY ─────────────────────────────────────────────
// Per Keaton's instruction: list them, change nothing. A blank office is the
// one that costs money — `dealAmounts` falls back to the DEFAULT director/VP
// rate when the office is unknown, which is 5% where Tucson should be 3.75%.
analystRoute('/api/analyst/site/data-issues', 'site', (d, req) => {
  const all = siteOf(d).deals || []
  const limit = clampInt(req.query.limit, 300, 3000), offset = clampInt(req.query.offset, 0, 1e6)
  const only = String(req.query.issue || '').toLowerCase()
  const flagsFor = x => {
    const f = []
    if (!String(x.office || '').trim()) f.push('no_office')
    if (!x.setter_id) f.push('no_setter')
    if (!x.setter_id && !x.closer_id) f.push('no_rep_at_all')
    if (!String(x.project_id || '').trim()) f.push('no_project_id')
    return f
  }
  const rows = []
  for (const x of all) {
    const issues = flagsFor(x)
    if (!issues.length || (only && !issues.includes(only))) continue
    rows.push({ id: x.id, project_id: x.project_id || null, deal_name: x.deal_name || null, sale_date: x.sale_date, install_date: x.install_date || null, pay_date: x.pay_date || null, office: x.office || null, setter: x.setter, closer: x.closer, status: x.status, counts_in_totals: x.counts_in_totals, finalized: x.finalized, baseline: x.engine ? x.engine.baseline : null, issues })
  }
  // TWO counts per issue, because they answer different questions: `all` is
  // every row in the table, `counting` excludes canceled and hidden deals —
  // which is the number worth acting on, since the others reach no total.
  const tally = key => ({ all: rows.filter(r => r.issues.includes(key)).length, counting: rows.filter(r => r.issues.includes(key) && r.counts_in_totals).length })
  const page = rows.slice(offset, offset + limit)
  const more = offset + limit < rows.length
  return {
    deals_total: all.length,
    counts: { no_office: tally('no_office'), no_setter: tally('no_setter'), no_rep_at_all: tally('no_rep_at_all'), no_project_id: tally('no_project_id') },
    affected_deals: { all: rows.length, counting: rows.filter(r => r.counts_in_totals).length },
    why_it_matters: {
      no_office: 'The director/VP override falls back to the DEFAULT rate when the office is blank — 5% where Tucson should be 3.75%, so the override is overstated on those deals.',
      no_setter: 'Allowed since migration 060 so a sold job always imports; the deal sits in Needs review and its setter share pays nobody until someone is assigned.',
      no_rep_at_all: 'Neither setter nor closer resolved, so the deal is credited to no one on any leaderboard or team breakdown (it still counts in company totals).',
      no_project_id: 'Hand-entered, or split off a change alert. The sheet sync matches a deal with no project_id BY CUSTOMER NAME, so an unrelated job can later adopt it.',
    },
    report_only: true,
    offset, returned: page.length, more, next_offset: more ? offset + limit : null,
    error: siteErr(d), rows: page,
    // Appointments the Set total now keeps even when the setter matches
    // nobody, plus likely duplicates (same customer, same minute, created
    // seconds apart). Report only — nothing here ignores or deletes a row.
    // The bundle's leads are the last 180 days.
    appointments: appointmentIssues((siteOf(d).tables || {}).leads || [], {
      nonRepNames: (siteOf(d).settings || {}).feed_non_reps || [],
    }),
  }
}, J)
analystRoute('/api/analyst/site/goals', 'site', d => {
  const t = siteOf(d).tables || {}
  return { error: siteErr(d), monthly_goals: t.monthly_goals || [], rep_goals: t.rep_goals || [], personal_goals: t.personal_goals || [] }
}, J)
analystRoute('/api/analyst/site/teams', 'site', d => {
  const t = siteOf(d).tables || {}
  return { error: siteErr(d), sales_teams: t.sales_teams || [], team_members: t.team_members || [], bonus_tiers: t.bonus_tiers || [], team_changes: t.team_changes || [], pending_team_moves: t.pending_team_moves || [] }
}, J)
analystRoute('/api/analyst/site/settings', 'site', d => ({ error: siteErr(d), settings: siteOf(d).settings, summary: siteOf(d).summary }), J)

// ── GHL in full, read-only, for Jarvis — "double-check all the work" ────────
// Opportunities with EVERY custom field resolved to its name (not just the
// handful the sync writes), each attached contract file, the contacts behind
// them with their price/install/PM fields, and pipeline/stage names. Then a
// RECONCILE view that lines each opportunity up against the AI sheet (the
// source of truth for money), its contact and the install calendar and flags
// what disagrees — the same checks a human would make reviewing our sync.
async function ghlGetRetry(path, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await ghlGet(path) }
    catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))) }
  }
}
function ghlFieldValue(c) {
  const v = c.fieldValueString ?? c.fieldValueNumber ?? c.fieldValueDate ?? c.fieldValueFiles ?? c.fieldValueArray ?? c.fieldValue ?? c.value ?? null
  if (c.fieldValueDate != null && typeof v === 'number') return new Date(v).toISOString().slice(0, 10)
  return v
}
async function ghlFullSnapshot() {
  const pause = ms => new Promise(r => setTimeout(r, ms))
  const [pj, oppDefs, conDefs] = await Promise.all([
    ghlGetRetry(`/opportunities/pipelines?locationId=${GHL_LOCATION_ID}`),
    ghlGetRetry(`/locations/${GHL_LOCATION_ID}/customFields?model=opportunity`),
    ghlGetRetry(`/locations/${GHL_LOCATION_ID}/customFields?model=contact`),
  ])
  const stageName = {}, pipeName = {}, pipelines = []
  for (const p of (pj.pipelines || [])) { pipeName[p.id] = p.name; pipelines.push({ id: p.id, name: p.name, stages: (p.stages || []).map(s => ({ id: s.id, name: s.name })) }); for (const s of (p.stages || [])) stageName[s.id] = s.name }
  const oppField = {}, conField = {}
  for (const f of (oppDefs.customFields || [])) oppField[f.id] = { name: f.name, type: f.dataType }
  for (const f of (conDefs.customFields || [])) conField[f.id] = { name: f.name, type: f.dataType }
  // Field names are kept exactly as GHL has them — several carry a trailing
  // space ("Commission ", "Job Price ", "New Price ") — so lookups go through
  // ghlFld(), which ignores spacing and case. DATE fields arrive as epoch ms on
  // contacts and are rendered as yyyy-mm-dd.
  const resolve = (fields, defs) => {
    const out = {}
    for (const c of (fields || [])) {
      const def = defs[c.id]; if (!def || def.type === 'FILE_UPLOAD') continue
      let v = ghlFieldValue(c)
      if (def.type === 'DATE' && typeof v === 'number') v = new Date(v).toISOString().slice(0, 10)
      if (def.type === 'DATE' && typeof v === 'string' && /^\d{12,}$/.test(v)) v = new Date(Number(v)).toISOString().slice(0, 10)
      out[def.name] = v
    }
    return out
  }
  // 1. Every opportunity.
  const opportunities = [], errors = []
  let path = `/opportunities/search?location_id=${GHL_LOCATION_ID}&limit=100`, pages = 0, partial = false
  while (path && pages < 300) {
    let j = null
    try { j = await ghlGetRetry(path) } catch (e) { errors.push(`opportunities page ${pages + 1}: ${e.message}`); partial = true; break }
    for (const op of (j.opportunities || [])) {
      const contracts = oppContractEntries(op)
      opportunities.push({
        id: op.id, name: op.name, contact_id: op.contactId || null, pipeline: pipeName[op.pipelineId] || op.pipelineId, stage: stageName[op.pipelineStageId] || op.pipelineStageId,
        status: op.status, value: op.monetaryValue ?? null, assigned_to: op.assignedTo || null, source: op.source || null,
        project_id: oppProjectId(op) || null, install_date: oppInstallDay(op),
        fields: resolve(op.customFields, oppField),
        contracts: contracts.length, contract_files: contracts, created: op.createdAt, updated: op.updatedAt, last_stage_change: op.lastStageChangeAt || null,
      })
    }
    pages++
    const next = j.meta && j.meta.nextPageUrl
    path = next && next.startsWith(GHL_BASE) ? next.slice(GHL_BASE.length) : null
    await pause(150)
  }
  // 2. The contacts behind them (paged list; only those on an opportunity are kept).
  const wanted = new Set(opportunities.map(o => o.contact_id).filter(Boolean))
  const contacts = {}
  let cpath = `/contacts/?locationId=${GHL_LOCATION_ID}&limit=100`, cpages = 0
  while (cpath && cpages < 200) {
    let j = null
    try { j = await ghlGetRetry(cpath) } catch (e) { errors.push(`contacts page ${cpages + 1}: ${e.message}`); partial = true; break }
    for (const c of (j.contacts || [])) {
      if (!wanted.has(c.id)) continue
      const files = []
      for (const f of (c.customFields || c.customField || [])) {
        const def = conField[f.id]; if (!def || def.type !== 'FILE_UPLOAD') continue
        let v = f.value ?? f.fieldValue ?? f.fieldValueFiles ?? null
        if (v && typeof v === 'object' && !Array.isArray(v)) v = Object.values(v)
        for (const x of (Array.isArray(v) ? v : [])) if (x && !x.deleted && (x.url || (x.meta && x.meta.url))) files.push({ field: def.name, url: x.url || x.meta.url, name: (x.meta && (x.meta.originalname || x.meta.name)) || 'file' })
      }
      contacts[c.id] = {
        id: c.id, name: c.contactName || [c.firstName, c.lastName].filter(Boolean).join(' ') || null, phone: c.phone || null, email: c.email || null,
        address: [c.address1, c.city, c.state, c.postalCode].filter(Boolean).join(', ') || null,
        fields: resolve(c.customFields || c.customField, conField), files: files.length, file_list: files, created: c.dateAdded || null, updated: c.dateUpdated || null,
      }
    }
    cpages++
    const m = j.meta || {}
    cpath = (m.startAfterId && m.startAfter && (j.contacts || []).length) ? `/contacts/?locationId=${GHL_LOCATION_ID}&limit=100&startAfterId=${m.startAfterId}&startAfter=${m.startAfter}` : null
    await pause(150)
  }
  opportunities.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))
  return { generatedAt: new Date().toISOString(), pipelines, fields: { opportunity: Object.values(oppField).map(f => f.name), contact: Object.values(conField).map(f => f.name) }, opportunities, contacts, meta: { opportunity_pages: pages, contact_pages: cpages, contacts_kept: Object.keys(contacts).length, partial, errors } }
}
const ghlOf = d => d.ghl || { pipelines: [], fields: {}, opportunities: [], contacts: {}, meta: {} }
// A resolved field by name, ignoring case and stray spaces ("Baseline Price",
// "Commission " and "commission" all match).
const ghlFld = (fields, name) => {
  if (!fields) return null
  const want = String(name).toLowerCase().replace(/\s+/g, '')
  for (const k of Object.keys(fields)) if (k.toLowerCase().replace(/\s+/g, '') === want) return fields[k]
  return null
}
const ghlErr = d => (d.sources.ghl || {}).status === 'ok' ? undefined : (d.sources.ghl || {}).status
// Sheet money can be a parenthesised negative — "($743.99)" — which a plain
// digit-strip reads as +743.99 (Jarvis caught three lost minus signs).
const numOf = v => {
  if (v == null || v === '') return null
  const s = String(v).trim(), neg = /^\(.*\)$/.test(s) || /^-/.test(s)
  const n = Number(s.replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? (neg ? -n : n) : null
}
analystRoute('/api/analyst/ghl/opportunities', 'ghl', (d, req) => {
  const g = ghlOf(d), all = g.opportunities
  const days = clampInt(req.query.days, 0, 2000), floor = days ? dayFloor(days) : '', limit = clampInt(req.query.limit, 200, 2000)
  const q = String(req.query.q || '').toLowerCase(), stage = String(req.query.stage || '').toLowerCase(), pipeline = String(req.query.pipeline || '').toLowerCase()
  const pid = String(req.query.project_id || '').trim(), contracts = String(req.query.contracts || '')
  const rows = all.filter(o => (!floor || String(o.updated || '').slice(0, 10) >= floor) && matchesQ(o, q) && (!stage || String(o.stage).toLowerCase().includes(stage)) && (!pipeline || String(o.pipeline).toLowerCase().includes(pipeline)) && (!pid || o.project_id === pid) && (contracts === '' || (contracts === '0' ? o.contracts === 0 : o.contracts >= Number(contracts))))
  const withContact = String(req.query.contact || '') === '1'
  return { pipelines: g.pipelines, meta: g.meta, total: all.length, matched: rows.length, returned: Math.min(rows.length, limit), error: ghlErr(d), rows: rows.slice(0, limit).map(o => withContact ? { ...o, contact: g.contacts[o.contact_id] || null } : o) }
}, J)
analystRoute('/api/analyst/ghl/contacts', 'ghl', (d, req) => {
  const g = ghlOf(d), all = Object.values(g.contacts)
  const q = String(req.query.q || '').toLowerCase(), limit = clampInt(req.query.limit, 200, 2000), id = String(req.query.id || '')
  const rows = all.filter(c => (!id || c.id === id) && matchesQ(c, q))
  return { total: all.length, matched: rows.length, returned: Math.min(rows.length, limit), error: ghlErr(d), rows: rows.slice(0, limit) }
}, J)
analystRoute('/api/analyst/ghl/fields', 'ghl', d => ({ error: ghlErr(d), pipelines: ghlOf(d).pipelines, fields: ghlOf(d).fields, meta: ghlOf(d).meta }), J)
// The double-check: each opportunity with a Project ID against the AI sheet,
// its contact and the install calendar. Every disagreement is named.
analystRoute('/api/analyst/ghl/reconcile', 'ghl', (d, req) => {
  const g = ghlOf(d)
  const sheetJobs = (d.sheet && d.sheet.jobs) || { headers: [], rows: [] }, sheetSched = (d.sheet && d.sheet.schedule) || { headers: [], rows: [] }
  const h = (t, re) => t.headers.find(x => re.test(String(x).toLowerCase()))
  const pidH = h(sheetJobs, /project\s*id/), priceH = h(sheetJobs, /pre.?tax\s*sale/) || h(sheetJobs, /approved\s*total/), baseH = h(sheetJobs, /baseline/), commH = sheetJobs.headers.find(x => /commission/.test(String(x).toLowerCase()) && !String(x).includes('%'))
  const sPidH = h(sheetSched, /proposal\s*id|project\s*id/), sInstH = h(sheetSched, /install\s*date/), sDocH = h(sheetSched, /doc\s*#/), jDocH = h(sheetJobs, /doc\s*#/)
  // The Jobs tab holds ONE ROW PER SIGNED PROPOSAL, newest first — a change
  // order is a new row under the same Project ID. The first row seen is the
  // current contract (the same row jobRowForProject uses); keeping the last
  // one instead compared every change order against its ORIGINAL price and
  // produced false disputes on Oct 28.
  const byPid = {}, rowsPerPid = {}
  if (pidH) for (const r of sheetJobs.rows) { const k = String(r[pidH] || '').trim(); if (!k) continue; rowsPerPid[k] = (rowsPerPid[k] || 0) + 1; if (!byPid[k]) byPid[k] = r }
  const apprH = h(sheetJobs, /approved\s*date/)
  const schedByDoc = {}; if (sDocH) for (const r of sheetSched.rows) { const k = String(r[sDocH] || '').trim(); if (k) schedByDoc[k] = r }
  const calByOpp = {}; for (const j of ((d.calendar_full && d.calendar_full.jobs) || [])) if (j.ghlOpportunityId) calByOpp[j.ghlOpportunityId] = j
  const dealByPid = {}; for (const x of (d.site && d.site.deals) || []) if (x.project_id) dealByPid[x.project_id] = x
  const days = clampInt(req.query.days, 0, 2000), floor = days ? dayFloor(days) : '', limit = clampInt(req.query.limit, 300, 3000)
  const onlyIssues = String(req.query.issues_only || '') === '1', q = String(req.query.q || '').toLowerCase()
  // Scope by INSTALL date. The sync/backfill work covered installs from
  // 2026-10-13 on; older jobs predate it (most carry no contract in GHL by
  // history, not by fault). Default = in-scope only; install_since=2020-01-01
  // for everything. Opps with no install date are always included.
  const installSince = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.install_since || '')) ? String(req.query.install_since) : '2026-10-13'
  const counts = {}, rows = []
  let checked = 0, skippedHistorical = 0
  for (const o of g.opportunities) {
    if (!o.project_id) continue
    if (floor && String(o.updated || '').slice(0, 10) < floor) continue
    if (o.status === 'lost' || o.status === 'abandoned') continue
    const sheet = byPid[o.project_id] || null, contact = g.contacts[o.contact_id] || null, cal = calByOpp[o.id] || null, deal = dealByPid[o.project_id] || null
    // Scope date: the opp's Install Date, else the calendar's, else the contact's
    // Install Date, else when the opp was created — so an opp with an empty
    // Install Date field is placed in time rather than treated as current.
    const scopeDate = o.install_date || (cal && cal.installDate) || (contact && ghlFld(contact.fields, 'Install Date')) || String(o.created || '').slice(0, 10)
    if (scopeDate && String(scopeDate).slice(0, 10) < installSince) { skippedHistorical++; continue }
    checked++
    const issues = []
    const value = numOf(o.value), price = numOf(ghlFld(o.fields, 'Price')), sheetPrice = sheet ? numOf(sheet[priceH]) : null
    const ob = numOf(ghlFld(o.fields, 'Baseline Price')), oc = numOf(ghlFld(o.fields, 'Commission'))
    if (!sheet) issues.push('no AI-sheet Jobs row for this Project ID')
    else {
      if (sheetPrice != null && value != null && !arcSame(sheetPrice, value)) issues.push(`value $${value} ≠ AI-sheet sale price $${sheetPrice}`)
      const sb = numOf(sheet[baseH])
      if (sb != null && ob != null && !arcSame(sb, ob)) issues.push(`Baseline Price field $${ob} ≠ AI-sheet baseline $${sb}`)
      if (sb != null && ob == null) issues.push('Baseline Price field empty (AI sheet has one)')
      const sc = numOf(sheet[commH])
      if (/outside|knock/i.test(o.pipeline) && sc != null && oc != null && !arcSame(sc, oc)) issues.push(`Commission field $${oc} ≠ AI-sheet commission $${sc}`)
    }
    if (price != null && value != null && !arcSame(price, value)) issues.push(`Price field $${price} ≠ value $${value}`)
    if (o.contracts === 0 && !/new lead/i.test(o.stage)) issues.push('no contract attached')
    const np = contact ? numOf(ghlFld(contact.fields, 'New Price')) : null, jp = contact ? numOf(ghlFld(contact.fields, 'Job Price')) : null
    if (contact) {
      if (np != null && value != null && !arcSame(np, value)) issues.push(`contact New Price $${np} ≠ value $${value}`)
      if (np == null && jp != null && value != null && !arcSame(jp, value)) issues.push(`contact Job Price $${jp} ≠ value $${value} (no New Price)`)
    } else if (o.contact_id) issues.push('contact not found in GHL snapshot')
    if (cal && cal.installDate && o.install_date && cal.installDate !== o.install_date) issues.push(`install date ${o.install_date} ≠ calendar ${cal.installDate}`)
    if (cal && cal.value != null && value != null && !arcSame(cal.value, value)) issues.push(`calendar job value $${cal.value} ≠ value $${value}`)
    if (deal && deal.engine && value != null && !arcSame(deal.engine.job_price, value) && !deal.canceled) issues.push(`commission-site job price $${deal.engine.job_price} ≠ value $${value}`)
    for (const i of issues) { const k = i.replace(/\$[\d.,-]+/g, '$').replace(/\d{4}-\d{2}-\d{2}/g, 'date'); counts[k] = (counts[k] || 0) + 1 }
    const row = { opportunity_id: o.id, customer: o.name, project_id: o.project_id, pipeline: o.pipeline, stage: o.stage, status: o.status, value, price_field: price, baseline_field: ob, commission_field: oc, sheet_price: sheetPrice, sheet_approved: sheet && apprH ? sheet[apprH] : null, sheet_signed_rows: rowsPerPid[o.project_id] || 0, contracts: o.contracts, install_date: o.install_date, scope_date: String(scopeDate || '').slice(0, 10) || null, calendar_job: cal ? cal.jobNumber : null, calendar_install: cal ? cal.installDate : null, calendar_value: cal ? cal.value : null, site_deal_price: deal && deal.engine ? deal.engine.job_price : null, contact_new_price: np, contact_job_price: jp, updated: o.updated, issues }
    if ((!onlyIssues || issues.length) && matchesQ(row, q)) rows.push(row)
  }
  rows.sort((a, b) => b.issues.length - a.issues.length || String(b.updated || '').localeCompare(String(a.updated || '')))
  return { install_since: installSince, checked, skipped_historical: skippedHistorical, with_issues: rows.filter(r => r.issues.length).length, issue_counts: counts, sheet_rows: sheetJobs.rows.length, error: ghlErr(d) || (d.sources.sheet && d.sources.sheet.status !== 'ok' ? 'sheet: ' + d.sources.sheet.status : undefined), returned: Math.min(rows.length, limit), rows: rows.slice(0, limit) }
}, J)

// ── Field audit — READ-ONLY, every mapped field, every job ──────────────────
// Approved by Jarvis's review (Oct 29). Checks that the AI sheet's calculated
// values for the latest VALID SIGNED revision of each job carried through to
// every destination field — opportunity value, Price, Baseline Price, Mark Up,
// Commission, the contact's New Price / Job Price, the PM calendar's value —
// for EVERY opportunity with a Project ID, whatever its stage or status, plus
// every calendar job linked to an opportunity. "Latest valid signed revision"
// is resolved through ArcSite (approved + signed PDF; void and unsigned never
// count) and matched to the sheet row carrying that revision's total; same-day
// ties resolve by proposal id; anything that doesn't resolve cleanly is HELD as
// ambiguous, never guessed. Strictly read-only: the only write is storing the
// result in app_settings. It authorizes nothing — the narrow repair pass
// (arcContractAudit) is untouched.
const ARC_FIELD_AUDIT_KEY = 'arcsite_field_audit'
const GHL_CONTACT_NEW_PRICE = 'X6s8Kc6QVEVyzSIISktA', GHL_CONTACT_JOB_PRICE = 'gz5Xoix8Sd37hUbrvQuQ'
const sheetHeader = (t, re) => t.headers.find(x => re.test(String(x).toLowerCase()))

async function arcFieldAudit({ maxArc = 2000 } = {}) {
  const started = Date.now()
  const out = { at: new Date().toISOString(), day: phoenixNow().day, read_only: true, checked: 0, ok: 0, with_issues: 0, ambiguous: 0, arcsite_lookups: 0, issue_counts: {}, basis_counts: {}, jobs: [], errors: [] }
  const [ghl, sheet, calJobs] = await Promise.all([ghlFullSnapshot(), readInstallSheet(), calendarExport('/api/export/jobs').catch(e => { out.errors.push('calendar: ' + e.message); return null })])
  const jobsTab = sheet.jobs || { headers: [], rows: [] }
  const H = {
    // Approved Total is what the customer signed and what GHL/calendar carry;
    // Pre-Tax Sale differs on taxed/fee'd jobs and produced 10 false "sheet has
    // no row at the signed total" flags (Oct 29) plus Kym's one-cent gap.
    pid: sheetHeader(jobsTab, /project\s*id/), price: sheetHeader(jobsTab, /approved\s*total/) || sheetHeader(jobsTab, /pre.?tax\s*sale/),
    pretax: sheetHeader(jobsTab, /pre.?tax\s*sale/), proposal: sheetHeader(jobsTab, /proposal\s*id/),
    baseline: sheetHeader(jobsTab, /baseline/), approved: sheetHeader(jobsTab, /approved\s*date/),
    commission: jobsTab.headers.find(x => /commission/.test(String(x).toLowerCase()) && !String(x).includes('%')),
  }
  const sheetByPid = {}
  for (const r of jobsTab.rows) { const k = String(r[H.pid] || '').trim(); if (k) (sheetByPid[k] ||= []).push(r) }   // sheet order = newest first
  const calByOpp = {}
  for (const j of listOf(calJobs)) if (j.ghlOpportunityId) calByOpp[j.ghlOpportunityId] = j
  const oppsByPid = {}
  for (const o of ghl.opportunities) if (o.project_id && !/lost|abandon/i.test(o.status || '')) (oppsByPid[o.project_id] ||= []).push(o)
  // Mark Up on the opportunity is sale price − baseline (how the sync stamps
  // it); the sheet's "Whole-Proj Markup" column is a different thing and must
  // not be compared to it (the first run produced 97 false mismatches that way).
  const rowVals = r => { const price = numOf(r[H.price]), baseline = numOf(r[H.baseline]), pretax = H.pretax ? numOf(r[H.pretax]) : price; return { approved: r[H.approved] || null, proposal_id: H.proposal ? String(r[H.proposal] || '').trim() : '', price, pretax, baseline, markup: pretax != null && baseline != null ? Math.round((pretax - baseline) * 100) / 100 : null, commission: numOf(r[H.commission]) } }
  const count = k => { out.issue_counts[k] = (out.issue_counts[k] || 0) + 1 }
  // An EMPTY destination field is a different finding from a WRONG one —
  // "never stamped" versus "stamped with the wrong revision". Both reported,
  // never blurred (the first run printed empties as "$0.00 ≠ …").
  const cmp = (label, cur, want) => { if (want == null) return null; if (cur == null) return `${label} EMPTY (sheet ${arcUsd(want)})`; if (!arcSame(cur, want)) return `${label} ${arcUsd(cur)} ≠ sheet ${arcUsd(want)}`; return null }

  for (const o of ghl.opportunities) {
    if (!o.project_id) continue
    const rows = (sheetByPid[o.project_id] || []).map(rowVals)
    const cal = calByOpp[o.id] || null
    const contact = ghl.contacts[o.contact_id] || null
    const issues = [], amb = []
    let basis = null, basisRow = null
    if (!rows.length) { amb.push('no AI-sheet row for this Project ID') }
    const value = numOf(o.value), price = numOf(ghlFld(o.fields, 'Price')), base = numOf(ghlFld(o.fields, 'Baseline Price')), markup = numOf(ghlFld(o.fields, 'Mark Up')), comm = numOf(ghlFld(o.fields, 'Commission'))
    const newPrice = contact ? numOf(ghlFld(contact.fields, 'New Price')) : null, jobPrice = contact ? numOf(ghlFld(contact.fields, 'Job Price')) : null
    const quickMismatch = rows.length && (!arcSame(value, rows[0].price) || (base != null && rows[0].baseline != null && !arcSame(base, rows[0].baseline)) || (comm != null && rows[0].commission != null && !arcSame(comm, rows[0].commission)))
    // The sheet's intake is APPROVED-only (verified by Jarvis), so its newest
    // row is the routine mapping signal. ArcSite/PDF resolution is reserved for
    // an actual CONFLICT — a field disagreeing with that newest row — where it
    // decides which revision is operative and excludes void/unsigned ones.
    if (rows.length && quickMismatch && out.arcsite_lookups < maxArc) {
      out.arcsite_lookups++
      try {
        const signed = await arcSignedContracts(o.project_id)   // oldest → newest, void/unsigned excluded
        const newest = signed[signed.length - 1] || null
        if (!newest) amb.push('ArcSite shows no valid signed revision (void/unsigned only)')
        else {
          // Match the sheet row by Proposal ID first (exact), then by signed total.
          const byId = rows.filter(r => r.proposal_id && String(r.proposal_id) === String(newest.proposal_id))
          const matches = byId.length ? byId : rows.filter(r => arcSame(r.price, newest.total))
          if (!matches.length) amb.push(`sheet has no row at the newest signed total ${arcUsd(newest.total)} (proposal ${newest.proposal_id}) — sheet lag or mismatch`)
          else { basisRow = matches[0]; basis = `arcsite-verified: proposal ${newest.proposal_id} ${arcUsd(newest.total)} ↔ sheet row ${basisRow.approved}` }
          if (rows.length > 1 && rows[0].approved && rows[1] && rows[1].approved === rows[0].approved && !arcSame(rows[0].price, rows[1].price)) amb.push(`two sheet rows on ${rows[0].approved} with different totals (${arcUsd(rows[0].price)} / ${arcUsd(rows[1].price)}) — resolved by proposal id where the signed total matched`)
        }
      } catch (e) { amb.push('ArcSite lookup failed: ' + (e.message || 'error')) }
    } else if (rows.length) { basisRow = rows[0]; basis = rows.length > 1 ? `sheet-newest-approved-row (${rows.length} revisions, fields agree with the newest)` : 'single-sheet-row (the only approved revision on the sheet)' }
    if ((oppsByPid[o.project_id] || []).length > 1) amb.push(`${oppsByPid[o.project_id].length} non-lost opportunities share this Project ID`)
    if (value == null || value === 0) amb.push('opportunity value empty or $0')
    if (basisRow && !amb.length) {
      const R = basisRow
      for (const m of [cmp('value', value, R.price), cmp('Price field', price, R.price), cmp('Baseline Price field', base, R.baseline), cmp('Mark Up field', markup, R.markup), /outside|knock/i.test(o.pipeline) ? cmp('Commission field', comm, R.commission) : null]) if (m) issues.push(m)
      if (contact) {
        if (newPrice != null && !arcSame(newPrice, R.price)) issues.push(`contact New Price ${arcUsd(newPrice)} ≠ sheet ${arcUsd(R.price)}`)
        if (newPrice == null && jobPrice != null && !arcSame(jobPrice, R.price)) issues.push(`contact Job Price ${arcUsd(jobPrice)} ≠ sheet ${arcUsd(R.price)} (no New Price)`)
      }
      if (cal && cal.value != null && !arcSame(cal.value, R.price)) issues.push(`PM calendar ${cal.jobNumber} ${arcUsd(cal.value)} ≠ sheet ${arcUsd(R.price)}`)
    }
    out.checked++
    // Unique jobs vs flags — a job can carry several flags (Jarvis: 86 flags
    // across 81 jobs in run 1), so both are reported and never conflated.
    out.jobs_wrong = (out.jobs_wrong || 0) + (issues.some(i => / ≠ /.test(i)) ? 1 : 0)
    out.jobs_empty = (out.jobs_empty || 0) + (issues.some(i => / EMPTY /.test(i)) ? 1 : 0)
    out.flags_wrong = (out.flags_wrong || 0) + issues.filter(i => / ≠ /.test(i)).length
    out.flags_empty = (out.flags_empty || 0) + issues.filter(i => / EMPTY /.test(i)).length
    out.flags_ambiguous = (out.flags_ambiguous || 0) + amb.length
    if (basis) out.basis_counts[basis.split(':')[0].split(' (')[0]] = (out.basis_counts[basis.split(':')[0].split(' (')[0]] || 0) + 1
    for (const i of issues) count(i.replace(/\$[\d.,-]+/g, '$').replace(/J-\d+/g, 'J-n'))
    for (const a of amb) count('AMBIGUOUS: ' + a.replace(/\$[\d.,-]+/g, '$').replace(/\d{4}-\d{2}-\d{2}/g, 'date').replace(/proposal \d+/g, 'proposal n').replace(/^\d+ non-lost/, 'N non-lost'))
    if (amb.length) out.ambiguous++
    if (issues.length || amb.length) { out.with_issues += issues.length ? 1 : 0; out.jobs.push({ customer: o.name, opportunity_id: o.id, contact_id: o.contact_id, project_id: o.project_id, pipeline: o.pipeline, stage: o.stage, status: o.status, install_date: o.install_date, calendar_job: cal ? cal.jobNumber : null, basis, current: { value, price_field: price, baseline_field: base, markup_field: markup, commission_field: comm, contact_new_price: newPrice, contact_job_price: jobPrice, calendar_value: cal ? cal.value : null }, sheet_row: basisRow, sheet_revisions: rows.length, issues, ambiguous: amb }) }
    else out.ok++
  }
  // Calendar jobs linked to an opportunity the GHL snapshot doesn't carry.
  const oppIds = new Set(ghl.opportunities.map(o => o.id))
  for (const j of listOf(calJobs)) if (j.ghlOpportunityId && !String(j.ghlOpportunityId).startsWith('sheet:') && !oppIds.has(j.ghlOpportunityId)) { out.ambiguous++; count('AMBIGUOUS: calendar job linked to an opportunity not found in GHL'); out.jobs.push({ customer: j.customer && j.customer.name || j.customer, calendar_job: j.jobNumber, opportunity_id: j.ghlOpportunityId, issues: [], ambiguous: ['calendar job linked to an opportunity not found in GHL'] }) }
  // Stored list is capped at 600, so order by what needs a human: ambiguous
  // first, then wrong values, then EMPTY-only. Sorting by raw flag count let
  // four-EMPTY jobs push every ambiguous job past the cap (run 2 stored none).
  const rank = j => (j.ambiguous.length ? 2e6 : 0) + j.issues.filter(i => / ≠ /.test(i)).length * 1e3 + j.issues.length + j.ambiguous.length
  out.jobs.sort((a, b) => rank(b) - rank(a))
  out.ms = Date.now() - started
  if (SUPABASE_URL && SERVICE_KEY) await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: ARC_FIELD_AUDIT_KEY, value: { ...out, jobs: out.jobs.slice(0, 600) } }, 'resolution=merge-duplicates').catch(() => {})
  return out
}
async function arcFieldAuditLast() {
  if (!SUPABASE_URL || !SERVICE_KEY) return null
  const rows = await restGet(`/rest/v1/app_settings?key=eq.${ARC_FIELD_AUDIT_KEY}&select=value`).catch(() => [])
  return (Array.isArray(rows) && rows[0] && rows[0].value) || null
}
let _fieldAuditRunning = false
async function arcFieldAuditTick() {
  if (_fieldAuditRunning || _arcAuditRunning) return
  const { day, hour } = phoenixNow()
  if (hour !== ARC_AUDIT_HOUR) return
  const last = await arcFieldAuditLast()
  if (last && last.day === day) return
  _fieldAuditRunning = true
  try { await arcFieldAudit() } finally { _fieldAuditRunning = false }
}
analystRoute('/api/analyst/ghl/field-audit', null, async (d, req) => {
  const last = await arcFieldAuditLast()
  if (!last) return { error: 'no field audit has run yet' }
  const q = String(req.query.q || '').toLowerCase(), type = String(req.query.type || '').toLowerCase(), limit = clampInt(req.query.limit, 300, 2000)
  const rows = (last.jobs || []).filter(j => matchesQ(j, q) && (!type || [...j.issues, ...j.ambiguous].some(i => i.toLowerCase().includes(type))))
  return { read_only: true, day: last.day, at: last.at, checked: last.checked, ok: last.ok, with_issues: last.with_issues, ambiguous: last.ambiguous, arcsite_lookups: last.arcsite_lookups, basis_counts: last.basis_counts, issue_counts: last.issue_counts, errors: last.errors, matched: rows.length, returned: Math.min(rows.length, limit), rows: rows.slice(0, limit) }
}, J)

// ── The fuller calendar feeds (all read from calendar_full) ──────────────────
const fullOf = d => d.calendar_full || {}
const calErr = d => (d.sources.calendar_full || {}).status === 'ok' ? undefined : (d.sources.calendar_full || {}).status
analystRoute('/api/analyst/calendar/appointments', 'calendar_full', (d, req) => {
  const all = fullOf(d).appointments || []
  const limit = clampInt(req.query.limit, 300, 2000), q = String(req.query.q || '').toLowerCase()
  const status = String(req.query.status || '').toUpperCase(), rep = String(req.query.rep || '').toLowerCase()
  const upcoming = String(req.query.upcoming || '') === '1', past = String(req.query.past || '') === '1'
  const days = clampInt(req.query.days, 0, 400), floor = days ? dayFloor(days) : ''
  const rows = all.filter(a => matchesQ(a, q)
    && (!status || String(a.status || '').toUpperCase() === status)
    && (!rep || [a.rep, a.setter, a.closer].some(p => p && String(p.name).toLowerCase().includes(rep)))
    && (!upcoming || a.isUpcoming) && (!past || !a.isUpcoming)
    && (!floor || String(a.startAt || '').slice(0, 10) >= floor))
  return { window: fullOf(d).window, total: all.length, upcoming_total: all.filter(a => a.isUpcoming).length, matched: rows.length, returned: Math.min(rows.length, limit), error: calErr(d), rows: rows.slice(0, limit) }
})
analystRoute('/api/analyst/calendar/tasks', 'calendar_full', (d, req) => {
  const jobs = fullOf(d).jobs || []
  const limit = clampInt(req.query.limit, 400, 3000), q = String(req.query.q || '').toLowerCase(), pm = String(req.query.pm || '').toLowerCase()
  const overdue = String(req.query.overdue || '') === '1', open = String(req.query.open || '') === '1'
  const kind = String(req.query.kind || '').toLowerCase()   // '' = both, 'task' = checklist steps, 'todo' = custom to-dos
  const days = clampInt(req.query.days, 0, 400), floor = days ? dayFloor(days) : ''
  const rows = []
  let todos = 0
  for (const j of jobs) {
    if (pm && !(j.pm && String(j.pm.name).toLowerCase().includes(pm))) continue
    if (floor && String(j.installDate || '') < floor) continue
    const base = { jobNumber: j.jobNumber, customer: j.customer && j.customer.name, pm: j.pm && j.pm.name, installDate: j.installDate, value: j.value }
    // Checklist steps AND the job's custom to-dos — one list, told apart by kind.
    const items = [
      ...(kind === 'todo' ? [] : (j.tasks || []).map(t => ({ kind: 'task', ...base, ...t }))),
      ...(kind === 'task' ? [] : (j.todos || []).map(t => ({ kind: 'todo', ...base, key: null, label: t.title, dueAt: t.dueAt, optional: false, requiresFile: false, decision: null, completedAt: t.completedAt, completedBy: null, overdue: !!t.overdue, createdAt: t.createdAt }))),
    ]
    todos += (j.todos || []).length
    for (const t of items) {
      if (overdue && !t.overdue) continue
      if (open && t.completedAt) continue
      if (matchesQ(t, q)) rows.push(t)
    }
  }
  return { jobs: jobs.length, jobs_with_overdue: jobs.filter(j => j.checklist && j.checklist.overdue > 0).length, todos_total: todos, matched: rows.length, returned: Math.min(rows.length, limit), error: calErr(d), rows: rows.slice(0, limit) }
})
analystRoute('/api/analyst/calendar/change-orders', 'calendar_full', (d, req) => {
  const all = fullOf(d).change_orders || []
  const limit = clampInt(req.query.limit, 300, 2000), q = String(req.query.q || '').toLowerCase()
  const days = clampInt(req.query.days, 0, 400), floor = days ? dayFloor(days) : ''
  const rows = all.filter(c => matchesQ(c, q) && (!floor || String(c.signedDate || '') >= floor))
  return { total: all.length, matched: rows.length, returned: Math.min(rows.length, limit), error: calErr(d), rows: rows.slice(0, limit) }
})
analystRoute('/api/analyst/calendar/bonuses', 'calendar_full', (d, req) => {
  const f = fullOf(d), q = String(req.query.q || '').toLowerCase()
  return { error: calErr(d), reps: f.reps || [], rep_bonuses: (f.rep_bonuses || []).filter(b => matchesQ(b, q)), weekly_bonuses: f.weekly_bonuses || [] }
})

analystRoute('/api/analyst/pipeline', 'pipeline', (d, req) => {
  if (!d.pipeline) return { stages: [], opportunities: [], error: (d.sources.pipeline || {}).status }
  const days = clampInt(req.query.days, 90, 400), limit = clampInt(req.query.limit, 400, 2000), floor = dayFloor(days)
  const q = String(req.query.q || '').toLowerCase(), stage = String(req.query.stage || '').toLowerCase()
  const rows = d.pipeline.opportunities.filter(o => String(o.updated || '').slice(0, 10) >= floor && matchesQ(o, q) && (!stage || String(o.stage).toLowerCase().includes(stage)))
  return { days, stages: d.pipeline.stages, matched: rows.length, returned: Math.min(rows.length, limit), opportunities: rows.slice(0, limit) }
})
analystRoute('/api/analyst/audit', 'change_order_audit', d => d.change_order_audit || { daily_audit: null, last_event: null })

// The schema a Custom GPT "Action" imports (no secret inside — the key is
// configured in the GPT as an API-key header named x-api-key).
// ── Read-only operational views for Jarvis (access review, Nov 12 2026). Each
// reads owner-private app_settings rows and returns a minimized, redacted copy:
// no tokens, no PDF links, no secrets, bounded page sizes. GET only.
// Reads return { ok, value, error } so a FAILED read is never mistaken for an empty row.
const arcSetting = async key => { try { const rows = await restGet(`/rest/v1/app_settings?key=eq.${encodeURIComponent(key)}&select=value`); return arcViews.read(((rows || [])[0] || {}).value ?? null) } catch (e) { return arcViews.read(null, e) } }
// Prefix reads PAGE through PostgREST (its max-rows cap would otherwise silently truncate the list).
const ARC_SETTINGS_PAGE = 500, ARC_SETTINGS_MAX_PAGES = 40
const arcSettingsLike = async prefix => {
  try {
    const all = []
    for (let page = 0; page < ARC_SETTINGS_MAX_PAGES; page++) {
      const rows = (await restGet(`/rest/v1/app_settings?key=like.${encodeURIComponent(prefix)}*&select=key,value&order=key.asc&limit=${ARC_SETTINGS_PAGE}&offset=${page * ARC_SETTINGS_PAGE}`)) || []
      all.push(...rows)
      if (rows.length < ARC_SETTINGS_PAGE) return arcViews.read(all)
    }
    return arcViews.read(null, new Error(`more than ${ARC_SETTINGS_PAGE * ARC_SETTINGS_MAX_PAGES} rows under prefix ${prefix}; refusing a partial list`))
  } catch (e) { return arcViews.read(null, e) }
}
analystRoute('/api/analyst/arcsite/sweep-seen', null, async (d, req) => arcViews.sweepSeenView(await arcSetting(ARC_VALUE_SEEN_KEY), { q: req.query.q, offset: req.query.offset, limit: req.query.limit }), { jarvisOnly: true })
analystRoute('/api/analyst/arcsite/verified/daily', null, async (d, req) => {
  const dayRows = await arcSettingsLike('verified_sheet_daily_day_')
  if (!dayRows.ok) return arcViews.dailyView({ daysError: dayRows.error })
  const days = dayRows.value.map(r => r.key.replace('verified_sheet_daily_day_', '')).sort()
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || '')) ? String(req.query.day) : days[days.length - 1] || null
  // jobs are paged: ?offset=&limit= (≤200) with next_offset in the response
  return arcViews.dailyView({ days, day, worker: await arcSetting(DAILY_WORKER_KEY), sweep: day ? await arcSetting(dailyDayKey(day)) : arcViews.read(null) }, { offset: req.query.offset, limit: req.query.limit, days_offset: req.query.days_offset, days_limit: req.query.days_limit })
}, { jarvisOnly: true })
analystRoute('/api/analyst/arcsite/verified/batches', null, async (d, req) => arcViews.receiptsView(await arcSettingsLike(VERIFIED_BATCH_PREFIX), VERIFIED_BATCH_PREFIX, { id: req.query.id, offset: req.query.offset, limit: req.query.limit }), { jarvisOnly: true })
analystRoute('/api/analyst/arcsite/verified/retries', null, async (d, req) => arcViews.receiptsView(await arcSettingsLike(VERIFIED_RETRY_PREFIX), VERIFIED_RETRY_PREFIX, { id: req.query.id, offset: req.query.offset, limit: req.query.limit }), { jarvisOnly: true })
analystRoute('/api/analyst/arcsite/install-date-sync', null, async (d, req) => String(req.query.log) === '1'
  ? arcViews.logView(await arcSetting(ARC_IDS_LOG_KEY), { offset: req.query.offset, limit: req.query.limit, q: req.query.q })
  : arcViews.runView(await arcSetting(ARC_IDS_KEY), 'install-date', { offset: req.query.offset, limit: req.query.limit }), { jarvisOnly: true })
analystRoute('/api/analyst/arcsite/pdf-pending', null, async (d, req) => arcViews.pdfQueueView(await arcSetting(ARC_PDF_PENDING_KEY), await arcSetting(ARC_PDF_FAIL_KEY), { offset: req.query.offset, limit: req.query.limit }), { jarvisOnly: true })
analystRoute('/api/analyst/arcsite/contract-audit', null, async (d, req) => arcViews.runView(await arcSetting(ARC_AUDIT_KEY), 'contract-audit', { offset: req.query.offset, limit: req.query.limit }), { jarvisOnly: true })

// The spec is BUILT BY A FUNCTION, not inline in the route, because the MCP
// server (Grok's connector, below) generates its tool list from this same
// object. One source of truth: a feed added here shows up in both, and the
// REST description an analyst reads can never drift from the tool description
// Grok reads.
function analystSpec(base) {
  const qp = (name, description, schema = { type: 'integer' }) => ({ name, in: 'query', required: false, description, schema })
  const op = (operationId, summary, description, params = []) => ({ get: { operationId, summary, description, parameters: params, responses: { 200: { description: 'OK' }, 401: { description: 'Bad or missing key' }, 503: { description: 'Feed still building — retry in a minute' } } } })
  const days = (d, m) => qp('days', `Only rows dated in the last N days (default ${d}, max ${m}).`)
  const limit = d => qp('limit', `Max rows to return (default ${d}).`)
  const q = qp('q', 'Case-insensitive text filter across every field (customer, rep, PM, city…).', { type: 'string' })
  const refresh = qp('refresh', 'Set to 1 to rebuild the bundle from live sources in the background (the current one is returned now).')
  const live = qp('live', 'Set to 1 to read this source fresh from its system of record instead of the hourly copy (30 s budget; the response says which you got).')
  // since / until / offset were added so a caller is not stuck inside the
  // bundle's caps. On a feed whose snapshot is capped, `since` switches to a
  // DIRECT read of the table within the given bounds (response says
  // served_from: direct); on an uncapped one it just filters.
  const since = qp('since', 'Only rows on/after this day, YYYY-MM-DD. On a capped feed this reads the table DIRECTLY within these bounds instead of the hourly snapshot, so you can page past the cap — the response says served_from: bundle | direct. It REPLACES `days` rather than stacking with it.', { type: 'string' })
  const until = qp('until', 'Only rows on/before this day, YYYY-MM-DD.', { type: 'string' })
  const offset = qp('offset', 'Skip this many matching rows. Page by passing back the `next_offset` the response gives; `more` says whether another page exists.')
  const office = qp('office', 'Office name contains (e.g. tucson).', { type: 'string' })
  const repQ = qp('rep', 'Rep name contains.', { type: 'string' })
  const dealId = qp('deal_id', 'Exact deal id (uuid).', { type: 'string' })
  const page = [since, until, offset]
  return {
    openapi: '3.1.0',
    info: { title: 'Turf Time analyst feed', version: '1.2.1', description: 'Read-only daily-analysis data: commission-site deals, the AI Commissions Sheet (Jobs + Schedule), the install / estimator / PM calendar, the GHL pipeline, and the ArcSite change-order audit. By default each feed serves an hourly COPY. Every response carries a `source` block with two kinds of fields. About THIS response: `served` (live | cached copy) and `served_at`. About the DATA: `fetched_at` (when we last read it) and `last_fetch_mode` (bundle | live), `data_as_of` (the OLDEST timestamp the upstream itself reports — e.g. the 6-hour GHL crawl behind calendar_sales, or the "won index" behind calendar_estimates — falling back to fetched_at), `age_seconds` (how old that is right now), `upstream_generated_at` / `upstream_cache_built_at` / `upstream_error` as reported by the upstream, and `status`: ok | degraded: <the upstream reported an error inside a successful call> | failed: <our call failed>. Treat degraded, failed, or a large age as incomplete data, never as current. Feeds whose source.live_supported is true accept live=1 for a fresh read.' },
    servers: [{ url: base }],
    components: { securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' } } },
    security: [{ apiKey: [] }],
    paths: {
      '/api/analyst/summary': op('getSummary', 'Counts and freshness for every source', 'Start here: which sources loaded, deal counts per month, sheet sizes and columns, calendar counts, pipeline stage totals, and the latest change-order audit summary.', [refresh]),
      '/api/analyst/deals': op('getDeals', 'Deals with commission math (commission site)', 'Rows computed by the commission engine, grouped by closing month: job price, baseline, markup, setter/closer, overrides, status, pay date, deductions. Canceled deals included and marked. Grouped BY MONTH, so there is no offset here — narrow with since / until, or use /api/analyst/site/deals for the flat, offset-paginated view. Supports live=1.', [days(30, 400), limit(300), q, since, until, live]),
      '/api/analyst/sheet': op('getSheet', 'AI Commissions Sheet rows', 'Raw rows from the Google Sheet — tab=jobs (every ArcSite signed proposal: approved date, project id, customer, rep, baseline, sale price, commission; ONE ROW PER SIGNED PROPOSAL, so a change order is a newer row under the same Project ID — the first row for a Project ID is the current contract) or tab=schedule (booked installs: date, customer, payment, BOOKED flag). Rows are newest first. Supports live=1.', [qp('tab', 'jobs (default) or schedule', { type: 'string', enum: ['jobs', 'schedule'] }), limit(300), q, live]),
      '/api/analyst/calendar/jobs': op('getCalendarJobs', 'Install calendar jobs (PM calendar)', 'Every active install job: customer, PM, install date, value, subcontractor, contract line items/sqft, setter/closer, GHL ids. Supports live=1.', [days(0, 400), limit(300), q, live]),
      '/api/analyst/calendar/estimates': op('getEstimates', 'Estimator appointments', 'Estimate appointments from the reps\' calendars for the last 6 months, each with whether it sold and why (soldBy signals). Hourly copy only — its export can take minutes.', [days(0, 400), limit(300), q]),
      '/api/analyst/calendar/appointments': op('getAppointments', 'Estimate appointments — past AND upcoming', 'Every estimate appointment from 6 months back to 120 days ahead (isUpcoming flags the future ones): rep/setter/closer, customer, status, notes, follow-up state, and for closed deals the money — dealValue (current total), baseValue, change-order deltas with signed dates, commission bonus, rate override, deduction. Supports live=1.', [qp('upcoming', '1 = only future appointments'), qp('past', '1 = only past appointments'), qp('status', 'Exact status, e.g. CLOSED, FOLLOW_UP, CANCELED', { type: 'string' }), qp('rep', 'Rep / setter / closer name contains', { type: 'string' }), days(0, 400), limit(300), q, live]),
      '/api/analyst/calendar/tasks': op('getPmTasks', 'PM checklist tasks and custom to-dos per install job', 'One row per checklist step AND per custom to-do (kind = task | todo) on every active install job — including older jobs whose checklist is still open: job, customer, PM, install date, label, due date, completed when/by, decision for yes/no steps, overdue flag. Use overdue=1, open=1 or kind to narrow. Supports live=1.', [qp('kind', 'task = checklist steps only, todo = custom to-dos only (default both)', { type: 'string', enum: ['task', 'todo'] }), qp('overdue', '1 = only overdue items'), qp('open', '1 = only incomplete items'), qp('pm', 'PM name contains', { type: 'string' }), days(0, 400), limit(400), q, live]),
      '/api/analyst/calendar/change-orders': op('getCalendarChangeOrders', 'Change orders logged on closed deals', 'Each change order with its dollar delta, the date it was signed (credited to that sales week), note, the deal it belongs to, rep and current deal value. Supports live=1.', [days(0, 400), limit(300), q, live]),
      '/api/analyst/calendar/bonuses': op('getBonuses', 'Rep bonuses and the weekly bonus', 'The sales-rep roster, per-rep weekly incentive bonuses (amount, week, note) and the admin-set weekly high-revenue bonus per sales week. Supports live=1.', [q, live]),
      '/api/analyst/calendar/sales': op('getSales', 'Sales as GHL sees them', 'Sales from the GHL crawl for the last 6 months, each with its pipeline and stage. Hourly copy of a 6-hour cache — the least fresh feed; prefer getPipeline for current GHL state.', [days(0, 400), limit(300), q]),
      '/api/analyst/pipeline': op('getPipeline', 'GHL pipeline snapshot', 'Per-stage counts and dollar totals for both pipelines, plus every opportunity (stage, value, price/baseline/commission, setter/closer, PM, install date, number of contracts attached), newest-updated first. Supports live=1.', [days(90, 400), limit(400), q, qp('stage', 'Only stages whose name contains this text', { type: 'string' }), live]),
      '/api/analyst/audit': op('getChangeOrderAudit', 'ArcSite change-order audit', 'The latest daily audit result (gaps found/fixed, sheet mismatches) and the last ArcSite event the server processed. Supports live=1.', [live]),
      // ── GHL in full, read-only, Jarvis key only ──
      '/api/analyst/ghl/opportunities': op('getGhlOpportunities', 'GHL opportunities with every custom field and contract file', 'JARVIS KEY ONLY. Every opportunity in both pipelines as GHL holds it: pipeline/stage names, status, value, assigned user, Project ID, install date, ALL custom fields by name (Price, Baseline, Markup, Commission, Setter, Closer, Project Manager, Payment Method …), the attached contract files (count + urls), created/updated. contact=1 embeds the contact. Hourly copy (a full GHL crawl).', [days(0, 2000), limit(200), q, qp('stage', 'Stage name contains', { type: 'string' }), qp('pipeline', 'Pipeline name contains', { type: 'string' }), qp('project_id', 'Exact ArcSite Project ID', { type: 'string' }), qp('contracts', '0 = none attached, N = at least N', { type: 'string' }), qp('contact', '1 = embed the contact record')]),
      '/api/analyst/ghl/contacts': op('getGhlContacts', 'GHL contacts behind the opportunities', 'JARVIS KEY ONLY. The contacts on those opportunities: name, phone, email, address, all contact custom fields by name (Job Price, New Price, Install Date, Project Manager, Sales Rep, Baseline Price …) and files in their file fields.', [qp('id', 'Exact contact id', { type: 'string' }), limit(200), q]),
      '/api/analyst/ghl/fields': op('getGhlFields', 'GHL pipelines, stages and field names', 'JARVIS KEY ONLY. Pipeline and stage names/ids and the opportunity + contact custom-field names, plus the crawl meta (pages, partial, errors).'),
      '/api/analyst/ghl/reconcile': op('getGhlReconcile', 'Double-check: GHL vs AI sheet vs contact vs calendar', 'JARVIS KEY ONLY. For every open opportunity with a Project ID installing on/after install_since (default 2026-10-13, the start of the sync/backfill work; set install_since=2020-01-01 for everything), the money and dates compared across GHL (value, Price / Baseline Price / Commission fields, contracts attached), the AI sheet (sale price, baseline, commission — the source of truth), the GHL contact (New Price / Job Price), the install calendar (job value, install date) and the commission site (job price). Each row lists its `issues` in plain words; `issue_counts` totals them; `skipped_historical` says how many older jobs were left out. issues_only=1 returns only rows with a problem. Sorted worst first.', [qp('install_since', 'Only installs on/after this date (YYYY-MM-DD); default 2026-10-13', { type: 'string' }), qp('issues_only', '1 = only opportunities with at least one issue'), days(0, 2000), limit(300), q]),
      // ── The commission site, read-only, Jarvis key only ──
      '/api/analyst/site/roster': op('getSiteRoster', 'Commission-site roster', 'Every profile on the commission site (JARVIS KEY ONLY): name, email, title/role, admin flag, active, who they report to, director, VP, team name, ghost flag. The login link is withheld. Supports live=1.', [qp('active', 'true or false', { type: 'string' }), q, live]),
      '/api/analyst/site/deals': op('getSiteDeals', 'Every deal with the engine\'s commission math', 'JARVIS KEY ONLY. Every deal row as stored (people, prices, overrides, deductions, financing, bonus fields, status, pay date, gold-check, change alert, hidden/canceled) PLUS `engine`: the commission engine\'s result for that deal — baseline, job price, setter/closer pay, rep commission + %, manager/director/VP overrides, deductions, bonuses, override exclusions. `counts_in_totals` is the site\'s one rule for aggregates. Supports live=1.', [days(120, 2000), limit(300), q, qp('status', 'Status contains', { type: 'string' }), qp('rep', 'Setter or closer name contains', { type: 'string' }), office, qp('date_field', 'Which deal date since / until / days filter on: sold (sale_date, the default), install, or pay.', { type: 'string', enum: ['sold', 'install', 'pay'] }), ...page, live]),
      '/api/analyst/site/payroll': op('getSitePayroll', 'Payroll runs with payee lines', 'JARVIS KEY ONLY. One run per pay date, computed the way the Payroll page does: finalized deals (Pay Finalized/Paid) make the payout, with every payee\'s deal pay, dated adjustments and net; not-yet-finalized deals listed separately; unassigned money; lock state. `summary` is the compact list; `runs` carries each deal\'s per-role lines. Supports live=1.', [qp('pay_date', 'One run, YYYY-MM-DD', { type: 'string' }), days(120, 2000), limit(12), qp('detail', '0 = summary only'), ...page, live]),
      '/api/analyst/site/ledger': op('getSiteLedger', 'Deductions owed (ledger)', 'JARVIS KEY ONLY. Debts logged after payout (adjustments with no pay date), each with owed / recovered / remaining, status open | partial | settled | written_off, and its recoveries. Supports live=1.', [qp('status', 'open | partial | settled | written_off', { type: 'string' }), q, live]),
      '/api/analyst/site/adjustments': op('getSiteAdjustments', 'Payroll adjustments (raw)', 'JARVIS KEY ONLY. Every payroll_adjustments row. Supports live=1.', [days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/locks': op('getSiteLocks', 'Payroll locks', 'JARVIS KEY ONLY. Locked pay runs with their payee snapshots.', [days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/lock-overrides': op('getSiteLockOverrides', 'Locked-run overrides', 'JARVIS KEY ONLY. Every admin edit that was pushed through a locked pay run (who, deal, reason, patch).', [limit(300), q, offset, live]),
      '/api/analyst/site/payments': op('getSitePayments', 'Payments recorded', 'JARVIS KEY ONLY. The payments table.', [limit(300), q, offset, live]),
      '/api/analyst/site/notes': op('getSiteNotes', 'Deal note threads', 'JARVIS KEY ONLY. Per-deal comment threads. The hourly snapshot holds the last 180 days; pass `since` to read the table directly and go further back.', [days(0, 2000), limit(300), q, dealId, ...page, live]),
      '/api/analyst/site/history': op('getSiteHistory', 'Deal edit history', 'JARVIS KEY ONLY. The deal_history audit log (every insert/update diff, any path; editor null = the sync). The hourly snapshot holds only the NEWEST 3,000 rows of 276k+, so pass `since` (and page with offset) to read the table directly within a date range — that is the only way to see older edits. For one deal, /api/analyst/site/deals/{id} returns its complete history.', [limit(300), q, dealId, ...page, live]),
      '/api/analyst/site/leads': op('getSiteLeads', 'Appointments fed from RepCard', 'JARVIS KEY ONLY. The leads table (one row per appointment): setter, closer, status, disposition, times, pinned/ignored flags. The hourly snapshot holds the last 180 days; pass `since` to read the table directly and go further back.', [days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/competitions': op('getSiteCompetitions', 'Sales competitions', 'JARVIS KEY ONLY. Competition definitions (type, dates, goal, credit mode, rounds, sides, exclusions).', [limit(300), q, offset, live]),
      '/api/analyst/site/goals': op('getSiteGoals', 'Goals', 'JARVIS KEY ONLY. Company/office monthly revenue goals, team/rep goals and personal weekly/monthly goals.', [live]),
      // These two had working ROUTES and no spec entry, so they existed over
      // REST and were invisible as MCP tools — found by the wiring test.
      '/api/analyst/site/team-changes': op('getSiteTeamChanges', 'Reports-to change log', 'JARVIS KEY ONLY. team_changes — every reports-to move with its effective_date (the day it COUNTS FROM for attribution) alongside changed_at (the day it was recorded). Team attribution replays this log, so a sale belongs to the team its owner was on as of the sale date.', [limit(300), q, offset, live]),
      '/api/analyst/site/pending-team-moves': op('getSitePendingTeamMoves', 'Scheduled team moves', 'JARVIS KEY ONLY. pending_team_moves — moves dated in the future that have not been applied yet. Until applied they change nothing: not the roster, not attribution.', [limit(300), q, offset, live]),
      '/api/analyst/site/teams': op('getSiteTeams', 'Teams and bonus pods', 'JARVIS KEY ONLY. Bonus pods (sales_teams, members, tiers) and the reports-to change log + scheduled moves.', [live]),
      '/api/analyst/site/field-activity': op('getSiteFieldActivity', 'Door-knock activity', 'JARVIS KEY ONLY. field_activity rows (doors per rep per Arizona day). The hourly snapshot holds the last 90 days; pass `since` to read the table directly and go further back.', [days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/weekly-stats': op('getSiteWeeklyStats', 'Legacy weekly stats', 'JARVIS KEY ONLY. Hand-entered weekly estimate stats kept for pre-cutover history.', [limit(300), q, offset, live]),
      // ── Added so the assistant can see everything the site stores ──
      '/api/analyst/site/deals/{id}': { get: { operationId: 'getSiteDeal', summary: 'One deal, with its commission math, checklist, notes and history', description: 'JARVIS KEY ONLY. Takes EITHER a deal id (uuid) OR an ArcSite project_id — the two handles anyone actually has. Returns the deal exactly as /site/deals renders it (including `engine`, the commission breakdown) plus its checklist, note thread, full edit history and any audit overrides. Those four are read STRAIGHT FROM THEIR TABLES for this deal, so they are complete rather than cut off by the hourly snapshot: /site/history alone holds only the newest 3,000 rows site-wide, so an older deal looks unedited there. 404 if no deal matches (deals with no sale_date are not in the snapshot).', parameters: [{ name: 'id', in: 'path', required: true, description: 'Deal id (uuid) or ArcSite project_id.', schema: { type: 'string' } }, live], responses: { 200: { description: 'OK' }, 401: { description: 'Bad or missing key' }, 404: { description: 'No deal with that id or project_id' }, 503: { description: 'Feed still building — retry in a minute' } } } },
      '/api/analyst/site/data-issues': op('getSiteDataIssues', 'Deals with missing office, rep or project id', 'JARVIS KEY ONLY. REPORT ONLY — nothing is changed or back-filled. Lists every deal missing an office, a setter, both people, or a project_id, with `counts` per issue given two ways: `all` (every row) and `counting` (excluding canceled and hidden deals — the number worth acting on, since the rest reach no total). `why_it_matters` says what each gap actually costs: a blank office is the expensive one, because the director/VP override falls back to the DEFAULT rate (5%) where Tucson should be 3.75%.', [qp('issue', 'Only one kind: no_office | no_setter | no_rep_at_all | no_project_id', { type: 'string', enum: ['no_office', 'no_setter', 'no_rep_at_all', 'no_project_id'] }), limit(300), offset, live]),
      '/api/analyst/site/checklists': op('getSiteChecklists', 'Needs-review checklist state per deal', 'JARVIS KEY ONLY. deal_checklist rows: item_key, checked true/false, source (audit | manual), checked_by, checked_at, note. NOTE there is no separate payroll checklist table — `pay_date` here means "the checklists of the deals on that pay run", resolved through the deals table.', [dealId, qp('project_id', 'ArcSite project_id of the deal.', { type: 'string' }), qp('pay_date', 'Deals on this pay run, YYYY-MM-DD.', { type: 'string' }), qp('open_only', '1 = only unchecked items'), days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/checklist-history': op('getSiteChecklistHistory', 'Checklist changes over time', 'JARVIS KEY ONLY. deal_checklist_history — who ticked or un-ticked which item, when, and from which source. The snapshot holds the newest 3,000; pass `since` to read further back.', [dealId, days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/targets': op('getSiteTargets', 'Activity targets', 'JARVIS KEY ONLY. The `targets` table behind Goals / My Card: scope (org | team | office | rep), subject, metric (revenue | deals | estimates | close_rate | cancel_rate | markup_pct), period, value, effective date.', [days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/audit-overrides': op('getSiteAuditOverrides', 'Hand-corrected commission fields', 'JARVIS KEY ONLY. audit_overrides — each time a stored commission field was corrected by hand: the field, the original (sheet) value, the corrected value, the note, who and when.', [dealId, days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/lead-history': op('getSiteLeadHistory', 'Appointment edit history', 'JARVIS KEY ONLY. lead_history — every change to an appointment as a { field: { from, to } } diff, with who made it (null = the CRM feed). The snapshot holds the newest 3,000; pass `since` to read further back.', [qp('lead_id', 'Exact appointment id (uuid).', { type: 'string' }), repQ, days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/notifications': op('getSiteNotifications', 'Bell notifications', 'JARVIS KEY ONLY. The notifications table: user_id, deal_id, body, read, created_at. (The columns are `body` and `read` — there is no separate type or message column.) The snapshot holds the newest 3,000.', [dealId, days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/field-knocks': op('getSiteFieldKnocks', 'Per-door knock log', 'JARVIS KEY ONLY. field_knocks — the raw per-door events behind the daily field_activity rollup: rep (profile, name, email), knock_at, office, source and the raw payload. The snapshot holds the last 90 days; pass `since` to read further back. Note the Dashboard deliberately shows no door counts — the feed records them, nothing displays them.', [repQ, days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/client-errors': op('getSiteClientErrors', 'Frontend crash reports', 'JARVIS KEY ONLY. client_errors — browser crashes and unhandled rejections reported by the app: path, message, stack, user agent, who hit it, when. The snapshot holds the last 30 days; pass `since` to read further back.', [days(0, 2000), limit(300), q, ...page, live]),
      '/api/analyst/site/settings': op('getSiteSettings', 'Site settings + snapshot summary', 'JARVIS KEY ONLY. Admin-configured settings (statuses, payment methods, offices, override rate eras, pay-date rule, data start date, weekly goal, exclusion items, feed lists) and the snapshot\'s row counts and any table that failed to read.', [live]),
    },
  }
}
const specBase = req => (process.env.PUBLIC_SITE_URL || `https://${req.get('host')}`).replace(/\/+$/, '')
app.get('/api/analyst/openapi.json', (req, res) => res.json(analystSpec(specBase(req))))

// ── MCP server — how Grok pairs with this site ───────────────────────────
// Per Keaton (Dec 2026): "I need to create an api in this site so i can let
// outside sources pair with this site, specifically at the moment is i want
// grok to pair on with the api."
//
// THE DATA API ALREADY EXISTED (/api/analyst/*, 30 read-only feeds with an
// OpenAPI spec). What was missing is the PROTOCOL: Grok's custom connectors
// speak MCP (JSON-RPC 2.0 over HTTP), not REST + OpenAPI, so a spec URL alone
// cannot be pasted into Grok. This is the adapter, and it adds no new data,
// no new permission and no write path — every tool call is dispatched through
// the SAME analyst route a browser or curl would hit.
//
// THE TOOL LIST IS GENERATED FROM `analystSpec`, never hand-written. A feed
// added to the spec becomes a Grok tool automatically, and the description an
// analyst reads in the OpenAPI spec is the description the model reads — the
// two physically cannot drift. Hand-listing them is how a tool ends up
// pointing at a route that was renamed a year ago.
const MCP_SERVER_NAME = 'turf-time'
// Fallback only: `initialize` ECHOES whatever protocolVersion the client asks
// for. MCP revises its version string on a date cadence and a server that
// hard-answers one version refuses clients newer than the day it shipped —
// which looks to the user like "the connector is broken", not "a date moved".
const MCP_PROTOCOL_FALLBACK = '2025-06-18'
// Grok's side has its own response ceiling and a tool result it cannot ingest
// is a dead end for the whole question. Cap here and SAY SO in words the model
// can act on, rather than letting the connector fail opaquely.
const MCP_MAX_CHARS = Number(process.env.MCP_MAX_CHARS || 380_000)
// Self-dispatch target. `app.listen` binds every interface, so loopback
// reaches us. Same expression as the listen block at the bottom of this file.
const mcpSelfBase = () => `http://127.0.0.1:${process.env.PORT || 3000}`

// One MCP tool per GET operation in the OpenAPI spec.
function mcpTools(base) {
  const spec = analystSpec(base)
  return Object.entries(spec.paths).map(([path, item]) => {
    const g = item.get
    const properties = {}
    for (const p of g.parameters || []) properties[p.name] = { ...(p.schema || { type: 'string' }), description: p.description }
    return {
      name: g.operationId,
      // The model picks a tool from this text alone, so it carries the route
      // AND the summary AND the long description — not just a label.
      description: `${g.summary}. ${g.description} (GET ${path})`,
      // A PATH parameter is required — the route does not exist without it,
      // and a model that omits it would otherwise send the literal "{id}".
      inputSchema: { type: 'object', properties, required: (g.parameters || []).filter(p => p.in === 'path').map(p => p.name) },
      _path: path,
    }
  })
}

// Run a tool by calling our own analyst route with the caller's own key, so
// MCP can never see more than that key's REST access: the jarvisOnly gate,
// the per-source freshness block and the 401/403 all apply unchanged.
async function mcpRunTool(tool, args, key) {
  // A PATH PARAMETER IS SUBSTITUTED INTO THE PATH, never appended as a query
  // string: a spec path like /site/deals/{id} would otherwise be requested
  // with the braces intact and the id hung on the end, which 404s.
  let path = tool._path
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(args || {})) {
    if (v === undefined || v === null || v === '') continue
    if (path.includes(`{${k}}`)) { path = path.replace(`{${k}}`, encodeURIComponent(String(v))); continue }
    qs.set(k, String(v))
  }
  const missing = path.match(/\{([^}]+)\}/)
  if (missing) return { isError: true, text: `This tool needs ${missing[1]} — call it again with that argument. (GET ${tool._path})` }
  const url = `${mcpSelfBase()}${path}${qs.toString() ? `?${qs}` : ''}`
  const r = await fetch(url, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(60_000) })
  const body = await r.text()
  if (body.length <= MCP_MAX_CHARS) return { text: body, isError: !r.ok }
  // Truncated output is NOT valid JSON, so it must announce itself — a model
  // handed a silently clipped object will read the missing rows as absence.
  return {
    isError: false,
    text: `[TRUNCATED] This response was ${body.length.toLocaleString()} characters, over the ${MCP_MAX_CHARS.toLocaleString()} limit, so it is CUT OFF below and is NOT valid JSON. Re-run with a smaller limit=, a shorter days=, or a q= filter to get a complete answer.\n\n${body.slice(0, MCP_MAX_CHARS)}`,
  }
}

const mcpErr = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
const mcpOk = (id, result) => ({ jsonrpc: '2.0', id, result })

async function mcpHandle(req, res, keyFromPath) {
  const caller = analystAuthorized(req, keyFromPath)
  let msg
  try { msg = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}) } catch { return res.status(400).json(mcpErr(null, -32700, 'Parse error')) }
  const { id, method, params } = msg || {}
  // A NOTIFICATION HAS NO id AND TAKES NO REPLY (JSON-RPC 2.0). Answering one
  // with a result body makes strict clients drop the connection mid-handshake,
  // which presents as a connector that pairs and then goes silent.
  const isNotification = id === undefined || id === null

  // `initialize` is answered BEFORE the key is checked, deliberately: a client
  // that cannot complete the handshake reports "server unreachable" rather
  // than "unauthorized", and the operator then goes looking for the wrong
  // fault. Nothing is disclosed — no tool list, no data. Every other method
  // requires a key.
  if (method === 'initialize') {
    const asked = String(params?.protocolVersion || '')
    return res.json(mcpOk(id, {
      protocolVersion: /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : MCP_PROTOCOL_FALLBACK,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: MCP_SERVER_NAME, version: analystSpec('').info.version },
      instructions: 'Read-only Turf Time business data: deals with commission math, payroll, the roster, the GHL pipeline, the install calendar and appointments. Start with getSummary to see which feeds loaded and how fresh each is. Every response carries a `source` block saying when the data was fetched and whether it is live or an hourly copy — treat "degraded", "failed" or a large age_seconds as incomplete data, never as current. Narrow large feeds with limit=, days= and q=.',
    }))
  }
  if (isNotification) return res.status(202).end()
  if (!caller) return res.status(401).json(mcpErr(id, -32001, 'Unauthorized: supply the API key as an x-api-key header, a bearer token, or the last path segment of the connector URL.'))
  if (method === 'ping') return res.json(mcpOk(id, {}))

  const key = String(req.headers['x-api-key'] || '').trim()
    || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    || String(keyFromPath || '').trim()

  if (method === 'tools/list') {
    return res.json(mcpOk(id, { tools: mcpTools(specBase(req)).map(({ _path, ...t }) => t) }))
  }
  if (method === 'tools/call') {
    const tool = mcpTools(specBase(req)).find(t => t.name === params?.name)
    if (!tool) return res.json(mcpErr(id, -32602, `Unknown tool: ${params?.name}`))
    try {
      const out = await mcpRunTool(tool, params?.arguments, key)
      // A failed UPSTREAM read is reported as tool content with isError, not
      // as a JSON-RPC error: the model should see what went wrong and be able
      // to retry a narrower call, which a protocol-level error denies it.
      return res.json(mcpOk(id, { content: [{ type: 'text', text: out.text }], isError: out.isError }))
    } catch (e) {
      return res.json(mcpOk(id, { content: [{ type: 'text', text: `Tool call failed: ${e.message || 'error'}` }], isError: true }))
    }
  }
  return res.json(mcpErr(id, -32601, `Method not found: ${method}`))
}

// POST is the whole protocol surface. `/api/mcp/:key` exists because a Grok
// connector is configured as a URL and may have nowhere to put a custom
// header — the key then rides in the path. It is the SAME key with the same
// access; it is not a second, weaker credential. A URL carrying a key is a
// secret URL: it belongs in the connector config, never in a chat or a link.
app.post('/api/mcp', (req, res) => mcpHandle(req, res, ''))
app.post('/api/mcp/:key', (req, res) => mcpHandle(req, res, req.params.key))
// This server offers no server-initiated stream, which the MCP transport
// allows. 405 + Allow is how a client is told that, so it stops waiting for
// a stream that is never coming instead of hanging.
const mcpNoStream = (req, res) => res.status(405).set('Allow', 'POST').json(mcpErr(null, -32601, 'This MCP server is POST-only (no server-initiated SSE stream).'))
app.get('/api/mcp', mcpNoStream)
app.get('/api/mcp/:key', mcpNoStream)
app.delete('/api/mcp', (req, res) => res.status(405).set('Allow', 'POST').end())
app.delete('/api/mcp/:key', (req, res) => res.status(405).set('Allow', 'POST').end())


// Health check — pinged hourly by the Watchdog. Reports whether the
// user-admin key is configured and which build is running, so a broken deploy
// or missing SUPABASE_SERVICE_KEY is caught within the hour.
// ── View as a rep, for real (impersonation) ──────────────────
// "Viewing as <user>" used to swap the profile object in React only: the
// Supabase session stayed the ADMIN's, so every query still ran with admin
// rights. It showed a rep's INTERFACE over an admin's DATA and therefore
// could never reproduce what a rep actually sees — which is exactly how the
// company-wide Dashboard bug hid for so long.
//
// This mints a REAL session for the target user (admin magic link, exchanged
// immediately and never emailed), so RLS treats the browser as that person.
// Admin-only, logged, and the app refuses every write while it is active
// (see the read-only guard in src/lib/db.js).
async function impersonationLog(entry) {
  if (!SUPABASE_URL || !SERVICE_KEY) return
  try {
    const rows = await restGet(`/rest/v1/app_settings?select=value&key=eq.impersonation_log`)
    const prev = Array.isArray(rows[0]?.value) ? rows[0].value : []
    const next = [{ ...entry, at: new Date().toISOString() }, ...prev].slice(0, 100)
    await fetch(`${SUPABASE_URL}/rest/v1/app_settings?on_conflict=key`, {
      method: 'POST', headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ key: 'impersonation_log', value: next }),
    })
  } catch { /* logging is best-effort — never block the view */ }
}

async function impersonate(body) {
  const fail = (error) => ({ ok: false, error })
  if (!SUPABASE_URL || !SERVICE_KEY) return fail('Not configured — SUPABASE_SERVICE_KEY is missing on the site service.')
  if (!body.token) return fail('Not signed in')

  // 1) Who is asking, and are they an admin?
  const meResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${body.token}` },
  })
  if (!meResp.ok) return fail('Session invalid — sign in again')
  const authId = (await meResp.json()).id
  const caller = (await restGet(`/rest/v1/profiles?select=id,name,role,is_admin,active&auth_id=eq.${authId}`))[0]
  if (!caller || caller.active === false || !(caller.role === 'admin' || caller.is_admin === true)) {
    return fail('Admins only')
  }

  // 2) Who are they becoming? Must be an ACTIVE roster member with a login.
  const targetId = String(body.profile_id || '')
  if (!targetId) return fail('Pick someone to view as')
  if (targetId === caller.id) return fail('That is already you')
  const target = (await restGet(`/rest/v1/profiles?select=id,name,email,role,active,auth_id&id=eq.${targetId}`))[0]
  if (!target) return fail('That person is not on the roster')
  if (target.active === false) return fail(`${target.name} is deactivated — they cannot sign in, so there is nothing to view`)
  if (!target.auth_id || !target.email) return fail(`${target.name} has no login yet — create one on Admin → People first`)

  // 3) Mint a session for them. A magic link is generated and redeemed here;
  //    it is never emailed and never leaves the server except as the tokens.
  const linkResp = await fetch(`${SUPABASE_URL}/auth/v1/admin/generate_link`, {
    method: 'POST', headers: { ...jsonHeaders },
    body: JSON.stringify({ type: 'magiclink', email: target.email }),
  })
  if (!linkResp.ok) {
    const detail = (await linkResp.text()).slice(0, 200)
    return fail(`Could not start the session (${linkResp.status}). ${detail}`)
  }
  const link = await linkResp.json()
  const props  = link.properties || link
  const hashed = props.hashed_token
  const otp    = props.email_otp
  if (!hashed && !otp) return fail('The auth service did not return a usable link.')

  // GoTrue's /verify has changed shape across versions and self-hosted
  // deployments differ, so try each known form rather than guessing one.
  // A 400 here previously reported only its status code, which told neither
  // of us anything — the body is now carried through to the message.
  const attempts = [
    hashed && { label: 'token_hash', body: { type: 'magiclink', token_hash: hashed } },
    otp    && { label: 'email_otp',  body: { type: 'magiclink', token: otp, email: target.email } },
    hashed && { label: 'hashed+email', body: { type: 'magiclink', token: hashed, email: target.email } },
  ].filter(Boolean)

  let session = null
  const tried = []

  // FIRST: redeem the action link itself. That is exactly what clicking the
  // email would do, so it is the form least likely to disagree with whatever
  // GoTrue version is deployed. It answers 302 with the tokens in the URL
  // fragment — not sent to a server normally, but readable here in Location.
  // It goes first because a magic-link token is single use: a POST attempt
  // that half-consumed it would leave nothing for this to redeem.
  if (props.action_link) {
    try {
      const r = await fetch(props.action_link, { redirect: 'manual' })
      const loc = r.headers.get('location') || ''
      const q = new URLSearchParams(loc.split('#')[1] || '')
      if (q.get('access_token') && q.get('refresh_token')) {
        session = { access_token: q.get('access_token'), refresh_token: q.get('refresh_token') }
      } else {
        tried.push(`action_link → ${r.status} ${(loc || '(no redirect)').slice(0, 140)}`)
      }
    } catch (e) {
      tried.push(`action_link → ${e.message}`)
    }
  }

  for (const attempt of (session ? [] : attempts)) {
    const resp = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
      method: 'POST', headers: { apikey: SERVICE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(attempt.body),
    })
    const text = await resp.text()
    if (resp.ok) {
      try { session = JSON.parse(text) } catch { session = null }
      if (session?.access_token) break
      session = null
    }
    tried.push(`${attempt.label} → ${resp.status} ${text.slice(0, 160)}`)
  }
  if (!session?.access_token || !session?.refresh_token) {
    return fail(`Could not complete the session. The auth service refused every form: ${tried.join(' | ')}`)
  }

  await impersonationLog({ by: caller.name, by_id: caller.id, viewed: target.name, viewed_id: target.id })
  return {
    ok: true,
    session: { access_token: session.access_token, refresh_token: session.refresh_token },
    profile: { id: target.id, name: target.name, role: target.role },
  }
}

// POST /api/company/deals — every deal, override columns removed, for the
// company-wide pages. Any ACTIVE signed-in user; the browser sends only its
// own session token (same shape as the audit endpoints).
app.post('/api/company/deals', async (req, res) => {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return res.json({ ok: false, error: 'Not configured — SUPABASE_SERVICE_KEY is missing on the site service.' })
  }
  let body
  try { body = JSON.parse(req.body || '{}') } catch { return res.json({ ok: false, error: 'Bad request body.' }) }
  if (!body.token) return res.json({ ok: false, error: 'Not signed in' })
  try {
    const meResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${body.token}` },
    })
    if (!meResp.ok) return res.json({ ok: false, error: 'Session invalid — sign in again' })
    const authId = (await meResp.json()).id
    // Any ACTIVE roster member may read company figures. A deactivated person
    // is blocked at login anyway; this stops a live token outliving that.
    const caller = (await restGet(`/rest/v1/profiles?select=id,active&auth_id=eq.${authId}`))[0]
    if (!caller || caller.active === false) return res.json({ ok: false, error: 'No active profile' })
    res.json({ ok: true, deals: await companyDeals() })
  } catch (e) {
    res.json({ ok: false, error: e.message || 'Could not load company deals' })
  }
})

// POST /api/impersonate — become another user, read-only. Admin-only.
app.post('/api/impersonate', async (req, res) => {
  let body
  try { body = JSON.parse(req.body || '{}') } catch { return res.json({ ok: false, error: 'Bad request body.' }) }
  try { res.json(await impersonate(body)) }
  catch (e) { res.json({ ok: false, error: e.message || 'Could not start the view' }) }
})

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    userAdmin: !!(SUPABASE_URL && SERVICE_KEY),
    repcard: !!REPCARD_API_TOKEN,
    arcsite: !!ARCSITE_API_TOKEN,
    saleAlerts: !!GHL_SMS_TOKEN,
    build: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) || null,
    at: new Date().toISOString(),
  })
})

// Auth for the CRM feed. Prefer LEADS_INGEST_SECRET — a dedicated token that
// ONLY opens this endpoint — so the database master key never has to be
// pasted into a third-party vendor's webhook config. The service key still
// works (handy for curl tests) but the vendor should get the scoped secret.
// Also accepts ?secret= for senders that can't set custom headers.
// Verified-reconcile TRIGGER auth (the four POST routes that can start runs,
// batches or retries). Accepts ONLY the owner's existing write mechanism
// (ingestAuthorized: LEADS_INGEST_SECRET or the service key). The ANALYST key is never accepted here,
// so Jarvis's read-only key is GET-only by construction regardless of the
// feature switches (access review, Nov 12 2026).
function verifiedTriggerAuthorized(req) {
  const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    || String(req.headers['x-api-key'] || '').trim()
  if (!supplied) return false
  if (ANALYST_API_KEY && supplied === ANALYST_API_KEY) return false
  if (DASHBOARD_READ_KEY && supplied === DASHBOARD_READ_KEY) return false
  return ingestAuthorized(req)   // the owner's existing write mechanism only; no new credential
}
function ingestAuthorized(req) {
  const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    || String(req.headers['x-api-key'] || '').trim()
    || String(req.query.secret || '').trim()
  if (!supplied) return false
  const scoped = (process.env.LEADS_INGEST_SECRET || '').trim()
  return (scoped && supplied === scoped) || (SERVICE_KEY && supplied === SERVICE_KEY)
}

app.post('/api/leads/ingest', async (req, res) => {
  if (!SUPABASE_URL || !SERVICE_KEY) return res.status(503).json(err('Lead ingest is not configured — SUPABASE_SERVICE_KEY is missing on the site service.'))
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  try { res.json(await routeCrmEvents(req.body, 'leads')) }
  catch (e) { res.status(500).json(err(e.message || 'Ingest failed')) }
})

// Door-knocking activity from the CRM — same auth as the leads feed.
app.post('/api/field/ingest', async (req, res) => {
  if (!SUPABASE_URL || !SERVICE_KEY) return res.status(503).json(err('Field ingest is not configured — SUPABASE_SERVICE_KEY is missing on the site service.'))
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  try { res.json(await routeCrmEvents(req.body, 'field')) }
  catch (e) { res.status(500).json(err(e.message || 'Ingest failed')) }
})

// ArcSite → GHL native webhook (replaces the Zapier ArcSite→GHL zap). Signature
// is verified once ARCSITE_WEBHOOK_SECRET is set; until then it accepts and
// processes so the endpoint can be wired up first. Always 200s on a handler
// error so ArcSite's retries don't hammer a transient failure forever.
app.post('/api/arcsite/webhook', async (req, res) => {
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {})
  if (!arcSignatureOk(rawBody, req.headers['arcsite-signature'])) return res.status(401).json(err('bad signature'))
  try { const r = await arcsiteToGhl(rawBody); await arcLog(r); res.json(r) }
  catch (e) { const r = { ok: false, error: e.message || 'ArcSite webhook failed' }; await arcLog(r); res.status(200).json(r) }
})
// Dry-run: same mapping, NO GHL writes — returns the plan. Guarded by the feed
// secret. Body = a sample event, or just { "status": "...", "project_id": "..." }.
app.post('/api/arcsite/dry-run', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {})
  try { res.json(await arcsiteToGhl(rawBody, { dryRun: true })) }
  catch (e) { res.status(200).json({ ok: false, error: e.message }) }
})

// Reprocess: run the REAL mapping (writes to GHL, sends the text) for a sale
// the webhook missed or failed on. Guarded by the feed secret — no ArcSite
// signature needed, so a missed sale can be pushed without a re-fire from
// ArcSite. Body = { project_id, status? } (status defaults to APPROVED).
app.post('/api/arcsite/reprocess', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  let body = {}
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}) } catch {}
  const projectId = String(body.project_id || '').trim()
  if (!projectId) return res.status(400).json(err('project_id is required'))
  const rawBody = JSON.stringify({ status: body.status || 'APPROVED', project_id: projectId })
  try { const r = await arcsiteToGhl(rawBody); await arcLog(r); res.json(r) }
  catch (e) { const r = { ok: false, error: e.message || 'reprocess failed' }; await arcLog(r); res.status(200).json(r) }
})

// Change order, by hand: the TARGETED path for one project (contracts rebuilt
// if ArcSite holds more signed proposals than the opp carries, value + Change
// Order stage if the total moved, the contact's New Price, and the install
// calendar). Unlike /reprocess it never re-maps fields or moves a job back to
// Closed. Body = { project_id }. Same guard as the feed.
app.post('/api/arcsite/change-order', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  let body = {}
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}) } catch {}
  const projectId = String(body.project_id || '').trim()
  if (!projectId) return res.status(400).json(err('project_id is required'))
  // { dry: true } = plan only: every figure the change order WOULD write, no writes, no log.
  const dry = body.dry === true || body.dry === 'true'
  try { const r = await arcChangeOrderForProject(projectId, dry ? 'dry-run' : 'manual', { dry }); if (!dry) await arcLog(r); res.json(r) }
  catch (e) { const r = { ok: false, error: e.message || 'change order failed' }; await arcLog(r); res.status(200).json(r) }
})

// ── Install Date sync (per Garrison, Oct 29): the GHL opp "Install Date" field
// AND the PM calendar job follow the AUTHORITATIVE scheduling date — the AI
// Sheet's Schedule tab, which is the output of the install scheduling calendar
// (its booking page writes BOOKED rows, rewrites the same row on a reschedule
// with a NEW Calendar Event ID and "[rescheduled]", marks CANCELLED in place
// on a cancel, and appends a NEW BOOKED row on a rebook). EXACT JOB MATCH only:
// Schedule row → Proposal ID → Jobs tab → Project ID → the GHL opp carrying
// that Project ID → the PM job linked to that opp id. Never a customer name.
// Writes ONLY the Install Date field + the PM job date (+ its open task dates):
// no value, stage, contact, dashboard deal or payroll; the gold-check lock on
// the dashboard deal is untouched because this path never reads the deal.
// Pull model: every run reads the tab as it is NOW, so there are no stale or
// out-of-order events; the row revision recorded is eventId|date|status.
// Cancellation: a project's live BOOKED row always wins; only when ALL its
// rows are CANCELLED is the PM job cancelled, and only if the job sits on the
// cancelled booking's date. A missing row or an unreadable sheet changes
// nothing. Holds: >1 non-lost opp on the Project ID, disagreeing live rows,
// and any opp id in `exclude_opps` (identity / manual-review holds) — applied
// to MOVES and FILLS alike. Every job's outcome is logged (old/new, source,
// GHL read-back, PM read-back); a GHL-ok/PM-failed job is retried next run
// because the PM side is re-compared every time (idempotent).
const ARC_IDS_KEY = 'arcsite_install_date_sync', ARC_IDS_LOG_KEY = 'arcsite_install_date_log'
const ARC_INSTALL_SYNC_AUTO = process.env.ARC_INSTALL_SYNC_AUTO === '1'
// Controlled writer switch: deployed with writes OFF. Until ARC_INSTALL_SYNC_WRITES=1 a
// live run is refused (dry runs always work; synthetic test_rows may write), and the
// reconciler / live sale path keep their old behaviour (dashboard deal date).
const ARC_INSTALL_SYNC_WRITES = process.env.ARC_INSTALL_SYNC_WRITES === '1'

// Live schedule per Project ID from the Schedule tab (or injected test rows).
// Returns { [pid]: { live:[rows], cancelled:[rows] } }; row = { proposal, date, status, eventId, note, revision }.
async function arcScheduleByProject({ testRows = null } = {}) {
  const d = await readInstallSheet()
  const jobs = d && d.jobs, sched = d && d.schedule
  if (!jobs || !jobs.headers || !sched || !sched.headers) throw new Error('sheet tabs unavailable')
  const hj = re => jobs.headers.find(x => re.test(String(x).toLowerCase())), hs = re => sched.headers.find(x => re.test(String(x).toLowerCase()))
  const jPropH = hj(/proposal\s*id/), jPidH = hj(/project\s*id/), sPropH = hs(/proposal\s*id/), sDateH = hs(/^install\s*date/), sStatH = hs(/^status/), sNoteH = hs(/^notes?/), sEvtH = hs(/calendar\s*event/)
  if (!jPropH || !jPidH || !sPropH || !sDateH) throw new Error('sheet headers missing (need Proposal ID + Project ID on Jobs, Proposal ID + Install Date on Schedule)')
  const pidByProposal = {}
  for (const r of jobs.rows) { const p = String(r[jPropH] || '').trim(), pid = String(r[jPidH] || '').trim(); if (p && pid) pidByProposal[p] = pid }
  const out = {}, skipped = {}
  const skip = k => { skipped[k] = (skipped[k] || 0) + 1 }
  const src = testRows ? testRows.map(t => ({ [sPropH]: t.proposal_id, [sDateH]: t.install_date, [sStatH]: t.status || 'BOOKED', [sNoteH]: t.note || '', [sEvtH]: t.event_id || 'test-event', __pid: t.project_id })) : sched.rows
  for (const r of src) {
    const p = String(r[sPropH] || '').trim(), date = toYMD(r[sDateH]), status = String(sStatH ? r[sStatH] : '').trim().toUpperCase()
    if (!p) { skip('schedule row without Proposal ID'); continue }
    const pid = r.__pid || pidByProposal[p]
    if (!pid) { skip(/^CAL-/.test(p) ? 'calendar-imported row (CAL-…), no proposal on the Jobs tab' : 'schedule row whose Proposal ID is not on the Jobs tab'); continue }
    if (!date) { skip('schedule row without an Install Date'); continue }
    const row = { proposal: p, date, status: status || 'BOOKED', eventId: String(sEvtH ? r[sEvtH] || '' : ''), note: String(sNoteH ? r[sNoteH] || '' : '').trim() }
    row.revision = `${row.eventId || 'no-event'}|${date}|${row.status}`
    const e = (out[pid] ||= { live: [], cancelled: [] })
    if (/cancel/i.test(row.status)) e.cancelled.push(row); else e.live.push(row)
  }
  return { byPid: out, skipped, snapshotAt: testRows ? Date.now() : (_sheetCache.at || Date.now()) }
}
// The one live date for a project (null = no live row; cancelled = all rows cancelled).
function arcScheduleLive(entry) {
  if (!entry) return null
  if (entry.live.length) { const dates = [...new Set(entry.live.map(r => r.date))]; return { dates, row: entry.live[entry.live.length - 1], cancelled: false } }
  if (entry.cancelled.length) { const last = entry.cancelled[entry.cancelled.length - 1]; return { dates: [last.date], row: last, cancelled: true } }
  return null
}
// Used by the late-value reconciler and the live sale path. Returns
// { state: 'live'|'cancelled'|'none'|'ambiguous'|'error', date, snapshotAt }.
// Only 'live' may be written. There is deliberately NO fallback to the
// dashboard deal's date (it can be gold-check-frozen): a missing, failed,
// cancelled or ambiguous lookup is HELD and reported, never guessed (Jarvis,
// Oct 29).
async function arcScheduleDateForProject(projectId) {
  try {
    const { byPid, snapshotAt } = await arcScheduleByProject()
    const l = arcScheduleLive(byPid[String(projectId)])
    if (!l) return { state: 'none', date: null, snapshotAt }
    if (l.cancelled) return { state: 'cancelled', date: null, snapshotAt }
    if (l.dates.length !== 1) return { state: 'ambiguous', date: null, snapshotAt }
    return { state: 'live', date: l.dates[0], snapshotAt, revision: l.row.revision }
  } catch (e) { return { state: 'error', date: null, error: e.message || 'sheet unavailable' } }
}
// Per-opp "last applied" state for ordering: { [oppId]: { snapshotAt, date, revision, at } }.
// A run whose sheet snapshot is OLDER than what was last applied for that opp
// must not write — an overlapping or retried run can never roll a date back.
const ARC_IDS_STATE_KEY = 'arcsite_install_date_state'
async function arcIdsStateRead() { const rows = await restGet(`/rest/v1/app_settings?key=eq.${ARC_IDS_STATE_KEY}&select=value`).catch(() => []); const v = rows && rows[0] && rows[0].value; return v && typeof v === 'object' ? v : {} }
async function arcIdsStateWrite(st) { await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: ARC_IDS_STATE_KEY, value: st }, 'resolution=merge-duplicates').catch(() => {}) }
let _idsRunning = false

async function arcInstallDateSync({ dry = true, excludeOpps = [], fillEmpty = true, testRows = null, onlyOpps = null, snapshotAtOverride = null } = {}) {
  const out = { at: new Date().toISOString(), dry, fill_empty: fillEmpty, test: !!testRows, excluded: excludeOpps.length, checked: 0, in_sync: 0, moves: 0, fills: 0, cancels: 0, pm_only: 0, stale_skipped: 0, changes: [], holds: [], flags: [], skipped: {}, errors: [] }
  // One writer at a time: overlapping runs (hourly + manual + retry) wait their turn.
  if (!dry && !ARC_INSTALL_SYNC_WRITES && !testRows) { out.errors.push('writes disabled (ARC_INSTALL_SYNC_WRITES is not 1) — nothing written; run reported as dry'); dry = true; out.dry = true; out.writes_disabled = true }
  if (!dry) { if (_idsRunning) { out.errors.push('another install-date run is in progress — nothing written'); return out } _idsRunning = true }
  try { return await arcInstallDateSyncInner(out, { dry, excludeOpps, fillEmpty, testRows, onlyOpps, snapshotAtOverride }) } finally { if (!dry) _idsRunning = false }
}
const ARC_SHEET_429_RETRIES = Math.max(0, Number(process.env.ARC_SHEET_429_RETRIES || 2))
const ARC_SHEET_429_WAIT_MS = Math.max(1000, Number(process.env.ARC_SHEET_429_WAIT_MS || 65_000))
async function arcInstallDateSyncInner(out, { dry, excludeOpps, fillEmpty, testRows, onlyOpps, snapshotAtOverride }) {
  const excluded = new Set(excludeOpps.map(String)), only = onlyOpps ? new Set(onlyOpps.map(String)) : null
  // Google's per-minute read quota (429) is shared with every other app on the service account;
  // since Nov 23 2026 the top-of-the-hour run kept landing on it. Wait out the minute and retry.
  let sched, sheetTries = 0
  for (;;) {
    try { sched = await arcScheduleByProject({ testRows }); break }
    catch (e) {
      const msg = e.message || 'unavailable'
      if (/\(429\)/.test(msg) && sheetTries < ARC_SHEET_429_RETRIES && !testRows) { sheetTries++; out.sheet_retries = sheetTries; await new Promise(r => setTimeout(r, ARC_SHEET_429_WAIT_MS)); continue }
      out.errors.push('sheet: ' + msg + (sheetTries ? ` (after ${sheetTries} retr${sheetTries === 1 ? 'y' : 'ies'})` : '') + ' — nothing compared, nothing cancelled'); return out
    }
  }
  out.skipped = sched.skipped
  const snapshotAt = snapshotAtOverride || sched.snapshotAt; out.snapshot_at = new Date(snapshotAt).toISOString()
  const state = dry ? {} : await arcIdsStateRead()
  let g; try { g = await ghlFullSnapshot() } catch (e) { out.errors.push('ghl: ' + (e.message || 'unavailable')); return out }
  // Cancelled PM jobs are included so a rebooking can RESTORE the same job.
  let calJobs = [], calUnreachable = false; try { calJobs = listOf(await calendarExport('/api/export/jobs?canceled=include')) } catch (e) { calUnreachable = true; out.errors.push('calendar export: ' + (e.message || 'unavailable') + ' — PM side not compared this run; re-compared next run') }
  const calByOpp = {}; for (const j of calJobs) if (j.ghlOpportunityId) calByOpp[j.ghlOpportunityId] = j
  const oppsByPid = {}; for (const o of listOf(g.opportunities)) if (o.project_id && o.status !== 'lost' && o.status !== 'abandoned') (oppsByPid[o.project_id] ||= []).push(o)
  const defs = dry ? null : await ghlOppFields().catch(() => null)
  if (!dry && !defs) { out.errors.push('GHL field definitions unavailable — nothing written'); return out }
  const pmRows = []   // pushed to the calendar after the GHL pass
  for (const o of listOf(g.opportunities)) {
    if (!o.project_id || o.status === 'lost' || o.status === 'abandoned') continue
    if (only && !only.has(String(o.id))) continue
    const live = arcScheduleLive(sched.byPid[o.project_id])
    if (!live) { out.skipped['opportunity with no schedule row'] = (out.skipped['opportunity with no schedule row'] || 0) + 1; continue }
    out.checked++
    const cur = o.install_date ? String(o.install_date).slice(0, 10) : null
    const cal = calByOpp[o.id] || null, calDate = cal ? String(cal.installDate || '').slice(0, 10) : null, calCanceled = !!(cal && cal.canceledAt)
    const base = { customer: o.name, opportunity_id: o.id, project_id: o.project_id, pipeline: o.pipeline, stage: o.stage, ghl: cur, pm_job: cal ? cal.jobNumber : null, pm: calDate, pm_canceled: calCanceled, source: `Schedule tab · proposal ${live.row.proposal} · ${live.row.status}${live.row.note ? ' · ' + live.row.note : ''}`, revision: live.row.revision }
    const holdReasons = []
    if (excluded.has(String(o.id))) holdReasons.push('excluded: identity / manual-review hold')
    if ((oppsByPid[o.project_id] || []).length > 1) holdReasons.push(`${oppsByPid[o.project_id].length} non-lost opportunities share this Project ID`)
    if (live.dates.length > 1) holdReasons.push(`live schedule rows disagree: ${live.dates.join(' / ')}`)
    if (holdReasons.length) { out.holds.push({ ...base, reason: holdReasons.join('; ') }); continue }
    const want = live.dates[0]
    if (live.cancelled) {
      // GHL has no "cancelled" date — the field is left alone and the stage is
      // never touched here. Only the PM booking on that date is cancelled.
      if (cal && calCanceled) { /* already cancelled on the PM calendar — nothing to do */ }
      else if (cal && calDate === want) { out.cancels++; const ch = { ...base, kind: 'cancel', from: calDate, to: null }; out.changes.push(ch); pmRows.push({ ch, row: { ghlOpportunityId: o.id, installDate: want, cancelled: true, proposalId: live.row.proposal, eventId: live.row.eventId, revision: live.row.revision } }) }
      else if (cal) out.flags.push({ ...base, flag: `all schedule rows cancelled (last ${want}) but the PM job sits on ${calDate} — review, not cancelled` })
      continue
    }
    const ghlNeeds = cur !== want, pmNeeds = !!cal && (calDate !== want || calCanceled)   // a cancelled PM job on a live booking is RESTORED
    if (!cal) out.flags.push({ ...base, flag: 'no PM calendar job linked to this opportunity' })
    if (!ghlNeeds && !pmNeeds) { out.in_sync++; continue }
    if (!cur && !fillEmpty && !pmNeeds) { out.skipped['empty GHL Install Date left alone (fill_empty=false)'] = (out.skipped['empty GHL Install Date left alone (fill_empty=false)'] || 0) + 1; continue }
    const kind = ghlNeeds ? (cur ? 'move' : 'fill') : 'pm_only'
    if (kind === 'move') out.moves++; else if (kind === 'fill') out.fills++; else out.pm_only++
    const ch = { ...base, kind, from: cur, to: want }
    // Ordering guard: never let an older sheet snapshot overwrite a newer applied date.
    const prevState = state[o.id]
    if (!dry && prevState && Number(prevState.snapshotAt) > Number(snapshotAt)) { out.stale_skipped++; ch.outcome = `skipped: this run read the sheet at ${out.snapshot_at}, but ${prevState.date} was already applied from a newer snapshot (${new Date(prevState.snapshotAt).toISOString()})`; ch.stale = true; out.changes.push(ch); continue }
    if (ghlNeeds && !dry) {
      try {
        // Read the opp LIVE before writing: the hourly snapshot can be stale, and the
        // logged "from" must be the value actually replaced (it is the rollback target).
        const liveBefore = await ghlGetRetry(`/opportunities/${o.id}`).catch(() => null)
        const curLive = liveBefore ? oppInstallDay(liveBefore.opportunity || liveBefore) : cur
        ch.from = curLive
        if (curLive === want) { ch.ghl_written = false; ch.ghl_read_back = curLive; ch.ghl_verified = true; ch.ghl_note = 'already correct on live read (snapshot was stale)' }
        else {
        const w = oppFieldWrite(GHL_OPP_FIELD_IDS.install_date, want, defs)
        if (!w) throw new Error('date would not serialise')
        await ghlUpdateOpp(o.id, { customFields: [w] })
        const back = await ghlGetRetry(`/opportunities/${o.id}`).catch(() => null)
        const now = back && oppInstallDay((back.opportunity || back))
        ch.ghl_written = true; ch.ghl_read_back = now; ch.ghl_verified = now === want
        }
      } catch (e) { ch.ghl_written = false; ch.ghl_error = e.message || 'write failed' }
    }
    if (pmNeeds) pmRows.push({ ch, row: { ghlOpportunityId: o.id, installDate: want, cancelled: false, proposalId: live.row.proposal, eventId: live.row.eventId, revision: live.row.revision } })
    if (!dry) state[o.id] = { snapshotAt, date: want, revision: live.row.revision, at: out.at }
    out.changes.push(ch)
  }
  if (!dry && out.changes.some(c => !c.stale)) await arcIdsStateWrite(state)
  // PM calendar push (exact by opportunity id), one request, dry or live.
  if (pmRows.length) {
    if (!CALENDAR_SYNC_URL || !CALENDAR_SYNC_SECRET) { for (const p of pmRows) p.ch.pm_outcome = 'calendar push not configured' }
    else {
      try {
        const resp = await fetch(`${CALENDAR_SYNC_URL}/api/install-dates/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sync-secret': CALENDAR_SYNC_SECRET }, body: JSON.stringify({ dry, rows: pmRows.map(p => p.row) }) })
        const j = await resp.json().catch(() => ({}))
        const byOpp = {}; for (const r of (j.results || [])) byOpp[r.ghlOpportunityId] = r
        for (const p of pmRows) { const r = byOpp[p.ch.opportunity_id]; p.ch.pm_outcome = r ? r.outcome : `no result (HTTP ${resp.status})`; if (r) { p.ch.pm_after = r.after ?? null; p.ch.pm_verified = !dry && (p.row.cancelled ? r.afterCanceled === true : r.after === p.row.installDate) } }
      } catch (e) { for (const p of pmRows) p.ch.pm_outcome = 'calendar push failed: ' + (e.message || 'error') }
    }
  }
  if (calUnreachable) for (const ch of out.changes) if (!ch.pm_outcome) ch.pm_outcome = 'PM calendar unreachable — not compared, retried next run'
  for (const ch of out.changes) ch.outcome = dry ? 'dry' : [ch.ghl_error ? 'GHL FAILED' : (ch.ghl_written || ch.ghl_note) ? (ch.ghl_verified ? 'GHL ok' : 'GHL unverified') : null, ch.pm_outcome ? (ch.pm_verified ? 'PM ok' : /would|in sync|canceled|moved|restored/.test(ch.pm_outcome) && ch.pm_verified !== false ? 'PM ' + ch.pm_outcome : 'PM: ' + ch.pm_outcome) : null].filter(Boolean).join(' · ')
  if (SUPABASE_URL && SERVICE_KEY) {
    await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: ARC_IDS_KEY, value: { ...out, changes: out.changes.slice(0, 500) } }, 'resolution=merge-duplicates').catch(() => {})
    if (!dry && out.changes.length) {
      const prev = ((await restGet(`/rest/v1/app_settings?key=eq.${ARC_IDS_LOG_KEY}&select=value`).catch(() => []))[0] || {}).value
      const log = Array.isArray(prev) ? prev : []
      for (const ch of out.changes) log.push({ at: out.at, opp: ch.opportunity_id, project: ch.project_id, customer: ch.customer, kind: ch.kind, from: ch.from, to: ch.to, pm_job: ch.pm_job, pm_from: ch.pm, source: ch.source, revision: ch.revision, outcome: ch.outcome, test: out.test })
      await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: ARC_IDS_LOG_KEY, value: log.slice(-2000) }, 'resolution=merge-duplicates').catch(() => {})
    }
  }
  return out
}
// Guarded ROLLBACK of install-date writes made by THIS sync only. For each logged write
// (optionally one run `at`, or a list of opps) the previous date is restored ONLY IF the
// GHL field still holds exactly what we wrote, the PM job still sits on it (checked by the
// calendar via expectCurrent), AND no newer snapshot was applied for that opp since.
// Anything else is skipped and reported — a legitimate later change is never overwritten.
// It does NOT restore the world to a point in time, and it cannot undo changes made by
// other writers. A PARTIAL result (one side restored, the other skipped) is flagged
// `review` because GHL and PM then disagree. Dry by default; live needs the write switch.
async function arcInstallDateRollback({ dry = true, at = null, opps = null } = {}) {
  const out = { at: new Date().toISOString(), dry, restored: 0, skipped: [], results: [] }
  const log = (((await restGet(`/rest/v1/app_settings?key=eq.${ARC_IDS_LOG_KEY}&select=value`).catch(() => []))[0] || {}).value) || []
  const state = await arcIdsStateRead()
  const only = opps ? new Set(opps.map(String)) : null
  const entries = log.filter(e => e.kind !== 'cancel' && (!at || e.at === at) && (!only || only.has(String(e.opp))) && /GHL ok|PM ok/.test(e.outcome || ''))
  const latest = {}; for (const e of entries) if (!latest[e.opp] || e.at > latest[e.opp].at) latest[e.opp] = e
  const defs = dry ? null : await ghlOppFields().catch(() => null)
  for (const e of Object.values(latest)) {
    const r = { opp: e.opp, customer: e.customer, wrote: e.to, restore_to: e.from, pm_job: e.pm_job, pm_restore_to: e.pm_from, test: !!e.test }
    try {
      const st = state[e.opp]
      if (st && st.at && st.at > e.at) { r.skipped = `a newer snapshot was applied at ${st.at} — not rolled back`; out.skipped.push(r); continue }
      const live = await ghlGetRetry(`/opportunities/${e.opp}`).catch(() => null); const cur = live ? oppInstallDay(live.opportunity || live) : null
      if (/GHL ok/.test(e.outcome) && cur !== e.to) { r.skipped = `GHL now ${cur}, not the ${e.to} we wrote — changed since, not rolled back`; out.skipped.push(r); continue }
      if (!dry) {
        if (/GHL ok/.test(e.outcome) && e.from) { const w = oppFieldWrite(GHL_OPP_FIELD_IDS.install_date, e.from, defs); if (w) await ghlUpdateOpp(e.opp, { customFields: [w] }); r.ghl_restored = true }
        if (/PM ok/.test(e.outcome) && e.pm_job && e.pm_from && CALENDAR_SYNC_URL && CALENDAR_SYNC_SECRET) {
          const resp = await fetch(`${CALENDAR_SYNC_URL}/api/install-dates/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sync-secret': CALENDAR_SYNC_SECRET }, body: JSON.stringify({ dry: false, test: !!e.test, rows: [{ ghlOpportunityId: e.opp, installDate: e.pm_from, expectCurrent: e.to, proposalId: 'rollback', eventId: 'rollback of ' + e.at }] }) })
          const j = await resp.json().catch(() => ({})); r.pm_outcome = (j.results && j.results[0] && j.results[0].outcome) || `HTTP ${resp.status}`
          r.pm_restored = /^(moved|restored)/.test(r.pm_outcome)
        }
        // PARTIAL rollback (one side restored, the other skipped because it changed since,
        // or was unreachable) is flagged for human review — the two systems now disagree.
        const wantedPm = /PM ok/.test(e.outcome) && !!e.pm_job && !!e.pm_from
        r.partial = !!(r.ghl_restored && wantedPm && !r.pm_restored) || (!r.ghl_restored && /GHL ok/.test(e.outcome) && r.pm_restored)
        if (r.partial) { r.review = 'PARTIAL ROLLBACK — GHL and PM now differ; review before anything else touches this job'; out.partial = (out.partial || 0) + 1 }
        out.restored++
      } else r.would = 'restore'
      out.results.push(r)
    } catch (err) { r.error = err.message || 'error'; out.skipped.push(r) }
  }
  return out
}
app.post('/api/arcsite/install-date-sync/rollback', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  let body = {}; try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}) } catch {}
  const dry = !(body.dry === false || body.dry === 'false')
  if (!dry && !ARC_INSTALL_SYNC_WRITES && !body.test) return res.status(200).json({ ok: false, error: 'writes disabled (ARC_INSTALL_SYNC_WRITES is not 1)' })
  try { res.json(await arcInstallDateRollback({ dry, at: body.at || null, opps: Array.isArray(body.opps) ? body.opps : null })) } catch (e) { res.status(200).json({ ok: false, error: e.message || 'rollback failed' }) }
})
app.get('/api/arcsite/install-date-sync', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  const key = req.query.log === '1' ? ARC_IDS_LOG_KEY : ARC_IDS_KEY
  const rows = await restGet(`/rest/v1/app_settings?key=eq.${key}&select=value`).catch(() => [])
  res.json((rows && rows[0] && rows[0].value) || { ok: false, error: 'no run yet' })
})
app.post('/api/arcsite/install-date-sync', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  let body = {}; try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}) } catch {}
  const dry = !(body.dry === false || body.dry === 'false')   // default = dry run
  const excludeOpps = Array.isArray(body.exclude_opps) ? body.exclude_opps : []
  const onlyOpps = Array.isArray(body.only_opps) ? body.only_opps : null
  const fillEmpty = !(body.fill_empty === false || body.fill_empty === 'false')
  // test_rows replace the Schedule tab and may only touch opps named "ZZ TEST…"
  const testRows = Array.isArray(body.test_rows) ? body.test_rows : null
  if (testRows && !onlyOpps) return res.status(400).json(err('test_rows requires only_opps (ZZ TEST opportunities)'))
  // snapshot_at (ms) may only be forced in test mode — it simulates an older, overlapping run.
  const snapshotAtOverride = testRows && body.snapshot_at ? Number(body.snapshot_at) : null
  try { res.json(await arcInstallDateSync({ dry, excludeOpps, fillEmpty, testRows, onlyOpps, snapshotAtOverride })) } catch (e) { res.status(200).json({ ok: false, error: e.message || 'install date sync failed' }) }
})
if (ARC_INSTALL_SYNC_AUTO && process.env.ARC_DISABLE_TIMERS !== '1') {
  // First run 150s after boot (clear of the reconciler's boot+30s pass and the other boot-aligned timers), then hourly.
  setTimeout(() => { arcInstallDateSync({ dry: false }).catch(() => {}); setInterval(() => arcInstallDateSync({ dry: false }).catch(() => {}), 60 * 60_000).unref?.() }, 150_000).unref?.()
}

// Signed-PDF retry queue + the visible failure list (document-only path).
app.get('/api/arcsite/pdf-pending', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  res.json({ ok: true, retry_hours: ARC_PDF_RETRY_HOURS, pending: await arcPdfPendingRead(), failures: await arcPdfPendingRead(ARC_PDF_FAIL_KEY) })
})
app.post('/api/arcsite/pdf-pending', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  try { await arcPdfPendingTick(); res.json({ ok: true, pending: await arcPdfPendingRead(), failures: await arcPdfPendingRead(ARC_PDF_FAIL_KEY) }) }
  catch (e) { res.status(200).json({ ok: false, error: e.message }) }
})

// Verified Sheet -> GHL money reconciliation. Independent of commission-site
// deals, gold checks and payroll. Deployment alone enables NO new schedule/writes.
const VERIFIED_REPORT_KEY = 'verified_sheet_reconcile_report'
const verifiedSheetPolicy = {version:'unconfigured',maxAgeMs:300000,scope:[]}
let verifiedRunBusy=false
let verifiedBatchActive=false
let verifiedDailyActive=false
async function verifiedLoadPrivatePolicy(){
  const rows=await verifiedBoundedRead(()=>restGet('/rest/v1/app_settings?key=eq.verified_sheet_reconcile_policy&select=value'))
  return validatePrivatePolicy(rows?.[0]?.value)
}
const verifiedPdfHosts = new Set((process.env.ARC_VERIFIED_PDF_HOSTS || 'cdn-files-1.arcsite.com').split(',').map(s=>s.trim()).filter(Boolean))
async function verifiedBoundedRead(operation, ms=30000){
  let timer
  try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('read timeout')),ms)})])}
  finally{clearTimeout(timer)}
}
async function verifiedReadOpportunity(opportunityId) {
  const body = await verifiedBoundedRead(()=>ghlGetRetry(`/opportunities/${encodeURIComponent(opportunityId)}`))
  const o = body.opportunity || body
  if (o.id !== opportunityId) throw Error('opportunity identity mismatch')
  return { opportunityId:o.id,projectId:oppProjectId(o),status:o.status,commissionApplicable:o.pipelineId === GHL_PIPELINES.outside.id,
    fields:{value:o.monetaryValue,price:oppFieldVal(o,GHL_OPP_FIELD_IDS.price),baseline:oppFieldVal(o,GHL_OPP_FIELD_IDS.baseline),commission:oppFieldVal(o,GHL_OPP_FIELD_IDS.commission)} }
}
async function verifiedWriteOpportunity(opportunityId,payload){
  if(verifiedDailyActive)await verifiedDaily.assertAuthorized()
  if(process.env.ARC_VERIFIED_SHEET_WRITES!=='1' || process.env.ARC_VERIFIED_SHEET_SINGLE_WRITER!=='1' || (verifiedBatchActive && !batchGuards(process.env)))throw Error('verified writer disabled')
  const response=await fetch(`${GHL_BASE}/opportunities/${encodeURIComponent(opportunityId)}`,{method:'PUT',redirect:'manual',signal:AbortSignal.timeout(30000),headers:{...ghlHeaders(GHL_WRITE_TOKEN),'Content-Type':'application/json'},body:JSON.stringify(payload)})
  if(!response.ok)throw Error('GHL field write rejected')
}
const verifiedSheetRuntime = createVerifiedSheetRuntime({
  readGhlSnapshot:()=>verifiedBoundedRead(ghlFullSnapshot,180000),
  readFreshSheet:()=>readVerifiedSheetSnapshot({sheetId:INSTALL_SHEET_ID,getToken:googleAccessToken,parseTab}),
  readOpportunity:verifiedReadOpportunity,
  arcsite:{arcGet:path=>verifiedBoundedRead(()=>arcGet(path)),
    fetchPdfBytes:async url=>{
      const parsed=new URL(url)
      if (parsed.protocol!=='https:' || parsed.port && parsed.port!=='443' || !verifiedPdfHosts.has(parsed.hostname)) throw Error('PDF host not explicitly approved')
      // No Authorization/cookies/visitor headers are forwarded to PDF storage.
      const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(30000)})
      if(response.status!==200) throw Error('PDF download not successful')
      const declared=Number(response.headers.get('content-length')||0)
      if(declared>32*1024*1024) throw Error('PDF too large')
      const reader=response.body.getReader(),chunks=[];let size=0
      for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32*1024*1024){await reader.cancel();throw Error('PDF too large')}chunks.push(value)}
      return {status:200,url:response.url,bytes:Buffer.concat(chunks)}
    },
    parsePdfText:parseSignedPdfText,
  },
  writeGhlField:async(opportunityId,field,value)=>{
    if(process.env.ARC_VERIFIED_SHEET_WRITES!=='1' || process.env.ARC_VERIFIED_SHEET_SINGLE_WRITER!=='1' || (verifiedBatchActive && !batchGuards(process.env))) throw Error('verified writer disabled')
    if(field==='value') return verifiedWriteOpportunity(opportunityId,{monetaryValue:value})
    if(!['price','baseline','commission'].includes(field)) throw Error('field not authorized')
    const defs=await verifiedBoundedRead(ghlOppFields),write=oppFieldWrite(GHL_OPP_FIELD_IDS[field],value,defs)
    if(!write) throw Error('GHL field schema unavailable')
    return verifiedWriteOpportunity(opportunityId,{customFields:[write]})
  },
  readGhlField:async(opportunityId,field)=>(await verifiedReadOpportunity(opportunityId)).fields[field],
  saveReport:async report=>{
    if(!SUPABASE_URL || !SERVICE_KEY) throw Error('private report storage unavailable')
    report.day=phoenixNow().day
    await restWrite('POST','/rest/v1/app_settings?on_conflict=key',{key:VERIFIED_REPORT_KEY,value:report},'resolution=merge-duplicates')
  },
},verifiedSheetPolicy)
async function verifiedSheetLast(){const rows=await restGet(`/rest/v1/app_settings?key=eq.${VERIFIED_REPORT_KEY}&select=value`);return rows?.[0]?.value||null}
async function verifiedSheetRun({write=false,onlyProject=null}={}){
  if(verifiedRunBusy)return {ok:false,reason:'verified reconciliation already running'}
  verifiedRunBusy=true
  try{
    const privatePolicy=await verifiedLoadPrivatePolicy()
    Object.assign(verifiedSheetPolicy,privatePolicy)
    const enabled=write && process.env.ARC_VERIFIED_SHEET_WRITES==='1' && process.env.ARC_VERIFIED_SHEET_SINGLE_WRITER==='1'
    return await verifiedSheetRuntime.run({enabled,approvedPlanHashes:privatePolicy.approvedPlanHashes,onlyProject})
  }finally{verifiedRunBusy=false}
}
// A rejected/uncertain write is not blindly replayed: the core re-reads first.
// Webhook hints do not reuse old sheet values or total/PDF-count confirmations.
// Signed webhook hints do not bypass the scheduled daily evidence/hold policy.
// The daily sweep covers every configured project, including queued revisions.
function verifiedSheetQueue(_projectId){}
async function verifiedSheetTick(){
  if(!dailyGuards(process.env))return
  const {day,hour}=phoenixNow()
  if(hour!==ARC_AUDIT_HOUR)return
  await verifiedDaily.sweep({day})
}
app.get('/api/arcsite/verified-sheet-reconcile',async(req,res)=>{
  if(!analystFull(analystAuthorized(req)))return res.status(401).json(err('Unauthorized'))
  try{res.json(await verifiedSheetLast()||{ok:false,error:'no verified reconciliation run yet'})}catch{res.status(503).json(err('report unavailable'))}
})
app.post('/api/arcsite/verified-sheet-reconcile',async(req,res)=>{
  if(!verifiedTriggerAuthorized(req))return res.status(401).json(err('Unauthorized'))
  // HTTP trigger is strictly dry-run; activation/approvals cannot come from body.
  if(verifiedRunBusy)return res.status(409).json(err('verified reconciliation already running'))
  try{await verifiedLoadPrivatePolicy()}catch{return res.status(409).json(err('owner-private reviewed scope unavailable or unconfigured'))}
  verifiedSheetRun().catch(()=>{})
  res.status(202).json({ok:true,started:true,dry:true,result:'GET /api/arcsite/verified-sheet-reconcile'})
})

// Explicit one-shot entry point; never enables AUTO or accepts write plans.
// INSERT-only app_settings keys are durable replay barriers, not credentials.
const VERIFIED_BATCH_PREFIX='verified_sheet_batch_'
async function verifiedBatchStore(method,pathname,body){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000)
  try{
    const response=await fetch(SUPABASE_URL+pathname,{method,headers:{...jsonHeaders,Prefer:'return=representation'},body:JSON.stringify(body),signal:controller.signal,redirect:'manual'})
    if(response.status===409)return null
    if(!response.ok)throw Error('batch store unavailable')
    return await response.json()
  }finally{clearTimeout(timer)}
}
const verifiedBatchStart=createVerifiedBatch({
  env:process.env,
  acquire:()=>{if(verifiedRunBusy)return false;verifiedRunBusy=true;verifiedBatchActive=true;return true},
  release:()=>{verifiedBatchActive=false;verifiedRunBusy=false},
  loadPolicy:verifiedLoadPrivatePolicy,
  claim:async(batchId,approvals)=>{
    const at=new Date().toISOString()
    const rows=[{key:VERIFIED_BATCH_PREFIX+batchId,value:{batchId,state:'claimed',at,approvedPlanHashes:approvals}},...approvals.map(planHash=>({key:'verified_sheet_consumed_'+planHash,value:{batchId,planHash,at}}))]
    // One PostgREST INSERT transaction: uniqueness conflict rejects ALL rows.
    // No on_conflict, upsert, merge preference, or automatic retry.
    const inserted=await verifiedBatchStore('POST','/rest/v1/app_settings',rows)
    if(inserted===null)return false
    if(!Array.isArray(inserted)||inserted.length!==rows.length||rows.some(expected=>!inserted.some(actual=>actual.key===expected.key && isDeepStrictEqual(actual.value,expected.value))))throw Error('claim read-back mismatch')
    return true
  },
  run:async(policy,approvedPlanHashes)=>{
    Object.assign(verifiedSheetPolicy,policy)
    return verifiedSheetRuntime.run({enabled:true,approvedPlanHashes})
  },
  finish:async(batchId,outcome)=>{
    const value={batchId,...outcome,finishedAt:new Date().toISOString(),processGuardReset:'scheduled in finally; verify external guards separately',persistedGuardReset:'operator must verify Railway guards OFF'}
    const rows=await verifiedBatchStore('PATCH',`/rest/v1/app_settings?key=eq.${VERIFIED_BATCH_PREFIX+batchId}`,{value})
    if(!Array.isArray(rows)||rows.length!==1||rows[0].value?.batchId!==batchId||rows[0].value?.state!==outcome.state)throw Error('batch result unavailable')
  },
})
app.post('/api/arcsite/verified-sheet-reconcile/batch',async(req,res)=>{
  const result=await verifiedBatchStart({authorized:verifiedTriggerAuthorized(req)===true,body:req.body,query:req.query})
  res.status(result.status).json(result.body)
})
app.get('/api/arcsite/verified-sheet-reconcile/batch/:batchId',async(req,res)=>{
  if(!analystFull(analystAuthorized(req)))return res.status(401).json(err('Unauthorized'))
  if(!/^[a-f0-9]{64}$/.test(req.params.batchId))return res.status(400).json(err('invalid batch identity'))
  try{
    const rows=await verifiedBoundedRead(()=>restGet(`/rest/v1/app_settings?key=eq.${VERIFIED_BATCH_PREFIX+req.params.batchId}&select=value`))
    if(!rows?.[0]?.value)return res.status(404).json(err('batch not found'))
    res.json({ok:true,...rows[0].value})
  }catch{return res.status(503).json(err('batch status unavailable'))}
})

// Owner-reviewed continuation for ONLY terminal stale jobs with zero attempts.
// Separate permit storage never changes the original policy/source/plan hashes.
const VERIFIED_RETRY_PREFIX='verified_sheet_retry_'
async function verifiedPrivateValue(key){
  const rows=await verifiedBoundedRead(()=>restGet(`/rest/v1/app_settings?key=eq.${encodeURIComponent(key)}&select=value`))
  return rows?.[0]?.value||null
}
async function verifiedInsertClaim(key,value){
  const rows=await verifiedBatchStore('POST','/rest/v1/app_settings',[{key,value}])
  if(rows===null)return false
  if(!Array.isArray(rows)||rows.length!==1||rows[0].key!==key||!isDeepStrictEqual(rows[0].value,value))throw Error('claim read-back mismatch')
  return true
}
const verifiedRetry=createVerifiedRetry({
  env:process.env,
  acquire:()=>{if(verifiedRunBusy)return false;verifiedRunBusy=true;verifiedBatchActive=true;return true},
  release:()=>{verifiedBatchActive=false;verifiedRunBusy=false},
  loadConfig:()=>verifiedPrivateValue('verified_sheet_retry_permit'),
  loadParent:batchId=>verifiedPrivateValue(VERIFIED_BATCH_PREFIX+batchId),
  loadPolicy:verifiedLoadPrivatePolicy,
  loadConsumed:planHash=>verifiedPrivateValue('verified_sheet_consumed_'+planHash),
  claimReceipt:(retryId,binding)=>verifiedInsertClaim(VERIFIED_RETRY_PREFIX+retryId,{retryId,state:'claimed',at:new Date().toISOString(),binding}),
  claimPlan:(retryId,entry)=>verifiedInsertClaim('verified_sheet_retry_consumed_'+entry.planHash,{retryId,planHash:entry.planHash,projectId:entry.projectId,opportunityId:entry.opportunityId,at:new Date().toISOString()}),
  run:async(policy,options)=>{
    Object.assign(verifiedSheetPolicy,policy)
    return verifiedSheetRuntime.run(options)
  },
  finish:async(retryId,outcome)=>{
    const value={retryId,...outcome,finishedAt:new Date().toISOString(),processGuardReset:'scheduled in finally; verify external guards separately',persistedGuardReset:'operator must verify Railway guards OFF'}
    const rows=await verifiedBatchStore('PATCH',`/rest/v1/app_settings?key=eq.${VERIFIED_RETRY_PREFIX+retryId}`,{value})
    if(!Array.isArray(rows)||rows.length!==1||rows[0].value?.retryId!==retryId||rows[0].value?.state!==outcome.state)throw Error('retry result unavailable')
  },
})
// Durable daily authorization is separate from historical one-shot plan hashes.
// Configuration lives only in owner-private app_settings; HTTP cannot enable it.
const verifiedDailyStore=createDailyStore({
  read:verifiedPrivateValue,
  insert:verifiedInsertClaim,
  patch:async(key,previous,value)=>{
    // Bounded revision-token CAS; full reports never enter a request URL.
    const pathname=dailyCasPath(key,previous)
    const rows=await verifiedBatchStore('PATCH',pathname,{value})
    if(!Array.isArray(rows))throw Error('daily compare-and-set unavailable')
    if(rows.length===0)return false
    if(rows.length!==1 || rows[0].key!==key || !isDeepStrictEqual(rows[0].value,value))throw Error('daily compare-and-set read-back mismatch')
    return true
  },
})
const verifiedDaily=createVerifiedDaily({
  env:process.env,
  acquire:()=>{if(verifiedRunBusy)return false;verifiedRunBusy=true;verifiedDailyActive=true;return true},
  release:()=>{verifiedDailyActive=false;verifiedRunBusy=false},
  loadPolicy:verifiedLoadPrivatePolicy,
  loadConfig:()=>verifiedPrivateValue('verified_sheet_daily_authorization'),
  ...verifiedDailyStore,
  run:async(policy,options)=>{
    Object.assign(verifiedSheetPolicy,policy)
    return verifiedSheetRuntime.run(options)
  },
})
app.get('/api/arcsite/verified-sheet-reconcile/daily',async(req,res)=>{
  if(!analystFull(analystAuthorized(req)))return res.status(401).json(err('Unauthorized'))
  try{
    const {day}=phoenixNow()
    const [worker,sweep]=await Promise.all([verifiedPrivateValue(DAILY_WORKER_KEY),verifiedPrivateValue(dailyDayKey(day))])
    res.json({ok:true,guardsEnabled:dailyGuards(process.env),timersEnabled:process.env.ARC_DISABLE_TIMERS!=='1',hourPhoenix:ARC_AUDIT_HOUR,day,worker,sweep})
  }catch{return res.status(503).json(err('daily status unavailable'))}
})

// Preview persists findings only. Each job gets a separate real fresh generation;
// the five-minute TTL and per-field prewrite checks are not extended or relabeled.
app.post('/api/arcsite/verified-sheet-reconcile/retry-preview',async(req,res)=>{
  if(!verifiedTriggerAuthorized(req))return res.status(401).json(err('Unauthorized'))
  if(!retryRequestValid({body:req.body,query:req.query}))return res.status(400).json(err('preview accepts no parameters'))
  if(verifiedRunBusy)return res.status(409).json(err('verified reconciliation already running'))
  const requestId=crypto.randomUUID(),key=VERIFIED_RETRY_PREFIX+'preview_'+requestId
  const operation=verifiedRetry.preview({authorized:true,body:req.body,query:req.query})
  operation.then(async result=>{
    const saved=await verifiedInsertClaim(key,{requestId,state:'finished',finishedAt:new Date().toISOString(),result})
    if(!saved)throw Error('preview receipt collision')
  }).catch(()=>{})
  res.status(202).json({ok:true,started:true,dry:true,requestId,statusPath:`/api/arcsite/verified-sheet-reconcile/retry-preview/${requestId}`})
})
app.get('/api/arcsite/verified-sheet-reconcile/retry-preview/:requestId',async(req,res)=>{
  if(!analystFull(analystAuthorized(req)))return res.status(401).json(err('Unauthorized'))
  if(!/^[a-f0-9-]{36}$/.test(req.params.requestId))return res.status(400).json(err('invalid preview identity'))
  try{
    const value=await verifiedPrivateValue(VERIFIED_RETRY_PREFIX+'preview_'+req.params.requestId)
    res.json(value?{ok:true,...value}:{ok:false,state:'not recorded',meaning:'pending or unavailable; not evidence of completion'})
  }catch{return res.status(503).json(err('preview unavailable'))}
})
app.post('/api/arcsite/verified-sheet-reconcile/retry',async(req,res)=>{
  const result=await verifiedRetry.start({authorized:verifiedTriggerAuthorized(req)===true,body:req.body,query:req.query})
  res.status(result.status).json(result.body)
})
app.get('/api/arcsite/verified-sheet-reconcile/retry/:retryId',async(req,res)=>{
  if(!analystFull(analystAuthorized(req)))return res.status(401).json(err('Unauthorized'))
  if(!/^[a-f0-9]{64}$/.test(req.params.retryId))return res.status(400).json(err('invalid retry identity'))
  try{
    const value=await verifiedPrivateValue(VERIFIED_RETRY_PREFIX+req.params.retryId)
    if(!value)return res.status(404).json(err('retry not found'))
    res.json({ok:true,...value})
  }catch{return res.status(503).json(err('retry status unavailable'))}
})

// The daily contract audit by hand (POST, takes a few minutes; body
// { fix?: false, days_back?: n }) and its last stored result (GET).
app.get('/api/arcsite/contract-audit', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  res.json((await arcContractAuditLast().catch(() => null)) || { ok: false, error: 'no audit has run yet' })
})
// The read-only field audit by hand (POST runs it, GET returns the last result).
app.get('/api/arcsite/field-audit', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  res.json((await arcFieldAuditLast().catch(() => null)) || { ok: false, error: 'no field audit has run yet' })
})
app.post('/api/arcsite/field-audit', (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  if (_fieldAuditRunning) return res.status(409).json(err('field audit already running'))
  // Runs in the background (hundreds of ArcSite lookups outlive a request);
  // GET the same path for the stored result.
  _fieldAuditRunning = true
  arcFieldAudit().catch(() => {}).finally(() => { _fieldAuditRunning = false })
  res.status(202).json({ ok: true, started: true, result: 'GET /api/arcsite/field-audit when finished' })
})
app.post('/api/arcsite/contract-audit', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  let body = {}
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}) } catch {}
  const fix = body.fix !== false && body.fix !== 'false'
  const dry = body.dry === true || body.dry === 'true' || String(req.query.dry || '') === '1'
  const daysBack = Number(body.days_back) > 0 ? Number(body.days_back) : undefined
  const since = /^\d{4}-\d{2}-\d{2}$/.test(String(body.since || '')) ? String(body.since) : (daysBack ? null : undefined)   // an explicit days_back overrides the fixed start
  try { res.json(await arcContractAudit({ fix, dry, daysBack, since })) }
  catch (e) { res.status(200).json({ ok: false, error: e.message || 'audit failed' }) }
})

// Run the value-reconcile sweep on demand (same auth as the feed). Returns a
// summary of what it scanned, confirmed and reprocessed — no body needed.
app.post('/api/arcsite/value-sweep', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  try { res.json(await arcValueSweep()) }
  catch (e) { res.status(200).json({ ok: false, error: e.message }) }
})
// Read-only audit of opportunities sharing a Project ID (same auth as the feed).
app.post('/api/arcsite/duplicate-opps', async (req, res) => {
  if (!ingestAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  try { res.json(await arcDuplicateOppScan()) }
  catch (e) { res.status(200).json({ ok: false, error: e.message }) }
})

// ── API keys for outside services, managed from Admin → Settings ─────────
// Admin-verified, service-role only. The browser never reads `api_keys`
// directly — it cannot: RLS is on with no policies (migration 065).
// ACCESS LEVELS ARE A CLOSED SET; LABELS ARE FREE TEXT. The first version of
// this keyed everything on a fixed name ('grok' | 'jarvis' | 'dashboard') and
// let the auth gate read access off that name, so the name WAS the permission
// and there could only be one key per consumer. Keaton asked for the ordinary
// shape — name it yourself, paste the key — which requires the two to come
// apart: `access` is checked, `label` is only ever displayed.
const API_KEY_ACCESS = { full: 'Full access', dashboard: 'Dashboard only' }
// The three fixed ENV keys. They still authorize, still win over the table,
// and are listed here read-only so an admin can SEE them — otherwise a key
// nobody can find in this panel keeps working and looks like a bug. A
// Railway variable has nowhere to put an access level, so for these the name
// still carries it; that is why ANALYST_FULL exists alongside the row check.
const apiKeyEnvRows = () => [
  { slot: 'jarvis', label: 'Jarvis', access: 'full', token: ANALYST_API_KEY },
  { slot: 'grok', label: 'Grok', access: 'full', token: GROK_API_KEY },
  { slot: 'dashboard', label: 'Dashboard', access: 'dashboard', token: DASHBOARD_READ_KEY },
].filter(k => k.token).map(k => ({ slot: k.slot, label: k.label, access: k.access, access_label: API_KEY_ACCESS[k.access], tail: String(k.token).slice(-4) }))
// Migration 065 creates `api_keys`. Until it is run the table is simply absent,
// and PostgREST says so in several wordings depending on version (42P01 from
// Postgres, PGRST205 from the schema cache). Detecting it is what lets the
// panel name the setup step instead of showing an admin a raw database error
// that reads like a bug in the site.
const API_KEY_NO_TABLE = /42P01|PGRST205|does not exist|schema cache/i
const API_KEY_SETUP_MSG = 'The api_keys table does not exist yet — run supabase/migrations/065_api_keys.sql in Supabase Studio, then reload this page.'
// What the LIST may say about a key: never the secret. `reveal` is its own
// action so that handing the token back is a deliberate, separately audited
// step rather than something a status poll quietly includes.
const apiKeyPublic = r => ({
  id: r.id,
  label: r.label || 'Unnamed key',
  access: r.access === 'dashboard' ? 'dashboard' : 'full',
  access_label: API_KEY_ACCESS[r.access === 'dashboard' ? 'dashboard' : 'full'],
  created_at: r.created_at || null,
  last_used_at: r.last_used_at || null,
  note: r.note || null,
  tail: r.token ? String(r.token).slice(-4) : null,   // enough to tell two keys apart
})
async function handleApiKeys(rawBody) {
  if (!SUPABASE_URL || !SERVICE_KEY) return err('Not configured — the site needs SUPABASE_SERVICE_KEY on its Railway service.')
  let body
  try { body = JSON.parse(rawBody || '{}') } catch { return err('Bad request body.') }
  const gate = await adminCaller(body.token)
  if (!gate.ok) return err(gate.error)

  const action = String(body.action || 'list')
  const id = String(body.id || '').trim()
  const findRow = () => (_apiKeys.rows || []).find(r => String(r.id) === id)

  if (action === 'list') {
    await loadApiKeys()
    // `setup_needed` is the difference between "nothing configured yet" and
    // "the table this feature needs is missing".
    const setupNeeded = API_KEY_NO_TABLE.test(String(_apiKeys.error || ''))
    return {
      ok: true,
      keys: (_apiKeys.rows || []).map(apiKeyPublic),
      env_keys: apiKeyEnvRows(),
      access_levels: API_KEY_ACCESS,
      setup_needed: setupNeeded,
      setup_message: setupNeeded ? API_KEY_SETUP_MSG : null,
    }
  }

  if (action === 'generate') {
    // A NAME IS REQUIRED. Several keys can hold the same access level now, so
    // the label is the only thing telling them apart on screen and in
    // `last_used_at` — an unnamed one makes "which of these is Grok?"
    // unanswerable, and the answer matters when revoking.
    const label = String(body.label || '').trim().replace(/\s+/g, ' ').slice(0, 60)
    if (!label) return err('Give the key a name, so you can tell it apart later.')
    const access = String(body.access || 'full')
    if (!(access in API_KEY_ACCESS)) return err(`Unknown access level: ${body.access}`)
    // 32 random bytes, hex. Long enough that guessing is not a threat, and
    // URL-safe because it can ride in an MCP connector URL.
    const token = crypto.randomBytes(32).toString('hex')
    // The id is minted HERE rather than left to the column default, so the
    // in-process cache, `last_used_at` and revoke all have it without a
    // round trip.
    const row = { id: crypto.randomUUID(), label, token, access, created_at: new Date().toISOString(), created_by: gate.profile.id || null, note: String(body.note || '').slice(0, 200) || null, last_used_at: null }
    // A plain insert: every generate is a NEW key. It no longer upserts over
    // a fixed name, which is what made keys mutually exclusive.
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/api_keys`, {
      method: 'POST', headers: { ...jsonHeaders, Prefer: 'return=minimal' },
      body: JSON.stringify(row),
    })
    if (!resp.ok) { const t = await resp.text(); return err(API_KEY_NO_TABLE.test(t) ? API_KEY_SETUP_MSG : `Could not save the key: ${t}`) }
    // Update the in-process map NOW so the new key works on the very next
    // request instead of after the cache TTL.
    _apiKeys.byToken.set(token, row)
    _apiKeys.rows = [...(_apiKeys.rows || []), row]
    // Returned ONCE here, and by `reveal` — never by `list`.
    return { ok: true, id: row.id, label, access, token, created_at: row.created_at }
  }

  if (action === 'reveal') {
    await loadApiKeys()
    const row = findRow()
    if (!row) return err('That key no longer exists — reload the page.')
    return { ok: true, id: row.id, label: row.label, access: row.access, token: row.token, created_at: row.created_at || null }
  }

  if (action === 'revoke') {
    await loadApiKeys()
    const row = findRow()
    // Resolved BEFORE the delete so the response can name what went, and so a
    // stale id from an open tab is refused rather than silently doing nothing.
    if (!row) return err('That key no longer exists — reload the page.')
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/api_keys?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { ...jsonHeaders, Prefer: 'return=minimal' } })
    if (!resp.ok) { const t = await resp.text(); return err(API_KEY_NO_TABLE.test(t) ? API_KEY_SETUP_MSG : `Could not revoke: ${t}`) }
    if (row.token) _apiKeys.byToken.delete(String(row.token))
    _apiKeys.rows = (_apiKeys.rows || []).filter(r => String(r.id) !== id)
    return { ok: true, id, label: row.label }
  }
  return err(`Unknown action: ${action}`)
}
app.post('/api/admin/api-keys', async (req, res) => {
  try { res.json(await handleApiKeys(req.body)) }
  catch (e) { res.json(err(e.message || 'Server error')) }
})

app.post('/api/user-admin', async (req, res) => {
  try { res.json(await handleUserAdmin(req.body)) }
  catch (e) { res.json(err(e.message || 'Server error')) }
})

// ── Deal audit (admin/Keaton — verified inside each handler) ────────────────
app.post('/api/audit/deal', async (req, res) => {
  try { res.json(await handleAuditDeal(req.body)) }
  catch (e) { res.json(err(e.message || 'Audit failed')) }
})
app.post('/api/audit/queue', async (req, res) => {
  try { res.json(await handleAuditQueue(req.body)) }
  catch (e) { res.json(err(e.message || 'Audit failed')) }
})
app.post('/api/audit/check', async (req, res) => {
  try { res.json(await handleAuditCheck(req.body)) }
  catch (e) { res.json(err(e.message || 'Audit failed')) }
})
app.post('/api/audit/ghl-fill', async (req, res) => {
  try { res.json(await handleGhlFill(req.body)) }
  catch (e) { res.json(err(e.message || 'Fill failed')) }
})
app.post('/api/audit/ghl-fields', async (req, res) => {
  try { res.json(await handleGhlFields(req.body)) }
  catch (e) { res.json(err(e.message || 'Request failed')) }
})

// ── Scheduled team moves (migration 058) ───────────────────────────────────
// A move dated ahead changes nothing until its day, so SOMETHING has to
// perform it on that day. This is that something: the site server is always
// running, so it needs no cron and no Apps Script (which would mean a manual
// paste to deploy).
//
// Admin → People also sweeps on load, deliberately — either path alone is a
// single point of failure, and apply_due_team_moves() is idempotent, so
// running both costs nothing. 15 minutes is plenty of resolution for a change
// whose granularity is a calendar day.
//
// Repeated identical failures are logged ONCE. Before the migration has been
// run this call 404s, and a line every 15 minutes forever would bury the logs
// that matter.
const TEAM_MOVE_SWEEP_MS = 15 * 60 * 1000
let _lastMoveSweepError = null
async function teamMoveSweep() {
  if (!SUPABASE_URL || !SERVICE_KEY) return
  try {
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/apply_due_team_moves`, {
      method: 'POST', headers: jsonHeaders, body: '{}',
    })
    const text = await resp.text()
    if (!resp.ok) throw new Error(`${resp.status}: ${text.slice(0, 200)}`)
    _lastMoveSweepError = null
    let applied = 0
    try { applied = Number(JSON.parse(text)?.applied || 0) } catch { /* empty body = nothing due */ }
    if (applied) console.log(`[team-moves] applied ${applied} scheduled move(s)`)
  } catch (e) {
    const msg = e.message || String(e)
    if (msg !== _lastMoveSweepError) {
      _lastMoveSweepError = msg
      console.warn(`[team-moves] sweep failed (will keep retrying quietly): ${msg}`)
    }
  }
}
// A short delay at boot so a deploy isn't racing the database coming up.
// ARC_DISABLE_TIMERS=1 runs the API without any background automation (local test instance).
// ── End-of-day alignment check (Garrison, Nov 13 2026) ──────────────────────
// 9 pm Phoenix, once a day: compare every in-scope job across the AI Sheet, GHL,
// the install calendar and the commission site (name, phone, address, price,
// install date, setter/closer, contract PDF; never commission) plus the day's
// blocked sales, calendar jobs still on a website lead, unsent sale texts and a
// stuck daily worker. READ-ONLY apart from storing the report. Texts Garrison
// only when there is something to say (EOD_CHECK_SMS=0 silences it); repeats
// from previous days are carried, not re-announced.
const EOD_CHECK_HOUR = Number(process.env.EOD_CHECK_HOUR || 21)
const EOD_CHECK_SMS = process.env.EOD_CHECK_SMS !== '0'   // on by default (Garrison asked for the text); EOD_CHECK_SMS=0 silences it
const EOD_CHECK_CONTACT_ID = (process.env.EOD_CHECK_CONTACT_ID || 'tyHlLNS6nuB1BdQRe1hH').trim()   // Garrison
const EOD_KEY = day => `eod_check_${day}`, EOD_LAST_KEY = 'eod_check_last'
// Jobs Garrison has reviewed and chosen to leave (Nov 13 2026). `kinds` limits the
// ignore to those findings; no kinds = ignore the job entirely. EOD_CHECK_IGNORE
// (JSON array) replaces this list without a deploy.
const EOD_IGNORE_DEFAULT = [
  { match: 'Anna Lee' },
  { match: 'Rene Sanchez' },
  { match: 'Robert Durwood', kinds: ['name'] },
]
const eodIgnoreList = () => { try { const v = JSON.parse(process.env.EOD_CHECK_IGNORE || 'null'); if (Array.isArray(v)) return v } catch { /* fall through */ } return EOD_IGNORE_DEFAULT }
const eodRead = async key => { const r = await arcSetting(key); return r.ok ? r.value : null }
async function eodCollect(day) {
  // Use the hourly analyst bundle (one consistent read of every source); refresh it if it is older than 70 minutes.
  let d = _analyst.data
  if (!d || Date.now() - Date.parse(d.built_at || 0) > 70 * 60_000) { try { await analystBuild() } catch { /* fall back to whatever we have */ } d = _analyst.data }
  if (!d) throw new Error('analyst bundle unavailable')
  const g = ghlOf(d)
  const srcErr = k => { const m = (d.sources || {})[k]; return m && m.status && m.status !== 'ok' ? m.status : null }
  const sourceErrors = { sheet: srcErr('sheet'), ghl: srcErr('ghl'), calendar: srcErr('calendar_full') || srcErr('calendar_jobs'), site: srcErr('site') }
  let sheet = d.sheet
  // The Google Sheets per-minute quota (429) sometimes catches the hourly bundle
  // read. The end-of-day check is the one reader that can wait: one retry after
  // the quota window resets, direct from the Sheet, before reporting it unavailable.
  if (sourceErrors.sheet) {
    await new Promise(r => setTimeout(r, 65_000))
    try { sheet = await readInstallSheet(); sourceErrors.sheet = null } catch (e) { sourceErrors.sheet = `${sourceErrors.sheet}; retry failed: ${String(e.message || e).slice(0, 80)}` }
  }
  const sheetJobs = (sheet && sheet.jobs) || { headers: [], rows: [] }, sheetSchedule = (sheet && sheet.schedule) || { headers: [], rows: [] }
  // The analyst export carries no contract files; the jobs export does (with
  // byte sizes). Merge them so the contract checks below see every job's files.
  const calendarJobs = (d.calendar_full && d.calendar_full.jobs) || listOf(d.calendar_jobs)
  const filesByJob = new Map(listOf(d.calendar_jobs).filter(j => j && j.jobNumber && Array.isArray(j.contracts)).map(j => [j.jobNumber, j.contracts]))
  for (const j of calendarJobs) if (j && !Array.isArray(j.contracts) && filesByJob.has(j.jobNumber)) j.contracts = filesByJob.get(j.jobNumber)
  const siteDeals = (d.site && d.site.deals) || []
  // alert states for today's approved projects (exact-key reads only)
  const apprH = sheetJobs.headers.find(h => /approved\s*date/i.test(h)), pidH = sheetJobs.headers.find(h => /project\s*id/i.test(h))
  const todayPids = apprH && pidH ? [...new Set(sheetJobs.rows.filter(r => String(r[apprH] || '').slice(0, 10) === day).map(r => String(r[pidH] || '').trim()).filter(Boolean))].slice(0, 50) : []
  const alertStates = {}
  for (const pid of todayPids) { const v = await eodRead(`arcsite_sale_alert_${pid}`); if (v && v.state) alertStates[pid] = v.state }
  // Previous report for repeat-tracking: the last stored one from an EARLIER day
  // (a same-day re-run must not make yesterday's open items look new or old).
  const [worker, contractAudit, last, installSync] = await Promise.all([eodRead(DAILY_WORKER_KEY), eodRead(ARC_AUDIT_KEY), eodRead(EOD_LAST_KEY), eodRead(ARC_IDS_KEY)])
  // Jobs the install-date sync HOLDS because two open opportunities share the
  // Project ID — released by hand only (per Garrison), so they stay on the list.
  const heldDuplicates = ((installSync && installSync.holds) || []).filter(h => /share this Project ID/i.test(String(h.hold || h.reason || ''))).map(h => ({ project_id: h.project_id, customer: h.customer, opp: h.opportunity_id }))
  let previous = last && last.day && last.day < day ? last : null
  if (!previous && last && last.day === day && last.previous_day) previous = await eodRead(EOD_KEY(last.previous_day))
  // The end-of-day check covers the same jobs the daily contract audit does:
  // ARC_AUDIT_SINCE (2026-10-01, per Garrison) when set, else the lib's own
  // default. Before Nov 20 2026 the check had its own start (Oct 13, the day the
  // sync/backfill work began), so Oct 1–12 sales were audited but never texted.
  return { day, scopeSince: ARC_AUDIT_SINCE || undefined, sheetJobs, sheetSchedule, ghl: { opportunities: g.opportunities || [], contacts: g.contacts || {} }, calendarJobs, siteDeals, heldDuplicates, events: _eodEvents.filter(e => String(e.at).slice(0, 10) === day), alertStates, worker, contractAudit, previous, sourceErrors, ignore: eodIgnoreList(), bundle_built_at: d.built_at }
}
let _eodRunning = false
async function eodRun({ dry = false } = {}) {
  if (_eodRunning) return { ok: false, error: 'already running' }
  _eodRunning = true
  try {
    const { day } = phoenixNow()
    const input = await eodCollect(day)
    const report = buildEodReport(input)
    report.bundle_built_at = input.bundle_built_at
    report.previous_day = input.previous ? input.previous.day : null
    const text = eodSmsText(report)
    report.sms = { enabled: EOD_CHECK_SMS, would_send: !!text, text, sent: false, dry }
    const logLine = () => console.log(`[eod] day=${report.day} ${dry ? 'mode=DRY-RUN' : 'mode=live'} checked=${report.checked} skipped_completed=${report.skipped_completed} issues=${report.issue_count} new=${report.new_count} carried=${report.carried_count} kinds=${JSON.stringify(report.counts || {})} sms=${dry ? 'not sent (dry)' : report.sms.sent ? 'sent' : (text ? (report.sms.error ? `failed: ${report.sms.error}` : 'not sent') : 'nothing to say')}`)
    if (!dry) {
      if (text && EOD_CHECK_SMS && GHL_SMS_TOKEN && EOD_CHECK_CONTACT_ID) {
        try { const body = await ghlSendSms(EOD_CHECK_CONTACT_ID, text); report.sms.sent = messageIdentifiers(body).length > 0; report.sms.message_ids = messageIdentifiers(body) }
        catch (e) { report.sms.error = String(e.message || e).slice(0, 160) }
      }
      const stored = report
      await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: EOD_KEY(day), value: stored }, 'resolution=merge-duplicates').catch(() => {})
      await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: EOD_LAST_KEY, value: stored }, 'resolution=merge-duplicates').catch(() => {})
    }
    logLine()
    for (const i of (report.issues || []).filter(i => i.new !== false)) console.log(`[eod] NEW ${i.kind} ${i.customer || i.job || i.project_id || ''}${i.job && i.customer ? ` (${i.job})` : ''}: ${String(i.detail || '').slice(0, 200)}`)
    return report
  } finally { _eodRunning = false }
}
async function eodTick() {
  const { day, hour } = phoenixNow()
  if (hour !== EOD_CHECK_HOUR) return
  const last = await eodRead(EOD_LAST_KEY)
  if (last && last.day === day) return
  await eodRun().catch(() => {})
}
// Jarvis / Garrison read view. ?day=YYYY-MM-DD for a stored day; ?preview=1 computes a fresh report now without storing or texting.
analystRoute('/api/analyst/eod', null, async (d, req) => {
  if (String(req.query.preview || '') === '1') { const r = await eodRun({ dry: true }); return arcViews.runView(arcViews.read(r), 'eod', { offset: req.query.offset, limit: req.query.limit }) }
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || '')) ? String(req.query.day) : null
  const stored = await arcSetting(day ? EOD_KEY(day) : EOD_LAST_KEY)
  return arcViews.runView(stored, 'eod', { offset: req.query.offset, limit: req.query.limit })
}, { jarvisOnly: true })

// ── Overdue-balance alert (Garrison, Nov 23 2026) ───────────────────────────
// Every morning at OVERDUE_ALERT_HOUR (Phoenix), read the office's "Turf Time
// Check List" sheet and text Tanner — through GHL, as a PDF — every job that has
// just reached OVERDUE_DAYS (45) days since install with money still due, with
// the customer's address, phone, install date and PM. A job TRIGGERS a text only
// once (`overdue_alert_sent`), but each text carries the FULL list of jobs still
// overdue with the new ones marked (Nov 30 2026); paying a job off drops it. Rules live in
// lib/overdue-jobs.mjs. OVERDUE_ALERTS=0 switches the whole thing off.
const OVERDUE_ALERTS_ON = process.env.OVERDUE_ALERTS !== '0'
const OVERDUE_ALERT_HOUR = Number(process.env.OVERDUE_ALERT_HOUR || 8)
const OVERDUE_ALERT_CONTACTS = (process.env.OVERDUE_ALERT_CONTACT_IDS || 'OjhxskL9Tc6kE6wXPcFU')   // Tanner Arnett
  .split(',').map(s => s.trim()).filter(Boolean)
const CHECKLIST_SHEET_ID = (process.env.CHECKLIST_SHEET_ID || '1GtQuM1FGlrVrRd23TztWlHQc0FDdyrXLULpWN1y30Ho').trim()
const OVERDUE_SENT_KEY = 'overdue_alert_sent', OVERDUE_LAST_KEY = 'overdue_alert_last'

async function readChecklistJobs() {
  const token = await googleAccessToken()
  const meta = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${CHECKLIST_SHEET_ID}?fields=sheets.properties.title`, { headers: { Authorization: `Bearer ${token}` } })
  if (!meta.ok) throw new Error(`Check List read failed (${meta.status}): ${(await meta.text()).slice(0, 160)}`)
  const sinceMonth = overdue.SINCE.slice(0, 7)
  const tabs = ((await meta.json()).sheets || []).map(s => s.properties.title).map(t => ({ t, m: overdue.tabMonth(t) })).filter(x => x.m && x.m >= sinceMonth)
  if (!tabs.length) return { jobs: [], tabs: [] }
  const qs = tabs.map(x => `ranges=${encodeURIComponent(`'${x.t.replace(/'/g, "''")}'`)}`).join('&')
  const resp = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${CHECKLIST_SHEET_ID}/values:batchGet?${qs}&majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`, { headers: { Authorization: `Bearer ${token}` } })
  if (!resp.ok) throw new Error(`Check List read failed (${resp.status}): ${(await resp.text()).slice(0, 160)}`)
  const vrs = (await resp.json()).valueRanges || []
  const jobs = []
  vrs.forEach((vr, i) => jobs.push(...overdue.parseTab(vr.values || [], tabs[i].m)))
  return { jobs, tabs: tabs.map(x => x.t) }
}

async function ghlUploadPdf(buf, name) {
  const form = new FormData()
  form.append('file', new Blob([buf], { type: 'application/pdf' }), name)
  form.append('hosted', 'false'); form.append('name', name); form.append('locationId', GHL_LOCATION_ID)
  const resp = await fetch(`${GHL_BASE}/medias/upload-file`, { method: 'POST', headers: ghlHeaders(GHL_MEDIA_TOKEN), body: form })
  if (!resp.ok) throw new Error(`medias upload ${resp.status}: ${(await resp.text()).slice(0, 120)}`)
  const j = await resp.json()
  const url = j.url || j.fileUrl || (j.file && j.file.url) || null
  if (!url) throw new Error('medias upload returned no url')
  return url
}

let _overdueRunning = false
// mode: 'live' sends and records; 'dry' computes only; 'mark' records the current
// list as already sent WITHOUT texting (used once, for the list sent by hand).
async function overdueRun({ mode = 'live' } = {}) {
  if (_overdueRunning) return { ok: false, error: 'already running' }
  _overdueRunning = true
  try {
    const { day } = phoenixNow()
    const [{ jobs, tabs }, cal, sheet, sentRead] = await Promise.all([
      readChecklistJobs(),
      calendarExport('/api/export/jobs').catch(() => null),
      readInstallSheet().catch(() => null),
      arcSetting(OVERDUE_SENT_KEY),
    ])
    if (!sentRead.ok) throw new Error('could not read the sent list — not texting, to avoid repeats')
    const sent = (sentRead.value && sentRead.value.jobs) || {}
    const calJobs = (cal && cal.jobs) || []
    const rows = overdue.overdueJobs(jobs, day).map(j => ({ ...j, contact: overdue.contactFor(j, calJobs, sheet && sheet.jobs ? sheet.jobs.rows : []) }))
    const fresh = rows.filter(r => !sent[r.key])
    const report = { day, mode, tabs, checked: jobs.length, overdue: rows.length, new: fresh.length, calendar: !!cal, jobs: fresh.map(r => ({ key: r.key, client: r.client, name: r.contact.name, date: r.date, days: r.days, due: r.due, pm: r.contact.pm || null, matched: r.contact.matched })), sms: { sent: 0, to: OVERDUE_ALERT_CONTACTS.length } }
    if (mode !== 'dry' && fresh.length) {
      if (mode === 'live') {
        if (!GHL_SMS_TOKEN || !OVERDUE_ALERT_CONTACTS.length) throw new Error('GHL_SMS_TOKEN or the recipient is not set')
        // A new job TRIGGERS the text, but the text carries the WHOLE list (every
        // job still 45+ days unpaid, the new ones marked) — Garrison, Nov 30 2026.
        const newKeys = new Set(fresh.map(r => r.key))
        const pdf = await overdue.buildPdf(rows, day, { title: `All unpaid jobs: ${overdue.OVERDUE_DAYS}+ days since install`, newKeys })
        const url = await ghlUploadPdf(pdf, `All unpaid jobs ${overdue.OVERDUE_DAYS}+ days - ${day}.pdf`)
        const text = overdue.smsText(rows, day, { newKeys })
        for (const cid of OVERDUE_ALERT_CONTACTS) {
          try {
            const resp = await fetch(`${GHL_BASE}/conversations/messages`, { method: 'POST', headers: { ...ghlHeaders(GHL_SMS_TOKEN), 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'SMS', contactId: cid, message: text, attachments: [url] }) })
            if (!resp.ok) throw new Error(`GHL SMS ${resp.status}: ${(await resp.text()).slice(0, 120)}`)
            report.sms.sent++
          } catch (e) { report.sms.error = String(e.message || e).slice(0, 160) }
        }
        // Only a delivered text marks the jobs; a failed send retries tomorrow.
        if (!report.sms.sent) throw new Error(`text not sent: ${report.sms.error || 'unknown'}`)
      }
      const at = new Date().toISOString()
      for (const r of fresh) sent[r.key] = { at, due: r.due, how: mode }
      await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: OVERDUE_SENT_KEY, value: { jobs: sent } }, 'resolution=merge-duplicates')
    }
    if (mode !== 'dry') await restWrite('POST', `/rest/v1/app_settings?on_conflict=key`, { key: OVERDUE_LAST_KEY, value: report }, 'resolution=merge-duplicates').catch(() => {})
    console.log(`[overdue] day=${day} mode=${mode} overdue=${rows.length} new=${fresh.length} sms_sent=${report.sms.sent}${report.sms.error ? ` error=${report.sms.error}` : ''}`)
    return { ok: true, ...report }
  } finally { _overdueRunning = false }
}
async function overdueTick() {
  if (!OVERDUE_ALERTS_ON) return
  const { day, hour } = phoenixNow()
  if (hour !== OVERDUE_ALERT_HOUR) return
  const last = await arcSetting(OVERDUE_LAST_KEY)
  if (!last.ok || (last.value && last.value.day === day && last.value.mode === 'live')) return
  await overdueRun().catch(e => console.log(`[overdue] failed: ${String(e.message || e).slice(0, 200)}`))
}
// Preview (never texts) for Jarvis / the dashboard key.
analystRoute('/api/analyst/overdue', null, async () => overdueRun({ mode: 'dry' }))
// Manual trigger, owner's write secret only: { mode: 'live' | 'dry' | 'mark' }.
app.post('/api/alerts/overdue/run', async (req, res) => {
  if (!verifiedTriggerAuthorized(req)) return res.status(401).json(err('Unauthorized'))
  // Bodies arrive as TEXT (app.use(express.text({ type: '*/*' }))), never parsed.
  let body = {}
  try { body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}) } catch { return res.status(400).json(err('Bad JSON body.')) }
  const mode = ['live', 'dry', 'mark'].includes(body && body.mode) ? body.mode : 'dry'
  try { res.json(await overdueRun({ mode })) } catch (e) { res.status(500).json(err(String(e.message || e))) }
})

const TIMERS_ON = process.env.ARC_DISABLE_TIMERS !== '1'
if (TIMERS_ON) setInterval(() => overdueTick().catch(() => {}), 15 * 60_000).unref?.()
if (TIMERS_ON) setTimeout(teamMoveSweep, 20_000).unref?.()
if (TIMERS_ON) setInterval(teamMoveSweep, TEAM_MOVE_SWEEP_MS).unref?.()

// Durable ArcSite→GHL field reconciliation (setter/closer/payment/install/money)
// for sales whose deal/calendar data landed after the webhook. Every 5 min.
if (TIMERS_ON) setTimeout(() => arcPendingReconcile().catch(() => {}), 30_000).unref?.()
if (TIMERS_ON) setInterval(() => arcPendingReconcile().catch(() => {}), 5 * 60_000).unref?.()

// Catch committed proposals ArcSite never delivered a webhook for — missed
// change-order totals and missed sales. Every 10 min (cheap: only changed/new
// approvals hit GHL, the rest skip via the confirmed-total map).
if (TIMERS_ON) setTimeout(() => arcValueSweep().catch(() => {}), 90_000).unref?.()
if (TIMERS_ON) setInterval(() => arcValueSweep().catch(() => {}), 10 * 60_000).unref?.()
if (TIMERS_ON) setTimeout(() => arcPdfPendingTick().catch(() => {}), 120_000).unref?.()
if (TIMERS_ON) setInterval(() => arcPdfPendingTick().catch(() => {}), 10 * 60_000).unref?.()

// The daily FULL contract audit — every opp installing recently or in the
// future, checked against ArcSite's signed contracts. The tick runs every 15
// min and does the work once, in the ARC_AUDIT_HOUR hour (Phoenix).
if (TIMERS_ON) setInterval(() => arcContractAuditTick().catch(() => {}), 15 * 60_000).unref?.()
// The READ-ONLY field audit (every mapped field, every job) runs once a day in
// the same hour, after the repair pass, and stores its findings. It never writes.
if (TIMERS_ON) setInterval(() => arcFieldAuditTick().catch(() => {}), 15 * 60_000).unref?.()
if (TIMERS_ON) setInterval(() => eodTick().catch(() => {}), 10 * 60_000).unref?.()
// New schedule OFF unless explicitly activated after dry-run/manifest review.
if (TIMERS_ON && process.env.ARC_VERIFIED_SHEET_AUTO === '1') setInterval(() => verifiedSheetTick().catch(() => {}), 5 * 60_000).unref?.()

// The analyst feed's pre-built bundle: first build 3 min after boot, then
// every ANALYST_TTL_MIN. Only when the bot's key is configured.
if (ANALYST_API_KEY) {
  setTimeout(() => analystBuild().catch(() => {}), 3 * 60_000).unref?.()
  setInterval(() => analystBuild().catch(() => {}), ANALYST_TTL_MS).unref?.()
}

app.use(express.static(dist))
// SPA fallback — every non-file route serves the app shell.
app.use((req, res) => res.sendFile(path.join(dist, 'index.html')))

export function resetArcSaleMemoryForTests() {
  if (process.env.ARC_SALE_TEST !== '1') return
  _arcSeen.clear()
  _arcAlerted.clear()
  _arcOppScanCache = { at: 0, scan: null }
  _sheetCache = { at: 0, data: null }
  _sheetInflight = null
  _arcEnrich.clear()
  _arcScanHealth = { failingSince: null, reason: null, alerted: false }
}
const arcScanHealthForTests = () => ({ ..._arcScanHealth })
const readInstallSheetForTests = opts => readInstallSheet(opts)
const arcPendingReconcileForTests = () => arcPendingReconcile()
const arcApplyChangeOrderForTests = ({ projectId, opp, customer, signed, newTotal }) => arcApplyChangeOrder(projectId, { opp, contactId: opp.contactId || null, customer, signed, newTotal, via: 'test' })
const arcAuditCapForDayForTests = day => arcAuditCapForDay(day, Number(process.env.ARC_AUDIT_MAX_FIX || 60))
export { arcsiteToGhl, arcValueSweep, arcContractAudit, sendSaleAlert, resetArcCalendarLedgerForTests, eodRun, arcApplyChangeOrderForTests, arcAuditCapForDayForTests, ghlUpdateOpp as ghlUpdateOppForTests, readInstallSheetForTests, arcPendingReconcileForTests, arcScanOutageCheck, arcScanHealthForTests }

const port = process.env.PORT || 3000
if (process.env.ARC_NO_LISTEN !== '1') {
  app.listen(port, () => console.log(`Turf Time dashboard on :${port} (user admin ${SERVICE_KEY ? 'ready' : 'NOT configured'})`))
}

