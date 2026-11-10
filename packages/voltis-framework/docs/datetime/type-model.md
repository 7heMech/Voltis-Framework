# The type model

The DateTime module exposes six immutable value types. Each one represents exactly one concept — picking the right one for the question you're answering is the most important decision you make with this module.

Most date-handling bugs in JavaScript codebases come from using `Date` for a value that isn't really a moment in time. A user's birthday isn't a moment — it's a calendar date. A meeting's start isn't a moment in UTC — it's `09:00` local time in some specific zone. Using the right type makes those bugs structurally impossible.

---

## Decision rules

Answer this question for the value you're modelling: **what does it mean to ask "what time is this, exactly?"**

| If the value is… | Use |
|---|---|
| …a specific moment on the global UTC timeline (a database `created_at`, an audit-log timestamp, a JWT `iat` claim) | **`Instant`** |
| …a calendar date with no time and no zone (a birthday, an invoice date, a deadline-by-end-of-day) | **`LocalDate`** |
| …a time of day with no date (opening hours, an alarm, a recurring "at 09:00") | **`LocalTime`** |
| …a wall-clock value (date + time) that will be interpreted later, often by combining it with a zone | **`LocalDateTime`** |
| …a specific moment that must preserve its origin zone for display (a calendar invite scheduled for 09:00 London that must still read "09:00 London" when opened in Tokyo; a one-off event in a specific city where DST and calendar arithmetic against that zone matter) | **`ZonedDateTime`** |
| …an amount of elapsed time (a session timeout, a recurrence interval, the difference between two instants) | **`Duration`** |

If you can't tell which one fits, the question is usually "is there a zone involved?":

- No zone, no time → `LocalDate`
- No zone, time matters → `LocalTime` or `LocalDateTime`
- Zone matters → `ZonedDateTime`
- Zone is irrelevant because it's UTC by definition → `Instant`

---

## `Instant` — a moment on the global UTC timeline

`Instant` stores epoch milliseconds and nothing else. It has no year, no month, no hour — those fields require a zone to mean anything, and an instant doesn't have one. To read calendar fields, convert to a `ZonedDateTime` via `instant.atZone(zone)`.

> **Planned: microsecond precision.** `Instant`, `LocalDateTime` and `LocalTime` carry **milliseconds** in this release; a fraction with more digits is truncated on parse. This is a known, temporary limitation, and a later release lifts all three to microseconds without changing their API. It matters most beside a database: Postgres stores timestamps at microsecond precision, so a value the *server* generated reads back truncated — declare temporal columns at precision 3 until the primitives catch up. The Database module's [Temporal precision](../database/values-and-types.md#temporal-precision-declare-columns-at-precision-3) section explains the rule and what it protects.

```typescript
import { type IanaTimeZone, Instant } from 'voltis/datetime';

const now      = Instant.now();                                // → Instant
const epoch    = Instant.fromEpochMilliseconds(1_718_452_800_000);
const fromIso  = Instant.fromIso('2024-06-15T12:00:00.000Z');
const fromDate = Instant.fromDate(new Date());                 // legacy interop only

// No calendar accessors — these would need a zone.
// instant.year  ← does not exist
// instant.hour  ← does not exist

now.toEpochMilliseconds();                       // → 1_718_452_800_000
now.toIso();                                     // → '2024-06-15T12:00:00.000Z'
now.atZone('Europe/London' as IanaTimeZone);     // → ZonedDateTime
```

Use `Instant` for any value that's UTC-anchored by definition — database timestamps, log records, JWT issued-at / expires-at, distributed-event timestamps. The wire format is always ISO 8601 in UTC with `Z`.

The Result-returning variant for parsing is `Instant.tryFromIso(s)`, which returns `Result<Instant, InvalidIsoStringError>` instead of throwing.

### The range an `Instant` holds

