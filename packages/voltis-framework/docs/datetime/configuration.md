# Configuration

The DateTime module is driven by two userland config files. The framework follows a **no hidden config** rule: every tunable lives in a visible file under `config/`, never in a framework-side default that callers have to discover.

Missing keys cause a fatal boot error — `DateTimeConfigMissingError` for the two `datetime.*` keys (caught eagerly by `DateTimeFrameworkModule.boot()`), `DefaultZoneMissingError` for `app.timezone` (caught lazily the first time the default-zone resolver runs). A misconfigured app fails loudly at startup rather than silently picking a default that doesn't match the developer's intent.

---

## At a glance

- `config/app.ts` — declares the cross-cutting application defaults: `timezone` and `locale`.
- `config/datetime.ts` — declares DateTime-specific tunables: `iso.precision` and `weekStart`.
- Both files are populated from `env.schema.ts` for the env-backed values (timezone, locale), and from typed enum constants for the rest.
- `DateTimeFrameworkModule.boot()` reads every required key eagerly at boot time. If a key is missing, boot fails with `DateTimeConfigMissingError`.
- The framework never shadows a userland value — a missing key is an error, not a fallback.

---

## The two config files

### `config/app.ts` — cross-cutting application defaults

The timezone and locale aren't DateTime-specific — they're application-wide concerns that affect logging, format helpers, and any other module that reads them. They live in `config/app.ts` alongside the rest of the application identity.

```typescript
// app/config/app.ts
import { env } from 'voltis/config';
import type { ApplicationEnvironment } from 'voltis/config';

export const appConfig = {
    name: env<string>('APP_NAME', 'My Voltis Application'),
    environment: env<ApplicationEnvironment>('APP_ENV', 'development'),
    debug: env<boolean>('APP_DEBUG', false),
    hostname: env<string>('APP_HOSTNAME', '0.0.0.0'),
    port: env<number>('APP_PORT', 80),
    url: env<string>('APP_URL', 'http://127.0.0.1:80'),
    timezone: env<string>('APP_TIMEZONE', 'UTC'),
    locale: env<string>('APP_LOCALE', 'en-GB'),
};
```

The matching `env.schema.ts` entries:

```typescript
// app/env.schema.ts
import { defineEnvSchema } from 'voltis/config';

export const envSchema = defineEnvSchema({
    // ...
    APP_TIMEZONE: {
        type: 'string',
        default: 'UTC',          // IANA zone name
    },
    APP_LOCALE: {
        type: 'string',
        default: 'en-GB',        // BCP-47 locale
    },
    // ...
});
```

### `config/datetime.ts` — DateTime-specific tunables

```typescript
// app/config/datetime.ts
import { IsoPrecision, Weekday } from 'voltis/datetime';

export const datetimeConfig = {
    iso: {
        precision: IsoPrecision.Milliseconds, // 'seconds' | 'milliseconds'
    },
    weekStart: Weekday.Monday,                // affects startOfWeek / endOfWeek
} as const;
```

Using the typed enum constants (`IsoPrecision.Milliseconds`, `Weekday.Monday`) rather than string literals catches typos at type-check time — a misspelled `'mondy'` would compile if the field were typed as a plain string.

---

## Configured values

| Key | Type | Description | Default in template |
|---|---|---|---|
| `app.timezone` | IANA zone string | Default zone for every `zone?` parameter that's omitted (`Clock.today()`, `LocalDate.today()`, `ZonedDateTime.now()`, validator format-coercion). | `'UTC'` |
| `app.locale` | BCP-47 locale string | Default locale for `.format(token)` calls — affects locale-aware tokens (month names, weekday names, AM/PM marker). | `'en-GB'` |
| `datetime.iso.precision` | `'seconds' \| 'milliseconds'` | Default sub-second precision for `toIso()` and `toJSON()`. Overridable per call via `{ precision }`. | `'milliseconds'` |
| `datetime.weekStart` | `Weekday` | First day of the calendar week. Affects `LocalDate.startOfWeek()` and `endOfWeek()`. | `'monday'` (ISO 8601 standard) |

