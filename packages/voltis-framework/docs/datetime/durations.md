# Durations

`Duration` is the only DateTime type that isn't a point in time. It represents an amount of elapsed time — a session timeout, a recurrence interval, the gap between two instants. The API is aligned with TC39 Temporal's `Duration` so a future migration is a name swap rather than a rewrite.

Two facts make `Duration` slightly different from the other types and worth reading about before reaching for it:

1. **Structural fields, not a normalised total.** `Duration.ofWeeks(1).days` is `0`, not `7`. The accessor returns the field that was set, not the elapsed-time equivalent. To get "how many days of elapsed time does this represent?", call `.total('days')`.
2. **Calendar units have no fixed length.** `Duration.ofMonths(1)` doesn't have a defined number of seconds — a month is 28, 29, 30, or 31 days depending on which month. Operations that demand a fixed length (`toMilliseconds`, `toSeconds`) throw rather than guess.

---

## At a glance

- Construct via factories: `Duration.ofMinutes(5)`, `Duration.ofDays(1)`, `Duration.of({ days: 1, hours: 2 })`.
- Arithmetic is field-wise: `a.plus(b)`, `a.minus(b)`, `a.negated()`, `a.multipliedBy(n)`.
- Two flavours of conversion: `toMilliseconds()` / `toSeconds()` (strict — throw on calendar units), and `total(unit)` (lossy — uses Gregorian averages).
- ISO 8601 wire format: `Duration.ofDays(1).plus(Duration.ofHours(2)).toIso()` is `'P1DT2H'`.
- `equals(other)` is **structural** — `Duration.ofWeeks(1).equals(Duration.ofDays(7))` is `false`. Use `.total('milliseconds')` for length-based comparison.
- `Duration.between(start, end)` computes the elapsed time between two `Instant`s — never produces calendar units.

---

## A quick tour

```typescript
import { Duration, Instant } from 'voltis/datetime';

// Factories — one per unit.
const fiveMinutes = Duration.ofMinutes(5);
const oneDay      = Duration.ofDays(1);
const oneMonth    = Duration.ofMonths(1);

// Compound construction — pass any combination of fields.
const sessionTtl = Duration.of({ hours: 1, minutes: 30 });

// Apply to an Instant (fixed-length units only):
const now = Clock.now();
const expires = now.plus(sessionTtl);

// Compute the gap between two instants:
const elapsed = Duration.between(now, expires);
elapsed.total('minutes');    // → 90
elapsed.toHuman();           // → '1 hour 30 minutes'
elapsed.toIso();             // → 'PT1H30M'
```

---

## Construction

### Single-unit factories

Each unit has its own factory. The factory stores the argument verbatim — no normalisation to smaller or larger units.

```typescript
Duration.ofMilliseconds(500);      // PT0.500S
Duration.ofSeconds(90);            // PT90S — NOT auto-normalised to PT1M30S
Duration.ofMinutes(45);
Duration.ofHours(3);
Duration.ofDays(7);
Duration.ofWeeks(1);               // P1W — structurally distinct from P7D
Duration.ofMonths(1);              // P1M — calendar unit
Duration.ofYears(1);               // P1Y — calendar unit
```

The lack of normalisation is deliberate: `Duration.ofSeconds(90)` round-trips to `PT90S` through `toIso()` and back. Auto-normalisation would change the wire shape on every parse/serialise cycle.

### Compound construction with `Duration.of`

For any combination of fields:

```typescript
Duration.of({ hours: 1, minutes: 30 });        // → PT1H30M
Duration.of({ days: 1, hours: 2 });            // → P1DT2H
Duration.of({ years: 1, months: 6 });          // → P1Y6M
Duration.of({ weeks: 2 });                     // → P2W
Duration.of({});                               // → Duration.ZERO (PT0S)
```

Missing fields default to zero. Negative values are allowed — `Duration.of({ days: -5 })` is a duration of five days into the past.

#### Construction-time invariants

`Duration` enforces two invariants at construction time, matching TC39 Temporal's `Duration` contract:

