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

const { chromium } = pkg
const BASE = process.env.PERM_BASE || 'http://localhost:4321'
const EXE = process.env.PERM_CHROME || '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'

const OPEN     = ['/home', '/dashboard', '/deals', '/leads', '/commissions', '/competitions', '/advanced']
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
  }
}

let browser
const seen = {}
test.before(async () => {
  browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] })
  for (const [role, email] of Object.entries(WHO)) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await p.goto(BASE + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(400)
    await p.fill('input[type=email]', email); await p.fill('input[type=password]', 'TurfTime2026!')
    await p.locator('button[type=submit]').first().click(); await p.waitForTimeout(2200)
    seen[role] = {}
    for (const r of [...OPEN, ...ADMINISH]) {
      await p.goto(BASE + r, { waitUntil: 'networkidle' }); await p.waitForTimeout(1500)
      seen[role][r] = await p.evaluate(snap)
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
test.after(async () => { await browser?.close() })

// ── Vacuity guards — every assertion below is about ABSENCE, so first prove
//    the pages actually rendered. A blank app passes an absence test.
test('pages render for every role (so the absence tests mean something)', () => {
  for (const role of Object.keys(WHO)) {
    for (const r of OPEN) assert.ok(seen[role][r].chars > 300, `${role} ${r}: rendered only ${seen[role][r].chars} chars`)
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

test('the Pipeline tab offers both its pages, to everyone', () => {
  // The five-tab nav is only honest if a tab actually reaches its children.
  for (const role of Object.keys(WHO)) {
    const h = seen[role]['/deals'].hrefs
    assert.ok(h.includes('/deals') && h.includes('/leads'),
      `${role}: the Pipeline sub-nav must offer both Appointments and Deals`)
  }
})

// ── 4. Editing the company goal is admin-only ───────────────────────────────
test('only an admin gets the goal editors on the Dashboard', () => {
  // A rep's one edit-ish control there is "Dismiss all" on the records card —
  // per-browser and display-only — so this pins the goal editors by name
  // rather than counting buttons.
  assert.equal(seen.rep['/dashboard'].goalEditors, 0, 'a rep must get no goal editor')
  assert.equal(seen.manager['/dashboard'].goalEditors, 0, 'a manager must get no goal editor')
  assert.ok(seen.admin['/dashboard'].goalEditors >= 1, 'control: an admin must get at least one')
})
