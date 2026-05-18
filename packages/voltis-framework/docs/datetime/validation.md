# Validation integration

The DateTime module ships six chainable validators that map 1:1 to the six datetime types. They share a common API shape — options-object construction, format-token override, comparison chain methods, full optionality chain — and integrate with the rest of the validation pipeline through the standard `v.ref(...)` and `.when(...)` mechanisms.

The validators are deliberately strict by default. Each accepts only the canonical ISO 8601 wire form for its type — `v.localDate()` rejects `'15/06/2024'`, `v.instant()` rejects `'2024-06-15T12:00:00'` without an offset. The `{ format }` option opts into a custom token-based parser when the wire shape doesn't match the canonical form.

---

## At a glance

- Six validators: `v.instant()`, `v.localDate()`, `v.localTime()`, `v.localDateTime()`, `v.zonedDateTime()`, `v.duration()`.
- Output is the corresponding `voltis/datetime` type — never `Date`, never `string`.
- Strict ISO 8601 by default. `{ format: '...' }` opts into Voltis format tokens.
- Comparison chain: `.after`, `.before`, `.afterOrEqual`, `.beforeOrEqual`, `.between` — bounds can be the type, a string parsed by the field's same input parser, or a `v.ref('path')`.
- Standard optionality chain: `.required()`, `.optional()`, `.nullable()`, `.nullish()`, `.default(value)`.
- Cross-field constraints via `v.ref('startsAt')` resolve at runtime against the validated root data.
- Inverted-range bounds (`v.localDate().between(later, earlier)`) throw at schema-build time.

---

## A quick tour

```typescript
import { RequestValidation, v } from 'voltis/validation';
import { Duration, type IanaTimeZone, Instant, LocalDate } from 'voltis/datetime';

class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),

            // Strict ISO 8601 instant — must carry an offset (`Z` or `±HH:MM`).
            // `.after(v.ref('startsAt'))` resolves at runtime against the
            // validated root data; the comparison happens on the underlying
            // instant.
            startsAt: v.instant().required(),
            endsAt:   v.instant().required().after(v.ref('startsAt')),

            // Birthday is a calendar date — no time component, no zone.
            // Rejects 'midnight in some zone' interpretations that
            // would silently produce off-by-one bugs.
            birthday: v.localDate().required().before(LocalDate.today()),

            // Opening hours — time of day, no date.
            opensAt:  v.localTime().required(),
            closesAt: v.localTime().required().after(v.ref('opensAt')),

            // Session timeout — duration with explicit business limits.
            sessionTtl: v.duration({ allowCalendarUnits: false })
                .required()
                .between(Duration.ofMinutes(5), Duration.ofHours(8)),
        });
    }
}
```

A `request.validate(CreateEventRequest)` call produces a fully-typed payload with each field as the corresponding `voltis/datetime` instance — no manual coercion at the controller level.

---

## The six validators

Each validator covers exactly one datetime type. Pick the validator whose type matches the value you're validating; the type-model decision rules from [The type model](./type-model.md) apply unchanged here.

### `v.instant()` — strict ISO 8601 instant

Accepts: ISO 8601 with mandatory offset (`Z` or `±HH:MM`).
Output: `Instant`.

```typescript
v.instant()
    .required()
    .after(v.ref('startsAt'));

// Accepted:
//   '2024-06-15T12:00:00Z'
//   '2024-06-15T12:00:00.123Z'
//   '2024-06-15T12:00:00+01:00'
//
// Rejected:
//   '2024-06-15T12:00:00'        (no offset — use v.localDateTime)
//   '2024-06-15'                 (date only — use v.localDate)
//   1718452800000                 (epoch number — explicit construction only)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `format` | `string` | `undefined` | Voltis format token override. Wall-clock fields are interpreted as UTC. |
| `precision` | `'seconds'` \| `'milliseconds'` | `'milliseconds'` | Reject inputs with sub-precision finer than this. |

```typescript
// Reject any input with sub-second precision:
v.instant({ precision: 'seconds' }).required();
// Accepts '2024-06-15T12:00:00Z'
// Rejects '2024-06-15T12:00:00.123Z'
```

---

### `v.localDate()` — strict yyyy-MM-dd

Accepts: ISO 8601 calendar date `yyyy-MM-dd`.
Output: `LocalDate`.

```typescript
v.localDate()
    .required()
    .before(LocalDate.today());

