import { useState } from 'react'
import { Check, Crown } from 'lucide-react'
import { fmtScore, bracketFocus } from '../utils/competition'
import { SURFACE } from './ui'

// ── The knockout board (Decision 7b) ──────────────────────────────────────
// Per the spec: **a tree does not fit a phone**, so this shows ONE ROUND AT A
// TIME with the path above it and the knocked-out named below. A real bracket
// diagram needs ~4 columns and connector lines; at 390px that is either
// unreadable or sideways-scrolling, and this page is read on phones.
//
// Everything here comes off `buildBracket` — the component decides nothing
// about who won.

const WASH = { background: 'color-mix(in srgb, var(--gold) 12%, transparent)',
               border: '1px solid color-mix(in srgb, var(--gold) 34%, transparent)' }

function Side({ s, won, lost }) {
  if (!s) {
    return (
      <div className="flex items-center justify-between px-2.5 py-2 rounded-lg opacity-55"
        style={{ ...SURFACE.well, borderRadius: 8 }}>
        <span className="text-[13px] text-bank-fa italic">bye</span>
      </div>
    )
  }
  return (
    <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg"
      style={won ? { ...WASH, borderRadius: 8 } : { ...SURFACE.well, borderRadius: 8, opacity: lost ? 0.5 : 1 }}>
      <span className="flex items-center gap-1.5 min-w-0">
        <span className="text-[11px] tabular-nums text-bank-fa w-4 flex-shrink-0">{s.seed}</span>
        <span className={`text-[13px] font-semibold truncate ${won ? 'text-bank-gold-tx' : 'text-bank-tx'}`}>
          {s.name}
        </span>
        {won && <Check size={12} className="text-bank-gold-tx flex-shrink-0" />}
      </span>
      {/* A LIVE round shows the running figures and advances nobody — the
          scores are the point of watching it. */}
      <span className="text-[13px] tabular-nums text-bank-mu flex-shrink-0">{s.scoreText}</span>
    </div>
  )
}

export default function BracketBoard({ bracket, comp, onSetWinner = null }) {
  const [at, setAt] = useState(() => bracketFocus(bracket))
  if (!bracket?.rounds?.length) {
    return <p className="text-[13px] text-bank-fa">Pick at least two people to draw a bracket.</p>
  }
  const rounds = bracket.rounds
  const r = rounds[Math.min(at, rounds.length - 1)]
  const fmt = (v) => fmtScore(v, comp?.metric)

  return (
    <div className="space-y-3">
      {/* THE PATH — which round you are looking at, and which are done. */}
      <div className="flex flex-wrap items-center gap-1">
        {rounds.map((x, i) => (
          <span key={x.index} className="flex items-center gap-1">
            {i > 0 && <span className="text-bank-fa text-[12px]">·</span>}
            <button onClick={() => setAt(i)} type="button"
              className="px-2.5 py-1 min-h-[32px] rounded-full text-[13px] font-semibold"
              style={i === at ? { ...WASH, borderRadius: 999 } : { ...SURFACE.raise, borderRadius: 999 }}>
              <span className={i === at ? 'text-bank-gold-tx' : 'text-bank-mu'}>{x.name}</span>
              {x.complete && <Check size={11} className="inline ml-1 text-bank-gold-tx" />}
            </button>
          </span>
        ))}
      </div>

      <p className="text-[13px] text-bank-fa">
        {r.start
          ? <>{r.start} → {r.end}{r.status === 'active' ? ' · running now' : r.status === 'upcoming' ? ' · not started' : ''}</>
          : 'No dates set for this round yet — add a round to the contest and it will score.'}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {r.matches.map(m => {
          const side = (s) => s ? { ...s, scoreText: r.start ? fmt(s.score) : '—' } : null
          return (
            <div key={m.key} className="space-y-1 p-2 rounded-xl" style={SURFACE.raise}>
              <Side s={side(m.a)} won={m.decided && m.winnerId === m.a?.id}
                lost={m.decided && m.winnerId !== m.a?.id} />
              <Side s={side(m.b)} won={m.decided && m.winnerId === m.b?.id}
                lost={m.decided && m.winnerId !== m.b?.id} />
              {/* A tie IS resolved here — the only place on this page that
                  does — so it says so rather than looking arbitrary. */}
              {(m.tie || m.overridden || m.bye) && (
                <p className="text-[12px] text-bank-fa px-1">
                  {m.overridden ? 'Set by an admin'
                    : m.bye ? 'Walks through — no opponent'
                    : 'Level on the week — the better seed advances'}
                </p>
              )}
              {onSetWinner && m.a && m.b && (
                <div className="flex gap-1 px-1 pt-0.5">
                  {[m.a, m.b].map(s => (
                    <button key={s.id} type="button" onClick={() => onSetWinner(m.key, s.id)}
                      className="text-[12px] px-2 py-1 min-h-[32px] rounded-lg text-bank-mu hover:text-bank-tx"
                      style={{ ...SURFACE.well, borderRadius: 8 }}>
                      {m.winnerId === s.id ? '✓ ' : ''}{s.name.split(' ')[0]} through
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {bracket.champion && (
        <p className="flex items-center gap-2 px-3 py-2.5 rounded-xl text-[14px] font-bold" style={WASH}>
          <Crown size={15} className="text-bank-gold-tx" />
          <span className="text-bank-gold-tx">{bracket.champion.name} takes it</span>
        </p>
      )}

      {/* BEING NAMED AFTER YOU ARE OUT is a record of having been in it — the
          spec's own words, and why this is a list of names rather than a count. */}
      {bracket.eliminated.length > 0 && (
        <div className="pt-1">
          <p className="text-[12px] uppercase tracking-wider font-bold text-bank-fa mb-1.5">Out</p>
          <div className="flex flex-wrap gap-1.5">
            {bracket.eliminated.map(e => (
              <span key={e.id} className="text-[13px] px-2 py-1 rounded-full text-bank-mu"
                style={{ ...SURFACE.well, borderRadius: 999 }}>
                {e.name} <span className="text-bank-fa">· {e.round}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