### `app.timezone` — the default zone

Every method in the module that takes an optional `zone?` parameter falls back to this value:

```typescript
LocalDate.today();                  // reads config('app.timezone')
LocalDate.today('Europe/London');   // explicit zone — config ignored

Clock.today();                      // reads config('app.timezone')
Clock.zonedNow();                   // reads config('app.timezone')
ZonedDateTime.now();                // reads config('app.timezone')
```

The lookup chain is:

1. Method receives an explicit `zone?` argument → use that.
2. Method falls back to `config('app.timezone')` → use that.
3. Config key unset → throw `DefaultZoneMissingError`.

The framework's `env.schema.ts` defaults `APP_TIMEZONE` to `'UTC'`, so step 3 only fires when userland has actively removed the schema default — never silently.

### `app.locale` — the format-only locale

Locale handling in v1 is deliberately narrow. It only affects locale-aware format tokens — month names (`MMMM`), weekday names (`EEEE`), the AM/PM marker (`a`). It does **not** affect:

- `toHumanRelative()` phrasing (English-only in v1).
- `Duration.toHuman()` phrasing (English-only in v1).
- ISO 8601 wire formats (always locale-agnostic).
- Validator error messages (separate i18n concern handled by the validation module).

```typescript
const date = LocalDate.of(2024, 6, 15);

date.format('EEEE');                            // → 'Saturday'  (default locale)
date.format('EEEE', { locale: 'fr-FR' });       // → 'samedi'    (per-call override)
date.format('EEEE', { locale: 'de-DE' });       // → 'Samstag'
```

### `datetime.iso.precision` — default precision for `toIso()`

Controls whether `toIso()` includes the `.SSS` millisecond component when no per-call override is supplied:

```typescript
const instant = Instant.fromIso('2024-06-15T12:00:00.123Z');

// With datetime.iso.precision = 'milliseconds' (the default):
instant.toIso();                            // → '2024-06-15T12:00:00.123Z'
instant.toIso({ precision: 'seconds' });    // → '2024-06-15T12:00:00Z'  (explicit override)

// With datetime.iso.precision = 'seconds':
instant.toIso();                            // → '2024-06-15T12:00:00Z'  (truncated)
instant.toIso({ precision: 'milliseconds' });// → '2024-06-15T12:00:00.123Z'
```

Truncation at `seconds` precision drops non-zero millis — it does not round. `12:00:00.999Z` at `seconds` precision is `12:00:00Z`. The truncation is deterministic and consistent across every type with sub-second precision.

### `datetime.weekStart` — start of the calendar week

Affects `LocalDate.startOfWeek()` and `LocalDate.endOfWeek()` when no per-call override is supplied:

```typescript
import { LocalDate, Weekday } from 'voltis/datetime';

// 2024-06-12 is a Wednesday.
const wed = LocalDate.of(2024, 6, 12);

// With datetime.weekStart = Weekday.Monday (ISO 8601 default):
wed.startOfWeek().toIso();                                     // → '2024-06-10' (Monday)
wed.endOfWeek().toIso();                                       // → '2024-06-16' (Sunday)

// Per-call override always wins over the config:
wed.startOfWeek({ weekStart: Weekday.Sunday }).toIso();        // → '2024-06-09' (Sunday)
```

Most calendar-driven UIs in the US start the week on Sunday; the rest of the world (and ISO 8601 itself) starts on Monday. Pick the value that matches your audience.

---

## Boot-time validation

`DateTimeFrameworkModule.boot()` reads every required `datetime.*` key eagerly when the framework boots. If any key is missing, boot fails with `DateTimeConfigMissingError`:

