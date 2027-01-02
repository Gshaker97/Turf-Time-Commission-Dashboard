// Demo data — mirrors the Turf Time roster in supabase/migrations/003_seed.sql.
// Used only when no Supabase env vars are set (local/offline preview).
import { startOfWeek, subWeeks, format, startOfMonth, endOfMonth, subMonths, addDays } from 'date-fns'

const CO = 'Turf Time'

export const DEMO_USERS = [
  // Leadership
  { id: 'u-keaton',   name: 'Keaton Shaker',   email: 'keaton@turftime.com',   role: 'vp',       company_name: CO, manager_id: null,        director_id: null,         vp_id: null,       active: true, is_admin: true },
  { id: 'u-garrison', name: 'Garrison Shaker', email: 'garrison@turftime.com', role: 'director', company_name: CO, manager_id: null,        director_id: null,         vp_id: 'u-keaton', active: true },

  // Managers
  { id: 'u-jared',  name: 'Jared Aguilar', email: 'jared@turftime.com',  role: 'manager', company_name: CO, manager_id: null, director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-danny',  name: 'Danny Jones',   email: 'danny@turftime.com',  role: 'manager', company_name: CO, manager_id: null, director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-colt',   name: 'Colt Niznik',   email: 'colt@turftime.com',   role: 'manager', company_name: CO, manager_id: null, director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-jordan', name: 'Jordan Bagwell',email: 'jordan@turftime.com', role: 'manager', company_name: CO, manager_id: null, director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-conner', name: 'Conner Ipsen',  email: 'conner@turftime.com', role: 'manager', company_name: CO, manager_id: null, director_id: 'u-garrison', vp_id: 'u-keaton', active: true },

  // Jared's team
  { id: 'u-stephen',  name: 'Stephen Long',    email: 'stephen@turftime.com',  role: 'rep', company_name: CO, manager_id: 'u-jared',  director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-charlieh', name: 'Charlie Higgins', email: 'charlieh@turftime.com', role: 'rep', company_name: CO, manager_id: 'u-jared',  director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  // Danny's team
  { id: 'u-marc',     name: 'Marc Dunham',     email: 'marc@turftime.com',     role: 'rep', company_name: CO, manager_id: 'u-danny',  director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  // Colt's team
  { id: 'u-tylerm',   name: 'Tyler Maynard',   email: 'tylerm@turftime.com',   role: 'rep', company_name: CO, manager_id: 'u-colt',   director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  // Jordan's team
  { id: 'u-jeremy',   name: 'Jeremy Gillon',   email: 'jeremy@turftime.com',   role: 'rep', company_name: CO, manager_id: 'u-jordan', director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-mattj',    name: 'Matt Jameson',    email: 'mattj@turftime.com',    role: 'rep', company_name: CO, manager_id: 'u-jordan', director_id: 'u-garrison', vp_id: 'u-keaton', active: true, roster_status: 'flex' , recruited_by: 'u-jeremy' },
  { id: 'u-codym',    name: 'Cody Mack',       email: 'codym@turftime.com',    role: 'rep', company_name: CO, manager_id: 'u-jordan', director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-johnk',    name: 'John Kosta',      email: 'johnk@turftime.com',    role: 'rep', company_name: CO, manager_id: 'u-jordan', director_id: 'u-garrison', vp_id: 'u-keaton', active: true , recruited_by: 'u-codym' },
  { id: 'u-dayton',   name: 'Dayton Jones',    email: 'dayton@turftime.com',   role: 'rep', company_name: CO, manager_id: 'u-jordan', director_id: 'u-garrison', vp_id: 'u-keaton', active: true, roster_status: 'away', away_until: '2026-12-15' , recruited_by: 'u-mattj' },
  // Conner's team
  { id: 'u-caleb',    name: 'Caleb Sartin',    email: 'caleb@turftime.com',    role: 'rep', company_name: CO, manager_id: 'u-conner', director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-jc',       name: 'JC Correa',       email: 'jc@turftime.com',       role: 'rep', company_name: CO, manager_id: 'u-conner', director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-ricky',    name: 'Ricky Marrugo',   email: 'ricky@turftime.com',    role: 'rep', company_name: CO, manager_id: 'u-conner', director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-bryan',    name: 'Bryan Burgos',    email: 'bryan@turftime.com',    role: 'rep', company_name: CO, manager_id: 'u-conner', director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  // Unmanaged reps
  { id: 'u-casey',    name: 'Casey Lederman',  email: 'casey@turftime.com',    role: 'rep', company_name: CO, manager_id: null, director_id: 'u-garrison', vp_id: 'u-keaton', active: true },
  { id: 'u-seth',     name: 'Seth Doser',      email: 'seth@turftime.com',     role: 'rep', company_name: CO, manager_id: null, director_id: 'u-garrison', vp_id: 'u-keaton', active: true },

  // Admin
  { id: 'u-admin',    name: 'Turf Time Admin', email: 'admin@turftime.com',    role: 'admin', company_name: CO, manager_id: null, director_id: null, vp_id: null, active: true },
].map(u => ({ is_admin: false, ghost: false, ...u }))   // columns from migrations 013/016

// Demo passwords (offline preview only — live mode uses Supabase Auth)
const PW = 'TurfTime2026!'
export const DEMO_CREDENTIALS = DEMO_USERS.reduce((acc, u) => {
  acc[u.email.toLowerCase()] = { password: PW, userId: u.id }
  return acc
}, {})

// ── Helpers ───────────────────────────────────────────────────
const byId = Object.fromEntries(DEMO_USERS.map(u => [u.id, u]))
const slim = (id) => (id && byId[id] ? { id, name: byId[id].name } : null)
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10) }
// Redesign step 4 (dates-only exception, see CLAUDE.md "Redesign rules"): a few
// deals carry FUTURE install/pay dates so demo mode always has upcoming paydays.
const daysFrom = (n) => daysAgo(-n)

// Raw deal → joined deal (embeds {id,name} objects like the live DEAL_SELECT)
function makeDeal(o) {
  const managerId = o.manager_id ?? (byId[o.setter_id]?.manager_id ?? null)
  const d = {
    id: 'deal-' + Math.random().toString(36).slice(2, 9),
    office: o.office ?? 'Phoenix',
    project_id: o.project_id ?? null,
    install_date: o.install_date ?? null,
    pay_date: o.pay_date ?? null,
    status: o.status ?? 'Deal Review',
    setter_split_pct: o.setter_id === o.closer_id ? 1 : (o.setter_split_pct ?? 0.5),
    manager_id: managerId,
    director_id: 'u-garrison',
    vp_id: 'u-keaton',
    manager_override_pct: 0.03,
    director_override_pct: 0.05,
    vp_override_pct: 0.05,
    manager_to_rep_pct: 0, director_to_rep_pct: 0, vp_to_rep_pct: 0,
    setter_amount: null, closer_amount: null,
    manager_amount: null, director_amount: null, vp_amount: null,
    deduction_amount: null, deduction_note: null,
    deduction_paid_by: 'closer', deduction_split_pct: null,   // 011/012
    financed_amount: null, dealer_fee_pct: null,              // 010
    checklist: [], commission_verified: false, notes: null,   // 008/017/014
    payment_method: o.payment_method ?? null,
    created_by: 'u-admin',
    created_at: new Date().toISOString(),
    ...o,
  }
  d.manager_id = managerId
  return {
    ...d,
    setter:   slim(d.setter_id),
    closer:   slim(d.closer_id),
    manager:  slim(d.manager_id),
    director: slim(d.director_id),
    vp:       slim(d.vp_id),
  }
}

// A spread of deals across recent months so every page has something to show.
export const DEMO_DEALS_JOINED = [
  // Current-week deals so MTD / This Week landing views aren't empty.
  makeDeal({ deal_name: 'Whitaker — 9 Birchwood Ct',  project_id: 'TT-1023', sale_date: daysAgo(0),   setter_id: 'u-stephen',  closer_id: 'u-stephen',  baseline_revenue: 5400, job_price: 10200, status: 'Deal Review',     payment_method: 'Goodleap' }),
  makeDeal({ deal_name: 'Yamamoto — 71 Clover Way',   project_id: 'TT-1024', sale_date: daysAgo(1),   setter_id: 'u-charlieh', closer_id: 'u-stephen',  baseline_revenue: 5000, job_price: 9400,  status: 'Deal Review',     install_date: daysFrom(5), pay_date: daysFrom(10), payment_method: 'Self-Pay + Sunlight', deduction_amount: 250, deduction_note: 'Materials reorder — wrong turf color on first drop.' }),
  makeDeal({ deal_name: 'Anderson — 142 Oak St',     project_id: 'TT-1001', sale_date: daysAgo(2),   setter_id: 'u-stephen',  closer_id: 'u-stephen',  baseline_revenue: 5200, job_price: 9800,  status: 'Deal Review',     install_date: daysFrom(2), pay_date: daysFrom(3), payment_method: 'Sunlight' }),
  makeDeal({ deal_name: 'Bradley — 88 Pine Ave',     project_id: 'TT-1002', sale_date: daysAgo(4),   setter_id: 'u-charlieh', closer_id: 'u-stephen',  baseline_revenue: 4800, job_price: 8500,  status: 'Deal Review',     install_date: daysFrom(6), pay_date: daysFrom(10) }),
  makeDeal({ deal_name: 'Carter — 210 Elm Dr',       project_id: 'TT-1003', sale_date: daysAgo(6),   setter_id: 'u-marc',     closer_id: 'u-marc',     baseline_revenue: 6100, job_price: 11200, status: 'Pending Install', install_date: daysAgo(1),
             change_alert: { prev_baseline: 6100, prev_job_price: 11200, baseline: 6800, job_price: 12500, at: new Date().toISOString() } }),
  makeDeal({ deal_name: 'Davis — 55 Cedar Ln',       project_id: 'TT-1004', sale_date: daysAgo(8),   setter_id: 'u-tylerm',   closer_id: 'u-tylerm',   baseline_revenue: 3800, job_price: 7400,  status: 'Pending Install' }),
  makeDeal({ deal_name: 'Evans — 790 Maple Rd',      project_id: 'TT-1005', sale_date: daysAgo(10),  setter_id: 'u-jeremy',   closer_id: 'u-mattj',    baseline_revenue: 5500, job_price: 10100, status: 'Deal Review' }),
  makeDeal({ deal_name: 'Foster — 33 Birch Ct',      project_id: 'TT-1006', sale_date: daysAgo(13),  setter_id: 'u-codym',    closer_id: 'u-codym',    baseline_revenue: 4200, job_price: 8100,  status: 'Pending Install', install_date: daysAgo(3) }),
  makeDeal({ deal_name: 'Garcia — 415 Spruce Way',   project_id: 'TT-1007', sale_date: daysAgo(15),  setter_id: 'u-johnk',    closer_id: 'u-dayton',   baseline_revenue: 5800, job_price: 12000, status: 'Pay Finalized', install_date: daysAgo(6), pay_date: daysFrom(3) }),
  makeDeal({ deal_name: 'Hernandez — 22 Walnut Blvd',project_id: 'TT-1008', sale_date: daysAgo(18),  setter_id: 'u-caleb',    closer_id: 'u-caleb',    baseline_revenue: 6800, job_price: 14500, status: 'Pay Finalized', install_date: daysAgo(8), pay_date: daysFrom(3) }),
  makeDeal({ deal_name: 'Ingram — 701 Aspen St',     project_id: 'TT-1009', sale_date: daysAgo(22),  setter_id: 'u-jc',       closer_id: 'u-ricky',    baseline_revenue: 4600, job_price: 9200,  status: 'Pending Install' }),
  makeDeal({ deal_name: 'Jensen — 58 Poplar Ave',    project_id: 'TT-1010', sale_date: daysAgo(25),  setter_id: 'u-bryan',    closer_id: 'u-bryan',    baseline_revenue: 3500, job_price: 6800,  status: 'Paid', install_date: daysAgo(15), pay_date: daysAgo(8) }),
  makeDeal({ deal_name: 'Kim — 320 Willow Dr',       project_id: 'TT-1011', sale_date: daysAgo(28),  setter_id: 'u-casey',    closer_id: 'u-seth',     baseline_revenue: 5100, job_price: 9600,  status: 'Paid', install_date: daysAgo(18), pay_date: daysAgo(10), manager_id: null }),
  makeDeal({ deal_name: 'Lopez — 14 Magnolia Ln',    project_id: 'TT-1012', sale_date: daysAgo(33),  setter_id: 'u-stephen',  closer_id: 'u-charlieh', baseline_revenue: 7200, job_price: 13800, status: 'Paid', install_date: daysAgo(22), pay_date: daysAgo(12) }),
  makeDeal({ deal_name: 'Morris — 89 Cypress Ct',    project_id: 'TT-1013', sale_date: daysAgo(38),  setter_id: 'u-marc',     closer_id: 'u-marc',     baseline_revenue: 4000, job_price: 7600,  status: 'Sales Issue' }),
  makeDeal({ deal_name: 'Nelson — 256 Redwood Rd',   project_id: 'TT-1014', sale_date: daysAgo(42),  setter_id: 'u-tylerm',   closer_id: 'u-tylerm',   baseline_revenue: 5600, job_price: 10400, status: 'Paid', install_date: daysAgo(30), pay_date: daysAgo(20) }),
  makeDeal({ deal_name: 'Ortega — 103 Sycamore Way', project_id: 'TT-1015', sale_date: daysAgo(46),  setter_id: 'u-jeremy',   closer_id: 'u-johnk',    baseline_revenue: 6400, job_price: 12800, status: 'Paid', install_date: daysAgo(33), pay_date: daysAgo(22) }),
  makeDeal({ deal_name: 'Park — 77 Juniper St',      project_id: 'TT-1016', sale_date: daysAgo(52),  setter_id: 'u-codym',    closer_id: 'u-codym',    baseline_revenue: 4900, job_price: 9100,  status: 'Paid', install_date: daysAgo(40), pay_date: daysAgo(28) }),
  makeDeal({ deal_name: 'Quinn — 445 Rosewood Ave',  project_id: 'TT-1017', sale_date: daysAgo(58),  setter_id: 'u-caleb',    closer_id: 'u-jc',       baseline_revenue: 5300, job_price: 10200, status: 'Paid', install_date: daysAgo(45), pay_date: daysAgo(33) }),
  makeDeal({ deal_name: 'Ramirez — 19 Ironwood Dr',  project_id: 'TT-1018', sale_date: daysAgo(64),  setter_id: 'u-ricky',    closer_id: 'u-bryan',    baseline_revenue: 6700, job_price: 13500, status: 'Paid', install_date: daysAgo(50), pay_date: daysAgo(38) }),
  makeDeal({ deal_name: 'Sanders — 612 Palm Ct',     project_id: 'TT-1019', sale_date: daysAgo(70),  setter_id: 'u-dayton',   closer_id: 'u-dayton',   baseline_revenue: 4400, job_price: 8300,  status: 'Paid', install_date: daysAgo(58), pay_date: daysAgo(45) }),
  makeDeal({ deal_name: 'Torres — 5 Acacia Ln',      project_id: 'TT-1020', sale_date: daysAgo(78),  setter_id: 'u-mattj',    closer_id: 'u-jeremy',   baseline_revenue: 5900, job_price: 11400, status: 'Paid', install_date: daysAgo(64), pay_date: daysAgo(52) }),
  makeDeal({ deal_name: 'Underwood — 88 Sage Dr',    project_id: 'TT-1021', sale_date: daysAgo(86),  setter_id: 'u-stephen',  closer_id: 'u-stephen',  baseline_revenue: 5000, job_price: 9400,  status: 'Paid', install_date: daysAgo(72), pay_date: daysAgo(60) }),
  makeDeal({ deal_name: 'Vance — 240 Olive St',      project_id: 'TT-1022', sale_date: daysAgo(95),  setter_id: 'u-marc',     closer_id: 'u-marc',     baseline_revenue: 6200, job_price: 11900, status: 'Paid', install_date: daysAgo(80), pay_date: daysAgo(68) }),

  // ── Requires-Audit demo cases — stored sheet amounts that disagree with the
  //    rules engine, so Keaton/admin see a populated audit panel offline. ──
  // (A) Stored amounts off vs computed: solo setter pool = 11000-6000 = 5000 (so
  //     setter_amount 4600 is $400 light) and director @5% = 300 (stored 520).
  makeDeal({ id: 'deal-aud-a', deal_name: 'Whitfield — 12 Mesa Verde',  project_id: 'TT-1090', sale_date: daysAgo(3),  setter_id: 'u-marc', closer_id: 'u-marc', baseline_revenue: 6000, job_price: 11000, status: 'Pay Finalized', install_date: daysAgo(1), pay_date: daysFrom(3), office: 'Phoenix', setter_amount: 4600, director_amount: 520 }),
  // (B) Tucson deal billed at the 5% rate instead of 3.75%: dir/VP @3.75% of
  //     8000 = 300, but both stored at 400 (=5%). Flagged by the Tucson check.
  makeDeal({ id: 'deal-aud-b', deal_name: 'Ochoa — 455 Saguaro (Tucson)', project_id: 'TT-1091', sale_date: daysAgo(5), setter_id: 'u-caleb', closer_id: 'u-jc', baseline_revenue: 8000, job_price: 15000, status: 'Pending Install', office: 'Tucson', director_override_pct: 0.05, vp_override_pct: 0.05, director_amount: 400, vp_amount: 400 }),
  // (C) Already-clean deal that carries a PAST correction in the history log.
  makeDeal({ id: 'deal-aud-c', deal_name: 'Pruitt — 7 Sandstone Loop', project_id: 'TT-1092', sale_date: daysAgo(40), setter_id: 'u-stephen', closer_id: 'u-stephen', baseline_revenue: 5000, job_price: 9000, status: 'Paid', install_date: daysAgo(28), pay_date: daysAgo(16), office: 'Phoenix', setter_amount: 4000, director_amount: 250 }),
]

// Who sets and who closes (Garrison, Nov 14 2026). Display/filter only.
// Two values since 066 — a closer is understood to set as well.
const DEMO_SALES_ROLE = {
  'u-garrison': 'closer', 'u-jared': 'closer', 'u-jordan': 'closer', 'u-conner': 'closer', 'u-ricky': 'closer',
  'u-danny': 'closer', 'u-colt': 'closer', 'u-jeremy': 'closer', 'u-jc': 'closer', 'u-casey': 'closer',
  'u-stephen': 'setter', 'u-charlieh': 'setter', 'u-tylerm': 'setter', 'u-johnk': 'setter', 'u-bryan': 'setter',
}
for (const u of DEMO_USERS) u.sales_role = DEMO_SALES_ROLE[u.id] ?? null

// Seed one historical correction (against the clean deal-aud-c) so the audit
// panel's bottom "history" section isn't empty in demo mode.
export const DEMO_AUDIT_OVERRIDES = [
  {
    id: 'ao-demo-1',
    deal_id: 'deal-aud-c',
    field_name: 'director_amount',
    original_value: 999,
    corrected_value: 250,
    correction_note: 'Sheet had a stray override figure; reset to 5% of baseline ($250).',
    corrected_by: 'u-keaton',
    corrected_at: daysAgo(14) + 'T17:20:00.000Z',
  },
]

// A few payment records (against Paid deals) so the Commissions/Admin pages have data.
const paidDeals = DEMO_DEALS_JOINED.filter(d => d.status === 'Paid')
export const DEMO_PAYMENTS = paidDeals.slice(0, 8).map((d, i) => ({
  id: 'pay-' + Math.random().toString(36).slice(2, 9),
  deal_id: d.id,
  user_id: d.setter_id,
  amount: Math.round(((d.job_price - d.baseline_revenue) * (d.closer_id === d.setter_id ? 1 : 0.5)) * 100) / 100,
  pay_date: d.pay_date,
  notes: i % 3 === 0 ? 'Direct deposit' : null,
  created_by: 'u-admin',
  deal: { deal_name: d.deal_name },
  user: { name: byId[d.setter_id]?.name ?? '—' },
}))

// Monthly goals keyed "YYYY|M|office" (baseline target). Mirrors 003_seed.sql.
// An empty office segment is the COMPANY goal; the two offices carry their own
// (migration 053), which is what the Dashboard's Offices grouping reads.
// RELATIVE TO TODAY, not pinned to a year. It was hard-coded to 2026, so on
// 1 January the demo had no company goal at all — which silently took the
// whole goal feature (and, since Decision 5, every team's SHARE of it) out of
// reach of a browser pass on the one dataset that is supposed to exercise it.
// Same trap as the club thresholds that were seeded at the real Turf Time
// numbers and so could never be met by the demo deal set.
export const DEMO_GOALS = (() => {
  const g = {}
  const thisYear = new Date().getFullYear()
  for (const y of [thisYear - 1, thisYear]) {
    for (let m = 1; m <= 12; m++) {
      g[`${y}|${m}|`] = 600000
      g[`${y}|${m}|Phoenix`] = 400000
      g[`${y}|${m}|Tucson`] = 200000
    }
  }
  return g
})()

// Admin-editable site settings (mirrors app_settings seed in 006_settings.sql).
export const DEMO_SETTINGS = {
  deal_statuses: [
    { label: 'Deal Review',     color: '#94a3b8' },
    { label: 'Pending Install', color: '#2dd4bf' },
    { label: 'Change Order',    color: '#f59e0b' },
    { label: 'Pay Finalized',   color: '#22d3ee' },
    { label: 'Paid',            color: '#4ade80' },
    { label: 'Sales Issue',     color: '#f87171' },
    { label: 'Canceled',        color: '#6b7280' },
  ],
  payment_methods: ['Self-Pay', 'Goodleap', 'Sunlight', 'Self-Pay + Sunlight', 'Self-Pay + Goodleap'],
  offices: ['Phoenix', 'Tucson'],
  // Club ladders for the running standings board, so the feature is
  // exercisable without a database — the same reason demo carries
  // DEMO_LEADS and DEMO_FIELD_ACTIVITY. Thresholds only; no money moves.
  // SCALED TO THE DEMO DEAL SET, not to real Turf Time numbers. The first
  // version used the real thresholds ($100k+ a year), and demo's whole roster
  // tops out around $10k — so NOBODY was ever in a club, in any period, and
  // the club chips, the gap line and the milestone strip were all
  // unexercisable without a database. That is the opposite of what demo data
  // is for. The live ladders come from `app_settings` and are untouched.
  standings_clubs: {
    month:   [{ at: 4000, name: '$4k Club' }, { at: 8000, name: '$8k Club' }, { at: 15000, name: '$15k Club' }],
    quarter: [{ at: 10000, name: '$10k Club' }, { at: 20000, name: '$20k Club' }, { at: 35000, name: '$35k Club' }],
    // ONLY THE HIGHER RUNGS CARRY A PRIZE (7j, per Keaton) — the shape the
    // feature exists for, and without a prize seeded here every assertion
    // about the clubs tile would pass while proving nothing.
    year:    [{ at: 10000, name: '$10k Club' },
              { at: 25000, name: '$25k Club', prize: 'Steak dinner for two' },
              { at: 50000, name: '$50k Club', prize: 'Scottsdale golf weekend' }],
  },
}

// Weekly estimate counts per rep, for the Weekly Stats tracker. Closed deals
// are derived from DEMO_DEALS_JOINED, so we only seed the manually-entered
// estimate counts here, for the current week + the last few weeks.
export const DEMO_WEEKLY_STATS = (() => {
  // Same week-start logic as the Weekly Stats component (Monday, local time)
  // so seeded estimates line up with the derived weekly buckets.
  const monday = (weeksAgo) =>
    format(startOfWeek(subWeeks(new Date(), weeksAgo), { weekStartsOn: 0 }), 'yyyy-MM-dd')
  const repIds = DEMO_USERS.filter(u => u.role === 'rep').map(u => u.id)
  // Kept small so close rates (closed ÷ estimates) read realistically against
  // the sparse demo deal set.
  const baseByRep = [4, 4, 5, 3, 5, 4, 4, 3, 4, 3, 3, 4, 3, 3, 3]
  const rows = []
  repIds.forEach((id, idx) => {
    const base = baseByRep[idx % baseByRep.length]
    for (let w = 0; w <= 3; w++) {
      const sg = Math.max(1, Math.ceil((base - w) * 0.6))
      const ld = Math.max(1, (base - w) - sg)
      rows.push({ rep_id: id, week_start: monday(w), estimates: sg + ld, self_gen_estimates: sg, lead_estimates: ld })
    }
  })
  return rows
})()

// Demo competitions — exercise each type. Standings are derived from the demo
// deals; the company one auto-includes all sellers.
export const DEMO_COMPETITIONS = (() => {
  const now = new Date()
  const start = format(startOfMonth(now), 'yyyy-MM-dd')
  const end   = format(endOfMonth(now),   'yyyy-MM-dd')
  // Two FINISHED contests, so the winning moment (7h) is exercisable without a
  // database: one that ended in the last week (the announcement at the top of
  // the page) and one older call-out (Hall of Fame only — which is also what
  // proves the 7-day window actually narrows). Dated relative to today like
  // every other demo date, so they never go stale.
  const lastMonthEnd   = format(endOfMonth(subMonths(now, 1)), 'yyyy-MM-dd')
  const lastMonthStart = format(startOfMonth(subMonths(now, 1)), 'yyyy-MM-dd')
  const calloutEnd     = format(addDays(startOfMonth(subMonths(now, 1)), 17), 'yyyy-MM-dd')
  return [
    {
      id: 'comp-last-month',
      name: 'December Sprint',
      description: 'Most baseline revenue last month.',
      rules: 'Counts deals you set or closed. Highest revenue took the prize.',
      type: 'individual', metric: 'revenue', prize: 'Golf weekend',
      start_date: lastMonthStart, end_date: lastMonthEnd,
      participant_ids: ['u-mattj', 'u-johnk', 'u-bryan', 'u-jeremy', 'u-charlieh',
                        'u-stephen', 'u-caleb', 'u-marc', 'u-codym', 'u-tylerm'],
      manual_scores: {}, active: true, created_by: 'u-keaton',
    },
    // A LIVE BRACKET (7b) — a knockout needs a round per stage, so this is
    // three weeks with the first already run. Without it every assertion about
    // the board (pairings, the path, the Out list) would pass while proving
    // nothing: no other demo contest has `bracket.on`.
    {
      id: 'comp-bracket',
      name: 'January Knockout',
      description: 'Eight reps, one loss and you are out.',
      rules: null, prize: 'Champion takes a day off',
      type: 'individual', metric: 'revenue', goal_mode: 'race',
      credit_mode: 'both', credit_split_pct: 0.5,
      start_date: daysAgo(10), end_date: daysFrom(11),
      participant_ids: ['u-stephen', 'u-caleb', 'u-marc', 'u-jc',
                        'u-ricky', 'u-bryan', 'u-jeremy', 'u-codym'],
      manual_scores: {}, sides: [], excluded_ids: [], exclusions: {}, prizes: [],
      rounds: [
        { id: 'bk1', name: 'Quarters', start: daysAgo(10), end: daysAgo(4), prize: null, winner_id: null },
        { id: 'bk2', name: 'Semis', start: daysAgo(3), end: daysFrom(3), prize: null, winner_id: null },
        { id: 'bk3', name: 'Final', start: daysFrom(4), end: daysFrom(11), prize: null, winner_id: null },
      ],
      bracket: { on: true },
      kind: 'admin', callout_state: 'active',
      callout_invites: [], callout_accepts: {}, callout_rule: null,
      created_by: 'u-keaton',
    },
    // TWO CALL-OUTS MID-FLOW (7a), so both new panels are exercisable without a
    // database: one waiting on Stephen's answer, one already accepted and
    // sitting in front of an admin. Without these every assertion about the
    // inbox and the approval queue would pass while proving nothing.
    {
      id: 'comp-callout-waiting',
      name: 'Caleb Sartin v Stephen Long',
      description: null, rules: null, prize: 'Loser buys lunch',
      type: 'matchup', metric: 'revenue', goal_mode: 'race',
      credit_mode: 'both', credit_split_pct: 0.5,
      start_date: format(addDays(now, 1), 'yyyy-MM-dd'),
      end_date: format(addDays(now, 8), 'yyyy-MM-dd'),
      participant_ids: ['u-caleb', 'u-stephen'],
      manual_scores: {}, sides: [], rounds: [], excluded_ids: [], exclusions: {}, prizes: [],
      kind: 'callout', callout_state: 'pending_accept',
      callout_invites: ['u-stephen'], callout_accepts: {}, callout_rule: 'all',
      created_by: 'u-caleb',
    },
    {
      id: 'comp-callout-approval',
      name: 'Ricky Marrugo v 2 others',
      description: null, rules: null, prize: 'Bragging rights',
      type: 'individual', metric: 'deals', goal_mode: 'race',
      credit_mode: 'both', credit_split_pct: 0.5,
      start_date: format(addDays(now, 2), 'yyyy-MM-dd'),
      end_date: format(addDays(now, 16), 'yyyy-MM-dd'),
      participant_ids: ['u-ricky', 'u-bryan', 'u-jc'],
      manual_scores: {}, sides: [], rounds: [], excluded_ids: [], exclusions: {}, prizes: [],
      kind: 'callout', callout_state: 'pending_approval',
      callout_invites: ['u-bryan', 'u-jc'],
      callout_accepts: { 'u-bryan': 'accepted', 'u-jc': 'accepted' },
      callout_rule: 'any2',
      created_by: 'u-ricky',
    },
    {
      id: 'comp-callout',
      name: 'Caleb v Marc',
      description: "Caleb called Marc out over the first half of the month.",
      rules: 'Head to head on revenue. Loser buys lunch.',
      type: 'squads', metric: 'revenue', prize: 'Loser buys lunch',
      kind: 'callout', callout_state: 'active', created_by: 'u-caleb',
      sides: [{ id: 'side-caleb', name: 'Caleb', rep_ids: ['u-caleb'], team_ids: [] },
              { id: 'side-marc',  name: 'Marc',  rep_ids: ['u-marc'],  team_ids: [] }],
      start_date: lastMonthStart, end_date: calloutEnd,
      participant_ids: [], manual_scores: {}, active: true,
    },
    {
      id: 'comp-rep-revenue',
      name: 'Top Closer — Revenue',
      description: 'Most baseline revenue this month.',
      rules: 'Counts deals you set or closed during the month. Highest revenue wins a steak dinner.',
      type: 'individual', metric: 'revenue', prize: 'Steak dinner',
      // Prizes by place (7f) — both ends, including the line Keaton already
      // runs. Without a demo contest that has them, every browser assertion
      // about the prize table would pass while proving nothing.
      prizes: [
        { place: 1, prize: 'Steak dinner' },
        { place: 2, prize: 'Half-day Friday' },
        { place: 3, prize: 'Car wash' },
        { place: 'last', prize: 'Buys lunch' },
      ],
      start_date: start, end_date: end,
      participant_ids: ['u-mattj', 'u-johnk', 'u-bryan', 'u-jeremy', 'u-charlieh', 'u-stephen'],
      manual_scores: {}, active: true, created_by: 'u-keaton',
    },
    {
      id: 'comp-team-deals',
      name: 'Team Deal Race',
      description: 'Which team closes the most deals this month.',
      rules: 'Every deal a team member sets or closes counts. Winning team gets a half-day Friday.',
      type: 'team', metric: 'deals', prize: 'Half-day Friday',
      start_date: start, end_date: end,
      participant_ids: ['u-jared', 'u-jordan', 'u-conner', 'u-colt', 'u-danny'],
      manual_scores: {}, active: true, created_by: 'u-keaton',
    },
    // A PRIZE LOCKER (063) so demo mode can actually show the ladder, the
    // pips and the per-rung progress. Nothing else in demo exercised it.
    {
      id: 'comp-locker',
      name: 'Quarter Prize Locker',
      description: 'Every prize you reach is yours to keep.',
      rules: 'Self-gens and set leads count in full; closing someone else’s lead counts half on top.',
      type: 'individual', metric: 'revenue', prize: 'Scottsdale golf weekend',
      goal_mode: 'locker', credit_mode: 'lead_bonus', credit_split_pct: 0.5,
      // A METRIC PER PRIZE (067) — two of these are won on deal COUNT, the
      // rest on revenue, so demo exercises a genuinely mixed ladder. Smallest
      // first: that is the stored order, and the rep's view reverses it.
      tiers: [
        { id: 'tl1', at: 25000,  metric: 'revenue', prize: 'Turf Time hoodie' },
        { id: 'tl2', at: 2,      metric: 'deals',   prize: 'Yeti cooler' },
        { id: 'tl3', at: 80000,  metric: 'revenue', prize: 'AirPods Pro' },
        { id: 'tl4', at: 115000, metric: 'revenue', prize: 'Traeger grill' },
        { id: 'tl5', at: 5,      metric: 'deals',   prize: '$500 cash' },
        { id: 'tl6', at: 200000, metric: 'revenue', prize: 'Two Suns tickets' },
        { id: 'tl7', at: 250000, metric: 'revenue', prize: 'Apple Watch' },
        { id: 'tl8', at: 310000, metric: 'revenue', prize: 'Scottsdale golf weekend' },
      ],
      // Starts six weeks back so the board has a LAST WEEK to compare
      // against — the movement arrows and the pace line are both suppressed
      // inside the first seven days of a window, by design.
      start_date: format(subWeeks(now, 6), 'yyyy-MM-dd'), end_date: end,
      participant_ids: ['u-mattj', 'u-johnk', 'u-bryan', 'u-jeremy', 'u-charlieh', 'u-stephen', 'u-jc', 'u-ricky'],
      manual_scores: {}, active: true, created_by: 'u-keaton',
    },
    {
      id: 'comp-company',
      name: 'Company Leaderboard',
      description: 'Everyone, ranked by revenue this month.',
      rules: 'Company-wide standings — automatically includes all reps and managers.',
      type: 'company', metric: 'revenue', prize: 'Bragging rights',
      start_date: start, end_date: end,
      participant_ids: [], manual_scores: {}, active: true, created_by: 'u-keaton',
    },
    // Goal/credit params from migration 015 — same defaults the DB seeds.
  ].map(c => ({ goal_mode: 'race', goal_target: null, credit_mode: 'both', credit_split_pct: 0.5, ...c }))
})()

// ── Demo appointments (RepCard feed shape) ────────────────────
// Enough calendar to exercise the Dashboard's Set / Close ratio columns:
// setters whose sets a closer sat, closers with assigned appointments, a
// "both" who sets and sits their own, plus a no-show and one still to come.
const atHour = (daysBack, hour) => { const d = new Date(); d.setDate(d.getDate() - daysBack); d.setHours(hour, 0, 0, 0); return d.toISOString() }
const who = (id) => { const u = DEMO_USERS.find(x => x.id === id); return u ? { id: u.id, name: u.name } : null }
const lead = (n, daysBack, hour, setter, closer, status, customer, address) => ({
  id: `lead-demo-${n}`, source: 'repcard', external_id: `demo-${n}`, customer_name: customer, address,
  appointment_at: atHour(daysBack, hour), set_at: atHour(daysBack + 2, 9), status, disposition: null,
  setter_id: setter, closer_id: closer, setter_name: who(setter)?.name ?? null, closer_name: who(closer)?.name ?? null,
  setter: who(setter), closer: who(closer), office: 'Tucson', notes: null, deal_id: null, pinned: false, ignored: false,
})
export const DEMO_LEADS = [
  lead(1,  1, 10, 'u-stephen',  'u-conner', 'sold',      'Whitaker',  '9 Birchwood Ct'),
  lead(2,  3, 14, 'u-stephen',  'u-conner', 'completed', 'Reyes',     '44 Palo Verde Dr'),
  lead(3,  5, 11, 'u-stephen',  'u-ricky',  'no_show',   'Okafor',    '12 Saguaro Ln'),
  lead(4, -2, 15, 'u-stephen',  null,       'scheduled', 'Lindqvist', '301 Mesa View'),
  lead(5,  2, 13, 'u-charlieh', 'u-jared',  'sold',      'Yamamoto',  '71 Clover Way'),
  lead(6,  6, 10, 'u-charlieh', 'u-jared',  'completed', 'Brennan',   '8 Ocotillo Ct'),
  lead(7,  4, 16, 'u-bryan',    'u-ricky',  'completed', 'Delgado',   '19 Canyon Rd'),
  lead(8,  8, 12, 'u-bryan',    'u-conner', 'canceled',  'Pham',      '5 Agave Pl'),
  lead(9,  2, 10, 'u-jc',       'u-jc',     'sold',      'Anderson',  '142 Oak St'),
  lead(10, 7, 14, 'u-jc',       'u-jc',     'completed', 'Mbatha',    '60 Cholla Ave'),
  lead(11, 1, 9,  'u-casey',    'u-casey',  'completed', 'Rossi',     '77 Yucca Way'),
  lead(12, 9, 11, null,         'u-ricky',  'completed', 'Walk-in',   '2 Main St'),
]

// Demo door knocks (field_activity shape) so the Advanced stats setter view
// has a door count to show. Setters only; closers do not knock.
export const DEMO_FIELD_ACTIVITY = (() => {
  const rows = []; let n = 0
  const plan = { 'u-stephen': [42, 55, 38, 61, 47], 'u-charlieh': [30, 44, 28], 'u-bryan': [25, 33, 40, 36], 'u-jc': [20, 18], 'u-casey': [27] }
  for (const [pid, days] of Object.entries(plan)) days.forEach((doors, i) => {
    const u = DEMO_USERS.find(x => x.id === pid)
    rows.push({ id: `fa-demo-${++n}`, source: 'repcard', profile_id: pid, rep_name: u?.name ?? null, rep_email: u?.email ?? null,
      activity_date: daysAgo(i * 2 + 1), doors_knocked: doors, first_knock_at: null, last_knock_at: null, field_minutes: null, office: 'Tucson' })
  })
  return rows
})()