1. **Every field value must be finite.** `Duration.of({ hours: NaN })`, `Duration.of({ seconds: Infinity })`, and `Duration.parse(...)` on a numeric component so large that `parseFloat` rounds to `Infinity` all throw `RangeError`. Without this guard, a non-finite field would propagate through `Instant.plus(duration)` and corrupt the resulting `Instant`'s epoch.

2. **All non-zero fields must share the same sign.** `Duration.of({ years: 1, hours: -1 })` throws `RangeError`. A negative-only bag like `Duration.of({ years: -1, hours: -2 })` is fine — the rule is *uniformity*, not positivity. Zero-valued fields are neutral. Arithmetic (`plus`, `minus`) that would synthesise a mixed-sign result throws the same way; there is no escape valve for producing a `Duration` the wire format cannot represent.

```typescript
Duration.of({ hours: Number.NaN });                  // → RangeError
Duration.of({ years: 1, hours: -1 });                // → RangeError (mixed sign)
Duration.of({ years: -1, hours: -2 });               // → '-P1YT2H' — uniform negative is fine
Duration.of({ years: 1 }).plus(Duration.of({ hours: -1 })); // → RangeError (would be mixed)
```

### `Duration.ZERO`

The additive identity. Useful as a fold seed or as the "no offset" pass-through for `OffsetClock`.

```typescript
Duration.ZERO.isZero();          // → true
Duration.ZERO.toIso();           // → 'PT0S' (bare 'P' is not valid ISO 8601)
```

### From two instants — `Duration.between`

```typescript
const start = Instant.fromIso('2024-06-15T10:00:00Z');
const end   = Instant.fromIso('2024-06-15T12:30:00Z');

const elapsed = Duration.between(start, end);
elapsed.total('minutes');        // → 150
```

`Duration.between` operates on raw epoch values and **never produces calendar units** — the result always has `years === 0` and `months === 0`. To express a duration in calendar units, apply it to a `ZonedDateTime` and let the calendar arithmetic handle the conversion.

### ISO 8601 parsing

```typescript
Duration.parse('P1DT2H');                 // throws InvalidDurationError on malformed input
Duration.tryParse('P1DT2H');              // Result<Duration, InvalidDurationError>
Duration.parse('PT15M');
Duration.parse('P1Y6M');
Duration.parse('-P1D');                   // negative durations are signed
Duration.parse('PT1.5H');                 // fractional components are allowed
```

The parser is strict per ISO 8601 §4.4.3:

- `P` alone (no components) is rejected — use `PT0S` for zero.
- `PT` with no components after it (e.g. `'PT'` or `'P1YT'`) is rejected.
- The week designator can't be mixed with other components — `P1W` is fine, `P1W1D` is rejected.

---

## Structural fields vs total

This is the single most important distinction in the Duration API. Every confusion about Duration eventually traces back to it.

The accessors return the field that was set when the Duration was constructed. They are **structural**, not normalised:

```typescript
const oneWeek = Duration.ofWeeks(1);

oneWeek.weeks;       // → 1
oneWeek.days;        // → 0    (the days field was never set)
oneWeek.hours;       // → 0
```

The `total(unit)` method returns the elapsed-time equivalent expressed in a single unit. It is **lossy** for calendar components (uses Gregorian averages — 365.2425 days per year, and 365.2425 / 12 ≈ 30.436875 days per month) but produces a defined answer for any unit:

```typescript
oneWeek.total('days');           // → 7
oneWeek.total('hours');          // → 168
oneWeek.total('milliseconds');   // → 604_800_000

Duration.ofMonths(1).total('days');    // → 30.436875 (approximate)
Duration.ofYears(1).total('days');     // → 365.2425  (approximate)
```

**Practical rule:**

- Want to know what was put in? Use the accessors.
- Want to know how much time has elapsed in some unit? Use `.total(unit)`.

### `toFields()` — the whole bag as a mutable snapshot

`toFields()` returns every structural field at once as a **`DurationFieldsSnapshot`** (exported from `voltis/datetime`): all eight fields present, and mutable — the object is a fresh, caller-owned copy, so editing it never affects the `Duration` it came from. The canonical use is tweak-and-rebuild:

```typescript
const base = Duration.of({ hours: 1, minutes: 30 });

const fields = base.toFields();
fields.minutes += 15;

const extended = Duration.of(fields);   // → PT1H45M; `base` is untouched
```

