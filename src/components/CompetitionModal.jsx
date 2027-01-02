import { useState, useEffect, useMemo, useRef, Fragment } from 'react'
import { X, Plus, Trash2, Search, ChevronUp, ChevronDown } from 'lucide-react'
import { COMP_TYPES, COMP_METRICS, COMP_GOAL_MODES, COMP_CREDIT_MODES, teamAvgRoster, isApptMetric, isRateMetric,
  COMP_TEMPLATES, applyTemplate, templateFor, creditExample, EXCLUSION_DEFAULTS, placeLabel,
  contestAnswers, exclusionFacts, compPrizes } from '../utils/competition'
import { headIdSet, teamLabel, teamKeyFor, isFlex, isAway } from '../utils/team'
import { useSettings } from '../contexts/SettingsContext'
import { fmt } from '../utils/commission'
import { weeksInRange } from '../utils/dateRanges'
import { fileToPrizePhoto } from '../utils/prizePhoto'
import { toast } from '../lib/toast'
import { SURFACE, GOLD_WASH, FieldLabel, Input, Select, PrimaryButton, SecondaryButton, IconButton, DateField } from './ui'

// Private Bank form controls (44px tall on phones). Styling only.
const inputStyle = SURFACE.well
const Inp = (props) => <Input {...props} style={inputStyle} />
const Sel = ({ children, ...props }) => <Select {...props} style={inputStyle}>{children}</Select>
const Field = ({ label, children, ...rest }) => (
  // `...rest` carries the rail's `data-field` anchor. Without it the attribute
  // was dropped silently and three rail links pointed at nothing.
  <div {...rest}>
    <FieldLabel>{label}</FieldLabel>
    {children}
  </div>
)
const PANEL = { ...SURFACE.well, borderRadius: 12 }
const WELL_INPUT = { ...SURFACE.raise }
const eyebrow = 'text-[13px] font-semibold text-bank-fa uppercase tracking-wide'
const smallIn = 'px-2.5 py-1.5 min-h-[44px] md:min-h-0 rounded-lg text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none'
const SLIDER = 'w-full accent-[#bfa46c] min-h-[44px] md:min-h-0'
const linkBtn = 'inline-flex items-center gap-1 text-[13px] font-semibold text-bank-gold-tx hover:underline min-h-[44px] md:min-h-0'
const chip = (on) => `px-2.5 py-1.5 min-h-[44px] md:min-h-0 rounded-full text-[13px] font-semibold transition-colors ${on ? 'text-bank-gold-tx' : 'text-bank-mu hover:text-bank-tx'}`
const chipStyle = (on) => on ? GOLD_WASH : { border: '1px solid var(--line)' }
// A plain `date` day. The date BADGE in the preview has to agree with the tile
// on the page, which means the same local-day basis, never a UTC slice.
const todayISO = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const checkRow = 'w-full flex items-center gap-2.5 px-3 py-2 min-h-[44px] text-left hover:bg-bank-raise transition-colors border-b border-bank-line last:border-0'
const Box = ({ on }) => (
  <span className="w-4 h-4 rounded flex items-center justify-center flex-shrink-0"
    style={on ? { background: 'var(--gold)' } : { border: '1.5px solid var(--mu)' }}>
    {on && <span className="text-[10px] font-bold" style={{ color: 'var(--gold-ink)' }}>✓</span>}
  </span>
)

