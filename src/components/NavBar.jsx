import { useState, useRef, useEffect } from 'react'
import { useLocation, useNavigate, Link } from 'react-router-dom'
import { LogOut, ChevronDown, Eye, ChevronRight, KeyRound, Check, Glasses, Bell, Upload, ShieldCheck } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { toast } from '../lib/toast'
import { useSettings } from '../contexts/SettingsContext'
import Logo from './Logo'
import { fetchUsers, fetchNotifications, markNotificationsRead } from '../lib/db'

const TITLES = {
  '/deals':       'Deals Pipeline',
  '/dashboard':   'Dashboard',
  '/advanced':    'Advanced stats',
  '/commissions': 'Commissions',
  '/leads':       'Appointments',
  '/myteam':      'Bonus',
  '/performance': 'Performance',
  '/admin':       'Admin Panel',
}

const ROLE_ORDER = ['vp', 'director', 'manager', 'rep', 'admin']
// Role tags on the palette: leadership in ivory and sage, reps muted. The
// label is always printed, so colour is never the only cue.
const ROLE_COLOR = {
  vp:       '#ede7da',   // --tx
  director: '#a9c4b2',   // --pos
  manager:  '#a19e97',   // --mu
  rep:      '#8c8a84',   // --fa
  admin:    '#a19e97',   // neutral (--mu): the admin tag is a role, not an accent
}