---

## Arithmetic

### Field-wise addition and subtraction

```typescript
const a = Duration.of({ days: 5, hours: 3 });
const b = Duration.of({ days: 2, hours: 1 });

a.plus(b);                   // → P7DT4H — fields combine element-wise
a.minus(b);                  // → P3DT2H
```

The arithmetic is *purely* field-wise — no normalisation, no carry. `Duration.ofMinutes(30).plus(Duration.ofMinutes(45))` is a duration with `minutes === 75`, not `hours === 1, minutes === 15`. To get a normalised representation, apply the duration to an `Instant` and subtract.

### Sign manipulation

```typescript
Duration.ofHours(3).negated();   // → -PT3H
Duration.ofHours(-3).abs();      // → PT3H
Duration.ofHours(3).abs();       // → PT3H (same instance — no allocation when already non-negative)
```

### Scaling

```typescript
Duration.ofHours(2).multipliedBy(3);   // → PT6H — fields scale uniformly
Duration.ofHours(6).dividedBy(2);      // → PT3H
Duration.ofHours(1).multipliedBy(0.5); // → PT0.5H (fractional fields are allowed)

Duration.ofHours(1).dividedBy(0);      // throws RangeError — no silent Infinity
```

---

## Conversion

### `toMilliseconds()` and `toSeconds()` — strict

```typescript
Duration.ofHours(2).toMilliseconds();    // → 7_200_000
Duration.ofMinutes(30).toSeconds();      // → 1_800
```

Both throw `UnsupportedDurationUnitError` when the duration carries year or month components — those have no fixed length without a reference instant.

```typescript
Duration.ofMonths(1).toMilliseconds();
// → throws UnsupportedDurationUnitError(
//     "Cannot call toMilliseconds() on a Duration that carries calendar units..."
//   )
```

Weeks and days are normalised to milliseconds (1 week = 7 days, 1 day = 24 hours), so a duration of `{ weeks: 1, hours: 2 }` is fine — only `years` and `months` trigger the throw.

### `total(unit)` — lossy

For any unit, with calendar-unit approximation:

```typescript
const month = Duration.ofMonths(1);

month.total('milliseconds');     // → 2_629_746_000
month.total('seconds');          // → 2_629_746
month.total('minutes');          // → 43_829.1
month.total('hours');            // → 730.485
month.total('days');             // → 30.436875
month.total('weeks');            // → 4.348...
month.total('months');           // → 1
month.total('years');            // → 0.0833...
```

The Gregorian averages are documented in the module — `AVERAGE_DAYS_PER_YEAR = 365.2425` (mean Gregorian year) and `AVERAGE_DAYS_PER_MONTH = AVERAGE_DAYS_PER_YEAR / 12 ≈ 30.436875`. Two durations with calendar components compare *approximately* under `compareTo`; never use `compareTo` for billing periods or anything else that demands calendar-correct answers.

---

## Predicates

```typescript
const positive = Duration.ofHours(1);
const negative = Duration.ofHours(-1);
const zero     = Duration.ZERO;

positive.isPositive();         // → true
positive.isNegative();         // → false
positive.isZero();             // → false

negative.isNegative();         // → true
zero.isZero();                 // → true

// `hasCalendarUnits()` is the predicate that drives the
// `toMilliseconds` / `toSeconds` throws. Weeks and days are
// fixed-length, so only years/months count as "calendar units".
Duration.ofYears(1).hasCalendarUnits();   // → true
Duration.ofMonths(1).hasCalendarUnits();  // → true
Duration.ofWeeks(1).hasCalendarUnits();   // → false
Duration.ofDays(1).hasCalendarUnits();    // → false
```

Exactly one of `isPositive` / `isNegative` / `isZero` is true for any duration — the three are mutually exclusive.

---

## Equality vs ordering

The two have deliberately different semantics:

```typescript
const sevenDays = Duration.ofDays(7);
const oneWeek   = Duration.ofWeeks(1);

sevenDays.equals(oneWeek);       // → false — structural equality
sevenDays.compareTo(oneWeek);    // → 0     — length equality
```

