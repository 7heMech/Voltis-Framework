# PromiseSettlement

`PromiseSettlement` answers one question with a hard deadline: **did this promise settle within the window?**

```typescript
import { PromiseSettlement } from 'voltis/utilities';

const drained = await PromiseSettlement.settledWithin(server.stop(), 5_000);

if (drained === false)
{
    // The stop is still in flight after 5s — escalate, report, move on.
}
```

It exists because the naive version of this race is a leak factory: a `Promise.race` against a bare `setTimeout` leaves a live timer pinning the event loop whenever the promise wins, and racing a promise that might reject triggers the runtime's unhandled-rejection report unless something observes the failure. `PromiseSettlement` handles both every time — the window timer is always cleared, and what happens to a rejection is an explicit choice between the two methods rather than an accident.

## The two methods

Both take `(promise, timeoutMs)` and resolve `true` when the promise settles inside the window, `false` when the window expires first. They differ in exactly one thing — **what a rejection means to you**:

| Method | A rejection… | Reach for it when |
| --- | --- | --- |
| `settledWithin` | counts as settled (`true`) and is observed by the race | "the wait is over" is all that matters — teardown races, drain deadlines, "did the old thing finish?" |
| `fulfilledWithin` | propagates to you | the failure is yours to handle, never to absorb |

```typescript
import { PromiseSettlement } from 'voltis/utilities';

// Teardown race: success or failure, either way the wait is over.
const settled = await PromiseSettlement.settledWithin(oldConnection.close(), 2_000);

// Bounded wait where a failure must surface as itself:
try
{
    const finished = await PromiseSettlement.fulfilledWithin(exportJob, 30_000);
}
catch (exportError)
{
    // The job's own error, unwrapped.
}
```

Behaviour worth relying on:

- **The promise's value and rejection are untouched — but passing it marks it handled.** Both methods attach their own reactions to observe settlement, which permanently suppresses the runtime's unhandled-rejection report for that promise. The rejection itself is still there for any handlers you attach — so if a failure matters to you, attach your own `.catch`; nothing will report it for you.
- **A rejection landing *after* the window reported `false` stays observed** — no delayed unhandled-rejection report, from either method.
- **The window timer never outlives the call.** It is cleared on every path, so a process relying on a naturally draining event loop (embedded shutdowns, test runners) exits on time.
- **`0` is a legal window**: an already-settled promise still reports `true` (its settlement microtask beats the timer), and an unsettled one reports `false` immediately — a usable "is it already done?" probe.

## Window validation

The window is validated **before** anything else happens — `setTimeout` would otherwise quietly rewrite a bad value into a different wait than the one you wrote:

- `NaN` and negative values would coerce to `0`.
- Values above `PromiseSettlement.MAX_WINDOW_MS` (`2147483647` — the runtime's 32-bit timer ceiling, ~24.9 days) would be clamped to ~1ms, silently inverting a huge wait into an instant one.

All of them throw `InvalidSettlementTimeoutError` (also exported from `voltis/utilities`) naming the received value, so a mistyped timeout is a loud programmer error rather than a wait that lies.

```typescript
import { InvalidSettlementTimeoutError, PromiseSettlement } from 'voltis/utilities';

try
{
    await PromiseSettlement.settledWithin(work, Number.POSITIVE_INFINITY);
}
catch (error)
{
    if (error instanceof InvalidSettlementTimeoutError)
    {
        // "A settlement window must be a finite, non-negative number of
        //  milliseconds no larger than 2147483647 … — received Infinity."
    }
}
```

## Where the framework uses it

- **The HTTP shutdown drain** — waiting out Bun's graceful stop against the drain budget, where a rejected stop must count as "the wait is over" so the force path can take charge.
- **`server:start`'s all-or-nothing teardown** — the bounded SIGTERM-then-SIGKILL waits on a child that failed to become ready.
- **The feature-test harness** — bounded waits on subprocess exit, where a rejection must fail the test loudly (`fulfilledWithin`).

The same shapes appear in userland whenever you wait on something you do not fully control — a client disconnecting, an upstream draining, a worker finishing — and need the wait bounded without leaking timers or rejection reports.

---

## Related

- [Result](./result.md) — the sibling `voltis/utilities` primitive for typed success/failure returns; `PromiseSettlement` bounds *when* an answer arrives, `Result` types *what* it is.
- [ByteSize](./byte-size.md) — another `voltis/utilities` primitive: IEC binary units to plain byte counts for size settings.
- [StringLeafWalker](./string-leaf-walker.md) — the sibling `voltis/utilities` primitive: applies a per-leaf function to every string in a nested structure.
- [BracketKeyExpander](./bracket-key-expander.md) — the sibling `voltis/utilities` primitive: expands flat bracket-notation keys into nested objects / arrays.
- [Graceful shutdown](../system/shutdown.md) — the HTTP drain whose bounded waits this class powers.
- [PrototypeSafeJson](./prototype-safe-json.md) — the sibling boundary guard: prototype-safe JSON parsing and sanitising (own `__proto__` / `constructor.prototype` keys rejected or stripped).
- [PlainDataCodec](./plain-data-codec.md) — the sibling boundary primitive: what counts as plain data on its way into a JSON store and back, the rules job payloads, queued events and session values share.
