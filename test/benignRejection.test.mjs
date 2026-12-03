// The ONE exception to "report every unhandled rejection" (Dec 2026).
//
// A stolen auth lock is Supabase recovering from an orphaned token-refresh
// lock, not a fault. It was being filed in `client_errors` and warned about
// hourly by the Watchdog. These assertions pin BOTH wordings it can arrive as,
// and — just as importantly — that nothing else is swallowed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isBenignRejection } from '../src/utils/benignRejection.js'

test("the browser's own DOMException wording", () => {
  // Verbatim from Chrome, and verbatim from the Watchdog's warning:
  // "/deals: Unhandled rejection: Lock broken by another request with the
  // 'steal' option."
  assert.equal(isBenignRejection("Lock broken by another request with the 'steal' option."), true)
  assert.equal(isBenignRejection("AbortError: Lock broken by another request with the 'steal' option."), true)
})

test("auth-js's converted wording", () => {
  // Newer auth-js catches the AbortError and rethrows it typed, so the same
  // event can reach us phrased either way depending on the version deployed.
  assert.equal(
    isBenignRejection('Lock "lock:sb-abc-auth-token" was released because another request stole it'),
    true)
})

test('REAL FAILURES STILL REPORT — this is not a mute button', () => {
  for (const msg of [
    'Cannot read properties of undefined (reading \'map\')',
    'Failed to fetch',
    'JWT expired',
    'deadlock detected',                       // a REAL lock problem must report
    'could not obtain lock on row',            // Postgres, and genuinely bad
    'Acquiring an exclusive Navigator LockManager lock "x" immediately failed',
    'NetworkError when attempting to fetch resource.',
  ]) {
    assert.equal(isBenignRejection(msg), false, msg)
  }
})

test('a missing or odd reason is not treated as benign', () => {
  // `e.reason?.message || String(e.reason)` can hand us almost anything.
  for (const v of [undefined, null, '', 0, {}, [], NaN]) {
    assert.equal(isBenignRejection(v), false, String(v))
  }
})
