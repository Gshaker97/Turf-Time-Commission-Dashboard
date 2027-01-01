// THE CROSS-SOURCE RATE RULE — one definition, because it governs numbers on
// the Dashboard, My Card, Advanced stats and the Appointments board.
//
// DEALS come from the site (the ArcSite sync). APPOINTMENTS come from the CRM.
// A rep can close a sale without ever logging an appointment, so a rate over
// 100% measures the gap between two systems, not performance — one row read
// "250% close". It renders BLANK.
//
// NEVER CAP IT AT 100% (per Keaton): blank says "this can't be read as a
// rate"; a cap would state a number that is not true.
//
// A ZERO DENOMINATOR IS ALSO BLANK, not 0%. "0 of 0" is not "closed nothing",
// it is "nothing was held" — a closer whose appointments are all still
// scheduled must not read as closing nothing.
//
// This lived in BOTH perfSummary.js and repActivity.js, the second carrying a
// comment asking the next reader to keep them in step. They agreed; nothing
// made them. test/rate.test.mjs now does, including a guard that fails if a
// third copy appears.
export const rateOrNull = (top, bottom) => {
  if (!bottom) return null
  const pct = (top / bottom) * 100
  return pct > 100 ? null : pct
}
