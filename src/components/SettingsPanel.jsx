import { useState, useEffect, useMemo } from 'react'
import { Plus, Trash2, GripVertical, Check, AlertTriangle, Palette, FileText, DollarSign, Trophy, Radio, ChevronLeft, Search as SearchIcon } from 'lucide-react'

// Local date, never UTC — toISOString() rolls to tomorrow at 5pm Arizona.
const localDateISO = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
import { useSettings } from '../contexts/SettingsContext'
import { DEMO_MODE } from '../lib/supabase'
import { fetchUsers, apiKeyAdmin } from '../lib/db'
import { confirmDialog, revealDialog } from '../lib/dialog'
import { toast } from '../lib/toast'
import { headIdSet, teamLabel } from '../utils/team'
import { SURFACE, GOLD_WASH, Card, PrimaryButton, SecondaryButton, IconButton, Pill, PillGroup, inputCls as sharedInputCls, DateField } from '../components/ui'
import { CLUB_PERIODS, clubLadder } from '../utils/standings'

const inputStyle = SURFACE.well
const inputCls = sharedInputCls
const NEG = 'var(--neg)', POS = 'var(--pos)'
const h3 = 'text-[14px] font-bold text-bank-tx'
const HINT = 'text-[13px] text-bank-mu mt-0.5'
const sub = 'text-[13px] font-semibold text-bank-fa uppercase tracking-wide mb-1'
const ERR_BOX = { color: NEG, background: 'rgba(217,140,128,0.10)', border: '1px solid rgba(217,140,128,0.35)' }

function SaveBar({ dirty, saving, saved, error, onSave }) {
  return (
    <div className="space-y-2 pt-1">
      <div className="flex items-center gap-3 flex-wrap">
        <PrimaryButton onClick={onSave} disabled={!dirty || saving} className="px-4 py-2 min-h-[44px] md:min-h-0">
          {saving ? 'Saving…' : 'Save changes'}
        </PrimaryButton>
        {saved && <span className="inline-flex items-center gap-1 text-[13px] font-semibold" style={{ color: POS }} role="status"><Check size={13} /> Saved</span>}
        {dirty && !saving && !saved && !error && <span className="text-[13px] text-bank-mu">Unsaved changes</span>}
      </div>
      {error && (
        <div className="rounded-lg px-3 py-2 flex items-start gap-2 text-[13px]" role="alert" style={ERR_BOX}>
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>{error}{!DEMO_MODE && ' — make sure migration 006_settings.sql has been run on your database.'}</span>
        </div>
      )}
    </div>
  )
}

// Editor for a list of { label, color } status objects.
function StatusEditor() {
  const { statuses, save } = useSettings()
  const [rows, setRows]   = useState(statuses)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setRows(statuses) }, [statuses])

  const dirty = JSON.stringify(rows) !== JSON.stringify(statuses)
  const update = (i, patch) => setRows(rs => rs.map((r, j) => j === i ? { ...r, ...patch } : r))
  const remove = (i) => setRows(rs => rs.filter((_, j) => j !== i))
  const add    = () => setRows(rs => [...rs, { label: 'New Status', color: '#94a3b8' }])
  async function onSave() {
    const clean = rows.filter(r => r.label.trim()).map(r => ({ label: r.label.trim(), color: r.color || '#94a3b8' }))
    setError(''); setSaving(true)
    const { error: err } = (await save('deal_statuses', clean)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Deal Statuses</h3>
        <p className={HINT}>These drive the status dropdowns, filters, and pipeline colors everywhere.</p>
      </div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <GripVertical size={14} className="text-bank-fa flex-shrink-0" />
            <input type="color" value={r.color} onChange={e => update(i, { color: e.target.value })} aria-label="Status colour"
              className="w-11 h-11 md:w-9 md:h-9 rounded-lg bg-transparent border border-bank-line cursor-pointer flex-shrink-0" />
            <input value={r.label} onChange={e => update(i, { label: e.target.value })} aria-label="Status name"
              style={inputStyle} className={`${inputCls} flex-1`} placeholder="Status name" />
            <IconButton onClick={() => remove(i)} aria-label="Remove status" className="hover:!text-bank-neg flex-shrink-0">
              <Trash2 size={14} />
            </IconButton>
          </div>
        ))}
      </div>
      <SecondaryButton onClick={add}><Plus size={14} /> Add status</SecondaryButton>
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// Editor for a list of plain strings.
function ListEditor({ title, hint, settingKey, placeholder, fallback }) {
  const { settings, save } = useSettings()
  // `fallback` seeds the editor when the setting has never been saved, so what
  // you see matches what's actually in effect (e.g. the sync's built-in lists).
  const current = settings[settingKey] ?? fallback ?? []
  const [rows, setRows]     = useState(current)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setRows(current) }, [JSON.stringify(current)])

  const dirty = JSON.stringify(rows) !== JSON.stringify(current)
  const update = (i, v) => setRows(rs => rs.map((r, j) => j === i ? v : r))
  const remove = (i) => setRows(rs => rs.filter((_, j) => j !== i))
  const add    = () => setRows(rs => [...rs, ''])
  async function onSave() {
    const clean = rows.map(r => r.trim()).filter(Boolean)
    setError(''); setSaving(true)
    const { error: err } = (await save(settingKey, clean)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>{title}</h3>
        {hint && <p className={HINT}>{hint}</p>}
      </div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <GripVertical size={14} className="text-bank-fa flex-shrink-0" />
            <input value={r} onChange={e => update(i, e.target.value)} aria-label={title}
              style={inputStyle} className={`${inputCls} flex-1`} placeholder={placeholder} />
            <IconButton onClick={() => remove(i)} aria-label="Remove" className="hover:!text-bank-neg flex-shrink-0">
              <Trash2 size={14} />
            </IconButton>
          </div>
        ))}
        {rows.length === 0 && <p className="text-[13px] text-bank-mu">None yet — add one below.</p>}
      </div>
      <SecondaryButton onClick={add}><Plus size={14} /> Add option</SecondaryButton>
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}


// Upload a site logo without touching code: the image is downscaled to 256px
// and stored as a data URL in app_settings ('site_logo'), which the Logo
// component renders everywhere inside the app. (The login screen loads before
// sign-in, so it can't read settings — it uses public/logo.png or the
// built-in mark.)
// Erase the white background around a logo: flood-fill from the canvas edges,
// turning connected near-white pixels transparent. White INSIDE the artwork
// (letters, highlights) isn't touched because it isn't connected to the edge.
function stripWhiteBackground(canvas) {
  const ctx = canvas.getContext('2d')
  const w = canvas.width, h = canvas.height
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  const nearWhite = (i) => d[i] > 232 && d[i + 1] > 232 && d[i + 2] > 232
  const seen = new Uint8Array(w * h)
  const stack = []
  for (let x = 0; x < w; x++) { stack.push(x, 0, x, h - 1) }
  for (let y = 0; y < h; y++) { stack.push(0, y, w - 1, y) }
  while (stack.length) {
    const y = stack.pop(), x = stack.pop()
    if (x < 0 || y < 0 || x >= w || y >= h) continue
    const p = y * w + x
    if (seen[p]) continue
    seen[p] = 1
    const i4 = p * 4
    if (d[i4 + 3] === 0 || !nearWhite(i4)) continue
    d[i4 + 3] = 0
    stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1)
  }
  ctx.putImageData(img, 0, 0)
}

