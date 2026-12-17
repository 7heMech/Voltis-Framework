# Environment Variables

Voltis expects every environment variable the app reads to be declared once in `env.schema.ts` at the app root. At boot, the schema is validated against `Bun.env`, values are coerced to their declared types, and the frozen result is registered under the `env` namespace on the config store.

---

## `.env` files

Voltis relies on Bun's built-in `.env` loading — there is no custom loader. Bun automatically loads these files (highest precedence first):

1. `.env.${NODE_ENV}.local` (e.g. `.env.development.local`)
2. `.env.local` — not loaded when `NODE_ENV=test`
3. `.env.${NODE_ENV}` (e.g. `.env.production`)
4. `.env`

A variable already set in the process's environment, by the shell or a process manager, wins over every file: Bun reads a file's value only for a variable the environment does not hold.

Under [`voltis dev`](../console/dev.md#a-change-to-env), a change to `.env` restarts the server, which reads the env files afresh, and a variable set in the shell keeps its value.

Recommended usage:

- **`.env.example`** — committed. Lists every variable with safe placeholder values. Acts as documentation.
- **`.env`** — gitignored. Holds real values for local development. Copy from `.env.example` and edit.
- **`.env.local`** — gitignored. Per-developer overrides on top of `.env`. Useful when several people share a checkout.
- **`.env.production`** / **`.env.test`** — environment-specific overrides you may or may not commit depending on your setup. Keep secrets out.

`NODE_ENV` drives which environment-specific files Bun loads. Voltis does not set `NODE_ENV` for you — rely on your process manager, CI, or shell to set it. `APP_ENV` is a separate Voltis-specific variable that drives `app.isProduction()`, `app.isDevelopment()`, and `app.isTesting()`. They usually track each other; they don't have to.

The root `.gitignore` excludes `.env`, `.env.local`, and `.env.*.local` by default when you scaffold a new app via `create-voltis`.

---

## Declaring the schema

```typescript
// env.schema.ts
import { defineEnvSchema } from 'voltis/config';

export const envSchema = defineEnvSchema({
    APP_NAME:  { type: 'string',  default: 'My App' },
    APP_ENV:   { type: 'enum',    values: ['development', 'production', 'test'] as const, default: 'development' },
    APP_DEBUG: { type: 'boolean', default: false },
    APP_PORT:  { type: 'number',  default: 3000 },
    SECRET_KEY: { type: 'string', allowEmpty: false }, // required and must not be empty
    SENTRY_DSN: { type: 'string', optional: true }, // optional, may be undefined
});
```

`defineEnvSchema` is an identity function with full type inference — its only job is to give TypeScript the precise shape of your schema.

### Field types

| Type | Resolved value | Notes |
|---|---|---|
| `string`  | `string`  | Stored verbatim from `Bun.env`. |
| `number`  | `number`  | Parsed from plain decimal strings only. Whitespace, hex, exponent notation, `NaN`, and `Infinity` fail validation. |
| `boolean` | `boolean` | Truthy: `'true'`, `'1'`, `'yes'` (case-insensitive). Falsy: `'false'`, `'0'`, `'no'`. Anything else fails validation. |
| `enum`    | union of `values` | Must be declared with `values: [...] as const` to preserve literal types. |

### Field options

- `default` — used when the variable is missing from `Bun.env`.
- `optional: true` — the variable may be absent; resolved value becomes `undefined`.
- `allowEmpty: false` — string fields only. Rejects explicit empty values such as `SECRET_KEY=`.
- neither — required. Boot aborts when the variable is missing.

An explicitly empty value, such as `DB_PASSWORD=`, is treated as a provided value. For `string` fields it resolves to `""`; for `number`, `boolean`, and `enum` fields it must still pass that field type's validation.

The shipped `env.schema.ts` declares the mail server's login and the sender (`MAIL_HOST`, `MAIL_USERNAME`, `MAIL_PASSWORD`, `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`) with `allowEmpty: false`, so a line such as `MAIL_PASSWORD=` fails the boot. Leave the variable out, or comment its line out, when the mail server needs no login ([Mail — Configuration](../mail/configuration.md)).

Use `allowEmpty: false` when a string must be present and non-empty:

```typescript
export const envSchema = defineEnvSchema({
    SECRET_KEY: { type: 'string', allowEmpty: false },
});
```

---

## Reading env values

Use `env()` inside `config/*.ts` files (and `env.schema.ts`, trivially). Anywhere else it throws `EnvAccessError`.

> **`env()` is not available inside `Module.config()` hooks.** Those hooks run after the loading phase ends, so `env()` throws there. Use `config('env.*')` to read validated env values from a module hook instead. See [Module config hook → `env()` is not available](./config-module.md#env-is-not-available-inside-config-hooks).

```typescript
import { env } from 'voltis/config';

export const appConfig = {
    name: env<string>('APP_NAME', 'My App'),
    port: env<number>('APP_PORT', 3000),
};
```

- `env<T>('KEY')` returns `T | undefined`.
- `env<T>('KEY', fallback)` returns `T` and uses `fallback` **only when the variable is not in the validated env snapshot**. See the next section for precedence rules.
- The generic is an assertion — for MVP, Voltis does not yet automatically infer the value's type from the schema. Full inference is a planned enhancement.

### Why `env()` is restricted

`env()` throws when called outside the config-loading phase. This makes "env vars are read once at boot, never scattered through runtime code" an actually enforceable rule. Read values from `config()` at runtime instead — that resolves from the validated snapshot and never triggers a re-read of `Bun.env`.

---

## Value precedence

This is the most important thing to internalise about `env()`. When you call `env<T>('KEY', fallback)`, the resolution order is:

1. **`Bun.env.KEY` value, coerced through the schema** — if the variable is set in any loaded `.env` file (or the process environment), its string value is coerced to the schema's declared type and used. This is the value the app sees.
2. **Schema `default`** — if `Bun.env.KEY` is missing and the schema field declares a `default`, the schema default is used.
3. **Call-site `fallback`** — if the key is not declared in `env.schema.ts` at all (or is declared `optional: true` with no default and the variable is missing), the `fallback` argument passed to `env()` is used.

**The schema always wins over the call-site `fallback` for keys the schema knows about.** The call-site `fallback` is *only* a safety net for keys the schema does not cover.

### Example

Given this schema:

```typescript
// env.schema.ts
export const envSchema = defineEnvSchema({
    APP_PORT: { type: 'number', default: 3000 },
});
```

…and this config file:

```typescript
// config/app.ts
export const appConfig = {
    port: env<number>('APP_PORT', 80),
};
```

| Scenario | Resolved value | Why |
|---|---|---|
| `.env` has `APP_PORT=8080` | `8080` | Step 1 — the env value wins. |
| `.env` has `APP_PORT=` | boot fails | Step 1 — the key is set, but `""` is not a valid number. |
| `.env` has no `APP_PORT` | `3000` | Step 2 — the schema default wins. The call-site `80` **never fires** because `APP_PORT` is declared with a default, so it is always present in the validated snapshot. |
| `APP_PORT` removed entirely from the schema | `80` | Step 3 — only now does the call-site fallback apply, because the snapshot has no `APP_PORT` entry. |

If you want to change the default port for an app, edit `env.schema.ts`. The `fallback` at the `env()` call site does **not** override the schema default; it is there to cover the case where the key is not declared in the schema yet (useful while prototyping a module before formalising its env vars).

### Why the call-site `fallback` still exists

Two reasons:

1. **Prototyping without a schema entry.** You can wire a config value with `env<string>('DB_HOST', 'localhost')` before deciding to declare `DB_HOST` in the schema, and it will work. When you later add it to the schema, the schema default takes over.
2. **TypeScript narrowing.** `env<number>('APP_PORT')` returns `number | undefined`. Passing a fallback upgrades the return type to `number` so your `appConfig.port` is typed as `number` without a separate non-null assertion. This is a type-system convenience, not a runtime override.

Until Voltis infers types directly from the schema, the convention in example-app and the `create-voltis` template is to mirror the schema's default at the `env()` call site to keep `appConfig` fully typed. **The schema remains the single source of truth for actual values** — the call-site argument is cosmetic when the key is in the schema.

### In short

> Edit `env.schema.ts` to change what a variable resolves to. Edit the call-site `env(key, fallback)` only to cover keys the schema does not declare, or to keep TypeScript happy.

---

## Validation errors

When validation fails, boot aborts through the framework's `FatalBootErrorReporter`, printing a banner and then an `EnvValidationError` that lists every failing variable in one go:

```
Environment variable validation failed (2 issues):
  - APP_PORT: expected a decimal number, received "abc"
  - DATABASE_URL: required env var is missing and has no default
```

All failing keys surface at once. You never have to run the app twice to find the second missing variable.

---

## Accessing validated env values

Validated env values also live on the config tree under the `env` namespace:

```typescript
import { config } from 'voltis/config';

const port = config<number>('env.APP_PORT');
```

This is mainly useful when you genuinely want the raw environment variable. For everything else, prefer a stable config key (`config('app.port')`) so changing the underlying env var name doesn't cascade across the codebase.

---

## Related

- [Configuration overview](./index.md) — `env()`, `config()` and the config tree these values feed.
- [Loading sequence](./loading-sequence.md) — when the environment is validated during boot.
- [`voltis dev` — A change to `.env`](../console/dev.md#a-change-to-env) — which values a server `dev` restarts reads, and why a value set in the shell keeps winning.
- [Config and env in production](../deployment/config-and-env-in-production.md) — where `.env` must live on a server, and the deployment checklist.
- [Mail — Configuration](../mail/configuration.md) — the `MAIL_*` variables the shipped schema declares, and why an empty one fails the boot.
