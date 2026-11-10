# DateTime

Voltis ships a first-party DateTime module that owns every time and date primitive the framework uses. Every value you touch is a Voltis class with a stable, immutable API designed to align with Java `java.time` and TC39 Temporal — the underlying implementation is an internal detail the public surface never exposes.

The module is the single source of truth for time across the framework: the validation layer's date / time / instant / duration validators, the logger's record timestamp, the times a commit or a query-builder write stamps on a table declared with the `timestamps` option, a domain event's `occurredAt`, and any application code that asks "what time is it now?". The queue's scheduler reads it too, as the time it judges each scheduled run against. The exceptions are on [Clock and testing](./clock-and-testing.md): a time the database computes, such as a column default, and the time inside a UUIDv7 key.

---

## At a glance

- Six immutable value types: `Instant`, `LocalDate`, `LocalTime`, `LocalDateTime`, `ZonedDateTime`, `Duration` — each represents one specific concept, never overloaded.
- One injectable `Clock` for "now" — production reads the system clock; tests `freeze` / `travel` / `restore` deterministically without touching globals.
- Strict ISO 8601 on the wire. `Instant.toIso()` is always UTC with `Z`; `LocalDate` round-trips through `yyyy-MM-dd`; durations through `P1DT2H` etc.
- Timezone-aware with explicit DST disambiguation — `'compatible'` by default, `'reject'` to throw on ambiguous local times.
- Validators for every type — `v.instant()`, `v.localDate()`, `v.localTime()`, `v.localDateTime()`, `v.zonedDateTime()`, `v.duration()`.
- Configured by two visible userland files: `config/app.ts` (default `timezone` + `locale`) and `config/datetime.ts` (`iso.precision`, `weekStart`).
- The internal implementation is fully encapsulated — no third-party date types leak across the public API.

---

## A quick tour

```typescript
import { Clock, Duration, type IanaTimeZone, Instant, LocalDate, ZonedDateTime } from 'voltis/datetime';

// "When did this happen, globally?" — Instant is a UTC point on the
// timeline with no calendar fields. Use it for timestamps,
// audit trails, anything that needs an unambiguous moment.
const startedAt = Clock.now();                              // → Instant
const expiresAt = startedAt.plus(Duration.ofHours(24));     // → Instant

// "What day is it?" — LocalDate is a calendar date with no time and
// no zone. Use it for birthdays, invoice dates, anything where a
// "midnight in some zone" representation would lie.
const today = Clock.today();                                // → LocalDate
const tomorrow = today.plusDays(1);
const isThisWeekend = today.isWeekend();

// "What's the wall clock right now in London?" — ZonedDateTime
// carries an instant and an IANA zone together. Calendar arithmetic
// on it is DST-aware.
const inLondon = Clock.zonedNow('Europe/London' as IanaTimeZone);
const tomorrowInLondon = inLondon.plus({ days: 1 });        // honours DST

// Cross-field comparison in validation:
import { RequestValidation, v } from 'voltis/validation';

class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            startsAt: v.instant().required(),
            endsAt:   v.instant().required().after(v.ref('startsAt')),
        });
    }
}
```

Output of `startedAt.toIso()` looks like `2026-05-16T12:00:00.000Z`. Output of `today.toIso()` looks like `2026-05-16`. Output of `inLondon.toIsoExtended()` looks like `2026-05-16T13:00:00.000+01:00[Europe/London]`.

---

## The six types

Each type represents exactly one concept. Choosing the right one is the most important decision you make with this module — pick deliberately, never default to a richer type than you need.

| Type | Carries | When to use | Wire form |
|---|---|---|---|
| `Instant` | UTC epoch milliseconds | A moment on the global timeline — timestamps, audit logs, "when did this happen". | `2024-05-09T12:00:00.000Z` |
| `LocalDate` | year, month, day | A calendar date with no time — birthdays, invoice dates, due dates. | `2024-05-09` |
| `LocalTime` | hour, minute, second, millisecond | A time of day with no date — opening hours, alarm times. | `09:00:00.000` |
| `LocalDateTime` | date + time, no zone | A floating wall-clock value to be interpreted later — usually an intermediate. | `2024-05-09T09:00:00.000` |
| `ZonedDateTime` | instant + IANA zone | A specific moment that must preserve its origin zone for display — calendar invites where "09:00 London" must still render as "09:00 London" when opened in Tokyo (not auto-converted to "17:00 Tokyo"). | `2024-05-09T09:00:00.000+01:00[Europe/London]` |
| `Duration` | structural quantity of time (years/months/.../milliseconds) | An amount of elapsed time — session timeouts, recurrence intervals. | `P1DT2H30M` |

Read [The type model](./type-model.md) for the decision rules in full.

---

## Clock — the testable "now"

Every reading of the current moment in the framework routes through the bound `Clock`. Production uses `SystemClock` (reads `Date.now()`); tests bind `FrozenClock` or `OffsetClock` and read deterministically.