An `Instant` lies between `Instant.EARLIEST` (`-271821-04-20T00:00:00Z`) and `Instant.LATEST` (`+275760-09-13T00:00:00Z`), the range of a JavaScript `Date`, so every `Instant` can be written as ISO 8601 and handed to a `Date`. Building one outside it fails loud, wherever it is built:

- `fromEpochMilliseconds()`, `fromEpochSeconds()`, `plus()` and `minus()` throw `RangeError`, naming the range;
- `tryFromIso()` returns `InvalidIsoStringError`, and `fromIso()` throws it, for a time past either end, its offset included.

```typescript
import { Duration, Instant } from 'voltis/datetime';

Instant.LATEST.toIso();                            // → '+275760-09-13T00:00:00.000Z'
Instant.LATEST.plus(Duration.ofMilliseconds(1));   // throws RangeError
Instant.tryFromIso('300000-01-01T00:00:00Z');      // → Result.error(InvalidIsoStringError)
```

A year past 9999 is written in ISO 8601's expanded form, with a sign and six digits (`+010000-01-01T00:00:00.000Z`), and either that form or an unsigned year (`10000-01-01T…`) parses.

An `Instant` near an end can still be out of reach in a zone: read in a zone ahead of UTC, `Instant.LATEST`'s wall-clock time there lies past the range, so `atZone()` throws `RangeError` rather than a time it cannot hold. An unknown zone is still `InvalidZoneError`.

---

## `LocalDate` — a calendar date with no time, no zone

`LocalDate` stores year, month, and day as integers. It's the right type whenever "midnight in some zone" would be a lie — a birthday is on the day, not at a specific second.

```typescript
import { LocalDate, Weekday } from 'voltis/datetime';

const birthday = LocalDate.of(1995, 6, 15);    // → LocalDate
const today    = LocalDate.today();             // bound clock, default zone
const parsed   = LocalDate.parse('2024-12-31'); // throws on malformed input

birthday.year;         // → 1995
birthday.month;        // → 6
birthday.day;          // → 15
birthday.dayOfWeek;    // → Weekday.Thursday
birthday.isLeapYear(); // → false
birthday.isWeekend();  // → false

// Calendar arithmetic with day-clamping at month boundaries:
LocalDate.of(2024, 1, 31).plusMonths(1).toIso();  // → '2024-02-29' (leap year)
LocalDate.of(2023, 1, 31).plusMonths(1).toIso();  // → '2023-02-28' (clamped)

// Range helpers:
today.startOfMonth();
today.endOfMonth();
today.startOfWeek({ weekStart: Weekday.Monday });
```

The wire format is the strict `yyyy-MM-dd` form. Voltis does not accept basic-format dates (`20240509`), ordinal dates (`2024-130`), or week dates (`2024-W21-3`) — exactly one canonical wire shape per type means parsers and serialisers are exact inverses.

### The dates a `LocalDate` holds

A `LocalDate` lies between `LocalDate.MIN` (`-271821-04-20`) and `LocalDate.MAX` (`275760-09-13`), the dates of the earliest and latest `Instant`, so a date's start of day in UTC is always an `Instant`. A year before 1 is written with a minus sign (`-0005-01-01`), and one past 9999 with five or more digits (`10000-01-01`). Past either end:

- `LocalDate.of()` and every arithmetic method (`plusDays()`, `plusMonths()`, `plus()`, `endOfMonth()` and the rest) throw `RangeError`, an arithmetic one naming the step and the date it started from;
- `LocalDate.tryParse()` returns `InvalidIsoStringError`, and `parse()` throws it.

A `LocalDateTime` is built on a `LocalDate`, so it holds the same dates.

```typescript
import { LocalDate } from 'voltis/datetime';

LocalDate.MAX.toIso();               // → '275760-09-13'
LocalDate.MAX.plusDays(1);           // throws RangeError
LocalDate.tryParse('275760-09-14');  // → Result.error(InvalidIsoStringError)
```

---

## `LocalTime` — a time of day with no date, no zone

`LocalTime` stores hour, minute, second, and millisecond. Useful for opening hours, alarm times, recurring "at 09:00" patterns — anything where the date is irrelevant.

