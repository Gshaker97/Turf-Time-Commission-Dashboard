import { lazy } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { SettingsProvider } from './contexts/SettingsContext'
import Layout from './components/Layout'
import Login from './pages/Login'

// A new deploy changes every code-split chunk's hashed filename, so a tab still
// running the OLD build fails to fetch a route chunk ("Something broke"). When a
// dynamic import fails, do a one-time hard reload to pick up the fresh
// index.html + chunks. Time-boxed so a genuine error can't loop forever.
function lazyWithReload(factory) {
  return lazy(async () => {
    try {
      return await factory()
    } catch (err) {
      const KEY = 'tt_chunk_reload_at'
      const last = Number(sessionStorage.getItem(KEY) || 0)
      if (Date.now() - last > 10000) {
        sessionStorage.setItem(KEY, String(Date.now()))
        window.location.reload()
        return new Promise(() => {})   // suspend until the reload takes over
      }
      throw err   // already reloaded recently — surface it to the ErrorBoundary
    }
  })
}

// Authenticated pages are code-split — each loads on demand (and the heavy
// charting lib only ships with the Dashboard chunk), shrinking the initial load.
const Deals       = lazyWithReload(() => import('./pages/Deals'))
const Dashboard   = lazyWithReload(() => import('./pages/Dashboard'))
const AdvancedStats = lazyWithReload(() => import('./pages/AdvancedStats'))
const Commissions = lazyWithReload(() => import('./pages/Commissions'))
const Admin       = lazyWithReload(() => import('./pages/Admin'))
const Home        = lazyWithReload(() => import('./pages/Home'))
const Payroll     = lazyWithReload(() => import('./pages/Payroll'))
const Competitions = lazyWithReload(() => import('./pages/Competitions'))
const ImportDeals = lazyWithReload(() => import('./pages/ImportDeals'))
const SetPassword = lazyWithReload(() => import('./pages/SetPassword'))
const Leads       = lazyWithReload(() => import('./pages/Leads'))
const MyTeam      = lazyWithReload(() => import('./pages/MyTeam'))
const Team        = lazyWithReload(() => import('./pages/Team'))

function Spinner() {
  return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg)' }}>
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 border-2 border-bank-line border-t-bank-tx rounded-full animate-spin" />
        <p className="text-[13px] text-bank-mu">Loading…</p>
      </div>
    </div>
  )
}

function Guard({ children, roles }) {
  const { user, profile, loading, isAdmin } = useAuth()
  if (loading) return <Spinner />
  if (!user)   return <Navigate to="/login" replace />
  if (!profile) return <Spinner />
  // Admin-flag users satisfy any 'admin' requirement, on top of their title.
  const effectiveRoles = isAdmin ? [profile.role, 'admin'] : [profile.role]
  if (roles && !roles.some(r => effectiveRoles.includes(r))) return <Navigate to="/dashboard" replace />
  return children
}

function AppRoutes() {
  const { user, loading } = useAuth()
  if (loading) return <Spinner />
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/home" replace /> : <Login />} />
      {/* Invite + password-reset email links land here (tokens in the URL
          hash sign the user in; the page then sets their chosen password). */}
      <Route path="/set-password" element={<SetPassword />} />
      <Route path="/" element={<Guard><Layout /></Guard>}>
        {/* My Card is the default landing spot (per Keaton). The route stays
            /home so every existing link and bookmark keeps working. */}
        <Route index element={<Navigate to="/home" replace />} />
        <Route path="deals"       element={<Deals />} />
        <Route path="dashboard"   element={<Dashboard />} />
        <Route path="advanced"    element={<AdvancedStats />} />
        <Route path="commissions" element={<Commissions />} />
        <Route path="leads"       element={<Leads />} />
        {/* My Team: the page self-guards to the team lead or an admin (a lead is
            a plain rep, so this can't be a role-based Guard). */}
        <Route path="myteam"      element={<MyTeam />} />
        <Route path="competitions" element={<Competitions />} />
        <Route path="home"        element={<Home />} />
        <Route path="payroll"     element={<Guard roles={['vp','admin']}><Payroll /></Guard>} />
        <Route path="import"      element={<Guard roles={['vp','admin']}><ImportDeals /></Guard>} />
        {/* The Requires-Audit page was REMOVED (per Keaton, Dec 15 2026: never
            used, and he checked that it was listing nothing). It reconciled a
            STORED *_amount against the engine; the ENGINE is kept (`dealAudit`
            / `dealsRequiringAudit` in commission.js), so the check itself was
            not deleted — only its screen. Redirects to Deals, whose
            Needs-review tab is the nearest remaining worklist. */}
        <Route path="audit" element={<Navigate to="/deals" replace />} />
        {/* The standalone Goals page was REMOVED (per Keaton, Dec 2026: never
            used). Goals themselves are untouched — a rep's targets are edited
            in place on My Card, which also mirrors a monthly revenue goal into
            `rep_goals` so the Dashboard's Goal column keeps being fed, and the
            company/office goals are still edited on the Dashboard.
            Both old paths redirect rather than 404, so bookmarks and the Team
            page's long-standing redirect still land somewhere real. */}
        {/* The leader's team page. /team redirected to /home after the old
            Team page was deleted; this reclaims the path for the rebuilt one.
            No role guard: a rep opens straight onto their own team, which
            exposes nothing the company-wide Dashboard leaderboard does not
            already show them (per Keaton: "i dont see the harm in reps seeing
            the new manage pages"). */}
        <Route path="team"  element={<Team />} />
        <Route path="goals" element={<Navigate to="/home" replace />} />
        {/* Performance MERGED into the Dashboard — same numbers, one scope
            bar, no second vocabulary. Kept as a redirect so old links and
            bookmarks still land somewhere useful. */}
        <Route path="performance" element={<Navigate to="/dashboard" replace />} />
        <Route path="admin" element={
          <Guard roles={['admin']}><Admin /></Guard>
        } />
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <SettingsProvider>
          <AppRoutes />
        </SettingsProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}
