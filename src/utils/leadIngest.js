// ============================================================
// What an appointment payload says about its people, and whether RepCard
// has deleted it. Pure — the server ingest, the CSV importer, and the
// backfill all read a payload through here so the three can't drift.
//
// Admin field mapping still wins. Callers pass whatever the mapper already
// resolved as `picked`; these paths fill only what that left empty. They
// are RepCard's contact shape (user / owner / setter / closer), which is
// what arrives when nobody has mapped Setter Email. That gap is why
// "Zackary Fisher" never matched the roster's "Zack Fisher" even though
// the emails were the same: the email was on `user.email`, and the ingest
// only looked at a top-level `setter_email`.
// ============================================================

export function atPath(obj, path) {
  if (!path || obj == null) return undefined
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

export function firstAt(obj, paths) {
  for (const p of paths) {
    const v = atPath(obj, p)
    if (v !== '' && v !== undefined && v !== null) return v
  }
  return null
}

// Setter paths try the explicit setter before the contact's user/owner.
// On a RepCard contact the user block is the rep who owns the card, which
// is who booked it when no separate setter was sent.
export const PERSON_PATHS = {
  setter: {
    userId: ['setter.id', 'setter.userId', 'setter.user_id', 'setterId', 'setter_user_id', 'user.id', 'owner.id', 'userId'],
    email: ['setter.email', 'setterEmail', 'user.email', 'owner.email', 'rep.email'],
    name: ['setter.name', 'setterName', 'user.name', 'owner.name', 'rep.name', 'userName'],
  },
  closer: {
    userId: ['closer.id', 'closer.userId', 'closer.user_id', 'closerId', 'assigned.id', 'assignedTo.id'],
    email: ['closer.email', 'closerEmail', 'assigned.email', 'assignedTo.email'],
    name: ['closer.name', 'closerName', 'assigned.name', 'assignedTo.name'],
  },
}

const asText = (v) => {
  if (v == null) return null
  const s = String(v).trim()
  return s || null
}

// `picked` is what an admin field map (or a stored column) already decided.
// A non-empty picked value wins over the payload paths.
export function crmPerson(item, role, picked = {}) {
  const paths = PERSON_PATHS[role] || PERSON_PATHS.setter
  const userId = asText(picked.userId) || asText(firstAt(item, paths.userId))
  const emailRaw = asText(picked.email) || asText(firstAt(item, paths.email))
  const name = asText(picked.name) || asText(firstAt(item, paths.name))
  return {
    userId,
    email: emailRaw ? emailRaw.toLowerCase() : null,
    name,
  }
}

// True only when the payload itself says the appointment is gone. A normal
// update that simply doesn't mention the appointment is NOT a deletion —
// absence of a field must never drop a live row.
export function crmAppointmentDeleted(item) {
  if (!item || typeof item !== 'object') return false
  for (const k of ['deleted', 'isDeleted', 'is_deleted', 'removed']) {
    const v = item[k]
    if (v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true') return true
  }
  if (item.deletedAt || item.deleted_at) return true
  const event = String(item.event || item.eventType || item.type || '').toLowerCase()
  if (event.includes('delet')) return true
  const status = String(item.status || '').trim().toLowerCase()
  return status === 'deleted' || status === 'removed'
}