// Accepted:
//   '1995-06-15'
//   '2024-12-31'
//
// Rejected:
//   '20240615'              (basic-format — not accepted)
//   '2024-W21-3'            (week date — not accepted)
//   '2024-130'              (ordinal — not accepted)
//   '2024-06-15T12:00:00Z'  (has time — use v.instant or v.localDateTime)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `format` | `string` | `undefined` | Voltis format token override (e.g. `'dd/MM/yyyy'`). |

```typescript
// Accept the UK form:
v.localDate({ format: 'dd/MM/yyyy' }).required();
// Accepts '15/06/2024'
// Still rejects '2024-06-15' under this option — the canonical form
// is replaced, not augmented.
```

---

### `v.localTime()` — strict HH:mm:ss[.SSS]

Accepts: ISO 8601 time of day.
Output: `LocalTime`.

```typescript
v.localTime()
    .required()
    .after(v.ref('opensAt'));

// Accepted:
//   '14:30:00'
//   '14:30:00.123'
//
// Rejected:
//   '14:30'                  (no seconds — partial form not accepted)
//   '2:30 PM'                (12-hour form not accepted via default parser)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `format` | `string` | `undefined` | Voltis format token override (e.g. `'h:mm a'`). |
| `precision` | `'seconds'` \| `'milliseconds'` | `'milliseconds'` | Reject inputs with finer precision. |

---

### `v.localDateTime()` — strict yyyy-MM-ddTHH:mm:ss[.SSS]

Accepts: ISO 8601 local datetime with no offset.
Output: `LocalDateTime`.

```typescript
v.localDateTime().required();

// Accepted:
//   '2024-06-15T14:30:00'
//   '2024-06-15T14:30:00.123'
//
// Rejected:
//   '2024-06-15T14:30:00Z'      (has offset — use v.instant)
//   '2024-06-15'                (no time — use v.localDate)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `format` | `string` | `undefined` | Voltis format token override (e.g. `'dd/MM/yyyy HH:mm'`). |
| `precision` | `'seconds'` \| `'milliseconds'` | `'milliseconds'` | Reject inputs with finer precision. |

---

### `v.zonedDateTime()` — ISO 8601 with offset, optional `[Zone]` suffix

Accepts: ISO 8601 with mandatory offset, with an optional `[IANA/Zone]` bracket suffix (the TC39 Temporal canonical form).
Output: `ZonedDateTime`.

```typescript
v.zonedDateTime().required();

// Accepted:
//   '2024-06-15T09:00:00+01:00'
//   '2024-06-15T09:00:00+01:00[Europe/London]'
//
// Without a bracket suffix, the resulting ZonedDateTime carries
// zone = 'UTC' and the original offset is preserved in the underlying
// instant — userland that needs the original zone preserved must
// supply the bracket form.
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `format` | `string` | `undefined` | Voltis format token override. The wall-clock fields are interpreted in the zone from the input's `[IANA/Zone]` bracket suffix when present; otherwise `config('app.timezone')`. |
| `requireZoneSuffix` | `boolean` | `false` | When `true`, the `[Zone]` bracket suffix is mandatory — applies to BOTH the canonical-ISO parser AND the `{ format }` parser. |

```typescript
// Require the bracket form — for persistence that demands zone identity:
v.zonedDateTime({ requireZoneSuffix: true }).required();
// Accepts '2024-06-15T09:00:00+01:00[Europe/London]'
// Rejects '2024-06-15T09:00:00+01:00'
```

---

### `v.duration()` — strict ISO 8601 duration

Accepts: ISO 8601 duration string (`P1DT2H`, `PT15M`, `-P1D`, etc.).
Output: `Duration`.

```typescript
v.duration()
    .required()
    .between(Duration.ofMinutes(5), Duration.ofHours(8));

// Accepted:
//   'P1DT2H'      (1 day, 2 hours)
//   'PT15M'       (15 minutes)
//   'P1Y6M'       (1 year, 6 months)
//   '-PT15M'      (negative — 15 minutes before)
//
// Rejected:
//   '2 hours'     (not ISO 8601)
//   '60'          (number, not duration)
//   'P'           (no components — invalid ISO 8601)
//   'P1W1D'       (week designator mixed with other components — per ISO 8601 §4.4.3)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `allowCalendarUnits` | `boolean` | `true` | When `false`, durations carrying year or month components are rejected. |

