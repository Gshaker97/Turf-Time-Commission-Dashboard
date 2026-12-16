#!/usr/bin/env node
// Re-match appointment setters/closers, and mark appointments RepCard has
// deleted as ignored. Idempotent. NOT run on deploy, NOT imported by
// server.js, and it writes nothing unless you pass --apply.
//
// Dry run (prints the plan, changes nothing):
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/backfill-repcard-leads.mjs
//
// Apply the plan:
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/backfill-repcard-leads.mjs --apply
//
// Also ignore specific RepCard appointment ids that are gone from RepCard
// but whose stored payload never said "deleted". The file is a JSON array
// of external ids, or { "ids": [...] }. This does NOT infer deletion from
// absence — a partial export would ignore live rows. Likely duplicates are
// never ignored by this script.
//   node scripts/backfill-repcard-leads.mjs --deleted-ids ./deleted-ids.json
//   node scripts/backfill-repcard-leads.mjs --deleted-ids ./deleted-ids.json --apply
//
// What --apply writes:
//   • setter_id / closer_id, only where that column is null and the row is
//     not pinned. An id already stored is left alone.
//   • leads.ignored = true, where the stored payload says deleted or the
//     id is in --deleted-ids. Never clears ignored.
//   • app_settings.repcard_user_ids, merging any RepCard user id that
//     matched a profile by email or name, so the next webhook can match
//     on user id. Pass --no-save-user-ids to skip that.
//
// Aliases live in app_settings.roster_aliases, a JSON array of
// { "alias": "Zackary Fisher", "name": "Zack Fisher" } or
// { "user_id": "123", "profile_id": "<uuid>" }. The script reads them.
// It does not create or edit profiles.

import { readFileSync } from 'node:fs'
import { buildRosterIndex } from '../src/utils/rosterMatch.js'
import { planLeadBackfill } from '../src/utils/leadBackfill.js'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const saveUserIds = !args.includes('--no-save-user-ids')
const idsFlag = args.indexOf('--deleted-ids')
const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ''

function fail(msg) {
  console.error(msg)
  process.exit(1)
}

function loadDeletedIds() {
  if (idsFlag < 0) return null
  const path = args[idsFlag + 1]
  if (!path) fail('--deleted-ids needs a JSON file')
  const parsed = JSON.parse(readFileSync(path, 'utf8'))
  const list = Array.isArray(parsed) ? parsed : parsed?.ids
  if (!Array.isArray(list)) fail('--deleted-ids file must be a JSON array or { "ids": [] }')
  return new Set(list.map(x => String(x)))
}

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const resp = await fetch(SUPABASE_URL + path, {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!resp.ok) fail(`${method} ${path} → ${resp.status} ${(await resp.text()).slice(0, 300)}`)
  if (resp.status === 204) return null
  const text = await resp.text()
  return text ? JSON.parse(text) : null
}

async function restAll(path) {
  const rows = []
  for (let offset = 0; ; ) {
    const page = await rest(`${path}${path.includes('?') ? '&' : '?'}limit=1000&offset=${offset}`)
    if (!Array.isArray(page) || !page.length) break
    rows.push(...page)
    if (page.length < 1000) break
    offset += page.length
  }
  return rows
}

async function main() {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    fail('Set SUPABASE_URL and SUPABASE_SERVICE_KEY. Nothing was written.')
  }
  const deletedIds = loadDeletedIds()
  const [profs, settings, leads] = await Promise.all([
    restAll('/rest/v1/profiles?select=id,name,email'),
    restAll('/rest/v1/app_settings?select=key,value&key=in.(roster_aliases,repcard_user_ids)'),
    restAll('/rest/v1/leads?select=id,source,external_id,setter_id,closer_id,setter_name,closer_name,pinned,ignored,raw'),
  ])
  const byKey = Object.fromEntries((settings || []).map(r => [r.key, r.value]))
  const index = buildRosterIndex(profs, {
    aliases: Array.isArray(byKey.roster_aliases) ? byKey.roster_aliases : [],
    userIds: byKey.repcard_user_ids && typeof byKey.repcard_user_ids === 'object' ? byKey.repcard_user_ids : {},
  })
  const plan = planLeadBackfill(leads, index, { deletedIds })
  const fillSetter = plan.patches.filter(p => p.patch.setter_id).length
  const fillCloser = plan.patches.filter(p => p.patch.closer_id).length
  const markIgnored = plan.patches.filter(p => p.patch.ignored).length
  const learned = Object.keys(plan.learnedUserIds).length
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${leads.length} appointments`)
  console.log(`  fill setter_id: ${fillSetter}`)
  console.log(`  fill closer_id: ${fillCloser}`)
  console.log(`  mark ignored (deleted in RepCard): ${markIgnored}`)
  console.log(`  RepCard user ids learned: ${learned}${saveUserIds ? '' : ' (not saved)'}`)
  if (!apply) {
    console.log('Nothing written. Re-run with --apply to write this plan.')
    return
  }
  for (const row of plan.patches) {
    await rest(`/rest/v1/leads?id=eq.${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      body: row.patch,
      prefer: 'return=minimal',
    })
  }
  if (saveUserIds && learned) {
    const merged = { ...(byKey.repcard_user_ids || {}), ...plan.learnedUserIds }
    await rest('/rest/v1/app_settings?on_conflict=key', {
      method: 'POST',
      body: [{ key: 'repcard_user_ids', value: merged }],
      prefer: 'resolution=merge-duplicates,return=minimal',
    })
  }
  console.log('Wrote the plan. Running it again should change nothing.')
}

main().catch(e => fail(e.stack || e.message))
