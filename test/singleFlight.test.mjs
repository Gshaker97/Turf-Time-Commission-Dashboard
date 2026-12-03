// singleFlight — the de-duplication behind session refresh (Dec 2026).
//
// The bug it fixes: the Deals page fires four reads in parallel, so a lapsed
// token on an idle tab made all four call `refreshSession()` at once. Supabase
// serialises refreshes behind a Web Locks lock; the queued ones timed out, the
// client stole the lock to recover, and the losers rejected with "Lock broken
// by another request with the 'steal' option" — reported as a frontend error
// and warned about hourly by the Watchdog.
//
// Two rules, both easy to get wrong in the obvious implementation:
//   1. concurrent callers share ONE call;
//   2. it never rejects — a shared promise that rejects lands on whichever
//      caller happened not to await it, which is the unhandled rejection this
//      exists to stop.
import test from 'node:test'
import assert from 'node:assert/strict'
import { singleFlight } from '../src/utils/singleFlight.js'

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('FOUR concurrent callers cause ONE call, and all get its result', async () => {
  // This is the live shape: Deals' four parallel reads all bouncing at once.
  let calls = 0
  const d = deferred()
  const refresh = singleFlight(() => { calls++; return d.promise })

  const waiting = [refresh(), refresh(), refresh(), refresh()]
  await Promise.resolve()                 // let the thens attach
  assert.equal(calls, 1, 'one refresh, not four')

  d.resolve('session')
  assert.deepEqual(await Promise.all(waiting), ['session', 'session', 'session', 'session'])
})

test('every concurrent caller gets the IDENTICAL promise', async () => {
  const d = deferred()
  const refresh = singleFlight(() => d.promise)
  const a = refresh(), b = refresh()
  assert.equal(a, b, 'same object — not two promises that happen to agree')
  d.resolve(1)
  await a
})

test('it DE-DUPLICATES, it does not cache — the next call runs again', async () => {
  // A refresh an hour later must actually refresh. If the slot were never
  // cleared this would return the stale first result forever.
  let calls = 0
  const refresh = singleFlight(async () => ++calls)
  assert.equal(await refresh(), 1)
  assert.equal(await refresh(), 2)
  assert.equal(await refresh(), 3)
  assert.equal(calls, 3)
})

test('IT NEVER REJECTS — a failure resolves to null', async () => {
  // The call sites treat a failed refresh as "carry on, the retry will report
  // the real error". A rejection here would be picked up by whichever caller
  // did not await it, i.e. the exact unhandled rejection this prevents.
  const refresh = singleFlight(async () => { throw new Error('session gone') })
  assert.equal(await refresh(), null)
})

test('a failure is shared by every waiter, and does not wedge the slot', async () => {
  let calls = 0
  const d = deferred()
  const refresh = singleFlight(() => { calls++; return calls === 1 ? d.promise : Promise.resolve('ok') })
  const waiting = [refresh(), refresh(), refresh()]
  d.reject(new Error('nope'))
  assert.deepEqual(await Promise.all(waiting), [null, null, null])
  // The next caller after the failure gets a fresh attempt, not the failure.
  assert.equal(await refresh(), 'ok')
  assert.equal(calls, 2)
})

test('a THROW from fn is caught too, not just a rejected promise', async () => {
  // `fn` is wrapped in Promise.resolve().then(...), so a synchronous throw
  // becomes a rejection rather than escaping the caller.
  const refresh = singleFlight(() => { throw new Error('sync') })
  assert.equal(await refresh(), null)
})

test('arguments reach fn, and the first caller in a burst wins', async () => {
  const seen = []
  const d = deferred()
  const refresh = singleFlight((x) => { seen.push(x); return d.promise })
  const a = refresh('first'), b = refresh('second')
  d.resolve('r')
  await Promise.all([a, b])
  assert.deepEqual(seen, ['first'], 'the second caller joins the first call rather than starting its own')
})

test('callers that arrive AFTER settling start a new call', async () => {
  let calls = 0
  const refresh = singleFlight(async () => ++calls)
  await refresh()
  const [x, y] = await Promise.all([refresh(), refresh()])
  assert.equal(x, 2)
  assert.equal(y, 2, 'those two still share one call between them')
  assert.equal(calls, 2)
})