```typescript
// A session-timeout field that must be a fixed-length duration:
v.duration({ allowCalendarUnits: false }).required();
// Accepts 'PT30M', 'P7D'
// Rejects 'P1M', 'P1Y' — calendar units would have no defined
// length without a reference instant.
```

There is no `format` option — ISO 8601 duration is the only format the type supports.

---

## The chain methods

Every datetime validator inherits the same chain methods from `FieldValidator` plus a shared set of comparison rules.

### Optionality

```typescript
v.instant().required();                          // value required
v.instant().optional();                          // key may be omitted
v.instant().nullable();                          // value may be null
v.instant().nullish();                           // shorthand for .optional().nullable()
v.instant().default(Instant.EPOCH);              // fall back to a default when absent
```

The optionality chain is identical to every other field type — see [Schemas and fields](../validation/schemas-and-fields.md) for the full mechanics.

### Equality

```typescript
v.localDate().required().equalTo(LocalDate.today());
v.localDate().required().notEqualTo(v.ref('blacklistedDate'));
```

Equality routes through each type's own `.equals()` method, so two `Instant` values with the same epoch compare equal even when they came from different ISO strings.

### Comparison — `.after`, `.before`, `.afterOrEqual`, `.beforeOrEqual`, `.between`

All five accept any of:

- An instance of the type (`Instant.fromIso(...)`, `LocalDate.of(...)`, etc.)
- A string, parsed by the **same parser the field uses for input values**. On a default field that's the canonical ISO 8601 form for the type; on a `{ format: '...' }` field that's the configured format.
- A `v.ref('path')` resolving to either of the above at runtime

```typescript
import { Duration, Instant, LocalDate } from 'voltis/datetime';

v.localDate().required().before(LocalDate.today());
v.localDate().required().before('2024-12-31');                       // ISO string bound on a default field
v.localDate().required().before(v.ref('end'));                       // ref bound

// String bounds on a { format } field are parsed in that format —
// not ISO. Mixing shapes (an ISO bound on a non-ISO field) rejects
// the bound, same as it would reject an ISO-shaped input value.
v.localDate({ format: 'dd/MM/yyyy' }).required().after('09/05/2024');

v.duration().required().between(Duration.ofMinutes(5), Duration.ofHours(8));
v.instant().required().after(v.ref('createdAt'));
```

#### Inclusive vs exclusive `between`

```typescript
v.localDate().required().between(low, high);                    // inclusive [low, high]
v.localDate().required().between(low, high, { inclusive: true }); // explicit inclusive
v.localDate().required().between(low, high, { inclusive: false }); // half-open [low, high)
```

The half-open form is useful when `high` represents an exclusive endpoint like "before the next billing period".

#### Inverted-range guard

`between(low, high)` throws at **schema-build time** if `low > high` when both bounds are concrete typed instances:

```typescript
v.schema({
    when: v.localDate().between(LocalDate.of(2024, 12, 31), LocalDate.of(2024, 1, 1)),
});
// → throws Error('DateTimeBetweenRule received an inverted range: low must not exceed high.')
```

String bounds and `v.ref(...)` bounds are exempt — their effective values aren't known until validation runs, and a deferred inversion can legitimately depend on user input.

### Cross-field comparison — `v.ref(...)`

`v.ref('path')` resolves at runtime against the validated root data, walking the dot-notation path. The framework re-parses string-typed references against the target type's canonical form, so cross-field comparisons work the same whether the referenced field was supplied as an instance or as an ISO string.

```typescript
v.schema({
    startsAt: v.instant().required(),
    endsAt:   v.instant().required().after(v.ref('startsAt')),
});

// Input:
//   { startsAt: '2024-06-15T09:00:00Z', endsAt: '2024-06-15T10:00:00Z' }
// → OK
//
// Input:
//   { startsAt: '2024-06-15T10:00:00Z', endsAt: '2024-06-15T09:00:00Z' }
// → endsAt: "Must be after startsAt."
```

The ref-resolution chain is documented in [Cross-field constraints](../validation/cross-field.md) — every datetime comparison rule uses the same machinery.

---

## Format-token overrides

