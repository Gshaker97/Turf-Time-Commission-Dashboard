import { useState, useEffect, useMemo, useRef } from 'react'
import { RefreshCw, Activity, CalendarClock, X, Pencil, Undo2, Trash2, AlertTriangle, UserCheck, UserPlus, Radio } from 'lucide-react'
import {
  fetchUsers, insertUser, updateUser, deleteUser, fetchDeals,
  userAdmin, userAdminConfigured, fetchTeamChanges, fetchLeads,
  fetchPendingTeamMoves, moveTeamMembers, applyDueTeamMoves, cancelPendingTeamMove,
  setTeamChangeDate, deleteTeamChange, fetchCompetitions, updateCompetition, saveSetting,
} from '../lib/db'
import { toast } from '../lib/toast'
import { confirmDialog, choiceDialog, revealDialog, pickDialog } from '../lib/dialog'
import UserModal from '../components/UserModal'
import ManagerBackfillModal from '../components/ManagerBackfillModal'
import PeopleChart from '../components/PeopleChart'
import TeamMoveModal from '../components/TeamMoveModal'
import { useAuth } from '../contexts/AuthContext'
import { changeDay, localDay, teamLabel, isAway } from '../utils/team'
import { liveCompsWithRep, joinableComps, removeRepPatch, addRepPatch } from '../utils/compRoster'
import { feedNewcomers, suggestSalesRole, linkRepcardId, addNonRep } from '../utils/feedNewcomers'

// The LOCAL calendar day. Never `.toISOString().slice(0, 10)` — Arizona is
// UTC-7, so after 5pm that returns tomorrow (see the timestamps rule).
const todayISO = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
import { azToday, fmtDay, previewDateChange, teamKeyLabel } from '../utils/teamMove'
import { leadFeedHealth } from '../utils/feedHealth'
import SettingsPanel from '../components/SettingsPanel'
import { useSettings } from '../contexts/SettingsContext'
import { DEMO_MODE } from '../lib/supabase'
import { SURFACE, Card, Eyebrow, Pill, PillGroup, SecondaryButton, IconButton, DateField } from '../components/ui'

const TABS = ['People', 'Settings']

// ── System health — heartbeats written by the Apps Scripts into app_settings.
// Catches the two silent failure modes that have actually happened: the sync
// stuck in DRY_RUN (preview) after a re-paste, and the sync not running at
// all. (DB backups are Railway volume snapshots now — not monitored here.)
const agoText = (iso) => {
  if (!iso) return null
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 48) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

function HealthRow({ label, ok, color, text }) {
  return (
    <div className="flex items-start sm:items-center gap-2.5 py-1.5 flex-wrap sm:flex-nowrap">
      <span className="w-2 h-2 rounded-full flex-shrink-0 mt-1.5 sm:mt-0" style={{ background: color }} />
      <span className="text-[13px] text-bank-mu w-[110px] flex-shrink-0">{label}</span>
      <span className="text-[13px] font-semibold min-w-0 break-words" style={{ color: ok ? 'var(--tx)' : color }}>{text}</span>
    </div>
  )
}

// Status tones: healthy = sage, a warning = amber, broken = rose, unknown = faint.
const OK = 'var(--pos)', WARN = 'var(--warn)', BAD = 'var(--neg)', NONE = 'var(--fa)'

function SystemHealth() {
  const { settings, refresh } = useSettings()
  const [, setTick] = useState(0)
  useEffect(() => {
    refresh()
    const t = setInterval(() => { refresh(); setTick(x => x + 1) }, 60000)
    return () => clearInterval(t)
  }, [])

  const hb = settings?.sync_heartbeat
  const wd = settings?.watchdog_heartbeat
  // Lead feed: push-based, so its health is 'when did we last hear from
  // it', not a cron heartbeat.
  const [leadRows, setLeadRows] = useState([])
  useEffect(() => { fetchLeads().then(({ data }) => setLeadRows(data || [])) }, [])
  const feed = leadFeedHealth(leadRows, settings?.lead_last_payload?.at)

  let sync
  const syncVer = hb?.version ? ` · v${hb.version}` : ''
  if (!hb?.at) sync = { ok: false, color: NONE, text: 'no heartbeat yet — paste the latest ScheduleSync.gs' }
  else {
    const mins = (Date.now() - new Date(hb.at).getTime()) / 60000
    if (hb.dry_run)      sync = { ok: false, color: WARN, text: `PREVIEW MODE — running but writing nothing (SCH_DRY_RUN=true) · ${agoText(hb.at)}` }
    else if (mins > 10)  sync = { ok: false, color: BAD, text: `stalled — last ran ${agoText(hb.at)}${syncVer}` }
    else if (hb.sheet_issue) sync = { ok: false, color: BAD, text: `SHEET FORMAT PROBLEM · ran ${agoText(hb.at)}${syncVer}` }
    else if (hb.errors > 0) sync = { ok: false, color: WARN, text: `ran ${agoText(hb.at)} with ${hb.errors} error${hb.errors === 1 ? '' : 's'}${syncVer}` }
    else sync = { ok: true, color: OK, text: `ran ${agoText(hb.at)}${syncVer}` }
  }
  // WHY the last run had problems (unmatched setters, failed writes, sheet
  // format issues) — surfaced here so bad imports are visible in the site,
  // not just the Apps Script execution log.
  const syncIssues = [hb?.sheet_issue, ...(Array.isArray(hb?.issues) ? hb.issues : [])].filter(Boolean).slice(0, 8)

  // (The nightly Drive backup was retired — database backups are Railway
  // volume snapshots now, managed and monitored in Railway itself.)

  return (
    <Card padded={false} className="px-4 py-2.5">
      <div className="flex items-center gap-2 mb-1">
        <Activity size={13} className="text-bank-mu" />
        <Eyebrow>System health</Eyebrow>
      </div>
      <HealthRow label="Scheduler sync" {...sync} />
      <HealthRow label="Lead feed" ok={feed.level === 'ok'} color={feed.color}
        text={`${feed.text}${feed.lastAt ? ` · ${feed.last7} in 7 days` : ''}`} />
      {syncIssues.length > 0 && (
        <div className="sm:ml-[126px] -mt-0.5 pb-1 space-y-0.5">
          {syncIssues.map((t, i) => (
            <p key={i} className="text-[13px]" style={{ color: WARN }}>{t}</p>
          ))}
        </div>
      )}
      {(() => {
        let dog
        if (!wd?.at) dog = { ok: false, color: NONE, text: 'not running yet — set up Watchdog.gs' }
        else {
          const hrs = (Date.now() - new Date(wd.at).getTime()) / 3600000
          const n = wd.issues?.length || 0
          if (hrs > 2)       dog = { ok: false, color: BAD, text: `stalled — last ran ${agoText(wd.at)}` }
          else if (n > 0)    dog = { ok: false, color: wd.issues.some(i => i.startsWith('[CRIT]')) ? BAD : WARN, text: `${n} issue${n === 1 ? '' : 's'} found · ${agoText(wd.at)}` }
          else               dog = { ok: true, color: OK, text: `all clear · ${agoText(wd.at)}` }
        }
        return (
          <>
            <HealthRow label="Watchdog" {...dog} />
            {wd?.issues?.length > 0 && (
              <div className="sm:ml-[126px] -mt-0.5 pb-1 space-y-0.5">
                {wd.issues.map((t, i) => (
                  <p key={i} className="text-[13px]" style={{ color: t.startsWith('[CRIT]') ? BAD : WARN }}>{t}</p>
                ))}
              </div>
            )}
          </>
        )
      })()}
    </Card>
  )
}

