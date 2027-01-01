// ============================================================
// ONE rule for "what teams exist", shared by the Admin roster, the Team page,
// the Dashboard breakdown, and Weekly Stats. ROLE is the source of truth:
//
//   • The MANAGER role is what makes a team — every manager heads one, and
//     having people report to you never makes you a head (a rep with a stale
//     reports-to link pointed at them is NOT a team).
//   • Leadership exception: a DIRECTOR or VP shows as a team head when active
//     people report directly to them (e.g. Garrison's direct reports).
//   • Absorbing/dissolving a team = changing the person's ROLE; moving a lead
//     offers to bring their reports along (Admin → saveUser cascade).
// ============================================================

export function headIdSet(users = []) {
  const activeReports = new Set(
    users.filter(u => u.manager_id && u.active !== false).map(u => u.manager_id)
  )
  const ids = new Set()
  for (const u of users) {
    if (u.role === 'manager') ids.add(u.id)
    else if ((u.role === 'director' || u.role === 'vp') && activeReports.has(u.id)) ids.add(u.id)
  }
  return ids
}

// The team a person belongs to for grouping: their own if they head one, else
// the HEAD they report to. Reporting to a non-head groups as unassigned.
export function teamKeyFor(u, heads) {
  if (heads.has(u.id)) return u.id
  if (u.manager_id && heads.has(u.manager_id)) return u.manager_id
  return 'unassigned'
}

// THE ONE RULE for which manager earns the override on a deal. Shared by the
// DealModal's auto-fill and mirrored by the sync (`schDealManager_` in
// ScheduleSync.gs — keep the two in step).
//
// `lookup(id)` returns a profile or null, so an array or a map both work.
// Tries the CLOSER, then the SETTER. For each person:
//   • they ARE a manager          → themselves (per Keaton: a manager earns
//                                   their override on their own sale)
//   • their lead is a manager     → that lead
//   • otherwise                   → nothing, and we try the next person
//
// TWO things this fixes. (1) A rep managed by a DIRECTOR or VP still gets no
// manager override — that person already earns their own, and stamping them
// would double-pay. (2) The old version resolved ONE person and gave up: when
// a team lead closed a rep's set deal, `repP` was the lead, the lead had no
// manager above them, and the setter's manager was never consulted — so the
// override silently vanished. Found live on Isaias Santovena (Ricky Ortiz set
// it, Jordan Bagwell closed it, nobody got the override).
export function dealManagerId(lookup, { setterId = null, closerId = null } = {}) {
  const forPerson = (id) => {
    const p = id ? lookup(id) : null
    if (!p) return null
    if (p.role === 'manager') return p.id
    const lead = p.manager_id ? lookup(p.manager_id) : null
    return lead && lead.role === 'manager' ? lead.id : null
  }
  return forPerson(closerId) || forPerson(setterId) || null
}

// Who a SALE belongs to for deal counts / revenue attribution — the setter
// (company convention: setter gets full revenue credit), falling back to the
// closer when no setter was recorded. Without the fallback, a deal missing
// its setter silently vanishes from every leaderboard / team breakdown while
// still counting in the company totals — the Dashboard-vs-Team mismatch.
// ── Roster status (migration 062) — ON the team vs IN the headcount ───────
// `active` answers "can they sign in"; this answers "do they count as one of
// the team's reps". They are deliberately separate: a flex rep signs in
// normally and their money counts everywhere, and someone can be flex today
// and deactivated next year without the two ideas fighting.
//
//   counted  the default, and what every row reads as before the migration
//   flex     sells here and there; permanent (Keaton's word, over "part time")
//   away     temporarily gone; expected back, carries `away_until`
//
// THE UNKNOWN COLUMN READS AS `counted`, which is what lets the frontend ship
// before the migration is run: every profile counts, exactly as today.
export const ROSTER_STATUSES = ['counted', 'flex', 'away']
export const rosterStatus = (u) =>
  ROSTER_STATUSES.includes(u?.roster_status) ? u.roster_status : 'counted'
export const isFlex = (u) => rosterStatus(u) === 'flex'
export const isAway = (u) => rosterStatus(u) === 'away'

// The ONE rule for "is this person one of the team's reps". Use it in every
// headcount — never test `active` or `roster_status` inline, the way no
// roll-up tests `status` instead of `countsInTotals`.
export const countsInHeadcount = (u) => u?.active !== false && rosterStatus(u) === 'counted'

