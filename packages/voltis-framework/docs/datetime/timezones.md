# Timezones and DST

A `ZonedDateTime` is the only type in the module that's zone-aware. It carries an `Instant` (the moment) and an IANA zone identifier (the calendar context) together, with calendar arithmetic that respects the actual DST rules of the place.

The trickiest part of any zone-aware datetime API is **DST disambiguation** — what happens when you ask for a wall-clock time that exists twice (the fall-back overlap) or doesn't exist at all (the spring-forward gap). Voltis aligns 1:1 with the TC39 Temporal API: four named policies, `'compatible'` by default, predictable behaviour at every boundary.

---

## At a glance

- IANA zones are strings like `'Europe/London'` or `'America/New_York'` — case-sensitive, exactly the strings in the tz database.
- The branded `IanaTimeZone` type prevents stray strings sneaking through type-check.
- `config('app.timezone')` provides the default zone — every `zone?` parameter falls back to it when omitted.
- DST overlaps and gaps are resolved by the `disambiguation` option: `'earlier'`, `'later'`, `'compatible'` (default), or `'reject'`.
- DST transition queries: `zoned.previousTransition()` and `zoned.nextTransition()` return the bracketing offset-change instants, or `null` for zones with no DST.
- Calendar arithmetic on `ZonedDateTime` is DST-aware — `plus({ days: 1 })` preserves the wall-clock hour even when the underlying real-time delta is 23 or 25 hours.

---

## A quick tour

```typescript
import { Clock, type IanaTimeZone, Instant, ZonedDateTime } from 'voltis/datetime';

const LONDON: IanaTimeZone = 'Europe/London' as IanaTimeZone;

// "It's 09:00 in London on Monday morning."
const meeting = ZonedDateTime.of(2024, 6, 17, 9, 0, LONDON);

meeting.zone;                  // → 'Europe/London'
meeting.offset.total('hours'); // → 1                  (1 hour east of UTC — BST in June)
meeting.isDaylightSaving();    // → true

// Adding a day across a DST boundary preserves the wall-clock hour:
const before = ZonedDateTime.of(2024, 3, 30, 9, 0, LONDON);  // 09:00 GMT
const after = before.plus({ days: 1 });                       // 09:00 BST
after.hour;                                                   // → 9 (NOT 10)

// The real-time delta is only 23 hours (DST shift consumed one):
after.instant.toEpochMilliseconds() - before.instant.toEpochMilliseconds();
// → 23 * 60 * 60 * 1000

// Same moment, different zone view — instant preserved:
meeting.withZone('Asia/Tokyo' as IanaTimeZone).hour;   // → 17 (09:00 BST is 17:00 JST)
```

---

## IANA zone identifiers

The DateTime module uses IANA zone names exclusively — `'Europe/London'`, `'America/New_York'`, `'Asia/Tokyo'`, `'UTC'`, `'Pacific/Auckland'`, etc. These come from the time-zone database maintained by IANA (the same one your OS uses) and resolve through a JavaScript-native lookup inside the module.

Zone names are **case-sensitive**. `'Europe/London'` is valid; `'europe/london'` is not. The framework rejects malformed zones with `InvalidZoneError`:

```typescript
import { InvalidZoneError, ZonedDateTime } from 'voltis/datetime';

ZonedDateTime.assertValidZone('Europe/London');    // OK — no throw
ZonedDateTime.assertValidZone('europe/london');    // throws InvalidZoneError
ZonedDateTime.assertValidZone('Bogus/Zone');       // throws InvalidZoneError
```

### The `IanaTimeZone` branded type

Voltis defines `IanaTimeZone` as a TypeScript-only branded string. Every zone-taking API expects this type, so a stray string literal can't sneak through type-check:

```typescript
import { type IanaTimeZone } from 'voltis/datetime';

// The cast at the boundary is intentional — userland has confirmed
// (via assertion, config, or literal) that this is a real zone name.
const LONDON: IanaTimeZone = 'Europe/London' as IanaTimeZone;

// Without the cast, this would be a type error:
//   ZonedDateTime.now('Europe/London');
// Argument of type 'string' is not assignable to parameter of type 'IanaTimeZone'.
```