function LogoEditor() {
  const { settings, save } = useSettings()
  const current = settings?.site_logo || null
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  const [stripBg, setStripBg] = useState(true)

  async function apply(value) {
    setError(''); setSaving(true)
    const { error: err } = (await save('site_logo', value)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  function onPick(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) return setError('Pick an image file (PNG with transparency works best).')
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      // Downscale so the stored data URL stays small (~20–60KB).
      const max = 256
      const scale = Math.min(1, max / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
      if (stripBg) stripWhiteBackground(canvas)
      const dataUrl = canvas.toDataURL('image/png')
      if (dataUrl.length > 400000) return setError('That image is too complex even after resizing — try a simpler PNG.')
      apply(dataUrl)
    }
    img.onerror = () => { URL.revokeObjectURL(url); setError('Could not read that image.') }
    img.src = url
  }

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Logo</h3>
        <p className={HINT}>
          Shown in the header across the site. PNG with a transparent background looks best.
          (The login screen is pre-sign-in, so it keeps the default unless a logo file is added to the code.)
        </p>
      </div>
      <div className="flex items-center gap-4 flex-wrap">
        <div className="w-14 h-14 rounded-xl flex items-center justify-center overflow-hidden" style={SURFACE.well}>
          {current
            ? <img src={current} alt="Logo" className="max-w-full max-h-full object-contain" />
            : <span className="text-[12px] text-bank-fa text-center px-1">default mark</span>}
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <label className="inline-flex items-center justify-center px-4 py-2 min-h-[44px] md:min-h-0 rounded-xl text-[13px] font-bold cursor-pointer hover:brightness-105"
              style={{ background: 'var(--gold)', color: 'var(--gold-ink)' }}>
              {current ? 'Replace logo' : 'Upload logo'}
              <input type="file" accept="image/*" onChange={onPick} className="hidden" />
            </label>
            {current && (
              <SecondaryButton onClick={() => apply(null)} disabled={saving}>Remove</SecondaryButton>
            )}
          </div>
          <label className="flex items-center gap-2 text-[13px] text-bank-mu cursor-pointer select-none min-h-[44px] md:min-h-0">
            <input type="checkbox" checked={stripBg} onChange={e => setStripBg(e.target.checked)}
              className="accent-[#bfa46c] w-4 h-4" />
            Make white background transparent
            <span className="text-bank-fa">(applied on upload — re-upload to change)</span>
          </label>
        </div>
      </div>
      {saving && <p className="text-[13px] text-bank-mu" role="status">Saving…</p>}
      {saved && <p className="text-[13px] flex items-center gap-1" style={{ color: POS }} role="status"><Check size={12} /> Saved — live everywhere now</p>}
      {error && (
        <div className="rounded-lg px-3 py-2 flex items-start gap-2 text-[13px]" role="alert" style={ERR_BOX}>
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
    </Card>
  )
}

// One-line text setting (e.g. the site name in the header + browser tab).
function TextSetting({ title, hint, settingKey, placeholder }) {
  const { settings, save } = useSettings()
  const current = settings[settingKey] ?? ''
  const [value, setValue]   = useState(current)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setValue(current) }, [current])

  const dirty = value !== current
  async function onSave() {
    setError(''); setSaving(true)
    const { error: err } = (await save(settingKey, value.trim() || null)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>{title}</h3>
        {hint && <p className={HINT}>{hint}</p>}
      </div>
      <input value={value} onChange={e => setValue(e.target.value)} placeholder={placeholder} aria-label={title}
        style={inputStyle} className={`${inputCls} max-w-sm`} />
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// Red-flag floors + the default team for unassigned work. These used to live
// in a panel on the Performance page; when that page merged into the Dashboard
// they moved here, where the rest of the admin settings already are.
function DashboardFlagsEditor() {
  const { settings, save } = useSettings()
  const curFloors = settings.perf_floors || {}
  const curTeam   = settings.perf_default_team ?? ''
  const [setFloor,    setSetFloor]    = useState(curFloors.set ?? 1)
  const [team,        setTeam]        = useState(curTeam)
  const [heads,       setHeads]       = useState([])
  const [saving, setSaving] = useState(false)
  const [saved,  setSaved]  = useState(false)
  const [error,  setError]  = useState('')

  useEffect(() => {
    setSetFloor(curFloors.set ?? 1); setTeam(curTeam)
  }, [settings.perf_floors, settings.perf_default_team])
  useEffect(() => {
    let alive = true
    fetchUsers().then(({ data }) => {
      if (!alive) return
      const us = data || []
      const hs = headIdSet(us)
      setHeads(us.filter(u => hs.has(u.id)))
    })
    return () => { alive = false }
  }, [])

  const dirty = Number(setFloor) !== (curFloors.set ?? 1) || team !== curTeam
  async function onSave() {
    setError(''); setSaving(true)
    const a = (await save('perf_floors', { set: Math.max(0, Number(setFloor) || 0) })) || {}
    const b = (await save('perf_default_team', team || '')) || {}
    setSaving(false)
    const err = a.error || b.error
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Dashboard: Red-Flag Floors</h3>
        <p className={HINT}>
          A rep below this turns red on the Dashboard's rep rows, with the
          appointments columns showing.
        </p>
      </div>
      <div className="flex flex-wrap gap-4">
        <label className="text-[13px] text-bank-mu">
          <span className="block mb-1">Appointments set</span>
          <input type="number" min="0" value={setFloor} onChange={e => setSetFloor(e.target.value)}
            style={inputStyle} className={`${inputCls} !w-28`} />
        </label>
      </div>
      <div>
        <p className="text-[13px] text-bank-mu mb-1">Default team for unassigned</p>
        <p className="text-[13px] text-bank-fa mb-1.5">
          Deals with no team owner, and reps on no team, are filed under this lead instead
          of a separate "Unassigned" row.
        </p>
        <select value={team} onChange={e => setTeam(e.target.value)} aria-label="Default team for unassigned"
          style={inputStyle} className={`${inputCls} max-w-sm appearance-none`}>
          <option value="">Keep a separate "Unassigned" row</option>
          {heads.map(h => <option key={h.id} value={h.id}>{teamLabel(h)}</option>)}
        </select>
      </div>
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// A single date value (stored as YYYY-MM-DD in app_settings).
function DateSetting({ title, hint, settingKey, fallback }) {
  const { settings, save } = useSettings()
  const current = settings[settingKey] ?? fallback ?? ''
  const [value, setValue]   = useState(current)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setValue(current) }, [current])

  const dirty = value !== current
  async function onSave() {
    setError(''); setSaving(true)
    const { error: err } = (await save(settingKey, value || null)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>{title}</h3>
        {hint && <p className={HINT}>{hint}</p>}
      </div>
      <DateField value={value} onChange={e => setValue(e.target.value)} aria-label={title}
        style={{ ...inputStyle, colorScheme: 'dark' }} className={`${inputCls} max-w-[12rem]`} />
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// ── Override-rate schedule — effective-dated commission rate "eras" ──────────
// Each era: { effective, manager, default, byOffice: { <office lc>: pct } }.
// Percent values are HUMAN numbers (3.75 = 3.75%). A deal uses the era in
// force on its SALE DATE, so adding a new era re-prices nothing historical.
const LEGACY_ERA = { effective: '2000-01-01', manager: 3, default: 5, byOffice: { tucson: 3.75 } }

function OverrideRatesEditor() {
  const { settings, offices, save } = useSettings()
  const current = Array.isArray(settings.override_rates) && settings.override_rates.length
    ? settings.override_rates : [LEGACY_ERA]
  const [rows, setRows]     = useState(current)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setRows(current) }, [JSON.stringify(current)])

  const dirty = JSON.stringify(rows) !== JSON.stringify(current)
  const setEra = (i, patch) => setRows(rs => rs.map((r, x) => x === i ? { ...r, ...patch } : r))
  const setOffice = (i, office, v) => setRows(rs => rs.map((r, x) =>
    x === i ? { ...r, byOffice: { ...(r.byOffice || {}), [office.toLowerCase()]: v } } : r))

  function addEra() {
    const last = rows[rows.length - 1] || LEGACY_ERA
    setRows(rs => [...rs, { ...last, byOffice: { ...(last.byOffice || {}) }, effective: localDateISO() }])
  }
  async function onSave() {
    setError(''); setSaving(true)
    const clean = rows
      .filter(r => r.effective)
      .map(r => ({
        effective: r.effective,
        manager: Math.max(0, parseFloat(r.manager) || 0),
        default: Math.max(0, parseFloat(r.default) || 0),
        byOffice: Object.fromEntries(Object.entries(r.byOffice || {})
          .filter(([, v]) => v !== '' && v != null && Number.isFinite(parseFloat(v)))
          .map(([k, v]) => [k, Math.max(0, parseFloat(v))])),
      }))
      .sort((a, b) => a.effective.localeCompare(b.effective))
    const { error: err } = (await save('override_rates', clean)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  const numInp = (value, onChange, label) => (
    <input type="number" min="0" step="0.01" value={value ?? ''} onChange={onChange} aria-label={label}
      style={inputStyle} className={`${inputCls} !w-20 text-center`} />
  )

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Override Rates</h3>
        <p className={HINT}>
          The default Manager / Director / VP override % stamped on new deals (and used when a deal has no
          explicit %). Each row takes effect for deals <span className="text-bank-tx">closed on or after</span> its
          effective date — older deals keep the rates in force when they closed. A deal's own edited % always wins.
        </p>
      </div>
      <div className="space-y-3">
        {rows.map((r, i) => (
          <div key={i} className="rounded-xl p-3 space-y-2" style={SURFACE.raise}>
            <div className="flex items-end gap-3 flex-wrap">
              <div>
                <p className={sub}>Effective from</p>
                <DateField value={r.effective || ''} onChange={e => setEra(i, { effective: e.target.value })} aria-label="Effective from"
                  style={inputStyle} className="!w-40" />
              </div>
              <div>
                <p className={sub}>Manager %</p>
                {numInp(r.manager, e => setEra(i, { manager: e.target.value }), 'Manager %')}
              </div>
              {offices.map(o => (
                <div key={o}>
                  <p className={sub}>Dir/VP % · {o}</p>
                  {numInp(r.byOffice?.[o.toLowerCase()] ?? r.default, e => setOffice(i, o, e.target.value), `Dir/VP % ${o}`)}
                </div>
              ))}
              <div>
                <p className={sub}>Dir/VP % · other</p>
                {numInp(r.default, e => setEra(i, { default: e.target.value }), 'Dir/VP % other')}
              </div>
              {rows.length > 1 && (
                <IconButton onClick={() => setRows(rs => rs.filter((_, x) => x !== i))} className="hover:!text-bank-neg mb-0.5" title="Remove this rate era" aria-label="Remove this rate era">
                  <Trash2 size={14} />
                </IconButton>
              )}
            </div>
          </div>
        ))}
      </div>
      <SecondaryButton onClick={addEra}><Plus size={13} /> Add a rate change</SecondaryButton>
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// ── Club ladders — named revenue milestones on the standings board ───────────
// A ladder per period, because a $300k Club means something different over a
// month than over a year. The board reads whichever ladder its own date range
// maps to (periodOf in utils/standings.js). Thresholds are in dollars of the
// board's active metric; a rung with no number earns nobody anything and is
// dropped on save.
const PERIOD_LABEL = { month: 'Month', quarter: 'Quarter', year: 'Year' }

function ClubLaddersEditor() {
  const { settings, save } = useSettings()
  const stored = settings.standings_clubs || {}
  const [period, setPeriod] = useState('year')
  const [draft, setDraft]   = useState(stored)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setDraft(stored) }, [JSON.stringify(stored)])

  const dirty = JSON.stringify(draft) !== JSON.stringify(stored)
  const rows  = Array.isArray(draft[period]) ? draft[period] : []
  const setRows = (next) => setDraft(d => ({ ...d, [period]: next }))
  const setRow  = (i, patch) => setRows(rows.map((r, x) => x === i ? { ...r, ...patch } : r))

  async function onSave() {
    setError(''); setSaving(true)
    // Clean every period, not just the one on screen: clubLadder is the one
    // rule for what counts as a reachable rung, and saving through it means a
    // junk row can never reach the board.
    const clean = {}
    for (const p of CLUB_PERIODS) {
      const l = clubLadder(draft, p)
      // EVERY KEY THE EDITOR WRITES HAS TO BE LISTED HERE. The row is rebuilt
      // explicitly, so an unlisted key is thrown away SILENTLY on the first
      // save — the fault that nearly shipped 067's per-prize metric. `prize`
      // (7j) is omitted when blank rather than stored as '', so a rung that
      // pays nothing stays a plain rung.
      if (l.length) clean[p] = l.map(r => {
        const row = { at: r.at, name: (r.name || '').trim() }
        const prize = String(r.prize ?? '').trim()
        if (prize) row.prize = prize
        return row
      })
    }
    const { error: err } = (await save('standings_clubs', clean)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setDraft(clean)
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Clubs</h3>
        <p className={HINT}>
          Named milestones on the Dashboard standings board. A rep joins a club the moment their figure
          reaches it and <span className="text-bank-tx">keeps it</span> for the rest of the period — nobody is
          ever pushed out by someone overtaking them. A weekly view reads the Month ladder; a custom range
          reads the Year ladder. Give only the <span className="text-bank-tx">higher</span> rungs a prize —
          that is what makes them read as the ones worth chasing.
        </p>
      </div>
      <PillGroup>
        {CLUB_PERIODS.map(p => (
          <Pill key={p} active={period === p} onClick={() => setPeriod(p)}>
            {PERIOD_LABEL[p]}
            {clubLadder(draft, p).length > 0 && <span className="ml-1 text-bank-fa">{clubLadder(draft, p).length}</span>}
          </Pill>
        ))}
      </PillGroup>
      <div className="space-y-2">
        {rows.length === 0 && (
          <p className="text-[13px] text-bank-fa">No {PERIOD_LABEL[period].toLowerCase()} clubs yet.</p>
        )}
        {rows.map((r, i) => (
          <div key={i} className="flex items-end gap-3 flex-wrap rounded-xl p-3" style={SURFACE.raise}>
            <div>
              <p className={sub}>Reaches</p>
              <input type="number" min="0" step="1000" value={r.at ?? ''} aria-label="Club threshold"
                onChange={e => setRow(i, { at: e.target.value })}
                style={inputStyle} className={`${inputCls} !w-32 text-right`} />
            </div>
            <div className="flex-1 min-w-[10rem]">
              <p className={sub}>Club name</p>
              <input type="text" value={r.name ?? ''} aria-label="Club name" placeholder="$300k Club"
                onChange={e => setRow(i, { name: e.target.value })}
                style={inputStyle} className={inputCls} />
            </div>
            <div className="flex-1 min-w-[10rem]">
              {/* ONLY THE HIGHER RUNGS SHOULD CARRY A PRIZE (7j, per Keaton) —
                  if every rung paid, the prize rungs would stop reading as the
                  ones worth chasing. Blank is the normal case. */}
              <p className={sub}>Prize <span className="text-bank-fa font-normal">· optional</span></p>
              <input type="text" value={r.prize ?? ''} aria-label="Club prize" placeholder="Steak dinner"
                onChange={e => setRow(i, { prize: e.target.value })}
                style={inputStyle} className={inputCls} />
            </div>
            <IconButton onClick={() => setRows(rows.filter((_, x) => x !== i))} className="hover:!text-bank-neg mb-0.5"
              title="Remove this club" aria-label="Remove this club">
              <Trash2 size={14} />
            </IconButton>
          </div>
        ))}
      </div>
      <SecondaryButton onClick={() => setRows([...rows, { at: '', name: '' }])}>
        <Plus size={13} /> Add a club
      </SecondaryButton>
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// ── Pay-date rule — which weekday, how many weeks after the install week ─────
const WEEKDAYS = [[1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday'], [7, 'Sunday']]

function PayDateRuleEditor() {
  const { settings, save } = useSettings()
  const cur = settings.pay_date_rule || { day: 5, weeks_after: 1 }
  const [day, setDay]     = useState(cur.day ?? 5)
  const [weeks, setWeeks] = useState(cur.weeks_after ?? 1)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setDay(cur.day ?? 5); setWeeks(cur.weeks_after ?? 1) }, [JSON.stringify(cur)])

  const dirty = Number(day) !== Number(cur.day ?? 5) || Number(weeks) !== Number(cur.weeks_after ?? 1)
  async function onSave() {
    setError(''); setSaving(true)
    const { error: err } = (await save('pay_date_rule', { day: Number(day), weeks_after: Math.max(0, Number(weeks) || 0) })) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }

  const dayName = (WEEKDAYS.find(([v]) => v === Number(day)) || [5, 'Friday'])[1]
  const weeksN = Math.max(0, Number(weeks) || 0)
  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Pay Date Rule</h3>
        <p className={HINT}>
          When a deal's install date is set, its pay date is auto-filled by this rule. Changing it only affects
          installs set/changed from now on — existing pay dates don't move. Pay dates can always be edited per deal.
        </p>
      </div>
      <div className="flex items-end gap-3 flex-wrap">
        <div>
          <p className={sub}>Pay day</p>
          <select value={day} onChange={e => setDay(e.target.value)} aria-label="Pay day" style={inputStyle} className={`${inputCls} !w-36`}>
            {WEEKDAYS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </div>
        <div>
          <p className={sub}>Weeks after install week</p>
          <input type="number" min="0" max="8" value={weeks} onChange={e => setWeeks(e.target.value)} aria-label="Weeks after install week"
            style={inputStyle} className={`${inputCls} !w-24 text-center`} />
        </div>
      </div>
      <p className="text-[13px] text-bank-mu">
        Rule: <span className="text-bank-tx">{dayName}</span> of {weeksN === 0 ? 'the install week itself' : weeksN === 1 ? 'the week after install' : `${weeksN} weeks after the install week`}.
      </p>
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// ── Deal-note notification recipients ─────────────────────────────────────────
function NoteNotifyEditor() {
  const { settings, save } = useSettings()
  const cur = { closer: true, setter: false, manager: false, admins: true, ...(settings.note_notify || {}) }
  const [cfg, setCfg]       = useState(cur)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  useEffect(() => { setCfg(cur) }, [JSON.stringify(cur)])

  const dirty = JSON.stringify(cfg) !== JSON.stringify(cur)
  async function onSave() {
    setError(''); setSaving(true)
    const { error: err } = (await save('note_notify', cfg)) || {}
    setSaving(false)
    if (err) { setError(err.message || 'Could not save.'); return }
    setSaved(true); setTimeout(() => setSaved(false), 1800)
  }
  const Toggle = ({ k, label, hint }) => (
    <button type="button" onClick={() => setCfg(c => ({ ...c, [k]: !c[k] }))} aria-pressed={!!cfg[k]}
      className={`flex items-center justify-between gap-3 px-3 py-2 min-h-[44px] rounded-lg text-[13px] transition-colors w-full sm:w-auto sm:min-w-[190px] ${cfg[k] ? 'text-bank-gold-tx' : 'text-bank-mu'}`}
      style={cfg[k] ? GOLD_WASH : SURFACE.well}>
      <span>{label}<span className="block text-[13px] text-bank-fa">{hint}</span></span>
      <span className="w-9 h-5 rounded-full flex items-center px-0.5 flex-shrink-0 transition-colors"
        style={{ background: cfg[k] ? 'var(--gold)' : 'var(--line)', justifyContent: cfg[k] ? 'flex-end' : 'flex-start' }}>
        <span className="w-4 h-4 rounded-full block" style={{ background: cfg[k] ? 'var(--gold-ink)' : 'var(--tx)' }} />
      </span>
    </button>
  )
  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Deal Note Notifications</h3>
        <p className={HINT}>
          Who gets a bell notification when someone posts a note on a deal (the author never notifies themselves).
          Everyone on the deal can still read the thread either way.
        </p>
      </div>
      <div className="flex gap-2 flex-wrap">
        <Toggle k="closer"  label="Closer"   hint="the deal's closer" />
        <Toggle k="setter"  label="Setter"   hint="the deal's setter" />
        <Toggle k="manager" label="Manager"  hint="the deal's manager" />
        <Toggle k="admins"  label="Admins"   hint="every admin" />
      </div>
      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

// ── Lead feed: webhook endpoint + field mapping ──────────────────────────
// The CRM posts whatever shape it likes; this maps its field names onto ours
// so no code change is needed per provider. The last payload received is
// stored by the server, so the picker lists REAL incoming field names.
const LEAD_FIELDS = [
  { key: 'external_id',    label: 'Appointment ID', hint: 'Their unique id — prevents duplicates' },
  { key: 'customer_name',  label: 'Customer Name' },
  { key: 'appointment_at', label: 'Appointment Date/Time' },
  { key: 'status',         label: 'Status / Disposition' },
  { key: 'setter_email',   label: 'Setter Email', hint: 'How we match the rep who booked it' },
  { key: 'closer_email',   label: 'Closer Email', hint: 'The rep running it' },
  { key: 'setter_name',    label: 'Setter Name', hint: 'Fallback when the email has no match' },
  { key: 'closer_name',    label: 'Closer Name' },
  { key: 'address',        label: 'Address' },
  { key: 'phone',          label: 'Phone' },
  { key: 'email',          label: 'Customer Email' },
  { key: 'office',         label: 'Office' },
  { key: 'notes',          label: 'Notes' },
]
const LEAD_LIFECYCLE = [
  ['scheduled', 'Scheduled — on the calendar'],
  ['completed', 'Ran — counts as an estimate'],
  ['sold',      'Sold — ran and closed'],
  ['no_show',   'No Show'],
  ['canceled',  'Canceled'],
]

// Door-knocking activity feed (migration 048) — same mapper, different
// fields. A payload with a doors count is a DAILY SUMMARY; one with a knock
// time is a PER-KNOCK EVENT (the DB rolls those into the day row).
const FIELD_ACTIVITY_FIELDS = [
  { key: 'rep_email',      label: 'Rep Email', hint: 'How we match the rep' },
  { key: 'rep_name',       label: 'Rep Name', hint: 'Fallback when the email has no match' },
  { key: 'activity_date',  label: 'Date', hint: 'Daily summaries — the day the doors were knocked' },
  { key: 'doors_knocked',  label: 'Doors Knocked', hint: 'Daily summaries — the count for that day' },
  { key: 'knock_at',       label: 'Knock Time', hint: 'Per-knock events — one webhook per door' },
  { key: 'knock_flag',     label: 'Is a Knock?', hint: 'Events where this is 0/false are ignored' },
  { key: 'external_id',    label: 'Event / Row ID', hint: 'Their unique id — prevents duplicates' },
  { key: 'office',         label: 'Office' },
]

// One CRM feed's admin panel: endpoint URL, the last payload received (real
// field names to pick from), our-field ← their-field mapping, and — for the
// leads feed only — the disposition → lifecycle mapper.
function FeedEditor({ title, blurb, path, fields, mapKey, lastKey, resultKey, withStatusMap = false, footnote = null }) {
  const { settings, save } = useSettings()
  const [map, setMap] = useState({})
  const [statusMap, setStatusMap] = useState({})
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [copiedPayload, setCopiedPayload] = useState(false)

  useEffect(() => {
    setMap(settings[mapKey] || {})
    setStatusMap(settings.lead_status_map || {})
    setDirty(false)
  }, [settings[mapKey], settings.lead_status_map, mapKey])

  const last = settings[lastKey] || null
  const result = resultKey ? settings[resultKey] || null : null
  const incoming = last?.fields ? Object.keys(last.fields).sort() : []
  const url = `${window.location.origin}${path}`

  const setField = (k, v) => { setMap(m => ({ ...m, [k]: v })); setDirty(true); setSaved(false) }
  const setStatus = (k, v) => { setStatusMap(m => ({ ...m, [k]: v })); setDirty(true); setSaved(false) }

  async function onSave() {
    setSaving(true); setError('')
    const cleanMap = Object.fromEntries(Object.entries(map).filter(([, v]) => v))
    const a = (await save(mapKey, cleanMap)) || {}
    let b = {}
    if (withStatusMap) {
      const cleanStatus = Object.fromEntries(Object.entries(statusMap).filter(([, v]) => v))
      b = (await save('lead_status_map', cleanStatus)) || {}
    }
    setSaving(false)
    if (a.error || b.error) { setError((a.error || b.error).message); return }
    setDirty(false); setSaved(true); setTimeout(() => setSaved(false), 2000)
  }

  // Disposition values seen in the last payload's status-ish field, so the
  // status mapper can be filled in by clicking rather than typing.
  const seenStatus = last?.sample && map.status ? String(
    String(map.status).split('.').reduce((o, k) => (o == null ? undefined : o[k]), last.sample) ?? '') : ''
  const knownDispositions = [...new Set([...Object.keys(statusMap), seenStatus].filter(Boolean))]
  const LEAD_FIELDS = fields

  return (
    <Card className="space-y-4">
      <div>
        <h3 className={h3}>{title}</h3>
        <p className={HINT}>{blurb}</p>
      </div>

      {/* Endpoint */}
      <div>
        <p className={`${sub} mb-1.5`}>Webhook URL · POST</p>
        <div className="flex items-center gap-2">
          <code className="flex-1 min-w-0 truncate px-3 py-2 min-h-[44px] md:min-h-0 rounded-lg text-[13px] text-bank-tx flex items-center" style={inputStyle}>{url}</code>
          <SecondaryButton onClick={() => { navigator.clipboard?.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1600) }} className="whitespace-nowrap">
            {copied ? 'Copied' : 'Copy'}
          </SecondaryButton>
        </div>
        <p className="text-[13px] text-bank-fa mt-1.5">
          Send header <code className="text-bank-mu">Authorization: Bearer &lt;LEADS_INGEST_SECRET&gt;</code> — the secret lives in the site's Railway variables, never here.
        </p>
      </div>

      {/* What the CRM last sent */}
      <div>
        <div className="flex items-baseline justify-between gap-2 mb-1.5 flex-wrap">
          <p className={`${sub} mb-0`}>Last received</p>
          <div className="flex items-baseline gap-2">
            {last?.at && <p className="text-[13px] text-bank-fa">{new Date(last.at).toLocaleString()}</p>}
            {/* Copy the WHOLE payload — the list below truncates and can't be
                drag-selected on a phone, which is exactly when you need to
                send it to someone to diagnose a mis-mapped field. */}
            {last && (
              <SecondaryButton
                onClick={() => {
                  navigator.clipboard?.writeText(JSON.stringify(last.sample ?? last.fields ?? last, null, 2))
                  setCopiedPayload(true); setTimeout(() => setCopiedPayload(false), 1600)
                }}>{copiedPayload ? 'Copied' : 'Copy payload'}</SecondaryButton>
            )}
          </div>
        </div>
        {incoming.length === 0 ? (
          <p className="text-[13px] text-bank-mu rounded-lg px-3 py-2.5" style={inputStyle}>
            Nothing yet. Fire a test from your CRM — the fields it sends will appear here to map.
          </p>
        ) : (
          <div className="rounded-lg px-3 py-2.5 max-h-40 overflow-y-auto space-y-0.5" style={inputStyle}>
            {incoming.map(f => (
              <p key={f} className="text-[13px] text-bank-mu break-words">
                <span className="text-bank-tx">{f}</span>
                <span className="text-bank-fa"> = {String(last.fields[f] ?? '')}</span>
              </p>
            ))}
          </div>
        )}
      </div>

      {/* What the site DID with the last call — the vendor's webhook screen never shows our answer. */}
      {result && (
        <div>
          <div className="flex items-baseline justify-between gap-2 mb-1.5">
            <p className={`${sub} mb-0`}>Last result</p>
            {result.at && <p className="text-[13px] text-bank-fa">{new Date(result.at).toLocaleString()}</p>}
          </div>
          <div className="rounded-lg px-3 py-2.5 space-y-1" style={inputStyle}>
            {result.ok === false ? (
              <p className="text-[13px]" style={{ color: NEG }}>Failed: {result.error}</p>
            ) : (
              <>
                <p className="text-[13px] text-bank-tx">
                  Received {result.received ?? '?'}
                  {result.knocks != null && <> · <span className="font-semibold">{result.knocks} door knock{result.knocks === 1 ? '' : 's'}</span></>}
                  {result.appointments != null && <> · <span className="font-semibold">{result.appointments} appointment{result.appointments === 1 ? '' : 's'}</span></>}
                  {result.summaries ? <> · {result.summaries} day summar{result.summaries === 1 ? 'y' : 'ies'}</> : null}
                  {result.skipped?.length ? <> · <span style={{ color: 'var(--warn)' }}>skipped: {result.skipped.join('; ')}</span></> : null}
                </p>
                {result.routed && (
                  <p className="text-[13px] text-bank-fa">
                    The site sorts each event by its shape, so one webhook URL handles both feeds — this call was read as{' '}
                    {result.routed.knocks} door knock{result.routed.knocks === 1 ? '' : 's'} and {result.routed.appointments} appointment{result.routed.appointments === 1 ? '' : 's'}.
                  </p>
                )}
                {(result.unmatched_people?.length > 0) && (
                  <p className="text-[13px]" style={{ color: 'var(--warn)' }}>Not on the roster (landed by name only): {result.unmatched_people.join(', ')}</p>
                )}
                {(result.detail || []).map((d, i) => (
                  <p key={i} className="text-[13px] text-bank-mu">
                    <span className="text-bank-tx">{d.who}</span> — {d.did}
                    {d.day ? ` on ${d.day}` : ''}{d.doors != null ? ` (${d.doors} doors)` : ''}
                    {d.matched === false ? <span style={{ color: 'var(--warn)' }}> · no roster match</span> : ''}
                    {d.why ? <span style={{ color: 'var(--warn)' }}> · {d.why}</span> : ''}
                  </p>
                ))}
              </>
            )}
          </div>
        </div>
      )}

      {/* Field mapping */}
      <div>
        <p className={`${sub} mb-2`}>Field mapping</p>
        <div className="space-y-1.5">
          {LEAD_FIELDS.map(f => (
            <div key={f.key} className="flex items-center gap-2">
              <div className="w-[130px] sm:w-[150px] flex-shrink-0">
                <p className="text-[13px] text-bank-tx truncate">{f.label}</p>
                {f.hint && <p className="text-[12px] text-bank-fa truncate">{f.hint}</p>}
              </div>
              <span className="text-bank-fa text-[13px]">←</span>
              {/* Combobox: pick a field from the last payload, or type two
                  space-separated ones to join them (first name + last name). */}
              <input value={map[f.key] || ''} onChange={e => setField(f.key, e.target.value)} aria-label={f.label}
                list={incoming.length ? `leadfields-${f.key}` : undefined}
                placeholder={incoming.length ? 'pick or type a field…' : 'their field name'}
                style={inputStyle}
                className={`${inputCls} flex-1 min-w-0`} />
              {incoming.length > 0 && (
                <datalist id={`leadfields-${f.key}`}>
                  {incoming.map(i => <option key={i} value={i} />)}
                </datalist>
              )}
            </div>
          ))}
        </div>
        <p className="text-[13px] text-bank-fa mt-2">
          Click a box to pick from what the CRM sent, or type it. Nested values use dots (<code className="text-bank-mu">resource.firstName</code>),
          and <span className="text-bank-mu">two fields separated by a space</span> get joined — e.g.{' '}
          <code className="text-bank-mu">resource.firstName resource.lastName</code> for a full name. Unmapped fields fall back to a same-named field.
        </p>
      </div>

      {footnote && <p className="text-[13px] text-bank-fa">{footnote}</p>}

      {/* Disposition mapping (leads feed only) */}
      {withStatusMap && (
      <div>
        <p className={`${sub} mb-1.5`}>Their dispositions → our lifecycle</p>
        <p className="text-[13px] text-bank-fa mb-2">
          Only needed for wording we don't already recognize. <span className="text-bank-mu">Ran</span> and <span className="text-bank-mu">Sold</span> are what count as an estimate.
        </p>
        <div className="space-y-1.5">
          {knownDispositions.map(d => (
            <div key={d} className="flex items-center gap-2">
              <code className="w-[130px] sm:w-[150px] flex-shrink-0 truncate text-[13px] text-bank-tx">{d}</code>
              <span className="text-bank-fa text-[13px]">→</span>
              <select value={statusMap[d] || ''} onChange={e => setStatus(d, e.target.value)} aria-label={`Lifecycle for ${d}`}
                style={inputStyle} className={`${inputCls} flex-1 min-w-0`}>
                <option value="">— auto-detect —</option>
                {LEAD_LIFECYCLE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          ))}
          <AddDisposition onAdd={d => setStatus(d, 'completed')} existing={knownDispositions} />
        </div>
      </div>
      )}

      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={onSave} />
    </Card>
  )
}

const LeadFeedEditor = () => (
  <FeedEditor
    title="Lead Feed (CRM Webhook)"
    blurb="Point your CRM's appointment webhook here and map its fields onto ours — no code change needed when the CRM's format differs."
    path="/api/leads/ingest" fields={LEAD_FIELDS} mapKey="lead_field_map" lastKey="lead_last_payload" resultKey="lead_last_result" withStatusMap />
)

const FieldFeedEditor = () => (
  <FeedEditor
    title="Field Activity Feed (Door Knocks — recorded, not shown)"
    blurb="Door knocks are RECORDED BUT NOT SHOWN anywhere on the site — RepCard's own count never reconciled with ours, so the figure was removed. This feed stays wired so nothing is lost and it can be switched back on. Keep the webhook pointed here: if the site stops recognising these events they get filed as junk appointments instead."
    path="/api/field/ingest" fields={FIELD_ACTIVITY_FIELDS} mapKey="field_activity_field_map" lastKey="field_last_payload" resultKey="field_last_result"
    footnote="RepCard's door-knock events work with nothing mapped: the site already reads id, createdAt, user.name / user.email and hasDoorKnock. Map a field here only to override that. Two shapes work: a payload with a Doors Knocked count is a daily summary for that rep and date; a payload with a Knock Time is one door — the site adds it to that rep's day (doors +1, first/last knock). Admins can also import a CSV report from the Performance page." />
)

function AddDisposition({ onAdd, existing }) {
  const [v, setV] = useState('')
  const add = () => { const t = v.trim(); if (t && !existing.includes(t)) { onAdd(t); setV('') } }
  return (
    <div className="flex items-center gap-2 pt-1">
      <input value={v} onChange={e => setV(e.target.value)} placeholder="Add a disposition you use…" aria-label="Add a disposition"
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
        style={inputStyle} className={`${inputCls} !w-[180px]`} />
      <SecondaryButton onClick={add}><Plus size={12} /> Add</SecondaryButton>
    </div>
  )
}


// ── Outside access: API keys for Grok and anything paired later ───────────
// Per Keaton: "Can the api just exist in the admin settings?" — this is that
// screen. THE KEY ITSELF IS NOT A SETTING and must never become one:
// `app_settings` is readable by every signed-in user and `fetchSettings`
// pulls every row into every browser, so a key there would hand every rep a
// credential that reads payroll, the roster and customer contact details.
// It lives in `api_keys` (RLS on, no policies — no client role can read it)
// and only ever travels through the admin-verified /api/admin/api-keys.
// WHAT EACH ACCESS LEVEL ACTUALLY MEANS, in the words of someone deciding.
// "Full" is not a vague superlative here — it is payroll, the roster and
// customer contact details leaving the building, so it says so.
const ACCESS_BLURB = {
  full: 'Everything the analyst feeds carry — deals, payroll and every payee\'s net, the roster with emails, the deduction ledger, and customer names, phones and addresses.',
  dashboard: 'Business feeds only. Never payroll, the roster or customer contact details.',
}
function ApiKeysEditor() {
  const [keys, setKeys]     = useState(null)
  const [envKeys, setEnv]   = useState([])
  const [busy, setBusy]     = useState('')
  const [error, setError]   = useState('')
  const [setup, setSetup]   = useState('')
  const [label, setLabel]   = useState('')
  const [access, setAccess] = useState('full')

  const load = async () => {
    const r = await apiKeyAdmin('list')
    // "The table isn't there yet" is a SETUP step, not a failure — it gets its
    // own line naming the migration, rather than a red error that reads like
    // the feature is broken.
    if (r.ok) { setKeys(r.keys); setEnv(r.env_keys || []); setError(''); setSetup(r.setup_needed ? r.setup_message : '') }
    else { setError(r.error || 'Could not load.'); setKeys([]); setEnv([]); setSetup('') }
  }
  useEffect(() => { load() }, [])

  // TWO THINGS CAN BE COPIED, and which one you need depends on the tool. Most
  // services want the bare key; an MCP client (Grok) is configured as a single
  // URL with nowhere to put a header, so it needs the key embedded in one.
  // Offering both as separate buttons beats guessing, which is what the
  // previous version did by keying off a fixed name.
  const showKey = async (k, heading) => {
    setBusy(k.id)
    const r = await apiKeyAdmin('reveal', { id: k.id })
    setBusy('')
    if (!r.ok) { toast.error(r.error); return }
    await revealDialog({
      title: heading || `${k.label} — key`,
      message: 'Paste this into the tool that needs it. Treat it like a password: it reads live company data.',
      value: r.token,
    })
  }
  const showUrl = async k => {
    setBusy(k.id)
    const r = await apiKeyAdmin('reveal', { id: k.id })
    setBusy('')
    if (!r.ok) { toast.error(r.error); return }
    await revealDialog({
      title: `${k.label} — connector URL`,
      message: 'For an MCP client such as Grok: Connectors → New → Custom, and paste this whole URL. It contains the key, so treat it like a password — connector settings only, never a chat or a link.',
      value: `${window.location.origin}/api/mcp/${r.token}`,
    })
  }

  const create = async () => {
    const name = label.trim()
    if (!name) { toast.error('Give the key a name first.'); return }
    setBusy('new')
    const r = await apiKeyAdmin('generate', { label: name, access })
    setBusy('')
    if (!r.ok) { toast.error(r.error || 'Could not generate.'); return }
    setLabel('')
    await load()
    await showKey({ id: r.id, label: r.label }, `${r.label} — key created`)
  }

  const revoke = async k => {
    if (!await confirmDialog({
      tone: 'danger',
      title: `Revoke "${k.label}"?`,
      message: 'It stops working immediately.',
      bullets: [
        'Whatever is using this key is refused at once',
        'The key cannot be recovered — you would create a new one',
        'Your other keys are untouched',
      ],
    })) return
    setBusy(k.id)
    const r = await apiKeyAdmin('revoke', { id: k.id })
    setBusy('')
    if (!r.ok) { toast.error(r.error || 'Could not revoke.'); return }
    toast.success(`"${k.label}" revoked.`)
    load()
  }

  const ago = iso => {
    if (!iso) return 'never used'
    const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
    if (mins < 2) return 'used just now'
    if (mins < 60) return `used ${mins} min ago`
    const h = Math.round(mins / 60)
    if (h < 48) return `used ${h}h ago`
    return `used ${Math.round(h / 24)}d ago`
  }
  const chip = (text, color) => (
    <span className="text-[12px] px-2 py-0.5 rounded-full"
      style={{ color: `var(${color})`, border: `1px solid color-mix(in srgb, var(${color}) 40%, transparent)` }}>{text}</span>
  )

  return (
    <Card className="space-y-3">
      <div>
        <h3 className={h3}>Outside Access (API keys)</h3>
        <p className={HINT}>
          Let an outside service read this site. Every key is read-only — nothing with a key can change a deal,
          run payroll or move money. Name a key after the tool you are giving it to, so you can revoke that one
          on its own later.
        </p>
      </div>
      {setup && (
        <p className="text-[13px] rounded-lg p-2" style={{ color: 'var(--warn)', border: '1px solid color-mix(in srgb, var(--warn) 40%, transparent)' }}>
          {setup}
        </p>
      )}
      {error && <p className="text-[13px]" style={{ color: 'var(--neg)' }}>{error}</p>}

      <div className="rounded-xl p-3 space-y-2" style={{ border: '1px solid var(--line)' }}>
        <div className="flex gap-2 flex-wrap items-center">
          <input className={inputCls} style={{ ...inputStyle, maxWidth: 220 }} value={label} maxLength={60}
            placeholder="Name, e.g. Grok" aria-label="Key name"
            onChange={e => setLabel(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') create() }} />
          <select className={inputCls} style={{ ...inputStyle, maxWidth: 180 }} value={access} aria-label="Access level"
            onChange={e => setAccess(e.target.value)}>
            <option value="full">Full access</option>
            <option value="dashboard">Dashboard only</option>
          </select>
          <PrimaryButton disabled={busy === 'new'} onClick={create}>Create key</PrimaryButton>
        </div>
        <p className={HINT}>{ACCESS_BLURB[access]}</p>
      </div>

      {keys === null && <p className={HINT}>Loading…</p>}
      {keys !== null && keys.length === 0 && !setup && <p className={HINT}>No keys yet.</p>}
      {(keys || []).map(k => (
        <div key={k.id} className="rounded-xl p-3 space-y-2" style={{ border: '1px solid var(--line)' }}>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[13px] font-bold text-bank-tx">{k.label}</span>
            {chip(k.access_label, k.access === 'full' ? '--warn' : '--pos')}
            {k.tail && <span className="text-[12px] text-bank-mu tabular-nums">ends ••••{k.tail}</span>}
            <span className="text-[12px] text-bank-mu">· {ago(k.last_used_at)}</span>
          </div>
          {k.note && <p className={HINT}>{k.note}</p>}
          <div className="flex gap-2 flex-wrap">
            <SecondaryButton compact disabled={busy === k.id} onClick={() => showKey(k)}>Show key</SecondaryButton>
            <SecondaryButton compact disabled={busy === k.id} onClick={() => showUrl(k)}>Connector URL</SecondaryButton>
            <SecondaryButton compact disabled={busy === k.id} onClick={() => revoke(k)}>Revoke</SecondaryButton>
          </div>
        </div>
      ))}

      {/* Keys set as Railway variables still authorize. They are listed so a
          key nobody can find on this page cannot keep working unexplained —
          they are removed in Railway, not here. */}
      {envKeys.length > 0 && (
        <div className="rounded-xl p-3 space-y-2" style={{ border: '1px dashed var(--line)' }}>
          <p className="text-[13px] font-bold text-bank-tx">Set in Railway</p>
          <p className={HINT}>These still have access and cannot be shown or revoked here — change them in the Railway variables for this service.</p>
          {envKeys.map(k => (
            <div key={k.slot} className="flex items-center gap-2 flex-wrap">
              <span className="text-[13px] text-bank-tx">{k.label}</span>
              {chip(k.access_label, k.access === 'full' ? '--warn' : '--pos')}
              <span className="text-[12px] text-bank-mu tabular-nums">ends ••••{k.tail}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

// ── DECISION 10b: SIX GROUPS, A CARD GRID TO LAND ON ──────────────────────
// The worst page on the site by a distance: eighteen sections in one scroll,
// 7,548px on a laptop, no grouping, no navigation and no search. To change
// the pay date rule you scrolled past six unrelated things; to find the API
// keys you had to know they are called "Outside Access".
//
// THE SHAPE WAS CHOSEN OVER TWO REJECTED ALTERNATIVES. A left rail carrying
// the summaries cost 248px of a 690px content pane — 23% spent permanently on
// navigation ("the side panel is given too much space in my opinion"). Groups
// as pills after picking one was rejected too ("I don't like that"). Keaton:
// **"I want the top pic but not toggles when you click into it"** — a grid to
// land on, and straight into the group with a back link.
//
// TWO PLACEMENTS THE DECISION DID NOT SPECIFY, and they are my calls: deal-note
// notifications sit under Deals (it is a per-deal-note setting), and Outside
// Access sits under Feeds — both are about systems outside the site talking to
// it, inbound and outbound. A seventh group would contradict the approved six.
const GROUPS = [
  {
    key: 'branding', title: 'Branding', icon: Palette,
    blurb: 'The logo and name shown in the header and the browser tab.',
    consequence: 'Applies to everyone immediately — no redeploy.',
    items: [
      { label: 'Logo', node: <LogoEditor /> },
      { label: 'Site Name', node: <TextSetting title="Site Name" settingKey="site_name"
          hint="Shown in the header next to the logo and as the browser-tab title."
          placeholder="Turf Time Dashboard" /> },
    ],
    summary: (st) => [st.site_name || 'Turf Time Dashboard', st.site_logo ? 'logo set' : 'no logo'],
  },
  {
    key: 'deals', title: 'Deals', icon: FileText,
    blurb: 'The lists a deal is built from, and who hears about a note on one.',
    consequence: 'Statuses are not fixed in the database — renaming one does not re-label deals already on it.',
    items: [
      { label: 'Deal Statuses', node: <StatusEditor /> },
      { label: 'Payment Methods', node: <ListEditor title="Payment Methods" settingKey="payment_methods"
          hint="Shown on every deal and in the create/edit form."
          placeholder="e.g. Self-Pay + Goodleap" /> },
      { label: 'Offices', node: <ListEditor title="Offices" settingKey="offices"
          hint="Selectable office locations on deals."
          placeholder="e.g. Phoenix" /> },
      { label: 'Override Exclusion Items', node: <ListEditor title="Override Exclusion Items" settingKey="override_exclusion_items"
          hint="Subcontracted products that earn no manager/director/VP override. On a deal, pick the item and enter its price — overrides then compute off baseline minus those amounts (baseline and job price don't change)."
          placeholder="e.g. Electrical" fallback={['Electrical', 'Gas', 'Pergolas']} /> },
      { label: 'Deal Note Notifications', node: <NoteNotifyEditor /> },
    ],
    summary: (st) => [
      `${(st.deal_statuses || []).length || 7} statuses`,
      `${(st.payment_methods || []).length} payment methods`,
      `${(st.offices || []).length} offices`,
    ],
  },
  {
    key: 'pay', title: 'Pay', icon: DollarSign,
    blurb: 'The override rates each role earns, and the day a deal pays out.',
    consequence: 'Changing a rate never re-prices a deal already sold, and existing pay dates never move.',
    items: [
      { label: 'Override Rates', node: <OverrideRatesEditor /> },
      { label: 'Pay Date Rule', node: <PayDateRuleEditor /> },
    ],
    summary: (st) => {
      const eras = st.override_rates || []
      const e = eras.length ? eras[eras.length - 1] : null
      const r = st.pay_date_rule || {}
      const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][(r.day || 5) - 1] || 'Fri'
      const tucson = e?.byOffice?.tucson
      return [
        e ? `Manager ${e.manager}%` : 'Manager 3%',
        e ? `Dir/VP ${e.default}%${tucson ? `, Tucson ${tucson}%` : ''}` : 'Dir/VP 5%, Tucson 3.75%',
        `${day}, week +${r.weeks_after ?? 1}`,
      ]
    },
  },
  {
    key: 'recognition', title: 'Recognition', icon: Trophy,
    blurb: 'The revenue clubs on the standings board and the floors that turn a figure red.',
    consequence: 'Display only — no club or floor changes a dollar anywhere.',
    items: [
      { label: 'Clubs', node: <ClubLaddersEditor /> },
      { label: 'Dashboard Red-Flag Floors', node: <DashboardFlagsEditor /> },
    ],
    summary: (st) => {
      const l = st.standings_clubs || {}
      const y = (l.year || []).length, q = (l.quarter || []).length, m = (l.month || []).length
      const prized = (l.year || []).filter(r => String(r?.prize ?? '').trim()).length
      return [
        `${m + q + y} club rungs`,
        prized ? `${prized} carry a prize` : 'no prizes set',
        st.perf_floors ? 'custom floors' : 'default floors',
      ]
    },
  },
  {
    key: 'feeds', title: 'Feeds & access', icon: Radio,
    blurb: 'What comes in from the CRM, and what can read the site from outside.',
    consequence: 'A feed only ever writes the columns its payload supplied, and a human correction always beats it.',
    items: [
      { label: 'Lead Feed (CRM Webhook)', node: <LeadFeedEditor /> },
      { label: 'Field Activity Feed (Door Knocks)', node: <FieldFeedEditor /> },
      { label: 'Feed: Not Field Reps', node: <ListEditor title="Feed: Not Field Reps" settingKey="feed_non_reps"
          hint="Names the CRM sends that aren't field reps — inside sales, or someone who's left. Their appointments still count in full for whoever RAN them; the name just stops being flagged as a missing setter forever. Match is on the whole name, case-insensitive."
          placeholder="e.g. Josh Hilton" /> },
      { label: 'Estimates From Leads — Start Date', node: <DateSetting title="Estimates From Leads — Start Date" settingKey="estimates_from_leads_date" fallback=""
          hint="On and after this date, a rep's estimate count comes from the Leads feed — every appointment that RAN — instead of the hand-entered weekly numbers. Earlier weeks keep their manual entries, so history stays intact. Leave blank to keep using manual entry everywhere." /> },
      { label: 'Outside Access (API keys)', node: <ApiKeysEditor /> },
    ],
    summary: (st) => [
      st.lead_field_map ? 'lead feed mapped' : 'lead feed unmapped',
      `${(st.feed_non_reps || []).length} non-reps`,
      st.estimates_from_leads_date ? `estimates from ${st.estimates_from_leads_date}` : 'estimates manual',
    ],
  },
  {
    key: 'data', title: 'Data & history', icon: AlertTriangle, careful: true,
    blurb: 'The legacy cutoff and the two lists that stop a job importing at all.',
    // "CAREFUL" IS ITS OWN BAND, WITH A REASON. A flat list of eighteen
    // siblings cannot say that one of them silently stops a deal importing.
    consequence: 'A wrong entry in either sync list silently stops a deal importing — and only blocks NEW imports, so anything already in the site stays.',
    items: [
      { label: 'Data Start Date', node: <DateSetting title="Data Start Date" settingKey="data_start_date" fallback="2026-06-01"
          hint="Deals closed before this date are treated as legacy: they still count in historical totals, but they're left out of the Needs-review staging list, the payroll overdue nag, and the Watchdog's background alerts. You'll still be prompted as they reach their pay-date run." /> },
      { label: 'Sync: Excluded Reps', node: <ListEditor title="Sync: Excluded Reps" settingKey="sync_excluded_reps"
          hint="The sheet sync never imports deals for these sales reps. Matched on whole name WORDS in either direction, so 'Tanner Arnett' also catches a sheet cell reading just 'Tanner' — and 'Jack' never catches 'Jackson'. Only blocks NEW imports; a deal already in the site stays until you hide or delete it."
          placeholder="e.g. Rhett" fallback={['rhett', 'ronnie']} /> },
      { label: 'Sync: Skip Deal Names', node: <ListEditor title="Sync: Skip Deal Names" settingKey="sync_skip_names"
          hint="Jobs whose customer name contains any of these are skipped as junk/test rows (case-insensitive substring)."
          placeholder="e.g. test" fallback={['test', 'cute']} /> },
    ],
    summary: (st) => [
      `data from ${st.data_start_date || '2026-06-01'}`,
      `${(st.sync_excluded_reps || ['rhett', 'ronnie']).length} excluded reps`,
      `${(st.sync_skip_names || ['test', 'cute']).length} skip names`,
    ],
  },
]

const WARN_WASH = {
  background: 'color-mix(in srgb, var(--warn) 8%, transparent)',
  border: '1px solid color-mix(in srgb, var(--warn) 34%, transparent)',
}

function GroupCard({ group, settings, onOpen }) {
  const Icon = group.icon
  // THE LANDING PAGE IS AN AUDIT: every card states what its group is
  // currently set to, so the whole configuration of the site reads from one
  // screen without opening anything.
  let bits = []
  try { bits = group.summary(settings) || [] } catch { bits = [] }
  return (
    <button type="button" onClick={() => onOpen(group.key)}
      className="text-left p-4 rounded-xl w-full min-h-[44px] hover:bg-bank-raise transition-colors"
      style={group.careful ? { ...WARN_WASH, borderRadius: 12 } : SURFACE.card}>
      <span className="flex items-center gap-2">
        <Icon size={15} className={group.careful ? 'text-bank-warn-tx' : 'text-bank-gold-tx'} aria-hidden="true" />
        <span className="text-[15px] font-bold text-bank-tx">{group.title}</span>
        <span className="text-[12px] text-bank-fa ml-auto tabular-nums">{group.items.length}</span>
      </span>
      <span className="block text-[13px] text-bank-mu mt-1.5">{group.blurb}</span>
      {bits.length > 0 && (
        <span className="block text-[13px] text-bank-fa mt-2 tabular-nums">{bits.join(' · ')}</span>
      )}
    </button>
  )
}

export default function SettingsPanel() {
  const { settings } = useSettings()
  const [open, setOpen] = useState(null)
  const [q, setQ] = useState('')

  // SEARCH IS IN THE HEADER IN BOTH STATES. Eighteen settings means you
  // usually know what you want, and "Outside Access (API keys)" is
  // unfindable by browsing.
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return null
    const out = []
    for (const g of GROUPS) for (const it of g.items) {
      if (it.label.toLowerCase().includes(t) || g.title.toLowerCase().includes(t)) out.push({ g, it })
    }
    return out
  }, [q])

  const group = GROUPS.find(g => g.key === open) || null
  const Search = (
    <div className="relative flex-1 min-w-0 sm:max-w-xs">
      <SearchIcon size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-bank-fa pointer-events-none" aria-hidden="true" />
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search settings"
        aria-label="Search settings"
        className="w-full pl-8 pr-2 py-2 min-h-[44px] md:min-h-0 rounded-lg text-[13px] text-bank-tx bg-transparent"
        style={{ border: '1px solid var(--line)' }} />
    </div>
  )

  if (hits) {
    return (
      <div className="space-y-3" style={{ color: 'var(--tx)' }}>
        <div className="flex items-center gap-2 flex-wrap">{Search}
          <span className="text-[13px] text-bank-fa">{hits.length} match{hits.length === 1 ? '' : 'es'}</span>
        </div>
        {hits.length === 0
          ? <p className="text-[13px] text-bank-mu">Nothing matches “{q}”.</p>
          : hits.map(({ g, it }, i) => (
            <div key={g.key + i}>
              <p className="text-[12px] font-bold uppercase tracking-wider text-bank-fa mb-1.5">{g.title}</p>
              {it.node}
            </div>
          ))}
      </div>
    )
  }

  if (group) {
    const Icon = group.icon
    return (
      <div className="space-y-4" style={{ color: 'var(--tx)' }}>
        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" onClick={() => setOpen(null)}
            className="inline-flex items-center gap-1 text-[13px] text-bank-gold-tx hover:underline min-h-[44px] md:min-h-0">
            <ChevronLeft size={14} aria-hidden="true" /> All settings
          </button>
          {Search}
        </div>
        <div className="p-3.5 rounded-xl" style={group.careful ? { ...WARN_WASH, borderRadius: 12 } : SURFACE.raise}>
          <p className="flex items-center gap-2 text-[15px] font-bold text-bank-tx">
            <Icon size={15} className={group.careful ? 'text-bank-warn-tx' : 'text-bank-gold-tx'} aria-hidden="true" />
            {group.title}
          </p>
          {/* EACH GROUP LEADS WITH WHAT IT DOES AND WHAT THE CONSEQUENCE IS.
              That knowledge lived in CLAUDE.md and nowhere a user could see it. */}
          <p className="text-[13px] text-bank-mu mt-1">{group.blurb}</p>
          <p className="text-[13px] text-bank-fa mt-1">{group.consequence}</p>
        </div>
        {group.items.map((it, i) => <div key={i}>{it.node}</div>)}
      </div>
    )
  }

  return (
    <div className="space-y-4" style={{ color: 'var(--tx)' }}>
      <div className="flex items-center gap-2 flex-wrap">{Search}</div>
      <p className="text-[13px] text-bank-mu">
        Changes here apply across the site immediately for everyone — no redeploy needed.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {GROUPS.filter(g => !g.careful).map(g => (
          <GroupCard key={g.key} group={g} settings={settings} onOpen={setOpen} />
        ))}
      </div>
      {/* The careful band sits apart, bordered, with its reason stated. */}
      <div>
        <p className="text-[12px] font-bold uppercase tracking-wider text-bank-fa mb-2">
          Careful — these change what the whole site counts
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {GROUPS.filter(g => g.careful).map(g => (
            <GroupCard key={g.key} group={g} settings={settings} onOpen={setOpen} />
          ))}
        </div>
      </div>
    </div>
  )
}
