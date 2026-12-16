# Rules reference

Every rule available on every field type, with default failure messages and async-or-not. Custom messages can override any default — see [Messages and errors](./messages-and-errors.md) for the lookup order and `:placeholder` substitution syntax.

Most rules are synchronous. Async rules are flagged in the **Async?** column — they make the whole pipeline await (still safe because every entry point is `async`).

---

## Rule index

A condensed lookup table for every rule, grouped by field type. The **Universal** chain is inherited by every field — list it once.

| Field type            | Available rules / methods                                                                                                                                                                                                                                                                                                                                                                                                                                                |
|-----------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Universal** (every field) — [jump](#universal-field-methods) | `.required()`, `.optional()`, `.nullable()`, `.default(v)`, `.bail()`, `.when(path, spec)`, `.message(text)`, `.rule(name, params?)`, `.custom(fn)`, `.equalTo(v / ref)`, `.notEqualTo(v / ref)`, `.deepEquals(v / ref, options?)`, `.notDeepEquals(v / ref, options?)`                                                                                                                                          |
| **Built-in errors** — [jump](#built-in-field-level-errors)     | `required`, `null`, `type`, the string ceiling's `maxStringLength` and `maxBytes`, a string field's `nulCharacter`, the item cap's `maxArrayItems` (overridable via `<fieldPath>.<key>` in `messages()`)                                                                                                                                                                                                                                                                                                                                  |
| **`StringField`** — [jump](#stringfield)                       | `.min(n, options?)`, `.max(n, options?)`, `.size(n, options?)`, `.email(options?)`, `.alpha()`, `.alphaNumeric()`, `.alphaDash()`, `.lowercase()`, `.uppercase()`, `.startsWith(prefix)`, `.endsWith(suffix)`, `.contains(needle)`, `.in(values)`, `.notIn(values)`, `.regex(pattern, msg?)`, `.notRegex(pattern)`, `.matches(pattern, msg?)`, `.ulid()`, `.uuid()`, `.url()`, `.ip()`, `.ipv4()`, `.ipv6()`, `.macAddress()`, `.json()`, `.slug()`; held to the [string ceiling](#framework-level-string-ceiling), or to `v.string({ maxBytes })` |
| **`NumberField`** — [jump](#numberfield)                       | `.min(v / ref)`, `.max(v / ref)`, `.between(low / ref, high / ref)`, `.greaterThan(v / ref)`, `.lessThan(v / ref)`, `.greaterThanOrEqual(v / ref)`, `.lessThanOrEqual(v / ref)`, `.integer()`, `.finite()`, `.positive()`, `.negative()`, `.multipleOf(d)`                                                                                                                                                          |
| **`BooleanField`** — [jump](#booleanfield)                     | Universal chain only — no extra rules.                                                                                                                                                                                                                                                                                                                                                                            |
| **`ArrayField`** — [jump](#arrayfield)                         | `.min(n)`, `.max(n)`, `.between(low, high)`, `.size(n)`, `.unique()` / `.unique(selector)` / `.unique({ compare })`, `.uniqueByReference()` / `.uniqueByReference(selector)`                                                                                                                                                                                                                                       |
| **`EnumField`** — [jump](#enumfield)                           | Universal chain only — the allowed-values check is built into `v.enum(values)` itself.                                                                                                                                                                                                                                                                                                                            |
| **DateTime validators** — [jump](#datetime-validators)         | `v.instant({ format?, precision? })`, `v.localDate({ format? })`, `v.localTime({ format?, precision? })`, `v.localDateTime({ format?, precision? })`, `v.zonedDateTime({ format?, requireZoneSuffix? })`, `v.duration({ allowCalendarUnits? })`. Each supports `.after`, `.before`, `.afterOrEqual`, `.beforeOrEqual`, `.between` with bounds typed as the value, an ISO string, or `v.ref(...)`. See [DateTime validation](../datetime/validation.md) for the full surface.                                                                                                                                                                                                                                                                    |
| **`PasswordField`** — [jump](#passwordfield)                   | `.min(n, options?)`, `.letters()`, `.mixedCase()`, `.numbers()`, `.symbols()`                                                                                                                                                                                                                                                                                                                                     |
| **Database rules** — [jump](#database-rules)                   | `.unique(column, options?)`, `.exists(column, options?)` on `StringField` and `NumberField` — async, checked against a column of a `table()` declaration                                                                                                                                                                                                                                                          |
| **Stubs (coming soon)** — [jump](#stub-rules-coming-soon)      | File: `image`, `mimes`, `mimeTypes`, `dimensions`, `fileSize`, `extensions` · Phone: `phone`                                                                                                                                                                                                                                                                                                                      |

> `v / ref` means the parameter accepts either a literal value or a `v.ref('path')` — see [Cross-field constraints](./cross-field.md).

---

## Universal field methods

These are inherited from `FieldValidator` and work on every field type — `StringField`, `NumberField`, `BooleanField`, `ArrayField`, `EnumField`, `InstantField`, `LocalDateField`, `LocalTimeField`, `LocalDateTimeField`, `ZonedDateTimeField`, `DurationField`, `PasswordField`, and on `SchemaValidator` (since schemas are fields too).

### Presence and shape

| Method                | Behaviour                                                                                          |
|-----------------------|----------------------------------------------------------------------------------------------------|
| `.required()`         | Field must be present on input. Resets any prior `.default()`. Missing → required error.           |
| `.optional()`         | Field may be absent. Key is omitted from output. Resets any prior `.default()`.                    |
| `.nullable()`         | Accept `null` as a valid input value. Orthogonal to required/optional.                             |
| `.default(value)`     | If field is missing on input, fill in `value`. Output always contains the key.                     |
| `.bail()`             | Positional — every rule pushed AFTER `.bail()` short-circuits **this field** on first failure. Other fields keep validating. |
| `.when(path, spec)`   | Conditionally apply rules based on another field's value. See [Cross-field](./cross-field.md).     |
| `.message(text)`      | Override the failure message of the immediately-preceding rule. Supports `:placeholder` syntax.    |
| `.rule(name, params?)`| Reference a named custom rule registered on the framework's `RuleRegistry`.                        |
| `.custom(fn)`         | Inline custom check. `fn` returns `true` or a string message. Sync or async.                       |

### Universal comparison rules

| Method                                             | Default message                 | Async? | Accepts `v.ref(...)` |
|----------------------------------------------------|---------------------------------|--------|----------------------|
| `.equalTo(value\|ref)`                             | `Must equal :reference.`        | No     | Yes                  |
| `.notEqualTo(value\|ref)`                          | `Must not equal :reference.`    | No     | Yes                  |
| `.deepEquals(value\|ref, options?)`                | `Must deep-equal :reference.`   | No     | Yes                  |
| `.notDeepEquals(value\|ref, options?)`             | `Must not deep-equal :reference.` | No   | Yes                  |

Comparison semantics for the **shallow** rules (`.equalTo` / `.notEqualTo`): `===` for primitives, `Date.getTime()` equality for `Date` instances. Objects and arrays compare by reference identity — use `.deepEquals` / `.notDeepEquals` for structural comparison.

Comparison semantics for the **deep** rules (`.deepEquals` / `.notDeepEquals`): structural deep equality. The comparison handles plain objects, arrays, `Date`, `Map`, `Set`, `RegExp`, typed arrays (`Uint8Array`, `Buffer`, etc.), cycles, and arbitrary nesting natively.

Primitives follow `Object.is` semantics, which diverges from `===` (and therefore from `.equalTo`) in two specific places: `NaN` compares equal to `NaN`, and `0` does **not** deep-equal `-0`. The first is almost always what you want; the second is worth knowing — `.equalTo(0)` accepts `-0` but `.deepEquals(0)` rejects it. Reach for `.equalTo` when you want the `===` behaviour for numbers, and `.deepEquals` when you want signed-zero precision (e.g. financial calculations that distinguish positive and negative zero).

The default mode is **non-strict** — `{a:1}` and `{a:1, b:undefined}` are equal, and a class instance compares equal to a plain object literal with the same own properties. Pass `{ strict: true }` to opt into **strict** mode, where `undefined` keys count, sparse vs. dense arrays differ, and class instances are unequal to plain object literals:

```typescript
v.schema({
    // Default — `{a:1}` and `{a:1, b:undefined}` are equal; class
    // instance compares equal to a literal with the same own props.
    settings: v.schema({...}).deepEquals(v.ref('originalSettings')),

    // Strict — `undefined` keys count, sparse vs. dense arrays
    // differ, class instances are unequal to literals.
    auditPayload: v.schema({...}).deepEquals(v.ref('storedAuditPayload'), { strict: true }),
});
```

When a `.deepEquals(v.ref('absent'))` reference resolves to `undefined`/`null` the rule fails with `Cannot compare to :reference because it is not provided.` — `.notDeepEquals` passes in the same situation (there is no value to collide with), mirroring the same asymmetry as `.equalTo` / `.notEqualTo`.

The `:reference` placeholder renders as the path name when a `v.ref(...)` is used, or the literal value otherwise. So `equalTo(v.ref('password'))` produces `"Must equal password."` by default, and `deepEquals(v.ref('originalSettings'))` produces `"Must deep-equal originalSettings."`.

---

## Built-in field-level errors

These fire from the framework itself (not from a rule class), but you can override their messages using the `<fieldPath>.<key>` convention.

| Key         | Fires when                                                  | Default message                          |
|-------------|-------------------------------------------------------------|------------------------------------------|
| `required`  | Field is `undefined` and `.required()` / no default.        | `The :attribute field is required.`      |
| `null`      | Field is `null` and the field is not `.nullable()`.         | For a field that must be sent: `The :attribute field is required.` For one that may be left out: `This :attribute must not be null.` |
| `type`      | Field is the wrong runtime type (e.g. number on a string).  | Per-field — see each field's section.    |
| `maxStringLength` | A `v.string()` or `v.password()` value is longer than the [string ceiling](#framework-level-string-ceiling) in force. | `The :attribute field cannot be longer than 65536 characters.` (the ceiling in force) |
| `maxBytes`  | A `v.string({ maxBytes })` value takes more UTF-8 bytes than its `maxBytes`. | `The :attribute field cannot be larger than 1024 bytes.` (the field's `maxBytes`) |
| `nulCharacter` | A `v.string()` value holds a NUL character (`U+0000`), which PostgreSQL stores in no text, unless the field was built with [`allowNulCharacter`](./schemas-and-fields.md#vstring-allownulcharacter--a-nul-character). | `The :attribute field must not contain a NUL character.` |
| `maxArrayItems` | A `v.array(...)` value has more items than the [item cap](#framework-level-item-cap) in force. | `The :attribute field cannot contain more than 1000 items.` (the cap in force) |

`maxStringLength`, `maxBytes` and `maxArrayItems` run after the type check and before any rule, and `nulCharacter` after them and before any rule, so a value they refuse gets that one error.

A [database rule's](#database-rules) value check reports under `type` too, with `The :attribute is invalid.`, when the value is one the checked column cannot hold.

**A `null` on a field that must be sent is worded as the field being required.** A field that must be sent is one with neither `.optional()` nor `.default()`. A form sends a field left empty as an empty string, which the `ConvertEmptyStringsToNull` input transform turns into `null`, and to the person filling in the form that is a required field not filled in. So for such a field the message is the `null` key's if you wrote one, else the `required` key's, else `The :attribute field is required.`: one `required` message covers a field that is missing and one that is sent empty. A field that may be left out (`.optional()`, or one with a default) uses the `null` key's message or `This :attribute must not be null.`, since there the caller chose to send a value the field refuses. Either way the error is a null rejection: what passes and what fails does not change.

Example override in `RequestValidation.messages()`:

```typescript
return {
    'email.required': 'Email is required to sign up.',   // missing, or sent empty
    'email.type':     'Email must be text.',
};
```

---

## `StringField`

Type check rejects non-strings with `The :attribute field must be a string.`

### Length

| Method            | Default message                              | Async? |
|-------------------|----------------------------------------------|--------|
| `.min(n)`         | `Must be at least :min characters.`          | No     |
| `.max(n)`         | `Must be no more than :max characters.`      | No     |
| `.size(n)`        | `Must be exactly :size characters.`          | No     |

#### What "length" means

By default, length rules count **Unicode code points** — one emoji is one character, one CJK glyph is one character. This matches modern DB character semantics (utf8mb4 VARCHAR(N), Postgres `text`) and what a user expects from a "max characters" limit. It deliberately does NOT count UTF-16 code units (the raw `.length` property), which would treat `"🙂".length` as 2 and silently reject a four-emoji string from `.max(6)`.

Four units are available, picked per-rule via an optional `{ lengthUnit: ... }` options argument. Import the `LengthUnit` namespace from `voltis/validation` and pass a named member — that's the canonical way to name a unit:

```typescript
import { LengthUnit, v } from "voltis/validation";
```

| Member                  | What it counts                                                                                                                  | When to use                                                                                       |
|-------------------------|---------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------|
| `LengthUnit.CodePoints` | Unicode code points. One emoji = 1; combining marks count separately (decomposed accented char = 2).                            | **Default.** Matches Laravel's `mb_strlen` and most database character columns.                   |
| `LengthUnit.Graphemes`  | User-perceived characters (via `Intl.Segmenter`). Precomposed and decomposed accented chars both count as 1; ZWJ family emoji count as 1. | Social-post limits, chat displays — anywhere the rendered character is the unit a user expects.    |
| `LengthUnit.Bytes`      | UTF-8 byte length. One emoji is typically 4 bytes; precomposed accented chars are 2 bytes; ASCII is 1 byte each.                | HTTP body budgets, cookie / header size caps, JSON payload limits, byte-counting DB columns.       |
| `LengthUnit.CodeUnits`  | UTF-16 code units (raw `value.length`). One emoji = 2.                                                                          | Back-compat with code that's intentionally budgeting against the in-memory string representation. |

The options-object is **per-rule**, so each `.min`, `.max`, `.size` carries its own unit independently — no field-level state, no ordering surprises:

```typescript
// Code-point default — recommended for most cases.
v.string().max(280);

// Strict user-perceived length — handles combining marks correctly.
v.string().max(280, { lengthUnit: LengthUnit.Graphemes });

// UTF-8 byte budget — enforce an HTTP-body-style storage limit.
v.string().max(64_000, { lengthUnit: LengthUnit.Bytes });

// Mix units across rules: at least 2 user-perceived characters,
// at most 16 UTF-8 bytes of storage.
v.string()
    .min(2,  { lengthUnit: LengthUnit.Graphemes })
    .max(16, { lengthUnit: LengthUnit.Bytes     });
```

The same options argument is available on `v.password().min(n, options?)`.

### Framework-level string ceiling

Independent of `.max(n)`, every `v.string()` and `v.password()` field is held to a framework-level ceiling on its length. It runs after the type check and before any rule, so a value over it is refused with a single error before a pattern, a [database rule](#database-rules) or a password hash reads it.

The ceiling is configured in `config/validation.ts` via `maxStringLength` (default `65536`), counted in characters: Unicode code points, as `.max(n)` counts by default. The setting is optional, and a value that is present but not a whole number of at least 1 fails the boot with `ValidationConfigInvalidError`. Over the ceiling, the field emits a single error with the ceiling inlined:

```
The :attribute field cannot be longer than 65536 characters.
```

A `.max(n)` or `.size(n)` higher than the ceiling raises it to `n` for that field; a lower one leaves it where it is. `v.string({ maxBytes })` holds the field to that many UTF-8 bytes in its place, and refuses a larger value with:

```
The :attribute field cannot be larger than 1024 bytes.
```

Override the messages via the custom-message keys `<path>.maxStringLength` and `<path>.maxBytes`, which match the setting and the option. A value over the ceiling in force gets the ceiling's message even on a field with `.max(n)`. See [Schemas and fields → Framework-level string ceiling](./schemas-and-fields.md#framework-level-string-ceiling) for when to raise it, the byte limit, and how it meets `.max(n)`.

### Email

```typescript
v.string().email();                       // basic HTML5/WHATWG-style pattern
v.string().email({ strict: true });       // RFC-style strict parsing
v.string().email({ noWarnings: true });   // RFC, plus rejects leading/trailing/double dots
v.string().email({ dns: true });          // verifies MX records (async, 8s timeout)
v.string().email({ dns: true, dnsTimeoutMs: 3000 });  // tighten the DNS deadline
v.string().email({ spoof: true });        // rejects mixed Latin + non-Latin scripts
v.string().email({ strict: true, dns: true, spoof: true }); // combine
```

| Option         | Behaviour                                                                              |
|----------------|----------------------------------------------------------------------------------------|
| `strict`       | RFC 5321-ish structural check — at least one dot in the domain, no IP-literal hosts.   |
| `noWarnings`   | Like `strict`, but additionally rejects double dots and leading/trailing dots in the local part. |
| `dns`          | Async — issues a DNS MX lookup against the email's domain. Fails if no MX records.     |
| `dnsTimeoutMs` | Override the MX lookup deadline in milliseconds. Default `8000`. Only meaningful with `dns: true`. |
| `spoof`        | Detects Latin + non-Latin character mixing in the local part (homograph protection).   |

Default failure message in all cases: `Must be a valid email address.` (or `Email domain has no mail server.` for `dns`, or `Email contains characters from mixed scripts.` for `spoof`). A timed-out DNS lookup produces the same `Email domain has no mail server.` message as an empty MX record set — userland (and any attacker) cannot distinguish a slow resolver from a domain that genuinely doesn't accept mail.

The DNS deadline exists to defend against request-stalling: without it, a submitted domain whose authoritative name server is slow or unresponsive would block the validating request for the full OS-level resolver timeout (typically 30+ seconds), letting hostile input exhaust server concurrency. 8 seconds is long enough for healthy resolvers under load and short enough that a broken or hostile domain can't be weaponised. Tune `dnsTimeoutMs` down for latency-sensitive endpoints, or up if you're talking to known-slow internal DNS infrastructure.

### Character class

| Method               | Default message                                                          |
|----------------------|--------------------------------------------------------------------------|
| `.alpha()`           | `Must contain only letters.`                                             |
| `.alphaNumeric()`    | `Must contain only letters and numbers.`                                 |
| `.alphaDash()`       | `Must contain only letters, numbers, dashes, and underscores.`           |
| `.lowercase()`       | `Must be lowercase.`                                                     |
| `.uppercase()`       | `Must be uppercase.`                                                     |

### Substring

| Method                       | Default message                  |
|------------------------------|----------------------------------|
| `.startsWith(prefix)`        | `Must start with ":prefix".`     |
| `.endsWith(suffix)`          | `Must end with ":suffix".`       |
| `.contains(needle)`          | `Must contain ":needle".`        |

### Allowed values

| Method                       | Default message                  |
|------------------------------|----------------------------------|
| `.in(values)`                | `Must be one of: :values.`       |
| `.notIn(values)`             | `Must not be one of: :values.`   |

`values` is `readonly string[]`. `:values` renders as a comma-separated list.

### Regex

| Method                              | Default message              |
|-------------------------------------|------------------------------|
| `.regex(pattern, fallbackMessage?)` | `Format is invalid.`         |
| `.notRegex(pattern)`                | `Format is invalid.`         |
| `.matches(pattern, fallbackMessage?)` | `Format is invalid.`       |

`.matches(...)` and `.regex(...)` are the same rule under different names. Use whichever reads better at the call site.

A pattern you pass runs on the request's input, on the same thread that serves every other request. A pattern that can backtrack, such as one with a repetition inside a repetition (`^(a+)+$`) or alternatives that can match the same text, can take seconds on input built to make it fail slowly, and holds up the whole server while it runs. Write patterns without nested or overlapping repetition, and put a length limit ahead of the pattern with `.bail()`, so a longer value is refused before the pattern sees it. Without one, the value a pattern sees is bounded only by the [string ceiling](#framework-level-string-ceiling), 65,536 characters by default:

```ts
v.string().bail().max(64).regex(/^[A-Z]{2}-\d+$/u);
```

The framework's own patterns, behind `.email()`, `.slug()`, the identifier and address formats and the date and time fields, take time linear in the input's length.

### Identifiers and well-known formats

| Method        | Default message                  |
|---------------|----------------------------------|
| `.ulid()`     | `Must be a valid ULID.`          |
| `.uuid()`     | `Must be a valid UUID.`          |
| `.url()`      | `Must be a valid URL.`           |
| `.ip()`       | `Must be a valid IP address.`    |
| `.ipv4()`     | `Must be a valid IPv4 address.`  |
| `.ipv6()`     | `Must be a valid IPv6 address.`  |
| `.macAddress()` | `Must be a valid MAC address.` |
| `.json()`     | `Must be valid JSON.`            |
| `.slug()`     | `Must be a valid slug.`          |

A "slug" is `^[a-z0-9](?:-?[a-z0-9])*$` — a non-empty lowercase alphanumeric string with hyphens only as single internal separators (no leading, trailing, or consecutive hyphens). `.url()` accepts only `http:` and `https:` schemes.

---

## `NumberField`

Type check rejects non-numbers and NaN with `The :attribute field must be a number.`

### Value comparisons

Every comparison method accepts `number | FieldReference<number>`.

| Method                                   | Default message                                  |
|------------------------------------------|--------------------------------------------------|
| `.min(value\|ref)`                       | `Must be at least :min.`                         |
| `.max(value\|ref)`                       | `Must be no more than :max.`                     |
| `.between(low\|ref, high\|ref)`          | `Must be between :min and :max.`                 |
| `.greaterThan(value\|ref)`               | `Must be greater than :reference.`               |
| `.lessThan(value\|ref)`                  | `Must be less than :reference.`                  |
| `.greaterThanOrEqual(value\|ref)`        | `Must be greater than or equal to :reference.`   |
| `.lessThanOrEqual(value\|ref)`           | `Must be less than or equal to :reference.`      |

`.between(low, high)` rejects an inverted range (`low > high`) at construction time when both bounds are literal numbers — a schema with `.between(10, 1)` throws the moment it's built rather than producing mysterious always-invalid failures at request time. The same guard runs on `ArrayField.between(low, high)` (always literal) and on every datetime validator's `.between(low, high)` when both bounds are concrete typed instances (`LocalDate.of(...)`, `Instant.fromIso(...)`, `Duration.ofMinutes(...)`, etc.). Bounds expressed via `v.ref(...)` (or string-typed bounds parsed at runtime) are intentionally exempt — their values aren't known until validation runs, and a deferred inversion can legitimately depend on user input.

**Non-finite literal bounds are also rejected at construction time across every numeric comparison rule.** `.min(NaN)`, `.max(NaN)`, `.between(NaN, _)` / `.between(_, NaN)`, `.greaterThan(NaN)`, `.lessThan(NaN)`, `.greaterThanOrEqual(NaN)`, and `.lessThanOrEqual(NaN)` would all otherwise silently misconfigure the rule — every IEEE 754 comparison with `NaN` returns `false`, so the bound/threshold becomes a no-op and the schema accepts inputs it was never meant to. `Infinity` and `-Infinity` are rejected for the same reason: they almost always indicate a typo or arithmetic accident (use `.finite()` to reject infinite *inputs*, but never as a *bound*; drop the rule entirely if you genuinely want one side unbounded). `v.ref(...)` bounds are exempt — their effective value is resolved at validation time, where a missing or invalid reference produces a clean `Cannot compare to :reference` failure.

### Shape

| Method              | Default message                 |
|---------------------|---------------------------------|
| `.integer()`        | `Must be an integer.`, or `Must be an integer between :min and :max.` for an integer past the safe range |
| `.finite()`         | `Must be a finite number.`      |
| `.positive()`       | `Must be a positive number.`    |
| `.negative()`       | `Must be a negative number.`    |
| `.multipleOf(d)`    | `Must be a multiple of :divisor.` |

`Infinity` and `-Infinity` pass the basic type check; reject them with `.finite()` if your domain forbids them. `.positive()` rejects zero; use `.greaterThanOrEqual(0)` for non-negative.

`.integer()` takes a safe integer, from `-9007199254740991` to `9007199254740991` (`Number.MIN_SAFE_INTEGER` to `Number.MAX_SAFE_INTEGER`): `2 ** 53 - 1` passes and `2 ** 53` fails, on either sign. A fraction or an infinity fails with `Must be an integer.`, and an integer past that range — `2 ** 53`, `1e21`, or `9007199254740993`, which arrives as the number `9007199254740992` — with `Must be an integer between -9007199254740991 and 9007199254740991.` Past the range a number has already lost integer precision, so an id read from a request could name another row than the one the client sent. One custom message replaces both, whether a `messages()` entry for `<field>.integer` or `.integer().message(...)`, and its `:min` and `:max` are filled for either failure.

#### `.multipleOf(d)` — IEEE 754 decimal support

The divisor must be a **positive, finite number**. Zero, negative, `NaN`, and `Infinity` divisors throw at schema-construction time so the misconfiguration surfaces when the schema is wired, not on every incoming request.

Decimal divisors are fully supported:

```typescript
v.number().multipleOf(5);     // integer step
v.number().multipleOf(0.1);   // accepts 0.3, 0.6, 0.9, 10.0, -0.3, ...
v.number().multipleOf(0.05);  // accepts 0.25, 1.05, ...
v.number().multipleOf(0.01);  // currency-style two-decimal step
```

A naïve `value % divisor === 0` check is incorrect for decimal divisors because `0.1` (and most decimal fractions) aren't exactly representable in IEEE 754 — `0.3 % 0.1` is `0.09999999999999998`, not `0`. The rule performs an epsilon-tolerant check that accepts the two valid floating-point shapes of a true multiple (remainder near zero, or remainder near divisor) with a tolerance scaled to the operand magnitudes. The check is symmetric for negative values, so `(-0.3)` validates correctly against `multipleOf(0.1)`.

`NaN` and `Infinity` are rejected — they are never multiples of any finite divisor.

---

## `BooleanField`

Type check rejects non-booleans with `The :attribute field must be a boolean.` No coercion — `"true"` or `1` are rejected. Normalise in `RequestValidation.prepare()` if your client sends strings.

No rules beyond the universal chain.

---

## `ArrayField`

Type check rejects non-arrays with `The :attribute field must be an array.`

Each item is validated against the inner field (or schema) supplied to `v.array(...)`. Item errors emit at indexed paths (`tags.0`, `tags.1`, etc.). Custom messages can target indices directly or use wildcards (`tags.*.name`) — see [Messages and errors](./messages-and-errors.md#wildcard-matching).

### Array-level rules

| Method                            | Default message                          |
|-----------------------------------|------------------------------------------|
| `.min(n)`                         | `Must have at least :min items.`         |
| `.max(n)`                         | `Must have no more than :max items.`     |
| `.between(low, high)`             | `Must have between :min and :max items.` |
| `.size(n)`                        | `Must contain exactly :size items.`      |
| `.unique()`                       | `Items must be unique.`                  |
| `.unique(selector)`               | `Items must be unique.`                  |
| `.unique({ compare })`            | `Items must be unique.`                  |
| `.uniqueByReference()`            | `Items must be unique.`                  |
| `.uniqueByReference(selector)`    | `Items must be unique.`                  |

`.unique()` defaults to **deep structural equality** so two object instances with the same shape are correctly treated as duplicates — the right behaviour for the common case of arrays of JSON-shaped objects. Three call shapes:

```typescript
// Default — deep structural equality on the whole item.
v.array(v.schema({ id: v.number() })).unique();
// [{ id: 1 }, { id: 1 }] → duplicate (despite being distinct instances)

// Selector — project each item, deep-dedup on the projection.
v.array(v.schema({ id: v.number(), name: v.string() })).unique(item => item.id);

// Custom comparator — fully general pairwise predicate. Use when
// equality can't be expressed as a projection (case-insensitive
// strings, tolerance-based floats, locale-aware comparison, ...).
v.array(v.string()).unique({
    compare: (left, right) => left.toLowerCase() === right.toLowerCase(),
});
```

Object key order doesn't matter (`{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` collide), arrays are order-significant (`[1, 2]` and `[2, 1]` don't collide), `Date` instances are compared by `getTime()`, and `NaN` items all collide with each other. The deep path runs in O(n) via a structural-hash helper; the custom-comparator path runs in O(n²) because there's no way to derive a hash from a bivariate predicate.

`.uniqueByReference()` opts into **reference equality** (the underlying `Set`'s `SameValueZero` semantics). For primitives this is observationally identical to `.unique()`; for objects, it treats every distinct instance as a different item even when their contents match. Use only when uniqueness is genuinely defined by instance identity — e.g. arrays of framework-owned service instances, DOM nodes — not for plain JSON-shaped data.

```typescript
v.array(v.schema({ id: v.number() })).uniqueByReference();
// [{ id: 1 }, { id: 1 }] → valid (two distinct references)
```

Cyclic items aren't supported on the deep path; the canonical-hash helper throws a clear error pointing the user at a selector or a custom comparator. Validation payloads are almost always acyclic JSON so this rarely matters in practice.

### Framework-level item cap

Independent of `.max(n)`, every `v.array(...)` field is also subject to a framework-level cap on the number of items it will iterate. The cap runs before per-item validation, so an oversized input is rejected without allocating per-item validation state.

The cap is configured in `config/validation.ts` via `maxArrayItems` (default `1000`) and emits a single error at the field path, with the configured limit inlined into the message:

```
The :attribute field cannot contain more than 1000 items.
```

Like the other built-in messages (`required`, `type`, `null`), only `:attribute` is substituted. Override the whole message via the custom-message key `<path>.maxArrayItems` — matching the config key so the two names are easy to remember together.

An explicit `.max(n)`, `.between(_, n)`, or `.size(n)` higher than the framework default lifts the iteration cap for that field on a per-route basis — no global config change required. The cap is lifted upward but never lowered. See [Schemas and fields → Framework-level item cap](./schemas-and-fields.md#framework-level-item-cap) for the full rationale and interaction with the chainable rules.

A declared upper bound is checked before the items as well. An array longer than its `.max(n)`, `.between(_, n)` or `.size(n)` fails with that rule's own message alone, and no item is validated — see [Schemas and fields → A declared bound is checked before the items](./schemas-and-fields.md#a-declared-bound-is-checked-before-the-items).

---

## `EnumField`

`v.enum(values)` validates against an explicit list of allowed values supplied to the constructor. The type check rejects anything not in the list:

```
The :attribute field must be one of: <comma-separated allowed values>.
```

Pass the array `as const` for the inferred output type to narrow to the literal union (e.g. `'admin' | 'user'`) rather than widening to `string`.

No rules beyond the universal chain — the allowed-values check happens at type-check time, before any rule runs.

---

## DateTime validators

The validation module exposes **six** chainable datetime validators — one per immutable type in `voltis/datetime`. Each takes an options object at construction and produces an instance of the corresponding type as output (never `Date`, never `string`).

```typescript
// Illustrative — the signatures, not runnable code
import { Instant, LocalDate, Duration } from 'voltis/datetime';

v.instant({ format?, precision? }).required();           // → Instant
v.localDate({ format? }).required();                      // → LocalDate
v.localTime({ format?, precision? }).required();          // → LocalTime
v.localDateTime({ format?, precision? }).required();      // → LocalDateTime
v.zonedDateTime({ format?, requireZoneSuffix? }).required();// → ZonedDateTime
v.duration({ allowCalendarUnits? }).required();           // → Duration
```

### Construction options

| Validator | `format` | `precision` | Other |
|---|---|---|---|
| `v.instant()` | Voltis token override (interpreted as UTC) | `'seconds'` / `'milliseconds'` | — |
| `v.localDate()` | Voltis token override | — | — |
| `v.localTime()` | Voltis token override | `'seconds'` / `'milliseconds'` | — |
| `v.localDateTime()` | Voltis token override | `'seconds'` / `'milliseconds'` | — |
| `v.zonedDateTime()` | Voltis token override (interpreted in `config('app.timezone')`) | — | `requireZoneSuffix: boolean` |
| `v.duration()` | — | — | `allowCalendarUnits: boolean` |

The format-token grammar is shared with `.format(token)` on each `voltis/datetime` type — see [Formatting](../datetime/formatting.md#format-tokens--formattoken--locale-) for the full reference.

### Comparison rules

Every datetime validator inherits the same five comparison methods. Bounds accept the value type, an ISO string, or a `v.ref('path')`.

| Method                          | Default message                       |
|---------------------------------|---------------------------------------|
| `.after(boundary)`              | `Must be after :reference.`           |
| `.before(boundary)`             | `Must be before :reference.`          |
| `.afterOrEqual(boundary)`       | `Must be on or after :reference.`     |
| `.beforeOrEqual(boundary)`      | `Must be on or before :reference.`    |
| `.between(low, high, { inclusive? })` | `Must be between :min and :max.` |

`:reference` renders as the path name (for refs) or the canonical ISO form of the bound (for literal values). The `{ inclusive }` option on `.between` defaults to `true`; pass `false` for a half-open `[low, high)` range.

**Inverted-range guard.** `between(low, high)` throws at schema-construction time when both bounds are concrete typed instances and `low > high`. Schemas with `.between(LocalDate.of(2024, 12, 31), LocalDate.of(2024, 1, 1))` throw the moment they're built rather than failing at request time. Bounds expressed as ISO strings or `v.ref(...)` are exempt — their effective value is only known at runtime.

**Calendar-units rejection.** `v.duration({ allowCalendarUnits: false })` rejects inputs carrying year or month components with the message `The :attribute field must not contain year or month components.` This is useful for fields that must be a fixed-length duration (e.g. a session timeout).

For the full validator surface — worked examples, format-token integration, error-message customisation — see the dedicated **[DateTime validation](../datetime/validation.md)** doc.

---

## `PasswordField`

A string field with extra composition rules. Type check rejects non-strings with `The :attribute field must be a string.`

`.min(n, options?)` (length) reuses `StringField`'s implementation under the hood — `.min` here is the string-length minimum, not a numeric minimum. The same `{ lengthUnit: LengthUnit.CodePoints | LengthUnit.Graphemes | LengthUnit.Bytes | LengthUnit.CodeUnits }` options argument is available — see the [StringField length section](#length) for the unit semantics.

| Method            | Default message                                              |
|-------------------|--------------------------------------------------------------|
| `.min(n)`         | `Must be at least :min characters.`                          |
| `.letters()`      | `Must contain at least one letter.`                          |
| `.mixedCase()`    | `Must contain both upper and lower case letters.`            |
| `.numbers()`      | `Must contain at least one digit.`                           |
| `.symbols()`      | `Must contain at least one symbol.` (non-alphanumeric, non-whitespace) |

The full standard combo:

```typescript
v.password().required().min(12).letters().mixedCase().numbers().symbols();
```

No "breached password" / remote API check is shipped — that's intentionally out of scope.

The field is held to the [string ceiling](#framework-level-string-ceiling) before its rules run. It has no `.max(n)`, so a password longer than the ceiling (65,536 characters by default) is refused before it is checked or hashed.

---

## Database rules

`StringField` and `NumberField` check a value against a column of a `table()` declaration, with one query on the write side of the table's connection. The column is passed by reference (`users.email`), never by name:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { v } from 'voltis/validation';

v.schema({
    email:  v.string().bail().email().unique(users.email),
    teamId: v.number().bail().integer().exists(teams.id),
});
```

| Method                          | Default message                           | Async? |
|---------------------------------|-------------------------------------------|--------|
| `.unique(column, options?)`     | `The :attribute has already been taken.`  | Yes    |
| `.exists(column, options?)`     | `The selected :attribute is invalid.`     | Yes    |

- **`.unique()` options:** `ignore` (the primary key of the row being updated) and `where` (a boolean expression over the same table).
- **`.exists()` options:** `where` alone.
- **Which columns:** a string field checks `text`, `varchar`, `citext` and `uuid` columns and a plain `bigint()` or `bigserial()`; a number field checks `smallint()`, `integer()`, `serial()` and an int8 read as a number (`bigint().asNumber()`, which `idPrimaryKey()` and `foreignId()` declare). The types refuse the rest.
- **The value check:** ahead of the query, a value the column cannot hold fails under `type` with `The :attribute is invalid.`, and is never sent.
- **Retired rows:** on a table with the `softDeletes` option, `.unique()` counts retired rows too, and `.exists()` leaves them out.
- **`.unique()` is a pre-check.** The table's unique constraint is what stops a duplicate insert.

See [Database rules](./database-rules.md) for the options, which columns each field can check, the value check, retired rows, and the duplicate-key race.

---

## Stub rules (coming soon)

**Not yet implemented — planned for a future release.** File-upload and phone-number validation are coming, and the names below are the rules they are planned to bring. None of them works today:

- **Nothing is registered under these names.** A `.rule('image')` finds no rule, and the validation run throws: in a form request or a command validation, `No validation rule registered under the name 'image'.` It is a thrown error, not a validation failure.
- **`v.file()` and `v.phone()` are not supported yet: calling either one throws** (`FileFieldNotSupportedError` or `PhoneFieldNotSupportedError`). See [Schemas and fields — file and phone](./schemas-and-fields.md#file-and-phone--coming-soon).

### File rules (coming soon)

| Name         | Purpose                                                              |
|--------------|----------------------------------------------------------------------|
| `image`      | The uploaded file is a recognised image format.                      |
| `mimes`      | The uploaded file has one of the specified MIME types.               |
| `mimeTypes`  | Alias of `mimes` with explicit MIME-type strings.                    |
| `dimensions` | The uploaded image has specified width/height constraints.           |
| `fileSize`   | The uploaded file is within the specified byte-size range.           |
| `extensions` | The uploaded file has one of the specified filename extensions.      |

### Phone rules (coming soon)

| Name     | Purpose                                                  |
|----------|----------------------------------------------------------|
| `phone`  | The value is a valid phone number (format TBD).          |

---

## Custom rules

For domain-specific validation, define a rule class and register it under a name:

```typescript
v.string().required().rule('postcode', { country: 'GB' });
```

See [Custom rules](./custom-rules.md) for the full pattern (class definition, DI injection, service-provider registration).

---

## Related

- [Schemas and fields](./schemas-and-fields.md) — the field types these rules chain onto, and presence, nullability and defaults.
- [Database rules](./database-rules.md) — `.unique()` and `.exists()` in full: options, columns, the value check and the duplicate-key race.
- [Messages and errors](./messages-and-errors.md) — overriding any default message here, `:placeholder` substitution, and `.bail()`.
- [Cross-field constraints](./cross-field.md) — `v.ref(...)` for the comparison rules marked as accepting one.
- [Custom rules](./custom-rules.md) — rules of your own, registered by name and resolved through the container.
- [DateTime validation](../datetime/validation.md) — the datetime validators' full surface.
- [Request size limits](../core-concepts/http/request-size-limits.md) — the body cap that bounds a whole request before the string ceiling and the item cap bound one field.
