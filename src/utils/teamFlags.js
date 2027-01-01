// THE TEAM PAGE'S THREE FLAGS — 😴 gone quiet, 📉 sliding, 🏆 record.
//
// Per Keaton: the icons are BARE on the row and explained only when a rep is
// expanded, in "one line of fact with a number in it", never a paragraph —
// "I dont want the red description." Each line is ONE comparison against data
// the site already holds. There is no rules engine here and no generated
// prose: three comparisons, three sentences, each with a figure you can check.
import { personalBests } from './records.js'
import { countsInTotals } from './commission.js'
import { saleOwnerId } from './team.js'

// A rep is quiet after this many days with no sale. Named rather than inline
// so the one place to argue about it is visible.
export const QUIET_DAYS = 14

// A close rate must have been at least this high before a fall counts as a
// slide. Without a floor, 4% → 1% "halves twice over" and says nothing — the
// flag would describe small-number arithmetic rather than a real change.
export const SLIDE_FLOOR = 10

const money = (n) => '$' + Math.round(n).toLocaleString('en-US')
const pct = (n) => `${Math.round(n)}%`

// Whole days between two plain `date` strings, built with the LOCAL (y, m, d)
// constructor. `new Date('2026-12-01')` parses as UTC midnight and lands on
// the day before west of Greenwich — the recurring bug class in this codebase.
const dayGap = (fromISO, toISO) => {
  const at = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
  return Math.round((at(toISO) - at(fromISO)) / 86400000)
}

export function teamFlags({ repId, deals = [], todayISO, dataStartDate = '', closeRate, prevCloseRate, prevLabel, rosterStatus } = {}) {
  // Nothing is flagged while someone is AWAY — the rule repFlags already
  // follows. They read 0 on every figure because they are out, not failing.
  if (!repId || !todayISO || rosterStatus === 'away') return []

  const out = []

  // 😴 — days since their last sale. A rep who has NEVER sold is not quiet:
  // there is no day to count from, and that is a different conversation.
  let last = null
  for (const d of deals) {
    if (!d.sale_date || !countsInTotals(d) || saleOwnerId(d) !== repId) continue
    if (dataStartDate && d.sale_date < dataStartDate) continue
    if (!last || d.sale_date > last) last = d.sale_date
  }
  if (last) {
    const days = dayGap(last, todayISO)
    if (days >= QUIET_DAYS) out.push({ key: 'quiet', icon: '😴', line: `No sale in ${days} days` })
  }

  // 📉 — the close rate has at least HALVED from a rate that was worth having.
  // Either rate may be null: rateOrNull returns null when a rep closed with no
  // appointment logged, which means "cannot be read as a rate", never zero.
  if (closeRate != null && prevCloseRate != null &&
      prevCloseRate >= SLIDE_FLOOR && closeRate <= prevCloseRate / 2) {
    out.push({
      key: 'sliding', icon: '📉',
      line: `Close rate ${pct(prevCloseRate)} → ${pct(closeRate)}${prevLabel ? ` since ${prevLabel}` : ''}`,
    })
  }

  // 🏆 — their best month ever, measured by personalBests rather than a second
  // definition of "best". `status: 'new'` is a STRICT improvement, so matching
  // a past best is not a record; `best` there is the figure being beaten,
  // since the running month is excluded from that comparison. A rep with no
  // earlier month has nothing to beat.
  const pb = personalBests(deals, repId, { dataStartDate, todayISO })
  const bm = pb?.bestMonth
  if (bm?.status === 'new' && bm.best) {
    out.push({ key: 'record', icon: '🏆', line: `Best month ever — beats ${money(bm.best.value)}, ${bm.best.label}` })
  }

  return out
}
