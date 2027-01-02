// PERMISSIONS HARNESS, BROWSER HALF — what each role can actually SEE and DO.
//
// test/permissions-mask.test.mjs proves the company-deals FEED carries no
// override money. This proves the PAGES don't either, and that the edit
// affordances and route guards hold. The risk is rendering, not just data, so
// both halves are needed and neither replaces the other.
//
// Run:  npm run build && npx vite preview --port 4321 --strictPort &
//       node --test test/browser/permissions.browser.mjs
// NOT part of `npm test` (that glob is test/*.test.mjs) because it needs a
// server. Demo mode has no backend, so this exercises the UI gating; the feed
// masking is the other file's job.
import test from 'node:test'
import assert from 'node:assert/strict'
import pkg from '/opt/node-tools/node_modules/playwright/index.js'
import { spawn } from 'node:child_process'

const { chromium } = pkg
const BASE = process.env.PERM_BASE || 'http://localhost:4321'
const EXE = process.env.PERM_CHROME || '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'

// /team is the leader's team page — a NEW surface that renders per-rep
// commission, so it has to be in here from the day it exists.
const OPEN     = ['/home', '/dashboard', '/deals', '/leads', '/commissions', '/competitions', '/advanced', '/team']
const ADMINISH = ['/payroll', '/import', '/admin', '/myteam']
const WHO = { rep: 'stephen@turftime.com', manager: 'jared@turftime.com', admin: 'admin@turftime.com' }

const snap = () => {
  const text = document.body.innerText
  return {
    path: location.pathname,
    chars: text.length,
    override: (text.match(/override/gi) || []).length,
    goalEditors: [...document.querySelectorAll('button,a')].filter(b => /edit goal/i.test(b.getAttribute('title') || '')).length,
    nav: [...document.querySelectorAll('nav a')].map(a => a.getAttribute('href')),
    // EVERY link on the page, not just the nav's. Phase 2 moved Import and
    // Admin into the user menu, so a nav-only check would now pass while the
    // menu leaked them. This is the stronger question: is the link reachable
    // at all?
    hrefs: [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')),
    money: /\$[\d,]+/.test(text),
    // The page's OWN date presets. A character count is a proxy for "did this
    // render" and it misreads a page whose empty state is legitimately short
    // (a rep's team on a one-day range is 239 chars of working page). This
    // asks the real question instead.
    datePills: [...document.querySelectorAll('button')]
      .filter(b => /^(This Week|Last Week|MTD|Last Month|This Quarter|Last Quarter|YTD|All Time)$/.test(b.innerText.trim())).length,
  }
}

// START OUR OWN SERVER if nothing is answering. A security test that needs a
// separate command run first is a test that does not get run — this one was
// silently reporting 0/10 against a dead preview twice in one session, which
// looks identical to a catastrophic permissions failure. We only ever stop a
// server we started ourselves.
const reachable = async () => {
  try { await fetch(BASE, { signal: AbortSignal.timeout(2000) }); return true } catch { return false }
}
let server = null
async function ensureServer() {
  if (await reachable()) return
  const port = new URL(BASE).port || '4321'
  server = spawn('npx', ['vite', 'preview', '--port', port, '--strictPort'], { stdio: 'ignore', detached: false })
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 800))
    if (await reachable()) return
  }
  throw new Error(`could not start a preview server on ${BASE} — run "npm run build" first`)
}