// One row of the team change log. The EFFECTIVE day is the headline, because
// that is the date attribution actually uses; `changed_at` is shown only when
// the two differ (a backdated or scheduled move), where it answers the
// separate question of when the record was made.
function LogRow({ c, users, teamChanges, editing, onStartEdit, onCancelEdit, onPickDate, onRemove }) {
  const nameOf = (id) => users.find(x => x.id === id)?.name
  const who  = nameOf(c.profile_id) || '—'
  const from = c.old_manager_id ? (nameOf(c.old_manager_id) || '—') : 'Unassigned'
  const to   = c.new_manager_id ? (nameOf(c.new_manager_id) || '—') : 'Unassigned'
  const by   = c.changed_by ? nameOf(c.changed_by) : null
  const eff  = changeDay(c)
  // The LOCAL day of changed_at, never its UTC slice — a move recorded at 6pm
  // Arizona is stored as the next day in UTC, and slicing it would print a
  // "recorded tomorrow" line under half the entries.
  const recorded = c.changed_at ? localDay(c.changed_at) : ''
  // Only the person's MOST RECENT entry can be undone: on an older one,
  // old_manager_id is not where they are now, so restoring it would move them
  // somewhere nobody asked for. The database enforces this too.
  const isLatest = teamChanges
    .filter(x => x.profile_id === c.profile_id)
    .every(x => changeDay(x) < eff || (changeDay(x) === eff && String(x.changed_at) <= String(c.changed_at)))

  return (
    <div className="group px-3 md:px-4 py-2 flex items-center gap-3 flex-wrap hover:bg-bank-raise transition-colors">
      {editing ? (
        <DateField autoFocus defaultValue={eff} aria-label="Effective date" clearable={false}
          onChange={e => e.target.value && onPickDate(e.target.value)}
          onBlur={onCancelEdit}
          onKeyDown={e => { if (e.key === 'Escape') onCancelEdit() }}
          className="!w-[160px] flex-shrink-0" style={{ ...SURFACE.well, borderColor: 'rgba(191,164,108,0.5)' }} />
      ) : (
        <span className="text-[13px] w-[150px] flex-shrink-0">
          <span className="text-bank-tx font-semibold">{fmtDay(eff, { year: true })}</span>
          {recorded && recorded !== eff && (
            <span className="block text-[12px] text-bank-fa">recorded {fmtDay(recorded)}</span>
          )}
        </span>
      )}
      <span className="text-[13px] text-bank-mu min-w-0 flex-1 basis-[200px]">
        <span className="font-semibold text-bank-tx">{who}</span>
        <span> — {from} → {to}</span>
        {by && <span className="text-bank-fa"> · by {by}</span>}
        {c.note && <span className="text-bank-fa"> · {c.note}</span>}
        {c.prior_effective && (
          <span className="text-[12px]" style={{ color: WARN }}> · re-dated from {fmtDay(c.prior_effective)}</span>
        )}
      </span>
      {/* ALWAYS VISIBLE. These were hover-only, which hid the one control
          that re-dates a move — the thing you need after a reports-to edit
          stamped today instead of the day it really happened. A control
          nobody can find is a control that does not exist. */}
      <div className="flex items-center gap-0.5 flex-shrink-0">
        <IconButton onClick={onStartEdit} title="Change the date this move counts from" aria-label="Change the date this move counts from"><Pencil size={12} /></IconButton>
        <IconButton onClick={() => onRemove(isLatest)}
          title={isLatest ? 'Undo this move, or remove the entry' : 'Remove this entry from the log'}
          aria-label={isLatest ? 'Undo this move, or remove the entry' : 'Remove this entry from the log'}
          className="hover:!text-bank-neg">
          {isLatest ? <Undo2 size={12} /> : <Trash2 size={12} />}
        </IconButton>
      </div>
    </div>
  )
}