export const saleOwnerId = (d) => d.setter_id || d.closer_id || null

// How a team is NAMED, everywhere. Teams are keyed by their HEAD, so the
// official name lives on the head's profile (profiles.team_name, migration
// 046) and is available wherever `users` is loaded — no extra fetch. Empty →
// the default "<Head>'s Team". `teamShortLabel` is for legends and donut
// slices: the official name, else the head's first name.
// (Deliberately NOT sales_teams.name — those are BONUS PODS (045), a separate
// model whose lead can be a rep who heads nothing on the org chart.)
// A team is "Team <surname>" (Keaton, Dec 2026) — never "<full name>'s Team".
// The official `team_name` on the head always wins, which is what lets a
// dissolved team keep its name on the historical rows teamOfSale routes to it.
//
// NO HEAD AT ALL IS 'Unassigned', never a bare 'Team'. The old default rendered
// as the word "Team" under a rep who is on none (seen live on the Appointments
// by-rep board); 'Unassigned' is what the rest of the site already calls that
// case, and two call sites were writing it themselves to work around this.
// A head with NO NAME is still a team, so it keeps 'Team': a nameless head is a
// data problem, and calling it Unassigned would move its deals out of a team
// that does exist.
const headSurname = (head) => String(head?.name || '').trim().split(/\s+/).filter(Boolean).pop()
export const teamLabel = (head) => {
  if (!head) return 'Unassigned'
  const official = String(head.team_name || '').trim()
  if (official) return official
  const surname = headSurname(head)
  return surname ? `Team ${surname}` : 'Team'
}
export const teamShortLabel = (head) => {
  if (!head) return 'Unassigned'
  const official = String(head.team_name || '').trim()
  if (official) return official
  return headSurname(head) || 'Team'
}

// ── Date-effective team membership ───────────────────────────────────────────
// Every reports-to move is date-stamped in team_changes (migration 029). A
// SALE belongs to the team its owner was on AS OF THE SALE DATE: deals before
// a move stay with the old team; deals on/after the move date go to the new
// team. Used by every team aggregate (Dashboard breakdown/filter, Team page
// comparison) so moving a rep never rewrites history.

