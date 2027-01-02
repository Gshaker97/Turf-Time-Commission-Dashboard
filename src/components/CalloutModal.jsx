import { useMemo, useState } from 'react'
import { X, Swords, Check } from 'lucide-react'
import { SURFACE, GOLD_WASH, FieldLabel, Input, Select, PrimaryButton, SecondaryButton, IconButton, DateField } from './ui'
import { COMP_METRICS } from '../utils/competition'
import { CALLOUT_MODES, calloutShape, buildCallout } from '../utils/callout'
import { PersonPicker } from './DealModal'
import { toast } from '../lib/toast'

const PANEL = { ...SURFACE.well, borderRadius: 12 }

// ── Call someone out (Decision 7a) ────────────────────────────────────────
// FOUR FIELDS, ONE SCREEN, against the admin builder's 21: who, most what, how
// long, what's at stake. Per Keaton, the thing that makes the floor as
// competitive as the floor wants to be rather than as competitive as his
// calendar.
//
// THE REP NEVER PICKS A TYPE. One person added is a duel; two or more and the
// free-for-all / teams choice appears. `calloutShape` turns that into
// `matchup` / `individual` / `squads`, all of which already score.
export default function CalloutModal({ me, users = [], onSave, onClose }) {
  const [inviteIds, setInviteIds] = useState([])
  const [mode, setMode] = useState('ffa')
  const [mySideIds, setMySideIds] = useState([])
  const [metric, setMetric] = useState('revenue')
  const [days, setDays] = useState('7')
  const [start, setStart] = useState(() => new Date().toISOString().slice(0, 10))
  const [prize, setPrize] = useState('')
  const [busy, setBusy] = useState(false)

  const nameOf = (id) => users.find(u => u.id === id)?.name || null
  // Everyone active except the challenger. A deactivated person cannot be
  // called out — the same rule the builder's pick lists follow.
  const pool = useMemo(() => users.filter(u => u.active !== false && u.id !== me), [users, me])
  const shape = calloutShape(inviteIds.length, mode)

  // HOW LONG, not "pick two dates": a rep setting up a challenge on the spot
  // should not have to do date arithmetic. The end is derived and shown.
  const end = useMemo(() => {
    if (!start) return ''
    const [y, m, d] = start.split('-').map(Number)
    const dt = new Date(y, m - 1, d + Math.max(1, Number(days) || 7) - 1)
    const p = (n) => String(n).padStart(2, '0')
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`
  }, [start, days])

  const add = (id) => {
    if (!id || inviteIds.includes(id)) return
    setInviteIds(v => [...v, id])
  }
  const drop = (id) => {
    setInviteIds(v => v.filter(x => x !== id))
    setMySideIds(v => v.filter(x => x !== id))
  }
  const toggleSide = (id) =>
    setMySideIds(v => v.includes(id) ? v.filter(x => x !== id) : [...v, id])

  async function submit() {
    const built = buildCallout({ me, inviteIds, metric, startDate: start, endDate: end,
                                prize, mode, myTeamIds: mySideIds, nameOf })
    if (built.error) { toast.error(built.error); return }
    setBusy(true)
    const ok = await onSave(built.row)
    setBusy(false)
    if (ok) onClose?.()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ background: 'rgba(0,0,0,0.55)' }} onClick={onClose}>
      <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl"
        style={SURFACE.card} onClick={e => e.stopPropagation()} role="dialog" aria-label="Call someone out">
        <div className="flex items-center gap-2 px-4 py-3.5 border-b border-bank-line sticky top-0 z-10"
          style={SURFACE.card}>
          <Swords size={16} className="text-bank-gold-tx" />
          <h2 className="text-[15px] font-bold text-bank-tx flex-1">Call someone out</h2>
          <IconButton onClick={onClose} aria-label="Close"><X size={16} /></IconButton>
        </div>

        <div className="p-4 space-y-4">
          {/* 1 — WHO */}
          <div>
            <FieldLabel>Who are you calling out?</FieldLabel>
            <div className="mt-1.5">
              <PersonPicker value="" onChange={add} users={pool.filter(u => !inviteIds.includes(u.id))}
                placeholder="Search the roster…" />
            </div>
            {inviteIds.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {inviteIds.map(id => (
                  <span key={id} className="inline-flex items-center gap-1.5 text-[13px] font-semibold px-2 py-1 rounded-full"
                    style={GOLD_WASH}>
                    {nameOf(id) || 'Someone'}
                    <button onClick={() => drop(id)} aria-label={`Remove ${nameOf(id)}`}
                      className="text-bank-mu hover:text-bank-tx"><X size={12} /></button>
                  </span>
                ))}
              </div>
            )}
            {shape && (
              <p className="text-[13px] text-bank-fa mt-2">
                {shape.type === 'matchup' ? 'Head to head.'
                  : shape.type === 'squads' ? 'Two sides — everyone has to be in for it to run.'
                  : 'Free-for-all — it runs with whoever says yes.'}
              </p>
            )}
          </div>

          {/* The free-for-all / teams choice only appears once there are two —
              with one person there is no team to be on. */}
          {inviteIds.length >= 2 && (
            <div>
              <FieldLabel>How does it work?</FieldLabel>
              <div className="flex gap-1.5 mt-1.5">
                {CALLOUT_MODES.map(m => (
                  <button key={m.key} onClick={() => setMode(m.key)} type="button"
                    className="flex-1 px-3 py-2 min-h-[44px] rounded-xl text-[13px] font-bold text-left"
                    style={mode === m.key ? GOLD_WASH : PANEL}>
                    <span className={mode === m.key ? 'text-bank-gold-tx' : 'text-bank-tx'}>{m.label}</span>
                    <span className="block text-[12px] font-normal text-bank-fa mt-0.5">{m.hint}</span>
                  </button>
                ))}
              </div>
              {mode === 'teams' && (
                <div className="mt-2 px-3 py-2.5 space-y-1.5" style={PANEL}>
                  <p className="text-[13px] text-bank-mu">Tick who is on <b>your</b> side. Everyone else is the other side — they need not be even.</p>
                  <div className="flex flex-wrap gap-1.5">
                    {inviteIds.map(id => (
                      <button key={id} type="button" onClick={() => toggleSide(id)}
                        className="inline-flex items-center gap-1.5 text-[13px] px-2 py-1 rounded-full min-h-[32px]"
                        style={mySideIds.includes(id) ? GOLD_WASH : { ...SURFACE.raise, borderRadius: 999 }}>
                        {mySideIds.includes(id) && <Check size={12} className="text-bank-gold-tx" />}
                        {nameOf(id) || 'Someone'}
                      </button>
                    ))}
                  </div>
                  <p className="text-[12px] text-bank-fa">
                    Your side: you{mySideIds.length ? ` + ${mySideIds.length}` : ''} · the other side: {inviteIds.length - mySideIds.length}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 2 — MOST WHAT */}
          <div>
            <FieldLabel>Most what?</FieldLabel>
            <Select value={metric} onChange={e => setMetric(e.target.value)} className="mt-1.5">
              {COMP_METRICS.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
            </Select>
          </div>

          {/* 3 — HOW LONG */}
          <div>
            <FieldLabel>How long?</FieldLabel>
            <div className="flex gap-1.5 mt-1.5">
              {[['7', 'A week'], ['14', 'Two weeks'], ['30', 'A month']].map(([v, label]) => (
                <button key={v} type="button" onClick={() => setDays(v)}
                  className="flex-1 px-3 py-2 min-h-[44px] rounded-xl text-[13px] font-bold"
                  style={days === v ? GOLD_WASH : PANEL}>
                  <span className={days === v ? 'text-bank-gold-tx' : 'text-bank-tx'}>{label}</span>
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 mt-2">
              <span className="text-[13px] text-bank-mu flex-shrink-0">From</span>
              <DateField value={start} onChange={e => setStart(e.target.value)} aria-label="Start date" />
              <span className="text-[13px] text-bank-fa min-w-0">
                {end ? `through ${end}` : ''}
              </span>
            </div>
          </div>

          {/* 4 — WHAT'S AT STAKE */}
          <div>
            <FieldLabel>What's at stake?</FieldLabel>
            <Input value={prize} onChange={e => setPrize(e.target.value)} className="mt-1.5"
              placeholder="Loser buys lunch" aria-label="What's at stake" />
          </div>

          <p className="text-[13px] text-bank-fa">
            {inviteIds.length === 1
              ? `${nameOf(inviteIds[0]) || 'They'} will be asked to accept.`
              : inviteIds.length > 1 ? 'Everyone you picked will be asked to accept.' : ''}
            {' '}An admin approves it before it goes live.
          </p>
        </div>

        <div className="flex gap-2 px-4 py-3 border-t border-bank-line sticky bottom-0" style={SURFACE.card}>
          <SecondaryButton onClick={onClose} className="flex-1 justify-center">Cancel</SecondaryButton>
          <PrimaryButton onClick={submit} disabled={busy || !inviteIds.length || !start}
            className="flex-1 justify-center">
            <Swords size={14} /> {busy ? 'Sending…' : 'Send the call-out'}
          </PrimaryButton>
        </div>
      </div>
    </div>
  )
}
