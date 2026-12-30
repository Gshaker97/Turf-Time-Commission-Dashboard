import { useState, useMemo } from 'react'
import { ChevronUp, ChevronDown, Minus, Trophy, Copy, Check } from 'lucide-react'
import {
  COUNTED_AS, metricField, clubFor, nextClub,
  splitStandings, neighbourhood, standingsGaps, rankMovement,
  clubCrossings, recentCloses, recentlyHappened,
} from '../utils/standings'
import { fmt } from '../utils/commission'
import { Card, Pill, PillGroup, SecondaryButton, SURFACE } from './ui'
import RangeButton from './RangeButton'
import { copyTable } from '../lib/clipboard'

// The running standings board — the permanent company-wide scoreboard at the
// top of the Dashboard.
//
// Design: docs/superpowers/specs/2026-12-30-dashboard-leaderboard-design.md
//
// PRESENTATIONAL. Every rule lives in utils/standings.js; this file decides
// nothing about who is where. There is deliberately NO `scope` prop: the board
// is company-wide permanently (per Keaton, "standings stay company wide"), so
// it must not be able to accept a scope and drift into following the page's
// drill.
//
// There is also no sorting and no Commission column, per Keaton: "the goal of
// this isnt money, its competition". Both live on the existing Rep Leaderboard
// in the breakdown card below, which this does not touch.

const GOLD = 'var(--gold-tx)'

// Day-grained, because `sale_date` is a DATE column with no clock on it — an
// hours-ago figure would be invented.
function agoLabel(day, todayISO) {
  if (!day || !todayISO) return ''
  if (day === todayISO) return 'today'
  const [y1, m1, d1] = todayISO.split('-').map(Number)
  const [y2, m2, d2] = day.split('-').map(Number)
  const days = Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86400000)
  if (days === 1) return 'yesterday'
  if (days > 1) return `${days} days ago`
  return ''
}

function Move({ m }) {
  if (!m || !m.delta) return <Minus size={12} className="text-bank-fa" aria-label="no change" />
  const up = m.delta > 0
  const Icon = up ? ChevronUp : ChevronDown
  return (
    <span className="inline-flex items-center gap-0.5 tabular-nums"
      style={{ color: up ? 'var(--pos)' : 'var(--neg)' }}
      aria-label={`${up ? 'up' : 'down'} ${Math.abs(m.delta)}`}>
      <Icon size={13} />{Math.abs(m.delta)}
    </span>
  )
}

function ClubChip({ club }) {
  if (!club) return <span className="text-bank-fa text-[12px]">—</span>
  return (
    <span className="inline-block px-2 py-0.5 rounded-md text-[12px] font-bold whitespace-nowrap"
      style={{ color: GOLD, background: 'rgba(191,164,108,0.10)', border: '1px solid rgba(191,164,108,0.35)' }}>
      {club.name}
    </span>
  )
}

const TH = 'text-[11px] font-semibold text-bank-fa uppercase tracking-wide px-2 py-1.5 whitespace-nowrap'
const TD = 'px-2 py-2 text-[13px] whitespace-nowrap'

