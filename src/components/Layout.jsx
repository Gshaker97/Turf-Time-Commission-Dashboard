import { Suspense, useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import {
  LayoutDashboard, BarChart2, DollarSign,
  Eye, X,
  Contact, Trophy, ShieldCheck } from 'lucide-react'
import NavBar from './NavBar'
import Notices from './Notices'
import DialogHost from './DialogHost'
import ErrorBoundary from './ErrorBoundary'
import { useAuth } from '../contexts/AuthContext'
import { fetchMyTeams } from '../lib/db'

const ALL = ['rep', 'manager', 'director', 'vp', 'admin']

// FIVE TABS, each a GROUP of one or more pages. Ten flat entries needed 560px
// of bottom bar (10 x the 56px touch minimum) in a 390px phone, so an admin had
// to SWIPE THE NAV SIDEWAYS to reach Admin. Five groups need 280px and fit.
//
// A group's label never repeats a child's: the tab is "Pipeline" and its
// children are Appointments and Deals, because a parent and a child must not
// name the same concept (Decision 13 — the third time that trap has been fixed
// in this codebase). Admin and Import moved into the user menu in NavBar.
const NAV = [
  { key: 'card',     to: '/home',         icon: Contact,         label: 'My Card',      short: 'Card',     roles: ALL, children: [
    { to: '/home', label: 'My Card' },
    { to: '/team', label: 'My Team' },
  ] },
  { key: 'stats',    to: '/dashboard',    icon: LayoutDashboard, label: 'Dashboard',    short: 'Stats',    roles: ALL },
  { key: 'pipeline', to: '/deals',        icon: BarChart2,       label: 'Pipeline',     short: 'Pipeline', roles: ALL, children: [
    { to: '/leads', label: 'Appointments' },
    { to: '/deals', label: 'Deals' },
  ] },
  { key: 'pay',      to: '/commissions',  icon: DollarSign,      label: 'Pay',          short: 'Pay',      roles: ALL, children: [
    { to: '/commissions', label: 'Commissions' },
    // Payroll is vp/admin — the lock says so rather than the item simply not
    // being there, which is what Keaton asked for. The ROUTE is still guarded
    // in App.jsx; this list is a label, never the gate.
    { to: '/payroll',     label: 'Payroll', roles: ['vp', 'admin'], locked: true },
    // Bonus is data-driven (a pod lead is a plain rep), so it cannot be a role
    // rule — `canSeeTeam` decides it.
    { to: '/myteam',      label: 'Bonus', team: true },
  ] },
  { key: 'comps',    to: '/competitions', icon: Trophy,          label: 'Competitions', short: 'Comps',    roles: ALL },
  { key: 'admin',    to: '/admin',        icon: ShieldCheck,     label: 'Admin',        short: 'Admin',    roles: ['admin'], children: [
    { to: '/admin',  label: 'Admin' },
    { to: '/import', label: 'Import' },
  ] },
]

// Which children this viewer may actually see. The route guards in App.jsx are
// the real gate; this only decides what is OFFERED, so the two must agree or
// the nav advertises a page that redirects.
const visibleKids = (group, roles, canSeeTeam) =>
  (group.children || []).filter(c =>
    (!c.roles || c.roles.some(r => roles.includes(r))) &&
    (!c.team || canSeeTeam))

// Clicking a tab lands on the group's OWN `to` — its default page — and falls
// back to the first page the viewer can actually see. The two differ on
// purpose: Pipeline lists Appointments first because that is the order the
// funnel runs in, but Deals is the page people actually open, so that is where
// the tab lands. The fallback matters for a viewer who cannot see the default.
const groupHome = (group, roles, canSeeTeam) => {
  const kids = visibleKids(group, roles, canSeeTeam)
  if (!kids.length) return group.to
  return kids.some(c => c.to === group.to) ? group.to : kids[0].to
}

// A tab is active when the current page is the tab itself OR any of its
// children. NavLink's own isActive only matches its own `to`, so it cannot
// light "Pipeline" while you are on /leads.
const groupHolds = (group, pathname) =>
  group.to === pathname || (group.children || []).some(c => c.to === pathname)

export default function Layout() {
  // The window must not scroll while the shell is mounted (see h-dvh below).
  useEffect(() => {
    document.body.classList.add('app-shell')
    return () => document.body.classList.remove('app-shell')
  }, [])
  const { profile, isPreviewMode, clearPreview, isAdmin, isViewingAs, viewingAs, stopViewingAs } = useAuth()
  const { pathname } = useLocation()
  const role  = profile?.role ?? 'rep'

  // Can this user see a sales team's bonus view? RLS returns only teams the
  // caller may see — the ones they lead, or whose lead reports up to them
  // (admins see all) — so a rep with no such team gets an empty list.
  const [canSeeTeam, setCanSeeTeam] = useState(false)
  useEffect(() => {
    let alive = true
    fetchMyTeams(profile).then(({ data }) => { if (alive) setCanSeeTeam((data || []).length > 0) })
    return () => { alive = false }
  }, [profile?.id])

  // Admin-flag users see admin-gated nav items in addition to their title's.
  const effectiveRoles = isAdmin ? [role, 'admin'] : [role]
  const seeTeam = isAdmin || canSeeTeam
  const items = NAV.filter(n => n.roles.some(r => effectiveRoles.includes(r)))
  // The sub-nav only appears where there is a genuine choice: one visible page
  // under a tab is not a choice, it is the tab.
  const active = items.find(n => groupHolds(n, pathname))
  const kids = active ? visibleKids(active, effectiveRoles, seeTeam) : []
  const subNav = kids.length > 1 ? kids : []

  return (
    // h-dvh, not h-screen: on a phone, 100vh is the viewport WITH the browser
    // bar hidden, so the shell was taller than the screen. The window itself
    // then scrolled, pushing the header off the top, and the browser kept
    // snapping back as its bar came and went (Garrison, Nov 14 2026). The
    // dynamic unit tracks the visible height, and `app-shell` on <body> keeps
    // the window from scrolling at all — <main> is the only scroller.
    <div className="flex flex-col h-screen supports-[height:100dvh]:h-dvh" style={{ background: 'var(--bg)', color: 'var(--tx)' }}>

      {/* Viewing as someone else, for real — their session, read-only. Red,
          not amber: this is a borrowed identity, not a permissions preview,
          and it must never be mistaken for the ordinary role clamp below. */}
      {isViewingAs && (
        <div className="flex items-center justify-between gap-3 px-5 py-2.5 flex-shrink-0 z-50"
          style={{ background: '#b91c1c', color: '#fff' }}>
          <div className="flex items-center gap-2 min-w-0">
            <Eye size={14} strokeWidth={2.5} className="flex-shrink-0" />
            <span className="text-[13px] font-semibold truncate">
              Viewing as {viewingAs?.name} — you are seeing exactly what they see
            </span>
            <span className="text-[13px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded flex-shrink-0"
              style={{ background: 'rgba(0,0,0,0.25)' }}>read-only</span>
          </div>
          <button onClick={stopViewingAs}
            className="px-3 py-1.5 min-h-[44px] md:min-h-0 rounded-lg text-[13px] font-bold flex-shrink-0 transition-colors"
            style={{ background: 'rgba(255,255,255,0.18)' }}>
            Back to me
          </button>
        </div>
      )}

      {/* Preview banner */}
      {isPreviewMode && (
        <div className="flex items-center justify-between px-5 py-2.5 flex-shrink-0 z-50"
          style={{ background: 'var(--warn)', color: 'var(--gold-ink)' }}>
          <div className="flex items-center gap-2">
            <Eye size={14} strokeWidth={2.5} />
            <span className="text-[13px] font-semibold">Viewing as {profile?.name} · {profile?.role} permissions</span>
            <span className="text-[13px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded"
              style={{ background: 'rgba(0,0,0,0.15)', color: 'var(--gold-ink)' }}>{role}</span>
          </div>
          <button onClick={clearPreview} aria-label="Exit preview" className="p-1 min-w-[44px] min-h-[44px] md:min-w-0 md:min-h-0 flex items-center justify-center rounded hover:bg-black/15 transition-colors">
            <X size={15} strokeWidth={2.5} />
          </button>
        </div>
      )}

      <NavBar />

      <div className="flex flex-1 overflow-hidden">

        {/* ── Sidebar: collapsed icon rail that expands to full labels on hover.
             Reserves only the narrow rail's width so the page content stays
             wide; the expanded panel overlays the content instead of pushing it. ── */}
        <aside className="hidden md:block flex-shrink-0 w-16 relative group">
          <div
            className="absolute inset-y-0 left-0 w-16 group-hover:w-52 transition-[width] duration-200 ease-out flex flex-col py-4 overflow-hidden z-40 group-hover:shadow-2xl"
            style={{ background: 'var(--side)', borderRight: '1px solid var(--line)' }}
          >
            <nav className="px-2 group-hover:px-3 space-y-0.5 flex-1">
              {/* Active state is the GROUP's, not the link's: NavLink's own
                  isActive matches only its own `to`, so it could never light
                  Pipeline while you are on /leads. */}
              {items.map(n => {
                const { icon: Icon, label } = n
                const on = groupHolds(n, pathname)
                return (
                  <NavLink
                    key={n.key}
                    to={groupHome(n, effectiveRoles, seeTeam)}
                    title={label}
                    className={`flex items-center gap-3 px-2 group-hover:px-3 py-2.5 rounded-lg text-[13px] font-medium transition-colors
                       justify-center group-hover:justify-start ${
                        on
                          ? 'bg-[rgba(191,164,108,0.12)] text-bank-gold-tx border border-[rgba(191,164,108,0.30)]'
                          : 'text-bank-mu hover:text-bank-tx hover:bg-bank-raise border border-transparent'
                      }`}
                  >
                    <Icon size={18} strokeWidth={on ? 2.5 : 1.5}
                      className={on ? 'text-bank-gold-tx flex-shrink-0' : 'text-bank-fa flex-shrink-0'} />
                    <span className="hidden group-hover:inline whitespace-nowrap">{label}</span>
                  </NavLink>
                )
              })}
            </nav>

            {/* Role badge — dot when collapsed, full text on hover */}
            <div className="px-2 group-hover:px-5 pb-1">
              <div className="hidden group-hover:block text-[13px] font-semibold uppercase tracking-wider px-2 py-1 rounded text-center whitespace-nowrap"
                style={{ background: isPreviewMode ? 'rgba(210,160,116,0.14)' : 'var(--raise)', color: isPreviewMode ? 'var(--warn)' : 'var(--mu)', border: '1px solid var(--line)' }}>
                {role}
              </div>
              <div className="group-hover:hidden flex justify-center">
                <div className="w-2 h-2 rounded-full" style={{ background: isPreviewMode ? 'var(--warn)' : 'var(--mu)' }} />
              </div>
            </div>
          </div>
        </aside>

        {/* ── Main content ── */}
        <main className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 md:p-5 lg:p-6 pb-24 md:pb-6">
          <Suspense fallback={
            <div className="flex items-center justify-center py-24">
              <div className="w-6 h-6 border-2 border-bank-line border-t-bank-mu rounded-full animate-spin" />
            </div>
          }>
            {/* The tab's pages. Rendered only where there is a real choice —
                one visible page under a tab is not a choice, it is the tab. */}
            {subNav.length > 1 && (
              <div className="flex items-center gap-1 mb-3 md:mb-4 p-1 rounded-xl w-fit max-w-full overflow-x-auto"
                style={{ background: 'var(--raise)' }}>
                {subNav.map(c => {
                  const on = c.to === pathname
                  return (
                    <NavLink key={c.to} to={c.to}
                      className={`flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] md:min-h-0 rounded-lg text-[13px] font-semibold whitespace-nowrap transition-colors ${
                        on ? 'text-bank-gold-tx' : 'text-bank-fa hover:text-bank-tx'
                      }`}
                      style={on ? { background: 'rgba(191,164,108,0.16)' } : undefined}>
                      {c.label}
                      {/* The WORD, not a lock (Keaton). A lock conventionally
                          means "you cannot open this", and these are precisely
                          the things only he CAN open — so the icon says the
                          opposite of what is true. The word is unambiguous. */}
                      {c.locked && (
                        <span className="text-[9px] font-bold uppercase tracking-wider px-1 py-0.5 rounded flex-shrink-0"
                          style={{ background: 'var(--card)', color: 'var(--fa)' }}>admin</span>
                      )}
                    </NavLink>
                  )
                })}
              </div>
            )}
            <ErrorBoundary key={pathname}>
              <Outlet />
            </ErrorBoundary>
            <Notices />
            <DialogHost />
          </Suspense>
        </main>
      </div>

      {/* ── Bottom tab bar: mobile only ── */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-50 flex overflow-x-auto"
        style={{
          background: 'var(--side)',
          borderTop: '1px solid var(--line)',
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        {items.map(n => {
          const { icon: Icon, short } = n
          const on = groupHolds(n, pathname)
          return (
            <NavLink
              key={n.key}
              to={groupHome(n, effectiveRoles, seeTeam)}
              className={`flex flex-col items-center justify-center gap-1 py-2 flex-1 min-w-[56px] min-h-[44px] transition-colors ${
                on ? 'text-bank-gold-tx' : 'text-bank-fa'
              }`}
            >
              <Icon size={22} strokeWidth={on ? 2.5 : 1.5} />
              <span className="text-[13px] font-medium leading-none">{short}</span>
            </NavLink>
          )
        })}
      </nav>

    </div>
  )
}