export default function Admin() {
  const [tab,      setTab]      = useState('People')
  const [users,    setUsers]    = useState([])
  const [loading,  setLoading]  = useState(true)
  const [userModal, setUserModal] = useState(false)
  const [editUser,  setEditUser]  = useState(null)
  const [backfill,  setBackfill]  = useState(null)  // { rep, manager } after a team assignment
  const { profile } = useAuth()
  // feed_non_reps / roster_aliases / repcard_user_ids drive the newcomers
  // card below; `refresh` re-reads them after it writes one.
  const { settings, refresh: settingsRefresh } = useSettings()

  useEffect(() => { loadAll() }, [])

  const [teamChanges,  setTeamChanges]  = useState([])
  const [pendingMoves, setPendingMoves] = useState([])
  // People the APPOINTMENT FEED names that the roster has never heard of —
  // the one-click "add them" offer. Read separately from the roster so the
  // chart renders at once and the card appears when it is ready: the roster
  // is the page, this is an aid to it.
  const [feedRows,  setFeedRows]  = useState([])
  const [newcomer,  setNewcomer]  = useState(null)   // { prefill, repcardId, name }
  useEffect(() => { fetchLeads().then(({ data }) => setFeedRows(data || [])) }, [])
  // Scheduled moves whose day has arrived but which are still pending. The
  // comparison is against ARIZONA's today, the same definition tt_today()
  // uses in the database, so the page and the sweep can never disagree about
  // what "due" means.
  const overdueMoves = useMemo(
    () => pendingMoves.filter(m => m.effective_date <= azToday()),
    [pendingMoves])
  // People marked AWAY who nothing will ever prompt you about again. Two
  // cases, deliberately in one list: their expected return date has arrived
  // (or passed) and they are still away, OR they have no date at all. An away
  // rep with a FUTURE date is fine and is left out — their own card already
  // says when they are back. Arizona's today, same as the move sweep.
  const awayOverdue = useMemo(() => {
    const today = azToday()
    return users
      .filter(u => u.active !== false && isAway(u))
      .filter(u => !u.away_until || u.away_until <= today)
      .sort((a, b) => (a.away_until || '').localeCompare(b.away_until || '') || a.name.localeCompare(b.name))
  }, [users])

  // WHO THE FEED NAMES THAT WE HAVE NEVER HEARD OF. Recomputed against the
  // live roster, so somebody added a minute ago drops off the list at once
  // rather than being offered twice.
  const newcomers = useMemo(
    () => feedNewcomers(feedRows, users, {
      nonReps: settings?.feed_non_reps || [],
      aliases: settings?.roster_aliases || [],
      userIds: settings?.repcard_user_ids || {},
    }),
    [feedRows, users, settings],
  )

  // ADD THEM — opens the ordinary person form, pre-filled with what RepCard
  // gave us. Deliberately the SAME create path as the "+" button, so the
  // profile is made one way only and the "add them to a running contest?"
  // prompt still fires. The admin supplies what the feed cannot know: which
  // team they report to, and their role.
  function addNewcomer(p) {
    setNewcomer({
      name: p.name,
      repcardId: p.repcardId,
      prefill: { name: p.name || '', email: p.email || '', sales_role: suggestSalesRole(p) },
    })
    setEditUser(null)
    setUserModal(true)
  }

  // NOT A REP — inside sales, or somebody who has left. Their appointments
  // are untouched and every count stays exactly as it is; the name just
  // stops reading as a gap. A different decision from ignoring the row
  // (which drops it from every count) and from deactivating a profile.
  async function notARep(p) {
    const name = String(p.name || '').trim()
    if (!name) { toast.info('This one has no name to add to the list — open the appointment and set the person by hand.'); return }
    if (!await confirmDialog({
      title: `${name} is not a field rep?`,
      message: 'Use this for inside sales, or someone who has left.',
      bullets: [
        'Every appointment they are on is kept, and no count anywhere changes.',
        'Their name stops showing as a missing setter in the Leads worklist.',
        'You can undo it in Settings → “Feed: Not Field Reps”.',
      ],
      confirmLabel: 'Not a rep',
    })) return
    const next = addNonRep(settings?.feed_non_reps || [], name)
    if (!next) { toast.info(`${name} is already on that list.`); return }
    const { error } = await saveSetting('feed_non_reps', next, profile?.id)
    if (error) { toast.error('Could not save that: ' + error.message); return }
    toast.success(`${name} will not be flagged as a missing rep again.`)
    settingsRefresh()
  }

  // One click back into the headcount. The date is cleared with it — leaving a
  // stale "back on the 3rd" behind on someone who IS back would read as a
  // second, contradicting fact about them.
  async function backOnTeam(u) {
    if (!await confirmDialog({
      title: `${u.name} is back on the team?`,
      message: 'They go back into their team’s rep count from now on.',
      bullets: [
        'Nothing about their deals, revenue or commission changes — those never stopped counting.',
        'Their team’s “N reps” and the Team Average contest divisor include them again.',
      ],
      confirmLabel: 'Back on the team',
    })) return
    patchUser(u.id, { roster_status: 'counted', away_until: null })
  }

  // Deals are only needed for the move PREVIEW, so they are fetched on demand
  // (opening the modal, or expanding the change log) rather than on every
  // visit to a page that is mostly about the roster.
  const [deals, setDeals] = useState(null)
  const [dealsLoading, setDealsLoading] = useState(false)

  async function ensureDeals() {
    if (deals || dealsLoading) return
    setDealsLoading(true)
    const { data } = await fetchDeals()
    setDeals(data ?? [])
    setDealsLoading(false)
  }

  // Why the last sweep did not run, if it didn't. A scheduled move that
  // silently fails to apply looks EXACTLY like one that is not due yet, which
  // is the worst possible failure for this feature — the roster is wrong and
  // nothing on screen says so. Never swallow this.
  const [sweepError, setSweepError] = useState('')

  async function sweepDueMoves() {
    const { data, error } = await applyDueTeamMoves()
    setSweepError(error ? (error.message || 'unknown error') : '')
    return { data, error }
  }

  async function loadAll() {
    setLoading(true)
    // Perform any scheduled move whose day has arrived BEFORE reading the
    // roster, so the chart never shows yesterday's arrangement. The site
    // server sweeps on a timer too; this is the belt-and-braces path, and
    // it is idempotent either way.
    await sweepDueMoves()
    const [{ data: u }, { data: tc }, { data: pm }] = await Promise.all([
      fetchUsers(), fetchTeamChanges(), fetchPendingTeamMoves(),
    ])
    setUsers(u ?? [])
    setTeamChanges(tc ?? [])
    setPendingMoves(pm ?? [])
    setLoading(false)
  }

  // Run the sweep by hand. The scheduled-move card offers this whenever
  // something is overdue, so a stuck reorg is one click from being unstuck
  // instead of a support question.
  async function applyNow() {
    const { data, error } = await sweepDueMoves()
    if (error) return toast.error('Could not apply the due moves: ' + (error.message || ''))
    const n = Number(data?.applied || 0)
    if (n) toast.success(`${n} scheduled move${n === 1 ? '' : 's'} applied.`)
    else toast.info('Nothing came due — the database says none of these have reached their date yet.')
    await loadAll()
  }

  async function reloadMoves() {
    const [{ data: tc }, { data: pm }] = await Promise.all([fetchTeamChanges(), fetchPendingTeamMoves()])
    setTeamChanges(tc ?? [])
    setPendingMoves(pm ?? [])
  }

  async function saveUser(data) {
    if (editUser) {
      // Email = login. When the email changes, route it through the user-admin
      // endpoint, which updates the AUTH login first and mirrors the profile —
      // so whatever email is on the roster is always the email they sign in
      // with. Everything else saves normally.
      const { email: newEmail, ...rest } = data
      if (newEmail && newEmail !== editUser.email) {
        const r = await userAdmin('change_email', { email: editUser.email, newEmail })
        if (!r?.ok) {
          if (DEMO_MODE) await updateUser(editUser.id, { email: newEmail })
          else toast.error('Could not change the email (their login keeps the old one): ' + (r?.error || 'unknown error'))
        }
      }
      await updateUser(editUser.id, rest)
      // Cascade: if this person's team affiliation changed (new reports-to, or
      // no longer a manager) and people report to THEM, offer to bring those
      // reports along to the new lead — each move is date-stamped in the
      // team-change log. e.g. moving Colt under Danny moves Colt's reps too.
      const directs = users.filter(u => u.manager_id === editUser.id)
      const movedTeams   = (data.manager_id ?? null) !== (editUser.manager_id ?? null)
      const lostHeadship = editUser.role === 'manager' && data.role !== 'manager'
      if (directs.length && (movedTeams || lostHeadship)) {
        const destId = data.manager_id ?? null
        const destName = destId ? (users.find(u => u.id === destId)?.name || 'their new lead') : 'Unassigned'
        if (await confirmDialog({
          title: `${editUser.name} has ${directs.length} direct report${directs.length === 1 ? '' : 's'}`,
          message: `Move ${directs.length === 1 ? 'them' : 'them all'} to ${destName} too?`,
          bullets: [
            'Each move is date-stamped in the team change log, so past deals stay with the old team.',
            `Leave it and they keep reporting to ${editUser.name}.`,
          ],
          confirmLabel: 'Move the reports too',
          cancelLabel: 'Leave them',
        })) {
          await Promise.all(directs.map(d => updateUser(d.id, { manager_id: destId })))
        }
      }
      // New reports-to is a manager → offer to backfill the rep's past
      // manager-less deals (future deals already pick the manager up).
      const newLead = (data.manager_id ?? null) ? users.find(u => u.id === data.manager_id) : null
      if (movedTeams && newLead && newLead.role === 'manager') setBackfill({ rep: editUser, manager: newLead })
    } else {
      const { data: made, error } = await insertUser(data)
      if (error) { toast.error('Could not create profile: ' + error.message); return }
      if (!DEMO_MODE) {
        toast.info(
          'Profile created.\n\nTo give them a login, open Edit on their row and type a password in the ' +
          'Login Password field — their email becomes their sign-in.'
        )
      }
      // Offer the running contests (per Keaton: "if a new rep is added, ask me
      // if i should add them to any active competitions and let me select
      // active competitions to add them to"). Asked AFTER the profile is
      // safely created, so a dismissed prompt never costs the person.
      const row = Array.isArray(made) ? made[0] : made
      // POINT THE REPCARD ID AT THEM, when this came from the feed's offer.
      // Every later event then matches on the id instead of on the spelling
      // of their name — which is the whole reason the offer carries it.
      // Done BEFORE the contest prompt so a dismissed prompt cannot cost the
      // link, and a failure is reported without taking the profile with it:
      // the person is created either way, and names still match.
      if (row?.id && newcomer?.repcardId) {
        const next = linkRepcardId(settings?.repcard_user_ids, newcomer.repcardId, row.id)
        if (next) {
          const { error: linkErr } = await saveSetting('repcard_user_ids', next, profile?.id)
          if (linkErr) toast.info('Profile created, but their RepCard id could not be linked — appointments will still match on their name.')
          else settingsRefresh()
        }
      }
      if (row?.id) await offerLiveComps(row)
    }
    setUserModal(false); setEditUser(null); setNewcomer(null); loadAll()
  }

  async function handleDeleteUser(id) {
    if (!await confirmDialog({
      tone: 'danger',
      title: 'Delete this user?',
      message: 'Deleting is only for a row created by mistake.',
      bullets: [
        'Their deals still reference them — if this is a real person who left, Deactivate instead.',
      ],
      confirmLabel: 'Delete',
    })) return
    await deleteUser(id); loadAll()
  }

  // Optimistic single-field update for inline editing in the Users table.
  async function patchUser(id, patch) {
    setUsers(us => us.map(x => x.id === id ? { ...x, ...patch } : x))
    const res = await updateUser(id, patch)
    if (res?.error) { toast.error('Could not update: ' + (res.error.message || '')); loadAll() }
  }

  const [busyUser, setBusyUser] = useState('')   // user id mid-action
  const hasUserAdmin = userAdminConfigured()

  // Create the Supabase login for a roster member. Preferred path: EMAIL them
  // an invite so they set their own password (needs SMTP on the auth service);
  // fallback: admin sets a temporary password by hand.
  async function createLogin(u) {
    const how = await choiceDialog({
      title: `Create ${u.name}'s login?`,
      options: [
        { key: 'invite', label: 'Email an invite', description: `${u.email} gets a link and chooses their own password. Needs SMTP on the auth service.` },
        { key: 'manual', label: 'Set a temporary password', description: 'The site generates one and shows it to you to share securely.' },
      ],
    })
    if (!how) return
    setBusyUser(u.id)
    if (how === 'invite') {
      const r = await userAdmin('invite', { email: u.email })
      setBusyUser('')
      if (!r.ok) return toast.error('Invite failed: ' + (r.error || 'unknown error'))
      loadAll()
      toast.success(`Invite emailed to ${u.email} — they'll set their own password from the link.`)
      return
    }
    const r = await userAdmin('create_login', { email: u.email })
    setBusyUser('')
    if (!r.ok) return toast.error('Could not create login: ' + (r.error || 'unknown error'))
    loadAll()
    await revealDialog({
      title: `Login created for ${u.name}`,
      message: 'Copy their temporary password and share it securely — it is not shown again.',
      value: r.password || '',
    })
  }

  // Reset a user's password. Preferred: email them a reset link; fallback:
  // set a new temporary password by hand.
  async function resetLogin(u) {
    const how = await choiceDialog({
      title: `Reset ${u.name}'s password?`,
      options: [
        { key: 'email',  label: 'Email a reset link', description: `${u.email} chooses a new password themselves. Needs SMTP on the auth service.` },
        { key: 'manual', label: 'Set a temporary password', description: 'The site generates one and shows it to you to share securely.' },
      ],
    })
    if (!how) return
    setBusyUser(u.id)
    if (how === 'email') {
      const r = await userAdmin('send_reset', { email: u.email })
      setBusyUser('')
      if (!r.ok) return toast.error('Could not send the reset email: ' + (r.error || 'unknown error'))
      toast.success(`Password-reset email sent to ${u.email}.`)
      return
    }
    const r = await userAdmin('reset_password', { email: u.email })
    setBusyUser('')
    if (!r.ok) return toast.error('Could not reset password: ' + (r.error || 'unknown error'))
    await revealDialog({
      title: `New temporary password for ${u.name}`,
      message: 'Copy and share it securely — it is not shown again.',
      value: r.password || '',
    })
  }

  // Activate / deactivate: flips profiles.active (blocks site access while all
  // their deals & stats stay intact), and disables the login at the auth layer
  // when the endpoint is configured.
  async function toggleActive(u) {
    const next = u.active === false   // becoming active?
    if (!next && !await confirmDialog({
      tone: 'warn',
      title: `Deactivate ${u.name}?`,
      message: 'They lose access to the site immediately.',
      bullets: [
        'All their deals and stats stay exactly as they are and keep counting everywhere.',
        'They move to the Deactivated drawer, where you can reactivate them.',
      ],
      confirmLabel: 'Deactivate',
    })) return
    patchUser(u.id, { active: next })
    if (hasUserAdmin && u.auth_id) {
      const r = await userAdmin('set_active', { email: u.email, active: next })
      if (!r.ok) toast.error('Profile updated, but the login toggle failed: ' + (r.error || '') + '\nThey may still be able to sign in until fixed.')
    }
    // Pull them out of contests that have not finished (per Keaton: "if a rep
    // is deactivated, they should be removed from any competition"). FINISHED
    // ones are left exactly as they are — editing those rewrites their
    // standings, and with them who won, months after the fact. Their deals go
    // on counting everywhere either way.
    if (!next) await pullFromLiveComps(u)
  }

  // Which running contests could this new person join? Asked, never assumed —
  // a new hire does not belong in every contest, and silently entering them
  // would change standings nobody chose to change.
  async function offerLiveComps(u) {
    const { data, error } = await fetchCompetitions()
    if (error || !Array.isArray(data)) return
    const open = joinableComps(data, u.id, todayISO())
    if (!open.length) return
    const chosen = await pickDialog({
      title: `Add ${u.name} to a competition?`,
      message: `${open.length} ${open.length === 1 ? 'contest is' : 'contests are'} running or about to start. Tick the ones they should be entered in — you can change this later in the contest itself.`,
      options: open.map(c => ({
        key: c.id,
        label: c.name || 'Untitled competition',
        description: [c.start_date && c.end_date ? `${c.start_date} → ${c.end_date}` : null,
                      c.goal_mode === 'locker' ? 'prize locker' : null].filter(Boolean).join(' · '),
      })),
      confirmLabel: 'Add to selected',
      cancelLabel: 'Not now',
    })
    // null = backed out, [] = "none of them" — both mean nothing to do here,
    // but they are different answers and the dialog keeps them apart.
    if (!chosen || !chosen.length) return
    let done = 0
    for (const id of chosen) {
      const c = open.find(x => x.id === id)
      const patch = c && addRepPatch(c, u.id)
      if (!patch) continue
      const r = await updateCompetition(c.id, patch)
      if (!r?.error) done++
    }
    if (done) toast.success(`${u.name} entered in ${done} ${done === 1 ? 'competition' : 'competitions'}.`)
    if (done < chosen.length) toast.error(`Could not update ${chosen.length - done} competition(s) — add them by hand.`)
  }

  async function pullFromLiveComps(u) {
    const { data, error } = await fetchCompetitions()
    if (error || !Array.isArray(data)) return
    const mine = liveCompsWithRep(data, u.id, todayISO())
    if (!mine.length) return
    let done = 0
    for (const c of mine) {
      const patch = removeRepPatch(c, u.id)
      if (!patch) continue
      const r = await updateCompetition(c.id, patch)
      if (!r?.error) done++
    }
    if (done) toast.info(`${u.name} was taken out of ${done} running ${done === 1 ? 'competition' : 'competitions'}. Finished ones are untouched.`)
    if (done < mine.length) toast.error(`Could not update ${mine.length - done} competition(s) — check them by hand.`)
  }

  const card  = SURFACE.card
  const [showLog, setShowLog] = useState(false)
  const logRef = useRef(null)
  // Expand the change log and bring it on screen. The move modal hands off
  // to this when the move you asked for is a no-op and re-dating is what you
  // actually wanted.
  function openChangeLog() {
    ensureDeals(); setShowLog(true)
    setTimeout(() => logRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
  }
  const [editDate, setEditDate] = useState(null)   // log entry id whose date is being re-picked

  // Drag-to-move from the People chart — the quick one-off, always effective
  // TODAY. Only non-heads are draggable (the chart enforces it), so no
  // reports cascade is needed here; that stays in saveUser for the Edit form,
  // and the Move people modal asks it explicitly.
  // It goes through the SAME move_team_members() call as that modal rather
  // than writing manager_id directly, so there is one write path, one place
  // that stamps the effective date, and one definition of "today" (Arizona's,
  // matching the database — see utils/teamMove azToday).
  async function moveUser(u, destId) {
    const destLabel = destId ? teamLabel(users.find(x => x.id === destId)) : 'Unassigned'
    const fromLabel = u.manager_id ? teamLabel(users.find(x => x.id === u.manager_id)) : 'Unassigned'
    const today = azToday()
    if (!await confirmDialog({
      title: `Move ${u.name} to ${destLabel}?`,
      bullets: [
        `Effective today, ${fmtDay(today, { year: true })}.`,
        `${u.name}'s deals before today stay with ${fromLabel} — only sales from today forward count for ${destLabel}.`,
        'Need a different date, several people at once, or a preview of what changes hands? Use "Move people" instead.',
      ],
      confirmLabel: 'Move them',
    })) return
    setUsers(us => us.map(x => x.id === u.id ? { ...x, manager_id: destId } : x))   // optimistic
    // No demotion on the drag path: the chart only lets non-leads be dragged,
    // so there is never a team to dissolve here.
    const { error } = await moveTeamMembers([u.id], destId, today, { by: profile?.id })
    if (error) { toast.error('Could not move them: ' + (error.message || '')); await loadAll(); return }
    await loadAll()
    // If the new team's lead is a manager, offer to backfill this rep's past
    // manager-less deals with that manager + override.
    const dest = destId ? users.find(x => x.id === destId) : null
    if (dest && dest.role === 'manager') setBackfill({ rep: u, manager: dest })
  }

  // Official team name — lives on the head's profile (migration 046) so every
  // page that loads users labels the team the same way via teamLabel().
  function renameTeam(head, name) { patchUser(head.id, { team_name: name }) }

  // ── The Move people flow (migration 058) ──────────────────────────────────
  const [moveModal, setMoveModal] = useState(false)
  function openMoveModal() { ensureDeals(); setMoveModal(true) }

  // A reorg is one call per GROUP, because a dissolved team's lead and its
  // reps can land on different teams. The RESULT of each says what happened
  // rather than the date being re-interpreted here: "today" is Arizona's
  // today in the database, and a scheduled move reads very differently from
  // an applied one.
  async function submitMove({ groups, effectiveDate, note, destId }) {
    let applied = 0, scheduled = 0, demoted = 0, eff = effectiveDate
    const failed = []
    for (const g of groups) {
      const { data, error } = await moveTeamMembers(g.profileIds, g.newManagerId, effectiveDate,
        { note, demote: g.demote, by: profile?.id })
      if (error) { failed.push(error.message || 'unknown error'); continue }
      applied   += Number(data?.applied   || 0)
      scheduled += Number(data?.scheduled || 0)
      demoted   += Number(data?.demoted   || 0)
      eff = data?.effective_date || eff
    }
    // A reorg that half-landed must never report success — one group through
    // and another refused leaves reps pointing at a lead who has moved on.
    if (failed.length) {
      const done = applied + scheduled
      toast.error(done
        ? `Only part of this went through (${done} ${done === 1 ? 'person' : 'people'}). ${failed[0]}`
        : 'Could not move them: ' + failed[0])
      await loadAll()
      return false
    }

    const dest = destId ? teamLabel(users.find(u => u.id === destId)) : 'Unassigned'
    const also = demoted ? ` ${demoted === 1 ? 'One team was' : `${demoted} teams were`} dissolved.` : ''
    if (scheduled) toast.success(`${scheduled} ${scheduled === 1 ? 'person' : 'people'} scheduled to move on ${fmtDay(eff, { year: true })}.`)
    else if (applied || demoted) toast.success(`${applied} ${applied === 1 ? 'person' : 'people'} moved to ${dest}, effective ${fmtDay(eff)}.${also}`)
    else toast.info('Nothing to do — everyone selected is already where you sent them.')
    await loadAll()
    // Same offer as a drag: if the new lead is a manager, backfill the rep's
    // past manager-less deals. Only for a single applied move, where "the
    // rep" is unambiguous.
    const ids = groups.flatMap(g => g.profileIds)
    const dst = destId ? users.find(u => u.id === destId) : null
    if (applied === 1 && !scheduled && ids.length === 1 && dst?.role === 'manager') {
      const rep = users.find(u => u.id === ids[0])
      if (rep) setBackfill({ rep, manager: dst })
    }
    return true
  }

  async function cancelScheduled(m) {
    const who  = users.find(u => u.id === m.profile_id)?.name || 'them'
    const dest = m.new_manager_id ? teamLabel(users.find(u => u.id === m.new_manager_id)) : 'Unassigned'
    if (!await confirmDialog({
      tone: 'warn',
      title: `Cancel this scheduled move?`,
      message: `${who} was going to move to ${dest} on ${fmtDay(m.effective_date, { year: true })}.`,
      bullets: ['Nothing has changed yet, so there is nothing to undo — the move simply will not happen.'],
      confirmLabel: 'Cancel the move',
      cancelLabel: 'Keep it',
    })) return
    const { error } = await cancelPendingTeamMove(m.id)
    if (error) return toast.error(error.message || 'Could not cancel it')
    toast.success('Scheduled move cancelled.')
    reloadMoves()
  }

  // Correcting a logged move's date REWRITES team attribution either side of
  // that day, so the confirm states how many deals change hands — the same
  // preview the move modal shows, from the same engine.
  async function editChangeDate(c, nextDate) {
    if (!nextDate || nextDate === changeDay(c)) return
    const who = users.find(u => u.id === c.profile_id)?.name || 'them'
    const pv = previewDateChange({ deals: deals ?? [], users, teamChanges, changeId: c.id, effectiveDate: nextDate })
    const bullets = [
      `${who}'s deals closing on or after ${fmtDay(nextDate)} count for ${teamKeyLabel(c.new_manager_id || 'unassigned', users)}; earlier ones for ${teamKeyLabel(c.old_manager_id || 'unassigned', users)}.`,
    ]
    if (deals == null) bullets.push('The deal count could not be checked — the deals had not loaded yet.')
    else bullets.push(pv.movingCount
      ? `${pv.movingCount} deal${pv.movingCount === 1 ? '' : 's'} (${'$' + Math.round(pv.movingRevenue).toLocaleString()}) change teams.`
      : 'No recorded deal changes teams — only future ones are affected.')
    bullets.push('Every team figure on the Dashboard, the Record Book and the competitions shifts to match.')
    if (!await confirmDialog({
      tone: 'warn',
      title: `Change this move to ${fmtDay(nextDate, { year: true })}?`,
      message: 'This is a correction to history, not a new move.',
      bullets,
      confirmLabel: 'Change the date',
    })) return
    const { error } = await setTeamChangeDate(c.id, nextDate, profile?.id)
    if (error) return toast.error(error.message || 'Could not change the date')
    toast.success(`Move re-dated to ${fmtDay(nextDate)}.`)
    await loadAll()
  }

  // Two different actions, deliberately kept apart:
  //   UNDO   — their most recent move: delete the entry AND put their
  //            reports-to back. "I moved the wrong person."
  //   REMOVE — any entry: delete it and leave the roster matching whatever
  //            is now the latest entry. An edit to attribution history.
  async function removeChange(c, isLatest) {
    const who  = users.find(u => u.id === c.profile_id)?.name || 'them'
    const from = teamKeyLabel(c.old_manager_id || 'unassigned', users)
    const to   = teamKeyLabel(c.new_manager_id || 'unassigned', users)
    const how = isLatest
      ? await choiceDialog({
        title: `${who}: ${from} → ${to}`,
        message: `Recorded for ${fmtDay(changeDay(c), { year: true })}. What should happen?`,
        options: [
          { key: 'undo',   label: 'Undo the move', description: `Remove the entry AND put ${who} back on ${from}. Use this if the wrong person was moved.` },
          { key: 'remove', label: 'Remove the entry only', description: `${who} stays on ${to}, but their deals before ${fmtDay(changeDay(c))} no longer switch teams. Use this if the move was real but should never have been recorded.` },
        ],
      })
      : (await confirmDialog({
        tone: 'danger',
        title: 'Remove this log entry?',
        message: `${who}: ${from} → ${to}, ${fmtDay(changeDay(c), { year: true })}.`,
        bullets: [
          'It is not their latest move, so who they report to today does not change.',
          `Their deals around ${fmtDay(changeDay(c))} will attribute to whichever team the remaining entries put them on.`,
          'Every team figure either side of that date shifts.',
        ],
        confirmLabel: 'Remove it',
      })) ? 'remove' : null
    if (!how) return
    const { error } = await deleteTeamChange(c.id, how === 'undo')
    if (error) return toast.error(error.message || 'Could not remove it')
    toast.success(how === 'undo' ? `Move undone — ${who} is back on ${from}.` : 'Log entry removed.')
    await loadAll()
  }

  return (
    <div className="space-y-4 pb-8 max-w-[1400px] mx-auto" style={{ color: 'var(--tx)' }}>

      <SystemHealth />

      {/* Tab bar */}
      <div className="flex items-center gap-2 flex-wrap">
        <PillGroup role="tablist" aria-label="Admin sections">
          {TABS.map(t => <Pill key={t} role="tab" aria-selected={tab === t} active={tab === t} onClick={() => setTab(t)}>{t}</Pill>)}
        </PillGroup>
        <IconButton onClick={loadAll} className="ml-auto" title="Refresh" aria-label="Refresh">
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
        </IconButton>
      </div>

      {/* ── PEOPLE — the roster as an org chart ── */}
      {tab === 'People' && (
        <div className="space-y-3">
          <PeopleChart
            users={users} teamChanges={teamChanges} pendingMoves={pendingMoves}
            hasUserAdmin={hasUserAdmin} busyUser={busyUser}
            onAdd={() => { setEditUser(null); setUserModal(true) }}
            onEdit={u => { setEditUser(u); setUserModal(true) }}
            onDelete={handleDeleteUser}
            onToggleActive={toggleActive}
            onResetLogin={resetLogin}
            onCreateLogin={createLogin}
            onMove={moveUser}
            onMovePeople={openMoveModal}
            onRenameTeam={renameTeam}
          />

          {/* DUE BACK — away is the one roster state that can be forgotten.
              Deactivated people have a drawer and flex is permanent, but an
              away rep sits in the chart looking normal apart from a small tag,
              out of their team's count, indefinitely. This is the prompt. */}
          {awayOverdue.length > 0 && (
            <div className="rounded-2xl overflow-hidden" style={card}>
              <div className="px-3 md:px-4 py-2.5 flex items-center gap-2.5" style={{ background: 'var(--raise)' }}>
                <CalendarClock size={14} style={{ color: WARN }} />
                <span className="text-[13px] font-bold text-bank-tx">Due back</span>
                <span className="text-[13px] text-bank-fa hidden md:inline">away, and out of their team’s rep count until you say otherwise</span>
                <span className="ml-auto text-[13px]" style={{ color: WARN }}>
                  {awayOverdue.length} {awayOverdue.length === 1 ? 'person' : 'people'}
                </span>
              </div>
              <div className="divide-y divide-bank-line">
                {awayOverdue.map(u => (
                  <div key={u.id} className="px-3 md:px-4 py-2 flex items-center gap-3 flex-wrap">
                    <span className="text-[13px] font-semibold w-[110px] flex-shrink-0" style={{ color: WARN }}>
                      {u.away_until ? fmtDay(u.away_until, { year: true }) : 'no date'}
                      <span className="block text-[12px] font-bold uppercase tracking-wide">
                        {u.away_until ? 'date passed' : 'open-ended'}
                      </span>
                    </span>
                    <span className="text-[13px] text-bank-mu min-w-0 flex-1 basis-[180px]">
                      <span className="font-semibold text-bank-tx">{u.name}</span>
                      <span> — {u.manager_id ? teamKeyLabel(u.manager_id, users) : 'Unassigned'}</span>
                      <span className="block text-bank-fa">
                        {u.away_until
                          ? 'Expected back by now and still marked away.'
                          : 'No return date was set, so nothing else will bring this up.'}
                      </span>
                    </span>
                    <SecondaryButton onClick={() => backOnTeam(u)} title="Put them back in their team’s rep count" className="flex-shrink-0">
                      <UserCheck size={11} /> Back on the team
                    </SecondaryButton>
                    <SecondaryButton onClick={() => { setEditUser(u); setUserModal(true) }} className="flex-shrink-0">
                      <Pencil size={11} /> Edit
                    </SecondaryButton>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* NEW IN THE FEED — RepCard names somebody the roster has never
              heard of. Per Keaton: "when i add a new user to repcard it auto
              creates the user in this site as well". It is an OFFER, not an
              auto-create: a typo'd name would make a near-duplicate profile
              and the matcher then refuses BOTH candidates, so one typo would
              silently break attribution for the real person. The admin also
              has to supply what RepCard cannot know — team and role. */}
          {newcomers.length > 0 && (
            <div className="rounded-2xl overflow-hidden" style={card}>
              <div className="px-3 md:px-4 py-2.5 flex items-center gap-2.5" style={{ background: 'var(--raise)' }}>
                <Radio size={14} style={{ color: WARN }} />
                <span className="text-[13px] font-bold text-bank-tx">New in the feed</span>
                <span className="text-[13px] text-bank-fa hidden md:inline">
                  named on appointments, but not on the roster
                </span>
                <span className="ml-auto text-[13px]" style={{ color: WARN }}>
                  {newcomers.length} {newcomers.length === 1 ? 'person' : 'people'}
                </span>
              </div>
              <div className="divide-y divide-bank-line">
                {newcomers.map(p => (
                  <div key={p.key} className="px-3 md:px-4 py-2 flex items-center gap-3 flex-wrap">
                    {/* The COUNT first: whoever the feed names most is
                        likeliest to be a real rep, and one stray appointment
                        is likeliest to be a typo or a visitor. */}
                    <span className="text-[13px] font-semibold w-[110px] flex-shrink-0" style={{ color: WARN }}>
                      {p.count} {p.count === 1 ? 'appt' : 'appts'}
                      <span className="block text-[12px] font-bold uppercase tracking-wide">
                        {p.roles.length === 2 ? 'set + ran' : p.roles[0] === 'closer' ? 'ran only' : 'set only'}
                      </span>
                    </span>
                    <span className="text-[13px] text-bank-mu min-w-0 flex-1 basis-[180px]">
                      <span className="font-semibold text-bank-tx">{p.name || '(no name sent)'}</span>
                      {p.email && <span className="text-bank-fa"> · {p.email}</span>}
                      <span className="block text-bank-fa">
                        {p.firstSeen ? `First seen ${fmtDay(localDay(p.firstSeen), { year: true })}` : 'No appointment date'}
                        {p.repcardId ? ' · RepCard id on file, so their name can change freely' : ' · no RepCard id, so they will match on name'}
                      </span>
                    </span>
                    <SecondaryButton onClick={() => addNewcomer(p)} title="Create their profile, pre-filled" className="flex-shrink-0">
                      <UserPlus size={11} /> Add to roster
                    </SecondaryButton>
                    <SecondaryButton onClick={() => notARep(p)} title="Inside sales, or someone who has left" className="flex-shrink-0">
                      <X size={11} /> Not a rep
                    </SecondaryButton>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Scheduled moves — a reorg set up ahead of time. It changes
              NOTHING until its day, so it needs its own place to be seen and
              cancelled; otherwise it is invisible until it lands. */}
          {pendingMoves.length > 0 && (
            <div className="rounded-2xl overflow-hidden" style={card}>
              <div className="px-3 md:px-4 py-2.5 flex items-center gap-2.5" style={{ background: 'var(--raise)' }}>
                <CalendarClock size={14} style={{ color: overdueMoves.length ? WARN : 'var(--mu)' }} />
                <span className="text-[13px] font-bold text-bank-tx">Scheduled moves</span>
                <span className="text-[13px] text-bank-fa hidden md:inline">nothing changes until the date — the roster is live as-is</span>
                <span className="ml-auto text-[13px] text-bank-mu">{pendingMoves.length} upcoming</span>
              </div>
              {/* OVERDUE: the date has arrived and the move still has not been
                  applied. Without this it renders identically to a move that
                  is simply not due yet, so a stuck sweep is invisible. */}
              {overdueMoves.length > 0 && (
                <div className="px-3 md:px-4 py-2.5 flex items-center gap-3 flex-wrap"
                  style={{ background: 'rgba(210,160,116,0.08)', borderBottom: '1px solid var(--line)' }}>
                  <AlertTriangle size={13} className="flex-shrink-0" style={{ color: WARN }} />
                  <span className="text-[13px] min-w-0 flex-1" style={{ color: WARN }}>
                    {overdueMoves.length === 1 ? 'One of these was' : `${overdueMoves.length} of these were`} due
                    on or before today ({fmtDay(azToday(), { year: true })}) and {overdueMoves.length === 1 ? 'has' : 'have'} not
                    been applied.
                    {sweepError
                      ? <span className="block mt-0.5 text-bank-mu">The site could not run them: {sweepError}</span>
                      : <span className="block mt-0.5 text-bank-mu">
                          Usually the database’s own clock has not reached the date yet — Apply now will say which.
                        </span>}
                  </span>
                  <SecondaryButton onClick={applyNow} className="flex-shrink-0" style={{ borderColor: 'rgba(210,160,116,0.5)' }}>
                    <RefreshCw size={11} /> Apply now
                  </SecondaryButton>
                </div>
              )}
              <div className="divide-y divide-bank-line">
                {pendingMoves.map(m => {
                  const who  = users.find(x => x.id === m.profile_id)
                  const from = who?.manager_id ? teamKeyLabel(who.manager_id, users) : 'Unassigned'
                  const to   = m.new_manager_id ? teamKeyLabel(m.new_manager_id, users) : 'Unassigned'
                  const due  = m.effective_date <= azToday()
                  return (
                    <div key={m.id} className="px-3 md:px-4 py-2 flex items-center gap-3 flex-wrap">
                      <span className="text-[13px] font-semibold w-[110px] flex-shrink-0" style={{ color: due ? WARN : 'var(--mu)' }}>
                        {fmtDay(m.effective_date, { year: true })}
                        {due && <span className="block text-[12px] font-bold uppercase tracking-wide">due — not applied</span>}
                      </span>
                      <span className="text-[13px] text-bank-mu min-w-0 flex-1 basis-[180px]">
                        <span className="font-semibold text-bank-tx">{who?.name || '—'}</span>
                        <span> — {from} → {to}</span>
                        {m.note && <span className="text-bank-fa"> · {m.note}</span>}
                      </span>
                      <SecondaryButton onClick={() => cancelScheduled(m)} title="Cancel this scheduled move" className="flex-shrink-0 hover:!text-bank-neg">
                        <X size={11} /> Cancel
                      </SecondaryButton>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Team change log — trigger-written (029), now CORRECTABLE by an
              admin (058). It was append-only and read-only to the app, which
              meant a mis-dated move was permanent and the only remedy was
              another move stacked on top, leaving two false entries forever.
              The dates here ARE the attribution rule, so being able to fix
              one is the difference between a log and a liability. */}
          {teamChanges.length > 0 && (
            <div ref={logRef} className="rounded-2xl overflow-hidden" style={card}>
              <button onClick={() => { setShowLog(v => !v); ensureDeals() }} aria-expanded={showLog}
                className="w-full px-3 md:px-4 py-2.5 min-h-[44px] flex items-center justify-between gap-3 hover:bg-bank-raise transition-colors"
                style={{ background: 'var(--raise)' }}>
                <span className="text-[13px] font-bold text-bank-tx">Team change log</span>
                <span className="text-[13px] text-bank-fa hidden md:inline">sales &amp; overrides attribute to teams by these dates</span>
                <span className="text-[13px] text-bank-mu">{teamChanges.length} change{teamChanges.length === 1 ? '' : 's'} · {showLog ? 'hide' : 'show'}</span>
              </button>
              {showLog && (
                <div className="divide-y divide-bank-line">
                  {teamChanges.map(c => (
                    <LogRow key={c.id} c={c} users={users} teamChanges={teamChanges}
                      editing={editDate === c.id}
                      onStartEdit={() => { ensureDeals(); setEditDate(c.id) }}
                      onCancelEdit={() => setEditDate(null)}
                      onPickDate={(d) => { setEditDate(null); editChangeDate(c, d) }}
                      onRemove={(isLatest) => removeChange(c, isLatest)} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── SETTINGS ── */}
      {tab === 'Settings' && <SettingsPanel />}

      {moveModal && (
        <TeamMoveModal
          users={users} deals={deals ?? []} teamChanges={teamChanges}
          loadingDeals={dealsLoading || deals == null}
          onSubmit={submitMove}
          onOpenLog={openChangeLog}
          onClose={() => setMoveModal(false)}
        />
      )}
      {userModal && <UserModal user={editUser} allUsers={users} teamChanges={teamChanges} prefill={newcomer?.prefill || null} onSave={saveUser} onClose={() => { setUserModal(false); setEditUser(null); setNewcomer(null) }} />}
      {backfill && <ManagerBackfillModal rep={backfill.rep} manager={backfill.manager}
        onClose={(n) => { setBackfill(null); if (n) toast.success(`Backfilled ${n} deal${n === 1 ? '' : 's'} with ${backfill.manager.name}`); loadAll() }} />}
    </div>
  )
}