```typescript
import { LocalTime } from 'voltis/datetime';

const opening = LocalTime.of(9, 0);              // → 09:00:00.000
const closing = LocalTime.of(17, 30);            // → 17:30:00.000
const noon    = LocalTime.NOON;                  // → 12:00:00.000

closing.isAfter(opening);                        // → true
closing.toMillisecondOfDay();                    // → 63_000_000

// Arithmetic that may overflow past midnight returns a daysCarried
// integer so the caller (often a LocalDateTime composer) can advance
// the date accordingly:
const late = LocalTime.of(23, 0);
const result = late.plusHours(5);                // → { time: 04:00, daysCarried: 1 }
```

The `daysCarried` shape is unique to `LocalTime` — it acknowledges that a bare time-of-day has no idea of dates, so the carry is surfaced to the caller rather than dropped.

---

## `LocalDateTime` — a wall-clock value with no zone

`LocalDateTime` is a date and a time bundled together. It's almost always a *step* in computing something else — you take user input that doesn't carry an explicit zone, hold it as a `LocalDateTime`, then apply a zone via `atZone(zone)` to get a `ZonedDateTime`.

```typescript
import { type IanaTimeZone, LocalDate, LocalDateTime, LocalTime } from 'voltis/datetime';

// Construct positionally or by combining halves:
const moment      = LocalDateTime.of(2024, 6, 15, 14, 30);
const fromHalves  = LocalDateTime.combine(LocalDate.of(2024, 6, 15), LocalTime.of(14, 30));
const fromIso     = LocalDateTime.parse('2024-06-15T14:30:00');

// Arithmetic spans both halves — overflow from the time portion
// rolls into the date portion automatically:
moment.plus({ hours: 5 });   // → 2024-06-15T19:30
moment.plus({ days: 1 });    // → 2024-06-16T14:30
moment.plus({ hours: 25 });  // → 2024-06-16T15:30

// Promote to a ZonedDateTime when you know the zone:
moment.atZone('Europe/London' as IanaTimeZone);
```

If you find yourself with a `LocalDateTime` at the *end* of a computation rather than the middle, you've probably picked the wrong type — either `Instant` (for a UTC moment) or `ZonedDateTime` (for a moment in a specific zone) is usually what you want.

---

## `ZonedDateTime` — a moment in a specific IANA zone

`ZonedDateTime` carries an `Instant` and an IANA zone together. It's the only type that knows about DST and the only one where calendar arithmetic respects the actual rules of a specific place.

```typescript
import { type IanaTimeZone, ZonedDateTime } from 'voltis/datetime';

const LONDON = 'Europe/London' as IanaTimeZone;

const meeting = ZonedDateTime.of(2024, 6, 15, 9, 0, LONDON);  // 09:00 BST
meeting.zone;                  // → 'Europe/London'
meeting.offset.total('hours'); // → 1     (1 hour east of UTC — BST)
meeting.isDaylightSaving();    // → true
meeting.year;                  // → 2024
meeting.hour;                  // → 9

// Calendar arithmetic is DST-aware: adding 1 day preserves the
// wall-clock hour but moves the underlying instant by 23 or 25
// real hours when crossing a DST boundary.
const before = ZonedDateTime.of(2024, 3, 30, 12, 0, LONDON);
const after  = before.plus({ days: 1 });
after.hour;                                                            // → 12 (wall-clock preserved)
after.instant.toEpochMilliseconds() - before.instant.toEpochMilliseconds();
                                                                       // → 82_800_000 (23 hours real time)

// Convert between zones — same instant, different view:
const inTokyo = meeting.withZone('Asia/Tokyo' as IanaTimeZone);
inTokyo.hour;                  // → 17 (same instant as 09:00 BST)
```