```typescript
// Illustrative — assumes myService and token, your own
import { expect } from 'bun:test';
import { Clock, Duration, Instant } from 'voltis/datetime';

// Production code, anywhere:
const tokenIssuedAt = Clock.now();

// Test setup, deterministic without globals or sinon:
Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z'));
expect(myService.isExpired(token)).toBe(false);

Clock.travel(Duration.ofHours(1));
expect(myService.isExpired(token)).toBe(true);

Clock.restore();
```

`Clock` works as a static facade (`Clock.now()`) and as an injectable dependency (`constructor(private clock: Clock)`). See [Clock and testing](./clock-and-testing.md).

---

## Configuration

Two userland files drive the module's defaults:

```typescript
// config/app.ts — declared in env.schema.ts, populated from .env
import { env } from 'voltis/config';

export const appConfig = {
    timezone: env<string>('APP_TIMEZONE', 'UTC'),    // IANA zone
    locale:   env<string>('APP_LOCALE',   'en-GB'),  // BCP-47 locale for .format()
};
```

```typescript
// config/datetime.ts — DateTime-specific tunables
import { IsoPrecision, Weekday } from 'voltis/datetime';

export const datetimeConfig = {
    iso: { precision: IsoPrecision.Milliseconds }, // 'seconds' | 'milliseconds'
    weekStart: Weekday.Monday,                     // affects startOfWeek / endOfWeek
} as const;
```

Voltis follows a **no hidden config** rule: every tunable lives in a visible userland file. A missing `datetime.*` key throws `DateTimeConfigMissingError` at boot rather than silently defaulting (a missing `app.timezone` throws `DefaultZoneMissingError` lazily the first time the default-zone resolver runs). See [Configuration](./configuration.md).

---

## Why a dedicated module rather than `Date`?

JavaScript's native `Date` conflates three different ideas (an instant, a wall-clock value, and a calendar date) into one mutable value that is timezone-confused by design. Userland code that uses `Date` directly inevitably ends up with bugs like:

- "The cron fires at 09:00 local — except in March and October when DST shifts."
- "Birthdays are off by one day for users in negative offsets."
- "The token expiry comparison works locally and fails in CI because the runner is in UTC."

The DateTime module solves these by making the user pick the right type for the question they're answering. An `Instant` has no calendar fields, so "the cron fires when?" has no ambiguous answer. A `LocalDate` has no zone, so "what's the birthday?" can't be off by one. A `ZonedDateTime` knows it's in `Europe/London`, so DST is handled by construction.

The internal implementation is intentionally hidden behind a single adapter seam inside the module. Userland only ever sees the Voltis types, so the heavy lifting (calendar arithmetic, the IANA zone database, format tokens) can evolve without affecting the public API.

---

## Reading order

1. **[The type model](./type-model.md)** — decision rules for picking between the six types, with worked examples for the common cases (timestamps, birthdays, scheduled events, durations).
2. **[Clock and testing](./clock-and-testing.md)** — the static facade, the three backends (`SystemClock`, `FrozenClock`, `OffsetClock`), DI integration, and the freeze / travel / restore test idioms.
3. **[Timezones and DST](./timezones.md)** — IANA zone identifiers, the configured default zone, the four disambiguation policies (`compatible`, `earlier`, `later`, `reject`), and transition queries.
4. **[Durations](./durations.md)** — construction, arithmetic, fixed-length vs calendar-aware totals, and the structural-equality vs length-equality distinction.
5. **[Formatting](./formatting.md)** — `toIso()` precision options, format tokens for `.format(token)`, locale handling, and `toHumanRelative()` for "5 minutes ago" style phrasing.
6. **[HTTP-date headers](./http-dates.md)** — the RFC 7231 §7.1.1.1 wire format used by `Date`, `Last-Modified`, `If-Modified-Since`, `Expires`, and cookie `Expires=`. Three `Instant` methods (`fromHttpDate`, `tryFromHttpDate`, `toHttpDate`), strict overflow validation, and why a dedicated parser exists rather than `new Date(string)`.
7. **[Validation integration](./validation.md)** — the six datetime validators, the `format` and `precision` options, and cross-field rules like `.after(v.ref('startsAt'))`.
8. **[Configuration](./configuration.md)** — what each config key controls, how the module reads them, and the "no hidden config" rule.

---

## Related

- [Validation overview](../validation/index.md) — for the bigger picture of how datetime validators fit into form requests
- [HTTP headers](../core-concepts/http/headers.md) — `request.tryDateHeader(name)` and the auto-stamped `Date` response header consume the HTTP-date parser
- [Logging](../logging/index.md) — `LogRecord.timestamp` is an `Instant`, so test-frozen clocks produce deterministic log timestamps
- [Result](../utilities/result.md) — every parser has a `tryX` variant returning `Result<X, ...Error>`
- [Configuration](../config/index.md) — for the broader story on `env()` / `config()` / module config files
