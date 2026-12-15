// ============================================================
// The prize locker, drawn as prizes rather than as a table (migration 067).
//
// Per Keaton, from an approved mockup: "each prize is a circle that fills
// around the item… As an admin i need my view to show my everyones results."
//
// TWO VIEWS, ONE ENGINE. Both read `entry.locker` straight off
// `competitionStandings`, so neither can disagree with the board above it:
//   • MyLocker  — the chain a rep sees, BIGGEST PRIZE AT THE TOP so they
//                 scroll up toward what is worth chasing, landing on the one
//                 they are currently on.
//   • LockerGrid — one row per entrant, one small ring per prize, which is
//                 the whole roster at a glance.
// ============================================================
import { useEffect, useMemo, useRef } from 'react'
import { fmtScore } from '../utils/competition'
import { SURFACE } from './ui'

const WELL = SURFACE.well

// A prize states its number in ITS OWN metric — a ladder can mix them.
const tierAt = (t, perRep) => fmtScore(t.at, t.metric, perRep)
const scoreOn = (entry, metric) => Number(entry?.scores?.[metric] ?? entry?.score ?? 0)
const cleared = (entry, t) => scoreOn(entry, t.metric) >= t.at
// "sale"/"sales" — "1 sales behind you" reads as a bug. Revenue has no plural.
const units = (v, metric) => metric === 'deals' ? (Math.abs(Number(v)) === 1 ? 'sale' : 'sales') : 'revenue'

// ── one ring ────────────────────────────────────────────────────────────
// The photo sits inside; the progress is the stroke around it. With no photo
// the prize's initial stands in, so a ladder still reads before anyone has
// uploaded anything.
export function PrizeRing({ tier, entry, size = 112, stroke = 7, showName = true }) {
  const done = cleared(entry, tier)
  const have = scoreOn(entry, tier.metric)
  const pct = tier.at > 0 ? Math.min(Math.max(have / tier.at, 0), 1) : 0
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const img = Math.round(size * 0.42)
  const name = (tier.prize || '').trim()
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={done ? 'var(--pos)' : 'var(--gold)'} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct)} />
      </svg>
      <div className="absolute grid place-items-center text-center px-[10%]" style={{ gap: 2 }}>
        {tier.image
          ? <img src={tier.image} alt="" className="rounded-full object-cover"
              style={{ width: img, height: img, opacity: done ? 1 : 0.6 }} />
          : <span className="font-bold text-bank-fa" style={{ fontSize: Math.round(size * 0.22) }}>
              {name ? name[0].toUpperCase() : '?'}
            </span>}
        {showName && (
          <span className="text-[11px] leading-tight" style={{ color: done ? 'var(--tx)' : 'var(--mu)' }}>
            {name || 'Unnamed prize'}
          </span>
        )}
      </div>
      {done && size >= 70 && (
        <span className="absolute grid place-items-center rounded-full font-bold"
          style={{ right: 2, top: 4, width: 20, height: 20, fontSize: 12, background: 'var(--pos)', color: '#13201a' }}
          aria-label="Earned">✓</span>
      )}
    </div>
  )
}

