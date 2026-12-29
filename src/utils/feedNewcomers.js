// ============================================================
// Who does the appointment feed name that the roster has never heard of?
//
// Every RepCard event carries a name, usually an email and often a RepCard
// user id for each person on the appointment. When none of those match a
// profile the row still lands (the name as text) and shows in the Leads
// "Needs attention" worklist as a gap. This turns that gap into an OFFER:
// here is somebody new, add them to the roster in one click.
//
// IT IS DELIBERATELY NOT AN AUTO-CREATE. A typo'd name in RepCard would
// create a near-duplicate profile, and the matcher's loose pass then
// refuses BOTH candidates ("no owner beats the wrong owner") — so one
// typo would silently break attribution for the real person. A human
// also has to supply the two facts RepCard cannot know: which team they
// report to, and their role.
//
// THREE EXCLUSIONS, each for its own reason:
//   - anyone the roster can ALREADY match. They exist; offering them
//     again is exactly the duplicate this feature avoids. This is why
//     the real matcher is used rather than a plain `setter_id` test —
//     a profile created five minutes ago matches by name immediately,
//     while the lead rows written before it still carry a null id.
//   - a known non-rep (`feed_non_reps`). Inside sales and reps who have
//     left are named by the feed forever; they are not newcomers.
//   - ignored appointments (migration 049), which count nowhere else.
//
// THE REP'S EMAIL IS NOT `leads.email` — that column is the CUSTOMER's.
// A rep's address exists only inside `raw`, so it comes through
// `crmPerson`, the same rule the server ingest uses.
// ============================================================
import { buildRosterIndex, matchRosterPerson, normPersonName } from './rosterMatch.js'
import { crmPerson } from './leadIngest.js'
import { nonRepSet, isNonRep } from './leadGaps.js'

const ROLES = ['setter', 'closer']

// Earliest/latest appointment day we have seen this person on. Plain
// `date`-ish strings compare lexically; a null never wins either way.
const earlier = (a, b) => (!a ? b : !b ? a : a < b ? a : b)
const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b)

export function feedNewcomers(leads = [], users = [], opts = {}) {
  const { nonReps, aliases = [], userIds = {} } = opts
  const skip = nonReps instanceof Set ? nonReps : nonRepSet(nonReps || [])
  const index = buildRosterIndex(users, { aliases, userIds })

  // A NAME TWO PROFILES SHARE IS STILL "they already exist" HERE, even though
  // the matcher refuses it. Those are two different questions and they get
  // opposite answers deliberately: for ATTRIBUTION an ambiguous name must
  // resolve to NOBODY ("no owner beats the wrong owner"), because crediting
  // the wrong rep is worse than crediting none. For an OFFER, two people
  // already carrying that name means a third is almost certainly wrong — so
  // it is suppressed, and the appointment is fixed by hand or with an alias.
  // Same shape as the breakdown-vs-leaderboard filter: one expression would
  // be wrong in one of the two places.
  const rosterNames = new Set(users.map(u => normPersonName(u?.name)).filter(Boolean))

  // ONE PERSON MUST NOT SPLIT INTO TWO ENTRIES. Rows carry different
  // amounts of detail — one names them, the next carries only a RepCard
  // id — so there is no single field that keys them reliably. Instead
  // every identifier a sighting carries points at its entry, and a new
  // sighting joins whichever entries it shares an identifier with. A
  // sighting bridging two existing entries (a name from one, an id from
  // the other) merges them, which is the case a fixed key cannot reach.
  const byIdent = new Map()
  const entries = new Set()

  const merge = (a, b) => {
    a.count += b.count
    b.roles.forEach(r => a.roles.add(r))
    a.firstSeen = earlier(a.firstSeen, b.firstSeen)
    a.lastSeen = later(a.lastSeen, b.lastSeen)
    a.name = a.name || b.name
    a.email = a.email || b.email
    a.repcardId = a.repcardId || b.repcardId
    entries.delete(b)
    for (const [k, v] of byIdent) if (v === b) byIdent.set(k, a)
  }

  for (const l of leads) {
    if (!l || l.ignored) continue
    const raw = l.raw && typeof l.raw === 'object' ? l.raw : null

    for (const role of ROLES) {
      // An id on the row means the feed already resolved them.
      if (l[`${role}_id`]) continue
      const stored = String(l[`${role}_name`] || '').trim()
      const fromRaw = raw ? crmPerson(raw, role) : { userId: null, email: null, name: null }
      const name = stored || fromRaw.name || ''
      const email = fromRaw.email || null
      const repcardId = fromRaw.userId || null
      if (!name && !email && !repcardId) continue

      // Already on the roster under any of the matcher's rules.
      if (matchRosterPerson(index, { userId: repcardId, email, name })) continue
      if (name && rosterNames.has(normPersonName(name))) continue
      if (isNonRep(name, skip)) continue

      const idents = [
        repcardId && `id:${repcardId}`,
        email && `em:${email}`,
        name && `nm:${normPersonName(name)}`,
      ].filter(Boolean)
      if (!idents.length) continue

      const hits = [...new Set(idents.map(k => byIdent.get(k)).filter(Boolean))]
      let entry = hits[0]
      if (!entry) {
        entry = { key: idents[0], name, email, repcardId, roles: new Set(), count: 0, firstSeen: null, lastSeen: null }
        entries.add(entry)
      } else {
        for (const other of hits.slice(1)) merge(entry, other)
      }

      const day = l.appointment_at || l.set_at || null
      entry.count += 1
      entry.roles.add(role)
      entry.firstSeen = earlier(entry.firstSeen, day)
      entry.lastSeen = later(entry.lastSeen, day)
      entry.name = entry.name || name
      entry.email = entry.email || email
      entry.repcardId = entry.repcardId || repcardId
      for (const k of idents) byIdent.set(k, entry)
    }
  }

  // A worklist: whoever the feed names most is likeliest to be a real rep.
  return [...entries]
    .map(p => ({ ...p, roles: ROLES.filter(r => p.roles.has(r)) }))
    .sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)))
}

// Only ever seen running appointments somebody else booked → a closer.
// Only ever seen booking them → a setter. Both, or neither, stays unset,
// because `sales_role` has exactly two values and a guess between them
// would be worse than leaving it for the human to pick.
export function suggestSalesRole(person) {
  const r = person?.roles || []
  if (r.length !== 1) return ''
  return r[0] === 'closer' ? 'closer' : 'setter'
}

// Point a RepCard user id at the profile we just made, so every LATER event
// for this person matches on the id rather than on the spelling of their
// name (`app_settings.repcard_user_ids`, read by buildRosterIndex). This is
// the whole reason the offer stores the id: names get typed differently,
// ids do not.
//
// Returns the NEW map, or null when there is nothing to write — no id on
// the payload, or it already points at this person. Null means "skip the
// settings write" rather than "write an unchanged map", so adding someone
// the feed never gave an id for costs no round trip.
export function linkRepcardId(map, repcardId, profileId) {
  if (!repcardId || !profileId) return null
  const base = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
  if (base[repcardId] === profileId) return null
  return { ...base, [repcardId]: profileId }
}

// Add a name to `feed_non_reps` — the feed names inside sales and people who
// have left forever, and this is how they stop reading as a gap. Compared
// case-insensitively on the WHOLE trimmed name, matching isNonRep, so the
// same person is never listed twice under different capitalization.
export function addNonRep(list, name) {
  const n = String(name || '').trim()
  if (!n) return null
  const have = Array.isArray(list) ? list : []
  if (have.some(x => String(x || '').trim().toLowerCase() === n.toLowerCase())) return null
  return [...have, n]
}