let browser
const seen = {}
test.before(async () => {
  await ensureServer()
  browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] })
  for (const [role, email] of Object.entries(WHO)) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await p.goto(BASE + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(400)
    await p.fill('input[type=email]', email); await p.fill('input[type=password]', 'TurfTime2026!')
    await p.locator('button[type=submit]').first().click(); await p.waitForTimeout(2200)
    seen[role] = {}
    for (const r of [...OPEN, ...ADMINISH]) {
      await p.goto(BASE + r, { waitUntil: 'networkidle' }); await p.waitForTimeout(1500)
      // THE MOST SENSITIVE FIGURES ON /team ARE BEHIND A CLICK. It hides each
      // rep's revenue, commission and funnel in a collapsed expand, so a
      // snapshot of the closed page cannot see them — and a leak there was
      // invisible to this harness. MUTATION-PROVEN: adding an Override figure
      // to the rep expand left all 10 assertions green until these clicks
      // existed. Any future page that collapses detail needs the same
      // treatment; a test that never opens the drawer proves nothing about
      // what is in it.
      if (r === '/team') {
        for (let i = 0; i < 2; i++) {
          const row = p.locator('main button').filter({ hasText: 'ran ·' }).first()
          if (await row.count()) { await row.click(); await p.waitForTimeout(900) }
        }
      }
      // SAME REASON ON /competitions: the Hall of Fame (7h) only MOUNTS on the
      // Records tab, and a fresh browser always opens on Live — so a snapshot
      // of the default tab cannot see it. Snapshot the live tab, then open
      // Records and fold that in, so both tabs are covered by one entry.
      if (r === '/competitions') {
        const live = await p.evaluate(snap)
        const recTab = p.locator('button[role=tab]').filter({ hasText: /Records/i }).first()
        if (await recTab.count()) { await recTab.click(); await p.waitForTimeout(1500) }
        const recs = await p.evaluate(snap)
        // Merge so the entry answers for BOTH tabs: counts add, booleans OR,
        // link/nav lists union. Anything a leak would raise is raised here.
        seen[role][r] = {
          ...live,
          chars: live.chars + recs.chars,
          override: live.override + recs.override,
          goalEditors: live.goalEditors + recs.goalEditors,
          money: live.money || recs.money,
          datePills: Math.max(live.datePills, recs.datePills),
          hrefs: [...new Set([...live.hrefs, ...recs.hrefs])],
          nav: [...new Set([...live.nav, ...recs.nav])],
        }
        continue
      }
      seen[role][r] = await p.evaluate(snap)
    }
    // THE GOAL EDITOR'S PERMISSION NOW DEPENDS ON THE SCOPE, so one snapshot
    // of the default (company) view no longer answers for the page. Decision 5
    // opened a TEAM's goal to that team's own lead — per Keaton, "us and
    // managers can edit that number as well" — which is exactly what
    // `rep_goals` RLS (024) permits for a row whose subject is the head. Two
    // more snapshots pin both halves: a lead reaches their own team's editor
    // and NOT another team's. Same lesson as the /team expand and the Records
    // tab: a harness that only ever sees one state proves nothing about the
    // others.
    for (const [key, team] of [['own-team', 'u-jared'], ['other-team', 'u-conner']]) {
      await p.goto(`${BASE}/dashboard?scope=team:${team}`, { waitUntil: 'networkidle' })
      await p.waitForTimeout(1600)
      seen[role][`/dashboard#${key}`] = await p.evaluate(snap)
    }

    // The user menu holds the admin pages now, and it starts closed. The menu
    // button is the last button in the top bar (the bell is the first).
    await p.goto(BASE + '/dashboard', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
    await p.locator('button[aria-label="Account menu"]').click(); await p.waitForTimeout(500)
    seen[role].MENU = await p.evaluate(() =>
      [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')))
    await p.close()
  }
})
test.after(async () => { await browser?.close(); server?.kill() })

// ── Vacuity guards — every assertion below is about ABSENCE, so first prove
//    the pages actually rendered. A blank app passes an absence test.
test('pages render for every role (so the absence tests mean something)', () => {
  for (const role of Object.keys(WHO)) {
    for (const r of OPEN) {
      // A character count is a PROXY for "did this render", and it misreads a
      // page whose empty state is legitimately short — a rep's own team over a
      // one-day range is 239 chars of fully working page. For /team, ask the
      // real question: did the page render its OWN controls?
      if (r === '/team') {
        assert.equal(seen[role][r].datePills, 8, `${role} ${r}: the page's own date presets did not render`)
      } else {
        assert.ok(seen[role][r].chars > 300, `${role} ${r}: rendered only ${seen[role][r].chars} chars`)
      }
    }
    assert.ok(seen[role]['/dashboard'].money, `${role}: the Dashboard must show money figures`)
  }
})

// ── 1. No override money on any page a non-admin can reach ──────────────────
test('no non-admin sees the word "override" anywhere', () => {
  for (const role of ['rep', 'manager']) {
    for (const r of [...OPEN, ...ADMINISH]) {
      assert.equal(seen[role][r].override, 0, `${role} ${r}: "override" appeared ${seen[role][r].override}x`)
    }
  }
})

test('control: an admin DOES see it on Payroll', () => {
  // Without this the test above could pass because the word left the app.
  assert.ok(seen.admin['/payroll'].override > 0, 'admin Payroll must mention overrides')
})

// ── 2. Route guards ─────────────────────────────────────────────────────────
test('payroll, import, admin and bonus are unreachable for a rep and a manager', () => {
  for (const role of ['rep', 'manager']) {
    for (const r of ADMINISH) {
      assert.notEqual(seen[role][r].path, r, `${role} must not land on ${r}`)
    }
  }
})

test('control: an admin reaches all four', () => {
  for (const r of ADMINISH) assert.equal(seen.admin[r].path, r, `admin must reach ${r}`)
})

// ── 3. The nav does not advertise what it cannot open ───────────────────────
test('a rep and a manager are offered no admin route ANYWHERE on the page', () => {
  // Phase 2 moved Import and Admin out of the tab bar and into the user menu,
  // and Payroll into the Pay sub-nav. So this no longer asks "is it in the
  // nav" — it asks "is the link reachable at all", with the menu OPEN. That is
  // strictly stronger than what it replaced.
  // EVERY ROUTE, not just /dashboard. A sub-nav renders only on its own tab's
  // pages, so the Pay sub-nav does not exist on /dashboard at all — checking
  // one page let a Payroll leak through unseen. Found by mutation: exposing
  // Payroll to every role left this test green.
  for (const role of ['rep', 'manager']) {
    assert.ok(seen[role].MENU.length > 0, `${role}: the menu must open`)
    for (const route of [...OPEN, ...ADMINISH]) {
      const h = seen[role][route].hrefs
      assert.ok(h.length > 0, `${role} ${route}: links must render`)
      for (const r of ['/payroll', '/import', '/admin']) {
        assert.ok(!h.includes(r), `${role}: ${r} is linked on ${route}`)
      }
    }
    for (const r of ['/payroll', '/import', '/admin']) {
      assert.ok(!seen[role].MENU.includes(r), `${role}: ${r} must not be in the user menu`)
    }
  }
})

test('control: an admin can reach all three — Payroll in the sub-nav, Import and Admin in the menu', () => {
  // Without this the test above could pass because the links left the app.
  // This is what makes the absence test above non-vacuous without a mutation:
  // the SAME page and the SAME selector, answering the opposite way for an
  // admin. If the Pay sub-nav stopped rendering, this fails.
  assert.ok(seen.admin['/commissions'].hrefs.includes('/payroll'),
    'admin: Payroll must be offered in the Pay sub-nav')
  assert.ok(!seen.rep['/commissions'].hrefs.includes('/payroll'),
    'rep: Payroll must NOT be offered on the very page an admin sees it on')
  for (const r of ['/import', '/admin']) {
    assert.ok(seen.admin.MENU.includes(r), `admin: ${r} must be in the user menu`)
  }
})

test('the team page renders for every role and shows no override', () => {
  // It reads the company-wide feed and prints a commission figure per rep, so
  // it is exactly the page where the mask has to hold.
  for (const role of Object.keys(WHO)) {
    assert.equal(seen[role]['/team'].path, '/team', `${role} must reach /team`)
    assert.equal(seen[role]['/team'].datePills, 8, `${role}: /team must render its own controls`)
    assert.equal(seen[role]['/team'].override, 0, `${role}: /team must not mention override`)
  }
})

test('the Pipeline tab offers both its pages, to everyone', () => {
  // The five-tab nav is only honest if a tab actually reaches its children.
  for (const role of Object.keys(WHO)) {
    const h = seen[role]['/deals'].hrefs
    assert.ok(h.includes('/deals') && h.includes('/leads'),
      `${role}: the Pipeline sub-nav must offer both Appointments and Deals`)
  }
})

// ── 4. Editing the company goal is admin-only ───────────────────────────────
test('only an admin gets the COMPANY goal editors on the Dashboard', () => {
  // A rep's one edit-ish control there is "Dismiss all" on the records card —
  // per-browser and display-only — so this pins the goal editors by name
  // rather than counting buttons. The company and weekly goals are the
  // company's revenue number and stay admin-only.
  assert.equal(seen.rep['/dashboard'].goalEditors, 0, 'a rep must get no goal editor')
  assert.equal(seen.manager['/dashboard'].goalEditors, 0, 'a manager must get no company goal editor')
  assert.ok(seen.admin['/dashboard'].goalEditors >= 1, 'control: an admin must get at least one')
})

test('a lead edits their OWN team goal and no other (Decision 5)', () => {
  // The one permission this pass widened, and it is narrow: a team's target,
  // for that team's lead. A rep reaches neither, and a lead reaches exactly
  // one of the two.
  assert.ok(seen.manager['/dashboard#own-team'].goalEditors >= 1,
    "a lead must be able to set their own team's goal")
  assert.equal(seen.manager['/dashboard#other-team'].goalEditors, 0,
    "a lead must NOT be able to set another team's goal")
  assert.equal(seen.rep['/dashboard#own-team'].goalEditors, 0,
    'a rep gets no team goal editor')
  assert.equal(seen.rep['/dashboard#other-team'].goalEditors, 0,
    'a rep gets no team goal editor anywhere')
  assert.ok(seen.admin['/dashboard#own-team'].goalEditors >= 1,
    'control: an admin reaches every team goal')
  assert.ok(seen.admin['/dashboard#other-team'].goalEditors >= 1,
    'control: an admin reaches every team goal')
})
