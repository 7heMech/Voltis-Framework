# The `Lockbox` facade

`Lockbox` is the static facade for symmetric encryption. Every method delegates to the singleton `EncryptionManager` bound at boot, so importing `Lockbox` from `voltis/encryption` is the only setup userland needs.

```typescript
import { Lockbox } from 'voltis/encryption';

const token = await Lockbox.encrypt('hello');
const value = await Lockbox.decrypt(token);
```

The `lockbox()` helper is the function-style equivalent of `Lockbox.current()` — pick whichever reads better at the call site:

```typescript
import { lockbox } from 'voltis/encryption';

const token = await lockbox().encrypt('hello');
```

For explicit constructor injection, `EncryptionManager` is also exported as a class — see [the engine](#the-engine--encryptionmanager) at the bottom.

---

## Encrypt

### `Lockbox.encrypt(value, options?)`

Encrypts a `string` or `Buffer` with the configured default cipher under the default purpose (`null`). Returns a base64url-encoded JSON envelope as a string.

```typescript
const token = await Lockbox.encrypt('sensitive value');
const token2 = await Lockbox.encrypt(Buffer.from([0x01, 0x02, 0x03]));
```

`options.aad` (optional) binds caller-provided Additional Authenticated Data into the auth tag. See [AAD](./aad.md).

### `Lockbox.encryptJson(value, options?)`

Convenience wrapper — `JSON.stringify` the value, then encrypt. Generic on the value type for IDE help at the encrypt site (the type is purely informational; no schema validation happens):

```typescript
type Session = { userId: number; role: 'admin' | 'user'; expiresAt: string };

const session: Session = { userId: 42, role: 'admin', expiresAt: '2025-12-31T23:59:59Z' };
const token = await Lockbox.encryptJson<Session>(session);
```

### `Lockbox.encryptBuffer(value, options?)`

Returns the raw envelope as a `Buffer` instead of a base64url string. Useful when storing the envelope in a binary column or piping it through a binary transport. The wire format is identical — `encrypt` is just `encryptBuffer` followed by base64url encoding of the outer wrapper.

```typescript
const envelopeBytes = await Lockbox.encryptBuffer(Buffer.from(largePayload));
await storage.write(envelopeBytes);
```

---

## Decrypt

### `Lockbox.decrypt(token, options?)`

Parses the envelope, looks up the originating key by `kid`, runs the matching driver, verifies the auth tag, and returns the plaintext as a UTF-8 `string`.

```typescript
const value = await Lockbox.decrypt(token);
```

`options.aad` (optional) must be the **same bytes** that were passed at encrypt — mismatch throws `TamperedPayloadError`. See [AAD's symmetry rule](./aad.md#the-symmetry-rule).

Throws on every failure path — see [Errors](./errors.md) for the full taxonomy.

### `Lockbox.decryptJson<T>(token, options?)`

Decrypts and `JSON.parse`s. The generic narrows the return type for the caller — there is **no runtime validation** that the parsed value matches `T`. If you need schema validation, parse separately and run the result through `voltis/validation`.

```typescript
const session = await Lockbox.decryptJson<Session>(token);
// session.userId / session.role / session.expiresAt available — typed but not validated
```

A malformed inner JSON throws a plain `SyntaxError` from `JSON.parse` — **not** an `EncryptionError`. Wrap if you want it to fold into the encryption-error family.

### `Lockbox.decryptBuffer(envelope, options?)`

The buffer counterpart of `decrypt` — accepts the raw envelope bytes produced by `encryptBuffer` and returns the plaintext as a `Buffer`.

```typescript
const plaintext = await Lockbox.decryptBuffer(envelopeBytes);
```

### `Lockbox.tryDecrypt(token, options?)`

`Result`-returning variant for callers where a failed decrypt is a normal flow — iterating over rows where some may have been encrypted with a long-gone key, validating user-supplied tokens that might be stale, etc.

Only `EncryptionError` subclasses are wrapped into `Result.error`; anything else (a driver bug, a native crypto failure, an unrelated programmer error) still throws. See the family-scoped catch in [Errors](./errors.md#catching-the-whole-family).

```typescript
// Illustrative — inside a function that receives token and userId; reissueToken is your own
import { Lockbox, KeyNotFoundError, TamperedPayloadError } from 'voltis/encryption';
import { log } from 'voltis/logging';

const result = await Lockbox.tryDecrypt(token);

if (result.ok) {
    return result.value;
}

if (result.error instanceof KeyNotFoundError) {
    // Encrypted under a key we no longer have. Re-issue rather than crash.
    return await reissueToken(userId);
}

if (result.error instanceof TamperedPayloadError) {
    // Could be active tampering, or AAD/purpose mismatch on our side.
    log().warn('Decrypt rejected — payload failed authentication', { token });
    return null;
}

// Anything else — re-throw to the framework's exception handlers.
throw result.error;
```

---

## Signing — readable + tamper-evident

`Lockbox` also signs. `sign` / `verify` / `tryVerify` produce a token whose value stays **readable** but carries a MAC, so any change is detectable on verify. Unlike encrypt / decrypt, signing is **synchronous** (no cipher driver runs behind it). Reach for it when a reader must see the value — a signed cookie, an edge-inspected locale, a webhook payload — yet you still need integrity; `encrypt` remains the tool when the value must stay secret. See [Signing](./signing.md) for the full `sign` / `verify` / `tryVerify` surface, the wire format, and rotation behaviour.

---

## Chainable selectors

Both selectors return a fresh **`BoundLockbox`** that carries the binding and exposes the same encrypt / decrypt / tryDecrypt API. They're immutable — every selector call returns a new instance rather than mutating an existing one, so calling order doesn't matter:

```typescript
// Illustrative — assumes value, the plaintext to encrypt
import { Lockbox, EncryptionAlgorithm } from 'voltis/encryption';

// These two produce identical results:
const a = await Lockbox.driver(EncryptionAlgorithm.Aes128Gcm).forPurpose('email').encrypt(value);
const b = await Lockbox.forPurpose('email').driver(EncryptionAlgorithm.Aes128Gcm).encrypt(value);
```

`BoundLockbox` is **not** exported from the public surface — you reach it through these selectors and use its methods directly. That keeps the binding shape free to evolve without breaking the public API.

### `Lockbox.driver(name)`

Pin a non-default cipher for one operation. Pass the typed `EncryptionAlgorithm` constant (both the constant and the matching string literal compile, but the constant surfaces in IDE autocomplete and reads as intentional):

```typescript
// Illustrative — assumes value, the plaintext to encrypt
import { Lockbox, EncryptionAlgorithm } from 'voltis/encryption';

// Encrypt a legacy-interop payload under CBC.
const legacy = await Lockbox.driver(EncryptionAlgorithm.Aes256Cbc).encrypt(value);
```

Returns a `BoundLockbox` — chain `.forPurpose(...)` or call `.encrypt(...)` directly. For raw driver access bypassing the manager's envelope flow (custom wire formats, integration with other tooling), use `Lockbox.current().driver(name)` to get the underlying `EncryptionDriver`.

### `Lockbox.forPurpose(purpose)`

Pin a purpose for derived-key isolation. Every purpose gets its own HKDF-derived key — leaking one purpose's payload tells an attacker nothing about another purpose's payloads.

```typescript
const verificationToken = await Lockbox.forPurpose('email-verification').encrypt(userId);
const recovered        = await Lockbox.forPurpose('email-verification').decrypt(verificationToken);
```

On decrypt, the bound purpose is enforced symmetrically against the payload's `purpose` field — mismatch throws `TamperedPayloadError` before cipher work even starts. See [Purposes](./purposes.md) for the full mental model. The database module's encrypted columns are built on exactly this call — a column's tokens are sealed under `database.column:<table>.<column>`, and a read that hits the same mismatch surfaces it as [`ColumnDecryptionError`](../database/errors.md#columndecryptionerror), the encryption error as its `cause`. See [Encrypted columns](../database/query-builder/encrypted-columns.md#working-with-the-tokens-yourself).

---

## Diagnostic API

### `Lockbox.usesCurrentKey(token)`

Returns `true` if the payload was encrypted under the current `APP_KEY`, `false` if it was encrypted under an `APP_PREVIOUS_KEYS` entry. Defensively returns `false` for unparseable tokens (re-encryption is safer than silent skipping).

```typescript
// Illustrative — the batch loop of the sweep command on Key rotation
await this.notes.query().chunk(500, async (batch) =>
{
    for (const note of batch)
    {
        if (Lockbox.usesCurrentKey(note.encryptedBody) === false)
        {
            const aad = `row:notes:${note.id}`;
            const plaintext = await Lockbox.decrypt(note.encryptedBody, { aad });

            note.encryptedBody = await Lockbox.encrypt(plaintext, { aad });
            this.notes.stage(note);
        }
    }

    await this.commit();
});
```

A changed row is written only once it is staged and committed. See [Key rotation](./key-rotation.md#re-encryption-sweeps) for the whole command and the operator workflow.

### `Lockbox.inspect(token)`

Returns a `Result<DecryptionContext, EncryptionError>` describing a payload **without decrypting it**. Useful for diagnostics ("which key produced this?", "what algorithm?", "was this under a rotated key?") and for re-encryption planners.

```typescript
// Illustrative — assumes token, an encrypted payload
import { Lockbox } from 'voltis/encryption';

const result = Lockbox.inspect(token);
if (result.ok) {
    console.log(result.value);
    // {
    //   usedKid:        '8f131f0a2c5e7d91',
    //   usedAlgorithm:  'aes-256-gcm',
    //   wasRotated:     false,
    //   purpose:        'email-verification',
    //   payloadVersion: 1,
    // }
}
```

`inspect` is the only sanctioned way to read a payload's purpose without first decrypting — useful when you need to pick which `forPurpose(...)` binding to apply.

---

## Test utilities

### `Lockbox.bind(manager)`

Replace the bound manager. The DI-resolved `EncryptionManager` is a singleton — re-binding affects the static facade only, not previously-resolved injected references. Use primarily in tests to inject a stub manager.

```typescript
// Illustrative — framework-internal test code: an app cannot import @voltis/*
import { afterEach, beforeEach } from 'bun:test';
import { Lockbox } from 'voltis/encryption';
import { resetGlobalEncryptionManager } from '@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor';
import { makeEncryptionManager } from '@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers';

beforeEach(() => {
    Lockbox.bind(makeEncryptionManager({ appKey: 'base64:...' }));
});

afterEach(() => {
    // Resets the global slot so the next test's beforeEach starts clean.
    resetGlobalEncryptionManager();
});
```

This is the framework's own test code. `makeEncryptionManager(overrides?)`, which builds a manager with sensible defaults, is a framework test helper, and `resetGlobalEncryptionManager()` clears the facade's slot. Both live under `@voltis/*`, outside the public API, so an app cannot import either. A way for an app's own tests to build a manager and reset the facade belongs with the userland testing helpers, which are planned (*Not yet implemented*).

### `Lockbox.current()`

Returns the currently bound `EncryptionManager`. Same instance as `lockbox()`. Useful for test assertions or as an escape hatch for raw driver access:

```typescript
const driver = Lockbox.current().driver(EncryptionAlgorithm.Aes256Gcm); // raw EncryptionDriver
```

---

## The engine — `EncryptionManager`

`EncryptionManager` is the engine behind every `Lockbox.*` call. It's also exported and registered on the container under the type name `"EncryptionManager"`, so userland can constructor-inject it where explicit DI is preferred:

```typescript
import type { EncryptionManager } from 'voltis/encryption';

export class TokenService {
    public constructor(
        private readonly encryption: EncryptionManager
    ) {}

    public async signSession(userId: number): Promise<string> {
        return await this.encryption
            .forPurpose('session')
            .encrypt(JSON.stringify({ userId, issuedAt: Date.now() }));
    }
}
```

The injected instance and the static facade share the same singleton — you can mix and match freely without surprise.

The full `EncryptionManager` API matches `Lockbox`'s one-to-one (every static facade method delegates to the same-named instance method), plus:

| `EncryptionManager`-only method | Purpose |
|---|---|
| `forDriver(algorithm)` | Same as `Lockbox.driver(...)`. Named differently because `driver()` on the manager returns the raw `EncryptionDriver` instead. |
| `driver(name?)` | Returns the raw `EncryptionDriver` (bypassing the manager's envelope flow). For framework internals and advanced custom-wire-format use cases. |

---

## Related

- [Signing](./signing.md) — the readable, tamper-evident `sign` / `verify` / `tryVerify` counterpart to encrypt / decrypt.
- [AAD](./aad.md) — binding payloads to their context via the `options.aad` parameter.
- [Purposes](./purposes.md) — `forPurpose(...)` and derived-key isolation.
- [Drivers and algorithms](./drivers.md) — what `driver(name)` switches between.
- [Errors](./errors.md) — every exception thrown from the methods above.
- [Facades & Helpers](../core-concepts/facades-and-helpers.md) — the framework-wide pattern `Lockbox` exemplifies, and `create:facade` for building your own.
- [Encrypted columns](../database/query-builder/encrypted-columns.md) — the query builder's `.encrypted()` columns: `forPurpose(...)` under the hood, and how to read their tokens with this facade.
