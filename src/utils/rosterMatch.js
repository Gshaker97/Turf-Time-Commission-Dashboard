// ============================================================
// Match a CRM person to a roster profile. ONE rule, shared by the
// appointment ingest, the CSV importer, and the manual backfill.
//
// Order, first hit wins:
//   1. RepCard user id (app_settings.repcard_user_ids, or an alias entry)
//   2. email
//   3. an admin alias ("Zackary Fisher" → the roster's "Zack Fisher")
//   4. the normalized name, when exactly one profile has it
//   5. a conservative loose name: the first name is equal or one is a
//      prefix of the other (at least 3 letters), the last name is equal
//      or one edit apart, and at least one of those two is exact.
//      "Zackary Fisher" → "Zack Fisher". "Adrian Bobbitt" → "Adrian Bobbit".
//      Two profiles that both qualify match NEITHER — no owner beats the
//      wrong owner, the same rule the exact-name map already uses.
//
// A name shared by two profiles is removed from the exact map. The loose
// pass then also refuses, because both of them qualify.
// ============================================================

export function normPersonName(n) {
  return String(n || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function nameParts(n) {
  const p = normPersonName(n).split(' ').filter(Boolean)
  if (p.length < 2) return null
  return { first: p[0], last: p[p.length - 1] }
}

// One insertion, deletion, or substitution. Anything further is "not close",
// and we stop early so a long unrelated name doesn't do the full table.
function editDistanceAtMost1(a, b) {
  if (a === b) return 0
  const d = a.length - b.length
  if (Math.abs(d) > 1) return 2
  let i = 0, j = 0, edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    edits++
    if (edits > 1) return 2
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else { i++; j++ }
  }
  if (i < a.length || j < b.length) edits++
  return edits
}

// First names: equal, or the shorter one (at least 3 letters) starts the longer.
function firstCompatible(a, b) {
  if (a === b) return true
  const [sh, lo] = a.length <= b.length ? [a, b] : [b, a]
  return sh.length >= 3 && lo.startsWith(sh)
}

function loosePair(query, candidate) {
  if (!query || !candidate) return false
  const firstOk = firstCompatible(query.first, candidate.first)
  const lastOk = editDistanceAtMost1(query.last, candidate.last) <= 1
  // Both sides fuzzy at once ("Jon Smyth" → "Jonathan Smith") is a guess.
  const oneExact = query.first === candidate.first || query.last === candidate.last
  return firstOk && lastOk && oneExact && !(query.first === candidate.first && query.last === candidate.last)
}

export function buildRosterIndex(profiles = [], { aliases = [], userIds = {} } = {}) {
  const byId = new Map()
  const byEmail = new Map()
  const byExact = new Map()
  const exactDupes = new Set()
  for (const p of profiles) {
    if (!p?.id) continue
    byId.set(p.id, p)
    const email = String(p.email || '').trim().toLowerCase()
    if (email) byEmail.set(email, p.id)
    const n = normPersonName(p.name)
    if (!n) continue
    if (byExact.has(n) && byExact.get(n) !== p.id) exactDupes.add(n)
    byExact.set(n, p.id)
  }
  for (const n of exactDupes) byExact.delete(n)

  const byUserId = new Map()
  for (const [uid, pid] of Object.entries(userIds || {})) {
    if (uid != null && String(uid).trim() && pid && byId.has(pid)) byUserId.set(String(uid).trim(), pid)
  }
  const byAlias = new Map()
  for (const a of aliases || []) {
    if (!a || typeof a !== 'object') continue
    const uid = a.user_id != null ? String(a.user_id).trim() : ''
    if (uid && a.profile_id && byId.has(a.profile_id)) byUserId.set(uid, a.profile_id)
    else if (uid && a.email && byEmail.has(String(a.email).trim().toLowerCase())) {
      byUserId.set(uid, byEmail.get(String(a.email).trim().toLowerCase()))
    }
    const alias = normPersonName(a.alias)
    if (!alias) continue
    let pid = a.profile_id && byId.has(a.profile_id) ? a.profile_id : null
    if (!pid && a.name) pid = byExact.get(normPersonName(a.name)) || null
    if (pid) byAlias.set(alias, pid)
  }
  return { profiles: [...byId.values()], byId, byEmail, byExact, byAlias, byUserId }
}

function looseMatch(index, name) {
  const query = nameParts(name)
  if (!query) return null
  const hits = []
  for (const p of index.profiles) {
    const candidate = nameParts(p.name)
    if (!loosePair(query, candidate)) continue
    hits.push(p.id)
    if (hits.length > 1) return null
  }
  return hits[0] || null
}

export function matchRosterPerson(index, { userId, email, name } = {}) {
  if (!index) return null
  const uid = userId != null && String(userId).trim() !== '' ? String(userId).trim() : ''
  if (uid && index.byUserId.has(uid)) return index.byUserId.get(uid)
  const e = email ? String(email).trim().toLowerCase() : ''
  if (e && index.byEmail.has(e)) return index.byEmail.get(e)
  const n = normPersonName(name)
  if (n && index.byAlias.has(n)) return index.byAlias.get(n)
  if (n && index.byExact.has(n)) return index.byExact.get(n)
  if (n) return looseMatch(index, n)
  return null
}
