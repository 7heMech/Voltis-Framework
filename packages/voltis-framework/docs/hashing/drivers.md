# Password drivers

The Hashing module ships four password drivers. They share the abstract `HashDriver` contract and live in `HashManager`'s registry, keyed by `HashAlgorithm` token. The `default` config key picks which one `Hash.make` uses for new hashes; the others remain available for migration paths and explicit `Hash.driver(name)` calls.

---

## The four built-in drivers

| Algorithm | Driver class       | Backed by                              | Recommended for                                                |
| --------- | ------------------ | -------------------------------------- | -------------------------------------------------------------- |
| Argon2id  | `Argon2idDriver`   | `Bun.password` (libsodium)             | **Default.** New deployments and most upgrades.                |
| bcrypt    | `BcryptDriver`     | `Bun.password`                         | Migration paths from legacy apps that already store bcrypt.    |
| scrypt    | `ScryptDriver`     | `node:crypto.scrypt` (BoringSSL)       | Compliance regimes that require scrypt (rarer; RFC 7914).      |
| PBKDF2    | `Pbkdf2Driver`     | `node:crypto.pbkdf2` (BoringSSL)       | Compliance regimes that mandate PBKDF2 (NIST SP 800-132, FIPS 140-2 / 140-3). |

If you don't have a specific reason to pick another, use Argon2id. It won the Password Hashing Competition and is the current OWASP recommendation.

---

## Algorithm-inferred dispatch

The Hashing module keeps **all four drivers loaded at runtime**, regardless of which one is configured as the default. The `default` config key only chooses which driver `Hash.make()` calls when producing a *new* hash — the other three sit ready to handle existing hashes already in the database.

When you call `Hash.verify(plaintext, storedHash)`, the algorithm is read from the **stored hash's PHC prefix**, not from the current config:

```text
$argon2id$v=19$m=…   →  Argon2id driver
$2b$12$…             →  bcrypt driver
$scrypt$ln=…         →  scrypt driver
$pbkdf2-sha256$i=…   →  PBKDF2 driver
```

The right driver is picked automatically and used to verify against the stored bytes. This is what makes **incremental migration without dual-writes** possible:

```typescript
// App was running bcrypt as default last year — DB has $2b$ rows.
const legacyHash = user.passwordHash; // "$2b$12$…"

// Today the default is Argon2id. Verify still works:
await Hash.verify(submittedPassword, legacyHash); // → true
```

