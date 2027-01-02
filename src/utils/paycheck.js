// What rides on an upcoming pay run — the ONE rule, shared by the Commissions
// page's payday list and My Card's "Next check · estimated".
//
// Both pages answer the same question about the same money, and the
// Commissions page used to answer it with its own inline expression. Two
// copies of "is this deal on the next run" is exactly how one rep's cheque
// comes to read two different figures on two screens, which this codebase has
// already paid for with the close ratio and with "is this standings row mine".
//
// Nothing here touches commission math: the caller passes `amountOf`, so the
// only engine that ever decides what a deal is worth to somebody stays
// `commission.js`.

const ISSUE = 'Sales Issue'

// Every deal this person is paid anything on — any of the five roles, which
// is the population BOTH the Commissions page and My Card's next check work
// from. Shared for the same reason as the rule below: if the two pages
// disagree about which deals are "mine", they disagree about the cheque.
//
// A role with a zero share still counts: a setter whose pool went entirely to
// the closer is still on that deal, and on that run.
export const holdsRole = (deal, userId) =>
  [deal?.setter_id, deal?.closer_id, deal?.manager_id, deal?.director_id, deal?.vp_id].includes(userId)

// A deal is on an upcoming run when it has a pay date that has not passed and
// it is not in dispute.
//
// TODAY COUNTS. A run dated today is the next check, not a past one — the rep
// is being paid from it this morning.
//
// A deal already marked `Paid` ahead of its run is still ON that run, which is
// why the status test names only Sales Issue: a job in dispute is flagged, not
// payable, and promising a rep money the run will not pay is worse than
// showing them nothing.
export function payableAhead(deal, todayISO) {
  if (!deal?.pay_date) return false
  if (deal.pay_date < todayISO) return false
  return deal.status !== ISSUE
}

// The soonest run this person has anything on, and what the deals on it come
// to for them.
//
// DEALS ONLY — no `payroll_adjustments`, so no deduction and no spiff. Per
// Keaton, the card carries no deduction; the deduction ledger has its own two
// surfaces on the Commissions page, where the dates and the amounts still
// owed are printed. The Commissions page's own payday list DOES fold
// adjustments in, which is correct there: that page is the full accounting.
//
// A null date rather than a $0 check when there is nothing ahead — "$0.00 on
// —" reads as a broken figure, and the caller renders nothing instead.
export function nextPaycheck(deals, todayISO, amountOf) {
  const ahead = (deals || []).filter(d => payableAhead(d, todayISO))
  if (!ahead.length) return { date: null, total: 0, count: 0 }
  const date = ahead.reduce((min, d) => (min && min <= d.pay_date ? min : d.pay_date), null)
  const on = ahead.filter(d => d.pay_date === date)
  // Every deal on the run is counted, including a share that comes to nothing
  // (a setter whose pool went to the closer) — the count is "deals on this
  // run", so dropping one makes the figure impossible to check against the
  // run itself. A NEGATIVE share is kept for the same reason: a job sold below
  // baseline really does take money off the cheque.
  return { date, count: on.length, total: on.reduce((s, d) => s + (Number(amountOf(d)) || 0), 0) }
}