At runtime the brand is structural — any string passes through. The validation happens when the zone is consumed by the module's internal adapter, and an unknown zone throws `InvalidZoneError`. The brand exists to make the boundary explicit at the type level, not to enforce the constraint at runtime.

---

## The default zone

Methods that take an optional `zone?` parameter fall back to `config('app.timezone')` when no zone is supplied:

```typescript
// app/config/app.ts
export const appConfig = {
    timezone: env<string>('APP_TIMEZONE', 'UTC'),
    // ...
};
```

```typescript
import { Clock, LocalDate } from 'voltis/datetime';

Clock.today();                       // reads config('app.timezone')
LocalDate.today();                   // same default
Clock.zonedNow();                    // same default
ZonedDateTime.now();                 // same default
```

If `config('app.timezone')` is unset (and the env schema provides no default), the resolver throws `DefaultZoneMissingError`. The framework's `env.schema.ts` defaults `APP_TIMEZONE` to `'UTC'`, so this only fires when userland has actively unset the default — never silently.

See [Configuration](./configuration.md) for the full chain and the "no hidden config" rule.

---

## DST disambiguation

When you construct a `ZonedDateTime` from wall-clock fields (year, month, day, hour, minute), the result is *usually* unambiguous — but twice a year, in most zones, a given wall-clock time is either:

- **Overlap (fall-back).** The hour from `01:00 BST` to `02:00 BST` becomes the hour from `01:00 GMT` to `02:00 GMT` on the last Sunday of October. The wall-clock value `01:30` happens **twice** that morning — once as `01:30 BST` (+01:00), once as `01:30 GMT` (+00:00).
- **Gap (spring-forward).** The hour from `01:00 GMT` to `02:00 GMT` is skipped on the last Sunday of March — at the instant the clock would read `01:00`, it jumps straight to `02:00 BST`. The wall-clock value `01:30` **does not exist** that morning.

`ZonedDateTime.of` and `LocalDateTime.atZone` accept a `{ disambiguation }` option to control what happens at these boundaries. The four values match TC39 Temporal exactly:

