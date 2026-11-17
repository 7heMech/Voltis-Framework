# Encryption

Voltis ships a first-class symmetric-encryption module — **Lockbox** — for round-tripping sensitive values: signed-and-encrypted cookies, opaque tokens, encrypted DB columns, links that carry a record's id, anything where the data has to come back out the way it went in.

Two surfaces sit on the same engine:

- **`Lockbox`** — static facade. `Lockbox.encrypt(value)` and `Lockbox.decrypt(token)` from anywhere in your app, no DI wiring required.
- **`EncryptionManager`** — the engine itself. Constructor-injectable when you prefer explicit DI over the facade. Both share the same backing instance, so behaviour is identical.

By default, every encryption uses **AES-256-GCM** with HKDF-derived per-purpose keys, a counter-based 96-bit IV, payload-embedded key fingerprints for O(1) rotation lookup, and an authenticated envelope that binds the payload version and any caller-supplied context (AAD) into the auth tag.

---

## Why a separate module?

Hashing is one-way and deterministic; encryption is two-way and reversible. Voltis keeps them in distinct modules.

The framework's `Security` module is reserved for higher-level concerns (CSRF, rate limiting, security headers) that don't need to share state with cryptographic primitives. The Encryption module owns symmetric encryption end-to-end: key lifecycle, cipher selection, AAD binding, wire format, rotation.

---

## At a glance

- Configure once in `config/app.ts` (the root `APP_KEY` and rotation list) and `config/encryption.ts` (default cipher + per-driver tunables). See [Configuration](./configuration.md).
- Use `Lockbox.encrypt` / `Lockbox.decrypt` from anywhere — the helper `lockbox()` is the function-style equivalent.
- Four cipher drivers ship in v1: **AES-256-GCM** (default), **AES-128-GCM**, **ChaCha20-Poly1305**, **AES-256-CBC + HMAC** (legacy). See [Drivers](./drivers.md).
- **Key rotation is transparent**. Drop the old key into `APP_PREVIOUS_KEYS`, set the new `APP_KEY`, restart — old data keeps decrypting via embedded `kid` lookup. See [Key rotation](./key-rotation.md).
- **AAD-bound payloads** stop ciphertext copy/paste between contexts. See [Additional Authenticated Data](./aad.md).
- **Per-purpose key isolation** via `Lockbox.forPurpose(...)` — each purpose gets its own HKDF-derived key independent of every other purpose. See [Purposes](./purposes.md).
- **Encrypted database columns** are the shipped consumer of both: declare a column `.encrypted()` and the query builder seals every value under a per-column purpose (`database.column:<table>.<column>`) on the way in and opens it on the way out, with `Lockbox.forPurpose(...)` reading the same tokens. See [Encrypted columns](../database/query-builder/encrypted-columns.md).
- **Signing** keeps a value readable but tamper-evident — `Lockbox.sign` / `verify` / `tryVerify`, the synchronous counterpart to encrypt. See [Signing](./signing.md).
- Every error in the module extends `EncryptionError` — one catch-all handler covers the whole family.

---

## A quick tour

### Round-trip a value

```typescript
import { Lockbox } from 'voltis/encryption';

const token = await Lockbox.encrypt('sensitive value');
// → "eyJ2IjoxLCJhbGciOiJhZXMtMjU2LWdjbSIsImtpZCI6Ij..." (base64url JSON envelope)

const value = await Lockbox.decrypt(token);
// → "sensitive value"
```

### Encrypt structured data

```typescript
const token = await Lockbox.encryptJson({ orderId: 42, totalPence: 1999 });
const payload = await Lockbox.decryptJson<{ orderId: number; totalPence: number }>(token);
```

### Bind a payload to its context (AAD)

```typescript
// At write time
const storedDetails = await Lockbox.encrypt(bankDetails, { aad: `user:${userId}` });

// At read time — the same AAD must be passed back, or decrypt fails
const recovered = await Lockbox.decrypt(storedDetails, { aad: `user:${userId}` });
```

Copying the stored value onto a different user's row fails authentication with `TamperedPayloadError` — the AAD is bound into the auth tag, so the bytes don't decrypt under any other context. See [AAD](./aad.md) for the full pattern and the stability rule.

### Isolate a key per purpose

```typescript
const invoiceToken = await Lockbox.forPurpose('invoice-link').encrypt(invoiceId);
// later …
const recoveredInvoiceId = await Lockbox.forPurpose('invoice-link').decrypt(invoiceToken);
```