// 'yyyy-MM-dd' in the viewer's LOCAL timezone for a stored timestamp.
// Exported because ANY display of a timestamptz as a calendar day has to use
// it: `.slice(0, 10)` reads the UTC day, which is tomorrow for anything after
// 5pm Arizona (see the timestamps-vs-days note in CLAUDE.md).
export const localDay = (ts) => {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return String(ts).slice(0, 10)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// THE day a logged move counts from (migration 058). `effective_date` is the
// admin's answer to "when does this start counting" — a plain date column, so
// it is compared as a string like sale_date. `changed_at` only says when the
// record was MADE, which is a different question and is wrong whenever a move
// was backdated or scheduled ahead. Pre-058 rows have no effective_date, so
// they fall back to it.
export const changeDay = (c) => c?.effective_date || localDay(c?.changed_at)

// team_changes rows grouped per profile, oldest EFFECTIVE day first.
// Sorting by effective day (not changed_at) is what lets a correction
// reorder history: backdating the second of two moves genuinely makes the
// first one the later of the two, and every reader has to agree on that.
// `changed_at` breaks ties, so two moves effective the same day apply in the
// order they were recorded.
export function buildChangesByProfile(teamChanges = []) {
  const by = {}
  const sorted = [...teamChanges].sort((a, b) =>
    changeDay(a).localeCompare(changeDay(b)) || String(a.changed_at).localeCompare(String(b.changed_at)))
  for (const c of sorted) (by[c.profile_id] ||= []).push(c)
  return by
}

// Who a user reported to on a given date. Before their first logged move =
// that move's OLD lead; after the latest = current. No log → current.
export function managerAsOf(changesByProfile, user, dateISO) {
  const list = user ? changesByProfile?.[user.id] : null
  if (!list?.length || !dateISO) return user?.manager_id ?? null
  // State before the first logged move. A first entry of "Unassigned → X" is
  // almost always the roster being SET UP (the log only began July 2026), not
  // a real team change — so pre-log deals follow the first known lead rather
  // than dumping into Unassigned (real case: Stephen's July 1 deal belonged
  // to Garrison, whose reports-to was first stamped July 2).
  let mgr = list[0].old_manager_id ?? list[0].new_manager_id ?? null
  for (const c of list) {
    // The move's EFFECTIVE day (058), falling back for pre-058 rows to the
    // LOCAL calendar day of changed_at — never its UTC slice: changed_at is a
    // timestamptz, so a move made at 6pm Arizona is stored as 01:00 the NEXT
    // day in UTC. Slicing the raw string put that move on tomorrow, and a
    // deal sold the same afternoon resolved to the OLD team.
    if (String(dateISO) >= changeDay(c)) mgr = c.new_manager_id ?? null
    else break
  }
  return mgr
}

// Everyone who ever had people reporting to them — union of both sides of the
// team-change log plus every current reports-to link. Used to recognize a
// FORMER team lead (e.g. a deactivated ex-manager) whose own sales should
// stay under their own historical team rather than fall into Unassigned.
// Cached per (changes, roster) object pair — both are stable page memos.
const _pastLeadsCache = new WeakMap()
export function pastLeadIds(changesByProfile = {}, usersById = {}) {
  const hit = _pastLeadsCache.get(changesByProfile)
  if (hit && hit.usersById === usersById) return hit.set
  const s = new Set()
  for (const list of Object.values(changesByProfile)) {
    for (const c of list) {
      if (c.old_manager_id) s.add(c.old_manager_id)
      if (c.new_manager_id) s.add(c.new_manager_id)
    }
  }
  for (const u of Object.values(usersById)) if (u.manager_id) s.add(u.manager_id)
  _pastLeadsCache.set(changesByProfile, { usersById, set: s })
  return s
}

// The team (head id, or 'unassigned') a sale belongs to: the owner's team as
// of the sale date. A current head always owns their team (headship history
// isn't tracked — only reports-to moves are). If the as-of lead no longer
// heads a team (dissolved/absorbed, e.g. Team Niznik → Team Jones), the sale
// follows that lead's CURRENT grouping, matching the absorb decision.
export function teamOfSale(ownerId, saleDate, usersById, heads, changesByProfile) {
  const owner = ownerId ? usersById[ownerId] : null
  if (!owner) return 'unassigned'
  if (heads.has(owner.id)) return owner.id
  const mgrId = managerAsOf(changesByProfile, owner, saleDate)
  // No lead as of this date — but a FORMER LEAD's own sales (a deactivated
  // ex-manager, e.g. Danny Jones) stay under their own historical team, the
  // same way their old reps' sales do, instead of dumping into Unassigned.
  if (!mgrId) return pastLeadIds(changesByProfile, usersById).has(owner.id) ? owner.id : 'unassigned'
  if (heads.has(mgrId)) return mgrId
  const mgr = usersById[mgrId]
  if (!mgr) return 'unassigned'
  const k = teamKeyFor(mgr, heads)
  // The as-of lead heads nothing today AND wasn't absorbed anywhere (e.g. a
  // director whose directs all moved away): keep the sale under that lead as
  // a HISTORICAL team key rather than dumping it into Unassigned — the
  // breakdowns render such keys as their own row (real case: Stephen's
  // pre-move deals under Garrison after Garrison's last direct moved).
  return k === 'unassigned' ? mgrId : k
}

// ── RECRUITING BRANCHES (migration 068) ───────────────────────────────────
// Order ONE team column so a recruit sits directly under whoever brought them
// in — one indent deep, and never deeper.
//
// Per Keaton: "everyone who is non-recruited rep, i would want in the same
// line as Jordan, not indented. Then every person who is recruited by someone
// on the team, has the indent but its not a growing staircase."
//
// So `depth` is 0 or 1 and NOTHING ELSE. A recruit's own recruits stay at
// depth 1, listed immediately beneath them; `by` names the recruiter, because
// once the indent stops growing the card is the only thing left carrying the
// chain. A first- and a second-generation recruit look alike at a glance and
// you read the name to tell them apart — that trade was made deliberately, to
// fix the width of a column that sits five across a screen.
//
// THIS IS NOT THE REPORTS-TO TREE. `manager_id` decides which column someone
// is in and drives teams, overrides and attribution; this only orders the
// people already in that column, and changes no number anywhere.
//
// Three cases all collapse to "top line", which is what makes an empty column
// render exactly as it does today:
//   • nobody recruited them,
//   • their recruiter is not in this column — a deactivated recruiter sits in
//     the drawer, so their people fall back to the main line, which is the
//     rule Keaton asked for and comes free rather than needing its own branch,
//   • they are in a recruiting CYCLE, which has no top and would otherwise
//     drop them off the chart entirely.
export function recruitBranches(people = []) {
  const byId = new Map(people.map(u => [u.id, u]))

  // Walk up to the top of someone's chain. Returns null when the chain loops,
  // which is the only way the walk can fail to terminate.
  const terminates = (u) => {
    const seen = new Set([u.id])
    let cur = u
    while (cur.recruited_by && byId.has(cur.recruited_by)) {
      if (seen.has(cur.recruited_by)) return false
      cur = byId.get(cur.recruited_by)
      seen.add(cur.id)
    }
    return true
  }
  const recruiterOf = (u) => {
    const r = u.recruited_by ? byId.get(u.recruited_by) : null
    if (!r || r.id === u.id || !terminates(u)) return null
    return r
  }

  const kids = new Map()
  const tops = []
  people.forEach((u, i) => {
    // THE FIRST PERSON IS ALWAYS A ROOT. The caller pins the team lead there,
    // and a lead nested under one of their own reps — which a stray
    // recruited_by would do — reads as a broken chart rather than as data.
    const r = i === 0 ? null : recruiterOf(u)
    if (!r) { tops.push(u); return }
    if (!kids.has(r.id)) kids.set(r.id, [])
    kids.get(r.id).push(u)
  })

  const out = []
  const done = new Set()
  const downline = (u) => {
    for (const k of kids.get(u.id) || []) {
      if (done.has(k.id)) continue
      done.add(k.id)
      out.push({ user: k, depth: 1, by: byId.get(k.recruited_by) || null })
      downline(k)   // their own recruits follow them, STILL at depth 1
    }
  }
  for (const u of tops) {
    if (done.has(u.id)) continue
    done.add(u.id)
    out.push({ user: u, depth: 0, by: null })
    downline(u)
  }
  return out
}

// Would setting `recruiterId` as `personId`'s recruiter close a loop? The
// database can only refuse someone recruiting THEMSELVES (068's CHECK); a
// longer ring (A→B→A) has to be caught before the write, because a cycle has
// no top and the chart would simply stop listing everyone in it.
export function wouldLoop(personId, recruiterId, people = []) {
  if (!personId || !recruiterId) return false
  if (personId === recruiterId) return true
  const byId = new Map(people.map(u => [u.id, u]))
  const seen = new Set([personId])
  let cur = byId.get(recruiterId)
  while (cur) {
    if (seen.has(cur.id)) return true
    seen.add(cur.id)
    cur = cur.recruited_by ? byId.get(cur.recruited_by) : null
  }
  return false
}

// SAY IT ONLY WHEN THE LINE DOESN'T ALREADY SAY IT.
//
// Per Keaton: "dont need the label of who recruited them since thats already
// show by their line." The branch elbow points at the row directly above, so
// for a first-generation recruit "by Casey" repeats what the drawing shows —
// which on this chart is almost everyone, and it cost a line on exactly the
// cards that were shortest of room.
//
// It survives for the ONE case a single indent cannot draw: because depth
// never goes past 1, a SECOND-generation recruit sits at the same depth as a
// first, so the row above them is a sibling rather than their recruiter.
// There the label is the only thing naming the chain.
//
// Takes the rows `recruitBranches` produced (plus the head, which the chart
// renders above them) and returns the `by` each row should PRINT — the same
// value or null. The engine's own `by` is left untouched; this is the display
// rule, and keeping them apart is what lets the chart stay honest about who
// recruited whom while showing it only where it adds something.
export function recruiterLabels(rows = [], head = null) {
  // THE DRAWING NAMES THE TRUNK'S OWNER, NOT THE ROW ABOVE YOU. Every recruit
  // on one branch shares a single trunk that starts at the person who opened
  // it, so three siblings under Jeremy are all visibly Jeremy's — including
  // the second and third, whose neighbour above is a sibling. Comparing
  // against the previous ROW would have printed a redundant label on every
  // sibling but the first.
  let trunk = head
  return rows.map(r => {
    if (r.depth === 0) { trunk = r.user; return null }
    return r.by && r.by.id !== trunk?.id ? r.by : null
  })
}