// ── the rep's own locker ────────────────────────────────────────────────
export function MyLocker({ tiers, entry, standings, perRep }) {
  const hereRef = useRef(null)
  const boxRef = useRef(null)
  const lock = entry?.locker || null
  const next = lock?.next || null

  // BIGGEST AT THE TOP. The stored order runs smallest-first (that is what the
  // builder writes and what 067 baked into existing ladders), so the chain is
  // the reverse of it and a rep scrolls UP toward the prizes worth chasing.
  const chain = useMemo(() => [...tiers].reverse(), [tiers])

  // Land on the prize they are currently on, rather than at the top of a
  // ladder whose first rungs they cleared months ago.
  //
  // THE CHAIN SCROLLS INSIDE ITSELF, and this sets that box's scrollTop
  // DIRECTLY rather than calling scrollIntoView — which walks every scrollable
  // ancestor and would yank the whole Competitions page to the middle of one
  // card the moment it loaded. A fifteen-prize ladder is also taller than any
  // screen, so the card needs a bounded height regardless.
  useEffect(() => {
    const box = boxRef.current, here = hereRef.current
    if (!box || !here) return
    box.scrollTop = Math.max(0, here.offsetTop - box.clientHeight / 2 + here.clientHeight / 2)
  }, [entry?.id, next?.id])

  // Who is immediately above and below on the board — a locker on its own
  // says nothing about whether you are winning. The gap is stated in the
  // metric of the prize THEY are chasing, because that is the number they can
  // do something about today.
  const near = useMemo(() => {
    const i = standings.findIndex(e => e.id === entry?.id)
    if (i < 0) return null
    const gap = (other, dir) => {
      if (!next) return 'every prize earned'
      const mine = scoreOn(entry, next.metric)
      const theirs = scoreOn(other, next.metric)
      const first = (other.name || '').split(' ')[0] || 'them'
      if (dir === 'up') {
        return theirs > mine
          ? `${fmtScore(theirs - mine, next.metric, perRep)} more ${units(theirs - mine, next.metric)} to pass ${first}`
          : `${first} is ahead on prizes`
      }
      return theirs < mine
        ? `${fmtScore(mine - theirs, next.metric, perRep)} ${units(mine - theirs, next.metric)} behind you`
        : `${first} is ahead of you on ${units(2, next.metric)}`
    }
    return {
      rank: i + 1, field: standings.length,
      above: i > 0 ? { e: standings[i - 1], line: gap(standings[i - 1], 'up') } : null,
      below: i < standings.length - 1 ? { e: standings[i + 1], line: gap(standings[i + 1], 'down') } : null,
    }
  }, [standings, entry, next, perRep])

  if (!tiers.length || !entry) return null

  const nbRow = (n, dir) => n && (
    <div className="flex items-center gap-2.5 px-3 py-1.5">
      <span className="w-3 text-center text-[9px] flex-shrink-0"
        style={{ color: dir === 'up' ? 'var(--pos)' : 'var(--mu)' }}>{dir === 'up' ? '▲' : '▼'}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-bank-tx">{n.e.name}</span>
      <span className="text-[13px] whitespace-nowrap tabular-nums"
        style={{ color: dir === 'up' ? 'var(--gold-tx)' : 'var(--mu)' }}>{n.line}</span>
    </div>
  )

  return (
    <div className="mt-3 rounded-xl overflow-hidden" data-locker="mine" style={WELL}>
      {/* Your spot — the standings a locker cannot show on its own. */}
      {near && (
        <div className="py-2 border-b border-bank-line">
          <div className="px-3 pb-1 text-[11px] uppercase tracking-wider text-bank-fa font-semibold">
            Your spot — #{near.rank} of {near.field}
          </div>
          {nbRow(near.above, 'up')}
          <div className="flex items-center gap-2.5 px-3 py-1.5"
            style={{ background: 'color-mix(in srgb, var(--gold) 9%, transparent)' }}>
            <span className="w-3 flex-shrink-0" />
            <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-bank-tx">You</span>
            <span className="text-[13px] text-bank-fa whitespace-nowrap tabular-nums">
              {lock.unlocked} of {lock.total} prizes
            </span>
          </div>
          {nbRow(near.below, 'down')}
        </div>
      )}

      <div ref={boxRef} className="flex flex-col items-center py-5 px-3 overflow-y-auto"
        style={{ maxHeight: 'min(70vh, 560px)' }}>
        {chain.map((t, i) => {
          const isHere = next && t.id === next.id
          return (
            <div key={t.id || i} className="flex flex-col items-center w-full" ref={isHere ? hereRef : null}>
              {i > 0 && <div className="w-px h-10" style={{ background: 'var(--line)' }} />}
              {isHere && (
                <span className="mb-1.5 text-[10px] uppercase tracking-wider font-bold rounded-full px-2.5 py-[2px]"
                  style={{ background: 'var(--gold)', color: 'var(--gold-ink)' }}>You{String.fromCharCode(8217)}re here</span>
              )}
              <PrizeRing tier={t} entry={entry} />
              <div data-prize-progress className="mt-2 text-[21px] font-bold tabular-nums leading-none"
                style={{ color: cleared(entry, t) ? 'var(--pos)' : isHere ? 'var(--gold-tx)' : 'var(--mu)' }}>
                {/* Clamped once earned: a full ring over "23 / 10" reads as a
                    bug. Their real total is on the board above. */}
                {fmtScore(Math.min(scoreOn(entry, t.metric), t.at), t.metric, perRep)} / {tierAt(t, perRep)}
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-[.14em] text-bank-fa font-semibold">
                {t.metric === 'deals' ? 'sales' : 'revenue'}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── everyone, for an admin ──────────────────────────────────────────────
export function LockerGrid({ tiers, standings, perRep }) {
  if (!tiers.length || !standings.length) return null
  return (
    <div className="mt-3 rounded-xl overflow-hidden" data-locker="grid" style={WELL}>
      <div className="px-3 py-2 border-b border-bank-line flex items-baseline justify-between gap-3 flex-wrap">
        <span className="text-[13px] font-semibold text-bank-tx">Everyone{String.fromCharCode(8217)}s locker</span>
        <span className="text-[13px] text-bank-fa">
          {standings.length} {standings.length === 1 ? 'entrant' : 'entrants'} · {tiers.length} prizes
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full" style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th className="text-left text-[11px] uppercase tracking-wider text-bank-fa font-semibold px-3 py-2 whitespace-nowrap">Entrant</th>
              <th className="text-left text-[11px] uppercase tracking-wider text-bank-fa font-semibold px-3 py-2 whitespace-nowrap">Earned</th>
              {tiers.map((t, i) => (
                <th key={t.id || i} className="px-2 py-2 text-center text-[11px] text-bank-fa font-semibold whitespace-nowrap">
                  <span className="block truncate max-w-[88px] mx-auto">{(t.prize || '').trim() || `Prize ${i + 1}`}</span>
                  <span className="block font-normal tabular-nums normal-case tracking-normal">{tierAt(t, perRep)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {standings.map(e => (
              <tr key={e.id} className="border-t border-bank-line">
                <td className="px-3 py-2 text-[13px] text-bank-tx whitespace-nowrap">{e.name}</td>
                <td className="px-3 py-2 text-[13px] font-bold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--gold-tx)' }}>
                  {e.locker?.unlocked ?? 0} / {tiers.length}
                </td>
                {tiers.map((t, i) => (
                  <td key={t.id || i} className="px-2 py-2">
                    <div className="grid place-items-center">
                      <PrizeRing tier={t} entry={e} size={38} stroke={4} showName={false} />
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
