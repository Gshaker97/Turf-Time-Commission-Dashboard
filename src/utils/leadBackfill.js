// ============================================================
// Plan for the manual RepCard backfill. Pure, so the script and the tests
// share one definition and a second run is a no-op.
//
// What it will change, and what it will not:
//   • Fill a NULL setter_id / closer_id when the payload now resolves.
//     An id that is already set is left alone — a previous match, or an
//     admin's correction, is not overwritten.
//   • A pinned row keeps its people. Pinning is the "a human fixed this"
//     flag; the backfill does not second-guess it.
//   • Set ignored when the stored payload says RepCard deleted the
//     appointment, or when the caller passes that external id in
//     `deletedIds`. Never the reverse: a row already ignored stays
//     ignored, and a likely duplicate is NOT ignored. Duplicates are a
//     person's call (same customer, same time, created seconds apart);
//     deleting them here is the thing this plan refuses to do.
// ============================================================
import { matchRosterPerson } from './rosterMatch.js'
import { crmPerson, crmAppointmentDeleted } from './leadIngest.js'

export function planLeadBackfill(leads = [], index, { deletedIds = null } = {}) {
  const deleted = deletedIds instanceof Set ? deletedIds
    : Array.isArray(deletedIds) ? new Set(deletedIds.map(x => String(x)))
    : null
  const patches = []
  const learnedUserIds = {}
  for (const row of leads) {
    const patch = {}
    const raw = row?.raw && typeof row.raw === 'object' ? row.raw : {}
    if (!row?.pinned) {
      const setter = crmPerson(raw, 'setter', { name: row.setter_name })
      const sid = matchRosterPerson(index, setter)
      if (sid && !row.setter_id) {
        patch.setter_id = sid
        if (setter.userId) learnedUserIds[setter.userId] = sid
      }
      const closer = crmPerson(raw, 'closer', { name: row.closer_name })
      const cid = matchRosterPerson(index, closer)
      if (cid && !row.closer_id) {
        patch.closer_id = cid
        if (closer.userId) learnedUserIds[closer.userId] = cid
      }
    }
    const listed = !!(deleted && row.external_id != null && deleted.has(String(row.external_id)))
    if (!row.ignored && (crmAppointmentDeleted(raw) || listed)) patch.ignored = true
    if (Object.keys(patch).length) patches.push({ id: row.id, external_id: row.external_id ?? null, patch })
  }
  return { patches, learnedUserIds }
}