| Policy | Overlap (time exists twice) | Gap (time doesn't exist) |
|---|---|---|
| `'earlier'` | First occurrence (earlier offset). | Last valid time before the gap. |
| `'later'` | Second occurrence (later offset). | First valid time after the gap. |
| `'compatible'` *(default)* | First occurrence (matches `'earlier'`). | First valid time after the gap (matches `'later'`). |
| `'reject'` | Throws `AmbiguousLocalTimeError`. | Throws `SkippedLocalTimeError`. |

### Worked example — fall-back overlap

```typescript
import { type IanaTimeZone, ZonedDateTime } from 'voltis/datetime';

const LONDON: IanaTimeZone = 'Europe/London' as IanaTimeZone;

// 2024-10-27 — UK fall-back day. 01:30 happens twice.

const compatible = ZonedDateTime.of(2024, 10, 27, 1, 30, LONDON);
// → first occurrence (BST, +01:00) — the 'compatible' default

const earlier = ZonedDateTime.of(2024, 10, 27, 1, 30, LONDON, { disambiguation: 'earlier' });
// → first occurrence (BST, +01:00)

const later = ZonedDateTime.of(2024, 10, 27, 1, 30, LONDON, { disambiguation: 'later' });
// → second occurrence (GMT, +00:00)

later.instant.toEpochMilliseconds() - earlier.instant.toEpochMilliseconds();
// → 3_600_000 (the two instances are exactly 1 hour apart)

// 'reject' surfaces the ambiguity as a typed error:
ZonedDateTime.of(2024, 10, 27, 1, 30, LONDON, { disambiguation: 'reject' });
// → throws AmbiguousLocalTimeError
```

### Worked example — spring-forward gap

```typescript
// 2024-03-31 — UK spring-forward day. 01:30 does not exist.

const compatible = ZonedDateTime.of(2024, 3, 31, 1, 30, LONDON);
// → 02:30 BST (first valid time after the gap)

const earlier = ZonedDateTime.of(2024, 3, 31, 1, 30, LONDON, { disambiguation: 'earlier' });
// → 00:30 GMT (last valid time before the gap)

const later = ZonedDateTime.of(2024, 3, 31, 1, 30, LONDON, { disambiguation: 'later' });
// → 02:30 BST (first valid time after the gap)

// 'reject' throws SkippedLocalTimeError:
ZonedDateTime.of(2024, 3, 31, 1, 30, LONDON, { disambiguation: 'reject' });
// → throws SkippedLocalTimeError
```

### Choosing a disambiguation policy

| Use case | Policy |
|---|---|
| Calendar app, meeting scheduler, default UI | `'compatible'` (the framework default) |
| Audit log that must surface DST anomalies | `'reject'` — catch the throw and log the conflict |
| A scheduled job, such as one daily at 01:30 | None to choose: the queue's scheduler runs a time the clocks skip once, later by the length of the gap, and a time the clocks repeat once, the first time it comes ([Scheduling](../queue/scheduling.md)) |
| Migration path from a system that always picked one side | `'earlier'` or `'later'` as appropriate, until callers explicitly choose |

The `'compatible'` default mirrors Java `java.time` and TC39 Temporal — picking the same behaviour as those ecosystems keeps user expectations aligned across languages.

### Non-standard DST sizes

Most zones shift by exactly one hour, but a few don't. Australia/Lord_Howe shifts by **30 minutes** (the only IANA zone with a sub-hour DST). The framework handles this correctly — every disambiguation policy works on the actual offset delta for the specific zone, not a hardcoded 1-hour assumption:

```typescript
const LORD_HOWE = 'Australia/Lord_Howe' as IanaTimeZone;

// 2024-04-07 02:30 fall-back overlap in Lord Howe — 30-minute shift.

const earlier = ZonedDateTime.of(2024, 4, 7, 2, 0, LORD_HOWE, { disambiguation: 'earlier' });
const later   = ZonedDateTime.of(2024, 4, 7, 2, 0, LORD_HOWE, { disambiguation: 'later' });

later.instant.toEpochMilliseconds() - earlier.instant.toEpochMilliseconds();
// → 1_800_000 (30 minutes — not 1 hour)
```

---

## DST-aware arithmetic

`ZonedDateTime.plus(...)` distinguishes between **calendar** arithmetic (years, months, weeks, days) and **time** arithmetic (hours, minutes, seconds, milliseconds). The two operate on different axes:

- **Calendar arithmetic** walks the calendar in the zone — it preserves the wall-clock hour across DST boundaries.
- **Time arithmetic** adds a fixed number of milliseconds to the underlying instant — it ignores the zone entirely.

### Calendar arithmetic

```typescript
const before = ZonedDateTime.of(2024, 3, 30, 12, 0, LONDON);  // 12:00 GMT
const after = before.plus({ days: 1 });

after.day;                          // → 31
after.hour;                         // → 12  ← wall-clock hour preserved
after.offset.total('hours');        // → 1   ← now BST (1 hour east of UTC)

// Underlying real-time delta is only 23 hours:
after.instant.toEpochMilliseconds() - before.instant.toEpochMilliseconds();
// → 23 * 60 * 60 * 1000
```

```typescript
// Adding 1 day across the fall-back boundary moves the instant 25 hours.
const before = ZonedDateTime.of(2024, 10, 26, 12, 0, LONDON);  // 12:00 BST
const after = before.plus({ days: 1 });

after.day;                          // → 27
after.hour;                         // → 12  ← wall-clock preserved
after.offset.total('hours');        // → 0   ← back to GMT (UTC)

// 25-hour real-time delta:
after.instant.toEpochMilliseconds() - before.instant.toEpochMilliseconds();
// → 25 * 60 * 60 * 1000
```

### Time arithmetic

```typescript
const before = ZonedDateTime.of(2024, 3, 30, 12, 0, LONDON);  // 12:00 GMT
const after = before.plus({ hours: 24 });                      // exactly 24 real-time hours later

after.day;       // → 31
after.hour;      // → 13  ← NOT 12 — the DST jump consumed an hour
```

This is the documented difference between the two arithmetic forms. Choose `{ days: 1 }` when you want "the same wall-clock time tomorrow"; choose `{ hours: 24 }` when you want "exactly 24 hours of elapsed time from now".

A duration that mixes both kinds is applied in order — calendar units first (walking the calendar), then time units (adding fixed milliseconds):

```typescript
ZonedDateTime.of(2024, 3, 30, 12, 0, LONDON).plus({ days: 1, hours: 2 });
// 1. days: 1 → 2024-03-31 12:00 BST (calendar shift, wall-clock preserved)
// 2. hours: 2 → 2024-03-31 14:00 BST (fixed time shift)
```

---

## Transition queries

`ZonedDateTime.previousTransition()` and `.nextTransition()` return the bracketing DST-transition instants for the zone. Both return `null` for zones with no DST.

```typescript
const summer = ZonedDateTime.of(2024, 6, 15, 12, 0, LONDON);

summer.previousTransition()?.toIso();    // → '2024-03-31T01:00:00.000Z' (BST start)
summer.nextTransition()?.toIso();        // → '2024-10-27T01:00:00.000Z' (BST end)

// UTC has no DST — both queries return null:
const utcMoment = ZonedDateTime.of(2024, 6, 15, 12, 0, 'UTC' as IanaTimeZone);
utcMoment.previousTransition();   // → null
utcMoment.nextTransition();       // → null
```

These are useful when scheduling jobs that need to know "the next time the offset will change in this zone" — for example, alerting users that a scheduled meeting in a foreign zone will shift relative to their own wall-clock time at the upcoming transition.

---

## Equality across zones

Two `ZonedDateTime` values can refer to the same instant in different zones — `09:00 BST` in London is the same moment as `17:00 JST` in Tokyo. The framework provides two equality methods:

```typescript
const inLondon = ZonedDateTime.of(2024, 6, 15, 9, 0, LONDON);
const inTokyo  = inLondon.withZone('Asia/Tokyo' as IanaTimeZone);

inLondon.equals(inTokyo);          // → true  (same underlying instant)
inLondon.equalsZoned(inTokyo);     // → false (different zones)

// `compareTo` operates on the instant axis — the two sort equal:
inLondon.compareTo(inTokyo);       // → 0
```

Use `equals` when you only care about "did this happen at the same moment?". Use `equalsZoned` when the zone is part of the identity (a persistence layer that stores both the instant and the zone the event was scheduled in).

---

## Common patterns

### "When does the meeting happen in the user's zone?"

```typescript
const meetingInLondon = ZonedDateTime.of(2024, 6, 15, 9, 0, LONDON);
const userZone = 'America/New_York' as IanaTimeZone;

const inUserZone = meetingInLondon.withZone(userZone);
inUserZone.toIso();   // → '2024-06-15T04:00:00.000-04:00'
```

### "Is this user's locale in DST right now?"

```typescript
const userZone = 'Europe/Paris' as IanaTimeZone;
const inDst = Clock.zonedNow(userZone).isDaylightSaving();
```

### "Reject ambiguous meeting times"

```typescript
function scheduleMeeting(year: number, month: number, day: number, hour: number, minute: number, zone: IanaTimeZone)
{
    try
    {
        return ZonedDateTime.of(year, month, day, hour, minute, zone, { disambiguation: 'reject' });
    }
    catch (error)
    {
        if (error instanceof AmbiguousLocalTimeError)
        {
            throw new Error(`This time is ambiguous in ${zone} — DST overlap. Pick a different time or specify whether you mean the earlier or later instance.`);
        }
        if (error instanceof SkippedLocalTimeError)
        {
            throw new Error(`This time doesn't exist in ${zone} — DST gap. The clock skipped from ${error.localTimeIso}.`);
        }
        throw error;
    }
}
```

### "When does the next DST transition happen for this user?"

```typescript
const inZone = Clock.zonedNow(userZone);
const nextShift = inZone.nextTransition();

if (nextShift !== null)
{
    log.info(`Next DST transition in ${userZone}`, { at: nextShift });
}
```

---

## See also

- [The type model](./type-model.md) — for when to reach for `ZonedDateTime` vs `Instant` or `LocalDate`
- [Configuration](./configuration.md) — for `config('app.timezone')` and the default-zone resolution chain
- [Clock and testing](./clock-and-testing.md) — for freezing instants that fall on DST boundaries
- [Formatting](./formatting.md) — for `toIso()` / `toIsoExtended()` and the `[Zone]` bracket suffix
- [Scheduling](../queue/scheduling.md) — for the zone a scheduled job is read in, and how its runs fall on a day the clocks change