export default function StandingsBoard({
  rows = [], prevRows = [], snapshots = [], deals = [], usersById,
  // No `isAdmin`: `leaderboard()` already drops ghost reps for non-admins
  // upstream, and the Copy export drops them for EVERYONE (a ghost never
  // leaves the building). An unused prop here would read as a gate that isn't.
  ladder = [], meId = null, todayISO = '',
  range = {}, onRangeChange, counted = 'total', onCountedChange,
  periodLabel = '',
}) {
  const [view, setView] = useState('me')
  const [copied, setCopied] = useState(false)
  const field = metricField(counted)
  const moneyLabel = (COUNTED_AS.find(c => c.key === counted) || COUNTED_AS[0]).label

  const { ranked, chasing } = useMemo(
    () => splitStandings(rows, ladder, field), [rows, ladder, field])
  const hood = useMemo(() => neighbourhood(ranked, meId), [ranked, meId])
  const gaps = useMemo(() => standingsGaps(ranked, meId, field, ladder), [ranked, meId, field, ladder])
  const moves = useMemo(() => rankMovement(rows, prevRows, field), [rows, prevRows, field])
  const strip = useMemo(() => recentlyHappened({
    crossings: clubCrossings(snapshots, ladder, field),
    closes: recentCloses(deals, usersById, { from: range.from, to: range.to, limit: 5 }),
  }), [snapshots, ladder, field, deals, usersById, range.from, range.to])

  // "Around me" is only an option when the viewer is actually on the board.
  const canMe = Boolean(hood)
  const showing = canMe && view === 'me' ? 'me' : 'all'

  async function onCopy() {
    // No commission column — the board has none, and a paste that quietly
    // reintroduces pay undoes the point one screen later.
    const cols = ['#', 'Rep', 'Club', 'Set Deals', 'Self-Gen', 'Leads Closed', moneyLabel]
    const body = ranked.filter(r => !r.ghost).map((r, i) =>
      [i + 1, r.name, clubFor(Number(r[field]) || 0, ladder)?.name || '', r.setForOthers, r.selfGen, r.leadCloses, fmt(r[field])])
    if (await copyTable(cols, body, { rightFrom: 3 })) {
      setCopied(true); setTimeout(() => setCopied(false), 1800)
    }
  }

  const Row = ({ r, rank, mine }) => (
    <tr data-rep={r.id} className={mine ? 'font-bold' : ''}
      style={mine ? { background: 'rgba(191,164,108,0.08)' } : undefined}>
      <td className={`${TD} tabular-nums text-bank-fa w-10`}>{rank}</td>
      <td className={`${TD} text-bank-tx`} style={mine ? { color: GOLD } : undefined}>
        {r.name}{mine && <span className="ml-1.5 text-[11px] font-bold" style={{ color: GOLD }}>you</span>}
      </td>
      <td className={TD}><ClubChip club={clubFor(Number(r[field]) || 0, ladder)} /></td>
      <td className={`${TD} w-14`}><Move m={moves.get(r.id)} /></td>
      <td className={`${TD} tabular-nums text-bank-mu text-right`}>{r.setForOthers ?? 0}</td>
      <td className={`${TD} tabular-nums text-bank-mu text-right`}>{r.selfGen ?? 0}</td>
      <td className={`${TD} tabular-nums text-bank-mu text-right`}>{r.leadCloses ?? 0}</td>
      <td className={`${TD} tabular-nums text-bank-tx text-right font-semibold`}>{fmt(r[field])}</td>
    </tr>
  )

  const rankOf = (id) => ranked.findIndex(r => r.id === id) + 1

  return (
    <Card className="space-y-3" data-standings-board>
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h2 className="text-[20px] md:text-[24px] font-bold text-bank-tx flex items-center gap-2">
            <Trophy size={18} style={{ color: GOLD }} /> Standings
          </h2>
          <p className="text-[13px] text-bank-mu mt-0.5">
            Everyone, company-wide{periodLabel ? ` · ${periodLabel}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <RangeButton value={range} onChange={onRangeChange} label="Standings range" />
          <PillGroup>
            {COUNTED_AS.map(c => (
              <Pill key={c.key} active={counted === c.key} onClick={() => onCountedChange?.(c.key)}>
                {c.label}
              </Pill>
            ))}
          </PillGroup>
        </div>
      </div>

      {/* Recently happened */}
      {strip.length > 0 && (
        <div className="flex gap-2 flex-wrap" data-recent>
          {strip.map((e, i) => (
            <span key={i} className="text-[12px] px-2 py-1 rounded-lg text-bank-mu" style={SURFACE.raise}>
              {e.kind === 'club'
                ? <><span className="text-bank-tx font-semibold">{e.who || 'Someone'}</span> joined the <span style={{ color: GOLD }}>{e.what}</span></>
                : <><span className="text-bank-tx font-semibold">{e.who || 'Someone'}</span> closed {e.what}</>}
              <span className="text-bank-fa"> · {agoLabel(e.day, todayISO)}</span>
            </span>
          ))}
        </div>
      )}

      {/* Around me / Everyone */}
      <PillGroup>
        <Pill active={showing === 'me'} disabled={!canMe} onClick={() => setView('me')}>Around me</Pill>
        <Pill active={showing === 'all'} onClick={() => setView('all')}>Everyone</Pill>
      </PillGroup>

      {ranked.length === 0 ? (
        <p className="text-[13px] text-bank-fa py-4">No sales in this range yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                <th className={`${TH} text-left`}>#</th>
                <th className={`${TH} text-left`}>Rep</th>
                <th className={`${TH} text-left`}>Club</th>
                <th className={`${TH} text-left`}>Move</th>
                <th className={`${TH} text-right`}>Set Deals</th>
                <th className={`${TH} text-right`}>Self-Gen</th>
                <th className={`${TH} text-right`}>Leads Closed</th>
                <th className={`${TH} text-right`}>{moneyLabel}</th>
              </tr>
            </thead>
            <tbody>
              {showing === 'all'
                ? ranked.map((r, i) => <Row key={r.id} r={r} rank={i + 1} mine={r.id === meId} />)
                : <>
                    {hood.leaders.map((r, i) => <Row key={r.id} r={r} rank={i + 1} mine={r.id === meId} />)}
                    {hood.skipped > 0 && (
                      <tr><td colSpan={8} className="px-2 py-1.5 text-[12px] text-bank-fa">
                        · {hood.skipped} {hood.skipped === 1 ? 'rep' : 'reps'} between ·
                      </td></tr>
                    )}
                    {hood.rows.map(r => <Row key={r.id} r={r} rank={rankOf(r.id)} mine={r.id === meId} />)}
                  </>}
            </tbody>
          </table>
        </div>
      )}

      {/* The viewer's three gaps. A zero gap is "level with", never "$0.00 behind". */}
      {gaps && showing === 'me' && (
        <div className="flex gap-x-4 gap-y-1 flex-wrap text-[13px]" data-gaps>
          {gaps.above && (
            <span className="text-bank-mu">
              {gaps.level && gaps.toPass === 0
                ? <>Level with <span className="text-bank-tx font-semibold">{gaps.above.name}</span></>
                : <><span className="text-bank-tx font-semibold">{fmt(gaps.toPass)}</span> to pass {gaps.above.name}</>}
            </span>
          )}
          {gaps.below && (
            <span className="text-bank-mu">
              {gaps.behindBy === 0
                ? <><span className="text-bank-tx font-semibold">{gaps.below.name}</span> is level with you</>
                : <><span className="text-bank-tx font-semibold">{fmt(gaps.behindBy)}</span> ahead of {gaps.below.name}</>}
            </span>
          )}
          {gaps.toClub != null && (
            <span className="text-bank-mu">
              <span className="font-semibold" style={{ color: GOLD }}>{fmt(gaps.toClub)}</span>
              {' '}to {nextClub(Number(gaps.me?.[field]) || 0, ladder)?.name}
            </span>
          )}
        </div>
      )}

      {/* Chasing their first club — no order, no ranks, never a bottom-N. */}
      {chasing.length > 0 && (
        <div className="pt-1" data-chasing style={{ borderTop: '1px solid var(--line)' }}>
          <p className="text-[12px] text-bank-fa mb-1.5 mt-2">Chasing their first club · no order</p>
          <div className="flex gap-1.5 flex-wrap">
            {chasing.map(r => (
              <span key={r.id} className={`text-[12px] px-2 py-1 rounded-lg ${r.id === meId ? 'font-bold' : ''}`}
                style={r.id === meId
                  ? { ...SURFACE.raise, color: GOLD }
                  : { ...SURFACE.raise, color: 'var(--mu)' }}>
                {/* The gap shows on YOUR chip only. Printing everyone's lets a
                    reader sort the group by eye, which is the bottom-N again. */}
                {r.name}{r.id === meId && r.toGo != null && <span className="text-bank-fa"> · {fmt(r.toGo)} to go</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 pt-1">
        <SecondaryButton onClick={onCopy} compact>
          {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy table</>}
        </SecondaryButton>
      </div>
    </Card>
  )
}