When the wire shape doesn't match the canonical ISO form, the `{ format }` option opts into a token-based parser:

```typescript
// Parse a UK-style date column:
v.localDate({ format: 'dd/MM/yyyy' }).required();
// Accepts '15/06/2024' → LocalDate(2024, 6, 15)

// Parse a 12-hour-clock opening time:
v.localTime({ format: 'h:mm a' }).required();
// Accepts '9:30 AM' → LocalTime(9, 30)

// Parse a slash-separator datetime:
v.localDateTime({ format: 'dd/MM/yyyy HH:mm' }).required();
// Accepts '15/06/2024 14:30' → LocalDateTime(2024, 6, 15, 14, 30)
```

The token grammar is the same one used by `.format(token)` on each type — see [Formatting](./formatting.md) for the full reference. When `{ format }` is supplied:

- The canonical ISO form is no longer accepted on the same field.
- `precision` is still honoured.
- `requireZoneSuffix` (on `v.zonedDateTime`) is still honoured.

The format option is opt-in for non-ISO wire shapes. For canonical ISO-only fields (the overwhelming common case), leave it omitted.

---

## Errors

Validation failures produce string error messages via the standard `ErrorBag`. Three message keys apply across the datetime validators:

| Key | Default message | When |
|---|---|---|
| `type` | `"The :attribute field must be a valid ..."` | Input couldn't be parsed against the canonical form (or the supplied format). |
| `after` / `before` / `afterOrEqual` / `beforeOrEqual` | `"Must be after :reference."` etc. | Comparison rule failed. |
| `between` | `"Must be between :min and :max."` | Range check failed. |
| `calendarUnits` *(`v.duration` only)* | `"The :attribute field must not contain year or month components."` | `{ allowCalendarUnits: false }` and the input has years/months. |

The `:attribute` placeholder uses the field's path (or its override from `RequestValidation.attributes()`). The `:reference`, `:min`, and `:max` placeholders show the ref path, the literal value's ISO form, or `'[object]'` for nested refs.

```typescript
class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            startsAt: v.instant().required(),
            endsAt:   v.instant().required().after(v.ref('startsAt')),
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'endsAt.after': 'The :attribute must come after the start date.',
        };
    }

    public override attributes(): Record<string, string>
    {
        return {
            startsAt: 'start date',
            endsAt:   'end date',
        };
    }
}

// Failure: { 'endsAt': ['The end date must come after the start date.'] }
```

See [Messages and errors](../validation/messages-and-errors.md) for the full message-resolution chain.

---

## Common patterns

### Event with start/end and capacity

```typescript
import { Instant } from 'voltis/datetime';

class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),
            startsAt: v.instant().required().after(Instant.now()),  // must be in the future
            endsAt:   v.instant().required().after(v.ref('startsAt')),
            capacity: v.number().required().integer().between(1, 1000),
        });
    }
}
```

### Birthday with sensible bounds

```typescript
import { LocalDate } from 'voltis/datetime';

const earliestPlausibleBirthday = LocalDate.of(1900, 1, 1);

class UpdateProfileRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            birthday: v.localDate()
                .required()
                .between(earliestPlausibleBirthday, LocalDate.today(), { inclusive: false }),
        });
    }
}
```

### Recurring meeting with explicit zone

```typescript
class ScheduleMeetingRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            startsAt: v.zonedDateTime({ requireZoneSuffix: true })
                .required()
                .after(Instant.now()),
            durationMinutes: v.number().required().integer().between(5, 480),
        });
    }
}
```

### Session timeout from a structured duration field

```typescript
import { Duration } from 'voltis/datetime';

class CreatePolicyRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            name: v.string().required(),
            sessionTtl: v.duration({ allowCalendarUnits: false })
                .required()
                .between(Duration.ofMinutes(1), Duration.ofHours(24)),
        });
    }
}
```

---

## See also

- [Schemas and fields](../validation/schemas-and-fields.md) — for the broader field API and optionality semantics
- [Rules reference](../validation/rules.md) — for the comparison-rule defaults and message keys
- [Cross-field constraints](../validation/cross-field.md) — for `v.ref(...)` resolution and `.when(...)` conditionals
- [The type model](./type-model.md) — for choosing the right datetime type before reaching for the validator
- [Formatting](./formatting.md) — for the format-token grammar shared with `.format(token)`