- **`equals(other)`** is field-by-field. Two durations are equal only if every field matches. `P7D` and `P1W` represent the same length of time but are *structurally* different, so they aren't `equals`.
- **`compareTo(other)`** is by `total('milliseconds')` (with Gregorian approximation for calendar units). `P7D` and `P1W` have the same total, so `compareTo` returns `0`.

This mirrors the `===` (reference) vs `getTime()` (value) split that `Date` users are already familiar with — they're orthogonal questions about the same value, and the API answers both.

Use `equals` when the structure matters (e.g. comparing a parsed wire value against an expected one). Use `compareTo` when the elapsed time matters.

---

## Serialisation

### ISO 8601 — the wire format

```typescript
Duration.of({ days: 1, hours: 2 }).toIso();      // → 'P1DT2H'
Duration.ofMinutes(15).toIso();                  // → 'PT15M'
Duration.ZERO.toIso();                           // → 'PT0S'
Duration.of({ years: 1, months: 6 }).toIso();    // → 'P1Y6M'
Duration.ofWeeks(1).toIso();                     // → 'P1W' (NOT 'P7D')
Duration.ofMinutes(-15).toIso();                 // → '-PT15M'
```

The output round-trips back through `Duration.parse()` byte-for-byte. The negative form uses a leading `-` rather than per-component signs, per ISO 8601 §4.4.4.

### `toJSON()` — implicit serialisation

`Duration` is `JSON.stringify`-friendly via the standard `toJSON` hook:

```typescript
JSON.stringify({ ttl: Duration.ofMinutes(30) });
// → '{"ttl":"PT30M"}'
```

### `toHuman()` — English phrasing

For log messages and informational displays. English only in v1 — i18n is deferred.

```typescript
Duration.ofDays(1).toHuman();                        // → '1 day'
Duration.ofDays(2).toHuman();                        // → '2 days'
Duration.of({ hours: 3, minutes: 30 }).toHuman();    // → '3 hours 30 minutes'
Duration.of({ years: 1, months: 2, days: 3 }).toHuman();
                                                     // → '1 year 2 months 3 days'
Duration.ZERO.toHuman();                             // → '0 seconds'
```

### `toString()`

Same as `toIso()` — useful when interpolating into a template string for logs:

```typescript
log.info(`Session expires after ${sessionTtl}`);    // → 'Session expires after PT30M'
```

---

## Common patterns

### Session timeout

```typescript
const SESSION_TTL = Duration.ofMinutes(30);

function isExpired(session: Session): boolean
{
    return Clock.now().isAfter(session.createdAt.plus(SESSION_TTL));
}
```

### Recurring window — every business day

```typescript
function isBusinessDay(date: LocalDate): boolean
{
    return !date.isWeekend();
}

// Add 5 business days, naively:
function plusBusinessDays(start: LocalDate, count: number): LocalDate
{
    let cursor = start;
    let added = 0;
    while (added < count)
    {
        cursor = cursor.plusDays(1);
        if (isBusinessDay(cursor)) added += 1;
    }
    return cursor;
}
```

### Audit "time elapsed since" display

```typescript
import { Duration, Instant } from 'voltis/datetime';

function ageOfEvent(event: AuditEvent): string
{
    const elapsed = Duration.between(event.at, Clock.now());

    if (elapsed.total('hours') < 1)   return `${Math.round(elapsed.total('minutes'))} min`;
    if (elapsed.total('days')  < 1)   return `${Math.round(elapsed.total('hours'))} hr`;
    return `${Math.round(elapsed.total('days'))} days`;
}
```

For UI-style phrasing like `"5 minutes ago"`, use `event.at.toHumanRelative()` directly — see [Formatting](./formatting.md).

---

## See also

- [The type model](./type-model.md) — for the broader picture of `Duration` vs the point-in-time types
- [Clock and testing](./clock-and-testing.md) — `Clock.travel(durationOrFields)` advances a frozen clock and accepts the same `Duration | DurationFields` shapes as `plus` / `minus`
- [Timezones and DST](./timezones.md) — for the DST-aware behaviour of `ZonedDateTime.plus(duration)`
- [Formatting](./formatting.md) — for `toHumanRelative()` on the point-in-time types