Use `ZonedDateTime` when a specific moment must preserve its origin zone for display — calendar invites, one-off meetings whose 09:00-London-ness must survive being opened in a different zone, events whose calendar arithmetic against the origin zone matters. **Not** for recurring patterns like "every day at 09:00" — those have no date and no zone, so `LocalTime` is the right type; the zone (if any) is configuration, not data. See [Timezones and DST](./timezones.md) for the full disambiguation story.

---

## `Duration` — an amount of elapsed time

`Duration` is the only type that's not a point in time. It's a length, expressed in any combination of years, months, weeks, days, hours, minutes, seconds, and milliseconds.

```typescript
// Illustrative — assumes startInZone, a ZonedDateTime
import { Clock, Duration, Instant } from 'voltis/datetime';

const fiveMinutes = Duration.ofMinutes(5);
const oneDay      = Duration.ofDays(1);
const oneMonth    = Duration.ofMonths(1);
const compound    = Duration.of({ days: 1, hours: 2, minutes: 30 });

// Apply to an Instant for time arithmetic (fixed-length only):
const session = Clock.now().plus(fiveMinutes);

// Calendar-bearing durations are rejected on Instant — they have no
// fixed length without a zone context. Apply via ZonedDateTime
// instead:
const expires = startInZone.plus(oneMonth);

// Compute a duration between two instants:
const elapsed = Duration.between(Instant.fromIso('...'), Instant.now());
```

The crucial distinction: **`Duration` carries structural fields**, not a normalised total. `Duration.ofWeeks(1).days === 0` because the weeks field was set, not the days field. Use `.total(unit)` to read the elapsed-time equivalent in any single unit. See [Durations](./durations.md) for the full story.

---

## What about JavaScript `Date`?

The native `Date` is intentionally not part of the type model. It's mutable, timezone-confused, and conflates the three concepts that `Instant` / `LocalDate` / `ZonedDateTime` keep distinct.

For interop with code that still uses `Date`, the module exposes two escape hatches:

- `Instant.fromDate(date)` — construct an `Instant` from a native `Date` instance.
- `instant.toDate()` — produce a native `Date` carrying the underlying epoch instant.

These are explicitly *escape hatches* — userland should reach for them at the boundary of legacy code, not as a general pattern. The framework's own time values are the DateTime types: a `timestamptz`, `timestamp`, `date` or `time` column reads back as an `Instant`, `LocalDateTime`, `LocalDate` or `LocalTime`, never a `Date`, though a `Date` is still accepted where a query takes a value, for interop (see [Database — Values and types](../database/values-and-types.md)).

---

## Worked examples

### "Store the time a comment was posted"

A single moment on the global timeline — `Instant`. Persist `toIso()` (UTC, milliseconds), read back with `Instant.fromIso(...)`.

### "A user's birthday"

A calendar date — `LocalDate`. Never `Instant` (off-by-one in negative offsets), never `ZonedDateTime` (which zone?).

### "A meeting at 09:00 London time, recurring weekly"

A wall-clock value in a specific zone — `ZonedDateTime`. The DST-aware `plus({ weeks: 1 })` keeps it at 09:00 local even when the underlying instant shifts by an hour at the BST boundary.

### "An access token that expires after 30 minutes"

An issue moment (`Instant`) plus a `Duration`. Store both, or compute the expiry instant once at issue time.

### "Shop opening hours: Mon-Fri 09:00-17:00"

Two `LocalTime` values plus a set of weekdays. The actual local opening moment for any given day is `LocalDate.of(year, month, day).atTime(opening).atZone(zone)`.

### "How long ago did X happen?"

`Duration.between(then, Instant.now())` for an exact length, or `then.toHumanRelative()` for a human-readable phrase like `"3 hours ago"`.

---

## Related

- [Clock and testing](./clock-and-testing.md) — for `Clock.now()` / `Clock.today()` / `Clock.zonedNow()`
- [Durations](./durations.md) — for the structural-fields vs total-time distinction
- [Timezones and DST](./timezones.md) — for `ZonedDateTime` in depth
- [Formatting](./formatting.md) — for `toIso()` precision and the format-token grammar