// Bell: in-app notifications (new deal-note replies, etc). Polls every 60s
// and on tab focus; clicking an item jumps to that deal's thread on the Deals
// page. Opening the panel marks everything read.
function NotificationBell() {
  const { realProfile } = useAuth()
  const navigate = useNavigate()
  const [items, setItems] = useState([])
  const [open, setOpen]   = useState(false)
  const ref = useRef(null)

  const load = () => {
    if (!realProfile?.id) return
    fetchNotifications(realProfile.id).then(({ data }) => setItems(data || []))
  }
  useEffect(() => {
    load()
    const t = setInterval(load, 60000)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus) }
  }, [realProfile?.id])

  useEffect(() => {
    if (!open) return
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])

  const unread = items.filter(n => !n.read).length

  function toggle() {
    const next = !open
    setOpen(next)
    if (next && unread > 0) {
      markNotificationsRead(realProfile.id)
      setTimeout(() => setItems(xs => xs.map(n => ({ ...n, read: true }))), 1200)
    }
  }

  const fmtWhen = (iso) => {
    const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
    if (mins < 1) return 'now'
    if (mins < 60) return `${mins}m`
    if (mins < 48 * 60) return `${Math.floor(mins / 60)}h`
    return `${Math.floor(mins / 1440)}d`
  }

  return (
    <div className="relative" ref={ref}>
      <button onClick={toggle} title="Notifications"
        className="relative p-2 min-w-[44px] min-h-[44px] md:min-w-0 md:min-h-0 flex items-center justify-center rounded-lg text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors">
        <Bell size={16} />
        {unread > 0 && (
          <span className="absolute top-1 right-1 md:-top-0.5 md:-right-0.5 min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-bold flex items-center justify-center"
            style={{ background: 'var(--warn)', color: 'var(--gold-ink)' }}>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute top-12 md:top-10 right-0 w-72 rounded-xl shadow-card py-1.5 z-50 max-h-[360px] overflow-y-auto"
          style={{ background: 'var(--card)', border: '1px solid var(--line)' }}>
          <p className="px-4 py-1.5 text-[13px] font-bold uppercase tracking-wider text-bank-fa">Notifications</p>
          {items.length === 0 ? (
            <p className="px-4 py-4 text-[13px] text-bank-fa">Nothing yet — you'll see deal-note replies here.</p>
          ) : items.map(n => (
            <button key={n.id}
              onClick={() => { setOpen(false); if (n.deal_id) navigate(`/deals?note=${n.deal_id}`) }}
              className="w-full text-left px-4 py-2.5 hover:bg-bank-raise transition-colors border-t border-bank-line">
              <p className={`text-[13px] ${n.read ? 'text-bank-mu' : 'text-bank-tx font-semibold'}`}>{n.body}</p>
              <p className="text-[12px] text-bank-fa mt-0.5">{fmtWhen(n.created_at)} ago · tap to open the thread</p>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function NavBar() {
  const { pathname } = useLocation()
  const { realProfile, profile: effProfile, signOut, isPreviewMode, previewAs, clearPreview, changePassword, demoMode, viewAsUser, isAdmin: effAdmin } = useAuth()
  // The admin section of this menu gates on the EFFECTIVE profile — the same
  // one Guard in App.jsx uses — not on realProfile like the rest of the menu.
  // An admin previewing as a rep would otherwise be offered links that redirect
  // straight back to /dashboard. The rest of the menu deliberately shows the
  // REAL profile, because that is how you get back out of preview.
  const effRole = effProfile?.role
  const { siteName } = useSettings()
  useEffect(() => { document.title = siteName }, [siteName])
  const [open,        setOpen]        = useState(false)
  const [showPicker,  setShowPicker]  = useState(false)
  const [users,       setUsers]       = useState([])
  const [pwOpen,      setPwOpen]      = useState(false)
  const [pw,          setPw]          = useState('')
  const [pw2,         setPw2]         = useState('')
  const [pwMsg,       setPwMsg]       = useState(null)   // {type, text}
  const [pwSaving,    setPwSaving]    = useState(false)
  const ref = useRef(null)

  async function submitPassword() {
    if (pw.length < 8)  return setPwMsg({ type: 'err', text: 'At least 8 characters.' })
    if (pw !== pw2)     return setPwMsg({ type: 'err', text: 'Passwords don\u2019t match.' })
    setPwSaving(true); setPwMsg(null)
    const { error } = await changePassword(pw)
    setPwSaving(false)
    if (error) return setPwMsg({ type: 'err', text: error.message })
    setPwMsg({ type: 'ok', text: 'Password updated.' })
    setPw(''); setPw2('')
    setTimeout(() => { setPwOpen(false); setPwMsg(null) }, 1400)
  }

  useEffect(() => {
    const h = (e) => {
      if (ref.current && !ref.current.contains(e.target)) {
        setOpen(false)
        setShowPicker(false)
      }
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  const profile  = realProfile
  const initials = profile?.name
    ?.split(' ')
    .map(w => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase() || '?'

  // Site-admin = the admin title OR the is_admin flag — judged on the REAL
  // profile so the menu stays usable while a preview is active.
  const isAdmin = profile?.role === 'admin' || profile?.is_admin === true

  // Role preview: stay yourself, but clamp permissions to rep/manager level —
  // for screen-sharing without exposing overrides/payroll/admin.
  const roleView = isPreviewMode && effProfile?.id === realProfile?.id ? effProfile?.role : null
  function toggleRoleView(role) {
    if (roleView === role) clearPreview()
    else previewAs({ ...realProfile, role, is_admin: false })
    setOpen(false)
  }

  async function handlePreviewClick() {
    if (!users.length) {
      const { data } = await fetchUsers()
      // Exclude the admin themselves
      setUsers((data ?? []).filter(u => u.id !== profile?.id))
    }
    setShowPicker(v => !v)
  }

  // Become that person for real — their session, so the data is theirs too.
  // The old behaviour (swap the profile object, keep the admin session) showed
  // a rep's interface over an admin's data and could never reveal a
  // visibility bug. Writes are blocked for the duration.
  async function handleSelectUser(user) {
    setOpen(false)
    setShowPicker(false)
    const res = await viewAsUser(user)
    if (!res?.ok) { toast.error(res?.error || 'Could not start the view.'); return }
    window.location.reload()   // remount every page against the new session
  }

  // Group users by role for display
  const grouped = ROLE_ORDER.reduce((acc, r) => {
    const group = users.filter(u => u.role === r)
    if (group.length) acc.push({ role: r, members: group })
    return acc
  }, [])

  return (
    <nav
      className="h-14 flex items-center px-5 flex-shrink-0 z-50 relative"
      style={{ background: 'var(--side)', borderBottom: '1px solid var(--line)' }}
    >
      {/* Logo */}
      {/* The two side blocks are EQUAL WIDTH so the centred <h1> is really
          centred. At 390px, 192px a side is 384 of 390 before px-5 — which is
          the 17px of sideways scroll every page carried. They shrink TOGETHER
          below sm, or the title stops being centred. */}
      <div className="flex items-center gap-2.5 w-28 sm:w-48 flex-shrink-0 min-w-0">
        <Logo size={28} />
        <span className="font-bold text-bank-tx text-[13px] tracking-tight truncate">{siteName}</span>
      </div>

      {/* Page title */}
      <h1 className="flex-1 text-center text-[14px] font-semibold text-bank-tx">
        {TITLES[pathname] ?? 'Turf Time'}
      </h1>

      {/* User menu — always shows real (admin) profile info */}
      <div className="w-28 sm:w-48 flex-shrink-0 flex items-center justify-end gap-1" ref={ref}>
        <NotificationBell />
        <button
          onClick={() => setOpen(v => !v)}
          aria-label="Account menu"
          aria-expanded={open}
          className="flex items-center gap-2.5 min-h-[44px] md:min-h-0 text-bank-mu hover:text-bank-tx transition-colors"
        >
          <div className="text-right hidden sm:block">
            <p className="text-[13px] font-semibold text-bank-tx leading-tight">
              {profile?.name ?? '—'}
            </p>
            <p className="text-[12px] text-bank-fa leading-tight">
              {profile?.company_name ?? ''}
            </p>
          </div>
          <div
            className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold flex-shrink-0"
            style={{
              background: isPreviewMode ? 'rgba(210,160,116,0.14)' : 'var(--raise)',
              border: `1px solid ${isPreviewMode ? 'rgba(210,160,116,0.45)' : 'var(--line)'}`,
              color: isPreviewMode ? 'var(--warn)' : 'var(--tx)',
            }}
          >
            {initials}
          </div>
          <ChevronDown size={13} className={`text-bank-fa transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>

        {open && (
          <div
            className="absolute top-14 right-4 w-56 rounded-xl shadow-card py-1.5 z-50"
            style={{ background: 'var(--card)', border: '1px solid var(--line)' }}
          >
            {/* Profile info */}
            <div className="px-4 py-2 border-b border-bank-line mb-1">
              <p className="text-[13px] font-semibold text-bank-tx">{profile?.name}</p>
              <p className="text-[12px] text-bank-fa">{profile?.email}</p>
              <span
                className="mt-1 inline-block px-1.5 py-0.5 rounded text-[13px] font-semibold uppercase tracking-wide"
                style={{ background: 'var(--raise)', color: 'var(--mu)', border: '1px solid var(--line)' }}
              >
                {profile?.role}
              </span>
            </div>

            {/* ADMIN PAGES LIVE HERE, not in the tab bar. Ten flat nav entries
                needed 560px in a 390px phone, so an admin had to swipe the bar
                sideways to reach Admin at all. These three are used rarely and
                by few people, which is exactly what a menu is for — and the
                LOCK says "only available to us" (Keaton) rather than the item
                simply not being there, which told nobody anything.
                The ROUTES are still guarded in App.jsx; this is a label. */}
            {(effAdmin || effRole === 'vp') && (
              <div className="border-b border-bank-line pb-1 mb-1">
                <p className="px-4 pt-1 pb-0.5 text-[13px] font-bold uppercase tracking-wider text-bank-fa">Admin</p>
                {[
                  { to: '/import', label: 'Import', Icon: Upload, show: effAdmin || effRole === 'vp' },
                  { to: '/admin', label: 'Admin', Icon: ShieldCheck, show: effAdmin },
                ].filter(i => i.show).map(({ to, label, Icon }) => (
                  <Link key={to} to={to} onClick={() => setOpen(false)}
                    className="w-full flex items-center justify-between gap-2 px-4 py-2 min-h-[44px] md:min-h-0 text-[13px] text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors"
                  >
                    <span className="flex items-center gap-2"><Icon size={14} />{label}</span>
                    <span className="text-[9px] font-bold uppercase tracking-wider px-1 py-0.5 rounded"
                      style={{ background: 'var(--raise)', color: 'var(--fa)' }}>admin</span>
                  </Link>
                ))}
              </div>
            )}

            {/* View site as role — admin only. Permission preview for screen
                sharing: you stay you, overrides/payroll/admin disappear. */}
            {isAdmin && (
              <div className="border-b border-bank-line pb-1 mb-1">
                <p className="px-4 pt-1 pb-0.5 text-[13px] font-bold uppercase tracking-wider text-bank-fa">View site as</p>
                {[['rep', 'Rep view'], ['manager', 'Manager view']].map(([role, label]) => (
                  <button key={role}
                    onClick={() => toggleRoleView(role)}
                    className="w-full flex items-center justify-between gap-2 px-4 py-2 min-h-[44px] md:min-h-0 text-[13px] text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <Glasses size={14} />
                      {label}
                    </span>
                    {roleView === role && <Check size={13} className="text-amber-400" />}
                  </button>
                ))}
              </div>
            )}

            {/* Preview as User — admin only */}
            {isAdmin && (
              <div className="border-b border-bank-line pb-1 mb-1">
                <button
                  onClick={handlePreviewClick}
                  className="w-full flex items-center justify-between gap-2 px-4 py-2 min-h-[44px] md:min-h-0 text-[13px] text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <Eye size={14} />
                    Preview as User
                  </span>
                  <ChevronRight
                    size={12}
                    className={`text-bank-fa transition-transform ${showPicker ? 'rotate-90' : ''}`}
                  />
                </button>

                {showPicker && (
                  <div
                    className="mx-2 mb-1 rounded-lg overflow-hidden"
                    style={{ background: 'var(--bg)', border: '1px solid var(--line)', maxHeight: 260, overflowY: 'auto' }}
                  >
                    {grouped.map(({ role, members }) => (
                      <div key={role}>
                        <p
                          className="px-3 pt-2 pb-0.5 text-[13px] font-bold uppercase tracking-wider"
                          style={{ color: ROLE_COLOR[role] ?? 'var(--mu)' }}
                        >
                          {role}
                        </p>
                        {members.map(u => (
                          <button
                            key={u.id}
                            onClick={() => handleSelectUser(u)}
                            className="w-full text-left px-3 py-1.5 min-h-[44px] md:min-h-0 text-[13px] text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors flex items-center justify-between"
                          >
                            <span>{u.name}</span>
                            <span
                              className="text-[12px] font-semibold px-1 py-0.5 rounded"
                              style={{ background: (ROLE_COLOR[role] ?? '#a19e97') + '22', color: ROLE_COLOR[role] ?? 'var(--mu)' }}
                            >
                              {u.role}
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Change password */}
            {!demoMode && (
              <div className="border-t border-bank-line">
                <button
                  onClick={() => { setPwOpen(o => !o); setPwMsg(null) }}
                  className="w-full flex items-center justify-between px-4 py-2 min-h-[44px] md:min-h-0 text-[13px] text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors"
                >
                  <span className="flex items-center gap-2.5"><KeyRound size={14} /> Change Password</span>
                  <ChevronRight size={12} className={`text-bank-fa transition-transform ${pwOpen ? 'rotate-90' : ''}`} />
                </button>
                {pwOpen && (
                  <div className="px-4 pb-3 pt-1 space-y-2">
                    <input type="password" value={pw} onChange={e => setPw(e.target.value)} placeholder="New password"
                      className="w-full px-2.5 py-1.5 rounded-lg text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none"
                      style={{ background: 'var(--bg)', border: '1px solid var(--line)' }} />
                    <input type="password" value={pw2} onChange={e => setPw2(e.target.value)} placeholder="Confirm new password"
                      onKeyDown={e => { if (e.key === 'Enter') submitPassword() }}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[13px] text-bank-tx placeholder-bank-fa focus:outline-none"
                      style={{ background: 'var(--bg)', border: '1px solid var(--line)' }} />
                    {pwMsg && (
                      <p className="text-[12px] flex items-center gap-1" style={{ color: pwMsg.type === 'ok' ? 'var(--pos)' : 'var(--neg)' }}>
                        {pwMsg.type === 'ok' && <Check size={12} />}{pwMsg.text}
                      </p>
                    )}
                    <button onClick={submitPassword} disabled={pwSaving}
                      className="w-full py-2 rounded-lg text-[13px] font-bold text-bank-gold-ink bg-bank-gold hover:brightness-105 disabled:opacity-50 transition-colors">
                      {pwSaving ? 'Saving…' : 'Update password'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Sign out */}
            <button
              onClick={() => { signOut(); setOpen(false) }}
              className="w-full flex items-center gap-2.5 px-4 py-2 min-h-[44px] md:min-h-0 text-[13px] text-bank-mu hover:text-bank-tx hover:bg-bank-raise transition-colors border-t border-bank-line"
            >
              <LogOut size={14} />
              Sign Out
            </button>
          </div>
        )}
      </div>
    </nav>
  )
}
