# Clock and testing

The DateTime module has one piece of mutable state: the currently bound `Clock`. The framework's readable-as-now operations route through it — log timestamps, the `Date` response header, the times a commit or a query-builder write stamps on a table declared with the `timestamps` option, a domain event's `occurredAt`, `Clock.now()` in your own code, the `now()` helper — so freezing the clock in a test makes every downstream "now" deterministic without touching `Date.now`, `performance.now`, or any process globals.

Some times never come from the bound clock: a time the database computes — a column default such as `timestamptz().default(now())`, or a `now()` from `voltis/database` written into a query — which is the server's clock, and the time inside a UUIDv7 key — from `Identity.uuid()`, or the key a table repository's `make()` fills for a defaulted uuid key — which is the real time. What a commit and a builder write stamp, and when, is on [ORM — Timestamps](../database/orm/timestamps.md) and [Writing — Timestamps and versions](../database/query-builder/writing.md#timestamps-and-versions).

This is the standard test-friendly clock pattern from Java (`java.time.Clock`), .NET (`TimeProvider`), and Symfony (`ClockInterface`), with a static facade for ergonomics and an injectable instance for DI.

---

## At a glance

- `Clock.now()` returns an `Instant` from whichever backend is currently bound.
- `Clock.today(zone?)` returns a `LocalDate`; `Clock.zonedNow(zone?)` returns a `ZonedDateTime`.
- `Clock.freeze(instant)` swaps in a `FrozenClock` — every subsequent `Clock.now()` returns that exact instant.
- `Clock.travel(duration)` advances the frozen instant by the supplied duration.
- `Clock.restore()` swaps back to a fresh `SystemClock`. Pair with `afterEach()` to isolate tests.
- The static `Instant.now()` / `LocalDate.today()` / `ZonedDateTime.now()` deliberately bypass the bound `Clock` — they always read real time. **`Clock.now()` is the testable path.**

---

## A quick tour

```typescript
// Illustrative — assumes issueToken and isExpired, functions of your own
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Clock, Duration, FrozenClock, type IanaTimeZone, Instant, SystemClock } from 'voltis/datetime';

// Production code — works without any setup. The default-clock factory
// is registered when the module loads, so `Clock.now()` is always safe
// to call.
const now = Clock.now();                                       // → Instant
const today = Clock.today();                                   // → LocalDate
const inLondon = Clock.zonedNow('Europe/London' as IanaTimeZone);

// Test code — freeze a deterministic moment, run assertions, restore.
beforeEach(() => Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z')));
afterEach(() => Clock.restore());

test('token is fresh', () => {
    const token = issueToken();
    expect(isExpired(token)).toBe(false);
});

test('token expires after 1 hour', () => {
    const token = issueToken();
    Clock.travel(Duration.ofHours(1));
    expect(isExpired(token)).toBe(true);
});
```

---

## The static facade

`Clock` is an abstract class with no public constructor. Userland never instantiates it directly — instead, you reach for one of three things:

- The **static facade** (`Clock.now()`, `Clock.today()`, `Clock.zonedNow()`) for the common case.
- The **bound instance** via DI (constructor-inject `Clock`) when a service prefers explicit dependencies over global lookups.
- The three concrete backends (`SystemClock`, `FrozenClock`, `OffsetClock`) for binding via `Clock.bind(...)`.

### Reading the current moment

```typescript
import { Clock, type IanaTimeZone } from 'voltis/datetime';

Clock.now();                                                // → Instant
Clock.today();                                              // → LocalDate (default zone)
Clock.today('Europe/London' as IanaTimeZone);               // → LocalDate (explicit zone)
Clock.zonedNow();                                           // → ZonedDateTime (default zone)
Clock.zonedNow('Asia/Tokyo' as IanaTimeZone);               // → ZonedDateTime (explicit zone)
Clock.current();                                            // → Clock (the bound backend)
```

`Clock.today()` and `Clock.zonedNow()` use `config('app.timezone')` when no zone is supplied. If the config key is unset, they throw `DefaultZoneMissingError`.

### Free-function helpers

The same three operations are also available as plain functions for callers who prefer destructured imports:

```typescript
import { clock, now, today } from 'voltis/datetime';

now();              // → Instant — equivalent to Clock.now()
today();            // → LocalDate — equivalent to Clock.today()
clock();            // → Clock — equivalent to Clock.current()
```

These are pure sugar — no caching, no extra indirection. Use whichever style reads better at the call site.

---

## The three backends

`Clock` itself is abstract. The framework ships three concrete subclasses:

| Backend | When to use | Behaviour |
|---|---|---|
| `SystemClock` | Production (and the default in tests until you override) | Reads `Date.now()` on every call. |
| `FrozenClock` | Tests, replay-style debugging | Returns a fixed `Instant` on every call, regardless of wall-clock progression. |
| `OffsetClock` | Tests that need a "clock that runs, but offset" | Wraps another `Clock` and adds a constant `Duration` to every reading. |

### `SystemClock`

The default. Self-registers as the lazy-default factory when the DateTime module loads, so `Clock.now()` always works even before `DateTimeFrameworkModule.register()` has run (the bootstrap window when very early log lines are still being written).

```typescript
import { SystemClock } from 'voltis/datetime';

const clock = new SystemClock();
clock.now();         // → real time, as an Instant
clock.today();       // → today, in config('app.timezone')
clock.zonedNow();    // → wall-clock now, in config('app.timezone')
```

You rarely construct `SystemClock` yourself — `Clock.restore()` does it for you when you want to go back to real time after a frozen test.

### `FrozenClock`

The workhorse for deterministic tests.

```typescript
import { Clock, FrozenClock, Instant } from 'voltis/datetime';

const frozen = new FrozenClock(Instant.fromIso('2024-06-15T12:00:00Z'));
Clock.bind(frozen);

Clock.now();         // → 2024-06-15T12:00:00.000Z (always)
Clock.today();       // → 2024-06-15 (in config zone)
```

`FrozenClock.today(zone)` and `FrozenClock.zonedNow(zone)` correctly project the frozen instant through the requested zone, so a frozen UTC midnight reads as `yesterday` in west-of-UTC zones and `today` everywhere else — handy for testing zone-sensitive logic.

### `OffsetClock`

Wraps another `Clock` and adds a constant offset. Useful for simulating "this service is five minutes behind production" or fast-forwarding the clock by a fixed amount while leaving it running.

```typescript
import { Clock, Duration, OffsetClock, SystemClock } from 'voltis/datetime';

// 'production is 5 minutes ahead of this service' simulation
const skewed = new OffsetClock(new SystemClock(), Duration.ofMinutes(-5));
Clock.bind(skewed);

Clock.now();         // → real time minus 5 minutes
```

`OffsetClock` rejects calendar-bearing offsets (years, months) because the underlying `Instant.plus` doesn't accept them — see [Durations](./durations.md) for the rationale.

---

## The four test idioms

These four method calls cover essentially every test you'll write against time-aware code.

### `Clock.freeze(instant)`

Replace the bound clock with a `FrozenClock` carrying the supplied instant.

```typescript
Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z'));
Clock.now();    // → 2024-01-15T10:00:00.000Z
```

### `Clock.travel(durationOrFields)`

Replace the bound clock with a new `FrozenClock` at `Clock.now().plus(durationOrFields)` — useful inside a test that wants to advance from a previous freeze. Accepts a `Duration` or a plain fields bag, the same shapes as `plus` / `minus`:

```typescript
Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z'));
// ...some assertions at 10:00...
Clock.travel(Duration.ofHours(1));
Clock.now();    // → 2024-01-15T11:00:00.000Z
Clock.travel({ minutes: 30 });
Clock.now();    // → 2024-01-15T11:30:00.000Z
```

Calendar-bearing durations are rejected (same reason `Instant.plus` rejects them). Travel through DST by freezing at the destination directly, or freeze a `ZonedDateTime`'s underlying instant.

### `Clock.restore()`

Replace the bound clock with a fresh `SystemClock`. Always pair with `afterEach()` in test setups so frozen state doesn't leak between tests.

```typescript
afterEach(() => {
    Clock.restore();
});
```

### `Clock.bind(clock)`

For tests that need a custom backend — your own `Clock` subclass, or a specific configuration of `OffsetClock`.

```typescript
import { Clock, Duration, OffsetClock, SystemClock } from 'voltis/datetime';

Clock.bind(new OffsetClock(new SystemClock(), Duration.ofMinutes(15)));
Clock.now();    // → real time + 15 minutes
```

---

## DI integration

`Clock` is registered as a transient framework service. A constructor parameter typed as `Clock` receives the *currently* bound backend at resolve time. The example below is a request-scoped service — see [Static facade vs injected reference](#static-facade-vs-injected-reference) below for why long-lived (singleton) services should avoid this pattern:

```typescript
// modules/Auth/Application/Services/TokenService.ts
import { Clock, Duration, type Instant } from 'voltis/datetime';

export type Token = {
    readonly issuedAt: Instant;
    readonly expiresAt: Instant;
};

export class TokenService
{
    public constructor(private readonly clock: Clock) {}

    public issue(): Token
    {
        return {
            issuedAt: this.clock.now(),
            expiresAt: this.clock.now().plus(Duration.ofMinutes(30)),
        };
    }

    public isExpired(token: Token): boolean
    {
        return this.clock.now().isAfter(token.expiresAt);
    }
}
```

In tests, freezing the clock before resolving the service produces deterministic timestamps inside it:

```typescript
beforeEach(() => Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z')));
afterEach(() => Clock.restore());

test('TokenService produces a token with the bound clock', async () => {
    const service = await container.resolve(TokenService);
    const token = service.issue();

    expect(token.issuedAt.toIso()).toBe('2024-01-15T10:00:00.000Z');
});
```

**Why "transient"?** Because the clock registration is a factory that reads the global slot on every resolve, swapping the binding between resolves changes what new services receive. A singleton would cache the first resolved value forever.

### Static facade vs injected reference

Two valid patterns — the choice is driven by the *consuming service's lifecycle*, not just stylistic preference:

| Pattern | Pros | Cons |
|---|---|---|
| `Clock.now()` (static) | Always reads the current binding, so `Clock.freeze()` in a test takes effect immediately for every later call. Zero boilerplate; works in module-level code with no DI context. | Less explicit about the dependency. |
| Constructor-inject `Clock` | Dependency is visible in the type signature; per-instance testability. | The injected reference is **cached for the lifetime of the consuming service**. A subsequent `Clock.freeze(...)` does *not* update that cached reference — only safe when the service is short-lived enough that re-resolution covers every relevant freeze. |

**The recommendation inverts the obvious framing.** Long-lived services (singletons, application-scoped) should reach for the static facade. A constructor-injected `Clock` cached by a long-lived service holds onto whatever backend was bound at construction time and never picks up subsequent `Clock.freeze(...)` calls — tests that rely on freezing time will quietly produce non-deterministic output. Short-lived services (request-scoped, transient) can constructor-inject safely, because each resolve picks up the current binding and the service is gone before another freeze matters.

When in doubt, call `Clock.now()` statically. The "explicit dependency" advantage of injection is only useful if the dependency stays testable — and for cached references in long-lived services, it doesn't.

---

## The static `now()` / `today()` / `zonedNow()` asymmetry

There is a deliberate split in the API:

| Method | Routes through Clock? | Real time? |
|---|---|---|
| `Clock.now()` | **Yes** | Only when `SystemClock` is bound |
| `Clock.today()` | **Yes** | Only when `SystemClock` is bound |
| `Clock.zonedNow()` | **Yes** | Only when `SystemClock` is bound |
| `Instant.now()` | **No** | Always |
| `LocalDate.today()` | **No** | Always |
| `ZonedDateTime.now()` | **No** | Always |

The static `Instant.now()` (and its `LocalDate` / `ZonedDateTime` siblings) are the *bottom-of-stack* readings. They go straight to the wall clock without consulting the bound `Clock`. They exist because `SystemClock.now()` itself has to call `Instant.now()` to read the system clock — routing through `Clock.now()` would cause infinite recursion.

**Practical rule:** if you want a testable "now" that responds to `Clock.freeze`, call `Clock.now()` (or the `now()` helper). The static `Instant.now()` is for the rare case where you explicitly want real time even mid-test (e.g. a test that compares against a freshly read system clock).

---

## Custom backends

Userland can subclass `Clock` for scenarios the three built-in backends don't cover — a deterministic ticking clock for property-based tests, a network-time-synchronised clock for a distributed test cluster, etc.

```typescript
import { config } from 'voltis/config';
import { Clock, Duration, type IanaTimeZone, Instant, LocalDate, ZonedDateTime } from 'voltis/datetime';

// A clock that advances by a fixed step every call — useful for
// property-based tests that want N distinct moments without
// fighting the system clock.
class TickingClock extends Clock
{
    public static override readonly displayName = 'TickingClock';

    private current: Instant;
    private readonly step: Duration;

    public constructor(start: Instant, step: Duration)
    {
        super();
        this.current = start;
        this.step = step;
    }

    public override now(): Instant
    {
        const reading = this.current;
        this.current = this.current.plus(this.step);
        return reading;
    }

    public override today(zone?: IanaTimeZone): LocalDate
    {
        const resolvedZone = zone ?? config.getOrFail<IanaTimeZone>('app.timezone');
        return this.now().atZone(resolvedZone).date;
    }

    public override zonedNow(zone?: IanaTimeZone): ZonedDateTime
    {
        const resolvedZone = zone ?? config.getOrFail<IanaTimeZone>('app.timezone');
        return this.now().atZone(resolvedZone);
    }
}

Clock.bind(new TickingClock(Instant.fromIso('2024-01-15T10:00:00Z'), Duration.ofMinutes(1)));
Clock.now();    // → 10:00
Clock.now();    // → 10:01
Clock.now();    // → 10:02
```

The only requirement is that the three abstract methods (`now`, `today`, `zonedNow`) are implemented consistently with each other — `today(zone)` must agree with `now().atZone(zone).date`, and `zonedNow(zone)` must agree with `now().atZone(zone)`. Userland subclasses resolve the default zone via `config.getOrFail<IanaTimeZone>('app.timezone')` directly (the framework's internal `resolveDefaultZone()` is not part of the public API).

---

## Common patterns

### Freezing once per file vs once per test

```typescript
// Once per file — when every test in the file starts at the same moment.
beforeAll(() => Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z')));
afterAll(() => Clock.restore());

// Once per test — when each test needs its own starting moment.
beforeEach(() => Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z')));
afterEach(() => Clock.restore());
```

Prefer `beforeEach`/`afterEach` unless you have a specific reason to share state — keeping each test self-isolated catches "the previous test left the clock advanced" bugs immediately.

### Asserting a function returns the bound clock's reading

```typescript
test('comment.createdAt uses Clock.now()', () => {
    const fixed = Instant.fromIso('2024-06-15T12:00:00Z');
    Clock.freeze(fixed);

    const comment = createComment('Hello');

    expect(comment.createdAt.equals(fixed)).toBe(true);
});
```

### Testing the elapsed-time pathway

```typescript
test('session expires exactly 30 minutes after creation', () => {
    Clock.freeze(Instant.fromIso('2024-06-15T12:00:00Z'));
    const session = createSession();

    expect(session.isExpired()).toBe(false);

    Clock.travel(Duration.ofMinutes(29));
    expect(session.isExpired()).toBe(false);

    Clock.travel(Duration.ofMinutes(1));
    expect(session.isExpired()).toBe(true);  // 30 minutes elapsed
});
```

### Testing zone-dependent code

```typescript
test('Clock.today() projects the frozen instant through the configured zone', () => {
    // 02:00Z on the 15th is still the 14th in NY (EDT = UTC-4).
    Clock.freeze(Instant.fromIso('2024-06-15T02:00:00Z'));

    // With APP_TIMEZONE='America/New_York':
    expect(Clock.today().toIso()).toBe('2024-06-14');
});
```

---

## Related

- [The type model](./type-model.md) — for the difference between `Instant.now()` and `Clock.now()`
- [Durations](./durations.md) — for the calendar-vs-time-units split that drives `Clock.travel`
- [Configuration](./configuration.md) — for the default-zone resolution chain
- [Facades & Helpers](../core-concepts/facades-and-helpers.md) — where `Clock` sits in the framework-wide facade story
- [ORM — Timestamps](../database/orm/timestamps.md) — the stamps a commit takes from the bound clock, so a frozen clock fixes them
