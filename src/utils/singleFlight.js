// ============================================================
// singleFlight — collapse concurrent calls into ONE.
//
// Built for session refresh (`db.js`), where the cost of not having it was
// visible: the Deals page fires four reads in parallel, so when the token had
// lapsed on an idle tab all four bounced with a JWT error at the same moment
// and all four called `supabase.auth.refreshSession()`. Supabase serialises
// refreshes behind a Web Locks lock, so the extra callers queued; when one
// waited too long its client STOLE the lock to recover, and the browser
// rejected the losers with "Lock broken by another request with the 'steal'
// option." Nothing was lost — the winning refresh completed and the reads
// retried — but it surfaced as a frontend error and the Watchdog warned on it.
//
// Two rules, both deliberate:
//
//   1. WHILE A CALL IS IN FLIGHT, EVERY CALLER GETS THAT SAME PROMISE. They
//      all wait for the one result instead of starting their own.
//   2. IT NEVER REJECTS. Every call site here treats a failed refresh as
//      "carry on and let the retry report the real error" — and a rejection
//      from a shared promise would be picked up by whichever caller happened
//      not to await it, surfacing as exactly the kind of unhandled rejection
//      this exists to stop. A failure resolves to `null`.
//
// The slot is cleared when the call SETTLES, so the next call after that
// starts a fresh one — this is de-duplication, never a cache.
// ============================================================
export function singleFlight(fn) {
  let inFlight = null
  return (...args) => {
    if (!inFlight) {
      inFlight = Promise.resolve()
        .then(() => fn(...args))
        .catch(() => null)
        .finally(() => { inFlight = null })
    }
    return inFlight
  }
}