```
DateTimeConfigMissingError: Required DateTime config key 'datetime.iso.precision'
is not set. The DateTime module needs a 'config/datetime.ts' file in your app,
exporting an object with the canonical defaults. A new app made with 'bun create
voltis' has a complete 'config/datetime.ts', as does the starter in the Voltis
repository:
https://github.com/PointOneLabs/Voltis-Framework/blob/voltis@<version>/packages/create-voltis/template/config/datetime.ts.
Copy the missing setting from it, or the whole file if your app has none, then
start the app again.
```

The fix is always the same: copy the missing setting, or the whole file if your app has none, from the starter's `config/datetime.ts`:

```typescript
import { IsoPrecision, Weekday } from 'voltis/datetime';

export const datetimeConfig = {
    iso: { precision: IsoPrecision.Milliseconds },
    weekStart: Weekday.Monday,
} as const;
```

The error is a subclass of `DateTimeError`, so a userland exception handler registered against the module-level base catches it alongside every other DateTime-related throw:

```typescript
// shared/Interface/Exceptions/DateTimeExceptionHandler.ts
import type { Context } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';
import { DateTimeError } from 'voltis/datetime';

export class DateTimeExceptionHandler extends HttpExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        if (error instanceof DateTimeError)
        {
            return ExceptionReport.warn(error.message, { code: error.code });
        }

        return super.report(error, _context);
    }
}
```

See the broader handler-registration story in [Exception handling](../core-concepts/exception-handling.md). Every DateTime error subclasses `DateTimeError`, so a single handler registered for the module-level base catches the whole family via prototype-chain dispatch.

---

## The "no hidden config" rule

Every tunable that affects DateTime behaviour lives in a userland file you can read, edit, or grep for. There are no hidden framework-side defaults for the configurable values — if the key isn't in `config/datetime.ts` or `config/app.ts`, the framework fails loudly at boot.

This is deliberate. The most common confusion in datetime-handling code comes from "where did this default come from?" — a UTC offset, a week-start convention, a precision setting that doesn't match what the developer expected. Putting every tunable in a userland file makes the answer always `grep -r config/`.

The trade-off is one extra file (and a few env vars) to keep in sync. The framework's `create-voltis` template ships both files populated with sensible defaults, so a fresh project never has to think about this on day one.

### What's *not* configurable

Some values are deliberately not exposed as config keys because making them configurable would have no defined semantics:

- The Gregorian average constants used by `Duration.compareTo()` and `Duration.total('months' | 'years')` are baked in. They're documented in [Durations](./durations.md) — userland that needs calendar-correct totals applies the duration to an `Instant` instead.
- The DST disambiguation default (`'compatible'`) is fixed at the API level. Per-call override is the right granularity — a single app-wide default would be the wrong choice for half its call sites.
- The "just now" threshold for `toHumanRelative()` defaults to 5 seconds and is overridable per call. There's no config key — formatting decisions belong at the call site, not in global config.

---

## Sync between example-app and template

The framework ships two reference apps:

- `apps/example-app/` — the development sandbox that exercises new framework features.
- `packages/create-voltis/template/` — the canonical blueprint scaffolded by `create-voltis`.

Both files (`config/app.ts` and `config/datetime.ts`) are kept byte-for-byte in sync between the two, except for the `APP_NAME` placeholder (`'Voltis Example Application'` in the sandbox, `'{{applicationName}}'` in the template). Userland that runs `create-voltis` gets the same datetime defaults as the example app.

If you need to add a new `datetime.*` config key, update **both** files plus the env schema in lockstep — the example app catches integration issues that an out-of-sync template would only surface to actual users.

---

## See also

- [Configuration overview](../config/index.md) — for `env()`, `config()`, and the broader config bootstrap story
- [Environment variables](../config/env.md) — for `env.schema.ts`, `.env` precedence, and coercion
- [The type model](./type-model.md) — for the consumers of these config values
- [Clock and testing](./clock-and-testing.md) — for `config('app.timezone')` as the default-zone source