// ── THE LEFT RAIL (Decision 8) ────────────────────────────────────────────
// 7c fixed the builder's CONTENT and explicitly left this for a focused pass:
// "the design's left rail carrying your answers, and the live preview card
// beside the form". The rail is your answers, not an anonymous progress bar —
// so you can see where you are and jump back.
//
// AT `xl` ONLY. Every Decision 8 layout is a SECOND rendering, never a
// replacement: a rail plus a preview plus a form in 390px is the failure this
// guards against. `xl` is 1280, deliberately not `lg` (1024) — every iPad
// meets `lg` in landscape, which is the documented mistake this project has
// already paid for once.
function BuilderRail({ answers, onJump }) {
  return (
    <nav className="hidden xl:block w-[188px] flex-shrink-0 sticky top-0 self-start"
      aria-label="Your answers">
      <p className="text-[13px] font-bold uppercase tracking-wider text-bank-fa mb-2">Your answers</p>
      <ol className="space-y-0.5">
        {answers.map(a => (
          <li key={a.key}>
            <button type="button" onClick={() => onJump(a.key)}
              className="w-full text-left px-2 py-1.5 rounded-lg transition-colors hover:bg-bank-raise">
              <span className="block text-[13px] text-bank-fa leading-tight">{a.label}</span>
              {/* A blank answer is DIMMED, not hidden — the question still has
                  to be visible, or the rail stops being a map of the form. */}
              <span className={`block text-[13px] font-semibold leading-tight ${a.blank ? 'text-bank-fa italic' : 'text-bank-tx'}`}>
                {a.value}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  )
}

// ── THE LIVE PREVIEW ──────────────────────────────────────────────────────
// What a rep will read. Keaton's complaint was that the builder "isnt well
// outlined or explained", and the thing that settles it is seeing the contest
// you have just configured stated back in the words the board will use.
//
// It reuses `exclusionFacts` — the REP-FACING wording, which exists because
// Keaton asked for the rules to be visible to reps "so there's no disputes".
// The person writing the rules should read the same sentences.
//
// It is NOT a second renderer of standings. The real `CompetitionCard` lives
// in Competitions.jsx, which imports this modal, so rendering it here would be
// a circular import — and a half-populated standings board is not what anyone
// needs while filling in a form. What a rep disputes is the TERMS.
function ContestPreview({ answers, comp, className = '' }) {
  const a = Object.fromEntries(answers.map(x => [x.key, x]))
  const facts = exclusionFacts(comp)
  const { places, last } = compPrizes(comp)
  return (
    <aside className={`w-full xl:w-[300px] flex-shrink-0 ${className}`} aria-label="Preview">
      <p className="text-[13px] font-bold uppercase tracking-wider text-bank-fa mb-2">What reps will see</p>
      <div className="rounded-xl p-3" style={SURFACE.well}>
        <p className="text-[15px] font-bold text-bank-tx leading-tight">{a.name.value}</p>
        {/* The stake band, the same gold treatment the tile gives it. */}
        {!a.prize.blank && (
          <p className="mt-1.5 inline-block px-2 py-0.5 rounded-full text-[13px] font-semibold"
            style={{ ...GOLD_WASH, color: 'var(--gold-tx)' }}>{a.prize.value}</p>
        )}
        <p className="mt-1.5 text-[13px] text-bank-mu">{a.when.value}</p>
        <p className="mt-2 text-[13px] text-bank-tx">
          {a.who.value} · {a.scored.value}
        </p>
        <p className="text-[13px] text-bank-mu">{a.win.value} · {a.credit.value}</p>

        {(places.length > 0 || last) && (
          <ul className="mt-2 pt-2 space-y-0.5" style={{ borderTop: '1px solid var(--line)' }}>
            {places.map(p => (
              <li key={p.place} className="text-[13px] text-bank-mu">
                <span className="font-semibold text-bank-tx">{placeLabel(p.place)}</span> — {p.prize}
              </li>
            ))}
            {last && <li className="text-[13px] text-bank-mu"><span className="font-semibold text-bank-tx">Last</span> — {last.prize}</li>}
          </ul>
        )}

        <ul className="mt-2 pt-2 space-y-1" style={{ borderTop: '1px solid var(--line)' }}>
          {facts.map((f, i) => <li key={i} className="text-[13px] text-bank-fa leading-snug">{f}</li>)}
        </ul>
      </div>
    </aside>
  )
}

const BLANK = {
  name: '', description: '', rules: '', prize: '',
  type: 'individual', metric: 'revenue',
  goal_mode: 'race', goal_target: '', tiers: [],
  credit_mode: 'both', credit_split_pct: 0.5,
  start_date: '', end_date: '',
  participant_ids: [], manual_scores: {},
  sides: [], rounds: [],
  excluded_ids: [],   // Team Average: people left out of both the total and the head count
  // EXCLUSIONS (7d) — what does not count. Every rule is OFF when unset,
  // so a contest that never visits that panel scores exactly as before.
  exclusions: {},
  bracket: {},
  // PRIZES BY PLACE (7f) — [{ place, prize }], `place: 'last'` for the line
  // Keaton already runs ("loser buys lunch"). Empty means the contest has only
  // its headline `prize`, which is how every existing contest reads.
  prizes: [],
}
const newId = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

// `deals` + `teamCtx` feed the Team Average roster chips — the SAME roster the
// engine divides by (teamAvgRoster), so the modal can never list someone the
// score ignores or hide someone it counts.
export default function CompetitionModal({ competition, users = [], deals = [], teamCtx = null, isAdmin = false, onSave, onClose }) {
  const { statusLabels = [], offices = [] } = useSettings() || {}
  const [form, setForm] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  useEffect(() => {
    if (competition) {
      setForm({
        ...BLANK, ...competition,
        description: competition.description ?? '', rules: competition.rules ?? '',
        prize: competition.prize ?? '',
        goal_mode: competition.goal_mode ?? 'race',
        goal_target: competition.goal_target ?? '',
        tiers: (competition.tiers ?? []).map(t => ({ ...t, at: t.at ?? '', prize: t.prize ?? '' })),
        credit_mode: competition.credit_mode ?? 'both',
        credit_split_pct: competition.credit_split_pct ?? 0.5,
        start_date: competition.start_date ?? '', end_date: competition.end_date ?? '',
        participant_ids: competition.participant_ids ?? [],
        manual_scores: competition.manual_scores ?? {},
        sides: competition.sides ?? [],
        rounds: (competition.rounds ?? []).map(r => ({ ...r, prize: r.prize ?? '' })),
        excluded_ids: competition.excluded_ids ?? [],
        // An EXISTING contest keeps exactly what it was saved with —
        // seeding it with defaults would silently change a running
        // contest's rules the next time anyone opened it to fix a typo.
        exclusions: competition.exclusions ?? {},
        bracket: competition.bracket ?? {},
        prizes: Array.isArray(competition.prizes) ? competition.prizes : [],
      })
    } else setForm({ ...BLANK, exclusions: EXCLUSION_DEFAULTS(statusLabels) })
  }, [competition])

  const visible  = (u) => isAdmin || !u.ghost   // ghosts only selectable by admins
  const sellers  = useMemo(() => users.filter(u => ['rep', 'manager', 'director', 'vp'].includes(u.role) && visible(u)), [users, isAdmin])
  const managers = useMemo(() => users.filter(u => u.role === 'manager' && visible(u)), [users, isAdmin])
  // Team heads for the squads builder — the shared rule (managers + a
  // director/VP with active directs, e.g. Garrison).
  const teamHeads = useMemo(() => {
    const heads = headIdSet(users)
    return users.filter(u => heads.has(u.id) && visible(u)).sort((a, b) => a.name.localeCompare(b.name))
  }, [users, isAdmin])
  const isSquads = form.type === 'squads'
  const isTeamAvg = form.type === 'team_avg'
  const isOrg = form.type === 'org'                      // ONE entrant: the company
  const isTeamPick = form.type === 'team' || isTeamAvg   // entrants are TEAMS (head ids)
  const needsPicks = form.type !== 'company' && !isOrg && !isSquads
  // A RACE needs more than one entrant, and a company goal has exactly one —
  // "highest score wins" against yourself is not a contest. So the Goal list
  // drops it here rather than offering a mode that can only ever read as a
  // bug once it's saved.
  // The template the form currently matches. Derived, not stored — a saved
  // contest re-opens on the template it actually is, and `custom` rather than
  // a wrong label when it matches none.
  const tpl = templateFor(form)
  const tplHint = COMP_TEMPLATES.find(t => t.key === tpl)?.hint || ''
  const pickTemplate = (key) => setForm(f => applyTemplate(f, key))
  // Recomputed when the closer share moves, so the table never shows a flat
  // 50% while the contest is set to something else.
  const creditRows = useMemo(
    () => creditExample(10000, { credit_split_pct: form.credit_split_pct }),
    [form.credit_split_pct])
  // Stated rather than left to be worked out from two date pickers. Parsed
  // from the strings, never `new Date(iso)`, which is UTC midnight and reads
  // as the day before in Arizona.
  const runDays = useMemo(() => {
    const d = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null }
    const a = d(form.start_date), b = d(form.end_date)
    if (!a || !b) return null
    const n = Math.round((b - a) / 86400000) + 1
    return n > 0 ? n : null
  }, [form.start_date, form.end_date])
  // Exclusion editors. A list is stored only when it is a REAL narrowing —
  // everything ticked means "all of them", which is the same as unset, and
  // storing it would freeze a contest against a later change to the admin's
  // status or office list.
  const pickableStatuses = useMemo(
    () => statusLabels.filter(st => !/^(canceled|cancelled)$/i.test(String(st || '').trim())),
    [statusLabels])
  // ── Prizes by place (7f) ──────────────────────────────────────────────
  // Rows are kept in PLACE order with the last-place line pinned to the
  // bottom, which is how a prize table reads; `compPrizes` sorts on the way
  // out too, so a hand-edited row can never render out of order.
  const prizeRows = form.prizes || []
  const setPrizeRows = (rows) => setForm(f => ({ ...f, prizes: rows }))
  const setPrizeAt = (i, v) => setPrizeRows(prizeRows.map((r, k) => k === i ? { ...r, prize: v } : r))
  const removePrizeAt = (i) => setPrizeRows(prizeRows.filter((_, k) => k !== i))
  // The next place to offer is the first unused one, so clicking Add twice
  // never produces two 2nd places — the engine keeps only the first of a
  // duplicate, so a silent duplicate would read as the editor losing a row.
  const nextPlace = () => {
    const used = new Set(prizeRows.filter(r => !/^last/i.test(String(r.place))).map(r => Number(r.place)))
    let n = 1; while (used.has(n)) n++
    return n
  }
  const addPlace = () => setPrizeRows([...prizeRows, { place: nextPlace(), prize: '' }])
  const hasLast = prizeRows.some(r => /^last/i.test(String(r.place)))
  const addLast  = () => setPrizeRows([...prizeRows, { place: 'last', prize: '' }])

  const setX = (k, v) => setForm(f => ({ ...f, exclusions: { ...(f.exclusions || {}), [k]: v } }))
  const toggleX = (k, value, all) => setForm(f => {
    const cur = f.exclusions?.[k]
    const base = Array.isArray(cur) && cur.length ? cur : all
    const next = base.includes(value) ? base.filter(x => x !== value) : [...base, value]
    return { ...f, exclusions: { ...(f.exclusions || {}), [k]: next } }
  })
  const isAppt = isApptMetric(form.metric)
  const isRate = isRateMetric(form.metric)
  // Switching TO an appointment metric drops a prize ladder, for the reason
  // above. Everything else about the contest is kept.
  const changeMetric = (m) => {
    setForm(f => ({
      ...f,
      metric: m,
      goal_mode: isApptMetric(m) && f.goal_mode === 'locker' ? 'race' : f.goal_mode,
      tiers: isApptMetric(m) ? [] : f.tiers,
    }))
  }
  const goalModes = (isOrg ? COMP_GOAL_MODES.filter(g => g.key !== 'race') : COMP_GOAL_MODES)
    .filter(g => !(isAppt && g.key === 'locker'))
  // Team Average picks from every team head (incl. a director with directs,
  // same rule as the People chart); the older 'team' type keeps managers only.
  const pickBase = isTeamAvg ? teamHeads : form.type === 'team' ? managers : sellers
  const picked = new Set(form.participant_ids)
  // Team Average: who would count toward each picked team — the engine's own
  // roster rule (active members as of the window end ∪ anyone who earned
  // credit in the window), head first, then A–Z. Deactivated earners are
  // listed too (tagged) since they're in the divisor until left out.
  const usersById = useMemo(() => Object.fromEntries(users.map(u => [u.id, u])), [users])
  const rosterComp = { type: 'team_avg', metric: form.metric, credit_mode: form.credit_mode,
    start_date: form.start_date || null, end_date: form.end_date || null, excluded_ids: [] }
  const rosterOf = (head) => teamAvgRoster(head.id, deals, users, rosterComp, teamCtx)
    .map(id => usersById[id]).filter(u => u && visible(u))
    .sort((a, b) => (a.id === head.id ? -1 : b.id === head.id ? 1 : a.name.localeCompare(b.name)))
  // Declared before its first use: a const read above its declaration is a
  // temporal-dead-zone throw the build cannot see (it white-screened Leads).
  const toggleIn = (list = [], id) => list.includes(id) ? list.filter(x => x !== id) : [...list, id]
  const excluded = new Set(form.excluded_ids || [])
  const toggleExcluded = (id) => set('excluded_ids', toggleIn(form.excluded_ids, id))
  // Every id that can legitimately be excluded = the union of picked rosters.
  // Anything else in excluded_ids is stale (a team unpicked, a rep moved) and
  // is shown separately so it can be toggled back — and pruned on save.
  const pickedHeads = isTeamAvg ? form.participant_ids.map(id => usersById[id]).filter(Boolean) : []
  const rosterIds = new Set(pickedHeads.flatMap(h => rosterOf(h).map(u => u.id)))
  const strayExcluded = (form.excluded_ids || []).filter(id => !rosterIds.has(id))

  // ── Who is in: searchable, grouped by team, deactivated people dropped ──
  // DEACTIVATED PEOPLE ARE NO LONGER OFFERED (Dec 2026). The three pick lists
  // filtered on role and the ghost rule and never looked at `active`, so every
  // new contest listed everyone who had ever been on the roster — Jack Darrah
  // and Axcel Fragoso among them, both long gone and both already named in
  // `feed_non_reps` for the same reason.
  //
  // Two deliberate exceptions, because the flag is about who can be ADDED:
  //   • someone ALREADY PICKED stays listed whatever their account says. They
  //     competed; dropping them from the editor would rewrite a finished
  //     standing the next time anyone saved the contest.
  //   • `showGone` lists them on request — for a contest being entered late,
  //     or to put back someone removed by accident.
  // FLEX and AWAY reps (062) are untouched and stay selectable: they still
  // sell, so they are a real choice. The rows tag them rather than hide them.
  const [showGone, setShowGone] = useState(false)
  const [pickQuery, setPickQuery] = useState('')
  const heads = useMemo(() => teamCtx?.heads ?? headIdSet(users), [teamCtx, users])
  const goneHidden = pickBase.filter(u => u.active === false && !picked.has(u.id)).length
  // Grouped by CURRENT team — the picker is choosing people, and
  // date-effective team history belongs to scoring, not to a roster list.
  // Team and Team-Average contests pick TEAMS, which need no second grouping.
  const grouped = !isTeamPick
  const pickGroups = useMemo(() => {
    const q = pickQuery.trim().toLowerCase()
    const chosen = new Set(form.participant_ids)
    const out = new Map()
    for (const u of pickBase) {
      if (u.active === false && !showGone && !chosen.has(u.id)) continue
      const key = grouped ? teamKeyFor(u, heads) : '_all'
      const head = key === '_all' || key === 'unassigned' ? null : usersById[key]
      const label = !grouped ? 'All' : head ? teamLabel(head) : 'No team'
      if (q && !`${u.name || ''} ${isTeamPick ? teamLabel(u) : label}`.toLowerCase().includes(q)) continue
      if (!out.has(key)) out.set(key, { key, label, people: [] })
      out.get(key).people.push(u)
    }
    for (const g of out.values()) {
      // The head sits at the top of their own column, as on the People chart.
      g.people.sort((a, b) => a.id === g.key ? -1 : b.id === g.key ? 1
        : String(a.name || '').localeCompare(String(b.name || '')))
    }
    return [...out.values()].sort((a, b) => a.key === 'unassigned' ? 1 : b.key === 'unassigned' ? -1
      : String(a.label).localeCompare(String(b.label)))
  }, [pickBase, pickQuery, showGone, form.participant_ids, grouped, isTeamPick, heads, usersById])
  const shownCount = pickGroups.reduce((n, g) => n + g.people.length, 0)

  function togglePick(id) {
    set('participant_ids', picked.has(id) ? form.participant_ids.filter(x => x !== id) : [...form.participant_ids, id])
  }
  // One click for a whole team — the reason the list is grouped at all.
  function toggleGroup(g) {
    const ids = g.people.map(u => u.id)
    const allIn = ids.every(id => picked.has(id))
    set('participant_ids', allIn
      ? form.participant_ids.filter(id => !ids.includes(id))
      : [...new Set([...form.participant_ids, ...ids])])
  }
  // What a picked id is called, whether it is a person or a team.
  const pickLabel = (id) => {
    const u = usersById[id]
    if (!u) return '—'
    return isTeamPick ? teamLabel(u) : (u.name || '—')
  }
  // The tag on a row: why this person is unusual, if they are.
  const rowTag = (u) => {
    if (u.active === false) return { text: 'deactivated', color: 'var(--neg)' }
    if (isAway(u)) return { text: 'away', color: 'var(--mu)' }
    if (isFlex(u)) return { text: 'flex', color: 'var(--warn)' }
    return null
  }
  // Switching type swaps the pick list (reps ↔ managers ↔ all heads); keep only
  // picks that exist in the new list so a rep id can't linger as a "team".
  function changeType(t) {
    const heads = headIdSet(users)
    const ok = t === 'team_avg' ? (id) => heads.has(id)
      : t === 'team' ? (id) => usersById[id]?.role === 'manager'
      : (id) => ['rep', 'manager', 'director', 'vp'].includes(usersById[id]?.role)
    setForm(f => ({
      ...f, type: t,
      participant_ids: (f.participant_ids || []).filter(ok),
      // A company goal has one entrant, so a RACE has nothing to race. The
      // select no longer offers it, and switching an existing race over would
      // otherwise leave the control showing a value it cannot display.
      goal_mode: t === 'org' && f.goal_mode === 'race' ? 'target' : f.goal_mode,
    }))
  }
  function setManual(id, v) {
    setForm(f => ({ ...f, manual_scores: { ...f.manual_scores, [id]: v } }))
  }

  // ── Sides (squads) ──
  const addSide = () => set('sides', [...form.sides, { id: newId('s'), name: `Side ${form.sides.length + 1}`, team_ids: [], rep_ids: [] }])
  const patchSide = (id, patch) => set('sides', form.sides.map(s => s.id === id ? { ...s, ...patch } : s))
  const removeSide = (id) => set('sides', form.sides.filter(s => s.id !== id))

  // ── Rounds ──
  // ── Prize-locker tiers ─────────────────────────────────────────────────
  const addTier = () => set('tiers', [...form.tiers, { id: newId('t'), at: '', prize: '', metric: form.metric }])
  const patchTier = (id, patch) => set('tiers', form.tiers.map(t => t.id === id ? { ...t, ...patch } : t))
  const removeTier = (id) => set('tiers', form.tiers.filter(t => t.id !== id))
  // ORDER IS EXPLICIT NOW (067). The ladder used to sort itself by threshold,
  // which only works while every rung is the same unit — "$250,000" and
  // "40 deals" have no order between them. Up/down rather than HTML5 drag:
  // touch has no drag, the same reason the People chart carries a Move-to menu.
  const moveTier = (id, dir) => {
    const i = form.tiers.findIndex(t => t.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= form.tiers.length) return
    const next = form.tiers.slice()
    ;[next[i], next[j]] = [next[j], next[i]]
    set('tiers', next)
  }
  const [photoErr, setPhotoErr] = useState('')
  async function pickPhoto(id, file) {
    setPhotoErr('')
    const r = await fileToPrizePhoto(file)
    if (!r.ok) return setPhotoErr(r.error)
    patchTier(id, { image: r.dataUrl })
  }
  const [gen, setGen] = useState({ from: '', to: '', count: 15, curve: 'even' })
  // Typing fifteen thresholds by hand is miserable, so the ladder is generated
  // and then edited. 'steepening' widens the gaps toward the top so the last
  // prizes are genuinely hard; 'even' steps the same each rung.
  const generateTiers = () => {
    const from = Number(gen.from), to = Number(gen.to), n = Math.round(Number(gen.count))
    if (!Number.isFinite(from) || !Number.isFinite(to) || !(n >= 1) || to <= from) {
      toast.error('Give a first prize, a last prize bigger than it, and how many.')
      return
    }
    const round = (v) => {
      // Round to something a person would actually write on a whiteboard.
      const step = v >= 100000 ? 5000 : v >= 10000 ? 1000 : v >= 1000 ? 100 : v >= 100 ? 10 : 1
      return Math.max(1, Math.round(v / step) * step)
    }
    const rows = Array.from({ length: n }, (_, i) => {
      const f = n === 1 ? 1 : i / (n - 1)                 // 0 → 1 across the ladder
      const eased = gen.curve === 'steep' ? Math.pow(f, 1.7) : f
      // A deal-count ladder is small integers; rounding those to 5k erases it.
      const raw = from + (to - from) * eased
      // A generated ladder is single-metric by definition — it is one range
      // split into steps — so every rung takes the competition's metric. Mixing
      // is done afterwards, per prize.
      return { id: newId('t'), at: form.metric === 'deals' ? Math.max(1, Math.round(raw)) : round(raw), prize: '', metric: form.metric }
    })
    // Keep prize names AND PHOTOS already added, matched by position, so
    // regenerating the numbers after a typo does not wipe the list you just
    // filled in — fifteen uploaded photos is not something to lose to a retype.
    set('tiers', rows.map((r, i) => ({
      ...r,
      prize: form.tiers[i]?.prize || '',
      image: form.tiers[i]?.image || undefined,
    })))
  }

  const addRound = () => set('rounds', [...form.rounds, { id: newId('r'), name: `Round ${form.rounds.length + 1}`, start: '', end: '', prize: '', winner_id: null }])
  const patchRound = (id, patch) => set('rounds', form.rounds.map(r => r.id === id ? { ...r, ...patch } : r))
  const removeRound = (id) => set('rounds', form.rounds.filter(r => r.id !== id))
  // One round per Sun–Sat week across the competition's date range.
  function autoWeeklyRounds() {
    if (!form.start_date || !form.end_date) return
    const weeks = weeksInRange(form.start_date, form.end_date)
    set('rounds', weeks.map((w, i) => ({
      id: newId('r'),
      name: `Round ${i + 1}`,
      start: w.weekStart < form.start_date ? form.start_date : w.weekStart,
      end: w.weekEnd > form.end_date ? form.end_date : w.weekEnd,
      prize: '', winner_id: null,
    })))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setSaving(true)
    // keep only non-empty numeric manual overrides, and only for picked entrants
    const manual = {}
    for (const id of form.participant_ids) {
      const v = form.manual_scores?.[id]
      if (v !== '' && v != null && !Number.isNaN(Number(v))) manual[id] = Number(v)
    }
    // Squads keep manual overrides keyed by side id.
    const squadManual = {}
    if (isSquads) {
      for (const s of form.sides) {
        const v = form.manual_scores?.[s.id]
        if (v !== '' && v != null && !Number.isNaN(Number(v))) squadManual[s.id] = Number(v)
      }
    }
    await onSave({
      name: form.name.trim(),
      description: form.description.trim() || null,
      rules: form.rules.trim() || null,
      prize: form.prize.trim() || null,
      type: form.type,
      metric: form.metric,
      goal_mode: form.goal_mode,
      goal_target: form.goal_mode === 'target' && form.goal_target !== '' ? Number(form.goal_target) : null,
      // EXCLUSIONS (7d). Empty rules are stripped so the stored row says what
      // is actually set, and a contest with no rules stores {} rather than a
      // shape full of nulls that reads like configuration.
      exclusions: (() => {
        const x = form.exclusions || {}
        const out = {}
        if (Number(x.min_deal) > 0) out.min_deal = Number(x.min_deal)
        if (Number(x.min_volume) > 0) out.min_volume = Number(x.min_volume)
        if (Array.isArray(x.statuses) && x.statuses.length && x.statuses.length < pickableStatuses.length) out.statuses = x.statuses
        if (Array.isArray(x.offices) && x.offices.length && x.offices.length < offices.length) out.offices = x.offices
        return out
      })(),
      // PRIZES BY PLACE (7f). A row with no prize typed is not a prize — a
      // blank is what a half-filled editor looks like, and the engine drops it
      // anyway, so storing it would only make the row lie about itself.
      prizes: (form.prizes || [])
        .filter(r => String(r.prize ?? '').trim())
        .map(r => ({ place: r.place, prize: String(r.prize).trim() })),
      // THE BRACKET (7b). `winners` are admin match overrides set on the card,
      // never here, so they are carried through untouched — rebuilding the
      // object from the form alone would wipe every override on the next save.
      bracket: form.bracket?.on
        ? { ...(competition?.bracket || {}), on: true, seeds: form.participant_ids || [] }
        : {},
      // Only a locker stores a ladder, and only rungs with a real number: one
      // with no threshold can never be unlocked, so it is not a prize. Sorted
      // on the way in as well as on the way out, so the stored row reads in
      // ladder order for anyone looking at the table directly.
      tiers: form.goal_mode === 'locker'
        ? form.tiers
            .filter(t => t.at !== '' && Number.isFinite(Number(t.at)) && Number(t.at) > 0)
            // EVERY KEY THE ROW EDITS HAS TO BE LISTED HERE. This map is the
            // write, so a field missing from it is a field the editor appears
            // to accept and silently drops on save.
            .map(t => ({
              id: t.id,
              at: Number(t.at),
              prize: (t.prize || '').trim() || null,
              metric: t.metric === 'deals' ? 'deals' : 'revenue',
              image: t.image || null,
            }))
            // NO SORT (067). The array order is the display order now — sorting
            // here would silently undo every reorder the moment it was saved,
            // and across mixed metrics there is nothing to sort by anyway.
        : [],
      credit_mode: form.credit_mode,
      // 'lead_bonus' reuses this column as the CLOSER's part share, so it has
      // to survive the save the same way 'split' does.
      credit_split_pct: (form.credit_mode === 'split' || form.credit_mode === 'lead_bonus')
        ? Math.min(1, Math.max(0, Number(form.credit_split_pct) || 0)) : null,
      start_date: form.start_date || null,
      end_date: form.end_date || null,
      participant_ids: needsPicks ? form.participant_ids : [],
      manual_scores: isSquads ? squadManual : needsPicks ? manual : {},
      sides: isSquads
        ? form.sides.filter(s => (s.team_ids?.length || s.rep_ids?.length || s.name?.trim()))
        : [],
      rounds: form.rounds
        .filter(r => r.start && r.end)
        .map(r => ({ ...r, name: (r.name || '').trim() || 'Round', prize: (r.prize || '').trim() || null }))
        .sort((a, b) => String(a.start).localeCompare(String(b.start))),
      // Only people on a picked team's roster — a stale id (team unpicked, rep
      // moved away) would otherwise silently zero them if they resurfaced.
      excluded_ids: isTeamAvg ? (form.excluded_ids || []).filter(id => rosterIds.has(id)) : [],
      active: competition?.active ?? true,
    })
    setSaving(false)
  }

  const nameOf = (id) => users.find(u => u.id === id)?.name ?? '—'

  // THE RAIL AND THE PREVIEW READ ONE ENGINE (Decision 8). Recomputed on every
  // keystroke, which is why `contestAnswers` is pure and never throws on a
  // half-filled form.
  const answers = useMemo(() => contestAnswers(form, { users, todayISO: todayISO() }), [form, users])

  // Jumping back from the rail sets the MODAL's own scrollTop rather than
  // calling scrollIntoView, which walks every scrollable ancestor and would
  // yank the page behind the dialog. Same reason MyLocker scrolls its own box.
  const sheetRef = useRef(null)
  const jumpTo = (key) => {
    const box = sheetRef.current
    const target = box?.querySelector(`[data-field="${key}"]`)
    if (!box || !target) return
    const top = target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    box.scrollTo({ top: Math.max(0, top - 12), behavior: 'smooth' })
    target.querySelector('input,select,textarea,button')?.focus({ preventScroll: true })
  }

  return (
    // z-[60] so the sheet covers the mobile bottom nav; full height on phones with a sticky action bar.
    <div className="fixed inset-0 z-[60] flex flex-col justify-end md:justify-center md:items-center md:p-4">
      <div className="absolute inset-0" style={{ background: 'rgba(0,0,0,0.62)', backdropFilter: 'blur(3px)' }} onClick={onClose} />
      {/* WIDER AT xl so the rail and the preview have somewhere to live. Below
          that the modal is exactly what it was — every Decision 8 layout is a
          SECOND rendering, never a replacement. */}
      <div ref={sheetRef} className="relative w-full md:max-w-4xl xl:max-w-6xl h-[100dvh] md:h-auto md:max-h-[95dvh] rounded-none md:rounded-2xl overflow-y-auto flex flex-col"
        style={{ ...SURFACE.card, boxShadow: 'var(--card-shadow), 0 24px 60px rgba(0,0,0,0.55)', color: 'var(--tx)' }}
        role="dialog" aria-modal="true" aria-label={competition ? 'Edit Competition' : 'New Competition'}>
        <div className="flex items-center justify-between px-4 md:px-6 py-3 md:py-4 sticky top-0 z-10"
          style={{ background: 'var(--card)', borderBottom: '1px solid var(--line)' }}>
          <h2 className="text-[15px] font-bold text-bank-tx">{competition ? 'Edit Competition' : 'New Competition'}</h2>
          <IconButton onClick={onClose} aria-label="Close"><X size={16} /></IconButton>
        </div>

        <form onSubmit={handleSubmit} className="p-4 md:p-6 space-y-4 flex-1 flex flex-col">
        <div className="xl:flex xl:gap-6 xl:items-start">
        <BuilderRail answers={answers} onJump={jumpTo} />
        {/* The fields keep their own spacing; the row above only places them. */}
        <div className="space-y-4 xl:flex-1 xl:min-w-0">
          <div data-field="name"><Field label="Name *">
            <Inp required value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Top Closer — March" />
          </Field></div>

          {/* The stake, in a few words (migration 064). It used to live inside
              the Rules paragraph, where nothing could read it out, so no
              contest showed what it was for above the fold. */}
          <div data-field="prize"><Field label="Prize">
            <Inp value={form.prize} onChange={e => set('prize', e.target.value)}
              placeholder={form.goal_mode === 'locker' ? 'The headline prize at the top of the ladder' : 'e.g. Steak dinner · Half-day Friday · $250'} />
          </Field></div>

          {/* "WHAT ARE YOU RUNNING?" REPLACES "TYPE" as the first thing you
              meet (Decision 7c). The interesting contests are PRODUCTS of two
              dropdowns — "self-gen deals" is Deals closed × Solo only — so
              nobody could discover them by reading either list. These set the
              dropdowns behind the scenes, and "Something else" keeps every
              combination, so NOTHING IS REMOVED. */}
          <div data-field="running"><Field label="What are you running?">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {COMP_TEMPLATES.map(t => {
                const on = tpl === t.key
                return (
                  <button key={t.key} type="button" onClick={() => pickTemplate(t.key)}
                    aria-pressed={on} title={t.hint}
                    className="px-2.5 py-2 min-h-[44px] rounded-xl text-left text-[13px] font-semibold transition-colors"
                    style={on
                      // GOLD_WASH, not a hand-rolled colour: `var(--accent)`
                      // does not exist in this stylesheet, so a shorthand
                      // naming it is DROPPED ENTIRELY and the selected chip
                      // renders with no box at all. Measured, not eyeballed.
                      ? { ...GOLD_WASH, color: 'var(--tx)' }
                      : { ...SURFACE.well, color: 'var(--mu)' }}>
                    {t.label}
                  </button>
                )
              })}
            </div>
          </Field></div>
          {tplHint && <p className="text-[13px] text-bank-mu -mt-2">{tplHint}</p>}

          <div className="grid grid-cols-2 gap-3" data-field="who">
            <Field label="Type">
              <Sel value={form.type} onChange={e => changeType(e.target.value)}>
                {COMP_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
              </Sel>
            </Field>
            <Field label="Metric" data-field="scored">
              <Sel value={form.metric} onChange={e => changeMetric(e.target.value)}>
                {COMP_METRICS.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
              </Sel>
            </Field>
            <Field label="Start date" data-field="when">
              <DateField value={form.start_date} onChange={e => set('start_date', e.target.value)} style={inputStyle} />
            </Field>
            <Field label="End date">
              <DateField value={form.end_date} onChange={e => set('end_date', e.target.value)} style={inputStyle} />
            </Field>
          </div>
          {/* WHAT THE FIELDS ABOVE ACTUALLY MEAN. Four abstract dropdowns with
              one line of explanation between them is what made this modal
              read as cheap; "revenue" in particular has a specific meaning
              here that has caused real bugs elsewhere. */}
          <p className="text-[13px] text-bank-mu -mt-2">
            {isRate
              ? 'A rate out of appointments the CRM recorded. Set a minimum below, or one appointment closed is 100%.'
              : isAppt
              ? 'Appointments from RepCard. Set counts on the day it was booked; ran, on the day it happened.'
              : form.metric === 'deals'
              ? 'Deals count by their closing date. Canceled and hidden jobs never count.'
              : 'Revenue is baseline — the same figure the Dashboard uses, never the job price.'}
            {runDays != null && ` Runs ${runDays} day${runDays === 1 ? '' : 's'}.`}
          </p>

          {/* Goal: race vs. reach a target */}
          <div className="grid grid-cols-2 gap-3" data-field="win">
            <Field label="Goal">
              <Sel value={form.goal_mode} onChange={e => set('goal_mode', e.target.value)}>
                {goalModes.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
              </Sel>
            </Field>
            {form.goal_mode === 'target' && (
              <Field label={isRate
                ? `Target (${form.metric === 'close_ratio' ? 'close ratio' : 'show rate'} %)`
                : isAppt
                ? (isTeamAvg ? 'Target (avg appointments per rep)' : 'Target (appointments)')
                : isTeamAvg
                ? (form.metric === 'deals' ? 'Target (avg deals per rep)' : 'Target (avg $ baseline per rep)')
                : (form.metric === 'deals' ? 'Target (deals)' : 'Target ($ baseline)')}>
                <Inp type="number" step="any" min="0" value={form.goal_target}
                  onChange={e => set('goal_target', e.target.value)}
                  placeholder={isRate ? 'e.g. 40' : isAppt ? 'e.g. 60' : isTeamAvg ? (form.metric === 'deals' ? 'e.g. 4' : 'e.g. 25000') : (form.metric === 'deals' ? 'e.g. 20' : 'e.g. 100000')} />
              </Field>
            )}
          </div>

          {/* ── Prize locker: the ladder (migration 063) ──────────────────── */}
          {form.goal_mode === 'locker' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <FieldLabel>Prize ladder</FieldLabel>
                <button type="button" onClick={addTier} className={linkBtn}><Plus size={12} /> Add prize</button>
              </div>

              {/* The generator. Fifteen rungs typed by hand is the reason
                  people give up on a feature like this. */}
              <div className="p-2.5 grid grid-cols-2 md:grid-cols-[1fr_1fr_80px_1fr_auto] gap-1.5 items-center" style={PANEL}>
                <input type="number" step="any" min="0" value={gen.from} onChange={e => setGen(g => ({ ...g, from: e.target.value }))}
                  placeholder={form.metric === 'deals' ? 'First (e.g. 2)' : 'First (e.g. 25000)'} aria-label="First prize at"
                  style={WELL_INPUT} className={smallIn} />
                <input type="number" step="any" min="0" value={gen.to} onChange={e => setGen(g => ({ ...g, to: e.target.value }))}
                  placeholder={form.metric === 'deals' ? 'Last (e.g. 40)' : 'Last (e.g. 460000)'} aria-label="Last prize at"
                  style={WELL_INPUT} className={smallIn} />
                <input type="number" min="1" max="50" value={gen.count} onChange={e => setGen(g => ({ ...g, count: e.target.value }))}
                  aria-label="How many prizes" style={WELL_INPUT} className={smallIn} />
                <select value={gen.curve} onChange={e => setGen(g => ({ ...g, curve: e.target.value }))}
                  aria-label="Spacing" style={WELL_INPUT} className={`${smallIn} appearance-none`}>
                  <option value="even">Even steps</option>
                  <option value="steep">Steepening</option>
                </select>
                <SecondaryButton type="button" onClick={generateTiers} className="col-span-2 md:col-span-1 justify-center">
                  Generate
                </SecondaryButton>
              </div>

              {form.tiers.length === 0 ? (
                <p className="text-[13px] text-bank-mu px-3 py-2.5" style={PANEL}>
                  No prizes yet. Set the first and last numbers above and generate the ladder, then name each prize — or add them one at a time.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {form.tiers.map((t, i) => (
                    <div key={t.id} className="p-2.5 grid grid-cols-[44px_1fr_96px_96px_auto] gap-1.5 items-center" style={PANEL}>
                      {/* The photo IS the control — clicking it opens the picker. */}
                      <label className="w-11 h-11 rounded-xl overflow-hidden grid place-items-center cursor-pointer"
                        style={{ ...WELL_INPUT, borderStyle: t.image ? 'solid' : 'dashed' }}
                        title={t.image ? 'Replace photo' : 'Add a photo'}>
                        {t.image
                          ? <img src={t.image} alt="" className="w-full h-full object-cover" />
                          : <span className="text-[9px] leading-tight text-bank-fa text-center px-0.5">Add<br />photo</span>}
                        <input type="file" accept="image/*" className="hidden"
                          aria-label={`Photo for prize ${i + 1}`}
                          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) pickPhoto(t.id, f) }} />
                      </label>
                      <input value={t.prize} onChange={e => patchTier(t.id, { prize: e.target.value })}
                        placeholder="Prize (e.g. Yeti Rambler)" aria-label={`Prize ${i + 1}`}
                        style={WELL_INPUT} className={smallIn} />
                      {/* A METRIC PER PRIZE (067) — the ladder may mix them. */}
                      <select value={t.metric || form.metric}
                        onChange={e => patchTier(t.id, { metric: e.target.value })}
                        aria-label={`Prize ${i + 1} metric`} style={WELL_INPUT} className={`${smallIn} appearance-none`}>
                        <option value="revenue">Revenue</option>
                        <option value="deals">Deals</option>
                      </select>
                      <input type="number" step="any" min="0" value={t.at}
                        onChange={e => patchTier(t.id, { at: e.target.value })}
                        placeholder={(t.metric || form.metric) === 'deals' ? 'deals' : '$ baseline'}
                        aria-label={`Prize ${i + 1} unlocks at`}
                        style={WELL_INPUT} className={`${smallIn} tabular-nums`} />
                      <span className="flex items-center gap-0.5 justify-self-end">
                        <IconButton onClick={() => moveTier(t.id, -1)} disabled={i === 0}
                          title="Move up" aria-label={`Move prize ${i + 1} up`}><ChevronUp size={13} /></IconButton>
                        <IconButton onClick={() => moveTier(t.id, 1)} disabled={i === form.tiers.length - 1}
                          title="Move down" aria-label={`Move prize ${i + 1} down`}><ChevronDown size={13} /></IconButton>
                        <IconButton onClick={() => removeTier(t.id)} title="Remove prize"
                          aria-label={`Remove prize ${i + 1}`}><Trash2 size={13} /></IconButton>
                      </span>
                    </div>
                  ))}
                  {photoErr && <p className="text-[13px]" style={{ color: 'var(--neg)' }}>{photoErr}</p>}
                  <p className="text-[13px] text-bank-mu">
                    Everyone who reaches a number earns that prize, and <strong className="text-bank-tx">every prize they pass stays earned</strong> — the locker fills up, nothing is taken back if someone overtakes them. <strong className="text-bank-tx">The order you set here is the order reps see</strong>, biggest prize at the top of their locker — with a metric per prize the list can{String.fromCharCode(8217)}t sort itself, since a dollar target and a deal count have no order between them.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Credit: how setter/closer are attributed. The worked deal sits
              BESIDE the dropdown on a laptop — it is the explanation for that
              one control, so it must never be placed away from it. A GLOBAL
              two-column grid was tried and reverted: auto-placement pairs
              blocks by row, which separated these two and left a column of
              dead space. */}
          <div className="space-y-4 lg:space-y-0 lg:grid lg:grid-cols-2 lg:gap-x-5 lg:items-start">
          <Field label="Who gets credit" data-field="credit">
            <Sel value={form.credit_mode} onChange={e => set('credit_mode', e.target.value)}>
              {COMP_CREDIT_MODES.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Sel>
          </Field>
          {/* ONE WORKED DEAL instead of six names. Every figure here is
              COMPUTED BY THE REAL SCORER, so the table cannot claim something
              a contest would not pay. The last row teaches what is otherwise
              undiscoverable without saving a contest and looking at it: under
              Solo only, a deal with two people on it does not count at all.
              Columns are aligned so the rules compare by scanning down. */}
          {!isAppt && (
            <div className="px-3 py-2.5 space-y-1.5" style={PANEL}>
              <p className="text-[13px] text-bank-mu">
                Jeremy sets it, Stephen closes it, {fmt(10000)}:
              </p>
              <div className="grid grid-cols-[1fr_88px_88px] gap-x-2 text-[13px]">
                <span className="text-bank-fa">Rule</span>
                <span className="text-bank-fa text-right">Jeremy</span>
                <span className="text-bank-fa text-right">Stephen</span>
                {creditRows.map(r => {
                  const on = r.key === form.credit_mode
                  const cell = (v) => v > 0 ? fmt(v) : '—'
                  return (
                    <Fragment key={r.key}>
                      <span className={on ? 'text-bank-tx font-semibold' : 'text-bank-mu'}>{r.rule}</span>
                      <span className={`text-right tabular-nums ${on ? 'text-bank-tx font-semibold' : 'text-bank-mu'}`}>{cell(r.setter)}</span>
                      <span className={`text-right tabular-nums ${on ? 'text-bank-tx font-semibold' : 'text-bank-mu'}`}>{cell(r.closer)}</span>
                    </Fragment>
                  )
                })}
              </div>
            </div>
          )}
          </div>
          {form.credit_mode === 'lead_bonus' && (
            <div className="px-3 py-3 space-y-2" style={PANEL}>
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-bank-mu">Setter 100%</span>
                <span className="text-bank-mu">Closer {Math.round((Number(form.credit_split_pct) || 0) * 100)}%</span>
              </div>
              <input type="range" min="0" max="100" step="5" aria-label="Closer share on a lead"
                value={Math.round((Number(form.credit_split_pct) || 0) * 100)}
                onChange={e => set('credit_split_pct', Number(e.target.value) / 100)}
                className={SLIDER} />
              <p className="text-[13px] text-bank-mu">
                The setter always keeps a full credit; the closer earns this much on top for closing
                someone else&rsquo;s lead, so one lead is worth{' '}
                {(1 + (Number(form.credit_split_pct) || 0)).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} to the contest.
                A self-gen counts once &mdash; no lead changed hands.
                {(form.type === 'team' || form.type === 'squads' || form.type === 'team_avg') &&
                  ' On a team contest a deal still counts once, so this only changes individual standings.'}
              </p>
            </div>
          )}
          {form.credit_mode === 'split' && (
            <div className="px-3 py-3 space-y-2" style={PANEL}>
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-bank-mu">Setter {Math.round((1 - (Number(form.credit_split_pct) || 0)) * 100)}%</span>
                <span className="text-bank-mu">Closer {Math.round((Number(form.credit_split_pct) || 0) * 100)}%</span>
              </div>
              <input type="range" min="0" max="100" step="5" aria-label="Closer share of a split"
                value={Math.round((Number(form.credit_split_pct) || 0) * 100)}
                onChange={e => set('credit_split_pct', Number(e.target.value) / 100)}
                className={SLIDER} />
              <p className="text-[13px] text-bank-mu">On a lead (setter ≠ closer), each earns this share of the deal toward the contest. Self-gen deals count fully for the one rep.</p>
            </div>
          )}


          {/* ── PRIZES BY PLACE (Decision 7f, migration 069) ─────────────────
              `competitions.prize` (064) is ONE line, so 2nd place was worth
              nothing. Per Keaton: a prize per place plus a LAST-place line,
              which he already runs ("loser buys lunch"). The reason it earns
              its keep is the gap line on the board — "$3,100 behind 2nd" only
              means something when 2nd is worth something. */}
          <Field label="Prizes by place">
            <div className="space-y-2">
              {prizeRows.length === 0 && (
                <p className="text-[13px] text-bank-mu">
                  Nothing set. The contest still shows its headline prize above; add places here to
                  say what 2nd, 3rd — or last — is worth.
                </p>
              )}
              {prizeRows.map((r, i) => {
                const isLast = /^last/i.test(String(r.place))
                return (
                  <div key={`${r.place}-${i}`} className="flex items-center gap-2">
                    <span className="w-12 flex-shrink-0 text-[13px] font-bold tabular-nums"
                      style={{ color: isLast ? 'var(--fa)' : 'var(--gold-tx)' }}>
                      {placeLabel(r.place)}
                    </span>
                    <input value={r.prize ?? ''} onChange={e => setPrizeAt(i, e.target.value)}
                      placeholder={isLast ? 'Buys lunch' : 'Steak dinner'}
                      aria-label={`${placeLabel(r.place)} place prize`}
                      style={WELL_INPUT} className={`${smallIn} flex-1 min-w-0`} />
                    <IconButton onClick={() => removePrizeAt(i)} title={`Remove ${placeLabel(r.place)}`}>
                      <Trash2 size={14} />
                    </IconButton>
                  </div>
                )
              })}
              <div className="flex flex-wrap items-center gap-2">
                <SecondaryButton type="button" compact onClick={addPlace}>
                  <Plus size={13} /> Add a place
                </SecondaryButton>
                {!hasLast && (
                  <SecondaryButton type="button" compact onClick={addLast}>
                    <Plus size={13} /> Add last place
                  </SecondaryButton>
                )}
              </div>
              <p className="text-[13px] text-bank-fa">
                Reps see these on the board, and each standings row shows what it is in line for.
                Last place needs at least two entrants — in a field of one, first and last are the
                same person.
              </p>
            </div>
          </Field>

          {/* ── EXCLUSIONS (Decision 7d, migration 069) ──────────────────────
              Per Keaton: "things that dont count: such as deals below x
              revenue, cancels, status is x, etc." It closes a real hole —
              nothing stopped a rep winning a deal-count contest on five tiny
              jobs. Named "Exclusions" on BOTH sides deliberately: a rep and an
              admin must read the same heading when there is a dispute. */}
          <Field label="Exclusions — what doesn't count" data-field="limits">
            <div className="px-3 py-3 space-y-3" style={PANEL}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-[13px] text-bank-mu">Smallest deal that scores</span>
                  <Inp type="number" step="any" min="0" placeholder="No minimum"
                    value={form.exclusions?.min_deal ?? ''}
                    onChange={e => setX('min_deal', e.target.value)} />
                </label>
                {/* A rate is meaningless without a floor: one appointment
                    closed is a 100% close rate and wins the contest. */}
                {isRate && (
                  <label className="block">
                    <span className="text-[13px] text-bank-mu">Fewest appointments to qualify</span>
                    <Inp type="number" step="1" min="0" placeholder="No minimum"
                      value={form.exclusions?.min_volume ?? ''}
                      onChange={e => setX('min_volume', e.target.value)} />
                  </label>
                )}
              </div>

              {pickableStatuses.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-[13px] text-bank-mu">Which statuses count</span>
                  <div className="flex flex-wrap gap-1.5">
                    {pickableStatuses.map(st => {
                      const list = form.exclusions?.statuses
                      const on = !Array.isArray(list) || list.length === 0 || list.includes(st)
                      return (
                        <button key={st} type="button" aria-pressed={on}
                          onClick={() => toggleX('statuses', st, pickableStatuses)}
                          className="px-2.5 py-1.5 min-h-[36px] rounded-lg text-[13px]"
                          style={chipStyle(on)}>{st}</button>
                      )
                    })}
                  </div>
                </div>
              )}

              {offices.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-[13px] text-bank-mu">Which offices count</span>
                  <div className="flex flex-wrap gap-1.5">
                    {offices.map(o => {
                      const list = form.exclusions?.offices
                      const on = !Array.isArray(list) || list.length === 0 || list.includes(o)
                      return (
                        <button key={o} type="button" aria-pressed={on}
                          onClick={() => toggleX('offices', o, offices)}
                          className="px-2.5 py-1.5 min-h-[36px] rounded-lg text-[13px]"
                          style={chipStyle(on)}>{o}</button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* CANCELED AND HIDDEN ARE LOCKED, READ FROM THE ENGINE. They are
                  already excluded everywhere by `countsInTotals`; a second
                  switch here would be a second copy of that rule, and the two
                  would eventually disagree. Showing them is how the existing
                  behaviour stops being invisible. */}
              <div className="pt-1 space-y-1">
                <div className="flex flex-wrap gap-1.5 items-center">
                  <span className="px-2.5 py-1.5 rounded-lg text-[13px] text-bank-fa"
                    style={{ border: '1px dashed var(--line)' }}>Canceled — never counts</span>
                  <span className="px-2.5 py-1.5 rounded-lg text-[13px] text-bank-fa"
                    style={{ border: '1px dashed var(--line)' }}>Hidden — never counts</span>
                </div>
                <p className="text-[13px] text-bank-mu">
                  Those two are always excluded, here and everywhere else on the site.
                  A deal that cancels mid-contest drops out of the standings then and there.
                </p>
              </div>
            </div>
          </Field>

          <Field label="Description">
            <Inp value={form.description} onChange={e => set('description', e.target.value)} placeholder="Short summary shown on the card" />
          </Field>
          <Field label="Rules">
            <textarea value={form.rules} onChange={e => set('rules', e.target.value)} rows={2}
              placeholder="How it's scored, the prize, fine print…" style={inputStyle}
              className="w-full px-3 py-2 rounded-lg text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none resize-none" />
          </Field>

          {isSquads && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className={eyebrow}>Sides — group teams &amp; reps</label>
                <button type="button" onClick={addSide} className={linkBtn}><Plus size={12} /> Add side</button>
              </div>
              {form.sides.length === 0 && (
                <p className="text-[13px] text-bank-mu px-3 py-2.5" style={PANEL}>
                  Add at least two sides. Each side can be one team, several teams grouped together, individual reps, or any mix.
                </p>
              )}
              <div className="space-y-2">
                {form.sides.map(s => (
                  <div key={s.id} className="p-3 space-y-2" style={PANEL}>
                    <div className="flex items-center gap-2">
                      <input value={s.name} onChange={e => patchSide(s.id, { name: e.target.value })} placeholder="Side name" aria-label="Side name"
                        style={WELL_INPUT} className={`${smallIn} flex-1 font-semibold`} />
                      <IconButton onClick={() => removeSide(s.id)} title="Remove side" aria-label="Remove side"><Trash2 size={13} /></IconButton>
                    </div>
                    <div>
                      <p className={`${eyebrow} mb-1`}>Whole teams</p>
                      <div className="flex flex-wrap gap-1.5">
                        {teamHeads.map(h => {
                          const on = (s.team_ids || []).includes(h.id)
                          return (
                            <button key={h.id} type="button" onClick={() => patchSide(s.id, { team_ids: toggleIn(s.team_ids, h.id) })}
                              aria-pressed={on} className={chip(on)} style={chipStyle(on)}>
                              {teamLabel(h)}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                    <details>
                      <summary className="text-[13px] text-bank-mu cursor-pointer hover:text-bank-tx select-none min-h-[44px] md:min-h-0 flex items-center">
                        Individual reps ({(s.rep_ids || []).length} added)
                      </summary>
                      <div className="mt-1.5 rounded-lg max-h-40 overflow-y-auto" style={WELL_INPUT}>
                        {sellers.map(u => {
                          const on = (s.rep_ids || []).includes(u.id)
                          return (
                            <button key={u.id} type="button" onClick={() => patchSide(s.id, { rep_ids: toggleIn(s.rep_ids, u.id) })}
                              aria-pressed={on} className={checkRow}>
                              <Box on={on} />
                              <span className="text-[13px] text-bank-tx">{u.name}</span>
                              <span className="text-[12px] text-bank-fa ml-auto uppercase">{u.role}</span>
                            </button>
                          )
                        })}
                      </div>
                      <p className="text-[13px] text-bank-mu mt-1">Adds a rep on top of the whole teams — e.g. an unmanaged rep joining a side.</p>
                    </details>
                  </div>
                ))}
              </div>
              {form.sides.length > 0 && (
                <details className="mt-2">
                  <summary className="text-[13px] text-bank-mu cursor-pointer hover:text-bank-tx select-none min-h-[44px] md:min-h-0 flex items-center">Manual score overrides (optional)</summary>
                  <div className="mt-2 space-y-1.5">
                    {form.sides.map(s => (
                      <div key={s.id} className="flex items-center gap-2">
                        <span className="text-[13px] text-bank-mu flex-1 truncate">{s.name || 'Unnamed side'}</span>
                        <input type="number" step="any" value={form.manual_scores?.[s.id] ?? ''} aria-label={`Manual score for ${s.name || 'side'}`}
                          onChange={e => setManual(s.id, e.target.value)} placeholder="auto"
                          style={inputStyle} className={`${smallIn} w-28 text-right`} />
                      </div>
                    ))}
                    <p className="text-[13px] text-bank-mu">Leave blank to use the value calculated from deals.</p>
                  </div>
                </details>
              )}
              <p className="text-[13px] text-bank-mu mt-1.5">
                Team membership follows the sale date — a deal counts for the side its rep's team owned when it was sold, so mid-contest roster moves never rewrite the score.
              </p>
            </div>
          )}

          {isOrg ? (
            <p className="text-[13px] text-bank-mu px-3 py-2.5" style={PANEL}>
              One score for the whole company — every deal that sells in the window counts toward it,
              once, at full value. Nobody is ranked and there is nobody to pick. The card shows how far
              along the company is and who has put what into it.
            </p>
          ) : form.type === 'company' ? (
            <p className="text-[13px] text-bank-mu px-3 py-2.5" style={PANEL}>
              Company-wide automatically includes every rep and manager — no need to pick participants.
            </p>
          ) : isSquads ? null : (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className={eyebrow}>
                  {form.type === 'team' ? 'Teams (pick managers)' : isTeamAvg ? 'Teams competing' : 'Participants'}
                </label>
                <span className="text-[13px] font-semibold text-bank-gold-tx">{form.participant_ids.length} in</span>
              </div>

              {/* WHO IS IN, visible without scrolling. "6 selected" was the
                  only feedback the old list gave, so checking your picks meant
                  scrolling back through 26 rows looking for ticks. */}
              {form.participant_ids.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {form.participant_ids.map(id => (
                    <span key={id} className="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-full text-[13px] font-semibold text-bank-gold-tx" style={GOLD_WASH}>
                      {pickLabel(id)}
                      <button type="button" onClick={() => togglePick(id)} aria-label={`Remove ${pickLabel(id)}`}
                        className="w-5 h-5 inline-flex items-center justify-center rounded-full text-bank-mu hover:text-bank-tx transition-colors">
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  <button type="button" onClick={() => set('participant_ids', [])}
                    className="px-2 py-1 text-[13px] font-semibold text-bank-mu hover:text-bank-tx transition-colors">Clear all</button>
                </div>
              )}

              {/* Search, once the list is long enough to be worth searching. */}
              {pickBase.length > 6 && (
                <div className="flex items-center gap-2 px-2.5 mb-2 rounded-lg" style={{ ...SURFACE.well, borderRadius: 10 }}>
                  <Search size={13} className="text-bank-fa flex-shrink-0" />
                  <input type="text" value={pickQuery} onChange={e => setPickQuery(e.target.value)}
                    placeholder={isTeamPick ? 'Search teams…' : 'Search people or teams…'} aria-label="Search people"
                    className="flex-1 bg-transparent border-0 py-2 min-h-[40px] text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none" />
                  {pickQuery && (
                    <button type="button" onClick={() => setPickQuery('')} aria-label="Clear search"
                      className="text-bank-mu hover:text-bank-tx transition-colors flex-shrink-0"><X size={12} /></button>
                  )}
                </div>
              )}

              <div className="rounded-lg max-h-72 overflow-y-auto" style={PANEL}>
                {pickGroups.map(g => {
                  const ids = g.people.map(u => u.id)
                  const inGroup = ids.filter(id => picked.has(id)).length
                  const allIn = inGroup === ids.length
                  return (
                    <div key={g.key}>
                      {grouped && (
                        <div className="sticky top-0 z-[1] flex items-center gap-2.5 px-3 py-1.5 border-b border-bank-line" style={SURFACE.raise}>
                          <span className="text-[13px] font-bold text-bank-tx min-w-0 truncate">{g.label}</span>
                          <span className="text-[12px] text-bank-fa whitespace-nowrap tabular-nums">{inGroup} of {ids.length} in</span>
                          <button type="button" onClick={() => toggleGroup(g)}
                            className="ml-auto text-[13px] font-semibold text-bank-gold-tx hover:underline whitespace-nowrap min-h-[32px]">
                            {allIn ? 'Remove all' : `Add all ${ids.length}`}
                          </button>
                        </div>
                      )}
                      {g.people.map(u => {
                        const on = picked.has(u.id)
                        const tag = rowTag(u)
                        return (
                          <button key={u.id} type="button" onClick={() => togglePick(u.id)} aria-pressed={on} className={checkRow}>
                            <Box on={on} />
                            <span className="text-[13px] text-bank-tx min-w-0 truncate">{isTeamPick ? teamLabel(u) : u.name}</span>
                            {tag && (
                              <span className="text-[11px] font-bold uppercase tracking-wide px-1.5 rounded-full whitespace-nowrap flex-shrink-0"
                                style={{ color: tag.color, border: `1px solid color-mix(in srgb, ${tag.color} 45%, transparent)` }}>{tag.text}</span>
                            )}
                            <span className="text-[12px] text-bank-fa ml-auto uppercase flex-shrink-0">{u.role}</span>
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
                {shownCount === 0 && (
                  <div className="px-3 py-3 text-[13px] text-bank-mu">
                    {pickQuery ? `Nobody matches “${pickQuery}”.` : 'No people available.'}
                  </div>
                )}
              </div>

              {/* The escape hatch, named rather than silent — a list that just
                  drops people must say that it did. */}
              {goneHidden > 0 && (
                <div className="flex items-center justify-between gap-3 mt-1.5">
                  <p className="text-[13px] text-bank-mu">
                    {showGone
                      ? `${goneHidden} deactivated ${goneHidden === 1 ? 'person is' : 'people are'} listed.`
                      : `${goneHidden} deactivated ${goneHidden === 1 ? 'person is' : 'people are'} not listed.`}
                  </p>
                  <button type="button" onClick={() => setShowGone(s => !s)}
                    className="text-[13px] font-semibold text-bank-mu hover:text-bank-tx underline whitespace-nowrap min-h-[32px]">
                    {showGone ? 'Hide them' : 'Show them anyway'}
                  </button>
                </div>
              )}

              {/* Team Average: who counts toward each team's average. Untick a
                  part-timer and they leave BOTH sides — their deals stop
                  counting for the team and they stop counting as a rep. */}
              {isTeamAvg && form.participant_ids.length > 0 && (
                <div className="mt-3">
                  <div className="flex items-center justify-between mb-1.5">
                    <label className={eyebrow}>Who counts toward the average</label>
                    <span className="text-[13px] text-bank-mu">{form.excluded_ids?.length || 0} left out</span>
                  </div>
                  <div className="rounded-lg divide-y divide-bank-line max-h-72 overflow-y-auto" style={PANEL}>
                    {form.participant_ids.map(hid => {
                      const head = users.find(u => u.id === hid)
                      if (!head) return null
                      const roster = rosterOf(head)
                      const counted = roster.filter(u => !excluded.has(u.id)).length
                      return (
                        <div key={hid} className="px-3 py-2">
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-[13px] font-semibold text-bank-tx">{teamLabel(head)}</span>
                            <span className="text-[13px] text-bank-mu">{counted} of {roster.length} count</span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {roster.map(u => {
                              const on = !excluded.has(u.id)
                              return (
                                <button key={u.id} type="button" onClick={() => toggleExcluded(u.id)} aria-pressed={on}
                                  title={on ? 'Counts — click to leave out' : 'Left out — click to count'}
                                  className={`px-2.5 py-1.5 min-h-[44px] md:min-h-0 rounded-full text-[13px] font-medium transition-colors ${on ? 'text-bank-gold-tx' : 'text-bank-fa line-through'}`}
                                  style={chipStyle(on)}>
                                  {u.name}
                                  {u.id === head.id ? <span className="text-[12px] uppercase tracking-wide opacity-70"> · {u.role}</span> : ''}
                                  {u.active === false ? <span className="text-[12px] uppercase tracking-wide opacity-70"> · deactivated</span> : ''}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                    {strayExcluded.length > 0 && (
                      <div className="px-3 py-2">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-[13px] font-semibold" style={{ color: 'var(--warn)' }}>Also left out (not on a picked team)</span>
                          <span className="text-[13px] text-bank-mu">dropped on save</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {strayExcluded.map(id => (
                            <button key={id} type="button" onClick={() => toggleExcluded(id)} title="Click to remove from the left-out list"
                              className="px-2.5 py-1.5 min-h-[44px] md:min-h-0 rounded-full text-[13px] font-medium text-bank-fa line-through" style={{ border: '1px solid var(--line)' }}>
                              {nameOf(id)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  <p className="text-[13px] text-bank-mu mt-1.5">
                    Each team's score is its {form.metric === 'deals' ? 'deal count' : 'baseline revenue'} ÷ the people who count.
                    Someone left out contributes no deals and isn't counted as a rep. Listed: everyone on the team as of the
                    contest's end (today while it runs) plus anyone who earned credit in the window — the same people the score divides by.
                    Set the dates first so the list matches the contest.
                  </p>
                </div>
              )}

              {/* Optional manual score overrides */}
              {form.participant_ids.length > 0 && (
                <details className="mt-2">
                  <summary className="text-[13px] text-bank-mu cursor-pointer hover:text-bank-tx select-none min-h-[44px] md:min-h-0 flex items-center">Manual score overrides (optional)</summary>
                  <div className="mt-2 space-y-1.5">
                    {form.participant_ids.map(id => (
                      <div key={id} className="flex items-center gap-2">
                        <span className="text-[13px] text-bank-mu flex-1 truncate">{isTeamPick ? teamLabel(users.find(x => x.id === id)) : nameOf(id)}</span>
                        <input type="number" step="any" value={form.manual_scores?.[id] ?? ''} aria-label="Manual score"
                          onChange={e => setManual(id, e.target.value)} placeholder="auto"
                          style={inputStyle} className={`${smallIn} w-28 text-right`} />
                      </div>
                    ))}
                    <p className="text-[13px] text-bank-mu">Leave blank to use the value calculated from deals.</p>
                  </div>
                </details>
              )}
            </div>
          )}

          {/* ── Rounds (optional, any type) ── */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className={eyebrow}>Rounds (optional)</label>
              <div className="flex items-center gap-3">
                {form.start_date && form.end_date && (
                  <button type="button" onClick={autoWeeklyRounds}
                    className="text-[13px] font-semibold text-bank-mu hover:text-bank-tx transition-colors min-h-[44px] md:min-h-0"
                    title="One round per Sun–Sat week across the competition dates">
                    Auto-split into weeks
                  </button>
                )}
                <button type="button" onClick={addRound} className={linkBtn}><Plus size={12} /> Add round</button>
              </div>
            </div>
            {form.rounds.length === 0 ? (
              <p className="text-[13px] text-bank-mu px-3 py-2.5" style={PANEL}>
                No rounds — the competition runs as one race. Add rounds to give each stretch its own dates and prize (every round starts fresh at zero).
              </p>
            ) : (
              <div className="space-y-1.5">
                {form.rounds.map(r => (
                  <div key={r.id} className="p-2.5 grid grid-cols-2 md:grid-cols-[110px_1fr_1fr_1.4fr_44px] gap-1.5 items-center" style={PANEL}>
                    <input value={r.name} onChange={e => patchRound(r.id, { name: e.target.value })} placeholder="Round name" aria-label="Round name"
                      style={WELL_INPUT} className={`${smallIn} font-semibold`} />
                    <DateField value={r.start} onChange={e => patchRound(r.id, { start: e.target.value })} aria-label="Round start"
                      style={WELL_INPUT} className={smallIn} />
                    <DateField value={r.end} onChange={e => patchRound(r.id, { end: e.target.value })} aria-label="Round end"
                      style={WELL_INPUT} className={smallIn} />
                    <input value={r.prize} onChange={e => patchRound(r.id, { prize: e.target.value })} placeholder="Prize (e.g. $250)" aria-label="Round prize"
                      style={WELL_INPUT} className={`${smallIn} col-span-2 md:col-span-1`} />
                    <IconButton onClick={() => removeRound(r.id)} title="Remove round" aria-label="Remove round" className="justify-self-end"><Trash2 size={13} /></IconButton>
                  </div>
                ))}
                <p className="text-[13px] text-bank-mu">Each round is scored fresh from zero; overall standings across the whole date range show alongside. Winners are auto-crowned when a round ends — you can override on the card for ties.</p>
              </div>
            )}
          </div>

        </div>
        {/* ON A PHONE THE FLEX IS A BLOCK, so the preview simply stacks at the
            end of the form — which is where 7c put it when the phone version
            was drawn ("a live preview card sits under the form"). One element,
            two placements; rendering it twice would put two copies in the DOM
            and let them disagree. */}
        <ContestPreview answers={answers} comp={form} className="mt-4 xl:mt-0" />
        </div>

          {/* Actions — on phones this bar sticks to the bottom of the sheet */}
          <div className="sticky bottom-0 -mx-4 md:mx-0 px-4 md:px-0 pt-3 pb-3 md:pb-0 mt-auto flex gap-3 md:static"
            style={{ background: 'var(--card)', borderTop: '1px solid var(--line)', paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
            <PrimaryButton type="submit" disabled={saving || !form.name.trim()} className="flex-1 py-3 text-[14px]">
              {saving ? 'Saving…' : competition ? 'Save changes' : 'Create competition'}
            </PrimaryButton>
            <SecondaryButton type="button" onClick={onClose} className="px-6 min-h-[44px]">Cancel</SecondaryButton>
          </div>
        </form>
      </div>
    </div>
  )
}