There's no special "migration mode" to enable, no dual-writes to maintain, and no global cutover date. Old rows continue to verify under their original algorithm, and pairing `Hash.verify` with `Hash.needsRehash` lets the Auth module upgrade each user's hash silently on their next sign-in, which it does with no code of yours. See [Password hashing → transparent rehash-on-verify](./passwords.md#the-transparent-rehash-on-verify-pattern) for the full pattern.

---

## Argon2id (`HashAlgorithm.Argon2id`)

The framework default. Backed by `Bun.password.hash({ algorithm: 'argon2id', ... })`. Bun delegates to libsodium, which handles salt generation, PHC serialisation, and verification end-to-end.

### Configurable parameters

```typescript
argon2id: {
    memoryCost: 65536,  // KiB. OWASP minimum 19456 (19 MiB).
    timeCost: 3,        // Iterations.
    calibrate: { /* see calibration.md */ },
},
```

`parallelisation` is **not** exposed in config. `Bun.password.hash` does not surface the option, and libsodium fixes Argon2id parallelisation at `p=1` regardless of what you'd pass. The driver pins the value internally; the field is kept inside `HashInfo` so `inspect()` reports the real `p` from any stored PHC string (including externally-produced ones), but a user-configurable value here would ship inert and create a footgun. Re-introducing it is tracked as a TODO on `Argon2idDriver` — when Bun exposes the option, the config field returns.

### Wire format

```
$argon2id$v=19$m=65536,t=3,p=1$<salt_b64>$<hash_b64>
```

Six `$`-delimited segments, version 19 (current Argon2 spec), parameter block `m=…,t=…,p=…`, unpadded base64 salt and hash.

### Per-host calibration

Argon2id is the only driver where parameters benefit from machine-specific tuning. Opt in via `hashing.argon2id.calibrate.enabled`. See [Calibration](./calibration.md).

---

## bcrypt (`HashAlgorithm.Bcrypt`)

Backed by `Bun.password.hash({ algorithm: 'bcrypt', cost })`. Same library path as Argon2id.

### Configurable parameters

```typescript
bcrypt: {
    rounds: 12,         // Each +1 doubles work.
},
```

Practical range is 10–14 for interactive paths. **The framework enforces `rounds >= 10` at boot** (see [Configuration → Enforced security minimums](./configuration.md#enforced-security-minimums)); below that, `HashingFrameworkModule.register()` throws `HashingConfigBelowMinimumError` before constructing the driver. bcrypt itself separately rejects `cost < 4` or `cost > 31`.

### Wire format

```
$2b$12$<22-char-salt><31-char-hash>
```

The version prefix is one of:

| Version | Status   | Driver behaviour                                                       |
| ------- | -------- | ---------------------------------------------------------------------- |
| `$2a$`  | Legacy   | Verifies. `needsRehash` returns `true` regardless of cost.             |
| `$2b$`  | Current  | Verifies. `needsRehash` compares cost against config.                  |
| `$2y$`  | Legacy   | Verifies (PHP-flavoured fix, functionally equivalent to `$2b$`). `needsRehash` returns `true`. |

`Bun.password.hash` always emits `$2b$` for new hashes. The driver flags `$2a$` and `$2y$` for rehash because we never want to produce them — the goal is to migrate every row to a current format.

### bcrypt and the 72-byte truncation

bcrypt's algorithm truncates the input password at 72 bytes. With the [pepper](./pepper.md) layer enabled (HMAC-SHA512), the driver only ever sees a 64-byte input regardless of the original password length, sidestepping the truncation entirely. Without a pepper, a 100-byte password and a 100-byte password sharing the first 72 bytes will produce verifying hashes — a real-world collision that pepper-based deployments don't share. **Use a pepper in production.**

---

## scrypt (`HashAlgorithm.Scrypt`)

Backed by `node:crypto.scrypt` (BoringSSL-backed in Bun ≥ 1.2.6). Zero npm dependency, no native binary.

### Configurable parameters

```typescript
scrypt: {
    cost: 16384,          // N — must be a power of two. RFC 7914 baseline.
    blockSize: 8,         // r.
    parallelisation: 1,   // p.
    keyLength: 64,        // bytes.
},
```

Memory cost is `128 × N × r × p` bytes. The driver computes a `maxmem` ceiling of `2 ×` that value (with a 32 MiB floor) and passes it to `node:crypto.scrypt` — important because Node's default `maxmem` is 32 MiB and would reject anything `N ≥ 2^15`.

**The framework enforces two boot-time constraints on `cost`** (see [Configuration → Enforced security minimums](./configuration.md#enforced-security-minimums)):
- **`cost >= 16384`** (`2^14`) — RFC 7914 §2's interactive baseline. Below that, `HashingFrameworkModule.register()` throws `HashingConfigBelowMinimumError`.
- **`cost` must be a power of two** — the PHC scrypt format encodes `cost` as `log2(N)` and `node:crypto.scrypt` rejects non-PoT values. A hand-edited `cost: 16000` (or any non-power-of-two value) throws `HashingConfigInvalidError` with a message naming the constraint, rather than failing later as an opaque `node:crypto` error on the first `Hash.make` call.

### Wire format (module-defined)

scrypt has no universally-agreed PHC encoding, so the framework defines its own:

```
$scrypt$ln=<log2N>,r=<r>,p=<p>$<salt_b64>$<hash_b64>
```

`log2(N)` is stored rather than `N` directly to match scrypt's parameter convention. `keyLength` is implicit in the hash byte length and recovered at parse time.

---

## PBKDF2 (`HashAlgorithm.Pbkdf2`)

Backed by `node:crypto.pbkdf2`. Supported primarily for compliance regimes (NIST SP 800-132, FIPS 140-2 / 140-3). For new deployments without a compliance constraint, prefer Argon2id — PBKDF2 is the weakest of the four against modern GPU/ASIC attackers.

### Configurable parameters

```typescript
pbkdf2: {
    iterations: 210_000,  // OWASP 2023 recommendation for SHA-512 (use 600_000 if you set digest: 'sha256').
    keyLength: 32,        // bytes.
    digest: 'sha512',     // sha256 | sha384 | sha512.
},
```

The framework defaults to **PBKDF2-HMAC-SHA512 at 210,000 iterations** — OWASP 2023's recommended tuple for that inner digest, matching the framework's other SHA-512 defaults (pepper, `Hasher.hmac`, token hashing). The choice is operational (faster per iteration on a 64-bit runtime, audit-friendly), not a security upgrade over SHA-256 at its OWASP-equivalent iteration count of 600,000 — both pairings target the same per-hash duration.

The inner digest is part of the algorithm identity for PBKDF2 — switching between `sha256`, `sha384`, and `sha512` is a meaningful change that `needsRehash` will flag. If you switch the digest, switch the iteration count to match the OWASP recommendation for the new tuple.

**The framework enforces digest-specific iteration minimums at boot** (see [Configuration → Enforced security minimums](./configuration.md#enforced-security-minimums)): `600_000` for `sha256` / `sha384`, `210_000` for `sha512`. Below those, `HashingFrameworkModule.register()` throws `HashingConfigBelowMinimumError` before constructing the driver — the floor follows whichever digest you set, so changing one without the other fails loud.

### Wire format (module-defined)

```
$pbkdf2-sha512$i=210000$<salt_b64>$<hash_b64>
```

The inner digest is encoded in the algorithm tag itself rather than as a separate parameter. SHA-1 and MD5 inner digests are **rejected by the parser** — modern PBKDF2 deployments mandate SHA-2 minimum.

---

## Picking a driver

| Situation                                                       | Driver       |
| --------------------------------------------------------------- | ------------ |
| Greenfield application                                          | Argon2id     |
| Migrating from another app already on bcrypt                    | bcrypt (then `needsRehash` migration to Argon2id over time) |
| Regulated environment that mandates scrypt                      | scrypt       |
| FIPS 140-2 / 140-3 compliance                                   | PBKDF2       |

Switching the `default` in config affects new hashes immediately; existing rows continue to verify against their stored algorithm until `needsRehash` triggers a rehash on the user's next sign-in.

---

## The `HashDriver` contract

Every driver implements four methods. The abstract base lives in `voltis/hashing` and is exported so userland can subclass it:

```typescript
export abstract class HashDriver
{
    public abstract readonly algorithm: HashAlgorithm;

    public abstract make(preparedInput: Buffer): Promise<string>;
    public abstract verify(preparedInput: Buffer, storedHash: string): Promise<boolean>;
    public abstract needsRehash(storedHash: string): boolean;
    public abstract inspect(storedHash: string): Result<HashInfo, InvalidHashFormatError>;
}
```

Important: drivers receive `Buffer`, not `string`. The manager applies the pepper at its boundary, so the driver only sees the prepared input (either the 64-byte HMAC-SHA512 output, or the raw UTF-8 password bytes when no pepper is configured). This keeps the "string vs Buffer" footgun contained to one place.

---

## Writing a custom driver

Subclass `HashDriver` and implement the four methods. The framework currently builds its driver registry once at boot from the four built-in classes; **registering a custom driver into the live `Hash` facade isn't yet exposed as a public API**, so adding one today requires forking the boot-time wiring. A public registration surface will land alongside an explicit need.

For most production needs the four built-in drivers cover the realistic algorithm space — write a custom driver only when you have a hard requirement the existing set cannot satisfy.
