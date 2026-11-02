# Errors

Every error thrown from `voltis/encryption` extends `EncryptionError`. Userland catches the entire family with a single `{ exceptions: [EncryptionError], handler: ... }` registration on `HttpKernel` — prototype-chain dispatch matches every subclass automatically. The HTTP layer translates these to a 500 response by default (they're infrastructure / mechanism failures, not validation), and the same family base is the natural catch-point for non-HTTP channels (jobs, CLI) once those land.

`EncryptionError` extends `Error` directly — not `DomainException` or `AppException`. Every failure surfaced by this module is a library / mechanism failure (a config key is missing, a key cannot be parsed, a payload was tampered with), not a business invariant or an application coordination concern. See [Result usage — the Exception invariant](../utilities/result.md#the-exception-invariant) for why a `Result`'s error is always a typed `Error` subclass.

The class is `abstract` and declares an `abstract readonly code` string, so every subclass commits to a stable machine-readable identifier you can branch on without `instanceof` checks:

```typescript
try {
    await Lockbox.decrypt(token);
} catch (error) {
    if (error instanceof EncryptionError) {
        // error.code is one of the codes listed below
        log.warn({ code: error.code }, 'Encryption failure');
    }
    throw error;
}
```

---

## Family base — `EncryptionError`

| | |
|---|---|
| Class | `EncryptionError` |
| Extends | `Error` |
| `code` | (abstract — declared on each subclass) |
| Thrown from | Never directly. The abstract family base. |

The single catch-all for every encryption failure. Mount once on `HttpKernel` and you've covered the whole module:

```typescript
// bootstrap/HttpKernel.ts
import { EncryptionError } from 'voltis/encryption';
import { EncryptionFailureHandler } from '@shared/Interface/Exceptions/EncryptionFailureHandler';

export class HttpKernel extends HttpKernelDefinition {
    protected override readonly exceptionHandlers = [
        { exceptions: [EncryptionError], handler: EncryptionFailureHandler },
    ];
}
```

For finer-grained handling, branch on the concrete subclass inside the handler.

---

## Boot-time errors

These fire during `EncryptionFrameworkModule.register()` and abort boot. They surface to operators (Docker logs, systemd journal, the dev console), not to end users — fail loud at startup rather than silently at first request.

### `EncryptionConfigMissingError`

| | |
|---|---|
| `code` | `"encryption-config-missing"` |
| Fields | `missingKey: string` |
| Fires when | A required config key is absent from the merged config tree. |

The required keys are:

- `encryption.default`
- `encryption.drivers`
- `encryption.drivers.aes-256-cbc`
- `app.key`
- `app.previousKeys`

```
EncryptionConfigMissingError: Required encryption config key 'app.key' is missing.
Define it in config/app.ts (which reads APP_KEY from env.schema.ts).
```

Resolution: add the missing key to the relevant config file. See [Configuration](./configuration.md).

### `EncryptionConfigInvalidError`

| | |
|---|---|
| `code` | `"encryption-config-invalid"` |
| Fields | `key: string`, `reason: string` |
| Fires when | A config value fails validation (e.g. `encryption.default` names a driver that isn't registered). |

```
EncryptionConfigInvalidError: encryption.default 'xchacha20' has no registered driver.
Available drivers: aes-256-gcm, aes-128-gcm, chacha20-poly1305, aes-256-cbc.
```

Resolution: change the config value or register the missing driver.

### `EncryptionKeyMissingError`

| | |
|---|---|
| `code` | `"encryption-key-missing"` |
| Fields | — |
| Fires when | `APP_KEY` is present in env but is an empty string or non-string. |

Distinct from `EncryptionConfigMissingError` — the config key exists, the value is empty. Common cause: operator added `APP_KEY=` to `.env` without filling in the value.

Resolution: generate a key (see [Configuration — Generating an `APP_KEY`](./configuration.md#generating-an-app_key)) and set it in `.env`.

### `InvalidKeyFormatError`

| | |
|---|---|
| `code` | `"encryption-invalid-key-format"` |
| Fields | `reason: string` |
| Fires when | `APP_KEY` or an `APP_PREVIOUS_KEYS` entry is malformed. |

The `reason` is one of a small set of stable strings:

- `"key value is empty"`
- `` "missing 'base64:' prefix" ``
- `"base64 portion is empty"`
- `"base64 portion could not be decoded"`
- `"base64 portion contains illegal characters"`
- `"decoded key must be exactly 32 bytes (got <N>)"`

For `APP_PREVIOUS_KEYS`, the error wraps the entry-index detail: `"APP_PREVIOUS_KEYS entry #2 is malformed: <reason>"`.

The original key value is **never** included in the error message — that would surface secret material to any handler that prints the error.

Resolution: fix the malformed key. The error names the failure mode but not the offending bytes.

---

## Decrypt-time errors

These fire from `Lockbox.decrypt(...)` (and related methods) when the input is malformed, the producing key is gone, or the payload fails authentication. Surface to end users as `tryDecrypt`-returned `Result.error` if you want graceful handling, or let them bubble up to the framework's default exception handler for a 500.

### `InvalidPayloadError`

| | |
|---|---|
| `code` | `"encryption-invalid-payload"` |
| Fields | `reason: string` |
| Fires when | The token can't be parsed as a Lockbox envelope at all. |

Distinct from `TamperedPayloadError`: this means *"this doesn't look like a Lockbox payload"*, not *"this is a Lockbox payload whose auth tag failed"*. Almost always indicates a caller bug — passing a non-Lockbox string into `Lockbox.decrypt`.

`reason` is one of:

- `"empty-input"` — caller passed an empty string
- `"not-base64url"` — outer wrapper failed base64url decode
- `"not-json"` — inner content failed JSON parse
- `"missing-field:<name>"` — required envelope field absent
- `"field-type:<name>"` — field present but wrong type
- `"field-length:<name>"` — field present but wrong byte length

```typescript
try {
    await Lockbox.decrypt(userSuppliedString);
} catch (error) {
    if (error instanceof InvalidPayloadError) {
        // Tell the user "this isn't a valid token", not "decryption failed".
        return { status: 400, body: { error: 'Token format invalid' } };
    }
    throw error;
}
```

### `KeyNotFoundError`

| | |
|---|---|
| `code` | `"encryption-key-not-found"` |
| Fields | `kid: string` |
| Fires when | The payload's `kid` matches neither the current `APP_KEY` nor any `APP_PREVIOUS_KEYS` entry. |

Distinct from `TamperedPayloadError`: kid mismatch is *"we don't have the key to even try"*, while tampered-payload means *"we tried the key and the auth tag rejected it"*. Callers can branch:

```typescript
const result = await Lockbox.tryDecrypt(token);
if (!result.ok && result.error instanceof KeyNotFoundError) {
    // Encrypted under a key that's been rotated all the way out.
    // Force re-issue rather than crashing the request.
    return forceReissue(userId);
}
```

The error message includes the kid for diagnostics:

```
KeyNotFoundError: No known encryption key matches the kid '8f131f0a2c5e7d91' embedded in this payload.
The data was encrypted under a key not present in APP_KEY or APP_PREVIOUS_KEYS. If this is data you
expect to decrypt, add the producing key to APP_PREVIOUS_KEYS and restart.
```

See [Key rotation — Recovering from `KeyNotFoundError`](./key-rotation.md#recovering-from-keynotfounderror) for recovery paths.

### `TamperedPayloadError`

| | |
|---|---|
| `code` | `"encryption-tampered-payload"` |
| Fields | `algorithm: EncryptionAlgorithm` |
| Fires when | The cipher's auth tag (AEAD) or HMAC (CBC) verification failed. |

The most common cause is **not** active tampering — it's usually a caller-side mismatch:

1. **AAD mismatch** — caller passed different `aad` on encrypt vs decrypt, or omitted it on one side.
2. **Purpose mismatch** — caller used `forPurpose(...)` on one side but not the other, or different purposes.
3. **Active tampering** — an attacker modified the payload in transit.
4. **Key-fingerprint collision** — at 64 bits of kid this is mathematically negligible (~2⁻⁶⁴ per pair); included for taxonomic completeness only.

The error message **does not** name which field diverged — version, purpose, AAD, ciphertext, IV. Surfacing that would create a discriminating oracle that helps an attacker narrow down what they tampered with. Debugging legitimate mismatches is the caller's responsibility (check your own AAD/purpose call sites).

A read of an [encrypted database column](../database/query-builder/encrypted-columns.md#failures) that hits this error surfaces it as [`ColumnDecryptionError`](../database/errors.md#columndecryptionerror), naming the column and carrying this error as its `cause` — the row fails as a whole rather than handing back a `null` where a value should be. Where the row is the one an INSERT returned to a commit that ran it on its own, outside any transaction, the `ColumnDecryptionError` reaches the caller as the `cause` of a [`CommitIntegrityError`](../database/errors.md#commitintegrityerror) instead, since that INSERT has stood.

The error carries `algorithm` so logs can capture which cipher rejected the payload during incident response:

```typescript
try {
    await Lockbox.decrypt(token, { aad: 'user:1' });
} catch (error) {
    if (error instanceof TamperedPayloadError) {
        log.warn({
            algorithm: error.algorithm,
            code:      error.code,
        }, 'Decrypt rejected — payload failed authentication');
    }
    throw error;
}
```

See [AAD — The symmetry rule](./aad.md#the-symmetry-rule) and [Purposes — The symmetry rule](./purposes.md#the-symmetry-rule) for the most common legitimate causes.

### `UnsupportedAlgorithmError`

| | |
|---|---|
| `code` | `"encryption-unsupported-algorithm"` |
| Fields | `algorithm: string`, `supported: readonly string[]` |
| Fires when | The payload's `alg` field names a driver that isn't registered. |

Usually means one of:

- The payload was produced by a future Voltis version that introduced a new cipher this binary doesn't have a driver for.
- A custom driver that was registered when the payload was produced has been removed.
- The payload was produced by a different system that uses a non-Voltis algorithm name.

The error names the offending value and lists the supported set:

```
UnsupportedAlgorithmError: Encryption algorithm 'xchacha20-poly1305' is not supported.
Supported algorithms: aes-256-gcm, aes-128-gcm, chacha20-poly1305, aes-256-cbc.
```

### `UnsupportedPayloadVersionError`

| | |
|---|---|
| `code` | `"encryption-unsupported-payload-version"` |
| Fields | `version: number`, `supportedVersions: readonly number[]` |
| Fires when | The payload's `v` field is not one this runtime knows how to decode. |

Currently `v: 1` is the only supported version. A future v2 wire format would extend `SUPPORTED_VERSIONS` rather than replace it, so v1 payloads keep decrypting after the upgrade.

This error means the payload was produced by a newer Voltis than the binary trying to decrypt it. Resolution: upgrade the binary, or re-issue the data under v1 if possible.

---

## Signing / verify errors

These fire from `Lockbox.verify(...)` (and fold into `Lockbox.tryVerify(...)`'s `Result.error`) for the signing surface. A signed token that fails verification reads as absent through `tryVerify` — which is exactly how `request.signedCookie(name)` treats a bad signed cookie. A signed token whose `kid` is gone raises the shared `KeyNotFoundError` (above), just like decryption.

### `InvalidSignedTokenError`

| | |
|---|---|
| `code` | `"encryption-invalid-signed-token"` |
| Fields | `reason: string` |
| Fires when | A signed token is structurally malformed — before any MAC work. |

The signing counterpart of `InvalidPayloadError`: *"this doesn't look like a signed token"*, not *"this token's signature failed"*. `reason` names the structural fault — a wrong segment count, an unrecognised scheme, a bad `kid` length, an empty MAC, or a value / MAC segment that isn't valid base64url.

### `InvalidSignatureError`

| | |
|---|---|
| `code` | `"encryption-invalid-signature"` |
| Fields | — |
| Fires when | A signed token parsed cleanly but its MAC did not verify. |

The signing counterpart of `TamperedPayloadError`: the value, the bound purpose, or the bound AAD was altered since signing. Like `TamperedPayloadError`, every verification-failure path emits the same bytes — there is no per-attempt oracle distinguishing *which* of value / purpose / AAD diverged.

```typescript
import { Lockbox, InvalidSignatureError, InvalidSignedTokenError } from 'voltis/encryption';

const result = Lockbox.tryVerify(token);
if (!result.ok) {
    if (result.error instanceof InvalidSignedTokenError) { /* not a signed token at all */ }
    if (result.error instanceof InvalidSignatureError)   { /* altered — treat as absent */ }
}
```

See [Signing](./signing.md) for the full surface.

---

## Encrypt-time errors (API misuse)

### `InvalidPurposeError`

| | |
|---|---|
| `code` | `"encryption-invalid-purpose"` |
| Fields | `reason: string` |
| Fires when | `forPurpose(...)` (or any direct call to `EnvelopeFields.buildAad`) receives a purpose string that breaks an AAD format invariant. |

Currently the only invariant enforced is **"purpose must not contain the AAD separator byte (`\x00`)"**. Without this guard, a purpose like `"foo\x00bar"` would produce an AAD byte-identical to `(purpose="foo", userAad="\x00bar")` — a boundary-shift collision that defeats the cipher's authentication of the (purpose, userAad) tuple.

`reason` is one of:

- `"contains-null-byte"` — purpose contains `\x00`

The set is single-valued today, kept as a `reason` field so future purpose-validation rules can ship without renaming the error class.

**This is a programmer error.** Purpose strings should be developer-chosen constants (`"email-verification"`, `"session"`), never values pieced together from runtime input. The error fires at the user's `forPurpose(...)` call site (or on the chained `boundLockbox.forPurpose(...)` rebind path) before any encrypt work, so the fix is always at the call site:

```typescript
// ❌ Will throw InvalidPurposeError on the encrypt path
const evilPurpose = `user-${userInput}`; // userInput somehow contained \x00
const token = await Lockbox.forPurpose(evilPurpose).encrypt(value);

// ✅ Use a constant purpose, put the variable in AAD instead
const token = await Lockbox.forPurpose('user-payload').encrypt(value, { aad: `user:${userInput}` });
```

See [Purposes — picking purpose names](./purposes.md#picking-purpose-names) for the userland-facing guidance.

---

## Internal / rare errors

### `IvCounterSaturatedError`

| | |
|---|---|
| `code` | `"encryption-iv-counter-saturated"` |
| Fields | — |
| Fires when | The per-process IV counter hits 2⁶⁴ without restart. |

Theoretically possible. In practice — at one IV per nanosecond, this fires after ~585 years of continuous operation. Defensively included so a wraparound IV collision is impossible rather than merely improbable.

If you ever see this in production, the IV generator is doing something wrong and the process should restart.

---

## Catching the whole family

The `EncryptionError` family base makes the catch-all pattern clean:

```typescript
// shared/Interface/Exceptions/EncryptionFailureHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
import {
    EncryptionError,
    InvalidPayloadError,
    KeyNotFoundError,
    TamperedPayloadError,
} from 'voltis/encryption';

export class EncryptionFailureHandler extends HttpExceptionHandler
{
    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof InvalidPayloadError)
        {
            // Caller-bug class — surface as 400.
            return context.response.json({ error: 'Token format invalid' }, HttpStatus.BAD_REQUEST);
        }
        if (error instanceof KeyNotFoundError)
        {
            // Stale-key class — surface as 401 + reissue hint.
            return context.response.json({ error: 'Token expired, please re-authenticate' }, HttpStatus.UNAUTHORIZED);
        }
        if (error instanceof TamperedPayloadError)
        {
            // Likely tampering OR caller AAD/purpose mismatch — surface as 401, log loudly.
            return context.response.json({ error: 'Token rejected' }, HttpStatus.UNAUTHORIZED);
        }
        // EncryptionConfigMissingError, EncryptionKeyMissingError, etc. are boot-time —
        // they can't fire in a request handler. Anything else from the family falls
        // through to the framework's 500 default.
        return null;
    }

    public override report(error: unknown, _context: Context): ExceptionReport
    {
        // Suppress the framework default's error-level log entry for
        // expected request-time encryption failures (bad tokens,
        // stale keys, AAD mismatches). Swap to `ExceptionReport.warn(...)`
        // or `ExceptionReport.info(...)` if you want an audit trail.
        return ExceptionReport.suppress();
    }
}
```

**API notes if you're coming from another framework**:
- `HttpExceptionHandler` is not generic; the `error` parameter is `unknown` and you narrow with `instanceof`. This is deliberate — the framework dispatches based on the exception's prototype chain at the kernel layer, not via a generic type parameter at the handler.
- `context.response.json(data, status)` takes the status as the second argument. There is no chainable `.status(n)` method; use `HttpStatus.X` constants from `voltis/http` for the status code.

Then in `bootstrap/HttpKernel.ts`:

```typescript
protected override readonly exceptionHandlers = [
    { exceptions: [EncryptionError], handler: EncryptionFailureHandler },
];
```

See [Exception handling](../core-concepts/exception-handling.md) for the full framework pattern.

---

## Quick reference — codes at a glance

| Error | Code |
|---|---|
| `EncryptionConfigMissingError` | `encryption-config-missing` |
| `EncryptionConfigInvalidError` | `encryption-config-invalid` |
| `EncryptionKeyMissingError` | `encryption-key-missing` |
| `InvalidKeyFormatError` | `encryption-invalid-key-format` |
| `InvalidPayloadError` | `encryption-invalid-payload` |
| `InvalidPurposeError` | `encryption-invalid-purpose` |
| `KeyNotFoundError` | `encryption-key-not-found` |
| `TamperedPayloadError` | `encryption-tampered-payload` |
| `InvalidSignedTokenError` | `encryption-invalid-signed-token` |
| `InvalidSignatureError` | `encryption-invalid-signature` |
| `UnsupportedAlgorithmError` | `encryption-unsupported-algorithm` |
| `UnsupportedPayloadVersionError` | `encryption-unsupported-payload-version` |
| `IvCounterSaturatedError` | `encryption-iv-counter-saturated` |

---

## Related

- [The Lockbox facade — `tryDecrypt`](./lockbox.md#lockboxtrydecrypttoken-options) — `Result`-returning variant for normal-flow failures.
- [Signing](./signing.md) — `InvalidSignedTokenError` / `InvalidSignatureError` and the `tryVerify` family-catch.
- [Exception handling](../core-concepts/exception-handling.md) — registering handlers, the `HttpKernel` exception map.
- [Result usage](../utilities/result.md) — the `Result<OkType, ErrorType>` contract used by `tryDecrypt`.
