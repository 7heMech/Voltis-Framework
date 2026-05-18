# Formatting

Every DateTime type ships three serialisation paths: `toIso()` for the strict ISO 8601 wire format, `toJSON()` / `toString()` for the implicit JS integration points, and `.format(token)` for arbitrary token-based output. Point-in-time types also expose `toHumanRelative()` for English phrasing like `"3 hours ago"`.

This page covers all four, plus the precision options and locale handling that affect their output.

---

## At a glance

- `toIso()` returns the canonical wire form. Always UTC `Z` for `Instant`. `yyyy-MM-dd` for `LocalDate`. ISO 8601 with offset for `ZonedDateTime`.
- `toIso({ precision })` controls sub-second precision — `'seconds'` or `'milliseconds'` (the default, read from `config('datetime.iso.precision')`).
- `toJSON()` matches `toIso()` for JSON-stringify integration.
- `toString()` matches `toIso()` for `LocalDate` / `LocalTime` / `LocalDateTime`; for `ZonedDateTime` it uses `toIsoExtended()` (with the `[Zone]` bracket suffix) so debug output names the zone unambiguously.
- `.format(token, { locale? })` accepts a Voltis-owned token grammar — see the [token table](#available-tokens) below — kept stable so format strings survive future implementation changes.
- Locale defaults to `config('app.locale')` and is overridable per-call. Only affects locale-aware tokens (month / weekday names, AM/PM marker).
- `toHumanRelative()` is on `Instant`, `LocalDate`, and `ZonedDateTime` — English-only in v1, three style variants (`'long'`, `'short'`, `'narrow'`).

---

## ISO 8601 — the wire format

`toIso()` is the canonical representation for storage, transmission, and any context where round-trip equality matters.

```typescript
import { Duration, Instant, LocalDate, LocalDateTime, LocalTime, ZonedDateTime } from 'voltis/datetime';

Instant.fromIso('2024-06-15T12:00:00Z').toIso();
// → '2024-06-15T12:00:00.000Z'    (always UTC with `Z`)

LocalDate.of(2024, 6, 15).toIso();
// → '2024-06-15'                  (yyyy-MM-dd only)

LocalTime.of(14, 30, 15, 250).toIso();
// → '14:30:15.250'                (HH:mm:ss.SSS)

LocalDateTime.of(2024, 6, 15, 14, 30).toIso();
// → '2024-06-15T14:30:00.000'     (no offset, no Z — by design)

ZonedDateTime.of(2024, 6, 15, 14, 30, 'Europe/London' as IanaTimeZone).toIso();
// → '2024-06-15T14:30:00.000+01:00'    (offset, NO bracket suffix)

Duration.of({ days: 1, hours: 2 }).toIso();
// → 'P1DT2H'
```

The wire shape of each type is **exactly one canonical form**. The framework deliberately does not accept basic-format dates (`20240509`), ordinal dates (`2024-130`), or week dates (`2024-W21-3`) — narrow inputs make round-trip equality trivial to reason about.

### Precision control

`Instant`, `LocalTime`, `LocalDateTime`, and `ZonedDateTime` all accept `{ precision }`:

```typescript
const instant = Instant.fromIso('2024-06-15T12:00:00.123Z');

instant.toIso();                                // → '2024-06-15T12:00:00.123Z'
instant.toIso({ precision: 'milliseconds' });   // → '2024-06-15T12:00:00.123Z'
instant.toIso({ precision: 'seconds' });        // → '2024-06-15T12:00:00Z'
```

The default precision is read from `config('datetime.iso.precision')` — userland declares `'seconds'` or `'milliseconds'` in `config/datetime.ts`. The framework defaults to `'milliseconds'`.

Pinning `seconds` truncates non-zero millis (it doesn't round): `12:00:00.999Z` at `seconds` precision is `12:00:00Z`. Truncation is the consistent behaviour across all four types.

### The Temporal-extended form (`ZonedDateTime` only)

`ZonedDateTime.toIsoExtended()` produces the TC39 Temporal canonical form with the `[Zone]` bracket suffix:

```typescript
const meeting = ZonedDateTime.of(2024, 6, 15, 9, 0, 'Europe/London' as IanaTimeZone);

meeting.toIso();             // → '2024-06-15T09:00:00.000+01:00'
meeting.toIsoExtended();     // → '2024-06-15T09:00:00.000+01:00[Europe/London]'

// Round-trips through fromIso preserving the zone identity:
ZonedDateTime.fromIso(meeting.toIsoExtended()).equalsZoned(meeting);  // → true
```

Use `toIsoExtended()` for persistence where the zone identity matters (a stored meeting time that needs to recover its zone when read back). Use `toIso()` for everything else — most consumers only care about the instant, and the offset alone unambiguously identifies it.

### JSON integration

```typescript
JSON.stringify({ startedAt: Clock.now() });
// → '{"startedAt":"2024-06-15T12:00:00.000Z"}'

JSON.stringify({ birthday: LocalDate.of(1995, 6, 15) });
// → '{"birthday":"1995-06-15"}'

JSON.stringify({ ttl: Duration.ofMinutes(30) });
// → '{"ttl":"PT30M"}'
```

`toJSON()` is the standard JS hook that `JSON.stringify` calls automatically — userland never needs to wire it. The output is byte-equal to `toIso()` for every type except `ZonedDateTime` (where `toJSON()` deliberately omits the bracket suffix to match wire convention).

### `toString()` — for debug output

```typescript
const meeting = ZonedDateTime.of(2024, 6, 15, 9, 0, 'Europe/London' as IanaTimeZone);

`${Clock.now()}`              // → '2024-06-15T12:00:00.000Z'
`${meeting}`                  // → '2024-06-15T09:00:00.000+01:00[Europe/London]'
                              //    (uses toIsoExtended() — includes zone)
```

`Instant`, `LocalDate`, `LocalTime`, `LocalDateTime`, and `Duration` all return their `toIso()` output. `ZonedDateTime` is the deliberate exception — its `toString` includes the `[Zone]` suffix so log lines and debug prints name the zone explicitly. The wire-format path (`toJSON()`, `toIso()`) is unaffected.

---

## Format tokens — `.format(token, { locale? })`

Every point-in-time type has a `.format(token)` method that renders against a Voltis-owned token grammar:

```typescript
LocalDate.of(2024, 6, 15).format('dd/MM/yyyy');                    // → '15/06/2024'
LocalTime.of(14, 30).format('h:mm a');                              // → '2:30 pm' (en-GB)
LocalDateTime.of(2024, 6, 15, 14, 30).format("yyyy-MM-dd HH:mm");  // → '2024-06-15 14:30'
ZonedDateTime.of(2024, 6, 15, 9, 0, LONDON).format('EEEE, MMMM d');// → 'Saturday, June 15'
```

The token grammar is intentionally narrow — the framework owns the tokens it accepts rather than forwarding arbitrary input to the underlying implementation. This means:

1. The wire surface is stable. Future versions can swap the backing implementation without breaking userland format strings.
2. Unknown tokens fail at validation time with `InvalidFormatError` rather than producing surprising output.

### Available tokens

| Token | Meaning | Example output |
|---|---|---|
| `yyyy` | 4-digit year | `2024` |
| `MM` | 2-digit month | `06` |
| `M` | Variable-width month | `6` |
| `MMM` | Short month name | `Jun` |
| `MMMM` | Full month name | `June` |
| `dd` | 2-digit day of month | `15` |
| `d` | Variable-width day | `15` / `5` |
| `HH` | 2-digit hour (24-hour) | `14` |
| `H` | Variable-width 24-hour | `14` / `4` |
| `hh` | 2-digit hour (12-hour) | `02` |
| `h` | Variable-width 12-hour | `2` |
| `mm` | 2-digit minute | `30` |
| `m` | Variable-width minute | `30` / `5` |
| `ss` | 2-digit second | `45` |
| `s` | Variable-width second | `45` / `5` |
| `SSS` | 3-digit milliseconds | `123` |
| `a` | AM/PM marker | `am` / `pm` (locale-aware) |
| `E` | Variable-width weekday | `Sat` |
| `EEE` | Short weekday name | `Sat` |
| `EEEE` | Full weekday name | `Saturday` |
| `XXX` | Offset (`+01:00` / `Z`) | `+01:00` |
| `xx` | Offset without colon | `+0100` |
| `'literal'` | Literal text in single quotes | `'T'` → `T` |

### Worked examples

```typescript
const date = LocalDate.of(2024, 6, 15);
date.format('dd/MM/yyyy');             // → '15/06/2024'
date.format('yyyy-MM-dd');             // → '2024-06-15'
date.format('MMMM d, yyyy');           // → 'June 15, 2024'
date.format('EEEE');                   // → 'Saturday'

const time = LocalTime.of(14, 30);
time.format('HH:mm');                  // → '14:30'
time.format('h:mm a');                 // → '2:30 pm' (en-GB; 'PM' under en-US)

const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, 'Europe/London' as IanaTimeZone);
zoned.format('yyyy-MM-dd HH:mm XXX');   // → '2024-06-15 14:30 +01:00'
zoned.format("yyyy-MM-dd'T'HH:mm:ssXXX");// → '2024-06-15T14:30:00+01:00'
```

### Quoted literals

Use single quotes to include literal text:

```typescript
LocalDateTime.of(2024, 6, 15, 14, 30).format("yyyy-MM-dd'T'HH:mm");
// → '2024-06-15T14:30'  (the T is literal, not interpreted as a token)

LocalDate.of(2024, 6, 15).format("'Today is' EEEE");
// → 'Today is Saturday'
```

To include a literal single-quote inside a quoted literal, double it: `'O''clock'` → `O'clock`.

### Validation

The parser rejects malformed format strings with `InvalidFormatError`:

```typescript
LocalDate.of(2024, 6, 15).format('yyyy-MM-zz');
// → throws InvalidFormatError('yyyy-MM-zz')

LocalDate.of(2024, 6, 15).format("yyyy-MM-dd'");
// → throws InvalidFormatError — unterminated quoted literal
```

Unknown tokens, longer-than-supported token runs (e.g. `MMMMM`), and unterminated quoted literals all fail at validation time. The error message names the offending format string for easy debugging.

---

## Locale handling

The framework treats locale as **format-only** — it controls how locale-aware tokens render (month names, weekday names, AM/PM marker), not i18n in any broader sense.

```typescript
const date = LocalDate.of(2024, 6, 15);

date.format('MMMM');                            // → 'June'     (config default — en-GB)
date.format('MMMM', { locale: 'fr-FR' });        // → 'juin'
date.format('MMMM', { locale: 'de-DE' });        // → 'Juni'

const time = LocalTime.of(14, 30);
time.format('h:mm a');                           // → '2:30 pm'  (en-GB lowercase)
time.format('h:mm a', { locale: 'en-US' });      // → '2:30 PM'  (en-US uppercase)
```

The default locale is `config('app.locale')` — read once per format call via the validated env tree. Userland declares it alongside the timezone in `env.schema.ts` and `config/app.ts`.

**v1 has no i18n beyond format-token rendering.** `Duration.toHuman()` and the `*.toHumanRelative()` methods are English-only — they ignore the locale option entirely. A future release may extend them.

---

## Human-relative phrasing — `toHumanRelative()`

Available on `Instant`, `LocalDate`, and `ZonedDateTime`. Renders the gap between the value and a reference moment as a natural-language phrase like `"5 minutes ago"` or `"in 3 hours"`.

```typescript
import { Clock, Instant } from 'voltis/datetime';

Clock.freeze(Instant.fromIso('2024-06-15T12:00:00Z'));

Instant.fromIso('2024-06-15T11:55:00Z').toHumanRelative();
// → '5 minutes ago'

Instant.fromIso('2024-06-15T15:00:00Z').toHumanRelative();
// → 'in 3 hours'

Instant.fromIso('2024-06-15T11:59:58Z').toHumanRelative();
// → 'just now'
```

### Reference moment

The default reference is `Clock.now()` for `Instant` / `ZonedDateTime` and `Clock.today()` for `LocalDate`. Override with an explicit `reference`:

```typescript
const reference = Instant.fromIso('2024-06-15T12:00:00Z');
Instant.fromIso('2024-06-15T09:00:00Z').toHumanRelative({ reference });
// → '3 hours ago'
```

### Style variants

Three styles, controlled by `{ style }`:

| Style | Output for `5 minutes ago` | Output for `3 hours ago` | Output for `2 days ago` |
|---|---|---|---|
| `'long'` *(default)* | `5 minutes ago` | `3 hours ago` | `2 days ago` |
| `'short'` | `5 min ago` | `3 hr ago` | `2 days ago` |
| `'narrow'` | `5m ago` | `3h ago` | `2d ago` |

```typescript
Instant.fromIso('2024-06-15T11:55:00Z').toHumanRelative({ reference, style: 'short' });
// → '5 min ago'

Instant.fromIso('2024-06-15T11:55:00Z').toHumanRelative({ reference, style: 'narrow' });
// → '5m ago'
```

The `'long'` style uses indefinite articles for single-unit values — `"a minute ago"`, `"an hour ago"`, `"a day ago"`. The `'short'` and `'narrow'` styles always use a numeric prefix (`"1 min ago"`, `"1m ago"`) for consistent column widths in dense feeds.

### The "just now" threshold

The default threshold for `"just now"` (past) / `"in a moment"` (future) is 5 seconds. Override with `{ justNowThresholdSeconds }`:

```typescript
const reference = Instant.fromIso('2024-06-15T12:00:00Z');
const just4sAgo = Instant.fromIso('2024-06-15T11:59:56Z');

just4sAgo.toHumanRelative({ reference });
// → 'just now'

just4sAgo.toHumanRelative({ reference, justNowThresholdSeconds: 0 });
// → '4 seconds ago' — no threshold, always numeric

just4sAgo.toHumanRelative({ reference, justNowThresholdSeconds: 30 });
// → 'just now' — threshold widened to 30s
```

Set to `0` for audit logs and any UI that wants an exact distance even for the smallest deltas.

### The `capUnit` option — keep units consistent in feeds

For activity feeds and audit logs that want "days since" style consistency, `capUnit` caps the largest unit the formatter is allowed to promote to:

```typescript
const reference = Instant.fromIso('2024-08-15T12:00:00Z');
const sixtyDaysAgo = Instant.fromIso('2024-06-16T12:00:00Z');

sixtyDaysAgo.toHumanRelative({ reference });
// → '2 months ago'  (natural promotion past 45 days)

sixtyDaysAgo.toHumanRelative({ reference, capUnit: 'days' });
// → '60 days ago'   (cap prevents promotion to months)
```

`capUnit` is a ceiling, not a floor — a 5-hour-old event with `capUnit: 'days'` still renders as `"5 hours ago"`, because `hours` is below the cap.

### `LocalDate.toHumanRelative` — day-granularity calendar phrasing

`LocalDate` has no sub-day resolution, so its `toHumanRelative` produces day-granularity phrases — with three calendar-relative single-word overrides:

```typescript
const today = LocalDate.of(2024, 6, 15);

today.toHumanRelative({ reference: today });                        // → 'today'
LocalDate.of(2024, 6, 14).toHumanRelative({ reference: today });    // → 'yesterday'
LocalDate.of(2024, 6, 16).toHumanRelative({ reference: today });    // → 'tomorrow'
LocalDate.of(2024, 6, 13).toHumanRelative({ reference: today });    // → '2 days ago'
LocalDate.of(2024, 5, 25).toHumanRelative({ reference: today });    // → '3 weeks ago'
```

The `today` / `yesterday` / `tomorrow` overrides apply in every style — they're naturally single-word phrases. The `capUnit` option accepts only day-or-larger units (`'days'`, `'weeks'`, `'months'`, `'years'`) — sub-day caps are rejected at the type level.

---

## See also

- [The type model](./type-model.md) — for the ISO wire formats of each type
- [Configuration](./configuration.md) — for `config('datetime.iso.precision')` and `config('app.locale')`
- [Clock and testing](./clock-and-testing.md) — frozen clocks make `toHumanRelative()` deterministic in tests
- [Validation integration](./validation.md) — for the parallel `{ format }` option on `v.localDate()` and friends