Each `forPurpose(...)` value gets its own HKDF-derived key — leaking one purpose's encrypted payload tells an attacker nothing about another purpose's payloads. See [Purposes](./purposes.md).

### Sign a readable value

```typescript
import { Lockbox } from 'voltis/encryption';

const token = Lockbox.sign('locale=en-GB');   // readable + tamper-evident — synchronous, no await
const value = Lockbox.verify(token);          // → "locale=en-GB"
```

Signing leaves the value readable while making any change detectable — for cookies a frontend must read, edge-inspected values, and signed webhook payloads. See [Signing](./signing.md).

### Pick a non-default cipher

```typescript
import { Lockbox, EncryptionAlgorithm } from 'voltis/encryption';

const legacy = await Lockbox.driver(EncryptionAlgorithm.Aes256Cbc).encrypt(value);
```

Selectors are chainable in any order:

```typescript
Lockbox.driver(EncryptionAlgorithm.Aes128Gcm).forPurpose('email').encrypt(value);
Lockbox.forPurpose('email').driver(EncryptionAlgorithm.Aes128Gcm).encrypt(value);
// ↑ identical
```

### Recover gracefully from a stale-key decrypt

```typescript
const result = await Lockbox.tryDecrypt(token);

if (result.ok) {
    return result.value;
}

if (result.error instanceof KeyNotFoundError) {
    // Encrypted under a key that's been rotated all the way out.
    // Force re-issue rather than crashing the request.
    return null;
}

throw result.error;
```

See [Errors](./errors.md) for the full taxonomy.

---

## Two surfaces, one mental model

| Where it lives | When to reach for it |
|---|---|
| `Lockbox.*` (static facade) | The default. Reads cleanly inside controllers, handlers, jobs, anywhere. |
| `lockbox()` (function helper) | Same instance as `Lockbox.current()`. Composes nicely inside expressions: `await lockbox().encrypt(v)`. |
| `EncryptionManager` (DI-injected) | When a class wants `private readonly encryption: EncryptionManager` in its constructor for explicit wiring. |

All three return the same singleton at runtime. Mixing them in the same codebase is fine — pick whichever reads best at each call site.

---

## Architecture in one paragraph

At boot, `EncryptionFrameworkModule` reads `APP_KEY` (mandatory), parses any `APP_PREVIOUS_KEYS` for rotation, validates `config/encryption.ts`, instantiates all four cipher drivers, and registers a single `EncryptionManager` on the container under the explicit `typeName` of `"EncryptionManager"`. On every encrypt, the manager runs HKDF over the current `APP_KEY` with a purpose-specific `info` string to derive the actual cipher key, generates an IV from a per-process counter-based generator, lets the chosen driver produce ciphertext + auth tag, and wraps everything in a base64url JSON envelope carrying the cipher name, payload version, key fingerprint (`kid`), IV, ciphertext, auth tag, and optional purpose. On every decrypt, the envelope is parsed, the kid identifies which root key produced it (O(1) lookup across current + previous keys), the same HKDF is re-run, and the driver's auth tag verification catches any tampering with the ciphertext, AAD, version, or purpose field. See [Wire format](./wire-format.md) for the full envelope spec and the format-rotation guarantee.

---

## Module documentation

- [Configuration](./configuration.md) — env vars, `APP_KEY`, `APP_PREVIOUS_KEYS`, `APP_CIPHER`, generating keys, `config/encryption.ts`.
- [The Lockbox facade](./lockbox.md) — every encrypt / decrypt / inspect / tryDecrypt method on the static surface, plus chainable selectors.
- [Signing](./signing.md) — value-preserving authentication: `sign` / `verify` / `tryVerify`, the readable-but-tamper-evident counterpart to encrypt.
- [Additional Authenticated Data (AAD)](./aad.md) — when to use it, the symmetry rule, the stability rule, examples for rows / orders / files / users.
- [Per-purpose keys](./purposes.md) — `forPurpose(...)`, derived-key isolation, what changes vs. user-AAD binding.
- [Key rotation](./key-rotation.md) — `APP_PREVIOUS_KEYS`, the rotation workflow, `usesCurrentKey`, re-encryption sweeps.
- [Drivers and algorithms](./drivers.md) — the four cipher drivers, when to use each, custom drivers via `EncryptionDriver`.
- [Errors](./errors.md) — the full `EncryptionError` taxonomy, error codes, branching guidance.
- [Wire format](./wire-format.md) — envelope JSON spec, AAD construction, kid format, format-config rotation safety.
